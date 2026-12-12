import assert from "node:assert/strict";
import { test } from "node:test";
import { calibrate } from "./calibrate.mjs";

function data() {
  const repository = {
    id: "project",
    kind: "cli",
    size: "small",
    stack: "node",
    split: "development",
  };
  const run = {
    accepted: false,
    regressed: false,
    firstFailureMs: 2,
    totalMs: 10,
    tokens: 12,
    interventions: 1,
    unintendedEdits: 0,
    filesRead: 3,
  };
  const trial = {
    repository: "project",
    probe: "agent.commands-resolve",
    task: "setup",
    repeat: 1,
    revision: "abc",
    model: "pinned",
    client: "client-version",
    permissions: "read-only",
    budget: "fixed",
    first: "after",
    before: run,
    after: { ...run, accepted: true, totalMs: 6, tokens: 10, firstFailureMs: null },
  };
  const label = {
    repository: "project",
    probe: trial.probe,
    case: "one",
    reviewer: "first",
    impact: "high",
    detected: true,
    correct: true,
    accepted: true,
    feasible: true,
    cleared: true,
    improved: false,
  };
  return {
    repositories: [repository, { ...repository, id: "reserved", split: "holdout" }],
    trials: [trial],
    labels: [label],
  };
}

test("uses per-pair differences and separate denominators for partial metrics", () => {
  const input = data();
  const trial = input.trials[0];
  input.trials.push({
    ...trial,
    repeat: 2,
    first: "before",
    after: { ...trial.after, totalMs: 16, accepted: false, firstFailureMs: 5 },
  });
  const r = calibrate(input);
  assert.equal(r.trials.beforeFirst, 1);
  assert.deepEqual(r.trials.metrics.totalMs.delta, { n: 2, mean: 1, median: 1, min: -4, max: 6 });
  assert.equal(r.trials.metrics.accepted.delta.mean, 0.5);
  assert.equal(r.trials.metrics.firstFailureMs.missing, 1);
  assert.equal(r.trials.metrics.firstFailureMs.delta.mean, 3);
  assert.equal(r.trialsBy.stack.node.paired, 2);
  assert.equal(r.trialsBy.size.small.repositories, 1);
});

test("incomplete pairs never contribute zeros or single-sided values", () => {
  const input = data();
  const trial = input.trials[0];
  input.trials = [
    { ...trial, after: null },
    { ...trial, before: null, repeat: 2 },
    { ...trial, before: null, after: null, repeat: 3 },
  ];
  const { trials } = calibrate(input);
  assert.equal(trials.planned, 3);
  assert.equal(trials.paired, 0);
  assert.equal(trials.missingBefore, 2);
  assert.equal(trials.missingAfter, 2);
  assert.equal(trials.metrics.tokens.before.mean, null);
  assert.equal(trials.metrics.accepted.delta.n, 0);
});

test("keeps independent votes and missed cases distinct from unreviewed claims", () => {
  const input = data();
  const label = input.labels[0];
  input.labels.push(
    {
      ...label,
      reviewer: "second",
      correct: false,
      accepted: false,
      unintendedWrite: true,
      improved: null,
    },
    {
      repository: label.repository,
      probe: label.probe,
      case: "miss",
      reviewer: "first",
      impact: "low",
      detected: false,
    },
  );
  const { labels, labelsBy } = calibrate(input);
  assert.equal(labels.falsePositives, 1);
  assert.equal(labels.missedCases, 1);
  assert.equal(labels.clearedWithoutImprovement, 1);
  assert.equal(labels.clearedWithUnknownOutcome, 1);
  assert.deepEqual(labels.votes.accepted, { yes: 1, no: 1, unknown: 0 });
  assert.deepEqual(labels.votes.recheckValid, { yes: 0, no: 0, unknown: 2 });
  assert.equal(labelsBy.impact.high.votes.unintendedWrite.yes, 1);
});

test("reserves whole repositories and rejects leakage or duplicate observations", () => {
  const input = data();
  input.trials.push({ ...input.trials[0], repository: "reserved", task: "validation" });
  assert.equal(calibrate(input).trialsBy.task.validation, undefined);
  const held = calibrate(input, "holdout");
  assert.equal(held.labels.reviews, 0);
  assert.equal(held.trialsBy.task.validation.paired, 1);
  assert.throws(() => calibrate(input, "all"), /split/);
  input.repositories.push({ ...input.repositories[0], split: "holdout" });
  assert.throws(() => calibrate(input), /leakage/);
  for (const key of ["trials", "labels"]) {
    const d = data();
    d[key].push(d[key][0]);
    assert.throws(() => calibrate(d), /Duplicate/);
  }
});

test("rejects malformed or unpinned observations", () => {
  for (const [field, value] of [
    ["repository", "unknown"],
    ["split", "holdout"],
    ["client", ""],
    ["repeat", 0],
    ["budget", null],
    ["model", "  "],
    ["before", {}],
  ]) {
    const input = data();
    input.trials[0][field] = value;
    assert.throws(() => calibrate(input));
  }
  const input = data();
  input.trials[0].before.firstFailureMs = 20;
  assert.throws(() => calibrate(input), /firstFailureMs/);
  input.trials[0].before.firstFailureMs = null;
  input.trials[0].after.tokens = -1;
  assert.throws(() => calibrate(input), /tokens/);
});

test("CLI reads only local JSON and returns the selected split", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const dir = await mkdtemp(join(tmpdir(), "repofit-calibration-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "observations.json");
  await writeFile(file, JSON.stringify(data()));
  const script = fileURLToPath(new URL("./calibrate.mjs", import.meta.url));
  const result = JSON.parse(
    execFileSync(process.execPath, [script, file, "holdout"], { encoding: "utf8" }),
  );
  assert.equal(result.split, "holdout");
  assert.equal(result.trials.planned, 0);
  assert.equal(result.labels.reviews, 0);
});
