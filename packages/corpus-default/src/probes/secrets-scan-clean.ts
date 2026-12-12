import { defineProbe } from "@esbenwiberg/repofit/sdk";

export default defineProbe({
  id: "secrets.scan-clean",
  version: "1.2.0",
  dimensions: [{ id: "safety", weight: 1 }],
  tier: "executed",
  evidence: ["node_package", "toolchain", "commands"],

  rationale: `
    Runs the selected secret scan in the executed tier. A successful exit describes only that command and its configured scope. Repository history and staged changes may need separate checks.
  `,

  remediation:
    "Check the scanner exit and scope. For current files try `gitleaks dir --redact .` via `toolchain.commands.secrets`. If a real secret was exposed, revoke or rotate it and follow your incident process. Fix setup errors separately.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.secrets;
    if (!cmd)
      return {
        kind: "na",
        reason: ev.node_package.present
          ? "no secrets scan script"
          : "no configured secrets scan command",
      };
    const run = await ev.commands.run({
      argv: cmd.argv,
      timeoutMs: 300_000,
      killProcessGroup: true,
    });
    if (run.timedOut) return { kind: "error", error: "secret scan timed out" };
    if (run.exitCode === null || run.exitCode === 126 || run.exitCode === 127)
      return {
        kind: "error",
        error: "secret scan unavailable, check the selected command and installation",
      };
    if (run.exitCode === 0) return { kind: "predicate", value: true };
    // With a distinct finding code, Gitleaks errors do not imply leaked credentials.
    const gitleaks = cmd.argv[0]?.split("/").pop() === "gitleaks";
    const flag = cmd.argv.findIndex((arg) => /^--exit-code(?:=|$)/.test(arg));
    const findingCode = flag < 0 ? 1 : Number(cmd.argv[flag]?.split("=")[1] ?? cmd.argv[flag + 1]);
    if (gitleaks && run.exitCode !== findingCode)
      return {
        kind: "error",
        error: `Gitleaks exited ${run.exitCode}, expected ${findingCode} for findings`,
      };
    return {
      kind: "predicate",
      value: false,
      detail: `Secret scan exited ${run.exitCode}. Check the scanner report for findings or setup errors.`,
    };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "scanner-error-distinct-from-finding",
      evidence: {
        toolchain: {
          commands: {
            secrets: {
              source: "explicit",
              argv: ["gitleaks", "dir", "--redact", "--exit-code", "42", "."],
            },
          },
        },
        commands: [
          {
            argv: ["gitleaks", "dir", "--redact", "--exit-code", "42", "."],
            exitCode: 1,
            durationMs: 20,
          },
        ],
      },
      expect: {
        reading: { kind: "error", error: "Gitleaks exited 1, expected 42 for findings" },
        score: null,
      },
    },
    {
      name: "non-node-scanner-unavailable",
      evidence: {
        node_package: { present: false },
        toolchain: { commands: { secrets: { source: "explicit", argv: ["scanner"] } } },
        commands: [{ argv: ["scanner"], exitCode: 127, durationMs: 2 }],
      },
      expect: {
        reading: {
          kind: "error",
          error: "secret scan unavailable, check the selected command and installation",
        },
        score: null,
      },
    },
    {
      name: "configured-scan-without-node",
      evidence: {
        node_package: { present: false },
        toolchain: { commands: { secrets: { source: "explicit", argv: ["scanner"] } } },
        commands: [{ argv: ["scanner"], exitCode: 0, durationMs: 2 }],
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "no-package-json",
      evidence: { node_package: { present: false } },
      expect: {
        reading: { kind: "na", reason: "no configured secrets scan command" },
        score: null,
      },
    },
    {
      name: "no-scan-script",
      evidence: { node_package: { present: true, scripts: { test: "vitest" } } },
      expect: { reading: { kind: "na", reason: "no secrets scan script" }, score: null },
    },
    {
      name: "scan-clean",
      evidence: {
        node_package: {
          present: true,
          scripts: { secrets: "gitleaks dir --redact ." },
        },
        toolchain: {
          commands: { secrets: { source: "node", argv: ["npm", "run", "secrets", "--silent"] } },
        },
        commands: [{ argv: ["npm", "run", "secrets", "--silent"], exitCode: 0, durationMs: 1200 }],
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "scan-finds-leak",
      evidence: {
        node_package: {
          present: true,
          scripts: { "secrets:scan": "gitleaks dir --redact ." },
        },
        toolchain: {
          commands: {
            secrets: { source: "node", argv: ["npm", "run", "secrets:scan", "--silent"] },
          },
        },
        commands: [
          { argv: ["npm", "run", "secrets:scan", "--silent"], exitCode: 1, durationMs: 1500 },
        ],
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail: "Secret scan exited 1. Check the scanner report for findings or setup errors.",
        },
        score: 0,
      },
    },
  ],
});
