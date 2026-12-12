import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { LATENCY_BANDS, timing } from "./_shared/latency-bands.js";

export default defineProbe({
  id: "latency.test-suite",
  version: "2.1.0",
  dimensions: [{ id: "latency", weight: 1 }],
  tier: "executed",
  evidence: ["toolchain", "commands"],

  rationale:
    "Measure one successful test command after a warm-up attempt in this checkout. Startup, machine load and cache state can change the result. Inspect both attempts and repeat before drawing conclusions.",

  remediation:
    "Repeat the selected suite on the same machine and compare warm-up and measured runs. Profile slow setup and cases. Verify isolation before enabling workers such as pytest-xdist. Keep the full suite in CI when exposing a focused local command.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.test;
    if (!cmd)
      return {
        kind: "na",
        reason: ev.toolchain.commandNotes?.test ?? "no test command for the primary stack",
      };
    return timing(ev, "test", cmd.argv, 600000);
  },

  score: { kind: "magnitude", direction: "negative", bands: LATENCY_BANDS },

  fixtures: [
    {
      name: "no-test-command",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: { kind: "na", reason: "no test command for the primary stack" },
        score: null,
      },
    },
    {
      name: "fast-suite",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: { test: { source: "node", argv: ["npm", "test", "--silent"] } },
        },
        commands: [{ argv: ["npm", "test", "--silent"], exitCode: 0, durationMs: 4500 }],
      },
      expect: { reading: { kind: "magnitude", value: 4500, unit: "ms" }, score: 100 },
    },
    {
      name: "medium-suite",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: { test: { source: "node", argv: ["npm", "test", "--silent"] } },
        },
        commands: [{ argv: ["npm", "test", "--silent"], exitCode: 0, durationMs: 60_000 }],
      },
      expect: { reading: { kind: "magnitude", value: 60_000, unit: "ms" }, score: 50 },
    },
    {
      name: "test-fails",
      evidence: {
        toolchain: {
          stacks: ["python"],
          primary: "python",
          commands: { test: { source: "python", argv: ["pytest"] } },
        },
        commands: [{ argv: ["pytest"], exitCode: 1, durationMs: 1200 }],
      },
      expect: { reading: { kind: "na", reason: "test exited 1" }, score: null },
    },
  ],
});
