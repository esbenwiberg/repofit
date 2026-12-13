import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { aggregate } from "../aggregator/index.js";
import { gatherAll } from "../evidence/registry.js";
import { BASELINE_FILENAME, loadBaseline } from "../loader/baseline.js";
import {
  CONFIG_FILENAME,
  DEFAULT_CONFIG,
  loadProjectConfig,
  type ProjectConfig,
  splitInclude,
} from "../loader/config.js";
import { type LoadedCorpus, loadCorpora } from "../loader/corpus.js";
import { effectiveDimensions } from "../loader/effective-dimensions.js";
import { loadReporterPlugins } from "../loader/reporters.js";
import { renderCi } from "../reporters/ci.js";
import { renderHtml } from "../reporters/html.js";
import { renderHuman } from "../reporters/human-minimal.js";
import { buildReport, type ReportInput, renderJson } from "../reporters/json.js";
import { renderMarkdown } from "../reporters/markdown.js";
import { renderSarif } from "../reporters/sarif.js";
import { workspaceSummary } from "../reporters/workspaces.js";
import { DEFAULT_TIERS, expired, runProbesDetailed } from "../runner/tiered.js";
import type { Tier } from "../sdk/types.js";
import { displayArgs, displayExecution, redact } from "../util/diagnostics.js";
import { gitHeadCommit, gitIgnoresPath } from "../util/git.js";
import { compareScan, scanContext } from "../verdict/comparison.js";
import { detectDrift } from "../verdict/drift.js";
import { computeVerdict } from "../verdict/index.js";
import { writeAcceptedBaseline, writeInitialConfig } from "./bootstrap.js";

export type OutputMode = "human" | "json" | "ci";

export type CheckOptions = {
  cwd: string;
  probe?: string | undefined;
  init?: boolean;
  accept?: boolean;
  dirty?: boolean;
  output?: OutputMode;
  artifact?: string | undefined;
  html?: string | undefined;
  sarif?: string | undefined;
  comment?: string | undefined;
  include?: string[];
  noCache?: boolean;
  profile?: "core" | "default";
  model?: string;
  timingSamples?: number;
  plan?: boolean;
  diagnostics?: boolean;
  judgeTransport?: "api" | "cli" | "openai" | "codex";
  /**
   * Pairs of `name=path` strings dispatched to reporter plugins loaded from
   * `repofit.config.json#reporters.plugins`. The reporter's render output
   * is written to the path.
   */
  reporter?: string[];
};

export async function check(opts: CheckOptions): Promise<number> {
  if (opts.timingSamples !== undefined && ![1, 3, 5].includes(opts.timingSamples))
    throw new Error("--timing-samples must be 1, 3 or 5");
  if (opts.plan && (opts.init || opts.accept))
    throw new Error("--plan cannot be used with --init or --accept");
  if (opts.accept && opts.probe) throw new Error("Cannot accept a single-probe baseline");
  if (opts.init) {
    const defaultCorpus = await loadCorpora();
    const created = await writeInitialConfig({ cwd: opts.cwd, corpus: defaultCorpus });
    console.log(
      `wrote ${CONFIG_FILENAME} (corpus pinned: ${created.corpus?.[0]?.package}@${created.corpus?.[0]?.version})`,
    );
    console.log(
      "gate mode: advisory (review scores, accept a baseline and set gate.mode to ratchet)",
    );
    return 0;
  }

  const [projectConfig, baseline] = await Promise.all([
    loadProjectConfig(opts.cwd),
    loadBaseline(opts.cwd),
  ]);
  const base = projectConfig ?? DEFAULT_CONFIG;
  const config: ProjectConfig = opts.profile
    ? { ...base, gate: { ...base.gate, profile: opts.profile } }
    : base;
  const evidence = await gatherAll({
    cwd: opts.cwd,
    judge: { model: opts.model, noCache: opts.noCache, transport: opts.judgeTransport },
    toolchain: config.toolchain,
  });
  evidence.timingSamples = opts.timingSamples ?? 1;
  if (opts.plan) {
    const { commands, ...stack } = evidence.toolchain;
    console.log(
      JSON.stringify(
        {
          cwd: resolve(opts.cwd),
          ...stack,
          workspaces: workspaceSummary(evidence.size_stats, []),
          commands: Object.fromEntries(
            Object.entries(commands).map(([k, v]) => [
              k,
              v ? { ...v, argv: displayArgs(v.argv) } : null,
            ]),
          ),
        },
        null,
        2,
      ),
    );
    return 0;
  }
  const corpus = await loadCorpora({ pins: config.corpus });
  reportCorpusOverrides(corpus, opts.output);
  reportUnknownProbeReferences(corpus, config, opts, opts.output);

  const excluded = new Set(config.gate.exclude);
  if (opts.probe && excluded.has(opts.probe)) {
    console.error(`probe '${opts.probe}' is excluded by gate.exclude in ${CONFIG_FILENAME}`);
    return 2;
  }
  const probes = corpus.probes.filter(
    (p) => !excluded.has(p.id) && (!opts.probe || p.id === opts.probe),
  );
  if (opts.probe && probes.length === 0) {
    console.error(`probe '${opts.probe}' not found in corpus '${corpus.name}'`);
    return 2;
  }

  const { includeTiers, includeProbes } = resolveInclude(opts.include, config, opts.probe);
  if (opts.probe && probes[0] && !includeTiers.has(probes[0].tier))
    throw new Error(`${opts.probe} requires --include ${probes[0].tier}`);
  const summary = await runProbesDetailed(probes, evidence, {
    waivers: config.waivers,
    includeTiers,
    includeProbes,
  });
  const results = summary.results;
  if (excluded.size && !results.length)
    throw new Error("No probes selected. Check gate.exclude and tier selection.");

  for (const r of results) {
    if (r.reading.kind === "error")
      r.reading = { ...r.reading, error: redact(r.reading.error).slice(0, 600) };
  }
  const dimensions = effectiveDimensions(corpus.dimensions, config, corpus.probes);
  const context = scanContext(results, dimensions, evidence.timingSamples);
  const errors = results
    .filter((r) => !r.advisory && r.reading.kind === "error")
    .map((r) => r.probe.id);
  const aggregated = aggregate(results, dimensions);

  if (opts.accept) {
    if (errors.length || aggregated.fitness === null)
      throw new Error(
        "Cannot accept incomplete evidence. Resolve probe errors and check tier selection.",
      );
    const probeScores: Record<string, number | null> = {};
    for (const r of results) probeScores[r.probe.id] = r.score;
    const written = await writeAcceptedBaseline({
      cwd: opts.cwd,
      corpus,
      aggregated,
      probeScores,
      context,
      allowDirty: opts.dirty,
    });
    console.log(`wrote ${BASELINE_FILENAME} (fitness: ${fmt(written.fitness)})`);
    return 0;
  }

  const paired =
    baseline && config.gate.mode === "ratchet"
      ? compareScan(results, dimensions, context, baseline)
      : null;
  const verdict = computeVerdict(
    paired?.current ?? aggregated,
    config,
    baseline && paired ? { ...baseline, dimensions: paired.comparison.before } : baseline,
  );
  const drift = detectDrift(corpus, baseline);
  drift.newProbes = drift.newProbes.filter((id) => Object.hasOwn(context, id));
  const notices = (config.waivers ?? [])
    .filter((w) => expired(w))
    .map((w) => `Expired waiver ignored for ${w.probeId} at ${w.location}`);
  if (excluded.size)
    notices.push(`Configured exclusions (gate.exclude): ${[...excluded].join(", ")}`);
  const tracked = evidence.size_stats.trackedPaths?.length;
  if (tracked !== undefined && tracked > evidence.size_stats.totalFiles)
    notices.push(
      `Inventory covers ${evidence.size_stats.totalFiles}/${tracked} tracked paths. Nonregular, unavailable or over-budget paths are omitted.`,
    );
  for (const mismatch of drift.corpusVersionMismatches)
    notices.push(
      `${mismatch.package} baseline ${mismatch.baseline}, installed ${mismatch.current}`,
    );
  if (paired) {
    const { matched, added, lost, changed } = paired.comparison;
    if (added.length || lost.length || changed.length || opts.probe)
      notices.push(
        `Ratchet compares ${matched.length} scored probes using current weights. Full scores include all active evidence.`,
      );
    if (added.length) notices.push(`New evidence excluded from ratchet — ${added.join(", ")}`);
    if (lost.length && !opts.probe)
      notices.push(`Baseline evidence absent or inactive — ${lost.join(", ")}`);
    if (changed.length)
      notices.push(`Changed probe, model, sample count or weights — ${changed.join(", ")}`);
    if (!opts.probe && paired.current.fitness === null) {
      verdict.pass = false;
      verdict.reasons.push("No comparable scored evidence");
    }
  }
  const executions = evidence.commands
    .records?.()
    .map((r) => displayExecution(r, opts.diagnostics));
  const observations = new Map<string, Set<string>>();
  for (const record of executions ?? []) {
    const key = JSON.stringify([record.cwd, ...record.argv]);
    const statuses = observations.get(key) ?? new Set<string>();
    statuses.add(record.timedOut ? "timeout" : record.exitCode === 0 ? "pass" : "failed");
    observations.set(key, statuses);
  }
  for (const [command, statuses] of observations) {
    if (statuses.has("pass") && statuses.size > 1)
      notices.push(
        `Mixed outcomes for ${command}. Rerun the same command in isolation and inspect the failing attempt with --diagnostics.`,
      );
  }
  if (errors.length) {
    const message = `Incomplete evidence — ${errors.join(", ")}`;
    if (verdict.mode === "advisory") notices.push(message);
    else {
      verdict.pass = false;
      verdict.reasons.push(message);
    }
  }
  const output = opts.output ?? "human";
  const executedMs = summary.tierWallClockMs.executed;
  const cost = executedMs > 0 ? { executedMs } : undefined;

  const reportInput: ReportInput = {
    cwd: opts.cwd,
    commit: await gitHeadCommit(opts.cwd),
    corpus,
    config: {
      gateMode: config.gate.mode,
      profile: config.gate.profile ?? "default",
      include: [...includeTiers, ...includeProbes],
    },
    aggregated,
    effectiveDimensions: dimensions,
    workspaces: workspaceSummary(evidence.size_stats, results),
    ...(executions?.length
      ? {
          runtime: {
            platform: process.platform,
            arch: process.arch,
            node: process.version,
            cache: "unknown",
          },
        }
      : {}),
    context,
    notices,
    ...(paired ? { comparison: paired.comparison } : {}),
    results,
    verdict,
    drift,
    baseline: baseline
      ? { fitness: baseline.fitness, dimensions: baseline.dimensions, probes: baseline.probes }
      : null,
    cost,
    toolchain: { stacks: evidence.toolchain.stacks, primary: evidence.toolchain.primary },
    ...(executions ? { executions } : {}),
  };

  if (opts.html) {
    await writeFile(opts.html, renderHtml(reportInput), "utf8");
  }

  if (opts.sarif) {
    await writeFile(opts.sarif, renderSarif(reportInput), "utf8");
  }

  if (opts.comment) {
    await writeFile(opts.comment, renderMarkdown(reportInput), "utf8");
  }

  const reporterOutputs = await runReporterPlugins(opts, reportInput, config);

  await warnUnignoredArtifacts(opts.cwd, [
    opts.artifact,
    opts.html,
    opts.sarif,
    opts.comment,
    ...reporterOutputs.map((r) => r.path),
  ]);

  if (output === "human") {
    for (const notice of notices) console.log(notice);
    console.log(
      renderHuman({
        aggregated,
        results,
        verdict,
        drift,
        cost,
        ...(reportInput.executions ? { executions: reportInput.executions } : {}),
        toolchain: { stacks: evidence.toolchain.stacks, primary: evidence.toolchain.primary },
      }),
    );
    printArtifactLinks(
      artifactLinks([
        ["html", opts.html],
        ["sarif", opts.sarif],
        ["comment", opts.comment],
        ...reporterOutputs.map((out) => [out.name, out.path] as const),
      ]),
      console.log,
    );
    return verdict.pass ? 0 : 1;
  }

  if (output === "json") {
    process.stdout.write(renderJson(reportInput));
    printArtifactLinks(
      artifactLinks([
        ["html", opts.html],
        ["sarif", opts.sarif],
        ["comment", opts.comment],
        ...reporterOutputs.map((out) => [out.name, out.path] as const),
      ]),
      console.error,
    );
    return verdict.pass ? 0 : 1;
  }

  const githubActions = process.env.GITHUB_ACTIONS === "true";
  const rendered = await renderCi({ ...reportInput, githubActions, artifactPath: opts.artifact });
  console.log(rendered.stdout);
  for (const line of rendered.annotations) console.log(line);
  printArtifactLinks(
    artifactLinks([
      ["json", rendered.artifactWritten],
      ["html", opts.html],
      ["sarif", opts.sarif],
      ["comment", opts.comment],
      ...reporterOutputs.map((out) => [out.name, out.path] as const),
    ]),
    console.log,
  );
  return verdict.pass ? 0 : 1;
}

/**
 * `--include` on the command line replaces `gate.include`; both name opt-in
 * tiers and opt-in probe ids. A probe selected with `--probe` runs even when
 * it is opt-in: naming it is the opt-in.
 */
function resolveInclude(
  cliInclude: string[] | undefined,
  config: ProjectConfig,
  selectedProbe: string | undefined,
): { includeTiers: ReadonlySet<Tier>; includeProbes: ReadonlySet<string> } {
  const extra = cliInclude && cliInclude.length > 0 ? cliInclude : (config.gate.include ?? []);
  const { tiers, probeIds } = splitInclude(extra);
  if (selectedProbe) probeIds.add(selectedProbe);
  return {
    includeTiers: tiers.size === 0 ? DEFAULT_TIERS : new Set<Tier>([...DEFAULT_TIERS, ...tiers]),
    includeProbes: probeIds,
  };
}

/**
 * A config that names a probe the corpus no longer ships is silently inert:
 * a disabled or waived id matches nothing, and an opt-in id includes nothing.
 * Say so, naming the replacement when the corpus records one.
 */
function reportUnknownProbeReferences(
  corpus: LoadedCorpus,
  config: ProjectConfig,
  opts: Pick<CheckOptions, "include">,
  output: OutputMode | undefined,
): void {
  if (output === "json") return;
  const known = new Set(corpus.probes.map((p) => p.id));
  const referenced = new Map<string, string>();
  for (const [dimId, dim] of Object.entries(config.dimensions ?? {})) {
    for (const id of Object.keys(dim.probes ?? {}))
      referenced.set(id, `dimensions.${dimId}.probes`);
  }
  for (const id of config.gate.exclude ?? []) referenced.set(id, "gate.exclude");
  for (const id of Object.keys(config.probes ?? {})) referenced.set(id, "probes");
  for (const w of config.waivers ?? []) referenced.set(w.probeId, "waivers");
  const include =
    opts.include && opts.include.length > 0 ? opts.include : (config.gate.include ?? []);
  for (const id of splitInclude(include).probeIds) {
    referenced.set(id, opts.include && opts.include.length > 0 ? "--include" : "gate.include");
  }
  for (const [id, where] of referenced) {
    if (known.has(id)) continue;
    const replacement = corpus.retired[id];
    const hint =
      replacement !== undefined
        ? replacement === null
          ? `removed from ${corpus.name}@${corpus.version} with no replacement`
          : `removed from ${corpus.name}@${corpus.version}; its replacement is '${replacement}'`
        : `not in ${corpus.name}@${corpus.version}`;
    console.error(`warning: ${where} names probe '${id}', which is ${hint}`);
  }
}

function fmt(n: number | null): string {
  return n === null ? "—" : n.toFixed(0);
}

function reportCorpusOverrides(corpus: LoadedCorpus, output: OutputMode | undefined): void {
  if (output === "json" || corpus.overrides.length === 0) return;
  const ids = corpus.overrides.map((o) => `${o.kind} ${o.id} (${o.from} → ${o.to})`);
  const head = ids.length === 1 ? "corpus override:" : `corpus overrides (${ids.length}):`;
  console.error(head);
  for (const line of ids) console.error(`  ${line}`);
}

/**
 * repofit's own report artifacts land in the working tree. If git doesn't
 * ignore them, tree-scanning probes (format.clean, lint, …) pick them up on
 * the next run — repofit tripping its own probes on its own output. Warn so
 * the false signal is obvious and fixable.
 */
type ReporterDispatch = { name: string; path: string };
type ArtifactLink = { label: string; path: string; href: string };

function artifactLinks(
  entries: ReadonlyArray<readonly [string, string | undefined]>,
): ArtifactLink[] {
  return entries.flatMap(([label, path]) =>
    path ? [{ label, path, href: pathToFileURL(resolve(path)).href }] : [],
  );
}

function printArtifactLinks(
  links: ReadonlyArray<ArtifactLink>,
  write: (line: string) => void,
): void {
  if (links.length === 0) return;
  write("");
  write(links.length === 1 ? "report artifact:" : "report artifacts:");
  for (const link of links) write(`  ${link.label.padEnd(8)} ${link.href}`);
}

async function runReporterPlugins(
  opts: CheckOptions,
  reportInput: ReportInput,
  config: ProjectConfig,
): Promise<ReporterDispatch[]> {
  if (!opts.reporter || opts.reporter.length === 0) return [];

  const dispatches: ReporterDispatch[] = [];
  for (const spec of opts.reporter) {
    const eq = spec.indexOf("=");
    if (eq <= 0 || eq === spec.length - 1) {
      throw new Error(`--reporter expects 'name=path', got '${spec}'`);
    }
    dispatches.push({ name: spec.slice(0, eq), path: spec.slice(eq + 1) });
  }

  const loaded = await loadReporterPlugins(config.reporters?.plugins);
  const byName = new Map(loaded.map((l) => [l.reporter.name, l]));

  for (const d of dispatches) {
    const entry = byName.get(d.name);
    if (!entry) {
      const known =
        [...byName.keys()].sort().join(", ") ||
        "(none — declare in repofit.config.json#reporters.plugins)";
      throw new Error(`no reporter named '${d.name}' is registered. Known: ${known}`);
    }
    const output = await entry.reporter.render({
      cwd: reportInput.cwd,
      report: buildReport(reportInput),
      options: entry.options,
    });
    await writeFile(d.path, output, "utf8");
  }
  return dispatches;
}

async function warnUnignoredArtifacts(
  cwd: string,
  paths: ReadonlyArray<string | undefined>,
): Promise<void> {
  const unignored: string[] = [];
  for (const path of paths) {
    if (!path) continue;
    if ((await gitIgnoresPath(cwd, path)) === false) unignored.push(path);
  }
  if (unignored.length === 0) return;

  const noun = unignored.length === 1 ? "an output artifact" : "output artifacts";
  console.error(`\nwarning: wrote ${noun} that git does not ignore:`);
  for (const path of unignored) console.error(`  ${path}`);
  console.error(
    "These files stay in the working tree, so tree-scanning probes (format.clean,\n" +
      "lint, …) will read them on the next run — a false signal about your codebase.\n" +
      "Add them to .gitignore, or write reports into an already-ignored dir (e.g. .repofit/).",
  );
}
