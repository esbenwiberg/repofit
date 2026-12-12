import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { configuredStep, workflowFixture } from "./_shared/workflows.js";

const BUILD_COMMAND_HINTS = [
  /^(?:npm|bun)\s+(?:run\s+)?build\b/,
  /^yarn\s+(?:run\s+)?build\b/,
  /^pnpm\s+(?:run\s+)?build\b/,
  /^go\s+build\b/,
  /^cargo\s+build\b/,
  /^dotnet\s+build\b/,
  /^mvn\s+(?:compile|package|verify|install)\b/,
  /^gradle\s+(?:build|assemble)\b/,
  /^python\s+-m\s+build\b/,
  /^vite\s+build\b/,
  /^tsup\b/,
  /^turbo\s+(?:run\s+)?build\b/,
  /^nx\s+(?:run-many\s+)?(?:--target=)?build\b/,
];

export default defineProbe({
  id: "ci.runs-build",
  version: "1.1.0",
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "derived",
  evidence: ["ci_workflows", "size_stats"],

  rationale: `
    Looks for a configured build command in GitHub Actions jobs triggered by a push, pull request or merge group. Ignores comments, disabled steps and allowed failures. Branch filters and runtime conditions may still prevent a run. Requiring a check before merging is a separate setting.
  `,

  remediation:
    "Add a build step to the job that verifies your changes, for example `run: npm run build` in a Node project. Verify that a failing step blocks the job. If another provider owns this check, review its run directly.",

  async detect(ev) {
    return configuredStep(ev, BUILD_COMMAND_HINTS, [], true);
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
      name: "workflow-runs-npm-build",
      evidence: {
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/ci.yml", raw: workflowFixture("run: npm run build") },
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
      name: "workflow-runs-cargo-build",
      evidence: {
        ci_workflows: {
          present: true,
          workflows: [
            {
              path: ".github/workflows/ci.yml",
              raw: workflowFixture("run: cargo build --release"),
            },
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
      name: "workflow-runs-dotnet-build",
      evidence: {
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/ci.yml", raw: workflowFixture("run: dotnet build") },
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
      name: "workflow-no-build",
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
