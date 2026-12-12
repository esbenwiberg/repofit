import { existsSync } from "node:fs";
import { join } from "node:path";
import { inspectTestCommand, scriptBodies, testScripts } from "../../sdk/script-inspection.js";
import type {
  DotnetProjectEvidence,
  GatherContext,
  GoModuleEvidence,
  NodePackageEvidence,
  PythonProjectEvidence,
  ToolchainCommand,
  ToolchainContext,
  ToolchainEvidence,
  ToolchainPhase,
  ToolchainStack,
} from "../../sdk/types.js";
import { dotnetProjectSubsystem } from "./dotnet-project.js";
import { goModuleSubsystem } from "./go-module.js";
import { nodePackageSubsystem } from "./node-package.js";
import { pythonProjectSubsystem } from "./python-project.js";

/**
 * Tie-breaker when multiple manifests are present and the detected stacks have
 * equal runnable command coverage.
 */
const STACK_PRECEDENCE: ToolchainStack[] = ["node", "python", "dotnet", "go"];

const PHASES: ToolchainPhase[] = ["build", "test", "lint", "typecheck", "format"];

type Notes = NonNullable<ToolchainEvidence["commandNotes"]>;
const secretsScripts = [
  "secrets",
  "secret:scan",
  "secrets:scan",
  "secrets:check",
  "secret-scan",
  "scan:secrets",
];

export const toolchainSubsystem = {
  async gather(ctx: GatherContext): Promise<ToolchainEvidence> {
    const [node, python, dotnet, go] = await Promise.all([
      nodePackageSubsystem.gather(ctx),
      pythonProjectSubsystem.gather(ctx),
      dotnetProjectSubsystem.gather(ctx),
      goModuleSubsystem.gather(ctx),
    ]);
    return resolve(ctx, { node, python, dotnet, go });
  },
};

export type ToolchainInputs = {
  node: NodePackageEvidence;
  python: PythonProjectEvidence;
  dotnet: DotnetProjectEvidence;
  go: GoModuleEvidence;
};

/**
 * Exported for testing. Given the four stack-evidence snapshots and a
 * gather context, produces the resolved toolchain evidence (stacks,
 * primary, per-phase commands).
 */
export function resolve(ctx: GatherContext, inputs: ToolchainInputs): ToolchainEvidence {
  const detectedStacks = detectStacks(inputs);
  const tcCtx: ToolchainContext = ctx.toolchain ?? {};
  const primary = pickPrimary(detectedStacks, tcCtx.primaryStack, inputs, ctx);
  const stacks = primary
    ? [primary, ...detectedStacks.filter((stack) => stack !== primary)]
    : detectedStacks;
  const commands: ToolchainEvidence["commands"] = {
    build: null,
    test: null,
    lint: null,
    typecheck: null,
    format: null,
  };
  const commandNotes: Notes = {};
  for (const phase of PHASES) {
    commands[phase] = resolvePhase(phase, primary, inputs, ctx, tcCtx, commandNotes);
  }
  // Secret scanning is independent of the primary build stack.
  const secrets = tcCtx.commands?.secrets;
  if (secrets?.length) commands.secrets = { source: "explicit", argv: secrets };
  else {
    const argv = nodeArgv("secrets", inputs.node, ctx.cwd, commandNotes);
    commands.secrets = argv ? { source: "node", argv } : null;
  }
  return { stacks, primary, commands, commandNotes };
}

function detectStacks(inputs: ToolchainInputs): ToolchainStack[] {
  const out: ToolchainStack[] = [];
  if (inputs.node.present) out.push("node");
  if (inputs.python.present) out.push("python");
  if (inputs.dotnet.present) out.push("dotnet");
  if (inputs.go.present) out.push("go");
  out.sort((a, b) => STACK_PRECEDENCE.indexOf(a) - STACK_PRECEDENCE.indexOf(b));
  return out;
}

function pickPrimary(
  stacks: ToolchainStack[],
  override: ToolchainStack | undefined,
  inputs: ToolchainInputs,
  ctx: GatherContext,
): ToolchainStack | null {
  if (override && stacks.includes(override)) return override;
  let best: ToolchainStack | null = null;
  let bestScore = -1;
  for (const stack of stacks) {
    const score = commandCoverage(stack, inputs, ctx);
    if (score > bestScore) {
      best = stack;
      bestScore = score;
    }
  }
  return best;
}

function commandCoverage(
  stack: ToolchainStack,
  inputs: ToolchainInputs,
  ctx: GatherContext,
): number {
  return PHASES.filter((phase) => defaultArgvFor(phase, stack, inputs, ctx) !== null).length;
}

function resolvePhase(
  phase: ToolchainPhase,
  primary: ToolchainStack | null,
  inputs: ToolchainInputs,
  ctx: GatherContext,
  tcCtx: ToolchainContext,
  notes: Notes,
): ToolchainCommand | null {
  const override = tcCtx.commands?.[phase];
  if (override && override.length > 0) {
    return { source: "explicit", argv: override };
  }
  if (!primary) return null;
  const argv = defaultArgvFor(phase, primary, inputs, ctx, notes);
  return argv ? { source: primary, argv } : null;
}

function defaultArgvFor(
  phase: ToolchainPhase,
  stack: ToolchainStack,
  inputs: ToolchainInputs,
  ctx: GatherContext,
  notes?: Notes,
): string[] | null {
  switch (stack) {
    case "node":
      return nodeArgv(phase, inputs.node, ctx.cwd, notes);
    case "python":
      return pythonArgv(phase, inputs.python);
    case "dotnet":
      return dotnetArgv(phase);
    case "go":
      return goArgv(phase, ctx.cwd);
  }
}

function packageManager(node: NodePackageEvidence, cwd: string): string | null {
  const declared = node.raw?.packageManager;
  if (typeof declared === "string" && declared.trim()) {
    return declared.trim().match(/^(npm|pnpm|yarn|bun)(?:@|$)/)?.[1] ?? null;
  }
  const locks = {
    npm: ["package-lock.json", "npm-shrinkwrap.json"],
    pnpm: ["pnpm-lock.yaml"],
    yarn: ["yarn.lock"],
    bun: ["bun.lock", "bun.lockb"],
  };
  const owners = Object.entries(locks).filter(([, files]) =>
    files.some((file) => existsSync(join(cwd, file))),
  );
  return owners.length > 1 ? null : (owners[0]?.[0] ?? "npm");
}

function nodeArgv(
  phase: ToolchainPhase | "secrets",
  node: NodePackageEvidence,
  cwd: string,
  notes: Notes = {},
): string[] | null {
  if (!node.present) return null;
  const hasScript = (name: string) =>
    typeof node.scripts[name] === "string" && node.scripts[name].trim().length > 0;
  const names =
    phase === "secrets"
      ? secretsScripts
      : phase === "test"
        ? testScripts
        : phase === "format"
          ? ["format:check"]
          : [phase];
  const candidates = names.filter(hasScript);
  if (!candidates.length) {
    if (phase === "format" && hasScript("format"))
      notes.format =
        "Skipped ambiguous format script. Declare a check-only format:check script or set toolchain.commands.format.";
    if (phase === "typecheck" && existsSync(join(cwd, "tsconfig.json"))) {
      const local = join(cwd, "node_modules", ".bin", "tsc");
      if (existsSync(local)) return [local, "--noEmit"];
      notes.typecheck =
        "No local tsc installed. Install project dependencies or set toolchain.commands.typecheck.";
    }
    return null;
  }
  const manager = packageManager(node, cwd);
  if (!manager) {
    notes[phase] =
      "Ambiguous or unsupported package manager. Declare packageManager or set toolchain.commands." +
      phase +
      ".";
    return null;
  }
  for (const name of candidates) {
    const argv =
      manager === "npm"
        ? name === "test"
          ? ["npm", "test", "--silent"]
          : ["npm", "run", name, "--silent"]
        : [manager, "run", name];
    if (phase === "test") {
      const { suite } = inspectTestCommand({ source: "node", argv }, node.scripts);
      if (suite === "browser" || suite === "placeholder") {
        notes.test = [notes.test, `Skipped ${name} (${suite}).`].filter(Boolean).join(" ");
        continue;
      }
      if (suite === "unknown")
        notes.test = [
          notes.test,
          `Cannot infer suite from ${name}. Review the script before execution.`,
        ]
          .filter(Boolean)
          .join(" ");
    }
    if (
      (phase === "format" || phase === "lint") &&
      scriptBodies(node.scripts, name).some((body) =>
        /(?:^|\s)(?:--(?:write|fix|apply|unsafe-write)|-w)(?:\s|=|$)|\b(?:npm|pnpm|bun|yarn)\s+(?:run\s+)?format(?:\s|$)/.test(
          body,
        ),
      )
    ) {
      notes[phase] =
        "Skipped " +
        name +
        " because it appears to write files. Set a check-only toolchain.commands." +
        phase +
        ".";
      return null;
    }
    return argv;
  }
  return null;
}

function pythonArgv(phase: ToolchainPhase, python: PythonProjectEvidence): string[] | null {
  const tools = python.pyproject?.tools ?? [];
  const toolHints = python.pyproject?.toolHints ?? [];
  const requirementHints = python.requirementsToolHints ?? [];
  const configFiles = python.configFiles ?? [];
  const hasTool = (name: string) =>
    tools.includes(name) || toolHints.includes(name) || requirementHints.includes(name);
  const hasConfig = (pattern: RegExp) => configFiles.some((path) => pattern.test(path));

  if (phase === "build") {
    return python.pyproject?.hasBuildSystem ? ["python", "-m", "build"] : null;
  }
  if (phase === "test") {
    if (hasTool("tox") || hasConfig(/(?:^|\/)tox\.ini$/i)) return ["tox"];
    if (
      hasTool("pytest") ||
      hasConfig(/(?:^|\/)(?:pytest\.ini|conftest\.py)$/i) ||
      hasConfig(/(?:^|\/)pyproject\.toml$/i)
    ) {
      return ["pytest"];
    }
    // Be conservative — only suggest pytest if it is actually configured.
    return null;
  }
  if (phase === "lint") {
    const hasRuff = hasTool("ruff");
    const hasFlake8 = hasTool("flake8");
    const hasPylint = hasTool("pylint");
    const hasRuffConfig = hasConfig(/(?:^|\/)(?:ruff\.toml|\.ruff\.toml)$/i);
    const hasFlake8Config = hasConfig(/(?:^|\/)\.flake8$/i);
    const hasPylintConfig = hasConfig(/(?:^|\/)(?:\.pylintrc|pylintrc)$/i);
    // Multiple linters configured → ambiguous, defer to explicit config.
    const ruff = hasRuff || hasRuffConfig;
    const flake8 = hasFlake8 || hasFlake8Config;
    const pylint = hasPylint || hasPylintConfig;
    const count = [ruff, flake8, pylint].filter(Boolean).length;
    if (count > 1) return null;
    if (ruff) return ["ruff", "check", "."];
    if (flake8) return ["flake8", "."];
    if (pylint) return ["pylint", "."];
    return null;
  }
  if (phase === "format") {
    if (hasTool("ruff") || hasConfig(/(?:^|\/)(?:ruff\.toml|\.ruff\.toml)$/i)) {
      return ["ruff", "format", "--check", "."];
    }
    if (hasTool("black")) return ["black", "--check", "."];
    if (hasTool("autopep8")) return ["autopep8", "--check", "--recursive", "."];
    if (hasTool("yapf")) return ["yapf", "--diff", "--recursive", "."];
    if (hasTool("isort")) return ["isort", "--check-only", "."];
    return null;
  }
  if (phase === "typecheck") {
    if (hasTool("mypy") || hasConfig(/(?:^|\/)(?:mypy\.ini|\.mypy\.ini)$/i)) return ["mypy", "."];
    if (hasTool("pyright") || hasConfig(/(?:^|\/)pyrightconfig\.json$/i)) return ["pyright"];
    return null;
  }
  return null;
}

function dotnetArgv(phase: ToolchainPhase): string[] | null {
  // dotnet SDK ships build/test/format — they always work if a .sln/.csproj exists.
  if (phase === "build") return ["dotnet", "build", "--nologo"];
  if (phase === "test") return ["dotnet", "test", "--nologo"];
  if (phase === "lint") return ["dotnet", "format", "--verify-no-changes"];
  // typecheck is built into build; format overlaps with lint above.
  return null;
}

function goArgv(phase: ToolchainPhase, cwd: string): string[] | null {
  if (phase === "build") return ["go", "build", "./..."];
  if (phase === "test") return ["go", "test", "./..."];
  if (phase === "lint") {
    if (
      existsSync(join(cwd, ".golangci.yml")) ||
      existsSync(join(cwd, ".golangci.yaml")) ||
      existsSync(join(cwd, ".golangci.toml"))
    ) {
      return ["golangci-lint", "run"];
    }
    return ["go", "vet", "./..."];
  }
  if (phase === "format") return ["gofmt", "-l", "."];
  // typecheck is built into build.
  return null;
}
