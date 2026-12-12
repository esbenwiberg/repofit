import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { LATENCY_BANDS, timing } from "./_shared/latency-bands.js";

export default defineProbe({
  id: "latency.build",
  version: "2.1.0",
  dimensions: [{ id: "latency", weight: 1 }],
  tier: "executed",
  evidence: ["toolchain", "commands"],

  rationale:
    "Measure one successful build command after a warm-up attempt in this checkout. Startup, machine load and cache state can change the result. Inspect both attempts and repeat before drawing conclusions.",

  remediation:
    "Compare repeated builds on the same machine and record cache state. Profile slow targets, try incremental builds and verify the resulting artifacts against a clean build.",

  async detect(ev) {
    const cmd = ev.toolchain.commands.build;
    if (!cmd)
      return {
        kind: "na",
        reason: ev.toolchain.commandNotes?.build ?? "no build command for the primary stack",
      };
    return timing(ev, "build", cmd.argv, 600000);
  },

  score: { kind: "magnitude", direction: "negative", bands: LATENCY_BANDS },

  fixtures: [
    {
      name: "unavailable-checker",
      evidence: {
        toolchain: { commands: { build: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: null, timedOut: false }],
      },
      expect: {
        reading: {
          kind: "error",
          error: "build command could not start or ended without an exit code",
        },
        score: null,
      },
    },
    {
      name: "slow-checker",
      evidence: {
        toolchain: { commands: { build: { source: "explicit", argv: ["checker"] } } },
        commands: [{ argv: ["checker"], exitCode: 0, durationMs: 180000 }],
      },
      expect: { reading: { kind: "magnitude", value: 180000, unit: "ms" }, score: 20 },
    },
    {
      name: "no-build-command",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: { kind: "na", reason: "no build command for the primary stack" },
        score: null,
      },
    },
    {
      name: "fast-node-build",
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
      expect: { reading: { kind: "magnitude", value: 3200, unit: "ms" }, score: 100 },
    },
  ],
});
