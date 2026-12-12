import type { EvidenceMap } from "@esbenwiberg/repofit/sdk";
import { shellCommands, yamlMapping } from "./workflows.js";

const paths = [
  ".husky/pre-commit",
  ".husky/pre-push",
  ".githooks/pre-commit",
  ".githooks/pre-push",
  ".pre-commit-config.yaml",
  ".pre-commit-config.yml",
];

export const LEFTHOOK_CONFIGS = [
  "lefthook.yml",
  "lefthook.yaml",
  ".lefthook.yml",
  ".lefthook.yaml",
  ".lefthook/pre-commit.yml",
  ".lefthook/pre-commit.yaml",
];

function frameworkCommands(raw: string, stages: string[]): string[] {
  const repos = yamlMapping(raw)?.repos;
  if (!Array.isArray(repos)) return [];
  const commands: string[] = [];
  for (const repo of repos) {
    if (!Array.isArray(repo?.hooks)) continue;
    for (const hook of repo.hooks) {
      if (
        Array.isArray(hook?.stages) &&
        !hook.stages.some((stage: string) => stages.includes(stage))
      )
        continue;
      if (typeof hook?.entry === "string") commands.push(...shellCommands(hook.entry).commands);
      else if (typeof hook?.id === "string") commands.push(hook.id);
    }
  }
  return commands;
}

// Follow one level of statically identifiable calls, including a shell variable
// set to a script and then passed to bash. A mere filename in a comment is inert.
function calledScripts(raw: string, hookPath: string, tracked: Set<string>) {
  const dir = hookPath.slice(0, hookPath.lastIndexOf("/"));
  const variables = new Map<string, string>([["SCRIPT_DIR", dir]]);
  const scripts = new Set<string>();
  for (const line of raw.split("\n")) {
    const value = line
      .trim()
      .replace(/\$(?:\{(\w+)\}|(\w+))/g, (token, a, b) => variables.get(a ?? b) ?? token);
    const binding = /^(\w+)=["']?([\w./-]+\.sh)["']?$/.exec(value);
    if (binding?.[1] && binding[2]) variables.set(binding[1], binding[2]);
    const call =
      /^(?:if\s+)?(?:!\s+)?(?:(?:bash|sh|source|\.)\s+)?["']?(?:\.\/)?([\w./-]+\.sh)["']?(?:\s|$|;)/.exec(
        value,
      );
    const script = call?.[1];
    if (!script) continue;
    if (tracked.has(script)) scripts.add(script);
    else if (tracked.has(`${dir}/${script}`)) scripts.add(`${dir}/${script}`);
  }
  return scripts;
}

export async function hookCommands(ev: EvidenceMap, includePush = false) {
  const tracked = new Set(ev.size_stats.files.map((f) => f.path));
  const result: string[] = [];
  let found = false;
  const stages = includePush ? ["pre-commit", "pre-push"] : ["pre-commit"];
  for (const path of LEFTHOOK_CONFIGS) {
    const raw = await ev.files.readText(path);
    if (!raw) continue;
    const config = yamlMapping(raw);
    for (const stage of stages) {
      const section = path.includes(`/${stage}.`) ? config : config?.[stage];
      if (!section || typeof section !== "object") continue;
      found = true;
      for (const field of ["commands", "jobs"]) {
        const entries = (section as Record<string, unknown>)[field];
        if (!entries || typeof entries !== "object") continue;
        for (const entry of Object.values(entries)) {
          if (typeof entry?.run === "string") result.push(...shellCommands(entry.run).commands);
        }
      }
    }
  }
  const pkg = ev.node_package.raw;
  for (const manager of [
    pkg?.["simple-git-hooks"],
    (pkg?.husky as Record<string, unknown> | undefined)?.hooks,
  ]) {
    for (const stage of stages) {
      const command = (manager as Record<string, unknown> | undefined)?.[stage];
      if (typeof command !== "string") continue;
      found = true;
      result.push(...shellCommands(command).commands);
    }
  }

  for (const path of paths) {
    if (!includePush && path.endsWith("pre-push")) continue;
    const raw = await ev.files.readText(path);
    if (!raw) continue;
    found = true;
    if (/\.ya?ml$/.test(path)) {
      result.push(...frameworkCommands(raw, stages));
      continue;
    }
    result.push(...shellCommands(raw).commands);
    for (const script of calledScripts(raw, path, tracked)) {
      const body = await ev.files.readText(script);
      if (body) result.push(...shellCommands(body).commands);
    }
  }
  return { found, commands: result };
}
