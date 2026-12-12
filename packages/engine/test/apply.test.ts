import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { apply } from "../src/cli/apply.js";

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), "repofit-apply-"));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe("apply command", () => {
  test("dry-run shows plan when fixable findings exist", async () => {
    const { stdout, exitCode } = await apply({ cwd });
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/dry run/);
    expect(stdout).toContain("+++ b/AGENTS.md");
    expect(existsSync(path.join(cwd, "AGENTS.md"))).toBe(false);
    expect(stdout).toMatch(/agent\.guidance-present/);
    expect(stdout).toMatch(/\+ write\s+AGENTS\.md/);
    expect(stdout).toMatch(/docs\.readme-present/);
    expect(stdout).toMatch(/editorconfig\.present/);
  });

  test("--write actually writes the files", async () => {
    const { stdout, exitCode } = await apply({ cwd, write: true });
    expect(exitCode).toBe(0);
    expect(stdout).toContain("Recheck editorconfig.present — passed");
    expect(stdout).toMatch(/applied \d+ actions?/);
    expect(stdout).toMatch(/wrote AGENTS\.md/);
    expect(stdout).toMatch(/wrote README\.md/);
    expect(stdout).toMatch(/wrote \.editorconfig/);
    expect(existsSync(path.join(cwd, "AGENTS.md"))).toBe(true);
    expect(existsSync(path.join(cwd, "README.md"))).toBe(true);
    expect(existsSync(path.join(cwd, ".editorconfig"))).toBe(true);
    const claude = readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    expect(claude).toMatch(/^# /);
  });

  test("formatter preferences are identical in preview and write", async () => {
    writeFileSync(
      path.join(cwd, ".prettierrc"),
      JSON.stringify({ useTabs: true, tabWidth: 4, endOfLine: "crlf" }),
    );
    const opts = { cwd, probeId: "editorconfig.present" };
    const { stdout } = await apply(opts);
    expect(stdout).toContain("+indent_style = tab");
    expect(stdout).toContain("+indent_size = 4");
    expect(stdout).toContain("+end_of_line = crlf");
    await apply({ ...opts, write: true });
    const body = readFileSync(path.join(cwd, ".editorconfig"), "utf8");
    for (const line of body.trimEnd().split("\n")) expect(stdout).toContain(`+${line}\n`);
  });

  test("--probe filters to one fixer", async () => {
    const { stdout, exitCode } = await apply({
      cwd,
      probeId: "editorconfig.present",
      write: true,
    });
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/wrote \.editorconfig/);
    expect(existsSync(path.join(cwd, ".editorconfig"))).toBe(true);
    expect(existsSync(path.join(cwd, "AGENTS.md"))).toBe(false);
    expect(existsSync(path.join(cwd, "README.md"))).toBe(false);
  });

  test("--probe with no fixer returns error", async () => {
    const { stdout, exitCode } = await apply({ cwd, probeId: "size.large-files" });
    expect(exitCode).toBe(2);
    expect(stdout).toMatch(/no fixer registered for probe 'size\.large-files'/);
  });

  test("write-file with ifMissing skips when file exists", async () => {
    writeFileSync(path.join(cwd, "CLAUDE.md"), "# existing\n");
    const { stdout, exitCode } = await apply({
      cwd,
      probeId: "agent.guidance-present",
      write: true,
    });
    expect(exitCode).toBe(0);
    // existing CLAUDE.md is enough to flip the probe to passing — so it isn't planned at all.
    expect(stdout).toMatch(/no fixable findings/);
    expect(readFileSync(path.join(cwd, "CLAUDE.md"), "utf8")).toBe("# existing\n");
  });

  test("nested tracked settings stay in the index and fail recheck after adding ignores", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
    git("init", "-q");
    git("config", "core.excludesFile", devNull);
    const file = "packages/a/.claude/settings.local.json";
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), "{}");
    git("add", file);
    const opts = { cwd, probeId: "agent.local-settings-not-committed" };
    const preview = await apply(opts);
    expect(preview.stdout).toContain(file);
    expect(preview.stdout).toContain("+**/.claude/settings.local.json");
    expect(existsSync(path.join(cwd, ".gitignore"))).toBe(false);
    const applied = await apply({ ...opts, write: true });
    expect(applied.stdout).toContain("still needs review (0/100)");
    expect(git("ls-files", file).trim()).toBe(file);
    expect(git("check-ignore", "--no-index", file).trim()).toBe(file);
    expect((await apply(opts)).stdout).toContain("Tracked files remain tracked");
  });
  test("gitignore fixer appends only missing lines", async () => {
    writeFileSync(path.join(cwd, "package.json"), '{"scripts":{"build":"tsc"}}');
    writeFileSync(path.join(cwd, ".gitignore"), "node_modules/\n");
    const { stdout, exitCode } = await apply({
      cwd,
      probeId: "gitignore.comprehensive",
      write: true,
    });
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/appended \d+ lines? to \.gitignore/);
    const gi = readFileSync(path.join(cwd, ".gitignore"), "utf8");
    expect(gi).toMatch(/^node_modules\//);
    expect(gi).toMatch(/\.DS_Store/);
    expect(gi).toMatch(/dist\//);
    // Should NOT have duplicated the existing line.
    expect(gi.match(/node_modules\//g)?.length).toBe(1);
  });

  test("returns 'no fixable findings' when all fixable probes pass", async () => {
    writeFileSync(path.join(cwd, "AGENTS.md"), "# x\n");
    writeFileSync(path.join(cwd, "README.md"), "# x\n");
    writeFileSync(path.join(cwd, ".editorconfig"), "root=true\n");
    writeFileSync(
      path.join(cwd, ".gitignore"),
      "node_modules/\ndist/\n.env\n.env.local\n.DS_Store\n.idea/\n",
    );
    const { stdout, exitCode } = await apply({ cwd });
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/no fixable findings/);
  });

  test("--with-llm uses LLM-mode fixer when available", async () => {
    const calls: { prompt: string; system?: string }[] = [];
    const generate = async (prompt: string, opts?: { system?: string }) => {
      calls.push({ prompt, system: opts?.system });
      if (opts?.system?.includes("AGENTS.md")) {
        return "# fake-project\n\nGenerated by stub.\n\n## Build & Test\n\n```bash\nnpm test\n```\n";
      }
      if (opts?.system?.includes("README.md")) {
        return "# fake-project\n\nGenerated by stub.\n\n## Install\n\n```\nnpm install\n```\n";
      }
      return "# placeholder\n";
    };
    const { stdout, exitCode } = await apply({
      cwd,
      probeId: "agent.guidance-present",
      withLlm: true,
      write: true,
      generate,
    });
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/wrote AGENTS\.md/);
    const content = readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    expect(content).toMatch(/Generated by stub/);
    expect(calls.length).toBe(1);
    expect(calls[0]?.system).toMatch(/AGENTS\.md/);
  });

  test("--with-llm falls back to static fixer when no LLM fixer registered", async () => {
    const generate = async () => "should not be called";
    const { stdout, exitCode } = await apply({
      cwd,
      probeId: "editorconfig.present",
      withLlm: true,
      write: true,
      generate,
    });
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/wrote \.editorconfig/);
    expect(existsSync(path.join(cwd, ".editorconfig"))).toBe(true);
    const content = readFileSync(path.join(cwd, ".editorconfig"), "utf8");
    expect(content).toMatch(/root = true/);
  });

  test("without --with-llm, LLM fixers are NOT used even if registered", async () => {
    let llmCalls = 0;
    const generate = async () => {
      llmCalls += 1;
      return "# unused\n";
    };
    const { exitCode } = await apply({
      cwd,
      probeId: "agent.guidance-present",
      write: true,
      generate,
    });
    expect(exitCode).toBe(0);
    expect(llmCalls).toBe(0);
    const content = readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    expect(content).not.toMatch(/unused/);
    expect(content).toMatch(/Build & Test/);
  });
});
