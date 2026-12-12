import type { HarnessConfigFile, InventoryItem } from "@esbenwiberg/repofit/sdk";
import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { agentFixture } from "./_shared/agent-evidence-fixture.js";
import { generatedFiles } from "./_shared/generated-files.js";
import { compileGlob, type GlobMatcher } from "./_shared/glob.js";
import { dirname } from "./_shared/repo-path.js";

/**
 * Shared project settings only. `settings.local.json` is one machine's
 * allowlist (and `agent.local-settings-not-committed` says it should not be
 * tracked), so a deny that lives there protects nobody else.
 */
const POLICY_FILE_RE = /(^|\/)\.claude\/settings\.json$/;
/** Claude Code scopes built-in file edits through the Edit permission. */
const WRITE_RULE_RE = /^Edit(?:\((.+)\))?$/;

function policyFiles(harness: readonly HarnessConfigFile[]): HarnessConfigFile[] {
  return harness.filter((h) => POLICY_FILE_RE.test(h.path));
}

/** Every write-tool deny rule in the shared policies, compiled relative to the policy's project directory. */
function denyMatchers(policies: readonly HarnessConfigFile[]): GlobMatcher[] {
  const out: GlobMatcher[] = [];
  for (const policy of policies) {
    const base = dirname(dirname(policy.path));
    const json = policy.json as { permissions?: { deny?: unknown } } | null;
    const deny = json?.permissions?.deny;
    if (!Array.isArray(deny)) continue;
    for (const rule of deny) {
      if (typeof rule !== "string") continue;
      const m = WRITE_RULE_RE.exec(rule.trim());
      if (!m) continue;
      const matcher = compileGlob(m[1] ?? "**", base);
      if (matcher) out.push(matcher);
    }
  }
  return out;
}

export default defineProbe({
  id: "agent.generated-paths-protected",
  version: "1.1.0",
  dimensions: [{ id: "safety", weight: 0.3 }],
  tier: "static",
  evidence: ["agent_config", "files", "size_stats"],

  rationale: `
    Check generated files against Edit deny patterns in shared Claude Code settings.
    This is a static estimate of built-in edit coverage. Shell commands, other tools
    and different working directories can change actual protection.
  `,
  remediation:
    'Add a matching rule such as `"Edit(**/__generated__/**)"` to `permissions.deny` in the shared `.claude/settings.json`. Document the source and regeneration command, then regenerate in CI and check for unexpected changes.',

  async detect(ev) {
    const generated = await generatedFiles(ev.size_stats, ev.files);
    if (generated.length === 0) return { kind: "na", reason: "no generated files" };
    const policies = policyFiles(ev.agent_config.harnessConfig);
    if (policies.length === 0) {
      return { kind: "na", reason: "no shared harness permission policy (.claude/settings.json)" };
    }
    if (policies.some((p) => p.parseError))
      return { kind: "na", reason: "cannot parse shared Claude settings" };
    const matchers = denyMatchers(policies);

    const families = new Map<string, { total: number; unprotected: number }>();
    for (const path of generated) {
      const dir = dirname(path) || ".";
      const family = families.get(dir) ?? { total: 0, unprotected: 0 };
      family.total++;
      if (!matchers.some((m) => m.test(path))) family.unprotected++;
      families.set(dir, family);
    }

    const items: InventoryItem[] = [];
    for (const [dir, family] of families) {
      if (family.unprotected === 0) continue;
      items.push({
        location: { path: dir },
        severity: "warn",
        message: `${family.unprotected} of ${family.total} generated files lack a matching shared Edit deny`,
      });
    }
    items.sort((a, b) => a.location.path.localeCompare(b.location.path));
    return { kind: "inventory", items };
  },

  score: {
    kind: "inventory",
    severityWeights: { info: 0, warn: 1, error: 1 },
    bands: [{ upTo: 0, score: 100 }, { upTo: 2, score: 50 }, { score: 0 }],
  },

  fixtures: [
    ...["Write", "MultiEdit", "NotebookEdit"].map((tool) => ({
      name: `${tool}-path-does-not-cover-edits`,
      evidence: agentFixture({
        files: {
          "src/__generated__/hooks.ts": "export {};",
          ".claude/settings.json": JSON.stringify({
            permissions: { deny: [`${tool}(**/__generated__/**)`] },
          }),
        },
      }),
      expect: {
        reading: {
          kind: "inventory" as const,
          items: [
            {
              location: { path: "src/__generated__" },
              severity: "warn" as const,
              message: "1 of 1 generated files lack a matching shared Edit deny",
            },
          ],
        },
        score: 50,
      },
    })),
    {
      name: "no-generated-files",
      evidence: agentFixture({
        files: {
          "src/index.ts": "export const ok = true;\n",
          ".claude/settings.json": '{ "permissions": { "deny": [] } }\n',
        },
      }),
      expect: { reading: { kind: "na", reason: "no generated files" }, score: null },
    },
    {
      name: "no-shared-policy",
      evidence: agentFixture({
        files: {
          "src/__generated__/schema.ts": "export type Q = {};\n",
          ".claude/settings.local.json":
            '{ "permissions": { "deny": ["Edit(**/__generated__/**)"] } }\n',
        },
      }),
      expect: {
        reading: {
          kind: "na",
          reason: "no shared harness permission policy (.claude/settings.json)",
        },
        score: null,
      },
    },
    {
      name: "deny-covers-every-family",
      evidence: agentFixture({
        files: {
          "src/__generated__/schema.ts": "export type Q = {};\n",
          "src/api/client.gen.ts": "export const client = 1;\n",
          "proto/events.pb.go": "package proto\n",
          "src/routes.ts": "// Code generated by tsr. DO NOT EDIT.\nexport const routes = [];\n",
          ".claude/settings.json": JSON.stringify({
            permissions: {
              deny: [
                "Edit(**/__generated__/**)",
                "Write(**/__generated__/**)",
                "Edit(*.gen.ts)",
                "Edit(/proto/**)",
                "Edit(src/routes.ts)",
                "Bash(rm -rf:*)",
              ],
            },
          }),
        },
      }),
      expect: { reading: { kind: "inventory", items: [] }, score: 100 },
    },
    {
      name: "policy-present-generated-editable",
      evidence: agentFixture({
        files: {
          "src/__generated__/schema.ts": "export type Q = {};\n",
          "src/__generated__/hooks.ts": "export const useQ = 1;\n",
          "proto/events.pb.go": "package proto\n",
          ".claude/settings.json": '{ "permissions": { "deny": ["Bash(rm -rf:*)"] } }\n',
          ".claude/settings.local.json":
            '{ "permissions": { "deny": ["Edit(**/__generated__/**)", "Edit(proto/**)"] } }\n',
        },
      }),
      expect: {
        reading: {
          kind: "inventory",
          items: [
            {
              location: { path: "proto" },
              severity: "warn",
              message: "1 of 1 generated files lack a matching shared Edit deny",
            },
            {
              location: { path: "src/__generated__" },
              severity: "warn",
              message: "2 of 2 generated files lack a matching shared Edit deny",
            },
          ],
        },
        score: 50,
      },
    },
  ],
});
