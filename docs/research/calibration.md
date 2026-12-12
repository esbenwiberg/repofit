# Offline recommendation calibration

Use this companion to the [audit](repofit-audit-2026-12.md) with observations you collected separately. Run it on Node 22+ with a local JSON file. It writes JSON to stdout and never runs tasks, contacts a model, changes scores or accepts a baseline.

```sh
node scripts/calibrate.mjs observations.json > development.json
node scripts/calibrate.mjs observations.json holdout > validation.json
node --test scripts/calibrate.test.mjs
```

Assign whole repositories to a split before collecting observations. Reserve holdout results until you freeze the proposed changes. Use stable anonymized IDs, one per project across all revisions and forks. The tool rejects duplicate IDs and split overrides but cannot identify aliases.

## Input

The JSON object has three arrays. Empty arrays are valid. IDs, categories and pinned settings are nonempty strings. Keep raw prompts, credentials, command output and reviewer identities out of this file.

| Array | One record per | Fields |
|---|---|---|
| `repositories` | Project | `id`, `split` (`development` or `holdout`), `stack`, `size` (predefined size band), `kind` (library, CLI, service or monorepo) |
| `trials` | Planned pair | `repository` (project ID), `revision`, `probe`, `task`, `repeat` (positive integer), `model`, `client`, `permissions`, `budget`, `first` (`before` or `after`), `before`, `after` |
| `labels` | Case and independent reviewer | `repository`, `probe`, `case`, `reviewer`, `impact`, `detected` (boolean), optional judgments below |

Use fresh checkouts of the same revision and identical settings. Change one recommendation, randomize order and repeat. Include setup, a localized bug, a cross-package change and an invalid change that verification should reject. A pair shares one metadata record by design. Record a missing run as `null` and retain the planned row even if neither trial ran. The tool cannot count omitted rows.

Each completed run has booleans `accepted` (independent acceptance criteria passed) and `regressed`, plus nonnegative integers `totalMs`, `tokens`, `interventions` and `unintendedEdits`. Record `firstFailureMs` (time to the first useful failure) and `filesRead` as nonnegative integers or null when unavailable.

For a finding, set `detected` to true. Use independent boolean judgments for `correct`, `feasible`, `recheckValid`, `accepted` (maintainer took the suggestion), `unintendedWrite`, `cleared` and `improved`. Leave unknown judgments null. Reserve `detected: false` for independently confirmed missed cases and omit all judgments.

## Interpretation

Results include only the selected split. Inspect missing counts and order balance before interpreting differences. Both sides must report a metric to enter its summary. The delta is after minus before, calculated per pair. Boolean means are proportions. Empty samples report null statistics. First-failure timing therefore describes only pairs with a measured failure on both sides.

Review counts are votes. Multiple reviewers of the same case contribute separately. Check disagreement before interpreting false positives or misses. Breakdowns by probe, task, stack, size, project kind or impact are descriptive. Repeated trials carry repeated weight. These summaries alone cannot establish causal effects, predictive value beyond files read, or justify new scoring bands.

## Gitignore pilot on public snapshots

On 12 December 2026 we tested one task with the 1.6.0 CLI and 2.4.0 corpus.
Could the suggested edit ignore both local environment files without hiding
project files? The [runner](../../scripts/calibrate-ignore.mjs) pins the
revisions, fixes the split and uses two fresh pairs per project. It randomizes
the first pair's order and reverses the second. It runs only the bundled
static fixer. No project dependency installation or model call is needed.

| Split | Public revision | Preview accepted | Write accepted | Unintended edits |
|---|---|---:|---:|---:|
| Development | [slugify](https://github.com/sindresorhus/slugify/tree/99b35c2b0d6ccfad2b96ba9ce6997c6365b9a4b7) | 0/2 | 2/2 | 0 |
| Development | [Click](https://github.com/pallets/click/tree/656c391b60c93f2cb052967f7e9c66a8d678900d) | 0/2 | 2/2 | 0 |
| Holdout | [Commander](https://github.com/tj/commander.js/tree/1000d9999b5390900577a46f7fd51e9f8a1ec9b5) | 0/2 | 2/2 | 0 |
| Holdout | [Go examples](https://github.com/golang/example/tree/7f05d217867b2af52b0a28c6d1c91df97e1b5b39) | 0/2 | 2/2 | 0 |

Acceptance uses [Git's own ignore matching](https://git-scm.com/docs/git-check-ignore)
with global exclusions disabled. Both `.env` and `.env.local` must be ignored.
No tracked path, `.env.example`, `README.md` or `src/main.ts` may newly match.
Git status checks for edits outside the intended root `.gitignore`, including
ignored files. Preview must leave every path untouched. The comparison measures
the state left by a preview versus an applied edit. A preview is expected to
leave the original problem in place. The independent sample size is four
projects. This narrow result cannot estimate human acceptance, agent success,
or the usefulness of the overall fitness score. No score weights changed.

To repeat, build the CLI and supply a directory containing trusted local clones
named `slugify`, `click`, `commander.js` and `example` with the pinned commits.
The runner creates disposable copies and leaves source checkouts alone.

```sh
npm run build
npm run --silent calibrate:ignore -- "$CLONES" development > /tmp/repofit-development.json
node scripts/calibrate.mjs /tmp/repofit-development.json development
npm run --silent calibrate:ignore -- "$CLONES" holdout > /tmp/repofit-holdout.json
node scripts/calibrate.mjs /tmp/repofit-holdout.json holdout
```
