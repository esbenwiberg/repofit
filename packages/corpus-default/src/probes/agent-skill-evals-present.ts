import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { agentFixture } from "./_shared/agent-evidence-fixture.js";
import { distinctSkills, resolvedSkillPath, skillName } from "./_shared/agent-tree.js";
import { dirname } from "./_shared/repo-path.js";

const SKILL = (name: string) => `---\nname: ${name}\ndescription: Use when ${name}.\n---\nbody\n`;

export default defineProbe({
  id: "agent.skill-evals-present",
  version: "1.1.0",
  optIn: true,
  dimensions: [{ id: "feedback", weight: 0.5 }],
  tier: "static",
  evidence: ["agent_config", "size_stats"],

  rationale: `
    Count skills with nonempty evaluation files, including shared suites
    mapped by skill name. This opt-in inventory does not run cases or measure
    trigger accuracy, task success or improvements over a control.
  `,
  remediation:
    "Add cases in the skill's `evals/` or `evals/skills/<name>/`. Include expected and unexpected triggers, success criteria, and comparisons with the skill disabled.",

  async detect(ev) {
    const skills = distinctSkills(ev.agent_config.skills);
    if (skills.length === 0) return { kind: "na", reason: "no skills" };
    const cases = ev.size_stats.files.filter(
      (f) => f.bytes > 0 && !/(?:^|\/)(?:README(?:\.md)?|\.[^/]+)$/i.test(f.path),
    );
    const withEvals = skills.filter((s) => {
      const name = skillName(s);
      const prefixes = [`${dirname(resolvedSkillPath(s))}/evals/`];
      if (skills.filter((item) => skillName(item) === name).length === 1)
        prefixes.push(`evals/skills/${name}/`, `evals/${name}/`);
      return cases.some((f) => prefixes.some((p) => f.path.startsWith(p)));
    }).length;
    ev.coverage?.(
      `Found evaluation files for ${withEvals} of ${skills.length} distinct skills. No cases executed.`,
    );
    return { kind: "magnitude", value: Math.round((100 * withEvals) / skills.length), unit: "%" };
  },

  score: {
    kind: "magnitude",
    direction: "positive",
    bands: [
      { upTo: 0, score: 0 },
      { upTo: 24, score: 40 },
      { upTo: 49, score: 70 },
      { score: 100 },
    ],
  },

  fixtures: [
    {
      name: "shared-and-empty-suites",
      evidence: agentFixture({
        files: {
          ".agents/skills/a/SKILL.md": SKILL("a"),
          ".agents/skills/b/SKILL.md": SKILL("b"),
          "evals/skills/b/case.json": "{}",
          "evals/skills/a/README.md": "Add cases.",
          ".agents/skills/a/evals/.gitkeep": "",
        },
      }),
      expect: { reading: { kind: "magnitude", value: 50, unit: "%" }, score: 100 },
    },
    {
      name: "no-skills",
      evidence: agentFixture({ files: {} }),
      expect: { reading: { kind: "na", reason: "no skills" }, score: null },
    },
    {
      name: "none-evaluated",
      evidence: agentFixture({ files: { ".agents/skills/a/SKILL.md": SKILL("a") } }),
      expect: { reading: { kind: "magnitude", value: 0, unit: "%" }, score: 0 },
    },
    {
      name: "one-of-three",
      evidence: agentFixture({
        files: {
          ".agents/skills/a/SKILL.md": SKILL("a"),
          ".agents/skills/a/evals/case-1.md": "prompt\n",
          ".agents/skills/b/SKILL.md": SKILL("b"),
          ".agents/skills/c/SKILL.md": SKILL("c"),
        },
      }),
      expect: { reading: { kind: "magnitude", value: 33, unit: "%" }, score: 70 },
    },
    {
      name: "half-evaluated",
      evidence: agentFixture({
        files: {
          ".agents/skills/a/SKILL.md": SKILL("a"),
          ".agents/skills/a/evals/case-1.md": "prompt\n",
          ".agents/skills/b/SKILL.md": SKILL("b"),
        },
      }),
      expect: { reading: { kind: "magnitude", value: 50, unit: "%" }, score: 100 },
    },
  ],
});
