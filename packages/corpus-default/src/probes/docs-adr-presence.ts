import type { Location } from "@esbenwiberg/repofit/sdk";
import { defineProbe } from "@esbenwiberg/repofit/sdk";

import { decisionPath } from "./_shared/agent-decisions.js";

export default defineProbe({
  id: "docs.adr-presence",
  version: "1.1.0",
  dimensions: [{ id: "context", weight: 1 }],
  tier: "derived",
  evidence: ["size_stats"],

  rationale: `
    Decision records preserve rationale for future contributors. File counts
    only describe recognizable documentation conventions.
  `,
  remediation:
    "Link your decision log from the project guide. For consequential choices, capture the context, alternatives, outcome and tradeoffs in a format maintainers use.",

  async detect(ev) {
    if (ev.size_stats.source === "none") {
      return { kind: "na", reason: "no git working tree" };
    }
    const samples: Location[] = [];
    for (const f of ev.size_stats.files) {
      if (f.bytes > 0 && decisionPath(f.path)) {
        samples.push({ path: f.path });
      }
    }
    return { kind: "count", value: samples.length, samples: samples.slice(0, 5) };
  },

  score: {
    kind: "count",
    direction: "positive",
    bands: [{ upTo: 0, score: 0 }, { upTo: 2, score: 30 }, { upTo: 5, score: 70 }, { score: 100 }],
  },

  fixtures: [
    {
      name: "no-index",
      evidence: { size_stats: { source: "none" } },
      expect: { reading: { kind: "na", reason: "no git working tree" }, score: null },
    },
    {
      name: "architecture-decisions",
      evidence: {
        size_stats: {
          files: ["README", "template", "one", "two", "three", "four", "five", "six"].map(
            (name) => ({
              path: `docs/architecture/decisions/${name}.adoc`,
              bytes: 100,
              depth: 3,
              lines: 2,
            }),
          ),
        },
      },
      expect: {
        reading: {
          kind: "count",
          value: 6,
          samples: ["one", "two", "three", "four", "five"].map((name) => ({
            path: `docs/architecture/decisions/${name}.adoc`,
          })),
        },
        score: 100,
      },
    },
    {
      name: "no-adrs",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 0,
          totalFiles: 1,
          files: [{ path: "src/x.ts", bytes: 1, lines: 1, depth: 2 }],
        },
      },
      expect: { reading: { kind: "count", value: 0, samples: [] }, score: 0 },
    },
    {
      name: "three-adrs",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 0,
          totalFiles: 3,
          files: [
            { path: "docs/adr/0001-intro.md", bytes: 1, lines: 1, depth: 3 },
            { path: "docs/adr/0002-stack.md", bytes: 1, lines: 1, depth: 3 },
            { path: "docs/adr/0003-license.md", bytes: 1, lines: 1, depth: 3 },
          ],
        },
      },
      expect: {
        reading: {
          kind: "count",
          value: 3,
          samples: [
            { path: "docs/adr/0001-intro.md" },
            { path: "docs/adr/0002-stack.md" },
            { path: "docs/adr/0003-license.md" },
          ],
        },
        score: 70,
      },
    },
  ],
});
