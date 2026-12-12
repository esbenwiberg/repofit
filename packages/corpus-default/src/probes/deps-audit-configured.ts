import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { configuredStep, shellCommands, workflowFixture } from "./_shared/workflows.js";

const AUDITS = [
  /^(?:npm|pnpm|yarn|bun)\s+(?:npm\s+)?audit\b/,
  /^(?:audit-ci|better-npm-audit|pip-audit|govulncheck|dotnet-retire)\b/i,
  /^snyk\s+test\b/i,
  /^safety\s+(?:check|scan)\b/i,
  /^cargo[-\s](?:audit|deny\s+check)\b/i,
  /^(?:dependency-check|(?:\.\/)?mvn\w*\s+org\.owasp:dependency-check)/i,
  /^dotnet\s+(?:list\s+package|package\s+list)\b.*--vulnerable\b/i,
  /^bundle(?:r)?[-\s]audit\b/i,
  /^trivy\s+(?:fs|repo)\b/i,
];
const DEPENDABOT_PATHS = [".github/dependabot.yml", ".github/dependabot.yaml"];

export default defineProbe({
  id: "deps.audit-configured",
  version: "1.1.0",
  dimensions: [{ id: "safety", weight: 1 }],
  tier: "static",
  evidence: ["node_package", "files", "ci_workflows", "size_stats"],

  rationale: `
    Looks for a vulnerability audit command in a package script or GitHub Actions step. A scanner dependency or version-update schedule alone gives no evidence that vulnerabilities are checked.
  `,

  remediation:
    "Wire your audit into the relevant CI job, for example `npm audit --audit-level=high`, `pip-audit`, `govulncheck ./...` or `dotnet list package --vulnerable --include-transitive`. Verify coverage and failure handling separately from version-update automation.",

  async detect(ev) {
    const ci = configuredStep(ev, AUDITS, [
      /^github\/dependency-review-action@/i,
      /^snyk\/actions\//i,
    ]);
    if (ci.kind === "predicate" && ci.value) return ci;
    if (ev.node_package.present) {
      for (const [name, raw] of Object.entries(ev.node_package.scripts)) {
        if (shellCommands(raw).commands.some((c) => AUDITS.some((p) => p.test(c))))
          return {
            kind: "predicate",
            value: true,
            detail: `package.json#scripts.${name} (script only)`,
          };
      }
    }
    if (ci.kind === "na") return ci;
    if (DEPENDABOT_PATHS.some((path) => ev.files.has(path)))
      return {
        kind: "predicate",
        value: false,
        detail: "Dependabot version updates alone do not establish an audit",
      };
    if (
      ev.node_package.present &&
      ["audit-ci", "better-npm-audit", "snyk"].some(
        (name) => name in ev.node_package.devDependencies,
      )
    )
      return {
        kind: "predicate",
        value: false,
        detail: "Scanner dependency found without a configured audit command",
      };
    return { kind: "predicate", value: false };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "unresolved-workflow",
      evidence: { ci_workflows: { workflows: [{ path: "a.yml", raw: "invalid" }] } },
      expect: {
        reading: { kind: "na", reason: "unresolved workflow or command at a.yml" },
        score: null,
      },
    },
    {
      name: "nothing-configured",
      evidence: {
        node_package: { present: true },
        files: [],
        ci_workflows: { present: false, workflows: [] },
      },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
    {
      name: "npm-audit-in-script",
      evidence: {
        node_package: {
          present: true,
          scripts: { audit: "npm audit --audit-level=high" },
        },
        files: [],
        ci_workflows: { present: false, workflows: [] },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: true,
          detail: "package.json#scripts.audit (script only)",
        },
        score: 100,
      },
    },
    {
      name: "audit-ci-devdep",
      evidence: {
        node_package: {
          present: true,
          devDependencies: { "audit-ci": "^7.0.0" },
        },
        files: [],
        ci_workflows: { present: false, workflows: [] },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail: "Scanner dependency found without a configured audit command",
        },
        score: 0,
      },
    },
    {
      name: "govulncheck-in-ci",
      evidence: {
        node_package: { present: false },
        files: [],
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/sec.yml", raw: workflowFixture("run: govulncheck ./...") },
          ],
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: true,
          detail: ".github/workflows/sec.yml · verify · step 1 (push)",
        },
        score: 100,
      },
    },
    {
      name: "cargo-audit-in-ci",
      evidence: {
        node_package: { present: false },
        files: [],
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/audit.yml", raw: workflowFixture("run: cargo audit") },
          ],
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: true,
          detail: ".github/workflows/audit.yml · verify · step 1 (push)",
        },
        score: 100,
      },
    },
    {
      name: "dotnet-vulnerable-in-ci",
      evidence: {
        node_package: { present: false },
        files: [],
        ci_workflows: {
          present: true,
          workflows: [
            {
              path: ".github/workflows/ci.yml",
              raw: workflowFixture("run: dotnet list package --vulnerable --include-transitive"),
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
      name: "dependabot-config",
      evidence: {
        node_package: { present: false },
        files: [".github/dependabot.yml"],
        ci_workflows: { present: false, workflows: [] },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail: "Dependabot version updates alone do not establish an audit",
        },
        score: 0,
      },
    },
    {
      name: "pip-audit-in-ci",
      evidence: {
        node_package: { present: false },
        files: [],
        ci_workflows: {
          present: true,
          workflows: [
            { path: ".github/workflows/sec.yml", raw: workflowFixture("run: pip-audit") },
          ],
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: true,
          detail: ".github/workflows/sec.yml · verify · step 1 (push)",
        },
        score: 100,
      },
    },
  ],
});
