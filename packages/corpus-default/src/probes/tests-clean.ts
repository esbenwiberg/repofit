import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { incompleteCheck } from "./_shared/command-outcome.js";

export default defineProbe({
  id: "tests.clean",
  version: "2.1.0",
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "executed",
  evidence: ["toolchain", "commands"],

  rationale: `
    A configured test runner only helps an agent verify itself if the
    suite is actually green. This runs the test command for the primary
    stack (Node \`npm test\`, Python \`pytest\`, .NET \`dotnet test\`,
    Go \`go test ./...\`) and reports clean only when it exits zero.
    A red suite is a feedback loop the agent can't trust — every change
    looks like it broke something even when it didn't.
  `,

  remediation:
    "Reproduce the failing case with the same seed, environment and command. Compare setup and assertion failures across attempts, then verify the fix in isolation and in the full suite. Any temporary quarantine needs an owner, expiry and monitored run.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.test;
    if (!cmd) {
      return {
        kind: "na",
        reason:
          ev.toolchain.commandNotes?.test ??
          "no test command — declare toolchain.commands.test in repofit.config.json, or configure a test runner for your stack (e.g. pytest, an npm 'test' script)",
      };
    }
    const run = await ev.commands.run({
      argv: cmd.argv,
      killProcessGroup: true,
      timeoutMs: 600_000,
    });
    const failure = incompleteCheck("test", run);
    if (failure) return failure;
    return run.exitCode === 0
      ? { kind: "predicate", value: true }
      : { kind: "predicate", value: false, detail: `test exited ${run.exitCode}` };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "command-timed-out",
      evidence: {
        toolchain: { commands: { test: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: null, timedOut: true }],
      },
      expect: { reading: { kind: "error", error: "test command timed out" }, score: null },
    },
    {
      name: "no-test-command",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: {
          kind: "na",
          reason:
            "no test command — declare toolchain.commands.test in repofit.config.json, or configure a test runner for your stack (e.g. pytest, an npm 'test' script)",
        },
        score: null,
      },
    },
    {
      name: "node-tests-clean",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: { test: { source: "node", argv: ["npm", "test", "--silent"] } },
        },
        commands: [{ argv: ["npm", "test", "--silent"], exitCode: 0, durationMs: 4500 }],
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "python-pytest-failing",
      evidence: {
        toolchain: {
          stacks: ["python"],
          primary: "python",
          commands: { test: { source: "python", argv: ["pytest"] } },
        },
        commands: [{ argv: ["pytest"], exitCode: 1, durationMs: 3000 }],
      },
      expect: { reading: { kind: "predicate", value: false, detail: "test exited 1" }, score: 0 },
    },
  ],
});
