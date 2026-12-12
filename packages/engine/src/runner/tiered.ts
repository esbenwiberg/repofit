import type { Waiver } from "../loader/config.js";
import { score } from "../scorer/index.js";
import {
  type EvidenceMap,
  type Location,
  type Probe,
  type Reading,
  TIERS,
  type Tier,
} from "../sdk/types.js";
import { errorMessage } from "../util/error-message.js";
import { startTimer } from "../util/timing.js";

export type ProbeResult = {
  probe: Probe;
  reading: Reading;
  score: number | null;
  durationMs?: number;
  waived?: Location[];
  advisory?: boolean;
  coverage?: string[];
  judgeInput?: { characters: number; fromCache: boolean };
};

export type RunOptions = {
  waivers?: Waiver[];
  includeTiers?: ReadonlySet<Tier>;
  /** Ids of opt-in probes to run; an opt-in probe not listed here is skipped. */
  includeProbes?: ReadonlySet<string>;
};

export type RunSummary = {
  results: ProbeResult[];
  tierWallClockMs: Record<Tier, number>;
};

export const DEFAULT_TIERS: ReadonlySet<Tier> = new Set(
  TIERS.filter((t) => t !== "executed" && t !== "reasoned"),
);

export async function runProbes(
  probes: Probe[],
  evidence: EvidenceMap,
  opts: RunOptions = {},
): Promise<ProbeResult[]> {
  return (await runProbesDetailed(probes, evidence, opts)).results;
}

export async function runProbesDetailed(
  probes: Probe[],
  evidence: EvidenceMap,
  opts: RunOptions = {},
): Promise<RunSummary> {
  const waiversByProbe = groupWaivers(opts.waivers ?? []);
  const include = opts.includeTiers ?? DEFAULT_TIERS;
  const includeProbes = opts.includeProbes ?? new Set<string>();
  const eligible = probes.filter(
    (p) => include.has(p.tier) && (!p.optIn || includeProbes.has(p.id)),
  );
  const buckets = groupByTier(eligible);
  const results: ProbeResult[] = [];
  const tierWallClockMs = emptyTierMap();
  for (const tier of TIERS) {
    const bucket = buckets.get(tier);
    if (!bucket || bucket.length === 0) continue;
    const elapsed = startTimer();
    const tierResults =
      tier === "executed"
        ? await runSerial(bucket, evidence, waiversByProbe)
        : await Promise.all(bucket.map((p) => runOne(p, evidence, waiversByProbe.get(p.id) ?? [])));
    tierWallClockMs[tier] = elapsed();
    results.push(...tierResults);
  }
  return { results, tierWallClockMs };
}

async function runSerial(
  probes: Probe[],
  evidence: EvidenceMap,
  waiversByProbe: Map<string, Waiver[]>,
): Promise<ProbeResult[]> {
  const out: ProbeResult[] = [];
  for (const probe of probes) {
    out.push(await runOne(probe, evidence, waiversByProbe.get(probe.id) ?? []));
  }
  return out;
}

function emptyTierMap(): Record<Tier, number> {
  const out = {} as Record<Tier, number>;
  for (const t of TIERS) out[t] = 0;
  return out;
}

function groupByTier(probes: Probe[]): Map<Tier, Probe[]> {
  const buckets = new Map<Tier, Probe[]>();
  for (const probe of probes) {
    const bucket = buckets.get(probe.tier);
    if (bucket) bucket.push(probe);
    else buckets.set(probe.tier, [probe]);
  }
  return buckets;
}

function groupWaivers(waivers: Waiver[]): Map<string, Waiver[]> {
  const out = new Map<string, Waiver[]>();
  for (const w of waivers) {
    const bucket = out.get(w.probeId);
    if (bucket) bucket.push(w);
    else out.set(w.probeId, [w]);
  }
  return out;
}

async function runOne(
  probe: Probe,
  evidence: EvidenceMap,
  waivers: Waiver[],
): Promise<ProbeResult> {
  const elapsed = startTimer();
  let reading: Reading;
  const coverage: string[] = [];
  let judgeInput: ProbeResult["judgeInput"];
  try {
    const scope = { ...evidence, coverage: (detail: string) => coverage.push(detail) };
    reading = await probe.detect(
      probe.tier !== "reasoned"
        ? scope
        : {
            ...scope,
            judge: {
              ...evidence.judge,
              async score(req) {
                const response = await evidence.judge.score(req);
                judgeInput = { characters: req.input.length, fromCache: response.fromCache };
                return response;
              },
            },
          },
    );
  } catch (err) {
    return {
      probe,
      reading: { kind: "error", error: errorMessage(err) },
      score: null,
      durationMs: elapsed(),
    };
  }

  const waived: Location[] = [];
  const filtered = applyWaivers(reading, waivers, waived);

  try {
    const result = score(filtered, probe.score);
    return {
      probe,
      reading: filtered,
      ...(judgeInput ? { judgeInput } : {}),
      ...(coverage.length ? { coverage } : {}),
      ...(waived.length ? { waived } : {}),
      score: result,
      durationMs: elapsed(),
    };
  } catch (err) {
    return {
      probe,
      reading: { kind: "error", error: `scoring failed: ${errorMessage(err)}` },
      score: null,
      durationMs: elapsed(),
    };
  }
}

export function expired(w: Waiver, today = new Date().toISOString().slice(0, 10)): boolean {
  return !!w.expires && w.expires.slice(0, 10) < today;
}

export function applyWaivers(
  reading: Reading,
  waivers: Waiver[],
  waived: Location[] = [],
): Reading {
  if (!waivers.length) return reading;
  const active = waivers.filter((w) => !expired(w));
  function keep(loc: Location): boolean {
    if (!active.some((w) => matchesWaiver(w, loc))) return true;
    waived.push(loc);
    return false;
  }
  if (reading.kind === "inventory")
    return { ...reading, items: reading.items.filter((item) => keep(item.location)) };
  if (reading.kind === "count" && reading.samples) {
    const samples = reading.samples.filter(keep);
    return {
      ...reading,
      value: Math.max(0, reading.value - (reading.samples.length - samples.length)),
      samples,
    };
  }
  return reading;
}

function matchesWaiver(waiver: Waiver, loc: Location): boolean {
  if (waiver.location === loc.path) return true;
  const suffix = /:(\d+)$/.exec(waiver.location);
  if (!suffix || !loc.range || waiver.location.slice(0, suffix.index) !== loc.path) return false;
  const line = Number(suffix[1]);
  return line >= loc.range.startLine && line <= (loc.range.endLine ?? loc.range.startLine);
}
