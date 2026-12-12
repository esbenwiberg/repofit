import { createHash } from "node:crypto";
import { chmod, lstat, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  applyCommentEdits,
  type CommentFinding,
  inspectComments,
  SOURCE_EXTENSION,
} from "../evidence/structural/comments.js";
import { errorMessage } from "../util/error-message.js";
import { exec } from "../util/exec.js";
import { listTrackedEntries } from "../util/git.js";

const MAX_FILE = 1024 * 1024;
const MAX_SCAN = 64 * MAX_FILE;
const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type CommentsOptions = {
  cwd: string;
  paths?: string[];
  base?: string;
  focused?: boolean;
  write?: boolean;
  json?: boolean;
};

type Source = { bytes: Buffer; mode: number };
type Planned = { path: string; source: Source; fixed: string; count: number };

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec("git", args, { cwd, maxBuffer: MAX_SCAN })).stdout;
}

function selectedPaths(root: string, paths: string[]): string[] {
  return paths.map((path) => {
    const rel = relative(root, resolve(root, path)).split(sep).join("/");
    if (rel === ".." || rel.startsWith("../") || resolve(root, rel) !== resolve(root, path)) {
      throw new Error(`Path outside the Git worktree: ${path}`);
    }
    return rel;
  });
}

async function readSource(root: string, path: string): Promise<Source | null> {
  const absolute = join(root, path);
  try {
    const info = await lstat(absolute);
    if (!info.isFile() || (await realpath(absolute)) !== absolute) return null;
    if (info.size > MAX_FILE) throw new Error("Source exceeds the 1 MiB per-file limit");
    const bytes = await readFile(absolute);
    if (bytes.length > MAX_FILE) throw new Error("Source exceeds the 1 MiB per-file limit");
    return { bytes, mode: info.mode & 0o777 };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function baseline(root: string, ref: string) {
  const commit = (
    await git(root, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`)
  ).trim();
  const [tree, renames] = await Promise.all([
    git(root, "ls-tree", "-r", "-z", commit),
    git(
      root,
      "diff",
      "--cached",
      "--name-status",
      "-z",
      "--find-renames=50%",
      "--diff-filter=R",
      commit,
      "--",
    ),
  ]);
  const blobs = new Map<string, string>();
  for (const entry of tree.split("\0")) {
    const tab = entry.indexOf("\t");
    const oid = /^100(?:644|755) blob ([a-f0-9]+)$/.exec(entry.slice(0, tab))?.[1];
    if (oid) blobs.set(entry.slice(tab + 1), oid);
  }
  const moved = new Map<string, string>();
  const fields = renames.split("\0");
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [status, from, to] = fields.slice(i, i + 3);
    if (status?.startsWith("R") && from && to) moved.set(to, from);
  }
  return { commit, blobs, moved };
}

async function oldSource(root: string, oid: string, current: Buffer): Promise<string> {
  const currentOid = createHash(oid.length === 64 ? "sha256" : "sha1")
    .update(`blob ${current.length}\0`)
    .update(current)
    .digest("hex");
  if (currentOid === oid) return decode.decode(current);
  const size = Number(await git(root, "cat-file", "-s", oid));
  if (!Number.isSafeInteger(size) || size > MAX_FILE) {
    throw new Error("Base source exceeds the 1 MiB per-file limit");
  }
  const { stdout } = await exec("git", ["cat-file", "blob", oid], {
    cwd: root,
    encoding: "buffer",
    maxBuffer: MAX_FILE,
  });
  return decode.decode(stdout);
}

async function writeRemoval(root: string, plan: Planned): Promise<void> {
  const absolute = join(root, plan.path);
  if ((await realpath(dirname(absolute))) !== dirname(absolute)) {
    throw new Error("Source directory changed during scan; refusing to write");
  }
  const tempDir = await mkdtemp(join(dirname(absolute), ".repofit-comments-"));
  try {
    const temp = join(tempDir, "source");
    await writeFile(temp, plan.fixed, { flag: "wx", mode: plan.source.mode });
    await chmod(temp, plan.source.mode);
    const latest = await readSource(root, plan.path);
    if (!latest || latest.mode !== plan.source.mode || !latest.bytes.equals(plan.source.bytes)) {
      throw new Error("Source changed during scan; rerun before applying fixes");
    }
    await rename(temp, absolute);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function comments(
  opts: CommentsOptions,
): Promise<{ stdout: string; exitCode: number }> {
  const root = await realpath(
    (await git(opts.cwd, "rev-parse", "--show-toplevel")).replace(/\r?\n$/, ""),
  );
  const scopes = selectedPaths(root, opts.paths ?? []);
  const [tracked, untracked, base] = await Promise.all([
    listTrackedEntries(root),
    git(root, "ls-files", "--others", "--exclude-standard", "-z"),
    opts.base === undefined ? undefined : baseline(root, opts.base),
  ]);
  if (!tracked) throw new Error("Could not read the Git index");
  const ignoredModes = new Set(
    tracked.filter(({ mode }) => !/^100(?:644|755)$/.test(mode)).map(({ path }) => path),
  );
  const paths = [...new Set([...tracked.map(({ path }) => path), ...untracked.split("\0")])].sort();
  const findings: CommentFinding[] = [];
  const errors: { path: string; message: string }[] = [];
  const plans: Planned[] = [];
  const written: string[] = [];
  let fixedCount = 0;
  let bytes = 0;
  let scanned = 0;
  for (const path of paths) {
    if (!SOURCE_EXTENSION.test(path) || ignoredModes.has(path)) continue;
    if (
      scopes.length &&
      !scopes.some((scope) => !scope || path === scope || path.startsWith(`${scope}/`))
    )
      continue;
    try {
      const source = await readSource(root, path);
      if (!source) continue;
      bytes += source.bytes.length;
      if (bytes > MAX_SCAN) {
        errors.push({ path, message: "Source scan exceeds the 64 MiB total limit" });
        break;
      }
      const text = decode.decode(source.bytes);
      const oid = base?.blobs.get(base.moved.get(path) ?? path);
      const previous = oid ? await oldSource(root, oid, source.bytes) : undefined;
      const found = inspectComments(path, text, previous).filter(
        (f) => !opts.focused || f.fix.kind === "edit" || f.fix.strategy === "enforce-policy",
      );
      scanned++;
      findings.push(...found);
      const count = opts.write ? found.filter((finding) => finding.fix.kind === "edit").length : 0;
      if (count) {
        const fixed = applyCommentEdits(text, found);
        inspectComments(path, fixed);
        plans.push({ path, source, fixed, count });
      }
    } catch (err) {
      errors.push({ path, message: errorMessage(err) });
    }
  }
  if (scopes.length && !scanned && !errors.length) {
    errors.push({
      path: scopes.join(", "),
      message: "No supported JS/TS files in the requested paths",
    });
  }
  if (!errors.length) {
    for (const plan of plans) {
      try {
        await writeRemoval(root, plan);
        written.push(plan.path);
        fixedCount += plan.count;
      } catch (err) {
        errors.push({ path: plan.path, message: errorMessage(err) });
        break;
      }
    }
  }
  const remaining = findings.length - fixedCount;
  const exitCode = errors.length ? 2 : remaining ? 1 : 0;
  const report = {
    rule: "no-comments",
    base: base?.commit ?? null,
    scanned,
    findings,
    errors,
    written,
    remaining,
  };
  if (opts.json) return { stdout: `${JSON.stringify(report, null, 2)}\n`, exitCode };
  const applied = new Set(written);
  const lines = findings.map(({ path, line, endLine, column, fix }) => {
    const message =
      fix.kind === "manual"
        ? fix.instruction
        : applied.has(path)
          ? "Removed comment."
          : `${fix.instruction} Use --write to apply.`;
    const range = line === endLine ? "" : `Lines ${line}–${endLine}: `;
    const evidence =
      fix.strategy === "enforce-policy"
        ? ` Evidence: ${fix.evidence.map(({ kind, name, line }) => `${kind} \`${name}\` at line ${line}`).join(", ")}.`
        : "";
    return `${path}:${line}:${column}  no-comments  ${range}${message}${evidence}`;
  });
  lines.push(...errors.map(({ path, message }) => `${path}: ${message}`));
  lines.push(
    `no-comments: ${remaining} remaining, ${fixedCount} removed across ${scanned} scanned files`,
  );
  return { stdout: `${lines.join("\n")}\n`, exitCode };
}
