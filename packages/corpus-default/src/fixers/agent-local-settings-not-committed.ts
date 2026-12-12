import { readFile } from "node:fs/promises";
import path from "node:path";
import { defineFixer } from "@esbenwiberg/repofit/sdk";
import {
  LOCAL_SETTINGS_GITIGNORE_LINES,
  LOCAL_SETTINGS_PATTERNS,
} from "../probes/agent-local-settings-not-committed.js";

/**
 * Appends the harness local-settings paths to .gitignore. It does not
 * `git rm --cached` the tracked copies: removing tracked content is the
 * user's call, and the remediation text says how.
 */
export default defineFixer({
  probeId: "agent.local-settings-not-committed",
  mode: "static",
  describe: "ignore agent harness local settings files",
  async plan({ cwd, evidence }) {
    let existing = "";
    try {
      existing = await readFile(path.join(cwd, ".gitignore"), "utf8");
    } catch {
      existing = "";
    }
    const present = new Set(existing.split("\n").map((l) => l.trim()));
    const tracked = (
      evidence?.size_stats.trackedPaths ??
      evidence?.size_stats.files.map((f) => f.path) ??
      []
    ).filter((path) => LOCAL_SETTINGS_PATTERNS.some((re) => re.test(path)));
    const notes = tracked.map((path) => {
      const rule = LOCAL_SETTINGS_GITIGNORE_LINES.find(
        (line) => line.startsWith("**/") && path.includes(line.slice(3).replace(/\*$/, "")),
      );
      return `${JSON.stringify(path)} → ${rule}`;
    });
    notes.push(
      "Tracked files remain tracked. Review each path and remove it from the index manually if appropriate, then rerun the check.",
    );
    const entries = LOCAL_SETTINGS_GITIGNORE_LINES.filter((line) => !present.has(line));
    if (entries.every((line) => line.startsWith("#"))) return { actions: [], notes };
    return {
      notes,
      actions: [
        { kind: "append-lines", path: ".gitignore", lines: entries, createIfMissing: true },
      ],
    };
  },
});
