// Judge the available tool and output clues without forwarding arbitrary
// command arguments, secret values or repository command output.
export function commandSignals(command: string) {
  const hints = command.match(
    /\b(?:npm|pnpm|yarn|bun|node|tsx|tsc|vite|next|biome|eslint|prettier|vitest|jest|mocha|playwright|pytest|mypy|pyright|ruff|go|dotnet|cargo|docker|compose|concurrently|npm-run-all|turbo|webpack|make)\b|--(?:silent|quiet|verbose|noEmit)\b|2?>\s*\/dev\/null/g,
  );
  return hints?.length ? [...new Set(hints)].join(" ") : "unrecognized command";
}
