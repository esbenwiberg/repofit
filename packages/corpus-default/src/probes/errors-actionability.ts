import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { commandSignals } from "./_shared/command-signals.js";

const PROBE_VERSION = "2.1.0";
const MAX_INPUT_CHARS = 6_000;

const RUBRIC = {
  task: "Infer diagnostic quality from configuration only. No failures were run. State what remains unknown and propose one way to verify a failing case.",
  criteria: [
    {
      id: "tool-clarity",
      description:
        "Are the configured tools likely to preserve a rule or assertion, a location and a specific failure? Tool choice alone cannot confirm output quality.",
    },
    {
      id: "output-discipline",
      description:
        "Do scripts appear to discard diagnostics or obscure the failed command? Distinguish quiet package-manager logs from suppressed tool errors. Labeled parallel output is acceptable.",
    },
    {
      id: "feedback-loop-coverage",
      description:
        "Can an agent identify and rerun the relevant failing step? Consider the actual stack. Ignore checks that are unnecessary for this project.",
    },
  ],
} as const;

export default defineProbe({
  id: "errors.actionability",
  version: PROBE_VERSION,
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "reasoned",
  evidence: [
    "node_package",
    "python_project",
    "dotnet_project",
    "go_module",
    "toolchain",
    "files",
    "judge",
  ],

  rationale:
    "Infer whether configured checks are likely to explain failures. Actual failure output can differ from configuration.",
  remediation:
    "In a disposable checkout, introduce one known failing assertion and run the relevant command. Verify a nonzero exit, location, expected and actual behavior, and a focused rerun command. Preserve those diagnostics in CI.",

  async detect(ev) {
    if (
      !ev.toolchain.primary &&
      !ev.node_package.present &&
      !Object.entries(ev.toolchain.commands).some(([phase, cmd]) => phase !== "secrets" && cmd)
    ) {
      return { kind: "na", reason: "no supported stack or package.json scripts" };
    }

    const nodeConfigs = [
      "tsconfig.json",
      "biome.json",
      "biome.jsonc",
      "eslint.config.js",
      "eslint.config.mjs",
      ".eslintrc",
      ".eslintrc.json",
      ".eslintrc.cjs",
      "vitest.config.ts",
      "vitest.config.js",
      "jest.config.ts",
      "jest.config.js",
      ".prettierrc",
      "prettier.config.js",
    ];
    const presentNodeConfigs = nodeConfigs.filter((p) => ev.files.has(p));
    const pythonConfigs = [
      ev.python_project.pyproject?.path,
      ...(ev.python_project.configFiles ?? []),
    ].filter((p): p is string => typeof p === "string" && p.length > 0);
    const dotnetConfigs = [
      ...ev.dotnet_project.solutions,
      ...ev.dotnet_project.projects.map((p) => p.path),
      ev.dotnet_project.centralPackageManagement?.path,
    ].filter((p): p is string => typeof p === "string" && p.length > 0);
    const goConfigs = ev.go_module.modules.map((m) => m.path);

    const lines: string[] = ["# supported stacks", ""];
    lines.push(`primary: ${ev.toolchain.primary ?? "(none)"}`);
    lines.push(
      `detected: ${ev.toolchain.stacks.length === 0 ? "(none)" : ev.toolchain.stacks.join(", ")}`,
    );

    lines.push("", "# resolved toolchain commands", "");
    let commandCount = 0;
    for (const [phase, cmd] of Object.entries(ev.toolchain.commands)) {
      if (!cmd || phase === "secrets") continue;
      commandCount += 1;
      lines.push(`${phase}: ${commandSignals(cmd.argv.join(" "))} (${cmd.source})`);
    }

    const scripts = ev.node_package.scripts;
    const scriptEntries = Object.entries(scripts);
    lines.push("", "# package.json scripts", "");
    if (!ev.node_package.present) {
      lines.push("(no package.json)");
    } else if (scriptEntries.length === 0) {
      lines.push("(none detected)");
    }
    for (const [name, body] of Object.entries(scripts)) {
      commandCount += 1;
      lines.push(`${name}: ${commandSignals(body)}`);
    }

    if (commandCount === 0) {
      return { kind: "na", reason: "no toolchain commands configured" };
    }

    lines.push("", "# tool configs present", "");
    const presentConfigs = [
      ...presentNodeConfigs,
      ...pythonConfigs,
      ...dotnetConfigs,
      ...goConfigs,
    ];
    lines.push(presentConfigs.length === 0 ? "(none detected)" : presentConfigs.join("\n"));

    const deps = Object.keys({
      ...(ev.node_package.dependencies ?? {}),
      ...(ev.node_package.devDependencies ?? {}),
    });
    const toolDeps = deps.filter((d) =>
      /^(?:@biomejs|biome|eslint|prettier|typescript|vitest|jest|mocha|tsx|tsc|tap)\b/.test(d),
    );
    lines.push("", "# tool-related dependencies", "");
    lines.push(
      [
        ...toolDeps.sort(),
        ...(ev.python_project.pyproject?.toolHints ?? []),
        ...(ev.python_project.requirementsToolHints ?? []),
      ].join("\n") || "(none detected)",
    );

    const input = lines.join("\n").slice(0, MAX_INPUT_CHARS);

    const result = await ev.judge.score({
      probeId: "errors.actionability",
      probeVersion: PROBE_VERSION,
      input,
      rubric: RUBRIC,
    });

    return {
      kind: "judge",
      score: result.score,
      perCriterion: result.perCriterion,
      rationale: `Inferred from configuration. ${result.rationale}`,
      model: result.model,
    };
  },

  score: { kind: "judge" },

  fixtures: [
    {
      name: "no-supported-stack",
      evidence: { node_package: { present: false }, toolchain: { primary: null } },
      expect: {
        reading: { kind: "na", reason: "no supported stack or package.json scripts" },
        score: null,
      },
    },
    {
      name: "empty-toolchain",
      evidence: {
        node_package: { present: true, scripts: {} },
        toolchain: { stacks: ["node"], primary: "node", commands: {} },
      },
      expect: { reading: { kind: "na", reason: "no toolchain commands configured" }, score: null },
    },
    {
      name: "strong-toolchain",
      evidence: {
        node_package: {
          present: true,
          scripts: { typecheck: "tsc --noEmit", lint: "biome check .", test: "vitest run" },
          devDependencies: { typescript: "^5", "@biomejs/biome": "^2", vitest: "^4" },
        },
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: {
            typecheck: { source: "node", argv: ["npm", "run", "typecheck", "--silent"] },
            lint: { source: "node", argv: ["npm", "run", "lint", "--silent"] },
            test: { source: "node", argv: ["npm", "test", "--silent"] },
          },
        },
        files: ["tsconfig.json", "biome.json", "vitest.config.ts"],
        judge: {
          score: 80,
          perCriterion: {
            "tool-clarity": 80,
            "output-discipline": 80,
            "feedback-loop-coverage": 80,
          },
          rationale: "TSC, Biome, Vitest — all known for clear diagnostics; full loop covered.",
          model: "fixture",
        },
      },
      expect: {
        reading: {
          kind: "judge",
          score: 80,
          perCriterion: {
            "tool-clarity": 80,
            "output-discipline": 80,
            "feedback-loop-coverage": 80,
          },
          rationale:
            "Inferred from configuration. TSC, Biome, Vitest — all known for clear diagnostics; full loop covered.",
          model: "fixture",
        },
        score: 80,
      },
    },
    {
      name: "strong-python-toolchain",
      evidence: {
        python_project: {
          present: true,
          pyproject: {
            path: "pyproject.toml",
            hasBuildSystem: true,
            tools: ["mypy", "pytest", "ruff"],
            toolHints: ["mypy", "pytest", "ruff"],
          },
          configFiles: ["pytest.ini"],
        },
        toolchain: {
          stacks: ["python"],
          primary: "python",
          commands: {
            build: { source: "python", argv: ["python", "-m", "build"] },
            typecheck: { source: "python", argv: ["mypy", "."] },
            lint: { source: "python", argv: ["ruff", "check", "."] },
            test: { source: "python", argv: ["pytest"] },
          },
        },
        files: ["pyproject.toml", "pytest.ini"],
        judge: {
          score: 80,
          perCriterion: {
            "tool-clarity": 80,
            "output-discipline": 80,
            "feedback-loop-coverage": 80,
          },
          rationale: "Pytest, Ruff, mypy, and python -m build provide clear diagnostics.",
          model: "fixture",
        },
      },
      expect: {
        reading: {
          kind: "judge",
          score: 80,
          perCriterion: {
            "tool-clarity": 80,
            "output-discipline": 80,
            "feedback-loop-coverage": 80,
          },
          rationale:
            "Inferred from configuration. Pytest, Ruff, mypy, and python -m build provide clear diagnostics.",
          model: "fixture",
        },
        score: 80,
      },
    },
    {
      name: "opaque-scripts",
      evidence: {
        node_package: {
          present: true,
          scripts: { build: "./build.sh 2>/dev/null", test: "echo no tests" },
        },
        files: [],
        judge: {
          score: 20,
          perCriterion: {
            "tool-clarity": 0,
            "output-discipline": 20,
            "feedback-loop-coverage": 20,
          },
          rationale: "Homegrown script, output silenced, no real tests.",
          model: "fixture",
        },
      },
      expect: {
        reading: {
          kind: "judge",
          score: 20,
          perCriterion: {
            "tool-clarity": 0,
            "output-discipline": 20,
            "feedback-loop-coverage": 20,
          },
          rationale:
            "Inferred from configuration. Homegrown script, output silenced, no real tests.",
          model: "fixture",
        },
        score: 20,
      },
    },
  ],
});
