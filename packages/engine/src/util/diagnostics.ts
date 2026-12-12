import type { CommandExecution } from "../sdk/types.js";

export function redact(value: string): string {
  return value
    .replace(/(https?:\/\/)[^\s/]+@/gi, "$1[redacted]@")
    .replace(
      /((?:authorization|password|token|secret|api[_-]?key)\s*[:=]\s*(?:bearer\s+)?)[^\s,]+/gi,
      "$1[redacted]",
    )
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{10,}/g, "[redacted]");
}
export function displayArgs(argv: string[]) {
  return argv.map((arg, i) =>
    i > 0 && /(?:password|token|secret|api[_-]?key|authorization)$/i.test(argv[i - 1] ?? "")
      ? "[redacted]"
      : redact(arg),
  );
}
export function displayExecution(record: CommandExecution, diagnostics = false): CommandExecution {
  return {
    ...record,
    argv: displayArgs(record.argv),
    stdout: diagnostics ? redact(record.stdout).slice(-4096) : "",
    stderr: diagnostics ? redact(record.stderr).slice(-4096) : "",
    diagnosticsTruncated:
      record.diagnosticsTruncated ||
      [record.stdout, record.stderr].some((s) => s.length > (diagnostics ? 4096 : 0)),
  };
}
