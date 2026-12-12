import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import { gatherAll } from "../evidence/registry.js";
import { loadProjectConfig } from "../loader/config.js";
import { type LoadedCorpus, loadCorpora } from "../loader/corpus.js";
import { effectiveDimensions } from "../loader/effective-dimensions.js";
import { DEFAULT_TIERS, runProbes } from "../runner/tiered.js";
import type { FixAction, FixContext, Fixer, FixPlan, Generate, Probe } from "../sdk/types.js";
import { createGenerator } from "../util/llm.js";
import { scanContext } from "../verdict/comparison.js";

export type ApplyOptions = {
  cwd: string;
  probeId?: string;
  write?: boolean;
  withLlm?: boolean;
  llmTransport?: "api" | "cli";
  generate?: Generate;
};

type PlannedFix = {
  probe: Probe;
  fixer: Fixer;
  plan: FixPlan;
};

export async function apply(opts: ApplyOptions): Promise<{ stdout: string; exitCode: number }> {
  const config = await loadProjectConfig(opts.cwd);
  const corpus = await loadCorpora({ pins: config?.corpus });
  const fixersByProbe = indexFixers(corpus, opts.withLlm ?? false);

  const probes = filterProbes(corpus, opts.probeId, fixersByProbe);
  if (opts.probeId && probes.length === 0) {
    return {
      stdout: `repofit: no fixer registered for probe '${opts.probeId}'.\n`,
      exitCode: 2,
    };
  }
  if (probes.length === 0) {
    return { stdout: "no fixers registered in the corpus.\n", exitCode: 0 };
  }

  const evidence = await gatherAll({ cwd: opts.cwd, judge: {}, toolchain: config?.toolchain });
  const results = await runProbes(probes, evidence, {
    waivers: config?.waivers,
    includeTiers: DEFAULT_TIERS,
  });

  if (config) scanContext(results, effectiveDimensions(corpus.dimensions, config, corpus.probes));
  const usesLlm = results.some(
    (r) =>
      (!r.advisory || opts.probeId) &&
      r.score !== null &&
      r.score < 100 &&
      fixersByProbe.get(r.probe.id)?.mode === "llm",
  );
  let generate: Generate | null = null;
  if (usesLlm) {
    generate = opts.generate ?? (await createGenerator({ transport: opts.llmTransport }));
  }

  const planned: PlannedFix[] = [];
  for (const r of results) {
    if (r.advisory && !opts.probeId) continue;
    if (r.score === null || r.score >= 100) continue;
    if (r.reading.kind === "na" || r.reading.kind === "error") continue;
    const fixer = fixersByProbe.get(r.probe.id);
    if (!fixer) continue;
    const plan = await runFixer(fixer, {
      cwd: opts.cwd,
      probe: r.probe,
      reading: r.reading,
      generate,
      evidence,
    });
    if (!plan || (!plan.actions.length && !plan.notes?.length)) continue;
    planned.push({ probe: r.probe, fixer, plan });
  }

  if (planned.length === 0) {
    return { stdout: "no fixable findings.\n", exitCode: 0 };
  }

  const changes = await prepare(opts.cwd, planned);
  if (!opts.write)
    return {
      stdout:
        renderDryRun(planned) +
        changes
          .map((c) =>
            c.before === c.after
              ? `${c.message}\n`
              : createTwoFilesPatch(
                  c.before === null ? "/dev/null" : `a/${c.file}`,
                  `b/${c.file}`,
                  c.before ?? "",
                  c.after ?? "",
                ),
          )
          .join(""),
      exitCode: 0,
    };

  const summary: string[] = [];
  let applied = 0;
  let skipped = 0;
  for (const c of changes) {
    if (c.before === c.after) skipped++;
    else {
      if ((await original(c.abs)) !== c.before)
        throw new Error(`${c.file} changed during planning`);
      await writeFile(c.abs, c.after ?? "", { flag: c.before === null ? "wx" : "w" });
      applied++;
    }
    summary.push(`  ${c.id} → ${c.message}`);
  }
  for (const p of planned) summary.push(...(p.plan.notes ?? []));
  const fresh = await gatherAll({ cwd: opts.cwd, toolchain: config?.toolchain });
  const checked = await runProbes(
    planned.map((p) => p.probe),
    fresh,
    { waivers: config?.waivers },
  );
  for (const r of checked)
    summary.push(
      `Recheck ${r.probe.id} — ${r.score === 100 ? "passed" : r.score === null ? r.reading.kind : `still needs review (${r.score}/100)`}`,
    );

  const head = `applied ${applied} action${applied === 1 ? "" : "s"}${
    skipped > 0 ? ` (${skipped} skipped — file already exists or line present)` : ""
  }:\n`;
  return {
    stdout: `${head}${summary.join("\n")}\n\nRun \`repofit check\` to see your new score.\n`,
    exitCode: 0,
  };
}

function indexFixers(corpus: LoadedCorpus, preferLlm: boolean): Map<string, Fixer> {
  const out = new Map<string, Fixer>();
  for (const f of corpus.fixers) {
    if (preferLlm) {
      // Pick LLM mode over static if both are registered for the same probe.
      const existing = out.get(f.probeId);
      if (!existing || (existing.mode === "static" && f.mode === "llm")) {
        out.set(f.probeId, f);
      }
    } else if (f.mode === "static") {
      out.set(f.probeId, f);
    }
  }
  return out;
}

async function runFixer(
  fixer: Fixer,
  ctx: FixContext & { generate: Generate | null },
): Promise<FixPlan | null> {
  if (fixer.mode === "static") {
    return fixer.plan({
      probe: ctx.probe,
      cwd: ctx.cwd,
      reading: ctx.reading,
      evidence: ctx.evidence,
    });
  }
  if (!ctx.generate) {
    throw new Error(
      `apply: fixer for '${fixer.probeId}' is LLM-mode but no generator was provided`,
    );
  }
  if (fixer.preview)
    console.error(`Generator inputs for ${fixer.probeId} — ${fixer.preview(ctx).join(", ")}`);
  return fixer.plan({
    evidence: ctx.evidence,
    cwd: ctx.cwd,
    probe: ctx.probe,
    reading: ctx.reading,
    generate: ctx.generate,
  });
}

function filterProbes(
  corpus: LoadedCorpus,
  probeId: string | undefined,
  fixersByProbe: Map<string, Fixer>,
): Probe[] {
  if (probeId) return corpus.probes.filter((p) => p.id === probeId && fixersByProbe.has(p.id));
  return corpus.probes.filter((p) => fixersByProbe.has(p.id));
}

function renderDryRun(planned: PlannedFix[]): string {
  const lines: string[] = [];
  const total = planned.reduce((n, p) => n + p.plan.actions.length, 0);
  lines.push(
    `${planned.length} fixable finding${planned.length === 1 ? "" : "s"} (${total} action${
      total === 1 ? "" : "s"
    }; dry run — pass --write to apply):`,
  );
  lines.push("");
  for (const p of planned) {
    lines.push(
      `  ${p.probe.id}  →  ${p.fixer.describe}`,
      `    Recheck with repofit check --probe ${p.probe.id}`,
    );
    for (const action of p.plan.actions) {
      lines.push(`    ${describeAction(action)}`);
    }
    for (const note of p.plan.notes ?? []) {
      lines.push(`    # ${note}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function describeAction(action: FixAction): string {
  if (action.kind === "write-file") {
    const flag = action.ifMissing ? " (only if missing)" : "";
    return `+ write   ${action.path}${flag}`;
  }
  return `~ append  ${action.path}  (${action.lines.length} line${
    action.lines.length === 1 ? "" : "s"
  })`;
}

async function original(abs: string) {
  try {
    const info = await lstat(abs);
    if (!info.isFile() || info.nlink > 1)
      throw new Error(`Refusing to edit linked or nonregular file ${abs}`);
    return await readFile(abs, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

async function prepare(cwd: string, planned: PlannedFix[]) {
  const root = await realpath(cwd);
  const contents = new Map<string, string | null>();
  const changes = [];
  for (const p of planned)
    for (const action of p.plan.actions) {
      const file = action.path;
      const abs = path.resolve(root, file);
      if (
        path.isAbsolute(file) ||
        path.relative(root, abs).startsWith("..") ||
        (await realpath(path.dirname(abs))) !== path.dirname(abs)
      )
        throw new Error(`Invalid fix target ${file}`);
      const before = contents.has(abs) ? (contents.get(abs) ?? null) : await original(abs);
      let after = before;
      let message = `skipped ${file} (no change)`;
      if (action.kind === "write-file") {
        if (before === null || !action.ifMissing) after = action.content;
        if (after !== before) message = `wrote ${file}`;
      } else if (before !== null || action.createIfMissing) {
        const existing = before ?? "";
        const lines = new Set(existing.split(/\r?\n/));
        const extra = [...new Set(action.lines)].filter((l) => !lines.has(l));
        if (extra.length) {
          const end = existing.includes("\r\n") ? "\r\n" : "\n";
          after =
            existing + (existing && !existing.endsWith("\n") ? end : "") + extra.join(end) + end;
          message = `appended ${extra.length} line${extra.length === 1 ? "" : "s"} to ${file}`;
        }
      }
      contents.set(abs, after);
      changes.push({ abs, file, id: p.probe.id, before, after, message });
    }
  return changes;
}
