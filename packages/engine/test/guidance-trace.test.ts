import { expect, test } from "vitest";
import { traceGuidance } from "../src/evidence/subsystems/guidance-trace.js";
import { buildAgentConfigEvidence } from "../src/fixtures/agent-config.js";

function entries(files: Record<string, string>, client: string) {
  return traceGuidance(buildAgentConfigEvidence({ files }), "src/web")
    .clients.find((c) => c.client === client)
    ?.entries.map((e) => [e.path, e.status]);
}

test("Codex chooses one guide per directory and reports the first truncated and ignored files", () => {
  expect(
    entries(
      {
        "AGENTS.md": "normal",
        "AGENTS.override.md": "a".repeat(32 * 1024 - 2),
        "src/AGENTS.md": "123",
        "src/AGENTS.override.md": "   ",
        "src/web/AGENTS.md": "x",
        "CLAUDE.md": "y".repeat(80000),
        "lib/AGENTS.md": "z",
      },
      "codex",
    ),
  ).toEqual([
    ["AGENTS.override.md", "selected"],
    ["AGENTS.md", "ignored"],
    ["src/AGENTS.override.md", "ignored"],
    ["src/AGENTS.md", "truncated"],
    ["src/web/AGENTS.md", "ignored"],
  ]);
});
test("Claude fallback, shadowing and relative explicit imports", () => {
  const files = { "AGENTS.md": "Root", "src/AGENTS.md": "Nested" };
  expect(entries(files, "claude")).toEqual([
    ["AGENTS.md", "selected"],
    ["src/AGENTS.md", "selected"],
  ]);
  expect(entries({ ...files, ".claude/CLAUDE.md": "@../AGENTS.md" }, "claude")).toEqual([
    [".claude/CLAUDE.md", "selected"],
    ["AGENTS.md", "selected"],
    ["src/AGENTS.md", "ignored"],
  ]);
});
test("Gemini project context basenames stay separate from Antigravity and user settings", () => {
  const files = {
    ".gemini/settings.json": JSON.stringify({
      context: { fileName: ["PROJECT.md", "../unsafe.md"] },
    }),
    "PROJECT.md": "one",
    "src/PROJECT.md": "two",
    "GEMINI.md": "default",
    ".agents/rules/core.md": "rules",
  };
  expect(buildAgentConfigEvidence({ files }).has("PROJECT.md")).toBe(true);
  expect(entries(files, "gemini")).toEqual([
    ["PROJECT.md", "selected"],
    ["src/PROJECT.md", "selected"],
  ]);
  expect(entries(files, "antigravity")).toEqual([[".agents/rules/core.md", "conditional"]]);
  expect(() => traceGuidance(buildAgentConfigEvidence({ files }), "../unsafe")).toThrow();
});
