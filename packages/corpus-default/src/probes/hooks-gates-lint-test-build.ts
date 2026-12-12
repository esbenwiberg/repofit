import { defineProbe } from "@esbenwiberg/repofit/sdk";
import { hookCommands } from "./_shared/hooks.js";

const GATES = [
  {
    id: "lint",
    patterns: [
      /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?)?lint\b/i,
      /^biome\s+(?:check|lint)\b/i,
      /^eslint\b/i,
      /^ruff\s+check\b/i,
      /^flake8\b/i,
      /^pylint\b/i,
      /^golangci-lint\b/i,
      /^go\s+vet\b/i,
      /^cargo\s+clippy\b/i,
      /^rubocop\b/i,
      /^standardrb\b/i,
    ],
  },
  {
    id: "format",
    patterns: [
      /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?)?format\b/i,
      /^prettier\b/i,
      /^biome\s+format\b/i,
      /^ruff\s+format\b/i,
      /^black\b/i,
      /^gofmt\b/i,
      /^cargo\s+fmt\b/i,
      /^dotnet\s+format\b/i,
    ],
  },
  {
    id: "test",
    patterns: [
      /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?)?test\b/i,
      /^vitest\b/i,
      /^jest\b/i,
      /^pytest\b/i,
      /^go\s+test\b/i,
      /^cargo\s+test\b/i,
      /^mvn\s+(?:test|verify)\b/i,
      /^gradle\s+test\b/i,
      /^dotnet\s+test\b/i,
      /^rspec\b/i,
      /^minitest\b/i,
    ],
  },
  {
    id: "typecheck",
    patterns: [
      /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?)?typecheck\b/i,
      /^tsc\b/i,
      /^mypy\b/i,
      /^pyright\b/i,
    ],
  },
  {
    id: "build",
    patterns: [
      /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?)?build\b/i,
      /^go\s+build\b/i,
      /^cargo\s+build\b/i,
      /^mvn\s+(?:package|install)\b/i,
      /^gradle\s+build\b/i,
      /^dotnet\s+build\b/i,
    ],
  },
];

export default defineProbe({
  id: "hooks.gates-lint-test-build",
  version: "1.2.0",
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "derived",
  evidence: ["node_package", "files", "size_stats"],

  rationale: `
    Counts verification commands referenced by pre-commit and pre-push hooks, including their immediate helper scripts. Installation, conditional execution and exit handling still need verification.
  `,

  remediation:
    "Keep local checks fast and focused on changed code. Put slower checks in pre-push or CI and confirm they reject a failing change.",

  async detect(ev) {
    const { found, commands } = await hookCommands(ev, true);
    if (!found) return { kind: "na", reason: "no git hook found" };
    const gatesHit = GATES.filter((g) =>
      commands.some((command) => g.patterns.some((p) => p.test(command))),
    );
    return { kind: "count", value: gatesHit.length };
  },

  score: {
    kind: "count",
    direction: "positive",
    bands: [
      { upTo: 0, score: 0 },
      { upTo: 1, score: 30 },
      { upTo: 2, score: 60 },
      { upTo: 3, score: 80 },
      { score: 100 },
    ],
  },

  fixtures: [
    {
      name: "lefthook-pre-push",
      evidence: {
        files: { "lefthook.yml": "pre-push:\n  jobs:\n    - run: npm run lint && npm test\n" },
      },
      expect: { reading: { kind: "count", value: 2 }, score: 60 },
    },
    {
      name: "simple-git-hooks-package-config",
      evidence: {
        node_package: { present: true, raw: { "simple-git-hooks": { "pre-commit": "npm test" } } },
      },
      expect: { reading: { kind: "count", value: 1 }, score: 30 },
    },
    {
      name: "comment-and-echo-only",
      evidence: { files: { ".husky/pre-commit": "# npm run lint && npm test\necho typecheck\n" } },
      expect: { reading: { kind: "count", value: 0 }, score: 0 },
    },
    {
      name: "no-hook",
      evidence: {
        files: [],
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
      },
      expect: { reading: { kind: "na", reason: "no git hook found" }, score: null },
    },
    {
      name: "only-secrets",
      evidence: {
        files: { ".githooks/pre-commit": "gitleaks protect --staged\n" },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 50,
          totalFiles: 1,
          files: [{ path: ".githooks/pre-commit", bytes: 50, lines: 5, depth: 1 }],
        },
      },
      expect: { reading: { kind: "count", value: 0 }, score: 0 },
    },
    {
      name: "lint-test-typecheck",
      evidence: {
        files: {
          ".husky/pre-commit": "npm run lint && npm run typecheck && npm test\n",
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 50,
          totalFiles: 1,
          files: [{ path: ".husky/pre-commit", bytes: 50, lines: 5, depth: 1 }],
        },
      },
      expect: { reading: { kind: "count", value: 3 }, score: 80 },
    },
    {
      name: "all-gates-via-go-toolchain",
      evidence: {
        files: {
          ".githooks/pre-commit":
            "golangci-lint run && gofmt -l . && go test ./... && go build ./...\n",
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 80,
          totalFiles: 1,
          files: [{ path: ".githooks/pre-commit", bytes: 80, lines: 3, depth: 1 }],
        },
      },
      expect: { reading: { kind: "count", value: 4 }, score: 100 },
    },
    {
      name: "all-gates-via-cargo",
      evidence: {
        files: {
          ".githooks/pre-commit":
            "cargo clippy && cargo fmt --check && cargo test && cargo build\n",
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 80,
          totalFiles: 1,
          files: [{ path: ".githooks/pre-commit", bytes: 80, lines: 3, depth: 1 }],
        },
      },
      expect: { reading: { kind: "count", value: 4 }, score: 100 },
    },
    {
      name: "all-gates-via-sourced-helper",
      evidence: {
        files: {
          ".githooks/pre-commit": 'bash "$SCRIPT_DIR/lib/checks.sh"\n',
          ".githooks/lib/checks.sh":
            "npm run lint && npm run format:check && npm run typecheck && npm test && npm run build\n",
        },
        size_stats: {
          source: "git-ls-files",
          totalBytes: 200,
          totalFiles: 2,
          files: [
            { path: ".githooks/pre-commit", bytes: 50, lines: 5, depth: 1 },
            { path: ".githooks/lib/checks.sh", bytes: 150, lines: 10, depth: 2 },
          ],
        },
      },
      expect: { reading: { kind: "count", value: 5 }, score: 100 },
    },
  ],
});
