import type { Fixture } from "@esbenwiberg/repofit/sdk";

// Keep the simulated judgment separate from the sample or inference label
// supplied by the probe itself.
export function weakEvidence(
  files: Record<string, string>,
  prefix: string,
  rationale: string,
): Fixture {
  const judge = { score: 20, model: "fixture", perCriterion: {}, rationale };
  return {
    name: "weak-evidence",
    evidence: { judge, files, size_stats: { files: Object.keys(files).map((path) => ({ path })) } },
    expect: {
      reading: { kind: "judge", ...judge, rationale: [prefix, rationale].join(". ") },
      score: 20,
    },
  };
}
