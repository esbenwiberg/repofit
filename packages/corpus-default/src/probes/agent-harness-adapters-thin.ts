import type { InventoryItem } from "@esbenwiberg/repofit/sdk";
import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { agentFixture } from "./_shared/agent-evidence-fixture.js";
import {
  HARNESS_SIBLINGS,
  includeLines,
  isPointer,
  linkDestination,
} from "./_shared/agent-tree.js";
import { dirname, joinPath } from "./_shared/repo-path.js";

const CANONICAL = "AGENTS.md";

export default defineProbe({
  id: "agent.harness-adapters-thin",
  version: "1.1.0",
  dimensions: [
    { id: "consistency", weight: 1 },
    { id: "context", weight: 0.5 },
  ],
  tier: "static",
  evidence: ["agent_config", "files"],

  rationale: `
    Check for copies and unresolved pointers alongside AGENTS.md.
    Distinct client-specific instructions may be intentional. Only
    contradictory requirements in equivalent scopes establish drift.
  `,
  remediation:
    "Repair missing targets and compare overlapping instructions in the same scope. Keep useful native rules. Confirm that the target client supports a link or import before replacing content.",

  async detect(ev) {
    const files = ev.agent_config.instructionFiles;
    const byPath = new Map(files.map((f) => [f.path, f]));
    const canonicals = files.filter((f) => f.path.endsWith(CANONICAL) && !f.link);
    if (canonicals.length === 0) return { kind: "na", reason: "no AGENTS.md to adapt to" };

    const items: InventoryItem[] = [];
    let siblings = 0;
    for (const canonical of canonicals) {
      const dir = dirname(canonical.path);
      for (const name of HARNESS_SIBLINGS) {
        const path = dir === "" ? name : `${dir}/${name}`;
        const sibling = byPath.get(path);
        if (!sibling) continue;
        siblings++;
        if (sibling.link) {
          const target = sibling.link.targetExists
            ? linkDestination(sibling.path, sibling.link)
            : null;
          if (target === canonical.path) continue;
          items.push({
            location: { path },
            severity: "warn",
            message: sibling.link.targetExists
              ? `links to ${target ?? sibling.link.target}, not ${canonical.path}`
              : `dangling link to ${sibling.link.target}`,
          });
          continue;
        }
        const text = await ev.files.readText(path);
        if (text === undefined) continue;
        if (
          ["CLAUDE.md", "GEMINI.md"].includes(name) &&
          includeLines(text).some((inc) => joinPath(dirname(path), inc) === canonical.path)
        )
          continue;
        if (isPointer(text)) {
          const targets = includeLines(text).map((inc) => joinPath(dirname(path), inc));
          if (targets.includes(canonical.path)) continue;
          items.push({
            location: { path },
            severity: "warn",
            message: `pointer does not include ${canonical.path}`,
          });
          continue;
        }
        items.push({
          location: { path },
          severity: sibling.sha256 === canonical.sha256 ? "warn" : "info",
          message:
            sibling.sha256 === canonical.sha256
              ? `byte-identical copy of ${canonical.path}; link or include it instead`
              : `compare shared requirements with ${canonical.path} if scopes overlap`,
        });
      }
    }
    if (siblings === 0) return { kind: "na", reason: "no harness file beside an AGENTS.md" };
    items.sort((a, b) => a.location.path.localeCompare(b.location.path));
    return { kind: "inventory", items };
  },

  score: {
    kind: "inventory",
    severityWeights: { info: 0, warn: 1, error: 1 },
    bands: [{ upTo: 0, score: 100 }, { upTo: 1, score: 60 }, { score: 0 }],
  },

  fixtures: [
    {
      name: "import-and-native-rules",
      evidence: agentFixture({
        files: {
          "AGENTS.md": "Run npm test.",
          "CLAUDE.md": "@AGENTS.md\nUse the Claude review skill.",
        },
      }),
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "no-agents-md",
      evidence: agentFixture({ files: { "CLAUDE.md": "# only claude\n" } }),
      expect: { reading: { kind: "na", reason: "no AGENTS.md to adapt to" }, score: null },
    },
    {
      name: "agents-md-alone",
      evidence: agentFixture({ files: { "AGENTS.md": "# shared\n" } }),
      expect: {
        reading: { kind: "na", reason: "no harness file beside an AGENTS.md" },
        score: null,
      },
    },
    {
      name: "link-and-pointer-adapters",
      evidence: agentFixture({
        files: {
          "AGENTS.md": "# shared\n",
          "GEMINI.md": "@AGENTS.md\n",
          "src/AGENTS.md": "# scoped\n",
          "src/CLAUDE.md": "@AGENTS.md\n",
        },
        links: { "CLAUDE.md": "AGENTS.md" },
      }),
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "copy-drift-and-dangling",
      evidence: agentFixture({
        files: {
          "AGENTS.md": "# shared\n",
          "CLAUDE.md": "# shared\n",
          "GEMINI.md": "# gemini\n\nDifferent rules here.\n",
          ".github/copilot-instructions.md": "@README.md\n",
          "README.md": "readme\n",
        },
        links: { ".cursorrules": "missing.md" },
      }),
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: ".cursorrules" },
              severity: "warn",
              message: "dangling link to missing.md",
            },
            {
              location: { path: ".github/copilot-instructions.md" },
              severity: "warn",
              message: "pointer does not include AGENTS.md",
            },
            {
              location: { path: "CLAUDE.md" },
              severity: "warn",
              message: "byte-identical copy of AGENTS.md; link or include it instead",
            },
            {
              location: { path: "GEMINI.md" },
              severity: "info",
              message: "compare shared requirements with AGENTS.md if scopes overlap",
            },
          ],
        },
        score: 0,
      },
    },
  ],
});
