import { posix as path } from "node:path";
import type { CommitRecord, InventoryItem } from "@esbenwiberg/repofit/sdk";
import { defineProbe, relativeImports } from "@esbenwiberg/repofit/sdk";

const SOURCE_FILE = /\.(?:[mc]?[jt]s|tsx|jsx)$/i;
const TEST_FILE = /(?:\.test\.|\.spec\.|__tests__|^tests?\/|^e2e\/)/i;
const SKIP_DIRS = /(?:^|\/)(?:node_modules|dist|build|coverage|\.next|\.nuxt|out|target|bin|obj)\//;
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
const FAN_OUT_WARN = 12;
const FAN_IN_WARN = 20;
/** Fewer commits than this and churn is noise (a shallow CI clone, a new repo). */
const CHURN_MIN_HISTORY = 20;
/** A hub is hot when it changed in more than this share of the window ... */
const CHURN_WARN_RATIO = 0.1;
/** ... and at least this many times, so a 20-commit window needs more than 2 touches. */
const CHURN_MIN_TOUCHES = 5;
const MAX_ITEMS = 30;

/** Three layer entry points each imported by every feature module. */
const HUBS = [
  "src/application/ports/index.ts",
  "src/domain/dates/index.ts",
  "src/domain/hours/index.ts",
];
const IMPORTERS = FAN_IN_WARN + 1;

function layeredRepo() {
  const files: Record<string, string> = {};
  for (const hub of HUBS) files[hub] = "export const x = 1;\n";
  for (let i = 0; i < IMPORTERS; i += 1) {
    files[`src/features/f${i}.ts`] = [
      'import "../application/ports";',
      'import "../domain/dates";',
      'import "../domain/hours";',
      "",
    ].join("\n");
  }
  const paths = Object.keys(files);
  return {
    files,
    size_stats: {
      source: "git-ls-files" as const,
      totalBytes: paths.length * 60,
      totalFiles: paths.length,
      files: paths.map((path) => ({ path, bytes: 60, lines: 3, depth: 2 })),
    },
  };
}

/** The first `hubTouches` commits touch the selected hubs. */
function history(
  { hubTouches, commits = 100 }: { hubTouches: number; commits?: number },
  hubs = HUBS,
) {
  return {
    available: true,
    commits: Array.from({ length: commits }, (_, i) => ({
      sha: `c${i}`,
      subject: `chore: ${i}`,
      authorEmail: "a@b",
      files: i < hubTouches ? [...hubs, "src/features/f0.ts"] : ["README.md"],
    })),
  };
}

type Churn = { window: number; touches: Map<string, number> };

/**
 * Commits in the window that touched each path. Commits without a `files`
 * list (older engines, hand-written fixtures) carry no churn information,
 * so the window counts only commits that have one.
 */
function churnByPath(commits: CommitRecord[]): Churn {
  const touches = new Map<string, number>();
  let window = 0;
  for (const commit of commits) {
    if (!commit.files) continue;
    window += 1;
    for (const file of new Set(commit.files)) {
      touches.set(file, (touches.get(file) ?? 0) + 1);
    }
  }
  return { window, touches };
}

function fanInItem(p: string, fanIn: number, churn: Churn): InventoryItem {
  const base = `high fan-in: imported by ${fanIn} local modules`;
  if (churn.window < CHURN_MIN_HISTORY) {
    return {
      location: { path: p },
      severity: "info",
      message: `${base} (churn unknown: ${churn.window} commits of history)`,
    };
  }
  const touched = churn.touches.get(p) ?? 0;
  const hot = touched >= CHURN_MIN_TOUCHES && touched / churn.window > CHURN_WARN_RATIO;
  return {
    location: { path: p },
    severity: hot ? "warn" : "info",
    message: `${base}, ${hot ? "changed" : "stable: changed"} in ${touched} of the last ${churn.window} commits`,
  };
}

/** Count distinct commits that changed both sides of this module's runtime edges. */
function fanOutEvidence(
  path: string,
  deps: Set<string>,
  callers: Set<string>,
  commits: CommitRecord[],
  window: number,
) {
  const affected = new Set<string>();
  let changes = 0;
  for (const { files } of commits) {
    if (!files?.includes(path) || !files.some((f) => deps.has(f))) continue;
    let touched = false;
    for (const f of files) {
      if (f !== path && callers.has(f) && !deps.has(f)) {
        affected.add(f);
        touched = true;
      }
    }
    if (touched) changes++;
  }
  const warn =
    window >= CHURN_MIN_HISTORY &&
    changes >= CHURN_MIN_TOUCHES &&
    changes / window > CHURN_WARN_RATIO &&
    affected.size >= 2;
  const detail =
    window < CHURN_MIN_HISTORY
      ? `insufficient history (${window} commits)`
      : `${changes}/${window} commits also touched a dependency and a caller (${affected.size} distinct ${affected.size === 1 ? "caller" : "callers"})`;
  return { warn, detail };
}

function resolveRelativeImport(
  fromPath: string,
  spec: string,
  sourceSet: Set<string>,
): string | null {
  const base = path.normalize(path.join(path.dirname(fromPath), spec));
  const candidates = [base, ...EXTENSIONS.map((ext) => `${base}${ext}`)];
  if (/\.[cm]?jsx?$/i.test(base)) {
    candidates.push(
      base.replace(/\.js$/i, ".ts"),
      base.replace(/\.jsx?$/i, ".tsx"),
      base.replace(/\.([cm])js$/i, ".$1ts"),
    );
  }
  for (const ext of EXTENSIONS) candidates.push(path.join(base, `index${ext}`));
  return candidates.find((candidate) => sourceSet.has(candidate)) ?? null;
}

function findCycles(graph: Map<string, Set<string>>): string[][] {
  const cycles: string[][] = [];
  const seen = new Set<string>();
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  function visit(node: string) {
    if (cycles.length >= 10) return;
    visiting.add(node);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (visiting.has(next)) {
        const idx = stack.indexOf(next);
        const cycle = [...stack.slice(idx), next];
        const key = canonicalCycleKey(cycle);
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      } else if (!visited.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  }

  for (const node of graph.keys()) {
    if (!visited.has(node)) visit(node);
  }
  return cycles;
}

function canonicalCycleKey(cycle: string[]): string {
  const body = cycle.slice(0, -1);
  const rotations = body.map((_, i) => [...body.slice(i), ...body.slice(0, i)].join(" -> "));
  return rotations.sort()[0] ?? cycle.join(" -> ");
}

function wideModule(changes: number, callers: number, window = 100) {
  const files: Record<string, string> = {};
  const imports = [];
  for (let i = 0; i <= FAN_OUT_WARN; i++) {
    files[`leaf${i}.ts`] = "export const value = 1;";
    imports.push(`import "./leaf${i}.js";`);
  }
  files["wide.ts"] = imports.join("\n");
  for (let i = 0; i < callers; i++) files[`client${i}.ts`] = 'import "./wide.js";';
  const commit_history = history({ commits: window, hubTouches: 0 });
  for (const [i, commit] of commit_history.commits.entries()) {
    if (i < changes)
      commit.files = ["wide.ts", "leaf0.ts", ...(callers ? [`client${i % callers}.ts`] : [])];
  }
  return {
    files,
    commit_history,
    size_stats: { source: "git-ls-files", files: Object.keys(files).map((path) => ({ path })) },
  };
}

export default defineProbe({
  id: "arch.coupling-hotspots",
  version: "1.4.0",
  dimensions: [
    { id: "context", weight: 0.5 },
    { id: "cost", weight: 1 },
    { id: "consistency", weight: 0.5 },
  ],
  tier: "historical",
  evidence: ["files", "size_stats", "commit_history"],

  rationale: `
    Relative runtime imports reveal cycles and the reach of a change.
    Cycles are errors. A module with more than 20 importers warrants a
    warning when it changes frequently. Stable hubs and hubs with too little
    history are informational and cost no points. For modules importing more than
    12 local dependencies, look for repeated changes spanning the module,
    a direct dependency and a direct caller, involving at least two distinct
    callers over the sample. Registries often import many modules by design.
    Both frequency tests require at least 20 commits with path data, five
    qualifying changes and more than 10% of the sample. Co-change is a review
    signal. Bulk updates can touch unrelated code in the same commit.
  `,

  remediation:
    "Trace a reported cycle first. For high fan-out, inspect recent changes that also touched a caller and dependency. Exclude bulk edits and check whether a smaller interface would let callers change independently. For a frequently changed shared dependency, add a contract test before moving behavior. Preserve deliberate registration points.",

  async detect(ev) {
    const sourcePaths = ev.size_stats.files
      .filter((f) => !f.generated)
      .map((f) => f.path)
      .filter((p) => SOURCE_FILE.test(p) && !TEST_FILE.test(p) && !SKIP_DIRS.test(`/${p}`))
      .sort();

    if (sourcePaths.length === 0) {
      return { kind: "na", reason: "no JS/TS source files detected" };
    }

    const sourceSet = new Set(sourcePaths);
    let read = 0,
      unresolved = 0,
      relative = 0;
    const graph = new Map<string, Set<string>>();
    for (const p of sourcePaths) graph.set(p, new Set());

    for (const p of sourcePaths) {
      const text = await ev.files.readText(p);
      if (text === undefined) continue;
      const imports = relativeImports(p, text);
      if (!imports) continue;
      read++;
      for (const spec of imports) {
        const resolved = resolveRelativeImport(p, spec, sourceSet);
        relative++;
        if (resolved) graph.get(p)?.add(resolved);
        else unresolved++;
      }
    }

    ev.coverage?.(
      `Parsed ${read}/${sourcePaths.length} JS/TS sources. ${unresolved}/${relative} relative imports unresolved. Type-only edges, aliases and package imports excluded.`,
    );
    if (relative > 0 && unresolved === relative)
      return { kind: "na", reason: "no relative imports resolved" };
    if (!read) return { kind: "na", reason: "no readable JS/TS source files" };
    const items: InventoryItem[] = [];
    const cycles = findCycles(graph);
    for (const cycle of cycles.slice(0, 10)) {
      items.push({
        location: { path: cycle[0] ?? "" },
        severity: "error",
        message: `import cycle: ${cycle.join(" -> ")}`,
      });
    }

    const importers = new Map(sourcePaths.map((p) => [p, new Set<string>()]));
    for (const [p, deps] of graph) {
      for (const dep of deps) importers.get(dep)?.add(p);
    }
    const commits = ev.commit_history.available ? ev.commit_history.commits : [];
    const history = churnByPath(commits);
    for (const [p, callers] of importers) {
      const deps = graph.get(p);
      if (deps && deps.size > FAN_OUT_WARN) {
        const { warn, detail } = fanOutEvidence(p, deps, callers, commits, history.window);
        const message = `high fan-out: imports ${deps.size} local modules, ${detail}`;
        if (warn) items.push({ location: { path: p }, severity: "warn", message });
        else ev.coverage?.(`${p} — ${message}. Review only.`);
      }
      if (callers.size > FAN_IN_WARN) items.push(fanInItem(p, callers.size, history));
    }
    // A long list of stable hubs must never hide a warning behind the display cap.
    items.sort((a, b) => Number(a.severity === "info") - Number(b.severity === "info"));

    return { kind: "inventory", items: items.slice(0, MAX_ITEMS) };
  },

  score: {
    kind: "inventory",
    severityWeights: { info: 0, warn: 3, error: 10 },
    bands: [
      { upTo: 0, score: 100 },
      { upTo: 3, score: 80 },
      { upTo: 6, score: 50 },
      { upTo: 9, score: 20 },
      { score: 0 },
    ],
  },

  fixtures: [
    {
      name: "busy-registry",
      evidence: wideModule(40, 0),
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "single-caller",
      evidence: wideModule(40, 1),
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "ten-percent",
      evidence: wideModule(10, 2),
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "insufficient-history",
      evidence: wideModule(8, 2, 15),
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "repeated-cross-module-changes",
      evidence: wideModule(11, 2),
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "wide.ts" },
              severity: "warn",
              message:
                "high fan-out: imports 13 local modules, 11/100 commits also touched a dependency and a caller (2 distinct callers)",
            },
          ],
        },
        score: 80,
      },
    },
    {
      name: "type-and-string-example",
      evidence: {
        files: {
          "a.ts": 'import type {B} from "./b.js"; const example=\'import "./b.js";\';',
          "b.ts": 'import "./a.js";',
        },
        size_stats: { source: "git-ls-files", files: [{ path: "a.ts" }, { path: "b.ts" }] },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "nodenext-cycle",
      evidence: {
        files: { "a.ts": 'import "./b.js";', "b.ts": 'import "./a.js";' },
        size_stats: { source: "git-ls-files", files: [{ path: "a.ts" }, { path: "b.ts" }] },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "a.ts" },
              severity: "error",
              message: "import cycle: a.ts -> b.ts -> a.ts",
            },
          ],
        },
        score: 0,
      },
    },
    {
      name: "no-js-ts-source",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "README.md", bytes: 100, lines: 5, depth: 0 }],
        },
      },
      expect: { reading: { kind: "na", reason: "no JS/TS source files detected" }, score: null },
    },
    {
      name: "simple-acyclic",
      evidence: {
        files: {
          "src/a.ts": 'import { b } from "./b";\nexport const a = b;\n',
          "src/b.ts": "export const b = 1;\n",
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 120,
          totalFiles: 2,
          files: [
            { path: "src/a.ts", bytes: 80, lines: 2, depth: 1 },
            { path: "src/b.ts", bytes: 40, lines: 1, depth: 1 },
          ],
        },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "cycle",
      evidence: {
        files: {
          "src/a.ts": 'import { b } from "./b";\nexport const a = b;\n',
          "src/b.ts": 'import { a } from "./a";\nexport const b = a;\n',
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 160,
          totalFiles: 2,
          files: [
            { path: "src/a.ts", bytes: 80, lines: 2, depth: 1 },
            { path: "src/b.ts", bytes: 80, lines: 2, depth: 1 },
          ],
        },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "src/a.ts" },
              severity: "error",
              message: "import cycle: src/a.ts -> src/b.ts -> src/a.ts",
            },
          ],
        },
        score: 0,
      },
    },
    {
      name: "three-stable-hubs",
      evidence: { ...layeredRepo(), commit_history: history({ hubTouches: 2 }) },
      expect: {
        reading: {
          kind: "inventory",
          items: HUBS.map((hub) => ({
            location: { path: hub },
            severity: "info",
            message: `high fan-in: imported by ${IMPORTERS} local modules, stable: changed in 2 of the last 100 commits`,
          })),
        },
        score: 100,
      },
    },
    {
      name: "only-the-churning-hub-costs-points",
      evidence: { ...layeredRepo(), commit_history: history({ hubTouches: 15 }, HUBS.slice(-1)) },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "src/domain/hours/index.ts" },
              severity: "warn",
              message: `high fan-in: imported by ${IMPORTERS} local modules, changed in 15 of the last 100 commits`,
            },
            ...HUBS.slice(0, -1).map((hub) => ({
              location: { path: hub },
              severity: "info" as const,
              message: `high fan-in: imported by ${IMPORTERS} local modules, stable: changed in 0 of the last 100 commits`,
            })),
          ],
        },
        score: 80,
      },
    },
    {
      name: "three-churning-hubs",
      evidence: { ...layeredRepo(), commit_history: history({ hubTouches: 15 }) },
      expect: {
        reading: {
          kind: "inventory",
          items: HUBS.map((hub) => ({
            location: { path: hub },
            severity: "warn",
            message: `high fan-in: imported by ${IMPORTERS} local modules, changed in 15 of the last 100 commits`,
          })),
        },
        score: 20,
      },
    },
    {
      name: "hubs-with-shallow-history",
      evidence: { ...layeredRepo(), commit_history: history({ hubTouches: 5, commits: 5 }) },
      expect: {
        reading: {
          kind: "inventory",
          items: HUBS.map((hub) => ({
            location: { path: hub },
            severity: "info",
            message: `high fan-in: imported by ${IMPORTERS} local modules (churn unknown: 5 commits of history)`,
          })),
        },
        score: 100,
      },
    },
  ],
});
