import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { configuredStep, workflowFixture } from "./_shared/workflows.js";

const TEST_COMMAND_HINTS = [
  /^(?:npm|bun)\s+(?:run\s+)?test\b/,
  /^(?:npm|bun)\s+t\b/,
  /^yarn\s+(?:run\s+)?test\b/,
  /^pnpm\s+(?:run\s+)?test\b/,
  /^vitest\b/,
  /^jest\b/,
  /^mocha\b/,
  /^pytest\b/,
  /^dotnet\s+test\b/,
  /^go\s+test\b/,
  /^cargo\s+test\b/,
];

export default defineProbe({
  id: "ci.runs-tests",
  version: "1.1.0",
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "derived",
  evidence: ["ci_workflows", "size_stats"],

  rationale: `
    Looks for a configured test command in GitHub Actions jobs triggered by a push, pull request or merge group. Ignores comments, disabled steps and allowed failures. Branch filters and runtime conditions may still prevent a run. Requiring a check before merging is a separate setting.
  `,

  remediation:
    "Add a test step to the job that verifies your changes, for example `run: npm test` in a Node project. Verify that a failing step blocks the job. If another provider owns this check, review its run directly.",

  async detect(ev) {
    return configuredStep(ev, TEST_COMMAND_HINTS, [], true);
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
      name: "workflow-runs-vitest",
      evidence: {
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/ci.yml", raw: workflowFixture("run: npx vitest run") },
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
      name: "workflow-no-tests",
      evidence: {
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/lint.yml", raw: workflowFixture("run: npm run lint") },
          ],
        },
      },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
  ],
});
