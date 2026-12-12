import type { Reading } from "@esbenwiberg/repofit/sdk";

// A missing executable, timeout or lost process cannot establish whether a
// configured check would have passed. Do not copy raw output into a reading.
export function incompleteCheck(
  phase: string,
  run: { timedOut: boolean; exitCode: number | null },
): Reading | undefined {
  if (run.timedOut) return { kind: "error", error: `${phase} command timed out` };
  if (run.exitCode === null)
    return {
      kind: "error",
      error: `${phase} command could not start or ended without an exit code`,
    };
  return undefined;
}
