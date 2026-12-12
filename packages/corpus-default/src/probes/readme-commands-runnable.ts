import type { ToolchainEvidence } from "@esbenwiberg/repofit/sdk";
import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { scriptRef, scriptResolver } from "./_shared/agent-commands.js";
import { agentFixture } from "./_shared/agent-evidence-fixture.js";

const CODE_FENCE_RE = /```(?:sh|bash|shell|zsh|console|bashrc)?\s*\n([\s\S]*?)```/g;

import { joinPath } from "./_shared/repo-path.js";

const NODE_CMD_RE = /^(npm|pnpm|yarn|bun)\s+/;

const NODE_BUILTINS = new Set([
  "install",
  "i",
  "add",
  "ci",
  "remove",
  "uninstall",
  "rm",
  "un",
  "audit",
  "init",
  "create",
  "publish",
  "version",
  "update",
  "up",
  "upgrade",
  "outdated",
  "exec",
  "x",
  "dlx",
  "help",
  "ls",
  "list",
  "fund",
  "link",
  "unlink",
  "dedupe",
  "prune",
  "rebuild",
  "cache",
  "config",
  "doctor",
  "fix",
  "info",
  "view",
  "search",
  "login",
  "logout",
  "whoami",
  "team",
  "owner",
  "deprecate",
  "pack",
  "tag",
  "import",
]);

// First-word commands that are universally runnable for the matching stack.
// We trust these aren't going to mislead an agent.
const STACK_RUNNABLE_PREFIXES: Record<string, readonly string[]> = {
  python: [
    "python",
    "python3",
    "pytest",
    "ruff",
    "mypy",
    "pyright",
    "black",
    "flake8",
    "pylint",
    "isort",
    "pip",
    "uv",
    "poetry",
    "pdm",
    "hatch",
    "pipenv",
  ],
  dotnet: ["dotnet"],
  go: ["go", "gofmt", "goimports", "golangci-lint", "staticcheck"],
};

type CmdRef = {
  line: number;
  directory: string;
  // First word — `npm`, `pnpm`, `pytest`, `dotnet`, `go`, etc.
  head: string;
  // For npm/pnpm/yarn/bun: the script name (or builtin verb). Empty otherwise.
  script: string;
  selector?: string;
  explicit?: boolean;
};

export default defineProbe({
  id: "readme.commands-runnable",
  version: "2.1.0",
  dimensions: [{ id: "context", weight: 1 }],
  tier: "static",
  evidence: ["size_stats", "files", "node_package", "toolchain"],

  rationale: `
    Check fenced commands against workspace script declarations and recognized
    stack tools. Recognition is static evidence only. No command is executed.
  `,
  remediation:
    "Verify the example in its intended directory, mention prerequisites and show an expected result. Update stale workspace selectors and script names.",

  async detect(ev) {
    const readme = await ev.files.readText("README.md");
    if (!readme) {
      return { kind: "na", reason: "no README.md" };
    }
    if (!ev.toolchain.primary && !ev.node_package.present) {
      return {
        kind: "na",
        reason: "no supported stack detected — can't tell if README commands are runnable",
      };
    }

    const skipped: number[] = [];
    const missing: number[] = [];
    const refs = extractRefs(readme, skipped);
    if (refs.length === 0) {
      if (skipped.length)
        ev.coverage?.(
          `Skipped unsupported package commands on README.md lines ${skipped.join(", ")}`,
        );
      return {
        kind: "na",
        reason: skipped.length
          ? "no supported README commands"
          : "no commands referenced in README",
      };
    }

    const resolve = scriptResolver(ev.node_package, ev.size_stats, ev.files);
    let runnable = 0,
      checked = 0;
    for (const ref of refs) {
      const before = runnable;
      if (ref.script) {
        if (!ref.explicit && NODE_BUILTINS.has(ref.script)) runnable++;
        else {
          const manifest = await resolve(ref.directory, ref.selector);
          if (!manifest && (ref.selector || ref.directory)) {
            skipped.push(ref.line);
            continue;
          }
          if (manifest && Object.hasOwn(manifest.scripts, ref.script)) runnable++;
        }
      } else if (isRunnable(ref, ev.toolchain)) runnable++;
      if (runnable === before) missing.push(ref.line);
      checked++;
    }
    ev.coverage?.(
      `Static checks for ${checked} README commands. Unmatched lines: ${missing.join(", ") || "none"}. Skipped package-manager lines: ${skipped.join(", ") || "none"}.`,
    );
    if (!checked) return { kind: "na", reason: "workspace selection could not be resolved" };
    const pct = Math.round((runnable / checked) * 100);
    return { kind: "magnitude", value: pct, unit: "%" };
  },

  score: {
    kind: "magnitude",
    direction: "positive",
    bands: [
      { upTo: 49, score: 20 },
      { upTo: 79, score: 50 },
      { upTo: 99, score: 80 },
      { score: 100 },
    ],
  },

  fixtures: [
    {
      name: "directory-inside-one-fence",
      evidence: {
        ...agentFixture({
          files: {
            "README.md":
              "```sh\ncd packages/client && npm run build\nnpm run missing\n```\n```\nnpm run missing\n```",
            "packages/client/package.json": '{"scripts":{"build":"vite"}}',
          },
        }),
        node_package: { present: true, scripts: { missing: "tsc" } },
      },
      expect: { reading: { kind: "magnitude", value: 67, unit: "%" }, score: 50 },
    },
    {
      name: "workspace-scripts-and-explicit-builtins",
      evidence: {
        ...agentFixture({
          files: {
            "README.md":
              "```sh\nnpm -w app run dev\npnpm --filter app run dev\nyarn workspace app run dev\nnpm run install\n```",
            "apps/ui/package.json": '{"name":"app","scripts":{"dev":"vite"}}',
          },
        }),
        node_package: { present: true, scripts: {} },
      },
      expect: { reading: { kind: "magnitude", value: 75, unit: "%" }, score: 50 },
    },
    {
      name: "no-readme",
      evidence: { node_package: { present: true }, files: [] },
      expect: { reading: { kind: "na", reason: "no README.md" }, score: null },
    },
    {
      name: "no-stack",
      evidence: {
        node_package: { present: false },
        toolchain: { primary: null },
        files: { "README.md": "# x\n\n```\nnpm test\n```\n" },
      },
      expect: {
        reading: {
          kind: "na",
          reason: "no supported stack detected — can't tell if README commands are runnable",
        },
        score: null,
      },
    },
    {
      name: "readme-with-no-commands",
      evidence: {
        node_package: { present: true, scripts: { build: "tsc" } },
        toolchain: { stacks: ["node"], primary: "node", commands: {} },
        files: { "README.md": "# Hello\n\nThis is a project.\n" },
      },
      expect: {
        reading: { kind: "na", reason: "no commands referenced in README" },
        score: null,
      },
    },
    {
      name: "node-all-runnable",
      evidence: {
        node_package: {
          present: true,
          scripts: { build: "tsc", test: "vitest", dev: "vite" },
        },
        toolchain: { stacks: ["node"], primary: "node", commands: {} },
        files: {
          "README.md":
            "# X\n\n## Build\n\n```sh\nnpm install\nnpm run build\nnpm test\nnpm run dev\n```\n",
        },
      },
      expect: { reading: { kind: "magnitude", value: 100, unit: "%" }, score: 100 },
    },
    {
      name: "node-one-broken",
      evidence: {
        node_package: { present: true, scripts: { build: "tsc", test: "vitest" } },
        toolchain: { stacks: ["node"], primary: "node", commands: {} },
        files: {
          "README.md": "# X\n\n```bash\nnpm install\nnpm run build\nnpm run start\nnpm test\n```\n",
        },
      },
      expect: { reading: { kind: "magnitude", value: 75, unit: "%" }, score: 50 },
    },
    {
      name: "python-pytest-runnable",
      evidence: {
        toolchain: { stacks: ["python"], primary: "python", commands: {} },
        files: { "README.md": "# X\n\n```sh\npytest\nruff check .\nmypy .\n```\n" },
      },
      expect: { reading: { kind: "magnitude", value: 100, unit: "%" }, score: 100 },
    },
    {
      name: "dotnet-all-runnable",
      evidence: {
        toolchain: { stacks: ["dotnet"], primary: "dotnet", commands: {} },
        files: { "README.md": "# X\n\n```sh\ndotnet build\ndotnet test\ndotnet run\n```\n" },
      },
      expect: { reading: { kind: "magnitude", value: 100, unit: "%" }, score: 100 },
    },
    {
      name: "go-all-runnable",
      evidence: {
        toolchain: { stacks: ["go"], primary: "go", commands: {} },
        files: {
          "README.md": "# X\n\n```sh\ngo build ./...\ngo test ./...\ngolangci-lint run\n```\n",
        },
      },
      expect: { reading: { kind: "magnitude", value: 100, unit: "%" }, score: 100 },
    },
    {
      name: "dotnet-only-with-pytest-mention",
      evidence: {
        toolchain: { stacks: ["dotnet"], primary: "dotnet", commands: {} },
        files: { "README.md": "# X\n\n```\ndotnet build\npytest\n```\n" },
      },
      expect: { reading: { kind: "magnitude", value: 50, unit: "%" }, score: 50 },
    },
    {
      name: "unknown-words-ignored",
      evidence: {
        toolchain: { stacks: ["node"], primary: "node", commands: {} },
        node_package: { present: true, scripts: { build: "tsc" } },
        files: {
          "README.md":
            "# X\n\n```\nnpm run build\nsome-fictional-binary --flag\npackages/foo/\n```\n",
        },
      },
      expect: { reading: { kind: "magnitude", value: 100, unit: "%" }, score: 100 },
    },
    {
      name: "pnpm-and-yarn-mix",
      evidence: {
        node_package: { present: true, scripts: { build: "tsc", test: "vitest" } },
        toolchain: { stacks: ["node"], primary: "node", commands: {} },
        files: {
          "README.md": "# X\n\n```sh\npnpm install\npnpm build\nyarn test\nbun run build\n```\n",
        },
      },
      expect: { reading: { kind: "magnitude", value: 100, unit: "%" }, score: 100 },
    },
  ],
});

// Tools we'll treat as "candidate commands" worth scoring. Anything else in
// a code fence (directory paths, sample output, fictional binaries like
// `repofit`, prose) is ignored — counted neither as runnable nor broken.
const STACK_TOOLS = new Set<string>([...Object.values(STACK_RUNNABLE_PREFIXES).flat()]);

function extractRefs(readme: string, skipped: number[]): CmdRef[] {
  const refs: CmdRef[] = [];
  for (const fence of readme.matchAll(CODE_FENCE_RE)) {
    const block = fence[1] ?? "";
    const start = readme.slice(0, fence.index).split("\n").length + 1;
    let dir: string | null = "";
    for (const [index, raw] of block.split("\n").entries()) {
      const line = start + index;
      for (const part of raw.split(/\s*&&\s*/)) {
        const command = part.trim().replace(/^\$\s*/, "");
        if (/^cd\s/.test(command)) {
          const path = /^cd\s+([\w./-]+)$/.exec(command)?.[1];
          dir = dir !== null && path && !path.startsWith("/") ? joinPath(dir, path) : null;
          continue;
        }
        const head = NODE_CMD_RE.exec(command)?.[1];
        if (head) {
          const parsed = scriptRef(command);
          if (!parsed || dir === null) {
            skipped.push(line);
            continue;
          }
          refs.push({
            line,
            head,
            directory: dir,
            script: parsed.name,
            selector: parsed.selector,
            explicit: parsed.explicit,
          });
          continue;
        }
        const tool = command.split(/\s+/)[0];
        if (tool && STACK_TOOLS.has(tool))
          refs.push({ line, head: tool, script: "", directory: dir ?? "" });
      }
    }
  }
  return refs;
}

function isRunnable(ref: CmdRef, toolchain: ToolchainEvidence): boolean {
  // Stack-specific tool invocations.
  for (const stack of toolchain.stacks) {
    const prefixes = STACK_RUNNABLE_PREFIXES[stack];
    if (prefixes?.includes(ref.head)) return true;
  }
  return false;
}
