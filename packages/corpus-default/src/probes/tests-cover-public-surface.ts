import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { sampleSize } from "./_shared/sampling.js";
import { weakEvidence } from "./_shared/verification-fixture.js";

const PROBE_VERSION = "2.1.0";
const MAX_SOURCE_FILES = 30;
const MAX_TEST_FILES = 30;
const MAX_INPUT_CHARS = 12_000;

import { isProjectSource, isTestFile, spreadPaths } from "./_shared/test-discovery.js";

const RUBRIC = {
  task: "Assess only the sampled public interfaces and behavioral test evidence. Omitted symbols or references do not establish gaps in the full suite.",
  criteria: [
    {
      id: "surface-named",
      description:
        "Do tests verify externally visible contracts? Accept named APIs, CLI output and exit status, HTTP behavior and integration tests. An import alone is weak evidence.",
    },
    {
      id: "breadth",
      description:
        "Which sampled interfaces have visible assertions? Describe uncertainty about unobserved packages and omitted excerpts.",
    },
    {
      id: "discoverability",
      description:
        "Are tests located so an agent can find them — colocated next to sources (foo.ts + foo.test.ts), in a parallel test/ tree that mirrors src/, or in __tests__ folders? Tests scattered with no convention or all stuffed into one mega-file score lower.",
    },
  ],
} as const;

function extract(text: string, pattern: RegExp): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n/)) {
    if (pattern.test(line)) out.push(line.trim());
  }
  return out;
}

function extractPublicSurface(path: string, text: string): string[] {
  if (/\.(?:[cm]?[jt]sx?)$/i.test(path)) {
    return [
      ...extract(
        text,
        /^\s*export\s+(?:(?:async\s+)?function|class|const|let|var|interface|type|enum|default)\s+\w+/,
      ),
      ...extract(text, /^\s*export\s*\{[^}]+\}/),
    ];
  }
  if (/\.py$/i.test(path)) {
    return [
      ...extract(text, /^(?:async\s+)?def\s+[A-Za-z]\w*\s*\(/),
      ...extract(text, /^class\s+[A-Za-z]\w*\b/),
    ];
  }
  if (/\.go$/i.test(path)) {
    return [
      ...extract(text, /^func\s+(?:\([^)]*\)\s*)?[A-Z]\w*\s*\(/),
      ...extract(text, /^type\s+[A-Z]\w*\b/),
      ...extract(text, /^var\s+[A-Z]\w*\b/),
      ...extract(text, /^const\s+[A-Z]\w*\b/),
    ];
  }
  if (/\.(?:cs|java|kt)$/i.test(path)) {
    return [
      ...extract(
        text,
        /^\s*public\s+(?:sealed\s+|abstract\s+|static\s+|partial\s+)*(?:class|record|interface|enum|struct)\s+\w+/,
      ),
      ...extract(
        text,
        /^\s*public\s+(?:static\s+|virtual\s+|override\s+|async\s+)*[\w<>[\],.?]+\s+\w+\s*\(/,
      ),
    ];
  }
  if (/\.rs$/i.test(path)) return extract(text, /^\s*pub\s+/);
  if (/\.rb$/i.test(path)) return extract(text, /^\s*(?:class|def|module)\s+/);
  return [];
}

function extractTestReferences(path: string, text: string): string[] {
  if (/\.(?:[cm]?[jt]sx?)$/i.test(path)) {
    return extract(text, /^\s*import\s.+?from\s+["'][^"']+["']/);
  }
  if (/\.py$/i.test(path)) {
    return [
      ...extract(text, /^\s*from\s+[A-Za-z_][\w.]*\s+import\s+.+/),
      ...extract(text, /^\s*import\s+[A-Za-z_][\w.]*(?:\s+as\s+\w+)?/),
    ];
  }
  if (/\.go$/i.test(path)) {
    return [
      ...extract(text, /^\s*import\s+(?:\w+\s+)?".+"/),
      ...extract(text, /^\s*(?:\w+\s+)?".+"$/),
    ];
  }
  if (/\.(?:cs|java|kt)$/i.test(path)) {
    return extract(text, /^\s*using\s+[\w.]+;/);
  }
  return [];
}

export default defineProbe({
  id: "tests.cover-public-surface",
  version: PROBE_VERSION,
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "reasoned",
  evidence: ["files", "size_stats", "judge"],

  rationale:
    "Compare a sample of public APIs and CLI entry points with test descriptions, assertions and imports. This estimates visible behavioral coverage. It does not execute tests.",
  remediation:
    "Choose an important public behavior and locate its actual tests. If missing, add a focused regression test that fails when the behavior changes. For a CLI assert output and exit status, for a service check the response and side effects.",

  async detect(ev) {
    const allPaths = ev.size_stats.files.filter(isProjectSource).map((f) => f.path);
    const testPaths = spreadPaths(allPaths.filter(isTestFile));
    const sourcePaths = spreadPaths(allPaths.filter((p) => !isTestFile(p)));

    if (testPaths.length === 0) {
      return { kind: "na", reason: "no test files detected" };
    }
    if (sourcePaths.length === 0) {
      return { kind: "na", reason: "no source files detected" };
    }

    const exportLines: string[] = [];
    const sourcesToScan = sourcePaths.slice(0, MAX_SOURCE_FILES);
    for (const p of sourcesToScan) {
      const text = await ev.files.readText(p);
      if (!text) continue;
      const lines = [
        ...extract(text, /\.(?:command|option|argument|route)\s*\(|\b(?:flag\.|argparse\.)/),
        ...extractPublicSurface(p, text),
      ];
      if (lines.length)
        exportLines.push(
          `${p}: ${lines.join("\n")}`.slice(
            0,
            Math.floor((MAX_INPUT_CHARS / 2 - 300) / sourcesToScan.length),
          ),
        );
    }

    const importLines: string[] = [];
    const testsToScan = testPaths.slice(0, MAX_TEST_FILES);
    for (const p of testsToScan) {
      const text = await ev.files.readText(p);
      if (!text) continue;
      const calls = extract(
        text,
        /\b(?:expect|assert\w*|Assert\.\w+|spawnSync|execFileSync|subprocess\.run|t\.Errorf|t\.Fatalf)\b/,
      );
      const scenarios = extract(text, /\b(?:it|test|describe)\s*\(|\b(?:def test_|func Test)/);
      const lines = [
        scenarios[0],
        calls[0],
        ...extractTestReferences(p, text),
        ...calls.slice(1),
      ].filter(Boolean);
      if (lines.length)
        importLines.push(
          `${p}: ${lines.join("\n")}`.slice(
            0,
            Math.floor((MAX_INPUT_CHARS / 2 - 300) / testsToScan.length),
          ),
        );
    }

    if (exportLines.length === 0 && importLines.length === 0) {
      return { kind: "na", reason: "no exports or test imports could be extracted" };
    }

    const coverage = `Sampled ${sampleSize(exportLines.length, sourcePaths.length, "source file")} and ${sampleSize(importLines.length, testPaths.length, "test file")}`;
    const input = [
      coverage,
      "# Public surface",
      ...exportLines,
      "# Test scenarios, assertions and imports",
      ...importLines,
    ]
      .join("\n")
      .slice(0, MAX_INPUT_CHARS);

    const result = await ev.judge.score({
      probeId: "tests.cover-public-surface",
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
        "src/cli.ts": 'program.command("check");',
        "tests/cli.ts": 'test("cli starts",()=>{spawnSync("demo")})',
      },
      "Sampled 1 of 1 source file and 1 of 1 test file",
      "The test starts a process without checking its result.",
    ),
    {
      name: "no-tests",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "src/index.ts", bytes: 100, lines: 10, depth: 1 }],
        },
      },
      expect: { reading: { kind: "na", reason: "no test files detected" }, score: null },
    },
    {
      name: "no-sources",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "test/foo.test.ts", bytes: 100, lines: 10, depth: 1 }],
        },
      },
      expect: { reading: { kind: "na", reason: "no source files detected" }, score: null },
    },
    {
      name: "strong-coverage",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 200,
          totalFiles: 2,
          files: [
            { path: "src/score.ts", bytes: 100, lines: 10, depth: 1 },
            { path: "src/score.test.ts", bytes: 100, lines: 10, depth: 1 },
          ],
        },
        files: {
          "src/score.ts": "export function score(x: number) { return x * 2; }\n",
          "src/score.test.ts": 'import { score } from "./score";\ntest("score", () => {});\n',
        },
        judge: {
          score: 80,
          perCriterion: { "surface-named": 80, breadth: 80, discoverability: 80 },
          rationale: "Named exports referenced in colocated tests.",
          model: "fixture",
        },
      },
      expect: {
        reading: {
          kind: "judge",
          score: 80,
          perCriterion: { "surface-named": 80, breadth: 80, discoverability: 80 },
          rationale:
            "Sampled 1 of 1 source file and 1 of 1 test file. Named exports referenced in colocated tests.",
          model: "fixture",
        },
        score: 80,
      },
    },
    {
      name: "python-public-surface",
      evidence: {
        size_stats: {
          source: "git-ls-files",
          totalBytes: 200,
          totalFiles: 2,
          files: [
            { path: "src/demo/scoring.py", bytes: 100, lines: 10, depth: 2 },
            { path: "tests/test_scoring.py", bytes: 100, lines: 10, depth: 1 },
          ],
        },
        files: {
          "src/demo/scoring.py": "def score(value: int) -> int:\n    return value * 2\n",
          "tests/test_scoring.py":
            "from demo.scoring import score\n\ndef test_score():\n    assert score(2) == 4\n",
        },
        judge: {
          score: 80,
          perCriterion: { "surface-named": 80, breadth: 80, discoverability: 80 },
          rationale: "Python public function imported by name from mirrored tests.",
          model: "fixture",
        },
      },
      expect: {
        reading: {
          kind: "judge",
          score: 80,
          perCriterion: { "surface-named": 80, breadth: 80, discoverability: 80 },
          rationale:
            "Sampled 1 of 1 source file and 1 of 1 test file. Python public function imported by name from mirrored tests.",
          model: "fixture",
        },
        score: 80,
      },
    },
  ],
});
