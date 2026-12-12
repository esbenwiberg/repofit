import { defineProbe } from "@esbenwiberg/repofit/sdk";

import { inspectLocks } from "./_shared/lockfiles.js";

export default defineProbe({
  id: "deps.lockfile-present",
  version: "1.1.0",
  dimensions: [{ id: "safety", weight: 1 }],
  tier: "static",
  evidence: ["node_package", "files", "size_stats"],

  rationale: `
    Checks for lockfiles alongside dependency manifests, allowing declared Node, Cargo and uv workspace members to share a lock. A Go checksum file verifies downloaded modules and can be absent when only local modules are required. Presence alone does not establish freshness or reproducibility.
  `,

  remediation:
    "Commit each project’s generated dependency lock. Use the existing package manager for Node. Python accepts pylock.toml, named pylock files and tool-specific locks such as uv.lock. For Go, run `go mod tidy` and review go.mod and any generated go.sum. Check in Cargo.lock, Gemfile.lock or packages.lock.json where applicable. Verify a clean install in CI.",

  async detect(ev) {
    const { checked, missing, manifests } = await inspectLocks(ev);
    if (!checked)
      return {
        kind: "na",
        reason: manifests
          ? "no dependencies requiring a lock or checksum file"
          : "no recognised dependency manifest",
      };
    if (missing.length)
      return {
        kind: "predicate",
        value: false,
        detail: `Missing lock or checksum file for ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? " and more" : ""}`,
      };
    return { kind: "predicate", value: true };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    ...["pylock.toml", "pylock.ci.toml"].map((lock) => ({
      name: lock,
      evidence: { size_stats: { files: [{ path: "pyproject.toml" }, { path: lock }] } },
      expect: { reading: { kind: "predicate" as const, value: true }, score: 100 },
    })),
    ...[
      "module example.com/simple",
      "module example.com/simple\nrequire (\n example.com/core v1.0.0\n)\nreplace example.com/core => ../core",
    ].map((raw, i) => ({
      name: i ? "local-go-module" : "no-go-dependencies",
      evidence: { size_stats: { files: [{ path: "go.mod" }] }, files: { "go.mod": raw } },
      expect: {
        reading: {
          kind: "na" as const,
          reason: "no dependencies requiring a lock or checksum file",
        },
        score: null,
      },
    })),
    {
      name: "independent-siblings",
      evidence: {
        size_stats: {
          files: ["a/pyproject.toml", "b/pyproject.toml", "a/uv.lock"].map((path) => ({ path })),
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail: "Missing lock or checksum file for b/pyproject.toml",
        },
        score: 0,
      },
    },
    {
      name: "shared-cargo-workspace",
      evidence: {
        size_stats: {
          files: ["Cargo.toml", "Cargo.lock", "crates/a/Cargo.toml"].map((path) => ({ path })),
        },
        files: { "Cargo.toml": '[workspace]\nmembers=["crates/*"]' },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },

    {
      name: "no-manifest",
      evidence: {
        node_package: { present: false },
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
        files: [],
      },
      expect: { reading: { kind: "na", reason: "no recognised dependency manifest" }, score: null },
    },
    {
      name: "node-with-lockfile",
      evidence: {
        node_package: { present: true },
        files: ["package-lock.json"],
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "node-no-lockfile",
      evidence: {
        node_package: { present: true },
        files: [],
        size_stats: { files: [], totalBytes: 0, totalFiles: 0, source: "git-ls-files" },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail: "Missing lock or checksum file for package.json",
        },
        score: 0,
      },
    },
    {
      name: "go-with-sum",
      evidence: {
        node_package: { present: false },
        files: [],
        size_stats: {
          source: "git-ls-files",
          totalBytes: 200,
          totalFiles: 2,
          files: [
            { path: "go.mod", bytes: 100, lines: 5, depth: 0 },
            { path: "go.sum", bytes: 100, lines: 5, depth: 0 },
          ],
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "rust-no-cargo-lock",
      evidence: {
        node_package: { present: false },
        files: [],
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "Cargo.toml", bytes: 100, lines: 5, depth: 0 }],
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail: "Missing lock or checksum file for Cargo.toml",
        },
        score: 0,
      },
    },
    {
      name: "dotnet-with-packages-lock",
      evidence: {
        node_package: { present: false },
        files: [],
        size_stats: {
          source: "git-ls-files",
          totalBytes: 200,
          totalFiles: 2,
          files: [
            { path: "src/App.csproj", bytes: 100, lines: 5, depth: 1 },
            { path: "src/packages.lock.json", bytes: 100, lines: 5, depth: 1 },
          ],
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "python-pipfile-no-lock",
      evidence: {
        node_package: { present: false },
        files: [],
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "Pipfile", bytes: 100, lines: 5, depth: 0 }],
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail: "Missing lock or checksum file for Pipfile",
        },
        score: 0,
      },
    },
    {
      name: "ruby-with-gemfile-lock",
      evidence: {
        node_package: { present: false },
        files: [],
        size_stats: {
          source: "git-ls-files",
          totalBytes: 200,
          totalFiles: 2,
          files: [
            { path: "Gemfile", bytes: 100, lines: 5, depth: 0 },
            { path: "Gemfile.lock", bytes: 100, lines: 5, depth: 0 },
          ],
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "node-locked-but-go-unlocked",
      evidence: {
        node_package: { present: true },
        files: ["package-lock.json"],
        size_stats: {
          source: "git-ls-files",
          totalBytes: 100,
          totalFiles: 1,
          files: [{ path: "go.mod", bytes: 100, lines: 5, depth: 0 }],
        },
      },
      expect: {
        reading: {
          kind: "predicate",
          value: false,
          detail: "Missing lock or checksum file for go.mod",
        },
        score: 0,
      },
    },
  ],
});
