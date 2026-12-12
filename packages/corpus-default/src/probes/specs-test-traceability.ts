import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { sampleSize } from "./_shared/sampling.js";
import { weakEvidence } from "./_shared/verification-fixture.js";

const PROBE_VERSION = "1.1.0";
const MAX_SPECS = 5;
const MAX_TEST_FILES = 40;
const MAX_CHARS_PER_SPEC = 2_500;
const MAX_INPUT_CHARS = 18_000;

import { discoverSpecs } from "./_shared/spec-discovery.js";

import { discoverTests, excerpt } from "./_shared/test-discovery.js";

const TEST_NAME_LINE = /\b(?:test|it|describe|scenario|context)\s*\(\s*["'`]([^"'`]{4,120})["'`]/i;
const PY_TEST_NAME = /^\s*def\s+(test_[a-zA-Z0-9_]+)/;
const GO_TEST_NAME = /^\s*func\s+(Test[A-Za-z0-9_]+)\s*\(/;

const RUBRIC = {
  task: "Judge whether acceptance criteria and scenario facts in the repo's specs are traceable to executable tests.",
  criteria: [
    {
      id: "criteria-extracted",
      description:
        "Do the specs contain concrete acceptance criteria, test cases, examples, or Given/When/Then scenarios that can become tests? Vague prose without checkable facts scores low.",
    },
    {
      id: "tests-map-to-criteria",
      description:
        "Do test names or test files clearly correspond to those criteria or scenarios? Strong traceability means a reviewer can point from a spec bullet to a test.",
    },
    {
      id: "behavior-not-implementation",
      description:
        "Are the traced tests framed around user-visible behavior, API contracts, or business rules rather than implementation details?",
    },
    {
      id: "coverage-of-negative-cases",
      description:
        "Are important failure, edge, permission, or invalid-input criteria represented in tests, not only happy paths?",
    },
  ],
} as const;

function extractInterestingTestLines(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n/)) {
    const trimmed = line.trim();
    if (
      TEST_NAME_LINE.test(trimmed) ||
      PY_TEST_NAME.test(trimmed) ||
      GO_TEST_NAME.test(trimmed) ||
      /\b(?:void|Task|fun|fn)\s+\w+\s*\(|\b(?:expect|assert\w*|Assert\.\w+)\b/.test(trimmed)
    ) {
      out.push(trimmed.slice(0, 150));
    }
  }
  return out;
}

export default defineProbe({
  id: "specs.test-traceability",
  version: PROBE_VERSION,
  dimensions: [
    { id: "context", weight: 0.7 },
    { id: "feedback", weight: 1 },
  ],
  tier: "reasoned",
  evidence: ["files", "size_stats", "judge"],

  rationale: `
    Acceptance criteria only become reliable agent feedback when they are
    connected to tests. This probe samples feature specs plus test names and
    asks whether G/W/T, acceptance criteria, and test-case facts are traceable
    to executable checks.
  `,

  remediation:
    "Map a concrete criterion to a test that asserts the observable outcome, including a failure path. Link the issue or contract if the names differ. Check the full files before adding tests based on a sample.",

  async detect(ev) {
    const specPaths = await discoverSpecs(ev);
    if (specPaths.length === 0) {
      return { kind: "na", reason: "no feature specs found" };
    }

    const testPaths = discoverTests(ev.size_stats.files);
    if (testPaths.length === 0) {
      return { kind: "na", reason: "no test files detected" };
    }

    const specs: { path: string; text: string }[] = [];
    let chars = 0;
    for (const p of specPaths) {
      if (specs.length >= MAX_SPECS) break;
      const text = await ev.files.readText(p);
      if (!text) continue;
      const slice = excerpt(text, MAX_CHARS_PER_SPEC);
      specs.push({ path: p, text: slice });
      chars += slice.length;
      if (chars >= MAX_INPUT_CHARS) break;
    }

    const tests: string[] = [];
    const perTest = Math.floor(
      (MAX_INPUT_CHARS - 14000) / Math.min(testPaths.length, MAX_TEST_FILES),
    );
    for (const p of testPaths.slice(0, MAX_TEST_FILES)) {
      const text = await ev.files.readText(p);
      if (!text) continue;
      const names = extractInterestingTestLines(text);
      tests.push(
        `${p}${
          names.length
            ? `\n${names
                .slice(0, 4)
                .map((n) => `  ${n}`)
                .join("\n")}`
            : ""
        }`.slice(0, perTest),
      );
    }

    if (specs.length === 0) {
      return { kind: "na", reason: "spec files declared but unreadable" };
    }

    if (!tests.length) return { kind: "na", reason: "test files declared but unreadable" };
    const coverage = `Sampled ${sampleSize(specs.length, specPaths.length, "spec")} and ${sampleSize(tests.length, testPaths.length, "test file")}`;
    const input = [
      coverage,
      "Judge only visible excerpts. Accept matching behavior, even when names differ.",
      "# Specs",
      specs.map((s) => `## ${s.path}\n${s.text}`).join("\n\n---\n\n"),
      "",
      "# Test files and test names",
      tests.join("\n\n"),
    ]
      .join("\n")
      .slice(0, MAX_INPUT_CHARS);

    const result = await ev.judge.score({
      probeId: "specs.test-traceability",
      probeVersion: PROBE_VERSION,
      input,
      rubric: RUBRIC,
    });

    return {
      kind: "judge",
      score: result.score,
      perCriterion: result.perCriterion,
      rationale: `${coverage}. ${result.rationale}`,
      model: result.model,
    };
  },

  score: { kind: "judge" },

  fixtures: [
    weakEvidence(
      {
        "specs/login.md": "Reject expired tokens.",
        "tests/auth.ts": 'it("accepts valid tokens",()=>expect(login(valid)).toBe(true));',
      },
      "Sampled 1 of 1 spec and 1 of 1 test file",
      "No visible expired-token case.",
    ),
    {
      name: "no-specs",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "src/login.test.ts", bytes: 100, lines: 3, depth: 1 }],
        },
      },
      expect: { reading: { kind: "na", reason: "no feature specs found" }, score: null },
    },
    {
      name: "criteria-traced-to-tests",
      evidence: {
        files: {
          "specs/login.md":
            "# Login\n\n## Acceptance\n- Given valid credentials, when the user signs in, then the app creates a session.\n- Given invalid credentials, then the app returns an error.\n",
          "src/login.test.ts":
            'test("valid credentials create a session", () => {});\ntest("invalid credentials return an error", () => {});\n',
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 300,
          totalFiles: 2,
          files: [
            { path: "specs/login.md", bytes: 180, lines: 5, depth: 1 },
            { path: "src/login.test.ts", bytes: 120, lines: 2, depth: 1 },
          ],
        },
        judge: {
          score: 80,
          perCriterion: {
            "criteria-extracted": 80,
            "tests-map-to-criteria": 80,
            "behavior-not-implementation": 80,
            "coverage-of-negative-cases": 80,
          },
          rationale: "Concrete criteria are named in matching behavior tests.",
          model: "fixture",
        },
      },
      expect: {
        reading: {
          kind: "judge",
          score: 80,
          perCriterion: {
            "criteria-extracted": 80,
            "tests-map-to-criteria": 80,
            "behavior-not-implementation": 80,
            "coverage-of-negative-cases": 80,
          },
          rationale:
            "Sampled 1 of 1 spec and 1 of 1 test file. Concrete criteria are named in matching behavior tests.",
          model: "fixture",
        },
        score: 80,
      },
    },
  ],
});
