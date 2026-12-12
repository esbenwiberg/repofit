import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { commandSignals } from "./_shared/command-signals.js";
import { weakEvidence } from "./_shared/verification-fixture.js";

const PROBE_VERSION = "1.2.0";
const MAX_README_CHARS = 6_000;
const MAX_INPUT_CHARS = 14_000;

const BOOT_FILES = [
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "Dockerfile",
  ".devcontainer/devcontainer.json",
  ".devcontainer.json",
  "Makefile",
  "Procfile",
  "Taskfile.yml",
  "Taskfile.yaml",
  "justfile",
  ".env.example",
  ".env.sample",
  ".env.template",
];

const DATA_HINTS = [
  "fixtures",
  "fixture",
  "seeds",
  "seed",
  "sample-data",
  "samples",
  "examples",
  "demo",
  "demo-data",
  "mocks",
  "mock-data",
  "test-data",
  "scripts/seed.ts",
  "scripts/seed.js",
  "scripts/seed.sh",
  "prisma/seed.ts",
  "prisma/seed.js",
  "db/seeds",
];

const DEV_SCRIPT_HINTS = ["dev", "start", "serve", "watch", "run", "preview", "demo"];
const HEALTH_HINTS = [
  "smoke",
  "smoketest",
  "smoke-test",
  "e2e",
  "integration",
  "healthcheck",
  "health-check",
];

const README_SECTION =
  /^#+\s+(?:development|running locally|getting started|quickstart|setup|local dev|run|usage)/im;

const RUBRIC = {
  task: "Infer whether the documented workflow is reproducible. Nothing has been booted or verified. Judge the relevant service, library or CLI workflow and explicitly identify assumptions.",
  criteria: [
    {
      id: "bootable",
      description:
        "Does the project give exact setup and run commands for the relevant workflow? A CLI invocation or library example can be sufficient.",
    },
    {
      id: "has-data",
      description:
        "Are required inputs available through safe sample data, fixtures or example arguments? Give full credit if data setup is unnecessary.",
    },
    {
      id: "self-verifies",
      description:
        "Can an agent check an expected result and clean up afterward? Accept an example with expected output and exit code, a targeted contract test or a seeded service flow.",
    },
    {
      id: "documented",
      description:
        "Is the dev loop written down — in README, CONTRIBUTING, AGENTS.md / CLAUDE.md, or the entry-point script's comments? Implicit setups that work for the original author but require ambient knowledge score low.",
    },
  ],
} as const;

function findDataHints(allPaths: string[]): string[] {
  const hits = new Set<string>();
  for (const path of allPaths) {
    for (const h of DATA_HINTS) {
      if (
        path === h ||
        path.startsWith(`${h}/`) ||
        path.includes(`/${h}/`) ||
        path.endsWith(`/${h}`)
      ) {
        hits.add(h);
      }
    }
  }
  return [...hits].sort();
}

function findDevScripts(scripts: Record<string, string>): { name: string; body: string }[] {
  const matches: { name: string; body: string }[] = [];
  for (const [name, body] of Object.entries(scripts)) {
    if (DEV_SCRIPT_HINTS.some((h) => name === h || name.startsWith(`${h}:`))) {
      matches.push({ name, body });
    }
  }
  return matches;
}

function findHealthScripts(scripts: Record<string, string>): string[] {
  return Object.keys(scripts).filter((name) => HEALTH_HINTS.some((h) => name.includes(h)));
}

function setupExcerpt(readme: string) {
  if (readme.length <= MAX_README_CHARS) return readme;
  const section =
    /^#+\s+(?:development|running locally|local dev|build|smoke(?: test)?|verification)\b/im.exec(
      readme,
    );
  if (!section || section.index < MAX_README_CHARS / 2) return readme.slice(0, MAX_README_CHARS);
  const opening = readme.slice(0, MAX_README_CHARS / 2);
  return `${opening}\n[...]\n${readme.slice(section.index)}`.slice(0, MAX_README_CHARS);
}

export default defineProbe({
  id: "runtime.dev-loop-bootable",
  version: PROBE_VERSION,
  dimensions: [
    { id: "feedback", weight: 1 },
    { id: "context", weight: 0.5 },
  ],
  tier: "reasoned",
  evidence: ["files", "size_stats", "node_package", "agent_config", "judge"],

  rationale:
    "Review available setup, sample inputs, smoke checks and documentation for a repeatable local workflow. This is a static inference without a live boot.",
  remediation:
    "Document one reproducible smoke check. For a CLI or library show example input, expected output and failure behavior. For a service include isolated setup, seed data, an observable result and cleanup. Verify the steps in a fresh checkout.",

  async detect(ev) {
    const allPaths = ev.size_stats.files.map((f) => f.path);
    const bootFilesFound = BOOT_FILES.filter((p) => ev.files.has(p));
    const dataHints = findDataHints(allPaths);

    const scripts = ev.node_package.present ? ev.node_package.scripts : {};
    const devScripts = findDevScripts(scripts);
    const healthScripts = findHealthScripts(scripts);

    const readme = await ev.files.readText("README.md");
    const guidancePaths = ev.agent_config.guidance.map((g) => g.path);
    const contributing =
      (await ev.files.readText("CONTRIBUTING.md")) ??
      (await ev.files.readText("docs/CONTRIBUTING.md"));

    const readmeHasDevSection = readme ? README_SECTION.test(readme) : false;
    const readmeSlice = readme ? setupExcerpt(readme) : "";

    if (
      bootFilesFound.length === 0 &&
      devScripts.length === 0 &&
      dataHints.length === 0 &&
      !readmeHasDevSection &&
      !contributing &&
      guidancePaths.length === 0
    ) {
      return { kind: "na", reason: "no dev-loop signals (boot files, dev scripts, data, docs)" };
    }

    const lines: string[] = [];
    lines.push("# Boot files present");
    lines.push(bootFilesFound.length === 0 ? "(none)" : bootFilesFound.join("\n"));
    lines.push("", "# Dev / start scripts (package.json)");
    if (devScripts.length === 0) {
      lines.push("(none)");
    } else {
      for (const s of devScripts) lines.push(`${s.name}: ${commandSignals(s.body)}`);
    }
    lines.push("", "# Sample-data / fixture indicators (paths)");
    lines.push(dataHints.length === 0 ? "(none detected)" : dataHints.join("\n"));
    lines.push("", "# Health / smoke / e2e scripts");
    lines.push(healthScripts.length === 0 ? "(none)" : healthScripts.join("\n"));
    lines.push("", "# Agent-guidance files present");
    lines.push(guidancePaths.length === 0 ? "(none)" : guidancePaths.join("\n"));
    lines.push("", "# CONTRIBUTING.md present", contributing ? "yes" : "no");
    lines.push("", "# README excerpt", "", readmeSlice || "(no README.md)");

    const input = lines.join("\n").slice(0, MAX_INPUT_CHARS);

    const result = await ev.judge.score({
      probeId: "runtime.dev-loop-bootable",
      probeVersion: PROBE_VERSION,
      input,
      rubric: RUBRIC,
    });

    return {
      kind: "judge",
      score: result.score,
      perCriterion: result.perCriterion,
      rationale: `Inferred from setup and documentation. ${result.rationale}`,
      model: result.model,
    };
  },

  score: { kind: "judge" },

  fixtures: [
    weakEvidence(
      { "README.md": "## Getting started\nAsk a maintainer for setup details." },
      "Inferred from setup and documentation",
      "Setup requires undocumented steps.",
    ),
    {
      name: "no-signals",
      evidence: {
        node_package: { present: false },
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
        agent_config: { guidance: [] },
      },
      expect: {
        reading: {
          kind: "na",
          reason: "no dev-loop signals (boot files, dev scripts, data, docs)",
        },
        score: null,
      },
    },
    {
      name: "compose-and-seed",
      evidence: {
        files: { "README.md": "# proj\n\n## Development\n\ndocker compose up; npm run seed.\n" },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 200,
          totalFiles: 2,
          files: [
            { path: "docker-compose.yml", bytes: 100, lines: 10, depth: 0 },
            { path: "fixtures/users.json", bytes: 100, lines: 10, depth: 1 },
          ],
        },
        node_package: {
          present: true,
          scripts: { dev: "next dev", seed: "tsx scripts/seed.ts", "test:e2e": "playwright test" },
        },
        agent_config: { guidance: [{ path: "CLAUDE.md", bytes: 100, lines: 10 }] },
        judge: {
          score: 80,
          perCriterion: {
            bootable: 80,
            "has-data": 80,
            "self-verifies": 80,
            documented: 80,
          },
          rationale: "Compose + dev script + fixtures + e2e — full loop.",
          model: "fixture",
        },
      },
      expect: {
        reading: {
          kind: "judge",
          score: 80,
          perCriterion: {
            bootable: 80,
            "has-data": 80,
            "self-verifies": 80,
            documented: 80,
          },
          rationale:
            "Inferred from setup and documentation. Compose + dev script + fixtures + e2e — full loop.",
          model: "fixture",
        },
        score: 80,
      },
    },
  ],
});
