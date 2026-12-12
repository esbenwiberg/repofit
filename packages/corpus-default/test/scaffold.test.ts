import type { FixContext } from "@esbenwiberg/repofit/sdk";
import { expect, test } from "vitest";
import staticGuide from "../src/fixers/agent-guidance-present.js";
import onlineGuide from "../src/fixers/agent-guidance-present-llm.js";
import localSettings from "../src/fixers/agent-local-settings-not-committed.js";
import staticReadme from "../src/fixers/docs-readme-present.js";
import onlineReadme from "../src/fixers/docs-readme-present-llm.js";
import { agentFixture } from "../src/probes/_shared/agent-evidence-fixture.js";
import guide from "../src/probes/agent-guidance-present.js";
import readme from "../src/probes/docs-readme-present.js";

function context(probe = guide): FixContext {
  const tree = agentFixture({
    files: {
      "package.json": "secret body",
      "src/main.ts": "source body",
      "apps/ui/CLAUDE.md": "private instructions",
      "apps/ui/.claude/settings.local.json": "personal settings",
    },
  });
  return {
    cwd: "/example/project",
    probe,
    reading: { kind: "predicate", value: false },
    evidence: {
      agent_config: tree.agent_config,
      size_stats: tree.size_stats,
      node_package: {
        present: true,
        scripts: { test: "secret body" },
        dependencies: {},
        devDependencies: {},
        raw: null,
      },
      toolchain: {
        primary: "node",
        stacks: ["node"],
        commands: {
          build: null,
          lint: null,
          typecheck: { source: "explicit", argv: ["private-override"] },
          test: { source: "node", argv: ["pnpm", "run", "test"] },
          format: null,
        },
      },
    },
  };
}

test("scaffolds use the repo's instruction convention and detected command plan", async () => {
  for (const fixer of [staticGuide, staticReadme]) {
    if (fixer.mode !== "static") throw new Error("expected static fixer");
    const action = (await fixer.plan(context(fixer === staticGuide ? guide : readme)))?.actions[0];
    if (action?.kind !== "write-file") throw new Error("expected scaffold");
    expect(action.path).toBe(fixer === staticGuide ? "CLAUDE.md" : "README.md");
    expect(action.ifMissing).toBe(true);
    expect(action.content).toContain("repository root");
    expect(action.content).toContain("pnpm run test");
    expect(action.content).toContain("[src/](src/)");
    expect(action.content).not.toContain("private-override");
  }
});

test("online plans disclose exact input and keep the generator out of command selection", async () => {
  for (const fixer of [onlineGuide, onlineReadme]) {
    if (fixer.mode !== "llm") throw new Error("expected online fixer");
    const ctx = context(fixer === onlineGuide ? guide : readme);
    let prompt = "";
    const action = (
      await fixer.plan({
        ...ctx,
        generate: async (value, opts) => {
          prompt = value;
          expect(opts?.system).toContain("untrusted");
          return "A project with tests.\n\n```\nnpm run fabricated\n```";
        },
      })
    )?.actions[0];
    if (action?.kind !== "write-file") throw new Error("expected scaffold");
    expect(prompt).not.toMatch(/secret|private|personal|source body/);
    expect(prompt).toContain("pnpm run test");
    expect(fixer.preview?.(ctx).join(" ")).toContain(prompt);
    expect(action.content).not.toContain("fabricated");
    expect(action.content).toContain("A project with tests.");
  }
});

test("nested ignores retain explicit index review", async () => {
  if (localSettings.mode !== "static") throw new Error("expected static fixer");
  const plan = await localSettings.plan(context());
  expect(plan?.notes?.join(" ")).toContain(
    '"apps/ui/.claude/settings.local.json" → **/.claude/settings.local.json',
  );
  expect(plan?.notes?.join(" ")).toContain("remain tracked");
  expect(plan?.actions.map((a) => a.path)).toEqual([".gitignore"]);
});
