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
