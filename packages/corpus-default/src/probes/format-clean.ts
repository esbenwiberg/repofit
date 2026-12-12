import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { incompleteCheck } from "./_shared/command-outcome.js";

export default defineProbe({
  id: "format.clean",
  version: "2.1.0",
  dimensions: [
    { id: "consistency", weight: 1 },
    { id: "feedback", weight: 0.3 },
  ],
  tier: "executed",
  evidence: ["toolchain", "commands"],

  rationale: `
    Formatter configured but the codebase doesn't match it is a noisy
    rebase magnet. This invokes the format-check command for the
    primary stack (Node format:check script, Python
    \`ruff format --check .\`, Go \`gofmt -l .\`) and reports clean
    on exit zero with no outstanding files listed by gofmt. N/A on .NET where \`dotnet format\` already
    runs as the lint command.
  `,

  remediation:
    "Run the check-only command and review the reported paths. Apply formatting to the intended files, inspect the diff and rerun the check. Keep write commands separate from format:check.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.format;
    if (!cmd) {
      return {
        kind: "na",
        reason:
          ev.toolchain.commandNotes?.format ??
          "no format-check command — declare toolchain.commands.format in repofit.config.json, or configure a formatter for your stack (e.g. ruff format, gofmt, an npm 'format:check' script)",
      };
    }
    const run = await ev.commands.run({
      argv: cmd.argv,
      killProcessGroup: true,
      timeoutMs: 300_000,
    });
    const failure = incompleteCheck("format", run);
    if (failure) return failure;
    // gofmt is gnarly: exits 0 even when files need formatting, but prints them.
    // Treat any non-empty stdout from `gofmt -l` as "dirty".
    if (cmd.argv[0] === "gofmt" && cmd.argv.includes("-l") && run.exitCode === 0) {
      return { kind: "predicate", value: run.stdout.trim().length === 0 };
    }
    return run.exitCode === 0
      ? { kind: "predicate", value: true }
      : { kind: "predicate", value: false, detail: `format exited ${run.exitCode}` };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "command-timed-out",
      evidence: {
        toolchain: { commands: { format: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: null, timedOut: true }],
      },
      expect: { reading: { kind: "error", error: "format command timed out" }, score: null },
    },
    {
      name: "no-format-command",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: {
          kind: "na",
          reason:
            "no format-check command — declare toolchain.commands.format in repofit.config.json, or configure a formatter for your stack (e.g. ruff format, gofmt, an npm 'format:check' script)",
        },
        score: null,
      },
    },
    {
      name: "node-format-clean",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: {
            format: { source: "node", argv: ["npm", "run", "format:check", "--silent"] },
          },
        },
        commands: [
          { argv: ["npm", "run", "format:check", "--silent"], exitCode: 0, durationMs: 300 },
        ],
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "python-ruff-format-dirty",
      evidence: {
        toolchain: {
          stacks: ["python"],
          primary: "python",
          commands: {
            format: { source: "python", argv: ["ruff", "format", "--check", "."] },
          },
        },
        commands: [{ argv: ["ruff", "format", "--check", "."], exitCode: 1, durationMs: 200 }],
      },
      expect: { reading: { kind: "predicate", value: false, detail: "format exited 1" }, score: 0 },
    },
    {
      name: "go-gofmt-clean",
      evidence: {
        toolchain: {
          stacks: ["go"],
          primary: "go",
          commands: { format: { source: "go", argv: ["gofmt", "-l", "."] } },
        },
        commands: [{ argv: ["gofmt", "-l", "."], exitCode: 0, durationMs: 150, stdout: "" }],
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "go-gofmt-dirty",
      evidence: {
        toolchain: {
          stacks: ["go"],
          primary: "go",
          commands: { format: { source: "go", argv: ["gofmt", "-l", "."] } },
        },
        commands: [
          {
            argv: ["gofmt", "-l", "."],
            exitCode: 0,
            durationMs: 150,
            stdout: "main.go\n",
          },
        ],
      },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
  ],
});
