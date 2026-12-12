import type { InventoryItem } from "@esbenwiberg/repofit/sdk";
import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { scriptRef, scriptResolver } from "./_shared/agent-commands.js";
import { agentFixture } from "./_shared/agent-evidence-fixture.js";
import { trackedTree } from "./_shared/agent-tree.js";
import { dirname, joinPath } from "./_shared/repo-path.js";

const PACKAGE_RUN_RE = /\b(?:npm|pnpm|yarn|bun)\s+[^`;&|\n]+/g;
const MAKE_RE = /(?:^|[\s`;&|(])make\s+([A-Za-z0-9_./-]+)/g;
const PYTHON_RE = /\bpython3?\s+((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.py)\b/g;
const DOT_SLASH_RE = /(?:^|[\s`;&|(])(\.\/[A-Za-z0-9_][A-Za-z0-9_./-]*)/g;
const MAKE_TARGET_RE = /^([A-Za-z0-9_./-]+)\s*:(?!=)/gm;
const TEMPLATE_RE = /[<>*{}$]/;

type Command = {
  kind: "script" | "make" | "python" | "path";
  name: string;
  line: number;
  selector?: string;
  root?: boolean;
};

function commandsIn(text: string, skip: (line: number) => void): Command[] {
  const out: Command[] = [];
  let root = false;
  for (const [i, raw] of text.split("\n").entries()) {
    const line = i + 1;
    if (/^#/.test(raw)) root = false;
    if (/\b(?:from|at|in) (?:the )?repo(?:sitory)? root\b/i.test(raw)) root = true;
    for (const m of raw.matchAll(PACKAGE_RUN_RE)) {
      const ref = scriptRef(m[0]);
      if (!ref) {
        skip(line);
        continue;
      }
      if (ref?.explicit || (ref && ["test", "start"].includes(ref.name)))
        out.push({ kind: "script", name: ref.name, selector: ref.selector, line, root });
    }
    for (const m of raw.matchAll(MAKE_RE)) out.push({ kind: "make", name: m[1] ?? "", line, root });
    for (const m of raw.matchAll(PYTHON_RE))
      out.push({ kind: "python", name: m[1] ?? "", line, root });
    for (const m of raw.matchAll(DOT_SLASH_RE))
      out.push({ kind: "path", name: m[1] ?? "", line, root });
  }
  return out.filter((c) => !TEMPLATE_RE.test(c.name) && !c.name.startsWith("-"));
}

export default defineProbe({
  id: "agent.commands-resolve",
  version: "1.1.0",
  dimensions: [
    { id: "consistency", weight: 1 },
    { id: "context", weight: 0.7 },
  ],
  tier: "derived",
  evidence: ["agent_config", "files", "size_stats", "node_package"],

  rationale: `
    Instruction files tell the agent what to run. When the script was
    renamed and the file was not, every session either fails the command
    or, worse, guesses. The field study's drifted parallels are exactly one
    of two files naming a script the other had dropped. This checks
    \`npm|pnpm|yarn|bun run <script>\` against package.json scripts,
    \`make <target>\` against the Makefile, and \`python3 <path>.py\` and
    \`./<path>\` against the tracked tree. Toolchain verbs (\`cargo\`,
    \`go\`, \`dotnet\`) are not checked; they are not repository definitions.
  `,

  remediation:
    "Update each instruction file to the script, target or path that exists now, or restore the command it names. Keep one source of truth for commands (a routing root that links to `package.json` scripts) so renames have one place to land.",

  async detect(ev) {
    const sources = ev.agent_config.instructionFiles.filter((f) => !f.link);
    if (sources.length === 0) return { kind: "na", reason: "no instruction files" };
    const tree = trackedTree(ev.size_stats, ev.agent_config);
    const resolve = scriptResolver(ev.node_package, ev.size_stats, ev.files);
    const items: InventoryItem[] = [];
    let checkable = 0;
    const skipped: string[] = [];
    for (const file of sources) {
      const text = await ev.files.readText(file.path);
      if (text === undefined) continue;
      const seen = new Set<string>();
      const skip = (line: number) => {
        skipped.push(`${file.path}:${line}`);
      };
      for (const cmd of commandsIn(text, skip)) {
        const dir = cmd.root ? "" : dirname(file.path);
        const key = `${dir}:${cmd.selector}:${cmd.kind}:${cmd.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        let defined: boolean;
        let message = "";
        if (cmd.kind === "script") {
          const manifest = await resolve(dir, cmd.selector);
          if (!manifest) {
            skip(cmd.line);
            if (cmd.selector)
              items.push({
                location: { path: file.path, range: { startLine: cmd.line } },
                severity: "info",
                message: `Skipped unresolved workspace ${cmd.selector}`,
              });
            continue;
          }
          defined = Object.hasOwn(manifest.scripts, cmd.name);
          message = `script "${cmd.name}" is not in ${manifest.path}`;
        } else if (cmd.kind === "make") {
          let base = dir;
          while (base && !tree.has(`${base}/Makefile`)) base = dirname(base);
          const path = base ? `${base}/Makefile` : "Makefile";
          const text = tree.has(path) ? await ev.files.readText(path) : undefined;
          if (text === undefined) {
            skip(cmd.line);
            continue;
          }
          defined = [...text.matchAll(MAKE_TARGET_RE)].some((m) => m[1] === cmd.name);
          message = `make target "${cmd.name}" is not in the ${path}`;
        } else {
          const path = joinPath(dir, cmd.name);
          if (path === null) {
            skip(cmd.line);
            continue;
          }
          defined = tree.has(path) || (cmd.kind === "path" && tree.hasDir(path));
          message = `${cmd.name} is not tracked`;
        }
        checkable++;
        if (!defined) {
          items.push({
            location: { path: file.path, range: { startLine: cmd.line } },
            severity: "warn",
            message,
          });
        }
      }
    }
    ev.coverage?.(
      `Checked ${checkable} script, target and path references. Skipped unresolved references: ${skipped.slice(0, 20).join(", ") || "none"}.`,
    );
    if (checkable === 0)
      return {
        kind: "na",
        reason: items.length
          ? items.map((i) => i.message).join(", ")
          : "no checkable command named",
      };
    items.sort(
      (a, b) =>
        a.location.path.localeCompare(b.location.path) ||
        (a.location.range?.startLine ?? 0) - (b.location.range?.startLine ?? 0),
    );
    return { kind: "inventory", items };
  },

  score: {
    kind: "inventory",
    severityWeights: { info: 0, warn: 1, error: 1 },
    bands: [{ upTo: 0, score: 100 }, { upTo: 1, score: 70 }, { upTo: 3, score: 40 }, { score: 0 }],
  },

  fixtures: [
    {
      name: "nearest-manifest-and-explicit-selectors",
      evidence: {
        ...agentFixture({
          files: {
            "apps/ui/AGENTS.md":
              "`npm run dev`\n`npm run build`\n`npm run build -w core`\nFrom the repo root: `npm run build`",
            "apps/ui/package.json": '{"scripts":{"dev":"vite"}}',
            "packages/core/package.json": '{"name":"core","scripts":{"build":"tsc"}}',
          },
        }),
        node_package: { present: true, scripts: { build: "tsc" } },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "apps/ui/AGENTS.md", range: { startLine: 2 } },
              severity: "warn",
              message: 'script "build" is not in apps/ui/package.json',
            },
          ],
        },
        score: 70,
      },
    },
    {
      name: "no-checkable-command",
      evidence: {
        ...agentFixture({ files: { "AGENTS.md": "Run `cargo test` and `go vet ./...`.\n" } }),
        node_package: { present: false },
      },
      expect: { reading: { kind: "na", reason: "no checkable command named" }, score: null },
    },
    {
      name: "all-defined",
      evidence: {
        ...agentFixture({
          files: {
            "AGENTS.md":
              "Run `npm run verify`, `make lint`, `python3 scripts/check.py`, `./bin/dev`.\n",
            Makefile: "lint:\n\tbiome check\n\nVAR := 1\n",
            "scripts/check.py": "",
            "bin/dev": "",
          },
        }),
        node_package: { present: true, scripts: { verify: "tsc" } },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "renamed-script-and-moved-file",
      evidence: {
        ...agentFixture({
          files: {
            "AGENTS.md": "Run `pnpm run check` first.\n\nThen `python3 scripts/old.py`.\n",
            "CLAUDE.md": "Run `npm run check:all`; `make <target>` is a template.\n",
          },
        }),
        node_package: { present: true, scripts: { "check:all": "tsc" } },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "AGENTS.md", range: { startLine: 1 } },
              severity: "warn",
              message: 'script "check" is not in package.json',
            },
            {
              location: { path: "AGENTS.md", range: { startLine: 3 } },
              severity: "warn",
              message: "scripts/old.py is not tracked",
            },
          ],
        },
        score: 40,
      },
    },
  ],
});
