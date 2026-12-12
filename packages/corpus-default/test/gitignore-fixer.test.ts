import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FixContext } from "@esbenwiberg/repofit/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fixer from "../src/fixers/gitignore-comprehensive.js";
import probe from "../src/probes/gitignore-comprehensive.js";

describe("gitignore fixes", () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "repofit-gitignore-"));
    execFileSync("git", ["init", "--quiet"], { cwd });
  });
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });
  function plan(paths: string[]) {
    const evidence = {
      size_stats: { files: paths.map((path) => ({ path })) },
      node_package: { present: paths.includes("package.json") },
    } as FixContext["evidence"];
    return fixer.plan({ cwd, probe, evidence, reading: { kind: "predicate", value: false } });
  }
  it("preserves shared settings, exceptions and tracked files when adding Node defaults", async () => {
    const initial = ".vscode/*\n!.vscode/settings.json\n!.env.example\n!dist/keep.js\n.DS_Store\n";
    const file = join(cwd, ".gitignore");
    await writeFile(file, initial);
    const paths = ["package.json", "build/checked-in.js"];
    const result = await plan(paths);
    const action = result?.actions[0];
    if (action?.kind !== "append-lines") throw new Error("expected an additive plan");
    expect(await readFile(file, "utf8")).toBe(initial);
    expect(action.lines).toEqual([".env", ".env.local", "*.swp", "node_modules/", "out/"]);
    await writeFile(file, `${initial + action.lines.join("\n")}\n`);
    const ignored = execFileSync(
      "git",
      ["-c", "core.excludesFile=/dev/null", "check-ignore", "--no-index", "--stdin"],
      {
        cwd,
        encoding: "utf8",
        input:
          ".env\n.env.local\n.env.example\n.vscode/settings.json\nnode_modules/tool/index.js\ndist/keep.js\nbuild/checked-in.js\nout/x.js\nfile.swp\n",
      },
    );
    expect(ignored.trim().split("\n")).toEqual([
      ".env",
      ".env.local",
      "node_modules/tool/index.js",
      "out/x.js",
      "file.swp",
    ]);
    expect(await plan(paths)).toBeNull();
  });
  it("does not prescribe Node tooling or ignore whole editor directories for Python", async () => {
    const result = await plan(["pyproject.toml"]);
    expect(result?.actions).toEqual([
      {
        kind: "append-lines",
        path: ".gitignore",
        lines: [".env", ".env.local", ".DS_Store", "*.swp", "__pycache__/"],
        createIfMissing: true,
      },
    ]);
  });
});
