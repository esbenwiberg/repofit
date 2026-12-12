import { type Aggregated, aggregate } from "../aggregator/index.js";
import type { Baseline, ProbeContext } from "../loader/baseline.js";
import type { EffectiveDimension } from "../loader/effective-dimensions.js";
import type { ProbeResult } from "../runner/tiered.js";

export function scanContext(results: ProbeResult[], dimensions: EffectiveDimension[], samples = 1) {
  const context: Record<string, ProbeContext> = {};
  for (const r of results) {
    const weights: Record<string, number> = {};
    for (const assignment of r.probe.dimensions) {
      const dim = dimensions.find((d) => d.id === assignment.id);
      if (dim)
        weights[dim.id] =
          dim.overrides?.find((o) => o.probeId === r.probe.id)?.weight ?? assignment.weight;
    }
    if (!Object.values(weights).some((w) => w > 0)) r.advisory = true;
    context[r.probe.id] = {
      version: r.probe.version,
      tier: r.probe.tier,
      weights,
      ...(r.probe.id.startsWith("latency.") && r.probe.tier === "executed" ? { samples } : {}),
      ...(r.reading.kind === "judge" ? { model: r.reading.model } : {}),
    };
  }
  return context;
}

function scores(a: Aggregated) {
  return Object.fromEntries(a.dimensions.map((d) => [d.id, d.score]));
}

export function compareScan(
  results: ProbeResult[],
  dims: EffectiveDimension[],
  context: Record<string, ProbeContext>,
  baseline: Baseline,
) {
  const added: string[] = [],
    lost: string[] = [],
    changed: string[] = [];
  const common = results.filter((r) => {
    const id = r.probe.id;
    const prior = baseline.context?.[id];
    const now = context[id];
    if (
      prior &&
      now &&
      (prior.version !== now.version ||
        prior.tier !== now.tier ||
        prior.model !== now.model ||
        prior.samples !== now.samples ||
        JSON.stringify(prior.weights) !== JSON.stringify(now.weights))
    )
      changed.push(id);
    if (r.score === null || r.advisory) return false;
    if (
      typeof baseline.probes[id] !== "number" ||
      (prior &&
        now &&
        (prior.model !== now.model || prior.tier !== now.tier || prior.samples !== now.samples)) ||
      (prior && !Object.values(prior.weights).some((w) => w > 0))
    ) {
      added.push(id);
      return false;
    }
    return true;
  });
  const matched = common.map((r) => r.probe.id);
  for (const [id, value] of Object.entries(baseline.probes)) {
    const prior = baseline.context?.[id];
    if (
      value !== null &&
      !matched.includes(id) &&
      (!prior || Object.values(prior.weights).some((w) => w > 0))
    )
      lost.push(id);
  }
  const current = aggregate(common, dims);
  const before = aggregate(
    common.map((r) => ({ ...r, score: baseline.probes[r.probe.id] ?? null })),
    dims,
  );
  return {
    current,
    comparison: { matched, added, lost, changed, before: scores(before), current: scores(current) },
  };
}
