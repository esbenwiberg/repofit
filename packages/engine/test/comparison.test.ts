import { expect, test } from "vitest";
import { aggregate } from "../src/aggregator/index.js";
import { validateBaseline } from "../src/loader/baseline.js";
import { validateConfig } from "../src/loader/config.js";
import { loadCorpora } from "../src/loader/corpus.js";
import { effectiveDimensions } from "../src/loader/effective-dimensions.js";
import type { ProbeResult } from "../src/runner/tiered.js";
import { displayArgs, redact } from "../src/util/diagnostics.js";
import { compareScan, scanContext } from "../src/verdict/comparison.js";
import { computeVerdict } from "../src/verdict/index.js";

const recipe = {
  id: "latency",
  name: "Latency",
  description: "",
  gating: false,
  requiresTier: "executed" as const,
};
const result = (
  id: string,
  score: number,
  tier: "static" | "executed" = "static",
  policy = false,
): ProbeResult => ({
  probe: {
    id,
    tier,
    policy,
    rationale: "",
    evidence: [],
    version: "1",
    dimensions: [{ id: "latency", weight: 1 }],
    score: { kind: "predicate", direction: "positive" },
    fixtures: [],
    detect: async () => ({ kind: "predicate", value: true }),
  },
  reading: { kind: "predicate", value: score === 100 },
  score,
});
const config = { version: 1 as const, gate: { mode: "ratchet" as const } };
const baseline = validateBaseline({
  version: 1,
  acceptedAt: "2026-01-01",
  fitness: 100,
  dimensions: { latency: 100 },
  probes: { "test.proxy": 100 },
  corpus: [],
});

test("proxy-only latency stays unmeasured, first measurement cannot regress it, later measurements can", () => {
  const proxy = result("test.proxy", 100);
  const dims = [recipe];
  const runs = [proxy, result("test.timing", 0, "executed")];
  expect(aggregate([proxy], dims).dimensions[0]).toMatchObject({ unmeasured: true, score: null });
  expect(aggregate(runs, dims).fitness).toBe(50);
  const paired = compareScan(runs, dims, scanContext(runs, dims), baseline);
  expect(paired.comparison.added).toEqual(["test.timing"]);
  expect(paired.comparison.before.latency).toBeNull();
  const prior = { ...baseline, probes: { ...baseline.probes, "test.timing": 100 } };
  const next = compareScan(runs, dims, scanContext(runs, dims), prior);
  expect(
    computeVerdict(next.current, config, { ...prior, dimensions: next.comparison.before }).pass,
  ).toBe(false);
});

test("policy stays visible but has no weight in core, and explicit weight wins", () => {
  const r = result("test.policy", 0, "executed", true);
  const core = { ...config, gate: { ...config.gate, profile: "core" as const } };
  const dims = effectiveDimensions([recipe], core, [r.probe]);
  const context = scanContext([r], dims);
  expect(r.advisory).toBe(true);
  expect(context[r.probe.id]?.weights.latency).toBe(0);
  expect(aggregate([r], dims).fitness).toBeNull();
  expect(
    aggregate(
      [r],
      effectiveDimensions(
        [recipe],
        { ...core, dimensions: { latency: { probes: { "test.policy": { weight: 1 } } } } },
        [r.probe],
      ),
    ).fitness,
  ).toBe(0);
  expect(validateBaseline({ ...baseline, context }).context).toEqual(context);
});

test("pins are verified and invalid dates cannot suppress findings", async () => {
  await expect(
    loadCorpora({ pins: [{ package: "@esbenwiberg/corpus-default", version: "0.0.1" }] }),
  ).rejects.toThrow(/version mismatch/);
  expect(() =>
    validateConfig({
      ...config,
      waivers: [{ probeId: "test.a", reason: "x", location: "x", expires: "2026-02-29" }],
    }),
  ).toThrow(/expires/);
});

test("diagnostics scrub common credential-bearing values", () => {
  expect(displayArgs(["tool", "--token", "private", "--password=hidden"])).toEqual([
    "tool",
    "--token",
    "[redacted]",
    "--password=[redacted]",
  ]);
  expect(redact("Authorization: Bearer private https://user:pass@example.com")).not.toMatch(
    /private|user:pass/,
  );
});
