import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { configuredStep, workflowFixture } from "./_shared/workflows.js";

const LINT_COMMAND_HINTS = [
  /^(?:npm|bun)\s+(?:run\s+)?lint\b/,
  /^yarn\s+(?:run\s+)?lint\b/,
  /^pnpm\s+(?:run\s+)?lint\b/,
  /^biome\s+(?:check|lint)\b/i,
  /^eslint\b/,
  /^oxlint\b/,
  /^ruff\s+check\b/i,
  /^flake8\b/,
  /^pylint\b/,
  /^golangci-lint\b/,
  /^go\s+vet\b/,
  /^cargo\s+clippy\b/,
  /^mvn\s+checkstyle:check\b/,
  /^gradle\s+(?:check|checkstyle)\b/,
  /^rubocop\b/i,
  /^standardrb\b/i,
];

export default defineProbe({
  id: "ci.runs-lint",
  version: "1.1.0",
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "derived",
  evidence: ["ci_workflows", "size_stats"],

  rationale: `
    Looks for a configured lint command in GitHub Actions jobs triggered by a push, pull request or merge group. Ignores comments, disabled steps and allowed failures. Branch filters and runtime conditions may still prevent a run. Requiring a check before merging is a separate setting.
  `,

  remediation:
    "Add a lint step to the job that verifies your changes, for example `run: npm run lint` in a Node project. Verify that a failing step blocks the job. If another provider owns this check, review its run directly.",

  async detect(ev) {
    return configuredStep(ev, LINT_COMMAND_HINTS, [], true);
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "other-provider",
      evidence: { size_stats: { files: [{ path: ".gitlab-ci.yml" }] } },
      expect: { reading: { kind: "na", reason: "cannot inspect GitLab CI steps" }, score: null },
    },
    {
      name: "no-workflows",
      evidence: { ci_workflows: { present: false, workflows: [] } },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
    {
      name: "workflow-runs-biome",
      evidence: {
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/ci.yml", raw: workflowFixture("run: npx biome check .") },
          ],
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: true,
          detail: ".github/workflows/ci.yml · verify · step 1 (push)",
        },
        score: 100,
      },
    },
    {
      name: "workflow-runs-npm-lint",
      evidence: {
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/ci.yml", raw: workflowFixture("run: npm run lint") },
          ],
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: true,
          detail: ".github/workflows/ci.yml · verify · step 1 (push)",
        },
        score: 100,
      },
    },
    {
      name: "workflow-no-lint",
      evidence: {
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/test.yml", raw: workflowFixture("run: npm test") },
          ],
        },
      },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
  ],
});
