import { posix } from "node:path";
import type { FilesEvidence } from "@esbenwiberg/repofit/sdk";

export async function architectureRoutes(files: FilesEvidence) {
  const routes = new Set<string>();
  for (const index of [
    "AGENTS.md",
    "README.md",
    "docs/README.md",
    "docs/index.md",
    "docs/design/README.md",
    "docs/architecture/README.md",
  ]) {
    const text = await files.readText(index);
    if (!text) continue;
    for (const [, label, href] of text
      .slice(0, 32000)
      .matchAll(/\[([^\]\n]+)\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/gi)) {
      if (
        !href ||
        !/(?:architecture|design|invariant|boundar|system.map|overview|dependency.direction)/i.test(
          `${label} ${href}`,
        ) ||
        /^[a-z]+:|^\/|\\/i.test(href)
      )
        continue;
      const target = posix.normalize(posix.join(posix.dirname(index), href));
      if (!target.startsWith("../") && files.has(target)) routes.add(target);
    }
  }
  return [...routes];
}
