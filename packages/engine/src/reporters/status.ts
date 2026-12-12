import type { ProbeResult } from "../runner/tiered.js";

export function needsFix(r: ProbeResult): boolean {
  return !r.advisory && r.score !== null && r.score < 100;
}

export function passes(r: ProbeResult): boolean {
  return r.score !== null && r.score >= 50;
}
