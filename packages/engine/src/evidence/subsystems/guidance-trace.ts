import { posix } from "node:path";
import type { AgentConfigEvidence, GuidanceFile } from "../../sdk/types.js";
import { geminiNames } from "./agent-config.js";

type Entry = {
  path: string;
  status: "selected" | "ignored" | "truncated" | "conditional";
  bytes: number;
  reason: string;
};
type Client = { client: string; entries: Entry[]; notes: string[] };

const projectBudget = 32 * 1024;

/** Startup candidates from the project tree. User settings, access and enabled clients are unknown. */
export function traceGuidance(agent: AgentConfigEvidence, directory = ".") {
  const dir = directory.replaceAll("\\", "/");
  if (dir.startsWith("/") || /^[A-Za-z]:/.test(dir) || dir.split("/").includes("..")) {
    throw new Error("Guidance directory must be relative to the project root");
  }
  const prefixes = [""];
  for (const part of dir.split("/")) {
    if (part && part !== ".") prefixes.push(`${prefixes.at(-1)}${part}/`);
  }
  const files = new Map<string, GuidanceFile & { blank?: boolean }>(
    [...agent.guidance, ...agent.instructionFiles].map((f) => [f.path, f]),
  );
  const clients: Client[] = [];
  const client = (name: string, ...notes: string[]): Client => {
    const row: Client = { client: name, entries: [], notes };
    clients.push(row);
    return row;
  };
  function add(row: Client, path: string, reason: string, status: Entry["status"] = "selected") {
    const file = files.get(path);
    if (!file) return;
    row.entries.push(
      file.bytes && !file.blank
        ? { path, bytes: file.bytes, status, reason }
        : { path, bytes: file.bytes, status: "ignored", reason: "Empty or unreadable" },
    );
  }

  const codex = client(
    "codex",
    "Assumes default project filenames and a 32 KiB project budget. Global files and user overrides are unknown.",
  );
  let remaining = projectBudget;
  for (const prefix of prefixes) {
    let choice: string | undefined;
    for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
      const path = prefix + name;
      const file = files.get(path);
      if (!file?.bytes || file.blank) add(codex, path, "");
      else if (choice) add(codex, path, `Shadowed by ${choice}`, "ignored");
      else {
        choice = path;
        if (remaining === 0) add(codex, path, "Project budget exhausted", "ignored");
        else if (remaining < file.bytes)
          add(
            codex,
            path,
            `Only ${remaining} bytes fit in the default project budget`,
            "truncated",
          );
        else add(codex, path, "First non-empty project file in this directory");
        remaining = Math.max(0, remaining - file.bytes);
      }
    }
  }

  const claude = client(
    "claude",
    "Assumes direct AGENTS.md support and default project settings. Local CLAUDE.local.md files, user settings, conditional rules and imports can change the result.",
  );
  const claudeNames = ["CLAUDE.md", ".claude/CLAUDE.md"];
  const native = prefixes.some((prefix) => claudeNames.some((name) => files.has(prefix + name)));
  for (const prefix of prefixes) {
    for (const name of claudeNames) add(claude, prefix + name, "Project instructions");
    for (const name of ["AGENTS.md", ".claude/AGENTS.md"]) {
      add(
        claude,
        prefix + name,
        native
          ? "CLAUDE.md takes precedence unless explicitly imported"
          : "Default AGENTS.md fallback",
        native ? "ignored" : "selected",
      );
    }
  }
  // An import of an otherwise shadowed file makes it available again.
  const instructions = new Map(agent.instructionFiles.map((f) => [f.path, f]));
  const selected = new Set(
    claude.entries.filter((e) => e.status === "selected").map((e) => e.path),
  );
  for (const path of selected) {
    for (const ref of instructions.get(path)?.includes ?? []) {
      if (ref.startsWith("/")) continue;
      const target = posix.join(posix.dirname(path), ref);
      if (target.startsWith("../") || selected.has(target)) continue;
      if (!files.has(target)) {
        claude.notes.push(`Untraced import in ${path}: ${ref}`);
        continue;
      }
      const entry = claude.entries.find((e) => e.path === target);
      if (entry?.bytes === 0) continue;
      if (entry) {
        entry.status = "selected";
        entry.reason = `Imported by ${path}`;
      } else add(claude, target, `Imported by ${path}`);
      selected.add(target);
    }
  }

  const gemini = client(
    "gemini",
    "Shows ancestor context files. On-demand discovery, imports and user configuration are unknown.",
  );
  const settings = agent.harnessConfig.find((h) => h.path === ".gemini/settings.json");
  const names = geminiNames(settings?.json);
  if (settings?.parseError)
    gemini.notes.push("Unable to parse .gemini/settings.json, assuming defaults.");
  for (const prefix of prefixes) {
    for (const name of names.length ? new Set(names) : ["GEMINI.md"]) {
      add(
        gemini,
        prefix + name,
        names.length ? "Project context.fileName" : "Default context filename",
      );
    }
  }
  const copilot = client("copilot", "Supported files depend on the IDE, agent or review surface.");
  const cursor = client("cursor", "Rule filters and user settings determine activation.");
  const antigravity = client("antigravity", "Workspace rules may be conditional.");
  for (const path of files.keys()) {
    if (
      /^\.github\/(?:copilot-instructions\.md|instructions\/.*\.md)$/.test(path) ||
      prefixes.some(
        (prefix) =>
          ["AGENTS.md", "CLAUDE.md", "GEMINI.md"].includes(path.slice(prefix.length)) &&
          path.startsWith(prefix),
      )
    ) {
      add(copilot, path, "Check support on the target surface", "conditional");
    }
    if (/^\.cursor(?:rules|\/rules\/.*\.mdc?)$/.test(path))
      add(cursor, path, "Cursor project rule", "conditional");
    if (path.startsWith(".agents/rules/"))
      add(antigravity, path, "Antigravity workspace rule", "conditional");
    if (prefixes.some((prefix) => path.startsWith(`${prefix}.claude/rules/`)))
      add(claude, path, "Claude project rule", "conditional");
  }
  return { directory: posix.normalize(dir || "."), clients };
}
