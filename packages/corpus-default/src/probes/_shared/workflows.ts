import type { EvidenceMap, Reading } from "@esbenwiberg/repofit/sdk";
import { parse } from "yaml";
import { ciProvider } from "./ci-provider.js";

type WorkflowEvidence = EvidenceMap["ci_workflows"];
type Commands = { commands: string[]; unknown: boolean };
type Step = { location: string; commands: string[]; action?: string };
type Summary = { steps: Step[]; unresolved?: string };
type Mapping = Record<string, unknown>;

function record(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function yamlMapping(raw: string): Mapping | undefined {
  try {
    const data: unknown = parse(raw, { maxAliasCount: 50, logLevel: "error" });
    if (record(data)) return data;
  } catch {
    // Invalid YAML cannot establish a configured step.
  }
  return undefined;
}

// Only examine command positions. Quoted output and shell comments are not invocations.
export function shellCommands(script: string): Commands {
  const commands: string[] = [];
  let unknown = false;
  for (const line of script.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const plain = line.replace(/"[^"]*"|'[^']*'|(^|\s)#.*$/g, " ").trim();
    if (!plain) continue;
    if (/\|\|\s*(?:true|:|echo\b|exit\s+0\b)/.test(plain)) continue;
    if (plain.includes("<<")) {
      unknown = true;
      break;
    }
    for (const segment of plain.split(/&&|;/)) {
      const command = segment
        .trim()
        .replace(/^(?:[\w]+=[^\s]*\s+)+/, "")
        .replace(/^(?:exec|if|then|run_step)\s+/, "")
        .replace(
          /^(?:npx(?:\s+-y)?|pnpm\s+exec|yarn\s+exec|bunx|uv\s+run|poetry\s+run|python3?\s+-m(?=\s+pytest\b))\s+/,
          "",
        );
      if (!command || /^(?:echo|printf|cat|log|test|export|read|exit|true|false)\b/.test(command))
        continue;
      if (
        /(?:^|\s)--(?:help|version)(?:\s|$)/.test(command) ||
        /^gitleaks\s+(?:version|help|completion)\b/.test(command)
      )
        continue;
      if (command.includes("|") && !/\|\|\s+exit\s+[1-9]\d*$/.test(command)) continue;
      if (
        /^(?:\.\/|\. |(?:bash|sh|node|make|just|task|python3?)\s+|\$|(?:npm\s+run|(?:yarn|pnpm|bun)(?:\s+run)?)\s+(?:ci|verify|checks?|validate)\b)/.test(
          command,
        )
      )
        unknown = true;
      commands.push(command);
    }
  }
  return { commands, unknown };
}

function enabled(node: Mapping): boolean {
  const allowed = node["continue-on-error"];
  if (allowed !== undefined && allowed !== false && allowed !== "false") return false;
  return !/^(?:false|0|\${{\s*(?:false|0)\s*}})$/i.test(String(node.if ?? "").trim());
}

function events(on: unknown): string[] {
  if (record(on)) return Object.keys(on);
  if (Array.isArray(on)) return on.filter((event): event is string => typeof event === "string");
  return typeof on === "string" ? [on] : [];
}

const summaries = new WeakMap<WorkflowEvidence, { ci: Summary; all: Summary }>();

export function workflowSteps(evidence: WorkflowEvidence, ciOnly = false): Summary {
  const cached = summaries.get(evidence);
  if (cached) return ciOnly ? cached.ci : cached.all;
  const workflows = new Map(evidence.workflows.map(({ path, raw }) => [path, yamlMapping(raw)]));
  const inspect = (ci: boolean) => {
    const summary: Summary = { steps: [] };
    const seen = new Set<string>();
    function visit(path: string, via?: string, depth = 0) {
      if (depth >= 10) {
        summary.unresolved ??= path;
        return;
      }
      if (seen.has(path)) return;
      seen.add(path);
      const workflow = workflows.get(path);
      const triggers = events(workflow?.on);
      if (
        !workflow ||
        !record(workflow.jobs) ||
        !triggers.length ||
        (via && !triggers.includes("workflow_call"))
      ) {
        summary.unresolved ??= path;
        return;
      }
      const relevant = triggers.filter(
        (t) =>
          t !== "workflow_call" &&
          (!ci || /^(push|pull_request|pull_request_target|merge_group)$/.test(t)),
      );
      if (!via && !relevant.length) {
        seen.delete(path);
        return;
      }
      for (const [jobId, job] of Object.entries(workflow.jobs)) {
        if (!record(job) || !enabled(job)) continue;
        const where = `${path} · ${jobId}`;
        if (typeof job.uses === "string") {
          if (job.uses.startsWith("./.github/workflows/"))
            visit(job.uses.slice(2), where, depth + 1);
          else summary.unresolved ??= where;
          continue;
        }
        if (!Array.isArray(job.steps)) {
          summary.unresolved ??= where;
          continue;
        }
        for (const [i, step] of job.steps.entries()) {
          if (!record(step) || !enabled(step)) continue;
          const location = `${where} · step ${i + 1} (${via ? `called by ${via}` : relevant.join(", ")})`;
          const action = typeof step.uses === "string" ? step.uses : undefined;
          const { commands, unknown } = shellCommands(typeof step.run === "string" ? step.run : "");
          if (unknown || action?.startsWith("./")) summary.unresolved ??= location;
          summary.steps.push({ location, commands, action });
        }
      }
    }
    for (const path of workflows.keys()) visit(path);
    return summary;
  };
  const result = { ci: inspect(true), all: inspect(false) };
  summaries.set(evidence, result);
  return ciOnly ? result.ci : result.all;
}

export function configuredStep(
  ev: EvidenceMap,
  commands: RegExp[],
  actions: RegExp[] = [],
  ciOnly = false,
): Reading {
  const { steps, unresolved } = workflowSteps(ev.ci_workflows, ciOnly);
  for (const step of steps) {
    if (
      step.commands.some((command) => commands.some((pattern) => pattern.test(command))) ||
      (step.action && actions.some((pattern) => pattern.test(step.action ?? "")))
    ) {
      return { kind: "predicate", value: true, detail: step.location };
    }
  }
  if (unresolved) return { kind: "na", reason: `unresolved workflow or command at ${unresolved}` };
  for (const file of ev.size_stats.files) {
    const provider = ciProvider(file.path);
    if (provider && (provider !== "GitHub Actions" || !ev.ci_workflows.present))
      return { kind: "na", reason: `cannot inspect ${provider} steps` };
  }
  return { kind: "predicate", value: false };
}

export function workflowFixture(step: string): string {
  return `on: push\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - ${step}`;
}
