#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { VERSION } from "../index.js";
import { isIncludeToken } from "../loader/config.js";
import { TIERS } from "../sdk/types.js";
import { errorMessage } from "../util/error-message.js";
import { analyze } from "./analyze.js";
import { apply } from "./apply.js";
import { check, type OutputMode } from "./check.js";
import { explain } from "./explain.js";
import { probeNew } from "./probe-new.js";
import { waiveAdd, waiveLs, waiveRm } from "./waive.js";

function parseInclude(value: string, previous: string[] = []): string[] {
  const tokens = value
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  for (const t of tokens) {
    if (!isIncludeToken(t)) {
      throw new Error(
        `--include: '${t}' is neither a tier (${TIERS.join(", ")}) nor a probe id such as agent.skill-evals-present`,
      );
    }
  }
  return [...previous, ...tokens];
}

const ROOT_HELP = `
Examples:
  repofit                                         run the default check
  repofit check --include executed,reasoned --html repofit-report.html
                                                  run the full scan and write an HTML report
  repofit check --accept                         accept current scores as the baseline
  repofit explain <id>                           inspect a probe or dimension
  repofit comments --base HEAD                     reject comments on changed JS/TS lines
  repofit help check                             show help for a specific command
`;

export function createProgram(): Command {
  const program = new Command();

  program
    .name("repofit")
    .description("Measure how agent-friendly your repo is.")
    .version(`repofit ${VERSION}`, "-v, --version")
    .helpCommand("help [command]", "Display help for a command.")
    .addHelpText("after", ROOT_HELP);

  program
    .command("check", { isDefault: true })
    .description("Run probes against the repo and emit a fitness score.")
    .option("--model <name>", "Judge model for reasoned checks.")
    .option(
      "--timing-samples <n>",
      "Measure latency 1, 3 or 5 times after warm-up (executed tier).",
      Number,
    )
    .option("--plan", "Print resolved toolchain commands without running probes.")
    .option("--diagnostics", "Include bounded, best-effort redacted command output in reports.")
    .option("--profile <name>", "Choose default or core. Core treats policy probes as advisory.")
    .option("--probe <id>", "Run a single probe by id (debugging the corpus).")
    .option("--cwd <path>", "Working directory.", process.cwd())
    .option("--init", "Write a starter repofit.config.json and exit.")
    .option("--accept", "Run probes and write repofit-baseline.json with the current scores.")
    .option("--dirty", "Allow --accept with a dirty git working tree.")
    .option("--json", "Emit the full report as JSON to stdout.")
    .option("--ci", "Emit a CI-friendly verdict line; respects GITHUB_ACTIONS env.")
    .option("--artifact <path>", "With --ci, also write the JSON report to this path.")
    .option("--html <path>", "Write a self-contained HTML report to this path.")
    .option("--sarif <path>", "Write a SARIF 2.1.0 report to this path (for GitHub code scanning).")
    .option(
      "--comment <path>",
      "Write a markdown PR-comment body to this path (verdict + score + dimension table + top regressions).",
    )
    .option(
      "--include <tier-or-probe>",
      "Opt-in tier (executed, reasoned) or opt-in probe id. Comma-separate or repeat to add multiple.",
      parseInclude,
      [] as string[],
    )
    .option("--no-cache", "Skip the persistent judge cache for reasoned-tier probes.")
    .option(
      "--judge-transport <mode>",
      "Force judge transport: 'api' (ANTHROPIC_API_KEY), 'openai' (OPENAI_API_KEY / OPENAI_BASE_URL), 'cli' (claude CLI), 'codex' (codex CLI). Default: auto.",
    )
    .option(
      "--reporter <name=path>",
      "Dispatch a custom reporter plugin (loaded from repofit.config.json#reporters.plugins) and write its output to the path. Repeat for multiple reporters.",
      (value: string, prev: string[] = []) => [...prev, value],
      [] as string[],
    )
    .action(
      async (opts: {
        probe?: string;
        cwd: string;
        init?: boolean;
        accept?: boolean;
        dirty?: boolean;
        json?: boolean;
        ci?: boolean;
        artifact?: string;
        html?: string;
        sarif?: string;
        comment?: string;
        include: string[];
        model?: string;
        profile?: "core" | "default";
        timingSamples?: number;
        plan?: boolean;
        diagnostics?: boolean;
        cache: boolean;
        judgeTransport?: string;
        reporter: string[];
      }) => {
        if (opts.json && opts.ci) {
          console.error("repofit: --json and --ci are mutually exclusive.");
          process.exit(2);
        }
        const validTransports = ["api", "openai", "cli", "codex"];
        if (opts.judgeTransport !== undefined && !validTransports.includes(opts.judgeTransport)) {
          console.error(
            `repofit: --judge-transport must be one of ${validTransports.map((t) => `'${t}'`).join(", ")} (got '${opts.judgeTransport}')`,
          );
          process.exit(2);
        }
        let output: OutputMode = "human";
        if (opts.json) output = "json";
        else if (opts.ci) output = "ci";
        try {
          if (opts.profile !== undefined && !["core", "default"].includes(opts.profile))
            throw new Error("--profile must be core or default");
          const exitCode = await check({
            profile: opts.profile,
            timingSamples: opts.timingSamples,
            plan: opts.plan,
            diagnostics: opts.diagnostics,
            cwd: opts.cwd,
            probe: opts.probe,
            init: opts.init,
            accept: opts.accept,
            dirty: opts.dirty,
            output,
            artifact: opts.artifact,
            html: opts.html,
            sarif: opts.sarif,
            comment: opts.comment,
            include: opts.include,
            noCache: opts.cache === false,
            model: opts.model,
            judgeTransport: opts.judgeTransport as "api" | "cli" | "openai" | "codex" | undefined,
            reporter: opts.reporter,
          });
          process.exit(exitCode);
        } catch (err) {
          console.error(`repofit: ${errorMessage(err)}`);
          process.exit(2);
        }
      },
    );

  program
    .command("analyze")
    .description(
      "Opt-in advisory policy, structural contradiction and verification readiness analysis.",
    )
    .option("--cwd <path>", "Repository directory.", process.cwd())
    .option(
      "--smoke",
      "Run a trusted finite smoke command and cleanup from .agent/verification.json in this checkout.",
    )
    .option("--judge", "Review bounded packets with the existing judge (may incur model cost).")
    .option(
      "--experiment",
      "Run trusted repository-authored valid/invalid policy experiments in disposable snapshots.",
    )
    .option("--rehash", "Reread file bytes instead of trusting unchanged metadata.")
    .option("--no-cache", "Rehash without saving the structural/judge cache.")
    .option("--judge-transport <mode>", "api, openai, cli or codex (only with --judge).")
    .option("--model <name>", "Judge model (only with --judge).")
    .action(
      async (opts: {
        cwd: string;
        smoke?: boolean;
        judge?: boolean;
        experiment?: boolean;
        rehash?: boolean;
        cache: boolean;
        judgeTransport?: string;
        model?: string;
      }) => {
        try {
          if (
            opts.judgeTransport &&
            !["api", "openai", "cli", "codex"].includes(opts.judgeTransport)
          )
            throw new Error("invalid --judge-transport");
          process.stdout.write(
            await analyze({
              ...opts,
              judgeTransport: opts.judgeTransport as "api" | "openai" | "cli" | "codex" | undefined,
            }),
          );
        } catch (err) {
          console.error(`repofit: ${errorMessage(err)}`);
          process.exitCode = 2;
        }
      },
    );

  program
    .command("comments [paths...]")
    .description("Enforce no comments in JS/TS files. Suggest what to replace each comment with.")
    .option("--cwd <path>", "Working directory inside the Git worktree.", process.cwd())
    .option("--focused", "Report only exact redundant edits and concrete policy candidates.")
    .option("--base <ref>", "Only check current lines added or changed since this Git commit.")
    .option("--write", "Remove only clearly redundant comments from the working tree.")
    .option("--json", "Emit recommendations and any exact removal edits as JSON.")
    .action(
      async (
        paths: string[],
        opts: { cwd: string; focused?: boolean; base?: string; write?: boolean; json?: boolean },
      ) => {
        try {
          const { comments } = await import("./comments.js");
          const { stdout, exitCode } = await comments({ ...opts, paths });
          process.stdout.write(stdout);
          process.exitCode = exitCode;
        } catch (err) {
          console.error(`repofit: ${errorMessage(err)}`);
          process.exitCode = 2;
        }
      },
    );

  program
    .command("guidance")
    .description("Show repository instruction discovery by client as JSON.")
    .option("--cwd <path>", "Repository root.", process.cwd())
    .option("--directory <path>", "Repository-relative directory.", ".")
    .action(async (opts: { cwd: string; directory: string }) => {
      const { agentConfigSubsystem } = await import("../evidence/subsystems/agent-config.js");
      const { traceGuidance } = await import("../evidence/subsystems/guidance-trace.js");
      console.log(
        JSON.stringify(
          traceGuidance(await agentConfigSubsystem.gather({ cwd: opts.cwd }), opts.directory),
          null,
          2,
        ),
      );
    });

  program
    .command("explain <id>")
    .option("--model <name>", "Judge model for --run.")
    .description("Show the rationale, scoring, and fixtures for a probe or dimension.")
    .option(
      "--run",
      "Also run the probe against the current repo and show the reading + score derivation.",
    )
    .option("--cwd <path>", "Working directory (only with --run).", process.cwd())
    .option("--no-cache", "Skip the persistent judge cache (only with --run, for reasoned probes).")
    .option(
      "--judge-transport <mode>",
      "Force judge transport: 'api', 'openai', 'cli', or 'codex' (only with --run, for reasoned probes).",
    )
    .action(
      async (
        id: string,
        opts: {
          model?: string;
          run?: boolean;
          cwd: string;
          cache: boolean;
          judgeTransport?: string;
        },
      ) => {
        const validTransports = ["api", "openai", "cli", "codex"];
        if (opts.judgeTransport !== undefined && !validTransports.includes(opts.judgeTransport)) {
          console.error(
            `repofit: --judge-transport must be one of ${validTransports.map((t) => `'${t}'`).join(", ")} (got '${opts.judgeTransport}')`,
          );
          process.exit(2);
        }
        try {
          const { stdout, exitCode } = await explain({
            id,
            run: opts.run,
            cwd: opts.cwd,
            noCache: opts.cache === false,
            model: opts.model,
            judgeTransport: opts.judgeTransport as "api" | "cli" | "openai" | "codex" | undefined,
          });
          process.stdout.write(stdout);
          process.exit(exitCode);
        } catch (err) {
          console.error(`repofit: ${errorMessage(err)}`);
          process.exit(2);
        }
      },
    );

  const probe = program.command("probe").description("Author probes for a custom corpus.");

  probe
    .command("new <id>")
    .description("Scaffold a new probe file (id format: 'category.what-it-checks').")
    .option("--kind <kind>", "Reading kind: predicate (default), count, or magnitude.", "predicate")
    .option("--dir <path>", "Directory to write the scaffold into. Defaults to ./probes.")
    .action(async (id: string, opts: { kind?: string; dir?: string }) => {
      try {
        const { stdout, exitCode } = await probeNew({ id, kind: opts.kind, dir: opts.dir });
        process.stdout.write(stdout);
        process.exit(exitCode);
      } catch (err) {
        console.error(`repofit: ${errorMessage(err)}`);
        process.exit(2);
      }
    });

  const waive = program
    .command("waive")
    .description("Manage waivers — suppress specific findings with a stated reason.");

  waive
    .command("add <probeId> <location>")
    .description("Add a waiver. `location` is the file path the probe flagged.")
    .requiredOption("--reason <text>", "Why this finding is waived (required).")
    .option("--expires <date>", "Optional ISO date (YYYY-MM-DD) after which the waiver is invalid.")
    .option("--cwd <path>", "Working directory (must contain repofit.config.json).", process.cwd())
    .action(
      async (
        probeId: string,
        location: string,
        opts: { reason: string; expires?: string; cwd: string },
      ) => {
        try {
          const { stdout, exitCode } = await waiveAdd({
            cwd: opts.cwd,
            probeId,
            location,
            reason: opts.reason,
            expires: opts.expires,
          });
          process.stdout.write(stdout);
          process.exit(exitCode);
        } catch (err) {
          console.error(`repofit: ${errorMessage(err)}`);
          process.exit(2);
        }
      },
    );

  waive
    .command("ls")
    .description("List configured waivers with their stable hashes.")
    .option("--cwd <path>", "Working directory (must contain repofit.config.json).", process.cwd())
    .action(async (opts: { cwd: string }) => {
      try {
        const { stdout, exitCode } = await waiveLs({ cwd: opts.cwd });
        process.stdout.write(stdout);
        process.exit(exitCode);
      } catch (err) {
        console.error(`repofit: ${errorMessage(err)}`);
        process.exit(2);
      }
    });

  waive
    .command("rm <hash>")
    .description("Remove a waiver by its hash (from `repofit waive ls`).")
    .option("--cwd <path>", "Working directory (must contain repofit.config.json).", process.cwd())
    .action(async (hash: string, opts: { cwd: string }) => {
      try {
        const { stdout, exitCode } = await waiveRm({ cwd: opts.cwd, hash });
        process.stdout.write(stdout);
        process.exit(exitCode);
      } catch (err) {
        console.error(`repofit: ${errorMessage(err)}`);
        process.exit(2);
      }
    });

  program
    .command("apply")
    .description("Plan or apply fixes for failing probes. Dry run by default.")
    .option("--probe <id>", "Apply only the fixer for this probe id.")
    .option("--cwd <path>", "Working directory.", process.cwd())
    .option("--write", "Actually write the changes. Without this, only print the plan.")
    .option(
      "--with-llm",
      "Use LLM-mode fixers when available (generate project-specific content via Claude).",
    )
    .option(
      "--llm-transport <mode>",
      "Force LLM transport: 'api' (ANTHROPIC_API_KEY) or 'cli' (claude CLI). Default: auto.",
    )
    .action(
      async (opts: {
        probe?: string;
        cwd: string;
        write?: boolean;
        withLlm?: boolean;
        llmTransport?: string;
      }) => {
        if (
          opts.llmTransport !== undefined &&
          opts.llmTransport !== "api" &&
          opts.llmTransport !== "cli"
        ) {
          console.error(
            `repofit: --llm-transport must be 'api' or 'cli' (got '${opts.llmTransport}')`,
          );
          process.exit(2);
        }
        try {
          const { stdout, exitCode } = await apply({
            cwd: opts.cwd,
            probeId: opts.probe,
            write: opts.write,
            withLlm: opts.withLlm,
            llmTransport: opts.llmTransport as "api" | "cli" | undefined,
          });
          process.stdout.write(stdout);
          process.exit(exitCode);
        } catch (err) {
          console.error(`repofit: ${errorMessage(err)}`);
          process.exit(2);
        }
      },
    );

  return program;
}

function isCliEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isCliEntry()) {
  await createProgram().parseAsync(process.argv);
}
