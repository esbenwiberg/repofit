import type { EvidenceMap } from "@esbenwiberg/repofit/sdk";
import { parse } from "smol-toml";
import { compileGlob } from "./glob.js";
import { yamlMapping } from "./workflows.js";

const locks = {
  node: /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/,
  python: /^(?:poetry\.lock|Pipfile\.lock|uv\.lock|pdm\.lock|pylock(?:\.[\w.-]+)?\.toml)$/,
  go: /^go\.sum$/,
  rust: /^Cargo\.lock$/,
  ruby: /^Gemfile\.lock$/,
  dotnet: /^packages\.lock\.json$/,
};
type Stack = keyof typeof locks;

function stackOf(name: string): Stack | undefined {
  if (name === "package.json") return "node";
  if (/^(?:pyproject\.toml|setup\.cfg|setup\.py|Pipfile)$/.test(name)) return "python";
  if (name === "go.mod") return "go";
  if (name === "Cargo.toml") return "rust";
  if (name === "Gemfile") return "ruby";
  if (/\.(?:cs|fs|vb)proj$/i.test(name)) return "dotnet";
  return undefined;
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

// Modules with no required versions fetched from a remote source need no checksums.
function localOnly(raw: string): boolean {
  if (!/^\s*module\s+\S+/m.test(raw)) return false;
  const versions = new Map<string, string>();
  const local = new Set<string>();
  let block = "";
  for (const line of raw.split("\n")) {
    const parts = line
      .replace(/\/\/.*$/, "")
      .trim()
      .split(/\s+/);
    if (!parts[0]) continue;
    if (parts[0] === ")") {
      block = "";
      continue;
    }
    const kind = block || parts.shift();
    if (parts[0] === "(") {
      block = kind ?? "";
      continue;
    }
    if (kind === "require" && parts[0] && parts[1]) versions.set(parts[0], parts[1]);
    if (kind === "replace") {
      const arrow = parts.indexOf("=>");
      if (arrow > 0 && /^(?:\.\.?\/|\/)/.test(parts[arrow + 1] ?? ""))
        local.add(parts.slice(0, arrow).join(" "));
    }
  }
  return [...versions].every(
    ([name, version]) => local.has(name) || local.has(`${name} ${version}`),
  );
}

type Workspace = { stack: Stack; covers: (path: string) => boolean };
function workspace(
  stack: Stack,
  dir: string,
  name: string,
  members: unknown,
  exclude: unknown,
): Workspace | undefined {
  if (!Array.isArray(members)) return;
  const matchers = (entries: unknown[]) =>
    entries
      .filter((p): p is string => typeof p === "string")
      .map((p) => {
        const member = p
          .replace(/^!?\.\//, "")
          .replace(/^!/, "")
          .replace(/\/$/, "");
        return compileGlob(`${dir}${member}/${name}`);
      });
  const included = matchers(members.filter((p) => typeof p === "string" && !p.startsWith("!")));
  const excluded = matchers([
    ...members.filter((p) => typeof p === "string" && p.startsWith("!")),
    ...(Array.isArray(exclude) ? exclude : []),
  ]);
  return {
    stack,
    covers: (path) => included.some((m) => m?.test(path)) && !excluded.some((m) => m?.test(path)),
  };
}

export async function inspectLocks(ev: EvidenceMap) {
  const paths = new Set(ev.size_stats.files.map((f) => f.path));
  // Root package evidence can also be supplied without an inventory.
  if (ev.node_package.present && !paths.has("package.json")) {
    paths.add("package.json");
    for (const name of [
      "package-lock.json",
      "npm-shrinkwrap.json",
      "yarn.lock",
      "pnpm-lock.yaml",
      "bun.lock",
      "bun.lockb",
    ])
      if (ev.files.has(name)) paths.add(name);
  }
  const locked = new Set<string>();
  const manifests: { path: string; stack: Stack; dir: string; name: string }[] = [];
  for (const path of paths) {
    const dir = path.slice(0, path.lastIndexOf("/") + 1);
    const name = path.slice(dir.length);
    const stack = stackOf(name);
    if (stack) manifests.push({ path, dir, name, stack });
    else
      for (const [key, re] of Object.entries(locks)) if (re.test(name)) locked.add(`${key}:${dir}`);
  }
  const workspaces: Workspace[] = [];
  const missing: string[] = [];
  let checked = 0;
  // Check ancestors before descendants. A workspace root needs its own lock
  // even when a member also happens to carry one.
  for (const { path, stack, dir, name } of manifests.sort((a, b) => a.dir.length - b.dir.length)) {
    const hasLock = locked.has(`${stack}:${dir}`);
    if (!hasLock && workspaces.some((w) => w.stack === stack && w.covers(path))) continue;
    const raw = await ev.files.readText(path);
    if (stack === "go" && !hasLock && raw && localOnly(raw)) continue;
    let group: Workspace | undefined;
    try {
      if (stack === "node") {
        const pkg = object(dir === "" ? ev.node_package.raw : raw && JSON.parse(raw));
        const pnpm = paths.has(`${dir}pnpm-workspace.yaml`)
          ? yamlMapping((await ev.files.readText(`${dir}pnpm-workspace.yaml`)) ?? "")?.packages
          : undefined;
        const members = pnpm ?? object(pkg.workspaces).packages ?? pkg.workspaces;
        if (
          dir &&
          raw &&
          !members &&
          ["dependencies", "devDependencies", "optionalDependencies"].every(
            (key) => !Object.keys(object(pkg[key])).length,
          )
        )
          continue;
        group = workspace(stack, dir, name, members, []);
      } else if (raw && (stack === "rust" || name === "pyproject.toml")) {
        const pkg = parse(raw);
        const ws = object(stack === "rust" ? pkg.workspace : object(object(pkg.tool).uv).workspace);
        group = workspace(stack, dir, name, ws.members, ws.exclude);
      }
    } catch {
      /* Unreadable memberships cannot establish a shared lock. */
    }
    if (hasLock && group) workspaces.push(group);
    if (!hasLock) missing.push(path);
    checked++;
  }
  return { checked, missing, manifests: manifests.length };
}
