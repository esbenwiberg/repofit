import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { agentFixture } from "./_shared/agent-evidence-fixture.js";

/** Rule collections a harness reads from the root without a single root file. */
const ROOT_RULE_COLLECTIONS =
  /^(?:\.cursor\/rules|\.github\/instructions|\.claude\/rules|\.agents\/rules)\/.+$/;

export default defineProbe({
  id: "agent.guidance-present",
  version: "2.1.0",
  dimensions: [{ id: "context", weight: 1 }],
  tier: "static",
  evidence: ["agent_config", "files"],

  rationale: `
    A nonempty project guide or supported rule collection gives clients
    a starting point. Verify which instructions the intended client loads.
  `,
  remediation:
    "Use the project's existing convention (for example `CLAUDE.md`) or add a concise `AGENTS.md`. Include verified commands with their working directories, important boundaries and pointers to relevant tasks. Check discovery in the clients you use.",
  async detect(ev) {
    const candidates = [
      ...ev.agent_config.guidance,
      ...ev.agent_config.instructionFiles.filter((f) => ROOT_RULE_COLLECTIONS.test(f.path)),
    ];
    for (const f of candidates) {
      if (
        ev.agent_config.instructionFiles.some(
          (i) => i.path === f.path && i.link && !i.link.insideRepo,
        )
      )
        continue;
      if (!f.bytes) continue;
      const text = await ev.files.readText(f.path);
      if (
        text === undefined ||
        (text.trim() && !text.includes("<!-- repofit: incomplete guide -->"))
      )
        return { kind: "predicate", value: true };
    }
    if (
      ev.agent_config.instructionFiles.some((f) => f.depth === 0 && f.link && !f.link.targetExists)
    )
      return { kind: "na", reason: "unreadable root instruction link" };
    return { kind: "predicate", value: false };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "unavailable",
      evidence: agentFixture({ files: {}, links: { "AGENTS.md": "gone.md" } }),
      expect: { reading: { kind: "na", reason: "unreadable root instruction link" }, score: null },
    },
    {
      name: "empty-scaffold",
      evidence: agentFixture({
        files: { "AGENTS.md": "# Example\n<!-- repofit: incomplete guide -->" },
      }),
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
    {
      name: "empty",
      evidence: agentFixture({ files: { "AGENTS.md": "   \n", ".claude/CLAUDE.md": "" } }),
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
    ...["AGENTS.override.md", ".claude/CLAUDE.md", ".agents/rules/core.md"].map((path) => ({
      name: `discover-${path}`,
      evidence: agentFixture({ files: { [path]: "Run npm test." } }),
      expect: { reading: { kind: "predicate" as const, value: true }, score: 100 },
    })),
    {
      name: "guidance-present",
      evidence: { agent_config: { guidance: [{ path: "CLAUDE.md", bytes: 1024, lines: 30 }] } },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "rule-collection-only",
      evidence: agentFixture({ files: { ".cursor/rules/testing.mdc": "Run the tests.\n" } }),
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "nested-only-is-not-root-guidance",
      evidence: agentFixture({ files: { "packages/a/AGENTS.md": "# a\n" } }),
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
    {
      name: "no-guidance",
      evidence: { agent_config: { guidance: [] } },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
  ],
});
