import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const splits = ["development", "holdout"];
const outcomes = [
  "accepted",
  "regressed",
  "firstFailureMs",
  "totalMs",
  "tokens",
  "interventions",
  "unintendedEdits",
  "filesRead",
];
const judgments = ["correct", "feasible", "recheckValid", "accepted", "unintendedWrite"];

function requireValue(ok, field) {
  if (!ok) throw new Error(`Invalid or missing ${field}`);
}

function textFields(row, ...keys) {
  for (const key of keys) {
    const value = row?.[key];
    requireValue(typeof value === "string" && value.trim() && value === value.trim(), key);
  }
}

function unique(seen, key) {
  const id = JSON.stringify(key);
  if (seen.has(id))
    throw new Error("Duplicate observation or repository assigned to multiple splits");
  seen.add(id);
}

function validateRun(run) {
  if (run == null) return;
  for (const field of outcomes) {
    const value = run[field];
    if (value == null && (field === "firstFailureMs" || field === "filesRead")) continue;
    if (field === "accepted" || field === "regressed")
      requireValue(typeof value === "boolean", field);
    else requireValue(Number.isSafeInteger(value) && value >= 0, field);
  }
  requireValue(run.firstFailureMs == null || run.firstFailureMs <= run.totalMs, "firstFailureMs");
}

function spread(values) {
  const n = values.length;
  if (!n) return { n, mean: null, median: null, min: null, max: null };
  values.sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  return {
    n,
    mean: values.reduce((a, b) => a + b, 0) / n,
    median: n % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2,
    min: values[0],
    max: values[n - 1],
  };
}

function summarizeTrials(trials) {
  const paired = trials.filter((t) => t.before && t.after);
  const metrics = Object.fromEntries(
    outcomes.map((field) => {
      const comparable = paired.filter((t) => t.before[field] != null && t.after[field] != null);
      const before = comparable.map((t) => Number(t.before[field]));
      const after = comparable.map((t) => Number(t.after[field]));
      const delta = after.map((v, i) => v - before[i]);
      return [
        field,
        {
          missing: paired.length - comparable.length,
          before: spread(before),
          after: spread(after),
          delta: spread(delta),
        },
      ];
    }),
  );
  return {
    planned: trials.length,
    paired: paired.length,
    repositories: new Set(paired.map((t) => t.repository)).size,
    missingBefore: trials.filter((t) => !t.before).length,
    missingAfter: trials.filter((t) => !t.after).length,
    beforeFirst: paired.filter((t) => t.first === "before").length,
    metrics,
  };
}

function summarizeLabels(labels) {
  const findings = labels.filter((l) => l.detected);
  const count = (rows, key) => ({
    yes: rows.filter((l) => l[key] === true).length,
    no: rows.filter((l) => l[key] === false).length,
    unknown: rows.filter((l) => l[key] == null).length,
  });
  const votes = Object.fromEntries(judgments.map((field) => [field, count(findings, field)]));
  return {
    reviews: labels.length,
    findingsReviewed: findings.length,
    votes,
    falsePositives: votes.correct.no,
    missedCases: labels.length - findings.length,
    clearedWithoutImprovement: findings.filter((l) => l.cleared && l.improved === false).length,
    clearedWithUnknownOutcome: findings.filter((l) => l.cleared && l.improved == null).length,
  };
}

function group(rows, field, summarize) {
  return Object.fromEntries(
    Array.from(
      Map.groupBy(rows, (row) => row[field]),
      ([key, group]) => [key, summarize(group)],
    ),
  );
}

export function calibrate(input, split = "development") {
  requireValue(splits.includes(split), "split");
  for (const field of ["repositories", "trials", "labels"])
    requireValue(Array.isArray(input?.[field]), field);
  const repos = new Map();
  for (const repo of input.repositories) {
    textFields(repo, "id", "stack", "size", "kind");
    requireValue(splits.includes(repo.split), "repository split");
    if (repos.has(repo.id)) throw new Error("Duplicate repository or split leakage");
    repos.set(repo.id, repo);
  }
  function select(rows) {
    return rows.flatMap((row) => {
      textFields(row, "repository", "probe");
      const repo = repos.get(row.repository);
      requireValue(repo, "repository");
      requireValue(!Object.hasOwn(row, "split"), "split override");
      return repo.split === split
        ? [{ ...row, stack: repo.stack, size: repo.size, kind: repo.kind }]
        : [];
    });
  }
  const trials = select(input.trials);
  const labels = select(input.labels);
  const trialIds = new Set(),
    reviewIds = new Set();
  for (const t of trials) {
    textFields(t, "task", "revision", "model", "client", "permissions", "budget");
    requireValue(Number.isSafeInteger(t.repeat) && t.repeat >= 1, "repeat");
    requireValue(["before", "after"].includes(t.first), "first");
    unique(trialIds, [
      t.repository,
      t.revision,
      t.probe,
      t.task,
      t.model,
      t.client,
      t.permissions,
      t.budget,
      t.repeat,
    ]);
    validateRun(t.before);
    validateRun(t.after);
  }
  for (const label of labels) {
    textFields(label, "case", "reviewer", "impact");
    unique(reviewIds, [label.repository, label.probe, label.case, label.reviewer]);
    requireValue(typeof label.detected === "boolean", "detected");
    for (const key of [...judgments, "cleared", "improved"]) {
      requireValue(label[key] == null || (label.detected && typeof label[key] === "boolean"), key);
    }
  }
  return {
    split,
    trials: summarizeTrials(trials),
    labels: summarizeLabels(labels),
    trialsBy: Object.fromEntries(
      ["probe", "task", "stack", "size", "kind"].map((field) => [
        field,
        group(trials, field, summarizeTrials),
      ]),
    ),
    labelsBy: Object.fromEntries(
      ["probe", "impact", "stack", "size"].map((field) => [
        field,
        group(labels, field, summarizeLabels),
      ]),
    ),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [file, split, ...extra] = process.argv.slice(2);
    if (!file || extra.length)
      throw new Error("Usage: node scripts/calibrate.mjs INPUT.json [development|holdout]");
    const report = calibrate(JSON.parse(await readFile(file, "utf8")), split);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? "Invalid JSON input" : error.message);
    process.exitCode = 1;
  }
}
