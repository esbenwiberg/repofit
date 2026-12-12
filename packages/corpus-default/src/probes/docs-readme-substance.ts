import { defineProbe } from "@esbenwiberg/repofit/sdk";

const TOPICS = [
  /^(?:install|setup|getting started|installation|instalación|instalação|インストール|安装|セットアップ)/i,
  /^(?:usage|quick ?start|examples?|brug|uso|utilisation|nutzung|使い方|使用)/i,
  /^(?:build|compil|byg|構築|ビルド|构建)/i,
  /^(?:test|verification|prüf|pruebas|テスト|测试)/i,
  /^(?:architecture|design|overview|arkitektur|arquitetura|arquitectura|概要|架构)/i,
  /^(?:contribut|bidrag|contribu|mitwirk|貢献|贡献)/i,
  /^(?:licen[cs]|lizenz|ライセンス|许可证)/i,
];

/** Ignore empty sections, heading-like code examples, comments and placeholders. */
function sections(raw: string) {
  const covered = new Set<RegExp>();
  let heading = "",
    fence = "";
  for (const line of raw.replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = "";
      continue;
    }
    const title = !fence && /^#{1,6}\s+(.+)$/.exec(line)?.[1];
    if (title) {
      heading = title;
      continue;
    }
    if (!/[\p{L}\d]/u.test(line) || /^\s*(?:#|TODO\b|TBD\b)/i.test(line)) continue;
    for (const pattern of TOPICS) if (pattern.test(heading)) covered.add(pattern);
  }
  return covered.size;
}

export default defineProbe({
  id: "docs.readme-substance",
  version: "1.1.0",
  dimensions: [{ id: "context", weight: 1 }],
  tier: "static",
  evidence: ["files"],

  rationale: `
    Look for content under common task headings in several languages.
    This is a coverage heuristic. Unrecognized headings may undercount coverage.
  `,
  remediation:
    "Show how to get started, a small example with its expected result and where to find verification steps. Use the language and section names your readers expect.",

  async detect(ev) {
    const raw = await ev.files.readText("README.md");
    if (raw === undefined) return { kind: "na", reason: "no README.md" };
    const count = sections(raw);
    return { kind: "count", value: count };
  },

  score: {
    kind: "count",
    direction: "positive",
    bands: [{ upTo: 1, score: 20 }, { upTo: 3, score: 50 }, { upTo: 5, score: 80 }, { score: 100 }],
  },

  fixtures: [
    {
      name: "localized-readme",
      evidence: {
        files: {
          "README.md":
            "## Installation\nnpm ci\n## Brug\nKør repofit.\n## Byg\nnpm run build\n## Test\nnpm test\n## Arkitektur\nEn CLI med plugins.\n## Bidrag\nÅbn en PR.\n## Licens\nMIT",
        },
      },
      expect: { reading: { kind: "count", value: 7 }, score: 100 },
    },
    {
      name: "ignore-fenced-headings-and-placeholders",
      evidence: {
        files: {
          "README.md": "```\n## Test\nnpm test\n```\n## Install\n<!-- TODO -->\n## License\nTBD.",
        },
      },
      expect: { reading: { kind: "count", value: 0 }, score: 20 },
    },
    {
      name: "no-readme",
      evidence: { files: [] },
      expect: { reading: { kind: "na", reason: "no README.md" }, score: null },
    },
    {
      name: "stub-readme",
      evidence: { files: { "README.md": "# my-project\n\nA cool thing.\n" } },
      expect: { reading: { kind: "count", value: 0 }, score: 20 },
    },
    {
      name: "empty-sections",
      evidence: {
        files: {
          "README.md":
            "# proj\n## Install\n## Usage\n## Build\n## Test\n## Architecture\n## Contributing\n## License\n",
        },
      },
      expect: { reading: { kind: "count", value: 0 }, score: 20 },
    },
  ],
});
