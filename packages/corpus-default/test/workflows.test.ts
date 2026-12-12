import type { EvidenceMap } from "@esbenwiberg/repofit/sdk";
import { describe, expect, it } from "vitest";
import { probes } from "../src/index.js";
import { workflowFixture } from "../src/probes/_shared/workflows.js";

const phases = probes.filter((probe) => probe.id.startsWith("ci.runs-"));
const checks = probes.filter(
  (probe) =>
    phases.includes(probe) ||
    ["deps.audit-configured", "secrets.precommit-scan-configured"].includes(probe.id),
);
const commands =
  "npm test && npm run build && npm run lint && npm run typecheck && npm audit && gitleaks dir .";

function evidence(main: string, called?: string) {
  const workflows = [{ path: ".github/workflows/main.yml", raw: main }];
  if (called) workflows.push({ path: ".github/workflows/called.yml", raw: called });
  return {
    ci_workflows: { present: true, workflows },
    node_package: { present: false },
    files: { has: () => false, readText: async () => undefined },
    size_stats: { files: [] },
  } as unknown as EvidenceMap;
}

describe("configured CI steps", () => {
  it.each([
    ["comment", `# ${commands}\n${workflowFixture("run: echo ok")}`],
    [
      "availability checks",
      workflowFixture(
        "run: gitleaks version && npm audit --help && tsc --version && eslint --version && npm test --help && vite build --help",
      ),
    ],
    ["name", workflowFixture(`name: ${commands}\n        run: echo ok`)],
    ["log", workflowFixture(`run: echo '${commands}'`)],
    [
      "disabled job",
      workflowFixture(`run: ${commands}`).replace("runs-on:", "if: false\n    runs-on:"),
    ],
    ["disabled step", workflowFixture(`if: \${{ false }}\n        run: ${commands}`)],
    ["nonblocking step", workflowFixture(`continue-on-error: true\n        run: ${commands}`)],
    [
      "nonblocking job",
      workflowFixture(`run: ${commands}`).replace(
        "runs-on:",
        "continue-on-error: true\n    runs-on:",
      ),
    ],
    [
      "masked exits",
      workflowFixture(
        "run: " +
          commands
            .split(" && ")
            .map((c) => `${c} || true`)
            .join("; "),
      ),
    ],
  ])("ignores %s", async (_, raw) => {
    expect(checks).toHaveLength(6);
    const ev = evidence(raw);
    for (const p of checks)
      expect(await p.detect(ev), p.id).toEqual({ kind: "predicate", value: false });
  });
  it("finds multiple configured commands in a local reusable workflow", async () => {
    const ev = evidence(
      "on: pull_request\njobs:\n  delegates:\n    uses: ./.github/workflows/called.yml",
      workflowFixture(`run: |\n          ${commands.split(" && ").join("\n          ")}`).replace(
        "on: push",
        "on: workflow_call",
      ),
    );
    for (const p of checks)
      expect(await p.detect(ev), p.id).toMatchObject({
        kind: "predicate",
        value: true,
        detail: expect.stringContaining(
          "called.yml · verify · step 1 (called by .github/workflows/main.yml · delegates)",
        ),
      });
  });
  it("distinguishes manually triggered jobs from change verification", async () => {
    const ev = evidence(
      workflowFixture(`run: ${commands}`).replace("on: push", "on: workflow_dispatch"),
    );
    for (const p of phases)
      expect(await p.detect(ev), p.id).toEqual({ kind: "predicate", value: false });
  });
  it.each([
    "on: pull_request\njobs:\n  checks:\n    uses: team/repo/.github/workflows/tests.yml@main",
    workflowFixture("run: ./scripts/check.sh"),
    workflowFixture("run: npm run verify"),
    "invalid: [yaml",
  ])("leaves uninspectable checks unresolved", async (raw) => {
    const ev = evidence(raw);
    for (const p of checks) expect(await p.detect(ev), p.id).toMatchObject({ kind: "na" });
  });
});
