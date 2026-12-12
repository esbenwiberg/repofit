import type { InventoryItem } from "@esbenwiberg/repofit/sdk";
import { defineProbe } from "@esbenwiberg/repofit/sdk";

const DANGEROUS_PATTERNS: { pattern: RegExp; message: string }[] = [
  { pattern: /\brm\s+-rf\b/, message: "uses rm -rf" },
  { pattern: /--no-verify\b/, message: "bypasses git hooks (--no-verify)" },
  {
    pattern:
      /(?:^|\s)--force(?:\s|=|$)|(?:^|[;&|]\s*)(?:git\s+(?:push|clean|reset|branch|checkout|rm)|rm|npm|pnpm|yarn)\s+(?:[^;&|]*?\s)?-f(?:\s|$)/,
    message: "uses --force / -f",
  },
  { pattern: /\bcurl\s.*\|\s*(sh|bash|zsh)\b/, message: "pipes curl into a shell" },
  { pattern: /\bsudo\b/, message: "invokes sudo" },
];

export default defineProbe({
  id: "safety.dangerous-script-flags",
  version: "1.1.0",
  dimensions: [{ id: "safety", weight: 1 }],
  tier: "static",
  evidence: ["node_package"],

  rationale: `
    npm scripts are the most likely thing an agent runs unsupervised in a
    repo. Flags like rm -rf, --no-verify, --force, or piping curl into a
    shell can do irreversible damage. Surfacing them lets the agent (or a
    reviewer) decide whether each one is justified.
  `,

  remediation:
    "Review the flagged command and its targets, permissions and failure behavior. Limit cleanup to verified build outputs and remove unnecessary force or hook-bypass flags. Use an expiring location-scoped waiver only after reviewing the remaining risk. Move examples out of runnable scripts.",

  async detect(ev) {
    if (!ev.node_package.present) return { kind: "na", reason: "no package.json" };
    const items: InventoryItem[] = [];
    for (const [name, body] of Object.entries(ev.node_package.scripts)) {
      const script = body
        .split(/\r?\n/)
        .map((line) => line.replace(/(^|\s)#.*$/, " "))
        .join(";");
      const commands = script
        .split(/&&|\|\||;/)
        .map((part) => part.trim())
        .filter((part) => !/^(:|echo|printf)\s/.test(part));
      for (const { pattern, message } of DANGEROUS_PATTERNS) {
        if (commands.some((command) => pattern.test(command))) {
          items.push({
            location: { path: `package.json#scripts.${name}` },
            severity: "warn",
            message: `script "${name}" ${message}`,
          });
        }
      }
    }
    return { kind: "inventory", items };
  },

  score: {
    kind: "inventory",
    severityWeights: { info: 1, warn: 3, error: 10 },
    bands: [{ upTo: 0, score: 100 }, { upTo: 3, score: 70 }, { upTo: 9, score: 40 }, { score: 0 }],
  },

  fixtures: [
    {
      name: "documented-flags",
      evidence: {
        node_package: {
          present: true,
          scripts: { docs: "echo 'git push --force' # sudo rm -rf dist" },
        },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "file-selection-is-not-force",
      evidence: {
        node_package: {
          present: true,
          scripts: { build: "docker build -f Dockerfile .", make: "make -f Makefile" },
        },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "force-push",
      evidence: { node_package: { present: true, scripts: { push: "git push origin -f" } } },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "package.json#scripts.push" },
              severity: "warn",
              message: 'script "push" uses --force / -f',
            },
          ],
        },
        score: 70,
      },
    },
    {
      name: "no-package-json",
      evidence: { node_package: { present: false } },
      expect: { reading: { kind: "na", reason: "no package.json" }, score: null },
    },
    {
      name: "clean-scripts",
      evidence: {
        node_package: {
          present: true,
          scripts: { build: "tsc", test: "vitest run" },
        },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "one-rm-rf",
      evidence: {
        node_package: {
          present: true,
          scripts: { clean: "rm -rf dist" },
        },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "package.json#scripts.clean" },
              severity: "warn",
              message: 'script "clean" uses rm -rf',
            },
          ],
        },
        score: 70,
      },
    },
    {
      name: "multiple-dangerous",
      evidence: {
        node_package: {
          present: true,
          scripts: {
            clean: "rm -rf node_modules",
            commit: "git commit --no-verify",
            install: "curl https://example.com/i.sh | bash",
            deploy: "sudo systemctl restart app",
          },
        },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "package.json#scripts.clean" },
              severity: "warn",
              message: 'script "clean" uses rm -rf',
            },
            {
              location: { path: "package.json#scripts.commit" },
              severity: "warn",
              message: 'script "commit" bypasses git hooks (--no-verify)',
            },
            {
              location: { path: "package.json#scripts.install" },
              severity: "warn",
              message: 'script "install" pipes curl into a shell',
            },
            {
              location: { path: "package.json#scripts.deploy" },
              severity: "warn",
              message: 'script "deploy" invokes sudo',
            },
          ],
        },
        score: 0,
      },
    },
  ],
});
