import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { sizeStatsSubsystem } from "../src/evidence/subsystems/size-stats.js";

test("binary blobs stay in raw totals but contribute no context bytes or lines", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "repofit-size-"));
  try {
    const large = 2 * 1024 * 1024;
    await writeFile(join(cwd, "blob"), Buffer.from([1, 0, 10]));
    await writeFile(join(cwd, "image.png"), Buffer.alloc(large));
    await writeFile(join(cwd, "text"), "x".repeat(large));
    await writeFile(join(cwd, "vector.svg"), "text");
    await writeFile(join(cwd, "package-lock.json"), "{}");
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["add", "."], { cwd });
    const stats = await sizeStatsSubsystem.gather({ cwd });
    expect(stats.totalFiles).toBe(5);
    expect(stats.totalBytes).toBe(2 * large + 9);
    expect(stats.totalFilesEffective).toBe(2);
    expect(stats.totalBytesEffective).toBe(large + 4);
    expect(stats.files.find((f) => f.path === "blob")?.lines).toBe(0);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
