import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { LEFTHOOK_CONFIGS } from "./_shared/hooks.js";
import { yamlMapping } from "./_shared/workflows.js";

const DIRECT_HOOK_PATHS = [
  ".husky/pre-commit",
  ".githooks/pre-commit",
  ".git/hooks/pre-commit",
  ".pre-commit-config.yaml",
  ".pre-commit-config.yml",
];

const CONFIG_HOOK_PATHS = [...LEFTHOOK_CONFIGS, ".overcommit.yml"];

export default defineProbe({
  id: "hooks.precommit-present",
  version: "1.1.0",
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "static",
  evidence: ["files", "node_package"],

  rationale: `
    A configured hook offers a local feedback path. The file alone cannot prove it was installed or runs on every machine.
  `,

  remediation:
    "If the project uses local commit checks, expose a fast staged-file command through its existing hook manager and document setup. Keep slower checks in pre-push or CI.",

  async detect(ev) {
    if (
      DIRECT_HOOK_PATHS.some((p) => ev.files.has(p)) ||
      hasPackageJsonPreCommitConfig(ev.node_package.raw)
    )
      return { kind: "predicate", value: true };
    const configured = await hasPreCommitManagerConfig(ev.files);
    if (configured === undefined)
      return { kind: "na", reason: "cannot inspect hook manager configuration" };
    if (!configured && [".husky/pre-push", ".githooks/pre-push"].some((path) => ev.files.has(path)))
      return { kind: "na", reason: "uses pre-push checks instead" };
    return { kind: "predicate", value: configured };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "pre-push-alternative",
      evidence: { files: [".husky/pre-push"] },
      expect: { reading: { kind: "na", reason: "uses pre-push checks instead" }, score: null },
    },
    {
      name: "husky-hook",
      evidence: { files: [".husky/pre-commit"] },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "githooks-hook",
      evidence: { files: [".githooks/pre-commit"] },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "pre-commit-framework",
      evidence: { files: [".pre-commit-config.yaml"] },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "pre-commit-framework-yml",
      evidence: { files: [".pre-commit-config.yml"] },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "lefthook-config",
      evidence: {
        files: { "lefthook.yml": "pre-commit:\n  commands:\n    lint:\n      run: npm run lint\n" },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "simple-git-hooks-package-config",
      evidence: {
        node_package: {
          present: true,
          dependencies: {},
          devDependencies: { "simple-git-hooks": "^2.13.1" },
          scripts: {},
          raw: { "simple-git-hooks": { "pre-commit": "npm test" } },
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "no-hooks",
      evidence: { files: [] },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
  ],
});

async function hasPreCommitManagerConfig(files: {
  has(path: string): boolean;
  readText(path: string): Promise<string | undefined>;
}): Promise<boolean | undefined> {
  for (const path of CONFIG_HOOK_PATHS) {
    if (!files.has(path)) continue;
    if (path.includes("/pre-commit.")) return true;
    const content = await files.readText(path);
    const parsed = yamlMapping(content ?? "");
    if (!parsed) return undefined;
    if (parsed["pre-commit"] || parsed.PreCommit) return true;
  }
  return false;
}

function hasPackageJsonPreCommitConfig(raw: Record<string, unknown> | null): boolean {
  if (!raw) return false;
  const husky = asRecord(raw.husky);
  const huskyHooks = asRecord(husky?.hooks);
  if (typeof huskyHooks?.["pre-commit"] === "string") return true;

  const simpleGitHooks = asRecord(raw["simple-git-hooks"]);
  if (typeof simpleGitHooks?.["pre-commit"] === "string") return true;

  return false;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
