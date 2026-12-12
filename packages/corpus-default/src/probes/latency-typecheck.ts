import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { LATENCY_BANDS, timing } from "./_shared/latency-bands.js";

export default defineProbe({
  id: "latency.typecheck",
  version: "2.1.0",
  dimensions: [{ id: "latency", weight: 1 }],
  tier: "executed",
  evidence: ["toolchain", "commands"],

  rationale:
    "Measure one successful typecheck command after a warm-up attempt in this checkout. Startup, machine load and cache state can change the result. Inspect both attempts and repeat before drawing conclusions.",

  remediation:
    "Repeat type checking on the same machine with comparable caches. Profile slow projects and duplicate dependencies before trying incremental builds or smaller project references. Compare diagnostics and timings after each change.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.typecheck;
    if (!cmd)
      return {
        kind: "na",
        reason:
          ev.toolchain.commandNotes?.typecheck ?? "no typecheck command for the primary stack",
      };
    return timing(ev, "typecheck", cmd.argv, 300000);
  },

  score: { kind: "magnitude", direction: "negative", bands: LATENCY_BANDS },

  fixtures: [
    {
      name: "unavailable-checker",
      evidence: {
        toolchain: { commands: { typecheck: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: null, timedOut: false }],
      },
      expect: {
        reading: {
          kind: "error",
          error: "typecheck command could not start or ended without an exit code",
        },
        score: null,
      },
    },
    {
      name: "slow-checker",
      evidence: {
        toolchain: { commands: { typecheck: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: 0, durationMs: 180000 }],
      },
      expect: { reading: { kind: "magnitude", value: 180000, unit: "ms" }, score: 20 },
    },
    {
      name: "no-typecheck-command",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: { kind: "na", reason: "no typecheck command for the primary stack" },
        score: null,
      },
    },
    {
      name: "fast-node-typecheck",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: {
            typecheck: { source: "node", argv: ["npm", "run", "typecheck", "--silent"] },
          },
        },
        commands: [
          { argv: ["npm", "run", "typecheck", "--silent"], exitCode: 0, durationMs: 6500 },
        ],
      },
      expect: { reading: { kind: "magnitude", value: 6500, unit: "ms" }, score: 100 },
    },
    {
      name: "tsc-fallback",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: { typecheck: { source: "node", argv: ["node_modules/.bin/tsc", "--noEmit"] } },
        },
        commands: [
          { argv: ["node_modules/.bin/tsc", "--noEmit"], exitCode: 0, durationMs: 11_000 },
        ],
      },
      expect: { reading: { kind: "magnitude", value: 11_000, unit: "ms" }, score: 80 },
    },
  ],
});
