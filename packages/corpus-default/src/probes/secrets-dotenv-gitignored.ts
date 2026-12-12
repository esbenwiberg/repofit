import { defineProbe } from "@esbenwiberg/repofit/sdk";

export default defineProbe({
  id: "secrets.dotenv-gitignored",
  version: "1.1.0",
  dimensions: [{ id: "safety", weight: 1 }],
  tier: "static",
  evidence: ["gitignore", "size_stats"],

  rationale: `
    .env files routinely hold API keys, database passwords, and other
    secrets. If .gitignore doesn't cover them, an agent running "git add"
    or "git commit -A" can leak the entire credential set into history in
    one move. This is a high-blast-radius mistake we can prevent with a
    one-line check.
  `,

  remediation:
    "Ignore local credentials with `.env` and `.env.*`, then add `!.env.example` for placeholder templates. Review tracked files separately. Remove local credentials from the index after review and rotate any exposed secrets.",

  async detect(ev) {
    if (ev.size_stats.source === "git-ls-files") {
      const tracked = (ev.size_stats.trackedPaths ?? ev.size_stats.files.map((f) => f.path)).find(
        (p) => /(^|\/)\.env(?:\.(?:local|development|production|test)(?:\.local)?)?$/.test(p),
      );
      if (tracked)
        return {
          kind: "predicate",
          value: false,
          detail: `${tracked} is tracked. Check whether it contains local credentials.`,
        };
    }
    if (!ev.gitignore.present) return { kind: "na", reason: "no .gitignore" };
    return { kind: "predicate", value: ev.gitignore.ignores(".env") };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "tracked-despite-ignore",
      evidence: {
        gitignore: { patterns: [".env*"] },
        size_stats: { source: "git-ls-files", files: [{ path: "app/.env" }] },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail: "app/.env is tracked. Check whether it contains local credentials.",
        },
        score: 0,
      },
    },
    {
      name: "no-gitignore",
      evidence: { gitignore: { present: false, patterns: [] } },
      expect: { reading: { kind: "na", reason: "no .gitignore" }, score: null },
    },
    {
      name: "dotenv-ignored",
      evidence: { gitignore: { present: true, patterns: [".env"] } },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "wildcard-ignored",
      evidence: { gitignore: { present: true, patterns: [".env*"] } },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "not-ignored",
      evidence: { gitignore: { present: true, patterns: ["node_modules"] } },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
  ],
});
