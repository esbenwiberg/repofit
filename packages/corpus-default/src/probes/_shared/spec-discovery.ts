import type { EvidenceMap } from "@esbenwiberg/repofit/sdk";

const SPEC =
  /^(?:(?:docs\/)?(?:specs?|\.specify|\.?features|rfcs|contracts|acceptance)\/.+\.(?:md|markdown|feature)|(?:.*\/)?(?:openapi|asyncapi)\.(?:json|ya?ml)|(?:.*\/)?[^/]+\.feature)$/i;
const DOCUMENT = /^(?:readme|contributing|(?:docs|issues|examples)\/[^/]+)\.(?:md|markdown)$/i;

// Only checked-in descriptions count. A blank issue template or external
// tracker link cannot establish that the project has acceptance criteria.
export async function discoverSpecs(ev: EvidenceMap) {
  const paths: string[] = [];
  for (const file of ev.size_stats.files) {
    if (file.generated) continue;
    if (SPEC.test(file.path)) paths.push(file.path);
    else if (DOCUMENT.test(file.path)) {
      const text = await ev.files.readText(file.path);
      if (
        text &&
        /(?:^#+\s+(?:acceptance criteria|expected behavio[u]?r|executable examples?)\b[^\n]*\n\s*\S|\bgiven\b.+\bwhen\b.+\bthen\b)/im.test(
          text,
        )
      )
        paths.push(file.path);
    }
  }
  return paths.sort();
}
