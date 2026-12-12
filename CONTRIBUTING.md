# Contributing to repofit

repofit is a CLI that measures how agent-friendly a repo is. This guide
focuses on the contributor-specific bits: how to author a probe, the
dogfood policy, and the submission flow.

For environment setup, the dev loop (`typecheck`, `lint`, `build`,
`test`), and commit conventions, see [`README.md`](README.md) and
[`CLAUDE.md`](CLAUDE.md). For architecture, see
[`docs/design/`](docs/design/) — start with
[`README.md`](docs/design/README.md).

## Setting up hooks

After `npm install`, wire the local hooks:

```bash
.githooks/install-hooks.sh
```

This installs `.githooks/pre-commit` (secret scan) and
`.githooks/commit-msg` (conventional-commit shape). Do not bypass with
`--no-verify`; fix the underlying issue.

## Adding a probe

Probes live one-per-file under `packages/corpus-default/src/probes/`.

1. `defineProbe({ ... })` with id, version, dimensions, tier, evidence,
   rationale, `detect`, `score`, and fixtures. See
   [`docs/design/probe-schema.md`](docs/design/probe-schema.md).
2. Add at least one fixture per branch of `detect`. Fixtures run as
   tests via the engine's fixture runner.
3. Register the probe in `packages/corpus-default/src/index.ts`.
4. If the probe introduces a new dimension, add it to
   `packages/corpus-default/src/dimensions/` and register it. See
   [`docs/design/dimensions.md`](docs/design/dimensions.md).

For how scores aggregate into dimensions and the report shape, see
[`docs/design/reports.md`](docs/design/reports.md). For how a project
pins corpora, gates, and ratchets, see
[`docs/design/config-and-baseline.md`](docs/design/config-and-baseline.md).

## Dogfood policy

The default gate compares static, derived and historical evidence. When an
Anthropic key is available, CI also runs the executed and reasoned tiers.
The ratchet compares probes scored in both scans, so newly measured evidence
does not automatically gate a change.

CI independently checks the fetched Git history using the checksum-pinned
[Gitleaks release](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1).
The local pre-commit hook scans staged changes when Gitleaks is installed.
For the same history scan as CI, install Gitleaks 8.30.1 and build repofit,
then run the following command.

```bash
node packages/engine/dist/cli/index.js check --include executed --probe secrets.scan-clean
```

This checks diffs reachable from local refs, including merge changes against
the first parent. A shallow clone limits coverage. Uncommitted files are
outside this check. Exit 42 from Gitleaks indicates findings. Other nonzero
codes indicate a scanner error. CI runs Gitleaks directly so either blocks
the build even with no baseline for this probe.

For a separate read-only check of the GitHub default branch, use a trusted
checkout with a scoped `GH_TOKEN` or `GITHUB_TOKEN` and run
`node packages/engine/dist/cli/index.js check --include executed --probe git.branch-protection`.
Missing access may produce an unavailable result.

The exact corpus pin and four project-specific overrides are in
[`repofit.config.json`](repofit.config.json). Changelog strategy, ADR presence,
mutation testing and pre-commit scanner configuration remain advisory here.
The repository keeps release notes under `docs/release/` and decisions under
`docs/adr/`.

## Submitting

1. Open a PR against `main`.
2. CI runs typecheck, lint, build, test, and the `repofit check`
   dogfood gate.
3. Address review with follow-up commits, not force-pushes.
