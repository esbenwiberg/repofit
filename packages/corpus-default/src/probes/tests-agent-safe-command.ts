import { defineProbe, inspectTestCommand } from "@esbenwiberg/repofit/sdk";

export default defineProbe({
  id: "tests.agent-safe-command",
  version: "2.1.0",
  dimensions: [
    { id: "feedback", weight: 1 },
    { id: "latency", weight: 0.5 },
  ],
  tier: "static",
  evidence: ["node_package", "toolchain"],

  rationale:
    "Inspect the selected command, including the Node script body, lifecycle hooks and simple aliases. A recognized runner indicates a candidate for local verification. Only an executed run can establish speed or isolation.",
  remediation:
    "Expose a focused local suite, for example test:unit. Keep browser coverage in CI or opt in explicitly via toolchain.commands.test. Inspect the selected command and compare repeat timings before calling it fast.",

  async detect(ev) {
    const test = ev.toolchain.commands.test;
    if (!ev.toolchain.primary && !test) return { kind: "na", reason: "no supported primary stack" };
    const fallback = "repofit.config.json#toolchain.commands.test";
    if (!test) {
      return {
        kind: "inventory",
        items: [
          {
            location: { path: fallback },
            severity: "warn",
            message:
              ev.toolchain.commandNotes?.test ??
              "no fast test command resolved for the primary stack",
          },
        ],
      };
    }
    const { script, suite } = inspectTestCommand(test, ev.node_package.scripts);
    if (suite === "unknown")
      return { kind: "na", reason: "selected test wrapper does not identify a suite" };
    if (suite === "runner") return { kind: "inventory", items: [] };
    return {
      kind: "inventory",
      items: [
        {
          location: {
            path: test.source === "node" && script ? `package.json#scripts.${script}` : fallback,
          },
          severity: "warn",
          message:
            suite === "browser"
              ? "selected test command appears to run browser or e2e tests"
              : "selected script is a placeholder",
        },
      ],
    };
  },

  score: {
    kind: "inventory",
    severityWeights: { info: 1, warn: 3, error: 10 },
    bands: [{ upTo: 0, score: 100 }, { upTo: 3, score: 70 }, { score: 0 }],
  },

  fixtures: [
    {
      name: "browser-behind-agent-script",
      evidence: {
        toolchain: {
          primary: "node",
          commands: { test: { source: "node", argv: ["pnpm", "run", "test:agent"] } },
        },
        node_package: { present: true, scripts: { "test:agent": "playwright test" } },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "package.json#scripts.test:agent" },
              severity: "warn",
              message: "selected test command appears to run browser or e2e tests",
            },
          ],
        },
        score: 70,
      },
    },
    {
      name: "explicit-suite-overrides-browser-default",
      evidence: {
        toolchain: {
          primary: "node",
          commands: { test: { source: "explicit", argv: ["vitest", "run"] } },
        },
        node_package: { present: true, scripts: { test: "playwright test" } },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "opaque-wrapper",
      evidence: {
        toolchain: {
          primary: "node",
          commands: { test: { source: "node", argv: ["yarn", "run", "test:agent"] } },
        },
        node_package: { present: true, scripts: { "test:agent": "./check.sh" } },
      },
      expect: {
        reading: { kind: "na", reason: "selected test wrapper does not identify a suite" },
        score: null,
      },
    },
    {
      name: "no-supported-stack",
      evidence: { toolchain: { primary: null } },
      expect: { reading: { kind: "na", reason: "no supported primary stack" }, score: null },
    },
    {
      name: "python-pytest-is-safe",
      evidence: {
        toolchain: {
          stacks: ["python"],
          primary: "python",
          commands: { test: { source: "python", argv: ["pytest"] } },
        },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "primary-stack-without-test-command",
      evidence: {
        toolchain: {
          stacks: ["python"],
          primary: "python",
          commands: { test: null },
        },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "repofit.config.json#toolchain.commands.test" },
              severity: "warn",
              message: "no fast test command resolved for the primary stack",
            },
          ],
        },
        score: 70,
      },
    },
    {
      name: "safe-test-script-present",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: { test: { source: "node", argv: ["npm", "run", "test:agent", "--silent"] } },
        },
        node_package: {
          present: true,
          scripts: { test: "playwright test", "test:agent": "vitest run" },
        },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "normal-npm-test",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: { test: { source: "node", argv: ["npm", "test", "--silent"] } },
        },
        node_package: { present: true, scripts: { test: "vitest run" } },
      },
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "e2e-only-npm-test",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: { test: { source: "node", argv: ["npm", "test", "--silent"] } },
        },
        node_package: { present: true, scripts: { test: "playwright test" } },
      },
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "package.json#scripts.test" },
              severity: "warn",
              message: "selected test command appears to run browser or e2e tests",
            },
          ],
        },
        score: 70,
      },
    },
  ],
});
