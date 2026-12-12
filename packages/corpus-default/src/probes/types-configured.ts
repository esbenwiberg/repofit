import { defineProbe } from "@esbenwiberg/repofit/sdk";

export default defineProbe({
  id: "types.configured",
  version: "2.1.0",
  dimensions: [{ id: "feedback", weight: 1 }],
  tier: "static",
  evidence: ["toolchain", "files", "node_package"],

  rationale: `
    Type checking is a fast, structural feedback loop — an agent that can
    run a typechecker catches whole categories of mistakes before tests
    even run. .NET and Go bake typechecking into the build, so detecting
    a build/test toolchain there is enough. For Node and Python we look
    for an explicit type-checker (\`tsc --noEmit\` / a 'typecheck' script,
    or \`mypy\` configured in pyproject).
  `,

  remediation:
    "Use the package's existing toolchain. TypeScript projects can declare TypeScript and a strict tsconfig.json with a tsc --noEmit script. Python projects can configure mypy or pyright. Go and .NET check types at build time. Set toolchain.commands.typecheck for a custom checker.",

  async detect(ev) {
    const tc = ev.toolchain;
    if (!tc.primary && !tc.commands.typecheck)
      return { kind: "na", reason: "no supported primary stack or explicit typecheck command" };
    // dotnet and go bake typechecking into `dotnet build` / `go build`.
    if (tc.primary === "dotnet" || tc.primary === "go") {
      return { kind: "predicate", value: true };
    }
    // node and python need an explicit type-checker.
    if (
      tc.primary === "node" &&
      ev.files.has("tsconfig.json") &&
      (ev.node_package.dependencies.typescript || ev.node_package.devDependencies.typescript)
    ) {
      return { kind: "predicate", value: true };
    }
    if (tc.commands.typecheck) {
      return { kind: "predicate", value: true };
    }
    return { kind: "predicate", value: false };
  },

  score: { kind: "predicate", direction: "positive" },

  fixtures: [
    {
      name: "typescript-declared-before-install",
      evidence: {
        toolchain: { primary: "node" },
        files: ["tsconfig.json"],
        node_package: { present: true, devDependencies: { typescript: "^5" } },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "node-with-typecheck-command",
      evidence: {
        toolchain: {
          stacks: ["node"],
          primary: "node",
          commands: {
            typecheck: { source: "node", argv: ["npm", "run", "typecheck", "--silent"] },
          },
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "node-without-typecheck",
      evidence: { toolchain: { stacks: ["node"], primary: "node", commands: {} } },
      expect: { reading: { kind: "predicate", value: false }, score: 0 },
    },
    {
      name: "python-with-mypy",
      evidence: {
        toolchain: {
          stacks: ["python"],
          primary: "python",
          commands: { typecheck: { source: "python", argv: ["mypy", "."] } },
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "dotnet-always-typed",
      evidence: { toolchain: { stacks: ["dotnet"], primary: "dotnet", commands: {} } },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "go-always-typed",
      evidence: { toolchain: { stacks: ["go"], primary: "go", commands: {} } },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "explicit-typecheck-without-detected-stack",
      evidence: {
        toolchain: {
          primary: null,
          commands: { typecheck: { source: "explicit", argv: ["checker"] } },
        },
      },
      expect: { reading: { kind: "predicate", value: true }, score: 100 },
    },
    {
      name: "no-stack",
      evidence: { toolchain: { primary: null } },
      expect: {
        reading: { kind: "na", reason: "no supported primary stack or explicit typecheck command" },
        score: null,
      },
    },
  ],
});
