import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { LATENCY_BANDS, timing } from "./_shared/latency-bands.js";

export default defineProbe({
  id: "latency.lint",
  version: "2.1.0",
  dimensions: [{ id: "latency", weight: 1 }],
  tier: "executed",
  evidence: ["toolchain", "commands"],

  rationale:
    "Measure one successful lint command after a warm-up attempt in this checkout. Startup, machine load and cache state can change the result. Inspect both attempts and repeat before drawing conclusions.",

  remediation:
    "Repeat linting on the same machine with comparable caches. Profile costly rules, exclude generated artifacts and verify a local cache against an uncached CI pass.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.lint;
    if (!cmd)
      return {
        kind: "na",
        reason: ev.toolchain.commandNotes?.lint ?? "no lint command for the primary stack",
      };
    return timing(ev, "lint", cmd.argv, 300000);
  },

  score: { kind: "magnitude", direction: "negative", bands: LATENCY_BANDS },

  fixtures: [
    {
      name: "unavailable-checker",
      evidence: {
        toolchain: { commands: { lint: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: null, timedOut: false }],
      },
      expect: {
        reading: {
          kind: "error",
          error: "lint command could not start or ended without an exit code",
        },
        score: null,
      },
    },
    {
      name: "slow-checker",
      evidence: {
        toolchain: { commands: { lint: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: 0, durationMs: 180000 }],
      },
      expect: { reading: { kind: "magnitude", value: 180000, unit: "ms" }, score: 20 },
    },
    {
      name: "no-lint-command",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: { kind: "na", reason: "no lint command for the primary stack" },
        score: null,
      },
    },
    {
      name: "fast-node-lint",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: { lint: { source: "node", argv: ["npm", "run", "lint", "--silent"] } },
        },
        commands: [{ argv: ["npm", "run", "lint", "--silent"], exitCode: 0, durationMs: 800 }],
      },
      expect: { reading: { kind: "magnitude", value: 800, unit: "ms" }, score: 100 },
    },
  ],
});
