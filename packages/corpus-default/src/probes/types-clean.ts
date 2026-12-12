import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { incompleteCheck } from "./_shared/command-outcome.js";

export default defineProbe({
  id: "types.clean",
  version: "2.1.0",
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "executed",
  evidence: ["toolchain", "commands"],

  rationale: `
    Type errors that ship are a clear gate failure. This runs the
    typecheck command for the primary stack (Node typecheck script or
    \`tsc --noEmit\`, Python \`mypy .\`) and reports clean only on
    exit zero. N/A on stacks where typecheck is baked into build
    (.NET, Go) or no type-checker is configured.
  `,

  remediation:
    "Reproduce the first diagnostic using the same compiler and project configuration. Correct the incompatible types, then rerun the check without widening suppressions.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.typecheck;
    if (!cmd) {
      return {
        kind: "na",
        reason:
          ev.toolchain.commandNotes?.typecheck ??
          "no typecheck command — declare toolchain.commands.typecheck in repofit.config.json, or configure a type-checker for your stack (e.g. tsc, mypy)",
      };
    }
    const run = await ev.commands.run({
      argv: cmd.argv,
      killProcessGroup: true,
      timeoutMs: 300_000,
    });
    const failure = incompleteCheck("typecheck", run);
    if (failure) return failure;
    return run.exitCode === 0
      ? { kind: "predicate", value: true }
      : { kind: "predicate", value: false, detail: `typecheck exited ${run.exitCode}` };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "command-timed-out",
      evidence: {
        toolchain: { commands: { typecheck: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: null, timedOut: true }],
      },
      expect: { reading: { kind: "error", error: "typecheck command timed out" }, score: null },
    },
    {
      name: "no-typecheck-command",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: {
          kind: "na",
          reason:
            "no typecheck command — declare toolchain.commands.typecheck in repofit.config.json, or configure a type-checker for your stack (e.g. tsc, mypy)",
        },
        score: null,
      },
    },
    {
      name: "node-tsc-clean",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: {
            typecheck: { source: "node", argv: ["npm", "run", "typecheck", "--silent"] },
          },
        },
        commands: [
          { argv: ["npm", "run", "typecheck", "--silent"], exitCode: 0, durationMs: 4500 },
        ],
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "python-mypy-dirty",
      evidence: {
        toolchain: {
          stacks: ["python"],
          primary: "python",
          commands: { typecheck: { source: "python", argv: ["mypy", "."] } },
        },
        commands: [{ argv: ["mypy", "."], exitCode: 1, durationMs: 2000 }],
      },
      expect: {
        reading: { kind: "predicate", value: false, detail: "typecheck exited 1" },
        score: 0,
      },
    },
  ],
});
