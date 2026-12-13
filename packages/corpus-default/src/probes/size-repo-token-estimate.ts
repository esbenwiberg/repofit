import { defineProbe } from "@esbenwiberg/repofit/sdk";

const CHARS_PER_TOKEN = 4;

export default defineProbe({
  id: "size.repo-token-estimate",
  version: "1.1.1",
  dimensions: [{ id: "cost", weight: 1 }],
  tier: "derived",
  evidence: ["size_stats"],

  rationale: `
    Tracked text bytes divided by a rough chars-per-token constant is a
    crude but stable proxy for "how expensive is full-repo context here?".
    The bands are coarse on purpose: precision matters less than separating
    cheap, moderate, expensive, and genuinely huge full-repo context loads.
    Binary blobs and generated files (lockfiles, \`linguist-generated\`) are excluded from the
    total — they bloat the byte count without ever entering an agent's context.
  `,

  remediation:
    "Bytes divided by four estimates broad context. Check which files a task actually reads, route to smaller relevant sections, and mark generated outputs accurately. Preserve meaningful boundaries.",

  async detect(ev) {
    if (ev.size_stats.source === "none") {
      return { kind: "na", reason: "no git working tree" };
    }
    const effectiveBytes = ev.size_stats.totalBytesEffective ?? ev.size_stats.totalBytes;
    const tokens = Math.round(effectiveBytes / CHARS_PER_TOKEN);
    return { kind: "magnitude", value: tokens, unit: "tokens" };
  },

  score: {
    kind: "magnitude",
    direction: "negative",
    bands: [
      { upTo: 50_000, score: 100 },
      { upTo: 300_000, score: 80 },
      { upTo: 600_000, score: 70 },
      { upTo: 1_000_000, score: 50 },
      { upTo: 5_000_000, score: 20 },
      { score: 0 },
    ],
  },

  fixtures: [
    {
      name: "no-inventory",
      evidence: { size_stats: { source: "none", files: [] } },
      expect: { reading: { kind: "na", reason: "no git working tree" }, score: null },
    },
    {
      name: "tiny-repo",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 40_000,
          totalFiles: 5,
          totalBytesEffective: 40_000,
          totalFilesEffective: 5,
          files: [],
        },
      },
      expect: { reading: { kind: "magnitude", value: 10_000, unit: "tokens" }, score: 100 },
    },
    {
      name: "medium-repo",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 2_000_000,
          totalFiles: 200,
          totalBytesEffective: 2_000_000,
          totalFilesEffective: 200,
          files: [],
        },
      },
      expect: { reading: { kind: "magnitude", value: 500_000, unit: "tokens" }, score: 70 },
    },
    {
      name: "lockfile-doesnt-count",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 500_000,
          totalFiles: 10,
          totalBytesEffective: 40_000,
          totalFilesEffective: 9,
          files: [],
        },
      },
      expect: { reading: { kind: "magnitude", value: 10_000, unit: "tokens" }, score: 100 },
    },
  ],
});
