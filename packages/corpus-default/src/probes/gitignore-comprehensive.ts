import { defineProbe } from "@esbenwiberg/repofit/sdk";

import { missingCategories } from "./_shared/gitignore.js";

const PRESENT_THRESHOLD = 4;

export default defineProbe({
  id: "gitignore.comprehensive",
  version: "1.1.0",
  dimensions: [{ id: "consistency", weight: 1 }],
  tier: "derived",
  evidence: ["gitignore", "size_stats", "node_package"],

  rationale: `
    Samples local environment files, OS metadata and machine-specific editor state. Project manifests determine additional samples for dependencies and generated output. Shared editor configuration can remain tracked.
  `,

  remediation:
    "Ignore local environment files, build output, installed dependencies and machine-specific editor or OS files. Preserve shared editor settings and add `!.env.example` after `.env.*` for templates. Verify individual patterns with `git check-ignore -v`.",

  async detect(ev) {
    if (!ev.gitignore.present) return { kind: "predicate", value: false };
    const paths = ev.size_stats.files.map((f) => f.path);
    if (ev.node_package.present) paths.push("package.json");
    const { missing, covered, total } = missingCategories(paths, (path) =>
      ev.gitignore.ignores(path),
    );
    if (covered >= Math.min(PRESENT_THRESHOLD, total)) return { kind: "predicate", value: true };
    return {
      kind: "predicate",
      value: false,
      detail: `Missing coverage for ${missing.map((g) => g.name).join(", ")}`,
    };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "no-gitignore",
      evidence: { gitignore: { present: false, patterns: [] } },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
    {
      name: "comprehensive",
      evidence: {
        node_package: { present: true },
        gitignore: {
          present: true,
          patterns: ["node_modules/", "dist/", ".env", ".DS_Store", ".idea/"],
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "sparse",
      evidence: {
        gitignore: { present: true, patterns: ["node_modules/"] },
        node_package: { present: true },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail:
            "Missing coverage for local environment, OS metadata, local editor state, build output",
        },
        score: 0,
      },
    },
  ],
});
