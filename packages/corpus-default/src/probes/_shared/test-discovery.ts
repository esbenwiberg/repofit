import type { FilesEvidence, SizeStatsFile } from "@esbenwiberg/repofit/sdk";
import { sampleSize } from "./sampling.js";

const SKIP =
  /(?:^|\/)(?:node_modules|dist|build|coverage|\.next|\.nuxt|out|target|bin|obj|\.?venv|vendor|__pycache__|__generated__|generated)\//i;
const SOURCE = /\.(?:[cm]?[jt]sx?|py|cs|go|rs|java|kt|rb)$/i;
const TEST =
  /(?:^|\/)(?:__tests__|tests?|specs?|e2e)\/|[._](?:test|spec)\.|(?:^|\/)test_[^/]+\.py$/i;
const CLASS_TEST = /(?:Tests?|Spec|IT)\.(?:cs|java|kt)$/;

export function isProjectSource(file: SizeStatsFile): boolean {
  return !file.generated && SOURCE.test(file.path) && !SKIP.test(file.path);
}

export function isTestFile(path: string): boolean {
  return (TEST.test(path) || CLASS_TEST.test(path)) && SOURCE.test(path) && !SKIP.test(path);
}

// Give each package a turn before taking a second example from any one.
// Within a package alternate contract/edge-case examples with other files.
export function spreadPaths(paths: string[]): string[] {
  const groups = new Map<string, string[]>();
  const risk =
    /(?:^|[./_-])(?:contract|cli|errors?|invalid|regression|integration|auth|permissions?|e2e)(?:[./_-]|$)/i;
  for (const path of [...paths].sort()) {
    const parts = path.split("/");
    const key =
      parts.length < 2
        ? "."
        : parts
            .slice(0, /^(packages|apps|libs|services|modules)$/.test(parts[0] ?? "") ? 2 : 1)
            .join("/");
    const group = groups.get(key) ?? [];
    group.push(path);
    groups.set(key, group);
  }
  function roundRobin(buckets: string[][]) {
    const out: string[] = [];
    for (let i = 0, active = buckets; active.length; i++) {
      for (const bucket of active) {
        const path = bucket[i];
        if (path) out.push(path);
      }
      active = active.filter((bucket) => bucket.length > i + 1);
    }
    return out;
  }
  return roundRobin(
    [...groups.values()].map((group) =>
      roundRobin([
        group.filter((path) => risk.test(path)),
        group.filter((path) => !risk.test(path)),
      ]),
    ),
  );
}

export function discoverTests(files: readonly SizeStatsFile[]) {
  return spreadPaths(
    files
      .filter(isProjectSource)
      .map((f) => f.path)
      .filter(isTestFile),
  );
}

export function excerpt(text: string, max: number) {
  const gap = "\n[...middle omitted...]\n";
  const half = Math.floor((max - gap.length) / 2);
  return text.length <= max ? text : text.slice(0, half) + gap + text.slice(-half);
}

export async function testExcerpts(files: FilesEvidence, paths: string[]) {
  const sampled: string[] = [];
  for (const path of paths) {
    if (sampled.length >= 6) break;
    const text = await files.readText(path);
    if (text) sampled.push(`# ${path}\n\n${excerpt(text, 2500)}`);
  }
  if (!sampled.length) return undefined;
  const coverage = `Sampled ${sampleSize(sampled.length, paths.length, "test file")}`;
  const input = [
    `${coverage}. Judge only visible excerpts. Do not infer absence from omitted content.`,
    ...sampled,
  ]
    .join("\n\n---\n\n")
    .slice(0, 18000);
  return { coverage, input };
}

// Give a behavior and a nearby assertion space before imports or setup.
// These lines are clues for review, not proof the test runs or passes.
export function testEvidenceLines(text: string) {
  const snippets: string[] = [];
  let title = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^(?:import\b|from\b|\/\/|\/\*|\*|#)/.test(line)) continue;
    if (
      /^(?:(?:it|test|scenario|context)(?:\.\w+)*\s*\(|(?:async\s+)?def test_|func Test|(?:[\w]+\s+)*(?:void|Task|fun|fn)\s+\w+\s*\()/.test(
        line,
      )
    ) {
      if (title) snippets.push(title);
      title = line.slice(0, 100);
    }
    const match =
      /\b(?:expect(?:\.\w+)?\s*\(|assert(?:\w+|\.\w+|_\w+!)?\s*(?:\(|\s+\S)|Assert\.\w+\s*\(|t\.(?:Error|Fatal)f?\s*\()/.exec(
        line,
      );
    if (!match) continue;
    const assertion = line.slice(match.index, match.index + 160);
    const pair =
      title && !title.includes(assertion) ? `${title}\n${assertion}` : title || assertion;
    return [pair, ...snippets.slice(0, 2)];
  }
  if (title) snippets.push(title);
  return snippets.slice(0, 3);
}
