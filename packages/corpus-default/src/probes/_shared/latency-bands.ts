import type { Band, EvidenceMap, Reading } from "@esbenwiberg/repofit/sdk";
import { incompleteCheck } from "./command-outcome.js";

export const LATENCY_BANDS: Band[] = [
  { upTo: 10_000, score: 100 },
  { upTo: 30_000, score: 80 },
  { upTo: 120_000, score: 50 },
  { upTo: 300_000, score: 20 },
  { score: 0 },
];

export async function timing(
  ev: EvidenceMap,
  phase: string,
  argv: string[],
  timeoutMs: number,
): Promise<Reading> {
  const durations: number[] = [];
  const count = ev.timingSamples ?? 1;
  for (let i = 0; i < count; i++) {
    const run = await ev.commands.run({
      argv,
      timeoutMs,
      warmup: i === 0 ? 1 : 0,
      killProcessGroup: true,
    });
    const failure = incompleteCheck(phase, run);
    if (failure) return failure;
    if (run.exitCode !== 0) return { kind: "na", reason: `${phase} exited ${run.exitCode}` };
    durations.push(run.durationMs);
  }
  ev.coverage?.(
    `${count} measured after one warm-up, ms [${durations.map((n) => Math.round(n)).join(", ")}]. Cache state unknown.`,
  );
  durations.sort((a, b) => a - b);
  return { kind: "magnitude", value: durations[Math.floor(count / 2)] ?? 0, unit: "ms" };
}
