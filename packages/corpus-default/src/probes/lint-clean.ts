import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { incompleteCheck } from "./_shared/command-outcome.js";

export default defineProbe({
  id: "lint.clean",
  version: "2.1.0",
  dimensions: [
    { id: "feedback", weight: 1 },
    { id: "consistency", weight: 0.5 },
  ],
  tier: "executed",
  evidence: ["toolchain", "commands"],

  rationale: `
    A configured linter that the codebase doesn't actually pass is a
    half-set gate. This runs the lint command for the primary stack
    (Node \`npm run lint\`, Python \`ruff check .\`, .NET
    \`dotnet format --verify-no-changes\`, Go \`golangci-lint run\` or
    \`go vet ./...\`) and reports clean only when it exits zero.
  `,

  remediation:
    "Reproduce the first reported rule and location. Fix the issue or document a narrow exception, then rerun the check without write flags.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.lint;
    if (!cmd) {
      return {
        kind: "na",
        reason:
          ev.toolchain.commandNotes?.lint ??
          "no lint command — declare toolchain.commands.lint in repofit.config.json, or configure a lint tool for your stack (e.g. ruff, golangci-lint, npm run lint)",
      };
    }
    const run = await ev.commands.run({
      argv: cmd.argv,
      killProcessGroup: true,
      timeoutMs: 300_000,
    });
    const failure = incompleteCheck("lint", run);
    if (failure) return failure;
    return run.exitCode === 0
      ? { kind: "predicate", value: true }
      : { kind: "predicate", value: false, detail: `lint exited ${run.exitCode}` };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "command-timed-out",
      evidence: {
        toolchain: { commands: { lint: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: null, timedOut: true }],
      },
      expect: { reading: { kind: "error", error: "lint command timed out" }, score: null },
    },
    {
      name: "no-lint-command",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: {
          kind: "na",
          reason:
            "no lint command — declare toolchain.commands.lint in repofit.config.json, or configure a lint tool for your stack (e.g. ruff, golangci-lint, npm run lint)",
        },
        score: null,
      },
    },
    {
      name: "node-lint-clean",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: {
            lint: { source: "node", argv: ["npm", "run", "lint", "--silent"] },
          },
        },
        commands: [{ argv: ["npm", "run", "lint", "--silent"], exitCode: 0, durationMs: 500 }],
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "node-lint-dirty",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: {
            lint: { source: "node", argv: ["npm", "run", "lint", "--silent"] },
          },
        },
        commands: [{ argv: ["npm", "run", "lint", "--silent"], exitCode: 1, durationMs: 500 }],
      },
      expect: { reading: { kind: "predicate", value: false, detail: "lint exited 1" }, score: 0 },
    },
    {
      name: "python-ruff-clean",
      evidence: {
        toolchain: {
          stacks: ["python"],
          primary: "python",
          commands: {
            lint: { source: "python", argv: ["ruff", "check", "."] },
          },
        },
        commands: [{ argv: ["ruff", "check", "."], exitCode: 0, durationMs: 300 }],
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "dotnet-format-dirty",
      evidence: {
        toolchain: {
          stacks: ["dotnet"],
          primary: "dotnet",
          commands: {
            lint: { source: "dotnet", argv: ["dotnet", "format", "--verify-no-changes"] },
          },
        },
        commands: [
          {
            argv: ["dotnet", "format", "--verify-no-changes"],
            exitCode: 2,
            durationMs: 2000,
          },
        ],
      },
      expect: { reading: { kind: "predicate", value: false, detail: "lint exited 2" }, score: 0 },
    },
  ],
});
