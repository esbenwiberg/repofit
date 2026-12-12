import { realpathSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { FilesEvidence, GatherContext } from "../../sdk/types.js";

function inside(root: string, full: string) {
  const rel = relative(root, full);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Resolve through symlinks before reading. The caller supplies a canonical project root. */
export async function projectFile(root: string, path: string) {
  if (isAbsolute(path) || !inside(root, join(root, path))) return undefined;
  try {
    const full = await realpath(join(root, path));
    if (!inside(root, full)) return undefined;
    const metadata = await stat(full);
    return metadata.isFile() ? { full, size: metadata.size } : undefined;
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? ""))
      return undefined;
    throw error;
  }
}

export const filesSubsystem = {
  async gather(ctx: GatherContext): Promise<FilesEvidence> {
    const root = await realpath(ctx.cwd);
    return {
      has(path: string): boolean {
        if (isAbsolute(path) || !inside(root, join(root, path))) return false;
        try {
          return inside(root, realpathSync(join(root, path)));
        } catch {
          return false;
        }
      },
      async readText(path: string): Promise<string | undefined> {
        const file = await projectFile(root, path);
        if (!file) return undefined;
        try {
          return await readFile(file.full, "utf8");
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw err;
        }
      },
    };
  },
};
