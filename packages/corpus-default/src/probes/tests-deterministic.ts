import type { InventoryItem, Severity } from "@esbenwiberg/repofit/sdk";
import { defineProbe, testCode } from "@esbenwiberg/repofit/sdk";

import { maskControlledTiming } from "./_shared/controlled-timing.js";
import { discoverTests } from "./_shared/test-discovery.js";

const WALL_CLOCK_TIME = [
  /\bDate\.now\s*\(/,
  /\bnew\s+Date\s*\(\s*\)/,
  /\btime\.time\s*\(/,
  /\btime\.Now\s*\(/,
  /\bDateTime\.(?:UtcNow|Now)\b/,
  /\bInstant\.now\s*\(/,
];

/**
 * A `fetch(...)` or `axios.<method>(...)` call whose first argument is a
 * string literal with an absolute http(s) URL. `receiver` captures the `.`
 * of a member call (`page.fetch(`), which the local-binding rule leaves alone.
 */
const NETWORK_CALL =
  /(?<receiver>\.)?\b(?:fetch|axios\.\w+)\s*\(\s*["'`]https?:\/\/(?<host>[^/"'`\s:?#]+)/g;

/**
 * Hosts that never reach a network: `localhost` and the `.localhost`, `.test`,
 * `.example` and `.invalid` TLDs are reserved by RFC 2606/6761, and the
 * loopback addresses stay on the machine. A test fetching one of these is
 * talking to a stub or fixture server, not the internet.
 */
const RESERVED_HOST =
  /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$|\.(?:localhost|test|example|invalid)$/i;

/**
 * A file that binds its own `fetch` (`const fetch = ...`, `const { fetch } =
 * setup()`, a `fetch` parameter) calls that binding, not the global. Imports
 * (`import fetch from "node-fetch"`) are real network clients and stay flagged.
 */
const LOCAL_FETCH_DECLARATION = [
  /\b(?:const|let|var)\s+fetch\b/,
  /\b(?:const|let|var)\s+\{[^}]*\bfetch\b[^}]*\}/,
  /\bfunction\b[^(]*\([^)]*\bfetch\b[^)]*\)/,
];
const ARROW_PARAMS = /\(([^()]*)\)\s*(?::\s*[^=(){}]*)?=>/g;
const FETCH_PARAM = /(?:^|[\s,{])fetch\b/;

function bindsFetchLocally(text: string): boolean {
  if (LOCAL_FETCH_DECLARATION.some((pattern) => pattern.test(text))) return true;
  for (const match of text.matchAll(ARROW_PARAMS)) {
    if (FETCH_PARAM.test(match[1] ?? "")) return true;
  }
  return false;
}

function callsExternalNetwork(line: string, localFetch: boolean): boolean {
  for (const match of line.matchAll(NETWORK_CALL)) {
    const host = match.groups?.host ?? "";
    if (RESERVED_HOST.test(host)) continue;
    const bareFetch = match.groups?.receiver === undefined && match[0].includes("fetch");
    if (bareFetch && localFetch) continue;
    return true;
  }
  return false;
}

const FLAKE_PATTERNS: {
  matches: (line: string, localFetch: boolean) => boolean;
  severity: Severity;
  message: string;
}[] = [
  {
    matches: (line) => /\b(?:test|it|describe)\.only\s*\(/.test(line),
    severity: "error",
    message: "commits a focused-only test",
  },
  {
    matches: (line) => /\b(?:test|it|describe)\.skip\s*\(/.test(line),
    severity: "warn",
    message: "skips a test without an executable signal",
  },
  {
    matches: (line) =>
      /\bMath\.random\s*\(|\brandomUUID\s*\(|\brandint\s*\(|\brandom\.(?!seed\b)\w+\s*\(/.test(
        line,
      ),
    severity: "warn",
    message: "uses randomness without an obvious seed",
  },
  {
    matches: (line) => WALL_CLOCK_TIME.some((pattern) => pattern.test(line)),
    severity: "warn",
    message: "depends on wall-clock time",
  },
  {
    matches: (line) =>
      /\bsetTimeout\s*\([^,]+,\s*(?:[1-9]\d{2,}|[1-9]\d{3,})|\bwaitForTimeout\s*\(/.test(line),
    severity: "warn",
    message: "uses fixed sleeps instead of waiting on a condition",
  },
  {
    matches: callsExternalNetwork,
    severity: "warn",
    message: "calls an external network endpoint from a test",
  },
];

export default defineProbe({
  id: "tests.deterministic",
  version: "1.1.3",
  dimensions: [
    { id: "feedback", weight: 1 },
    { id: "latency", weight: 0.3 },
  ],
  tier: "static",
  evidence: ["files", "size_stats"],

  rationale: `
    Flaky tests poison the agent feedback loop: a red result no longer means
    the last change broke behavior. This static probe avoids running large
    suites and instead flags common flake smells in test files: focused tests,
    skips, unseeded randomness, wall-clock time, fixed sleeps, and live
    external network calls. Fixed date literals are allowed; ambient clock
    reads should be injected, frozen, or otherwise made explicit. A fetch of
    a reserved host (localhost, loopback, the .test/.example/.invalid TLDs)
    or through a fetch the file binds itself is a stub, not a network call.
    In JS and TS, process termination deadlines, fake timers and intervals inside bounded readiness
    checks are excluded from fixed sleep warnings. Direct UUIDs assigned to fixture
    identity fields and clocks setting those polling deadlines are also excluded.
  `,

  remediation:
    "Reproduce the suspect case with the failing seed and environment. Review focused or skipped cases, freeze clocks, wait for observable conditions and isolate live dependencies. Keep a monitored run with an owner and expiry for any temporary quarantine.",

  async detect(ev) {
    const testPaths = discoverTests(ev.size_stats.files);

    if (testPaths.length === 0) {
      return { kind: "na", reason: "no test files detected" };
    }

    const items: InventoryItem[] = [];
    let read = 0;
    for (const path of testPaths) {
      const text = await ev.files.readText(path);
      if (text === undefined) continue;
      read++;
      const code = maskControlledTiming(path, text, testCode(path, text));
      const localFetch = bindsFetchLocally(code);
      const lines = code.split(/\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? "";
        if (/^\s*(?:\/\/|#|\*)/.test(line)) continue;
        for (const { matches, severity, message } of FLAKE_PATTERNS) {
          if (matches(line, localFetch)) {
            items.push({
              location: { path, range: { startLine: i + 1 } },
              severity,
              message,
            });
          }
        }
      }
    }

    if (!read) return { kind: "na", reason: "test files declared but unreadable" };
    return { kind: "inventory", items };
  },

  score: {
    kind: "inventory",
    severityWeights: { info: 1, warn: 2, error: 10 },
    bands: [{ upTo: 0, score: 100 }, { upTo: 2, score: 80 }, { upTo: 6, score: 50 }, { score: 0 }],
  },

  fixtures: [
    {
      name: "fixture-identities-keep-random-choices-visible",
      evidence: {
        files: {
          "identity.test.ts": [
            "const userId: string = crypto.randomUUID();",
            "const fixture = { id: randomUUID(), requestID: randomUUID(), nonce: randomUUID() };",
            "const make = (operationId = randomUUID()) => ({ operationId });",
            "const item = { id: randomUUID(), outcome: Math.random() };",
            "expect(crypto.randomUUID()).toMatchSnapshot();",
            "const id = randomUUID().slice(0, 1);",
            "const valid = randomUUID();",
            "expect({id: randomUUID()}).toMatchSnapshot();",
            "const otherId = rng.randomUUID();",
          ].join("\n"),
        },
        size_stats: { files: [{ path: "identity.test.ts" }] },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [4, 5, 6, 7, 8, 9].map((startLine) => ({
            location: { path: "identity.test.ts", range: { startLine } },
            severity: "warn" as const,
            message: "uses randomness without an obvious seed",
          })),
        },
        score: 0,
      },
    },
    {
      name: "only-polling-deadlines-hide-initial-clock",
      evidence: {
        files: {
          "deadline.test.mjs": [
            "const end = Date.now() + 5000;",
            "while (Date.now() < end && !ready()) await page.waitForTimeout(100);",
            "const deadline = Date.now() + 5000;",
            "expect(result.time).toBeLessThan(deadline);",
            "setTimeout(() => abort(new Error('deadline')), 2000);",
            "setTimeout(() => process.stdin.destroy(new Error('timeout')), 1000);",
            "setTimeout(() => abort(), 1000);",
          ].join("\n"),
        },
        size_stats: { files: [{ path: "deadline.test.mjs" }] },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "deadline.test.mjs", range: { startLine: 3 } },
              severity: "warn",
              message: "depends on wall-clock time",
            },
            {
              location: { path: "deadline.test.mjs", range: { startLine: 7 } },
              severity: "warn",
              message: "uses fixed sleeps instead of waiting on a condition",
            },
          ],
        },
        score: 50,
      },
    },
    {
      name: "process-deadlines-are-not-sleeps",
      evidence: {
        files: {
          "process.test.mjs": [
            'const timer = setTimeout(() => child.kill("SIGKILL"), 3000);',
            "setTimeout(function () { child.kill(); }, 500);",
            'force = setTimeout(() => signalOwned("SIGKILL"), 2000);',
            'setTimeout(() => child.kill("SIGTERM"), 500); await page.waitForTimeout(500);',
            "await new Promise(resolve => setTimeout(() => { child.kill(); resolve(); }, 500));",
            "setTimeout(() => done(), 500);",
          ].join("\n"),
        },
        size_stats: { files: [{ path: "process.test.mjs" }] },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [4, 5, 6].map((startLine) => ({
            location: { path: "process.test.mjs", range: { startLine } },
            severity: "warn" as const,
            message: "uses fixed sleeps instead of waiting on a condition",
          })),
        },
        score: 50,
      },
    },
    {
      name: "fake-clock-and-bounded-polling",
      evidence: {
        files: {
          "clock.test.ts": [
            'it("advances a timer", async () => {',
            "  vi.useFakeTimers();",
            "  vi.setSystemTime(0); expect(Date.now()).toBe(0);",
            "  const delay = () => new Promise(resolve => setTimeout(resolve, 12000));",
            "  const pending = delay();",
            "  await vi.advanceTimersByTimeAsync(12000);",
            "  await pending;",
            "  vi.useRealTimers();",
            "});",
            "async function untilReady() {",
            "  for (let i = 0; ; i++) {",
            "    assert.ok(i < 80);",
            "    try { if (await ready()) break; } catch { /* retry */ }",
            "    await new Promise(resolve => setTimeout(resolve, 150));",
            "  }",
            "  for (let i = 0; i < 10; i++) {",
            "    if (await ready()) return;",
            "    await page.waitForTimeout(500);",
            "  }",
            "  for (let i = 0; !ready(); i++) {",
            "    if (i === 10) throw Error();",
            "    await new Promise(resolve => setTimeout(resolve, 150));",
            "  }",
            "  while (!ready() && Date.now() < deadline) await page.waitForTimeout(200);",
            "}",
          ].join("\n"),
        },
        size_stats: { files: [{ path: "clock.test.ts" }] },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "clock-restoration-and-real-delays",
      evidence: {
        files: {
          "clock.test.ts": [
            'it("fake", () => { jest.useFakeTimers(); setTimeout(done, 500); });',
            'it("real", () => setTimeout(done, 500));',
            "jest.useFakeTimers(); jest.useRealTimers(); setTimeout(done, 500);",
            "it('browser', async () => { vi.useFakeTimers(); await page.waitForTimeout(500); });",
            "for (let i = 0; i < 4; i++) await page.waitForTimeout(250);",
            "while (!ready()) await page.waitForTimeout(250);",
            "for (let i = 0; i < 4; i++) { if (ready()) break; await page.waitForTimeout(250); } await page.waitForTimeout(1000);",
          ].join("\n"),
        },
        size_stats: { files: [{ path: "clock.test.ts" }] },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [2, 3, 4, 5, 6, 7].map((startLine) => ({
            location: { path: "clock.test.ts", range: { startLine } },
            severity: "warn" as const,
            message: "uses fixed sleeps instead of waiting on a condition",
          })),
        },
        score: 0,
      },
    },
    {
      name: "controlled-timing-preserves-nearby-warnings",
      evidence: {
        files: {
          "clock.test.ts": [
            'it("uses a fake timer", () => { vi.useFakeTimers(); setTimeout(done, 500); Math.random(); });',
            "async function untilReady() {",
            "  while (!ready() && Date.now() < deadline) await page.waitForTimeout(200); Date.now();",
            "}",
          ].join("\n"),
        },
        size_stats: { files: [{ path: "clock.test.ts" }] },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "clock.test.ts", range: { startLine: 1 } },
              severity: "warn",
              message: "uses randomness without an obvious seed",
            },
            {
              location: { path: "clock.test.ts", range: { startLine: 3 } },
              severity: "warn",
              message: "depends on wall-clock time",
            },
          ],
        },
        score: 50,
      },
    },
    {
      name: "caught-retry-guards",
      evidence: {
        files: {
          "clock.test.ts": [
            "async function untilReady() {",
            "  for (let i = 0; !ready(); i++) {",
            "    try { assert.ok(i < 4); } catch { /* retry */ }",
            "    await page.waitForTimeout(250);",
            "  }",
            "  for (let i = 0; i < 4; i++) {",
            "    try { if (ready()) throw Error(); } catch { /* retry */ }",
            "    await page.waitForTimeout(250);",
            "  }",
            "}",
          ].join("\n"),
        },
        size_stats: { files: [{ path: "clock.test.ts" }] },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [4, 8].map((startLine) => ({
            location: { path: "clock.test.ts", range: { startLine } },
            severity: "warn" as const,
            message: "uses fixed sleeps instead of waiting on a condition",
          })),
        },
        score: 50,
      },
    },
    {
      name: "quoted-and-live-clock",
      evidence: {
        files: {
          "clock.test.ts":
            'const cases = ["Date.now()", "Instant.now()", "time.Now()"]; // Date.now()\nconst actual = Date.now();',
        },
        size_stats: { files: [{ path: "clock.test.ts" }] },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "clock.test.ts", range: { startLine: 2 } },
              severity: "warn",
              message: "depends on wall-clock time",
            },
          ],
        },
        score: 80,
      },
    },
    {
      name: "no-tests",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "src/index.ts", bytes: 100, lines: 8, depth: 1 }],
        },
      },
      expect: { reading: { kind: "na", reason: "no test files detected" }, score: null },
    },
    {
      name: "deterministic-tests",
      evidence: {
        files: {
          "src/math.test.ts": 'test("adds numbers", () => {\n  expect(add(1, 2)).toBe(3);\n});\n',
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "src/math.test.ts", bytes: 100, lines: 3, depth: 1 }],
        },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "flake-smells",
      evidence: {
        files: {
          "e2e/login.spec.ts":
            'test.only("login", async ({ page }) => {\n  await page.waitForTimeout(1000);\n  expect(Date.now()).toBeGreaterThan(0);\n});\n',
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 180,
          totalFiles: 1,
          files: [{ path: "e2e/login.spec.ts", bytes: 180, lines: 4, depth: 1 }],
        },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "e2e/login.spec.ts", range: { startLine: 1 } },
              severity: "error",
              message: "commits a focused-only test",
            },
            {
              location: { path: "e2e/login.spec.ts", range: { startLine: 2 } },
              severity: "warn",
              message: "uses fixed sleeps instead of waiting on a condition",
            },
            {
              location: { path: "e2e/login.spec.ts", range: { startLine: 3 } },
              severity: "warn",
              message: "depends on wall-clock time",
            },
          ],
        },
        score: 0,
      },
    },
    {
      name: "fixed-date-literals",
      evidence: {
        files: {
          "src/date-range.test.ts":
            'test("formats fixed fiscal dates", () => {\n  expect(formatRange(new Date("2026-05-21T00:00:00.000Z"), new Date(2026, 4, 22))).toBe("May 21-22, 2026");\n});\n',
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 190,
          totalFiles: 1,
          files: [{ path: "src/date-range.test.ts", bytes: 190, lines: 3, depth: 1 }],
        },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "ambient-date-constructor",
      evidence: {
        files: {
          "src/cache.test.ts":
            'test("marks entries as fresh", () => {\n  expect(isFresh(new Date(), ttl)).toBe(true);\n});\n',
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "src/cache.test.ts", bytes: 100, lines: 3, depth: 1 }],
        },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "src/cache.test.ts", range: { startLine: 2 } },
              severity: "warn",
              message: "depends on wall-clock time",
            },
          ],
        },
        score: 80,
      },
    },
    {
      name: "live-network-call",
      evidence: {
        files: {
          "src/api.test.ts":
            'import fetch from "node-fetch";\ntest("reads the live api", async () => {\n  const res = await fetch("https://api.example-corp.com/v1/users");\n  const other = await axios.get("https://api.example-corp.com/v1/teams");\n  expect(res.ok).toBe(true);\n});\n',
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 200,
          totalFiles: 1,
          files: [{ path: "src/api.test.ts", bytes: 200, lines: 6, depth: 1 }],
        },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "src/api.test.ts", range: { startLine: 3 } },
              severity: "warn",
              message: "calls an external network endpoint from a test",
            },
            {
              location: { path: "src/api.test.ts", range: { startLine: 4 } },
              severity: "warn",
              message: "calls an external network endpoint from a test",
            },
          ],
        },
        score: 50,
      },
    },
    {
      name: "reserved-hosts-and-local-fetch",
      evidence: {
        files: {
          "dev/dataverse/handlers.test.ts": [
            'import { describe, expect, test, vi } from "vitest";',
            "function setup() {",
            "  const network = createNetwork();",
            "  return { tenant: network.tenant, fetch: network.fetch };",
            "}",
            'test("answers WhoAmI", async () => {',
            "  const { tenant, fetch } = setup();",
            '  expect((await (await fetch("https://org.invalid/api/data/v9.2/WhoAmI")).json()).UserId).toBeTruthy();',
            '  await expect(page.fetch("https://elsewhere.invalid/data")).rejects.toThrow();',
            '  await fetch("http://localhost:3000/health");',
            '  await fetch("http://127.0.0.1:8080/health");',
            '  await axios.get("https://fixture.test/api");',
            "});",
            "",
          ].join("\n"),
          "src/injected.test.ts":
            'async function run(fetch: typeof globalThis.fetch) {\n  return fetch("https://api.example-corp.com/v1/users");\n}\nconst viaArrow = (fetch: typeof globalThis.fetch) => fetch("https://api.example-corp.com/v1/teams");\ntest("uses the injected fetch", async () => {\n  expect(await run(stubFetch)).toBeDefined();\n  expect(await viaArrow(stubFetch)).toBeDefined();\n});\n',
          "src/client.test.ts":
            'test("reads through a client", async () => {\n  await client.fetch("https://api.example-corp.com/v1/users");\n});\n',
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 1100,
          totalFiles: 3,
          files: [
            { path: "dev/dataverse/handlers.test.ts", bytes: 600, lines: 13, depth: 2 },
            { path: "src/injected.test.ts", bytes: 300, lines: 8, depth: 1 },
            { path: "src/client.test.ts", bytes: 200, lines: 3, depth: 1 },
          ],
        },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "src/client.test.ts", range: { startLine: 2 } },
              severity: "warn",
              message: "calls an external network endpoint from a test",
            },
          ],
        },
        score: 80,
      },
    },
  ],
});
