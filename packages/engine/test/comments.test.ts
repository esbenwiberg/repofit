import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { comments } from "../src/cli/comments.js";
import {
  applyCommentEdits,
  type CommentFinding,
  inspectComments,
} from "../src/evidence/structural/comments.js";
import { exec } from "../src/util/exec.js";

describe("no-comments parser and edits", () => {
  it("reports only real comments in TSX, including comments inside template expressions", () => {
    const source = [
      "#!/usr/bin/env node",
      'const url = "https://example.test/a/*b*/";',
      "const pattern = /a\\/\\/b|c\\/\\*d/;",
      `const text = \`// literal \${1 /* === */ + 2}\`;`,
      "const jsx = <div>// literal {/* --- */}</div>; // trailing prose",
      "",
    ].join("\n");
    const findings = inspectComments("code.tsx", source);
    expect(findings.map(({ line }) => line)).toEqual([4, 5, 5]);
    const fixed = applyCommentEdits(source, findings);
    expect(fixed).toBe(source.replace("/* === */", "").replace("/* --- */", " "));
    expect(inspectComments("code.tsx", fixed)).toMatchObject([
      { comment: "trailing prose", fix: { kind: "manual", strategy: "refactor" } },
    ]);
  });

  it("preserves token spacing, line terminators, and UTF-16 offsets", () => {
    const source =
      'const emoji = "😀";\r\nfunction f() { return/* === */emoji; }\r\nfunction g() { return/* ---\r\n--- */emoji; }';
    const findings = inspectComments("code.ts", source);
    expect(findings[0]?.fix).toMatchObject({
      start: source.indexOf("/* ==="),
      replacement: " ",
    });
    expect(findings[1]).toMatchObject({ line: 3, endLine: 4, fix: { replacement: "\r\n" } });
    const fixed = applyCommentEdits(source, findings);
    expect(fixed).toContain("return emoji");
    expect(fixed).toContain("return\r\nemoji");
  });

  it("leaves semantic comments for manual removal with an instruction", () => {
    const source = [
      '/// <reference types="node" />',
      "/* @license MIT */",
      "/** @type {string} */",
      "// @ts-expect-error",
      "// eslint-disable-next-line no-console",
      "console.log(/*#__PURE__*/ factory());",
      "//# sourceMappingURL=foo.js.map",
    ].join("\n");
    const findings = inspectComments("code.js", source);
    expect(findings).toHaveLength(7);
    for (const { fix } of findings)
      expect(fix).toMatchObject({ kind: "manual", instruction: expect.any(String) });
    expect(applyCommentEdits(source, findings)).toBe(source);
  });

  it("only auto-removes narrowly matched restatements, not similar or trailing prose", () => {
    const source = [
      "function same(total) {",
      "  // Return `total`.",
      "  return total;",
      "}",
      "function changed(total, adjustedTotal) {",
      "  // Return total.",
      "  return adjustedTotal;",
      "}",
      "function trailing(total) { // Return total.",
      "  return total;",
      "}",
      "function increment(count) {",
      "  // Increment count",
      "  count++;",
      "}",
      "function contract(total) {",
      "  // Return total only if it is positive.",
      "  return total;",
      "}",
    ].join("\n");
    const findings = inspectComments("code.js", source);
    expect(findings.map(({ fix }) => fix.strategy)).toEqual([
      "delete-redundant",
      "refactor",
      "refactor",
      "delete-redundant",
      "test-invariant",
    ]);
    expect(applyCommentEdits(source, findings)).toBe(
      source.replace("// Return `total`.", "").replace("// Increment count", ""),
    );
  });

  it.each([
    [
      "Use `client.request()` instead of `fetch()`.",
      "client.request(url);",
      "enforce-policy",
      /rejects `fetch`.*use `client\.request`/,
    ],
    [
      "Don't call `http.rawFetch` directly; use `http.request` instead.",
      "http.request?.(url);",
      "enforce-policy",
      /rejects `http\.rawFetch`.*use `http\.request`/,
    ],
    [
      "Never import from '@app/storage/private'; use '@app/storage/api' instead.",
      "import { load } from '@app/storage/api';",
      "enforce-policy",
      /import-boundary.*`@app\/storage\/private`.*`@app\/storage\/api`/,
    ],
    [
      "Always use `client.request` for outbound requests.",
      "client.request(url);",
      "enforce-policy",
      /`client\.request` the supported entry point.*scoped lint rule/,
    ],
    [
      "Flush pending writes before closing.",
      "await flush(); await close();",
      "test-invariant",
      /Flush pending writes.*closing.*regression test/,
    ],
    [
      "Workaround: defer initialization until the renderer is ready.",
      "setTimeout(init, 0);",
      "remove-workaround",
      /`setTimeout`.*readiness.*regression test/,
    ],
    [
      "We retry because the upstream cache is eventually consistent.",
      "retry();",
      "record-rationale",
      /design decision or enforcement diagnostic/,
    ],
    [
      "Keep the old shape for this path.",
      "export const value = 1;",
      "refactor",
      /No reliable deletion-only fix/,
    ],
  ])("gives a specific recommendation for %s", (comment, code, strategy, instruction) => {
    const source = `// ${comment}\n${code}`;
    const findings = inspectComments("src/code.ts", source);
    expect(findings).toMatchObject([
      {
        line: 1,
        comment,
        fix: { kind: "manual", strategy, instruction: expect.stringMatching(instruction) },
      },
    ]);
    expect(applyCommentEdits(source, findings)).toBe(source);
  });

  it("groups full-line // prose and gives the chart calculation a test, not a lint rule", () => {
    const source = [
      "function scale(items, totalCost) {",
      "  // Use max-of-items rather than totalCost so the x-axis stretches to",
      "  // the most expensive single initiative — POC line 7308.",
      "  const maxCost = Math.max(...items.map((item) => item.cost));",
      "  return maxCost; // Inline comment stays separate.",
      "  // A standalone note is not a continuation of an inline comment.",
      "}",
    ].join("\n");
    expect(inspectComments("chart.ts", source)).toMatchObject([
      {
        line: 2,
        endLine: 3,
        column: 3,
        fix: {
          kind: "manual",
          strategy: "test-invariant",
          instruction: expect.stringContaining(
            "x-axis stretches to the most expensive single initiative",
          ),
        },
      },
      { line: 5, endLine: 5 },
      { line: 6, endLine: 6 },
    ]);
  });

  it("anchors a changed block to its first line and treats directives independently", () => {
    const base =
      "// Keep this first line.\r\n// Old second line.\r\n// eslint-disable-next-line no-console\r\nconsole.log(1);\r\n";
    const source = base.replace("Old second", "New second");
    expect(inspectComments("code.js", source)).toMatchObject([
      { line: 1, endLine: 2, comment: "Keep this first line. New second line." },
      { line: 3, endLine: 3, fix: { strategy: "replace-directive" } },
    ]);
    expect(inspectComments("code.js", source, base)).toMatchObject([{ line: 1, endLine: 2 }]);
  });

  it("removes a fully in-scope decorative run as one edit without stripping a prose separator", () => {
    const source = "// ---\r\n// ===\r\n\r\n// Intro\r\n//\r\n// Another paragraph\r\nlet n = 1;";
    const findings = inspectComments("code.js", source);
    expect(findings).toMatchObject([
      { line: 1, endLine: 2, fix: { kind: "edit", replacement: "\r\n" } },
      { line: 4, endLine: 6, fix: { kind: "manual" } },
    ]);
    expect(applyCommentEdits(source, findings)).toBe(source.replace("// ---\r\n// ===", "\r\n"));
    expect(inspectComments("code.js", source, source.replace("// ===", "// ***"))).toMatchObject([
      { line: 1, endLine: 2, fix: { kind: "manual", strategy: "delete-redundant" } },
    ]);
  });

  it("cites an actual call or import, not a bare property, declaration, string, or comment", () => {
    const source = [
      "// Use `client.request` instead of `fetch`.",
      "const fake = 'client.request(url)';",
      "function fetch() {}",
      "client.request;",
      "// Never import from '@app/private'; use '@app/public' instead.",
      "const path = '@app/public';",
    ].join("\n");
    expect(inspectComments("code.ts", source).map(({ fix }) => fix.strategy)).not.toContain(
      "enforce-policy",
    );
    expect(
      inspectComments("code.ts", `${source}\nclient.request(url);\nawait import('@app/public');`),
    ).toMatchObject([
      {
        fix: {
          strategy: "enforce-policy",
          evidence: [{ kind: "call", name: "client.request", line: 7, column: 1 }],
        },
      },
      {
        fix: {
          strategy: "enforce-policy",
          evidence: [{ kind: "import", name: "@app/public", line: 8, column: 14 }],
        },
      },
    ]);
  });

  it("scans changed lines and the full range of an edited multiline comment", () => {
    const base = "// unchanged\nlet n = 1;\n/* old\nline */\nlet k = 1; // touched line\n";
    const source =
      "// unchanged\r\nlet n = 1;\r\n/* old\r\nchanged */\r\nlet k = 2; // touched line\r\n// new";
    expect(inspectComments("code.js", source, base).map(({ line }) => line)).toEqual([3, 5, 6]);
    expect(inspectComments("code.js", base.replaceAll("\n", "\r\n"), base)).toEqual([]);
  });
});

describe("repofit comments in a Git worktree", () => {
  let cwd: string;
  const git = (...args: string[]) => exec("git", args, { cwd });
  async function put(path: string, value: string) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), value);
  }
  async function commit() {
    await git("add", ".");
    await git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "-qm",
      "Initial test sources",
    );
  }

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "repofit-comments-"));
    await git("init", "-q");
  });
  afterEach(async () => {
    await rm(cwd, { force: true, recursive: true });
  });

  it("focused mode preserves explanatory headings while surfacing exact edits", async () => {
    await put("example.cjs", "/** Configuration overview */\nmodule.exports = {};\n// ---\n");
    const strict = await comments({ cwd, json: true });
    expect(JSON.parse(strict.stdout).findings.map((f: CommentFinding) => f.fix.strategy)).toEqual([
      "record-rationale",
      "delete-redundant",
    ]);
    const focused = await comments({ cwd, json: true, focused: true, write: true });
    expect(focused.exitCode).toBe(0);
    expect(await readFile(join(cwd, "example.cjs"), "utf8")).toContain("Configuration overview");
    expect(JSON.parse(focused.stdout).findings).toHaveLength(1);
  });

  it("fails a read-only scan and offers one fix per comment", async () => {
    const source = "// ------\nexport const a = 1; /* this preserves the old default */\n";
    await put("src/code.ts", source);
    await put("src/not-code.md", "<!-- unrelated -->\n");
    await put(".gitignore", "ignored.ts\n");
    await put("ignored.ts", "// ignored\n");
    const result = await comments({ cwd, json: true });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      base: null,
      scanned: 1,
      remaining: 2,
      written: [],
      findings: [
        {
          rule: "no-comments",
          path: "src/code.ts",
          line: 1,
          column: 1,
          fix: { kind: "edit", strategy: "delete-redundant", start: 0, end: 9, replacement: "" },
        },
        {
          rule: "no-comments",
          path: "src/code.ts",
          line: 2,
          fix: { kind: "manual", strategy: "refactor" },
        },
      ],
    });
    expect(await readFile(join(cwd, "src/code.ts"), "utf8")).toBe(source);
  });

  it("handles new files, existing comments, and a staged rename with a separate working-tree edit", async () => {
    await put("old.ts", "// existing\nexport const a = 1;\n");
    await put("deleted.ts", "// deleted\n");
    await commit();
    await git("mv", "old.ts", "new.ts");
    await rm(join(cwd, "deleted.ts"));
    await put("new.ts", "// existing\nexport const a = 2; // new\n");
    await put("untracked.ts", "// untracked new code\n");
    const result = await comments({ cwd, base: "HEAD", json: true });
    const parsed = JSON.parse(result.stdout);
    expect(parsed.errors).toEqual([]);
    expect(
      parsed.findings.map(({ path, line }: { path: string; line: number }) => `${path}:${line}`),
    ).toEqual(["new.ts:2", "untracked.ts:1"]);
    expect(result.exitCode).toBe(1);
  });

  it("writes redundant removals only within selected paths, preserves the index, and is repeatable", async () => {
    await put("src/a.ts", "// old\nlet a = 1;\n");
    await put("other.ts", "// untouched\n");
    await commit();
    await put("src/a.ts", "// old\nlet a = 2; /* --- */\n");
    if (process.platform !== "win32") await chmod(join(cwd, "src/a.ts"), 0o751);
    const mode = (await stat(join(cwd, "src/a.ts"))).mode;
    const indexBefore = (await git("ls-files", "-s")).stdout;
    const result = await comments({ cwd, paths: ["src"], base: "HEAD", write: true, json: true });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ written: ["src/a.ts"], remaining: 0 });
    expect(await readFile(join(cwd, "src/a.ts"), "utf8")).toBe("// old\nlet a = 2; \n");
    expect(await readFile(join(cwd, "other.ts"), "utf8")).toBe("// untouched\n");
    expect((await stat(join(cwd, "src/a.ts"))).mode).toBe(mode);
    expect((await git("ls-files", "-s")).stdout).toBe(indexBefore);
    const second = await comments({ cwd, paths: ["src"], base: "HEAD", write: true, json: true });
    expect(second.exitCode).toBe(0);
    expect(JSON.parse(second.stdout)).toMatchObject({ written: [], remaining: 0 });
  });

  it("keeps directives and plain-text rules as failures after writing redundant fixes", async () => {
    const rule = "// Never call `fetch`; use `client.request`.";
    await put("file.js", `// @ts-check\n// ---\n\n${rule}\nclient.request(url);\n`);
    const dryRun = await comments({ cwd });
    expect(dryRun.stdout).toContain(
      "rule that rejects `fetch` and tells contributors to use `client.request`",
    );
    const result = await comments({ cwd, write: true, json: true });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      written: ["file.js"],
      remaining: 2,
      findings: [
        { fix: { strategy: "replace-directive" } },
        { fix: { strategy: "delete-redundant" } },
        { fix: { strategy: "enforce-policy" } },
      ],
    });
    expect(await readFile(join(cwd, "file.js"), "utf8")).toBe(
      `// @ts-check\n\n\n${rule}\nclient.request(url);\n`,
    );
  });

  it("does not write when parsing fails or the base is unavailable", async () => {
    const source = "// ---\nlet a = 1;";
    await put("a.ts", source);
    await put("b.ts", "export const = ;");
    const result = await comments({ cwd, write: true, json: true });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ written: [], errors: [{ path: "b.ts" }] });
    expect(await readFile(join(cwd, "a.ts"), "utf8")).toBe(source);
    await expect(comments({ cwd, base: "missing", write: true })).rejects.toThrow();
  });

  it.skipIf(process.platform === "win32")(
    "does not scan or replace symlinked sources",
    async () => {
      await put("target.txt", "// keep\n");
      await symlink("target.txt", join(cwd, "link.ts"));
      const result = await comments({ cwd, write: true, json: true });
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ scanned: 0, written: [] });
      expect(await readFile(join(cwd, "target.txt"), "utf8")).toBe("// keep\n");
    },
  );
});
