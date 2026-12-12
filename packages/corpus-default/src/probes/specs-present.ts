import { defineProbe } from "@esbenwiberg/repofit/sdk";

import { discoverSpecs } from "./_shared/spec-discovery.js";

export default defineProbe({
  id: "specs.present",
  version: "1.1.0",
  dimensions: [{ id: "context", weight: 1 }],
  tier: "derived",
  evidence: ["files", "size_stats"],

  rationale:
    "Checked-in criteria, contracts and examples give agents a way to verify a feature. Remote issue contents are outside this scan.",
  remediation:
    "Point contributors to the relevant issue or contract. Keep a representative input, expected result and failure case in a spec, README acceptance section or executable example. Projects using only external trackers can disable this policy.",

  async detect(ev) {
    if (ev.size_stats.files.length && ev.size_stats.files.every((file) => file.generated))
      return { kind: "na", reason: "only generated files available" };
    return { kind: "predicate", value: (await discoverSpecs(ev)).length > 0 };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "generated-only",
      evidence: { size_stats: { files: [{ path: "openapi.json", generated: true }] } },
      expect: { reading: { kind: "na", reason: "only generated files available" }, score: null },
    },
    {
      name: "checked-in-api-contract",
      evidence: { size_stats: { files: [{ path: "api/openapi.yaml" }] } },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "specs-dir-with-md",
      evidence: {
        files: ["specs", "specs/auth.md"],
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "specs/auth.md", bytes: 100, lines: 10, depth: 1 }],
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "specify-dir",
      evidence: {
        files: [".specify", ".specify/login.md"],
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: ".specify/login.md", bytes: 100, lines: 10, depth: 1 }],
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "no-specs",
      evidence: {
        files: [],
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
      },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
  ],
});
