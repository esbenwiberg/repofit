import { describe, expect, test } from "vitest";
import type { Aggregated } from "../src/aggregator/index.js";
import type { LoadedCorpus } from "../src/loader/corpus.js";
import { renderCi } from "../src/reporters/ci.js";
import { renderHtml } from "../src/reporters/html.js";
import { renderHuman } from "../src/reporters/human-minimal.js";
import { buildReport, type ReportInput } from "../src/reporters/json.js";
import { renderMarkdown } from "../src/reporters/markdown.js";
import { buildSarif } from "../src/reporters/sarif.js";
import type { ProbeResult } from "../src/runner/tiered.js";
import { score } from "../src/scorer/index.js";
import type { CommandExecution, Probe } from "../src/sdk/types.js";
import type { Verdict } from "../src/verdict/index.js";

const fakeProbe = (id: string, tier: string = "static"): Probe => ({
  id,
  version: "1.0.0",
  dimensions: [{ id: "context", weight: 1 }],
  tier: tier as Probe["tier"],
  evidence: ["files"] as const,
  rationale: "",
  detect: async () => ({ kind: "predicate", value: true }),
  score: { kind: "predicate", direction: "positive" },
  fixtures: [],
});

const corpus: LoadedCorpus = {
  name: "@x/corpus",
  version: "1.0.0",
  probes: [],
  dimensions: [],
};

function inputFrom(overrides: Partial<ReportInput>): ReportInput {
  const aggregated: Aggregated = {
    fitness: 80,
    dimensions: [
      {
        id: "context",
        name: "Context",
        score: 80,
        gating: false,
        weight: 1,
        threshold: null,
        gatingThreshold: null,
        probeCount: 1,
      },
    ],
  };
  const results: ProbeResult[] = [
    {
      probe: fakeProbe("docs.readme-present"),
      reading: { kind: "predicate", value: true },
      score: 100,
    },
  ];
  const verdict: Verdict = { mode: "advisory", pass: true, reasons: [], dimensions: [] };
  return {
    cwd: "/repo",
    corpus,
    config: { gateMode: "advisory" },
    aggregated,
    results,
    verdict,
    drift: { newProbes: [], removedProbes: [], corpusVersionMismatches: [] },
    baseline: null,
    ranAt: "2026-05-11T00:00:00Z",
    ...overrides,
  };
}

describe("json reporter", () => {
  test("emits versioned schema with stable shape", () => {
    const report = buildReport(inputFrom({}));
    expect(report.version).toBe(1);
    expect(report.tool.name).toBe("repofit");
    expect(report.corpus).toEqual([{ package: "@x/corpus", version: "1.0.0" }]);
    expect(report.fitness.score).toBe(80);
    expect(report.fitness.baseline).toBeNull();
    expect(report.fitness.delta).toBeNull();
  });

  test("verdict translates advisory/pass/fail", () => {
    expect(buildReport(inputFrom({})).verdict).toBe("advisory");

    const passing: Verdict = { mode: "ratchet", pass: true, reasons: [], dimensions: [] };
    expect(buildReport(inputFrom({ verdict: passing })).verdict).toBe("pass");

    const failing: Verdict = { mode: "ratchet", pass: false, reasons: ["x"], dimensions: [] };
    expect(buildReport(inputFrom({ verdict: failing })).verdict).toBe("fail");
  });

  test("delta computed from baseline when present", () => {
    const report = buildReport(
      inputFrom({
        baseline: {
          fitness: 75,
          dimensions: { context: 75 },
          probes: { "docs.readme-present": 100 },
        },
      }),
    );
    expect(report.fitness.delta).toBe(5);
    expect(report.dimensions.context?.delta).toBe(5);
    expect(report.probes[0]?.delta).toBe(0);
  });

  test("summary tallies pass/fail/na/error", () => {
    const results: ProbeResult[] = [
      { probe: fakeProbe("a"), reading: { kind: "predicate", value: true }, score: 100 },
      { probe: fakeProbe("b"), reading: { kind: "predicate", value: false }, score: 0 },
      { probe: fakeProbe("c"), reading: { kind: "na", reason: "x" }, score: null },
      { probe: fakeProbe("d"), reading: { kind: "error", error: "x" }, score: null },
    ];
    const report = buildReport(inputFrom({ results }));
    expect(report.summary).toEqual({ ran: 4, pass: 1, fail: 1, na: 1, error: 1 });
  });

  test("probes sorted alphabetically", () => {
    const results: ProbeResult[] = [
      { probe: fakeProbe("zebra"), reading: { kind: "predicate", value: true }, score: 100 },
      { probe: fakeProbe("apple"), reading: { kind: "predicate", value: true }, score: 100 },
    ];
    const report = buildReport(inputFrom({ results }));
    expect(report.probes.map((p) => p.id)).toEqual(["apple", "zebra"]);
  });

  test("cost block only appears when executed tier ran", () => {
    const withoutCost = buildReport(inputFrom({}));
    expect(withoutCost.cost).toBeUndefined();

    const withCost = buildReport(inputFrom({ cost: { executedMs: 12_345 } }));
    expect(withCost.cost).toEqual({ executedMs: 12_345 });
  });
});

test("execution metadata is optional and preserves unsuccessful warm-ups without affecting scores", () => {
  const executions: CommandExecution[] = [
    {
      sequence: 1,
      argv: ["node", "check.js"],
      cwd: "/repo",
      role: "warmup",
      firstObserved: true,
      exitCode: 7,
      durationMs: 12,
      timedOut: false,
      stdout: "",
      stderr: "expected failure",
      diagnosticsTruncated: false,
    },
  ];
  const before = buildReport(inputFrom({}));
  const after = buildReport(inputFrom({ executions }));
  expect(before.executions).toBeUndefined();
  expect(after.executions).toEqual(executions);
  expect(after.fitness).toEqual(before.fitness);
  expect(after.probes).toEqual(before.probes);
  expect(after.verdict).toBe(before.verdict);
  expect(buildReport(inputFrom({ executions: [] })).executions).toEqual([]);
});

for (const direction of ["positive", "negative"] as const)
  for (const value of [true, false]) {
    test(`all reporters use ${direction} direction for ${value}`, async () => {
      const probe = fakeProbe("test.direction");
      probe.score = { kind: "predicate", direction };
      probe.remediation = "resolve it";
      const reading = { kind: "predicate" as const, value };
      const input = inputFrom({
        results: [{ probe, reading, score: score(reading, probe.score) }],
      });
      const pass = direction === "positive" ? value : !value;
      const report = buildReport(input);
      expect(report.summary).toMatchObject({ pass: pass ? 1 : 0, fail: pass ? 0 : 1 });
      expect(report.probes[0]?.reading).toEqual(reading);
      expect(renderHuman(input)).toContain(pass ? "PASS  test.direction" : "FAIL  test.direction");
      expect(renderHuman(input).includes("How to fix")).toBe(!pass);
      expect(renderMarkdown(input).includes("resolve it")).toBe(!pass);
      expect(buildSarif(input).runs[0]?.results).toHaveLength(pass ? 0 : 1);
      expect(renderHtml(input)).toContain(pass ? "probe v-pass" : "probe v-fail");
      expect(renderHtml(input)).toContain(
        `true → <strong>${direction === "positive" ? 100 : 0}</strong>`,
      );
      expect((await renderCi(input)).stdout).toContain("ADVISORY");
    });
  }
