import { fileExists } from "@esbenwiberg/repofit/sdk/recipes";

export default fileExists({
  id: "editorconfig.present",
  version: "1.0.0",
  dimensions: [{ id: "consistency", weight: 1 }],
  rationale: `
    .editorconfig declares indentation, line endings, and final-newline
    rules in a form every editor (and agent) can read. Without it, agents
    guess from surrounding code and may produce diffs that flicker
    formatting across files.
  `,
  remediation:
    "Check the existing formatter and project policy. When editors need a shared fallback, preview a matching .editorconfig with repofit apply --probe editorconfig.present and check a representative diff.",
  path: ".editorconfig",
});
