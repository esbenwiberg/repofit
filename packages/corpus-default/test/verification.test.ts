import type { Probe, SizeStatsFile } from "@esbenwiberg/repofit/sdk";
import { runFixture } from "@esbenwiberg/repofit/sdk";
import { describe, expect, test } from "vitest";
import { commandSignals } from "../src/probes/_shared/command-signals.js";
import { discoverTests, testExcerpts } from "../src/probes/_shared/test-discovery.js";
import loop from "../src/probes/runtime-dev-loop-bootable.js";
import specs from "../src/probes/specs-present.js";
import traceability from "../src/probes/specs-test-traceability.js";
import surface from "../src/probes/tests-cover-public-surface.js";
import deterministic from "../src/probes/tests-deterministic.js";

function file(path: string): SizeStatsFile {
  return { path, bytes: 100, depth: path.split("/").length - 1, lines: 1 };
}

describe("shared test discovery", () => {
  test.each([
    ["pkg/cache_test.go", "time.Now()"],
    ["pkg/test_cache.py", "time.time()"],
    ["Cache.Tests/CacheTests.cs", "DateTime.UtcNow"],
    ["src/test/java/CacheTest.java", "Instant.now()"],
  ] as const)("checks wall clock reads in %s", async (path, call) => {
    const outcome = await runFixture(deterministic, {
      name: "clock",
      evidence: { size_stats: { files: [file(path)] }, files: { [path]: call } },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path, range: { startLine: 1 } },
              severity: "warn",
              message: "depends on wall-clock time",
            },
          ],
        },
        score: 80,
      },
    });
    expect(outcome.ok, outcome.reason).toBe(true);
  });

  test("distinguishes tests, generated files, dependencies and nearby production code", () => {
    const paths = [
      "pkg/cache.go",
      "src/Latest.java",
      "src/Cache.cs",
      "tests.txt",
      "vendor/test_cache.py",
      "foo/.venv/tests/bar.py",
      "src/generated/auto.test.ts",
      "app/cache_test.py",
      "packages/a/tests/cache.mts",
    ];
    const found = discoverTests([
      ...paths.map(file),
      { ...file("src/auto.test.ts"), generated: true },
    ]);
    expect(found).toEqual(["app/cache_test.py", "packages/a/tests/cache.mts"]);
  });

  test("samples multiple packages and retains assertions near the end", async () => {
    const entries = [
      ...Array.from({ length: 8 }, (_, i) => file(`packages/a/${i}.test.ts`)),
      file("packages/a/contract.test.ts"),
      file("packages/b/cache_test.go"),
    ];
    const spread = discoverTests(entries);
    expect(spread).toEqual(discoverTests([...entries].reverse()));
    expect(spread.slice(0, 2)).toEqual(["packages/a/contract.test.ts", "packages/b/cache_test.go"]);
    const sample = await testExcerpts(
      { has: () => true, readText: async () => `setup${"a".repeat(5000)}assert result` },
      spread,
    );
    expect(sample?.input).toContain("Sampled 6 of 10");
    expect(sample?.input).toContain("packages/b/cache_test.go");
    expect(sample?.input).toContain("assert result");
    expect(sample?.input.length).toBeLessThanOrEqual(18000);
  });
});

test("command descriptions preserve output hints without forwarding arguments", () => {
  expect(commandSignals("npm run lint --silent --token confidential 2>/dev/null")).toBe(
    "npm --silent 2>/dev/null",
  );
});

test.each([
  ["## Acceptance criteria\n- Reject invalid data", true],
  ["## Acceptance criteria\n", false],
  ["Open an issue for requests.", false],
] as const)("reviews checked-in criteria in a README", async (body, value) => {
  const outcome = await runFixture(specs, {
    name: "acceptance",
    evidence: { size_stats: { files: [file("README.md")] }, files: { "README.md": body } },
    expect: { reading: { kind: "predicate", value }, score: value ? 100 : 0 },
  });
  expect(outcome.ok, outcome.reason).toBe(true);
});

async function judgeInput(probe: Probe, files: Record<string, string>) {
  let input = "";
  const result = await runFixture(
    {
      ...probe,
      score: { kind: "predicate", direction: "positive" },
      async detect(ev) {
        const reading = await probe.detect({
          ...ev,
          judge: {
            ...ev.judge,
            score(req) {
              input = req.input;
              return ev.judge.score(req);
            },
          },
        });
        return { kind: "predicate", value: reading.kind === "judge" };
      },
    },
    {
      name: "sampled evidence",
      evidence: {
        files,
        size_stats: { files: Object.keys(files).map(file) },
        judge: {},
        agent_config: { guidance: [] },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
  );
  expect(result.ok, result.reason).toBe(true);
  return input;
}

test("bounded judge samples show test behavior even when imports mention expect first", async () => {
  const files: Record<string, string> = {
    "src/cli.ts": 'program.command("check");',
    "specs/check.md": "Reject invalid data. See tests/z-last.test.ts.",
  };
  const body = [
    'import { expect, test } from "vitest";',
    'describe("suite", () => {',
    'test("rejects bad input", () => {',
    "expect(result.exitCode).toBe(1);",
    "}); });",
  ].join("\n");
  for (let i = 0; i < 50; i++) files[`tests/${i}.test.ts`] = body;
  files["tests/z-last.test.ts"] = body.replace("result.exitCode", "last.exitCode");
  const trace = await judgeInput(traceability, files);
  expect(trace).toContain("tests/z-last.test.ts\ntest(");
  expect(trace).toContain("expect(last.exitCode).toBe(1)");
  expect(trace.length).toBeLessThanOrEqual(18000);
  const api = await judgeInput(surface, files);
  expect(api).toContain("expect(result.exitCode).toBe(1)");
  expect(api.length).toBeLessThanOrEqual(12000);
});

test("samples a late development section while keeping setup context", async () => {
  const input = await judgeInput(loop, {
    "README.md": `# Quickstart\nnpm ci\n${"a".repeat(9000)}\n## Development\nnpm run smoke exits 0`,
  });
  expect(input).toContain("npm ci");
  expect(input).toContain("npm run smoke exits 0");
  expect(input.length).toBeLessThanOrEqual(14000);
});
