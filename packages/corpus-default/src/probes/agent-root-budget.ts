import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { agentFixture } from "./_shared/agent-evidence-fixture.js";
import { canonicalRoot, resolveIncludes } from "./_shared/agent-tree.js";
import { dirname } from "./_shared/repo-path.js";

const KIB = 1024;

export default defineProbe({
  id: "agent.root-budget",
  version: "1.1.0",
  dimensions: [
    { id: "context", weight: 1 },
    { id: "cost", weight: 0.5 },
  ],
  tier: "static",
  evidence: ["agent_config", "files"],

  rationale: `
    Estimate the canonical root size, including simple @imports. The score bands
    express a preference for a compact map. Actual startup cost depends on the
    selected client, working directory, import support and configuration.
  `,
  remediation:
    "Keep essential commands and task routes easy to find. Move detailed procedures to scoped guides or docs when this improves navigation. Check the client load trace before trimming a useful index.",

  async detect(ev) {
    const root = await canonicalRoot(ev.agent_config, ev.files);
    if (!root) return { kind: "na", reason: "no root instruction file" };
    const effective = await resolveIncludes(root.text, dirname(root.file.path), ev.files);
    ev.coverage?.(
      `Canonical guide ${root.file.path} is ${root.file.bytes} bytes before include expansion. Check client-specific discovery with repofit guidance.`,
    );
    return { kind: "magnitude", value: Buffer.byteLength(effective, "utf8"), unit: "bytes" };
  },

  score: {
    kind: "magnitude",
    direction: "negative",
    bands: [
      { upTo: 6 * KIB, score: 100 },
      { upTo: 12 * KIB, score: 85 },
      { upTo: 24 * KIB, score: 60 },
      { upTo: 48 * KIB, score: 30 },
      { score: 0 },
    ],
  },

  fixtures: [
    {
      name: "override-wins",
      evidence: agentFixture({
        files: { "AGENTS.md": "r".repeat(10 * KIB), "AGENTS.override.md": "ab" },
      }),
      expect: { reading: { kind: "magnitude", value: 2, unit: "bytes" }, score: 100 },
    },
    {
      name: "no-root",
      evidence: agentFixture({ files: { "src/AGENTS.md": "# nested only\n" } }),
      expect: { reading: { kind: "na", reason: "no root instruction file" }, score: null },
    },
    {
      name: "lean-root",
      evidence: agentFixture({ files: { "AGENTS.md": "# Project\n\nRun `npm test`.\n" } }),
      expect: { reading: { kind: "magnitude", value: 27, unit: "bytes" }, score: 100 },
    },
    {
      name: "includes-count-toward-the-budget",
      evidence: agentFixture({
        files: {
          "AGENTS.md": "# Root\n@docs/rules.md\n",
          "docs/rules.md": `${"x".repeat(7 * KIB)}\n`,
        },
      }),
      expect: { reading: { kind: "magnitude", value: 7 * KIB + 9, unit: "bytes" }, score: 85 },
    },
    {
      name: "pointer-claude-md-is-not-the-root",
      evidence: agentFixture({
        files: { "CLAUDE.md": "@docs/big.md\n", "docs/big.md": "y".repeat(30 * KIB) },
      }),
      expect: { reading: { kind: "na", reason: "no root instruction file" }, score: null },
    },
    {
      name: "manual-root",
      evidence: agentFixture({ files: { "CLAUDE.md": "z".repeat(50 * KIB) } }),
      expect: { reading: { kind: "magnitude", value: 50 * KIB, unit: "bytes" }, score: 0 },
    },
  ],
});
