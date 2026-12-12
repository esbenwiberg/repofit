import { defineProbe } from "@esbenwiberg/repofit/sdk";

export default defineProbe({
  id: "git.branch-protection",
  version: "1.1.0",
  dimensions: [{ id: "safety", weight: 1 }],
  tier: "executed",
  evidence: ["github_api"],

  rationale: `
    Inspects classic GitHub branch protection and active rulesets on the default branch. The reading summarizes the visible requirements. Limited access can leave parts of the policy unknown.
  `,

  remediation:
    "Configure branch protection or an active ruleset on your default branch. Require reviews and the status checks that verify changes. Confirm bypass permissions match project policy.",

  async detect(ev) {
    const result = await ev.github_api.branchProtection();
    if (result.kind === "unavailable") return { kind: "na", reason: result.reason };
    return {
      kind: "predicate",
      value: result.kind === "protected",
      ...(result.detail ? { detail: result.detail } : {}),
    };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "no-token",
      evidence: {
        github_api: {
          branchProtection: { kind: "unavailable", reason: "no GITHUB_TOKEN/GH_TOKEN in env" },
        },
      },
      expect: {
        reading: { kind: "na", reason: "no GITHUB_TOKEN/GH_TOKEN in env" },
        score: null,
      },
    },
    {
      name: "protected",
      evidence: { github_api: { branchProtection: { kind: "protected" } } },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "unprotected",
      evidence: { github_api: { branchProtection: { kind: "unprotected" } } },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
  ],
});
