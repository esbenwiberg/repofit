import { execFileSync, spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projects = [
  ["slugify", "99b35c2b0d6ccfad2b96ba9ce6997c6365b9a4b7", "development", "Node", "library"],
  ["click", "656c391b60c93f2cb052967f7e9c66a8d678900d", "development", "Python", "library"],
  ["commander.js", "1000d9999b5390900577a46f7fd51e9f8a1ec9b5", "holdout", "Node", "library"],
  ["example", "7f05d217867b2af52b0a28c6d1c91df97e1b5b39", "holdout", "Go", "examples"],
];
const cli = fileURLToPath(new URL("../packages/engine/dist/cli/index.js", import.meta.url));
const probe = "gitignore.comprehensive";
const [sources, split] = process.argv.slice(2);
if (!sources || !["development", "holdout"].includes(split))
  throw new Error("Usage: node scripts/calibrate-ignore.mjs CLONES development|holdout");

function run(cwd, command, args) {
  return execFileSync(command, args, { cwd, encoding: "utf8", timeout: 30000 });
}

function ignored(cwd, paths) {
  const result = spawnSync(
    "git",
    ["-c", "core.excludesFile=/dev/null", "check-ignore", "--no-index", "-z", "--stdin"],
    { cwd, encoding: "utf8", input: `${paths.join("\0")}\0`, timeout: 30000 },
  );
  if (![0, 1].includes(result.status)) throw result.error ?? new Error(result.stderr);
  return new Set(result.stdout.split("\0").filter(Boolean));
}

function measure(source, revision, apply) {
  const cwd = mkdtempSync(join(tmpdir(), "repofit-ignore-"));
  try {
    run(cwd, "git", ["clone", "-q", "--no-checkout", "--no-hardlinks", source, "."]);
    run(cwd, "git", ["-c", "core.hooksPath=/dev/null", "checkout", "-q", "--detach", revision]);
    if (existsSync(join(cwd, "repofit.config.json")))
      throw new Error("Only use pinned snapshots with the bundled corpus");
    const tracked = run(cwd, "git", ["ls-files", "-z"]).split("\0").filter(Boolean);
    const candidates = [...tracked, ".env.example", "README.md", "src/main.ts"];
    const prior = ignored(cwd, candidates);
    const start = performance.now();
    const args = ["apply", "--probe", probe, ...(apply ? ["--write"] : [])];
    run(cwd, process.execPath, [cli, ...args]);
    const env = ignored(cwd, [".env", ".env.local"]);
    const masked = ignored(cwd, candidates);
    const regressed = [...masked].some((path) => !prior.has(path));
    const status = run(cwd, "git", [
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--ignored",
      "-z",
    ])
      .split("\0")
      .filter(Boolean);
    const unintendedEdits = status.filter(
      (line) => !apply || line.slice(3) !== ".gitignore",
    ).length;
    const accepted = env.size === 2 && !regressed && !unintendedEdits;
    const totalMs = Math.round(performance.now() - start);
    return {
      accepted,
      regressed,
      totalMs,
      tokens: 0,
      interventions: 0,
      unintendedEdits,
      firstFailureMs: null,
      filesRead: null,
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const observations = { repositories: [], trials: [], labels: [] };
for (const [id, revision, group, stack, kind] of projects) {
  if (group !== split) continue;
  const source = resolve(sources, id);
  const count = run(source, "git", ["ls-tree", "-r", "--name-only", "-z", revision])
    .split("\0")
    .filter(Boolean).length;
  observations.repositories.push({
    id,
    split,
    stack,
    kind,
    size: count < 100 ? "under-100" : "100-plus",
  });
  const initial = randomInt(2);
  for (let repeat = 1; repeat <= 2; repeat++) {
    const first = repeat - 1 === initial ? "before" : "after";
    const trial = {
      repository: id,
      revision,
      probe,
      task: "ignore local env files without hiding project files",
      repeat,
      model: "none",
      client: "repofit-static",
      permissions: "disposable checkout",
      budget: "30s per command",
      first,
      before: null,
      after: null,
    };
    observations.trials.push(trial);
    for (const side of first === "before" ? ["before", "after"] : ["after", "before"]) {
      try {
        trial[side] = measure(source, revision, side === "after");
      } catch (error) {
        console.error(id, side, error.message);
        process.exitCode = 1;
      }
    }
  }
}
console.log(JSON.stringify(observations, null, 2));
