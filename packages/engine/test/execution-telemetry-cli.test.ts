import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const cli = resolve(import.meta.dirname, "../dist/cli/index.js");

test("real CLI retains existing warm-up/measured attempts, while static scans execute none", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "repofit-cli-evidence-"));
  try {
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ scripts: { "test:agent": "node check.cjs" } }),
    );
    await writeFile(join(cwd, "README.md"), "# Example\n");
    await writeFile(
      join(cwd, "check.cjs"),
      `const fs = require('node:fs');
      const n = fs.existsSync('attempts') ? Number(fs.readFileSync('attempts', 'utf8')) + 1 : 1;
      fs.writeFileSync('attempts', String(n)); process.stdout.write('attempt ' + n); process.exit(n === 1 ? 7 : 0);`,
    );
    const invoke = (args: string[]) =>
      spawnSync(process.execPath, [cli, "check", ...args, "--json"], {
        cwd,
        encoding: "utf8",
        timeout: 30_000,
      });
    const statics = invoke(["--probe", "docs.readme-present"]);
    expect(statics.status, statics.stderr).toBe(0);
    expect(JSON.parse(statics.stdout).executions).toEqual([]);
    await expect(readFile(join(cwd, "attempts"), "utf8")).rejects.toThrow();
    const executed = invoke(["--probe", "latency.test-suite", "--include", "executed"]);
    expect(executed.status, executed.stderr).toBe(0);
    const report = JSON.parse(executed.stdout);
    expect(
      report.executions.map((r: { role: string; exitCode: number }) => [r.role, r.exitCode]),
    ).toEqual([
      ["warmup", 7],
      ["measured", 0],
    ]);
    expect(report.probes[0].score).toBe(100);
    expect(report.notices.join(" ")).toContain("Mixed outcomes");
    expect(report.executions[0].stdout).toBe("");
    expect(report.executions[0].diagnosticsTruncated).toBe(true);
    expect(await readFile(join(cwd, "attempts"), "utf8")).toBe("2");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 40_000);

test("executed checks never auto-run ambiguous format or browser test scripts", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "repofit-cli-checks-"));
  try {
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        scripts: { format: "node marker.cjs", "test:agent": "node marker.cjs && playwright test" },
      }),
    );
    await writeFile(join(cwd, "marker.cjs"), "require('node:fs').writeFileSync('marker','ran')");
    for (const id of ["format.clean", "tests.clean"]) {
      const run = spawnSync(
        process.execPath,
        [cli, "check", "--include", "executed", "--probe", id, "--json"],
        { cwd, encoding: "utf8", timeout: 20000 },
      );
      expect(run.status, run.stderr).toBe(0);
      const report = JSON.parse(run.stdout);
      expect(report.executions).toEqual([]);
      expect(report.probes[0].reading.kind).toBe("na");
      await expect(readFile(join(cwd, "marker"))).rejects.toMatchObject({ code: "ENOENT" });
    }
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}, 45000);

test("explicit three measurements score the median and retain the discarded warm-up", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "repofit-measure-"));
  try {
    await writeFile(
      join(cwd, "repofit.config.json"),
      JSON.stringify({
        version: 1,
        gate: { mode: "advisory" },
        toolchain: { commands: { test: [process.execPath, "-e", "console.log('token=private')"] } },
      }),
    );
    const run = spawnSync(
      process.execPath,
      [
        cli,
        "check",
        "--probe",
        "latency.test-suite",
        "--include",
        "executed",
        "--timing-samples",
        "3",
        "--diagnostics",
        "--json",
      ],
      { cwd, encoding: "utf8", timeout: 20000 },
    );
    expect(run.status, run.stderr).toBe(0);
    const report = JSON.parse(run.stdout);
    expect(report.executions.map((r: { role: string }) => r.role)).toEqual([
      "warmup",
      "measured",
      "measured",
      "measured",
    ]);
    expect(report.probes[0].reading.value).toBe(
      report.executions
        .slice(1)
        .map((r: { durationMs: number }) => r.durationMs)
        .sort((a: number, b: number) => a - b)[1],
    );
    expect(report.executions[0].stdout).toContain("[redacted]");
    expect(run.stdout).not.toContain("private')");
    expect(report.context["latency.test-suite"].samples).toBe(3);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 25000);
