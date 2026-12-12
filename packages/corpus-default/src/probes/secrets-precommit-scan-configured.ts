import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { hookCommands } from "./_shared/hooks.js";
import { configuredStep, workflowFixture } from "./_shared/workflows.js";

const SECRET_TOOL_HINTS = [
  /^secretlint\b/i,
  /^gitleaks\b/i,
  /^truffle?hog\b/i,
  /^detect-secrets\b/i,
  /^ggshield\b/i,
  /^trivy\s+fs\b/i,
];

export default defineProbe({
  id: "secrets.precommit-scan-configured",
  version: "1.2.0",
  dimensions: [{ id: "safety", weight: 1 }],
  tier: "derived",
  evidence: ["node_package", "files", "size_stats", "ci_workflows"],

  rationale: `
    Looks for a scanner in pre-commit hooks, helper scripts or GitHub Actions. Configuration alone cannot establish that the tool is installed or that a failing scan blocks changes.
  `,

  remediation:
    "Scan staged changes with `gitleaks git --pre-commit --staged --redact` or your existing scanner. Run a separate CI scan and check how missing tools and nonzero exits are handled.",

  async detect(ev) {
    const { commands } = await hookCommands(ev);
    if (commands.some((c) => SECRET_TOOL_HINTS.some((p) => p.test(c))))
      return {
        kind: "predicate",
        value: true,
        detail:
          "Scanner referenced by pre-commit configuration. Installation and enforcement are unverified.",
      };
    return configuredStep(ev, SECRET_TOOL_HINTS, [
      /^(?:gitleaks|zricethezav)\/gitleaks-action@/i,
      /^trufflesecurity\/trufflehog@/i,
    ]);
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "unknown-workflow",
      evidence: { ci_workflows: { workflows: [{ path: "a.yml", raw: "invalid" }] } },
      expect: {
        reading: { kind: "na", reason: "unresolved workflow or command at a.yml" },
        score: null,
      },
    },
    {
      name: "nothing-configured",
      evidence: {
        files: [],
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
        ci_workflows: { present: false, workflows: [] },
      },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
    {
      name: "secretlint-in-husky",
      evidence: {
        files: { ".husky/pre-commit": "npx secretlint --maskSecrets '**/*'\n" },
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
        ci_workflows: { present: false, workflows: [] },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: true,
          detail:
            "Scanner referenced by pre-commit configuration. Installation and enforcement are unverified.",
        },
        score: 100,
      },
    },
    {
      name: "gitleaks-in-sourced-helper",
      evidence: {
        files: {
          ".githooks/pre-commit": 'bash "$SCRIPT_DIR/lib/secret-checks.sh"\n',
          ".githooks/lib/secret-checks.sh": "gitleaks git --pre-commit --staged --redact\n",
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 2,
          files: [
            { path: ".githooks/pre-commit", bytes: 50, lines: 5, depth: 1 },
            { path: ".githooks/lib/secret-checks.sh", bytes: 50, lines: 5, depth: 2 },
          ],
        },
        ci_workflows: { present: false, workflows: [] },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: true,
          detail:
            "Scanner referenced by pre-commit configuration. Installation and enforcement are unverified.",
        },
        score: 100,
      },
    },
    {
      name: "gitleaks-in-ci",
      evidence: {
        files: [],
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
        ci_workflows: {
          present: true,
          workflows: [
            {
              path: ".github/workflows/security.yml",
              raw: workflowFixture("uses: zricethezav/gitleaks-action@v2"),
            },
          ],
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: true,
          detail: ".github/workflows/security.yml · verify · step 1 (push)",
        },
        score: 100,
      },
    },
  ],
});
