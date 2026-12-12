import type { ToolchainCommand } from "./types.js";

export const testScripts = ["test:agent", "test:unit", "test:smoke", "test:fast", "test"] as const;
const BROWSER = /\b(playwright|cypress|testcafe|webdriver|selenium|detox|e2e)\b/i;
const RUNNER =
  /(?:^|[\s/])(?:jest|vitest|mocha|ava|tap|pytest|unittest|node\s+--test|(?:go|bun|dotnet|cargo|deno)\s+test)(?:\s|$)/i;

// Follow simple package-manager aliases and npm lifecycle hooks. This is a
// bounded heuristic, not shell evaluation or a guarantee of read-only behavior.
export function scriptBodies(scripts: Record<string, string>, name: string): string[] {
  const seen = new Set<string>();
  const bodies: string[] = [];
  function visit(key: string) {
    if (seen.has(key) || seen.size >= 32) return;
    seen.add(key);
    for (const script of [`pre${key}`, key, `post${key}`]) {
      const body = scripts[script];
      if (typeof body !== "string") continue;
      bodies.push(body);
      for (const match of body.matchAll(
        /\b(?:npm\s+run(?:-script)?|(?:pnpm|yarn|bun)(?:\s+run)?)\s+["']?([\w:.-]+)|\bnpm\s+(test)\b/g,
      )) {
        const target = match[1] ?? match[2];
        if (target) visit(target);
      }
    }
  }
  visit(name);
  return bodies;
}

export function inspectTestCommand(command: ToolchainCommand, scripts: Record<string, string>) {
  const [manager, subcommand, target] = command.argv;
  const name =
    manager && ["npm", "yarn", "pnpm", "bun"].includes(manager)
      ? subcommand === "run" || subcommand === "run-script"
        ? target
        : subcommand
      : undefined;
  const script = name && typeof scripts[name] === "string" ? name : undefined;
  const bodies = script ? scriptBodies(scripts, script) : [];
  const text = [command.argv.join(" "), ...bodies].join("\n");
  // Echoing the name of a runner alone is not evidence that it is invoked.
  const runnerInput = (script ? bodies.join("\n") : text).replace(
    /(?:^|[;&|\n])\s*(?:echo|printf)\b[^;&|\n]*/g,
    "",
  );
  const suite = BROWSER.test(text)
    ? "browser"
    : /no test specified/i.test(text)
      ? "placeholder"
      : RUNNER.test(runnerInput)
        ? "runner"
        : "unknown";
  return { script, suite };
}
