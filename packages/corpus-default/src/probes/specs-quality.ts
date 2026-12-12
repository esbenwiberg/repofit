import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { sampleSize } from "./_shared/sampling.js";
import { excerpt } from "./_shared/test-discovery.js";
import { weakEvidence } from "./_shared/verification-fixture.js";

const PROBE_VERSION = "1.1.0";
const MAX_SPECS = 4;
const MAX_CHARS_PER_SPEC = 4_000;
const MAX_INPUT_CHARS = 18_000;

import { discoverSpecs } from "./_shared/spec-discovery.js";

const RUBRIC = {
  task: "Judge only the sampled excerpts. Accept contracts, issues and examples without prescribed headings. Assess whether the visible criteria would let a coding agent build a feature correctly without further back-and-forth — and whether they'd recognize when the agent's work is done.",
  criteria: [
    {
      id: "description",
      description:
        "Does each spec actually describe what's being built — the user-facing behaviour, who it's for, what problem it solves? A title and one-liner score low; a clear narrative of the feature scores high.",
    },
    {
      id: "design",
      description:
        "Are the affected interfaces, data shapes or user flows clear from the prose, schema or examples?",
    },
    {
      id: "acceptance",
      description:
        "Are there acceptance criteria or test cases — concrete, checkable statements the agent (and reviewer) can verify? Vague 'works well' / 'feels nice' criteria score low; a numbered list of 'when X then Y' statements scores high.",
    },
    {
      id: "consistency",
      description:
        "Are the examples and contracts internally consistent and easy to navigate? Different formats are acceptable.",
    },
  ],
} as const;

export default defineProbe({
  id: "specs.quality",
  version: PROBE_VERSION,
  dimensions: [{ id: "context", weight: 1 }],
  tier: "reasoned",
  evidence: ["files", "size_stats", "judge"],

  rationale:
    "Sample local specifications, contracts and acceptance examples for checkable behavior. Omitted material may provide additional context.",
  remediation:
    "Check the complete document. Clarify who relies on the feature, the relevant interface, an expected outcome and a failure case in the existing format.",

  async detect(ev) {
    const specPaths = await discoverSpecs(ev);
    if (specPaths.length === 0) {
      return { kind: "na", reason: "no feature specs found" };
    }

    const sampled: { path: string; text: string }[] = [];
    let totalChars = 0;
    for (const p of specPaths) {
      if (sampled.length >= MAX_SPECS) break;
      const text = await ev.files.readText(p);
      if (!text) continue;
      const slice = excerpt(text, MAX_CHARS_PER_SPEC);
      sampled.push({ path: p, text: slice });
      totalChars += slice.length;
      if (totalChars >= MAX_INPUT_CHARS) break;
    }

    if (sampled.length === 0) {
      return { kind: "na", reason: "spec files declared but unreadable" };
    }

    const coverage = `Sampled ${sampleSize(sampled.length, specPaths.length, "spec")}`;
    const input = `${coverage}\n${sampled.map((s) => `# ${s.path}\n\n${s.text}`).join("\n\n---\n\n")}`;
    const result = await ev.judge.score({
      probeId: "specs.quality",
      probeVersion: PROBE_VERSION,
      input,
      rubric: RUBRIC,
    });

    return {
      kind: "judge",
      score: result.score,
      perCriterion: result.perCriterion,
      rationale: `${coverage}. ${result.rationale}`,
      model: result.model,
    };
  },

  score: { kind: "judge" },

  fixtures: [
    weakEvidence(
      { "specs/login.md": "Improve login." },
      "Sampled 1 of 1 spec",
      "No observable acceptance condition.",
    ),
    {
      name: "no-specs",
      evidence: {
        files: [],
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
      },
      expect: { reading: { kind: "na", reason: "no feature specs found" }, score: null },
    },
    {
      name: "strong-specs",
      evidence: {
        files: {
          "specs/login.md":
            "# Login\n\n## Problem\nUsers can't sign in.\n## Design\nForm + POST /login.\n## Acceptance\n- given valid creds, returns 200.\n",
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 200,
          totalFiles: 2,
          files: [
            { path: "specs", bytes: 0, lines: 0, depth: 0 },
            { path: "specs/login.md", bytes: 200, lines: 15, depth: 1 },
          ],
        },
        judge: {
          score: 80,
          perCriterion: {
            description: 80,
            design: 80,
            acceptance: 80,
            consistency: 80,
          },
          rationale: "Problem stated, design sketched, acceptance criteria concrete.",
          model: "fixture",
        },
      },
      expect: {
        reading: {
          kind: "judge",
          score: 80,
          perCriterion: {
            description: 80,
            design: 80,
            acceptance: 80,
            consistency: 80,
          },
          rationale:
            "Sampled 1 of 1 spec. Problem stated, design sketched, acceptance criteria concrete.",
          model: "fixture",
        },
        score: 80,
      },
    },
  ],
});
