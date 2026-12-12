# Unreleased

- Add the opt-in `repofit comments` rule for JS/TS worktrees. Scan all supported
  source files or only lines added or edited since `--base <ref>`. Preview one
  replacement recommendation per comment: use a lint rule for a coding
  convention, enforce and test an invariant, refactor a workaround, or preserve
  rationale elsewhere. Consecutive standalone line comments are reported as
  one block, and policy proposals cite a matching call or import. `--write`
  removes only clearly redundant comments. Default fitness checks are unchanged.

## Engine and default corpus

- Review [the audit](../research/repofit-audit-2026-12.md) and [ratchet decision](../adr/0010-compare-matched-evidence.md) before upgrading. Keep the engine and corpus together because the new corpus imports new SDK helpers. The 84 probe IDs and score bands remain unchanged. The optional `core` profile makes 19 project conventions advisory.
- Compare polarity consistently in terminal, Markdown, HTML, SARIF, JSON and explain output. Inspect expired waivers, exact matched ranges, coverage, selected tiers and version drift. A configured pin mismatch stops a scan.
- Preview resolved commands with `check --plan`. Package-manager selection, browser detection, formatter defaults, stack applicability and test sampling changed. Explicit commands remain trusted. Use `--timing-samples 3` for repeat measurements and `--diagnostics` only for reports you can review locally.
- `guidance --directory packages/engine` shows estimated project instruction selection. The checks recognize more instruction formats, task paths and evidence of skill evaluation. Workflow checks read configured steps. They cannot establish a successful run or required merge status from YAML alone.
- `apply` previews exact patches and rechecks writes. Review generated instructions, project-specific formatting, preserved ignore exceptions and any tracked local settings that require manual index changes.
- `comments --focused` restricts review to narrow edits and policy candidates. Strict mode remains available by omitting the flag. Structural analysis includes coverage before the index and warns about incompatible snapshots for configured experiments.
- Architecture scanning resolves NodeNext relative import paths, skips type-only imports and excludes import-shaped example strings. A high count at a plugin registry or orchestration boundary merits review. Inspect actual changes and cycles before splitting a module.

## Optional behavioral evidence

`analyze --smoke` runs trusted commands in the current checkout. They inherit
the caller's environment and can write files. Use a disposable checkout.
With a valid `.agent/verification.json` descriptor, add this top-level field
and replace the feature ID, commands and expected output with local values.

```json
{
  "smoke": {
    "feature": "existing-feature-id",
    "command": ["node", "scripts/smoke.mjs"],
    "expectStdout": "smoke passed",
    "cleanup": ["node", "scripts/cleanup.mjs"]
  }
}
```

Both commands have a 15-second limit. Cleanup runs even when the expectation
fails. Inspect `readiness.observed` for exit status, substring match, duration
and cleanup. This advisory observation cannot establish every feature works.
The default analysis runs neither command. The report can contain source,
commands and policy experiment output. Keep it private.

## Validation scope

Six universal presence checks have no inapplicable path. These check
architecture documentation, changelog strategy, contributing guidance, README,
EditorConfig and gitignore coverage. Their absence is a measurable observation.
Use the core profile or project overrides when a convention is optional.
The remaining probes exercise unavailable evidence in fixtures.
Use the [offline calibration tool](../research/calibration.md) with maintained
task and reviewer data before proposing new bands.
