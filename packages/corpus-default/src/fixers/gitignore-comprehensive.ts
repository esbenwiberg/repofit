import { readFile } from "node:fs/promises";
import path from "node:path";
import { defineFixer } from "@esbenwiberg/repofit/sdk";
import ignore from "ignore";
import { missingCategories } from "../probes/_shared/gitignore.js";

export default defineFixer({
  probeId: "gitignore.comprehensive",
  mode: "static",
  describe: "add applicable missing local-file patterns to .gitignore",
  async plan({ cwd, evidence }) {
    let existing = "";
    try {
      existing = await readFile(path.join(cwd, ".gitignore"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const paths = evidence?.size_stats.files.map((f) => f.path) ?? [];
    if (evidence?.node_package.present) paths.push("package.json");
    const current = ignore().add(existing);
    const { missing } = missingCategories(paths, (sample) => current.ignores(sample));
    const lines: string[] = [];
    const notes: string[] = [];
    const exceptions = existing
      .split(/\r?\n/)
      .filter((line) => line.startsWith("!"))
      .map((line) => line.slice(1).replace(/^\//, ""));
    const preview = () => `${existing}\n${lines.join("\n")}`;
    for (const category of missing) {
      for (const { sample, pattern } of category.rules) {
        if (current.ignores(sample)) continue;
        const proposed = ignore().add(pattern);
        // An appended directory rule could make a previously unignored child unreachable.
        if (
          exceptions.some((exception) => {
            const candidate = exception.replace(/[*?]/g, "x");
            return (
              candidate &&
              (proposed.ignores(candidate) ||
                ignore().add(exception).ignores(sample) ||
                (pattern.endsWith("/") && /[*?[]/.test(exception) && !exception.includes("/")))
            );
          })
        ) {
          notes.push(`Preserved existing exceptions. Review ${pattern} manually.`);
          continue;
        }
        if (paths.some((p) => proposed.ignores(p) && !current.ignores(p))) {
          notes.push(`Review ${pattern} manually. It matches repository files.`);
          continue;
        }
        lines.push(pattern);
        if (!ignore().add(preview()).ignores(sample)) {
          lines.pop();
          notes.push(`Kept the existing exception for ${sample}.`);
          continue;
        }
        notes.push(`Verified ${sample} against the proposed patterns.`);
        if (!category.all) break;
      }
    }
    if (!lines.length) return null;
    notes.push("Review tracked files separately. Ignore rules leave the index unchanged.");
    return {
      actions: [{ kind: "append-lines", path: ".gitignore", lines, createIfMissing: true }],
      notes,
    };
  },
});
