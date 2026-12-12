import type {
  FilesEvidence,
  NodePackageEvidence,
  SizeStatsEvidence,
} from "@esbenwiberg/repofit/sdk";
import { dirname, joinPath } from "./repo-path.js";

export type ScriptRef = { name: string; selector?: string; explicit: boolean };
const SELECTOR =
  /(?:^|\s)(?:--workspace|--filter|--prefix|-w|workspace)(?:=|\s+)(["']?)([A-Za-z0-9._/@-]+)\1(?=\s|$)/;
export function scriptRef(raw: string): ScriptRef | null {
  const body = raw.split(/\s+--\s+/)[0] ?? "";
  const selector = body.match(SELECTOR)?.[2];
  const command = body.replace(SELECTOR, " ").trim();
  if (/(?:^|\s)(?:--workspace[s]?|--filter|-w|workspace|--prefix)(?:\s|=|$)/.test(command))
    return null;
  const match =
    /^(?:npm|pnpm|yarn|bun)\s+(?:(run(?:-script)?)\s+)?([A-Za-z0-9_:][A-Za-z0-9:_.-]*)(?:\s|$)/.exec(
      command,
    );
  if (!match?.[2]) return null;
  return { name: match[2], selector, explicit: !!match[1] };
}

type Manifest = { path: string; name?: string; scripts: Record<string, unknown> };
/** Resolve only tracked manifests. Never evaluate command arguments or package scripts. */
export function scriptResolver(
  node: NodePackageEvidence,
  stats: SizeStatsEvidence,
  files: FilesEvidence,
) {
  const paths = new Set(
    stats.files.filter((f) => f.path.endsWith("/package.json")).map((f) => f.path),
  );
  const cache = new Map<string, Manifest | null>();
  async function read(path: string): Promise<Manifest | null> {
    if (cache.has(path)) return cache.get(path) ?? null;
    const content = await files.readText(path);
    let manifest: Manifest | null = null;
    if (content) {
      try {
        const parsed = JSON.parse(content);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
          manifest = { path, name: parsed.name, scripts: parsed.scripts ?? {} };
      } catch {
        /* malformed manifests are unknown */
      }
    }
    cache.set(path, manifest);
    return manifest;
  }
  return async (dir: string, selector?: string): Promise<Manifest | null> => {
    if (selector) {
      if (selector.startsWith("/") || selector.split("/").includes("..")) return null;
      const target = joinPath("", `${selector}/package.json`);
      if (target && paths.has(target)) return read(target);
      let selected: Manifest | null = null;
      for (const path of paths) {
        const manifest = await read(path);
        if (manifest?.name !== selector) continue;
        if (selected) return null;
        selected = manifest;
      }
      return selected;
    }
    for (let current = dir; current; current = dirname(current)) {
      const path = `${current}/package.json`;
      if (paths.has(path)) return read(path);
    }
    return node.present ? { path: "package.json", scripts: node.scripts } : null;
  };
}
