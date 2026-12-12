import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { incompleteCheck } from "./_shared/command-outcome.js";

export default defineProbe({
  id: "build.clean",
  version: "2.1.0",
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "executed",
  evidence: ["toolchain", "commands"],

  rationale: `
    A configured build that doesn't actually pass is a half-set gate.
    This runs the build command for the primary stack
    (Node \`npm run build\`, Python \`python -m build\`,
    .NET \`dotnet build\`, Go \`go build ./...\`) and reports clean
    only when it exits zero.
  `,

  remediation:
    "Reproduce the first build failure using the same workspace, dependencies and environment. Fix setup or compilation, then verify that the build produces the expected artifact.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.build;
    if (!cmd) {
      return {
        kind: "na",
        reason:
          ev.toolchain.commandNotes?.build ??
          "no build command — declare toolchain.commands.build in repofit.config.json, or configure a build for your stack (e.g. an npm 'build' script, a [build-system] in pyproject.toml)",
      };
    }
    const run = await ev.commands.run({
      argv: cmd.argv,
      killProcessGroup: true,
      timeoutMs: 600_000,
    });
    const failure = incompleteCheck("build", run);
    if (failure) return failure;
    return run.exitCode === 0
      ? { kind: "predicate", value: true }
      : { kind: "predicate", value: false, detail: `build exited ${run.exitCode}` };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "command-timed-out",
      evidence: {
        toolchain: { commands: { build: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: null, timedOut: true }],
      },
      expect: { reading: { kind: "error", error: "build command timed out" }, score: null },
    },
    {
      name: "no-build-command",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: {
          kind: "na",
          reason:
            "no build command — declare toolchain.commands.build in repofit.config.json, or configure a build for your stack (e.g. an npm 'build' script, a [build-system] in pyproject.toml)",
        },
        score: null,
      },
    },
    {
      name: "node-build-clean",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: {
            build: { source: "node", argv: ["npm", "run", "build", "--silent"] },
          },
        },
        commands: [{ argv: ["npm", "run", "build", "--silent"], exitCode: 0, durationMs: 3200 }],
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "go-build-fails",
      evidence: {
        toolchain: {
          stacks: ["go"],
          primary: "go",
          commands: {
            build: { source: "go", argv: ["go", "build", "./..."] },
          },
        },
        commands: [{ argv: ["go", "build", "./..."], exitCode: 1, durationMs: 1000 }],
      },
      expect: { reading: { kind: "predicate", value: false, detail: "build exited 1" }, score: 0 },
    },
  ],
});
