# Does repofit measure what helps a coding agent?

12 December 2026 · snapshot `4f67182` · engine 1.5.0 plus the [unreleased comments command](../release/unreleased.md) · corpus 2.3.0

**Keep the emphasis on navigation, fast verification, safety and actionable diagnostics. Fix the trustworthiness of findings before adding more scored rules.** A repository can earn 100 for latency without running a command, pass four CI checks with a single YAML comment, and get a safety alert precisely when no local settings were tracked. Those are higher priorities than moving any scoring cutoff.

A useful promise for repofit is that a maintainer can see what an agent can discover, run and verify in a specific project, what evidence supports each answer, and which change to try first. A 99 here describes the configured checks. There is no demonstrated conversion to a probability of success on a task.

**Of 84 probes, keep 21 as core signals, revise 44 and make 19 depend on project policy.** These categories describe the main recommendation for each probe. Many revisions are small corrections to what a pass means.

[Live results](#what-ran) · [Priority fixes](#fix-first) · [External research](#where-the-outside-evidence-changes-the-recommendations) · [Advice corrections](#immediate-corrections-to-fix-suggestions) · [All probes](#disposition-of-all-84-probes) · [Validation plan](#how-to-decide-what-earns-points-next)

## What ran

I built the checkout and reviewed the [registered probes and fixers](../../packages/corpus-default/src/index.ts), their recommendations, scoring, execution, reporters, [advisory analysis](../../packages/engine/src/evidence/structural/analysis.ts) and the separate comments command. The sample consists of repofit itself, a disposable Git repository and in-memory counterexamples. The prior [55-repository study](agent-instructions-field-study-2026-11.md) provides field observations. I did not repeat that sample or run external repositories through a judge.

| Run | Evidence on this checkout |
|---|---|
| Default | 55 of 84 probes selected, 53 scored, 2 N/A. Fitness 99, ratchet passed. Context 100, Consistency 100, Cost 95, Feedback 99, Latency 100, Safety 100. No commands timed. |
| Two explicit probes | Skill eval coverage 0% across four distinct skills. Declared policy N/A. Fitness 98, ratchet failed on the same checkout. |
| Executed | 11 more probes. In the final isolated run all 13 command attempts passed. Fitness 98, ratchet failed solely on Latency (91.7 versus 100). Branch protection and secret scan were N/A due to missing API credentials and a missing scan script respectively. |
| Reasoned | Of 16 probes, two were inapplicable. The CLI retry returned 13 errors and one cached judgment. Running through the engine with an explicit supported Codex model produced all 14 applicable judgments. This was a probe-level review without a combined gate. Two scored 100, eleven 80, one 50. |
| Structural analysis | 197 index entries included, 98 truncated, 9 unparsed, 8 excluded. 32 candidate groups retained and 356 omitted. No declared policy or verification descriptor. No live policy experiment requested. |
| Comments | 224 files, 228 findings, zero parse errors and zero automatic edits proposed. |
| Fixers | Seven planners for five probe IDs. Dry run on repofit found no applicable fix. Also inspected plans on a minimal project. No source fixes applied or generated with an LLM. |

Reproduce from the snapshot with Node 22+ and dependencies installed. I used Node 24.22.1. Run the executed tier only on a trusted checkout. It runs project scripts. The last command requires a working judge and can incur model usage.

```sh
npm run build
cli=packages/engine/dist/cli/index.js
node "$cli" check
node "$cli" check --include agent.skill-evals-present,arch.declared-policy-assessment --json
node "$cli" apply
node "$cli" analyze --no-cache
node "$cli" comments --json
node "$cli" check --include executed --json
node "$cli" check --include reasoned --judge-transport codex --json
```

These runs exercise different sets of checks. The score differences alone do not measure changes to the code. No baseline, configuration or scoring change is proposed for automatic acceptance.

## Fix first

### 1. Make a finding mean the same thing everywhere

**Reproduced both directions.** With no local settings tracked, `agent.local-settings-not-committed` correctly scored 100. The terminal printed PASS and advised removing tracked settings. The Markdown report listed the 100 as needing attention. JSON counted a failure and SARIF emitted an alert. With an empty JSON object tracked as `.claude/settings.local.json` in a disposable repository, the score was 0, the single-probe JSON summary reported one pass, the Markdown recommendation disappeared and SARIF had zero results. The actual score and the gate use the right direction.

Compare [terminal](../../packages/engine/src/reporters/human-minimal.ts#L95), [Markdown](../../packages/engine/src/reporters/markdown.ts#L76), [JSON](../../packages/engine/src/reporters/json.ts), [SARIF](../../packages/engine/src/reporters/sarif.ts#L159), [HTML styling](../../packages/engine/src/reporters/html.ts#L273) and [explain](../../packages/engine/src/cli/explain.ts#L277). The last one prints a positive truth table even as the trace computes the correct negative score.

Use one direction-aware predicate result for every display, summary and recommendation. Test both values of both directions through every reporter. Preserve the raw boolean in JSON for people who need the observation. Keep partial credit, failures and informational findings distinguishable.

### 2. Make exceptions narrow and enforce their expiry

**Reproduced in the runner.** Two lines in `src/lib.ts` each declared a variable typed as `any`. The unwaived score was 50. A waiver for line 1 cleared both findings and scored 100. Setting its expiry to 2020-01-01 still scored 100. [Waiver matching](../../packages/engine/src/runner/tiered.ts#L137) discards the line and never checks expiry. Script keys such as `package.json#scripts.test:agent` also contain colons. [Configuration validation](../../packages/engine/src/loader/config.ts#L309) checks the date format only. The [design](../design/config-and-baseline.md#7-waivers--accepting-specific-findings) is inconsistent on warning versus error, but the CLI promises expiration.

Expired entries must stop suppressing. Match an optional trailing numeric line against a finding's range, retain the exact path and provide a preview of what matched. Test missing locations, Windows paths, script keys and the expiry boundary. Remove the waiver advice from `agent.root-budget` until it works for magnitudes. Make `check`, `explain --run` and `apply` agree on which findings remain actionable. Today only the first passes project waivers to the runner.

### 3. Prevent surprising writes and misleading execution results

**Reproduced in isolation.** A temporary Node project defined only a `format` script that wrote a marker file and exited zero. Running `check --include executed --probe format.clean` created the file and returned 100. The [resolver](../../packages/engine/src/evidence/subsystems/toolchain.ts#L153) falls back to arbitrary `format` scripts. [Prettier distinguishes checking from rewriting](https://prettier.io/docs/cli). Auto-select check-only conventions, require an explicit override for ambiguous commands, and expose the command plan and working directory before execution. Even a check-named script can write. Use a disposable checkout when isolation matters.

The same resolver automatically selected `test:agent` containing `playwright test` and the fast-suite heuristic gave 100. Inspect the selected script body, handle wrappers as unknown, and respect explicit choices. Show the selected package manager, package and suite. A command name cannot establish speed, isolation or coverage.

The [command log](../../packages/engine/src/evidence/subsystems/commands.ts) already distinguishes first observation, warm-up and measurement. Use it. The first sandbox run scored 98 and all three test attempts failed. On a retry with local server access, the score was 96 and the same test command exited 0, 0, 1. The [descendant readiness test](../../packages/engine/test/structural-analysis.test.ts#L477) observed one of two expected ready processes under its 500 ms timeout. A standalone rerun passed all 450 corpus and 332 engine tests. The cause remains unproven. Report mixed outcomes and link to the failing assertion. Investigate startup versus cleanup time separately while retaining both readiness and termination assertions. A blanket instruction to skip the test hides useful evidence.

### 4. Separate CI text, configured steps and enforced checks

**Reproduced with synthetic evidence.** A workflow whose sole step was `run: echo ok` earned 100 for all four `ci.runs-*` probes and the secret scanner from a single comment mentioning `npm test`, `npm run build`, `npm run lint`, `npm run typecheck` and `gitleaks`. The [gatherer](../../packages/engine/src/evidence/subsystems/ci-workflows.ts) supplies raw GitHub workflow text. A GitLab-only project with a real test step passed `ci.configured` and scored 0 on all four GitHub-only checks.

Parse jobs, steps, triggers, reusable workflows and obvious disabled or allowed-to-fail cases. Preserve file and step locations. Return unsupported or unresolved for opaque wrappers and unimplemented providers. A configured step, its last observed run and a required merge check are separate facts. Extend the same care to hook helpers and dependency audits. Repofit's own [secret hook](../../.githooks/lib/secret-checks.sh) explicitly exits successfully when the tool is missing.

### 5. Compare like with like and surface missing evidence

The [ratchet](../../packages/engine/src/verdict/index.ts) compares whole dimension means, skipping null dimensions. [ADR 0005](../adr/0005-corpus-pinning-in-baseline.md) describes a common-probe comparison. The checked-in baseline records corpus 2.2.0 and the checkout loads 2.3.0. All 29 absent IDs are explained by tier selection or explicit opt-ins. The [CI workflow](../../.github/workflows/ci.yml) switches tiers depending on credentials. The optional skill evaluation alone brought Feedback from 99 to 95. Its current bands award full marks at 50% coverage, even if the only evidence for a covered skill is a file in its evals directory.

A disposable config pinning 2.2.0 still loaded installed 2.3.0 with no config mismatch diagnostic in the JSON report. [Check](../../packages/engine/src/cli/check.ts#L75) passes package names to the loader. Verify requested versus resolved versions separately from baseline drift. Record selected tiers, probe versions, effective weights, applicable samples and judge identity. Compare matched populations or require separately named baselines. Show added, lost and failed evidence separately. Never silently accept a replacement.

In the final run the measured test and typecheck times were 22.37 s and 16.32 s. Each scored 80 on the [shared timing bands](../../packages/corpus-default/src/probes/_shared/latency-bands.ts). Build and lint each scored 100. The baseline contains zero timing probes. This comparison alone failed the gate even after all commands passed.

The default Latency 100 comes entirely from `tests.agent-safe-command` and `tests.deterministic`. Mark the duration **unmeasured**. Safety shows “gating” even when [no cap threshold is set](../../packages/engine/src/aggregator/index.ts#L34). Show what can actually block this run. [Disabled per-dimension weights](../../packages/engine/src/loader/effective-dimensions.ts#L30) still allow results and advice. Mark zero-impact findings explicitly, including this project's mutation suggestion. Retain failures that affect another dimension.

The account rejected the configured Codex CLI model and a trial of gpt-5.4-mini. The reasoned run still displayed fitness 99. With the engine's `gatherAll` and `runProbes`, `transport: "codex"`, `model: "gpt-6.2-sol"` and caching off, the lowest result was `arch.doc-quality` at 50. Its [sample](../../packages/corpus-default/src/probes/arch-doc-quality.ts#L62) is the first five sorted files with at most 4,000 characters each. Verify missing material against full files before prescribing a rewrite. Add a model option to `check`, validate once before parallel scoring, print sample coverage and key the [judge cache](../../packages/engine/src/evidence/subsystems/judge.ts#L157) by resolved model and evaluator version. Treat required evidence errors as an incomplete check. Keep ordinary N/A distinct.

## Where the outside evidence changes the recommendations

This is a selected review of primary documentation, practitioner reports and empirical work available on the review date. Product docs establish loader behavior. Individual deployments show what worked in that environment. Experiments provide estimates for particular models, tasks and outcomes. None independently validates repofit's weights.

### Agent instructions and skills

- [Ryan Lopopolo at OpenAI](https://openai.com/index/harness-engineering/) describes a short map into repository knowledge, enforced architectural rules, per-worktree boot and observable runtime behavior. [Cursor](https://cursor.com/blog/agent-best-practices) favors concrete commands and canonical examples. [GitHub's study of 2,500+ repositories](https://github.blog/ai-and-ml/github-copilot/how-to-write-a-great-agents-md-lessons-from-over-2500-repositories/) highlights examples, commands and boundaries, including role-specific agents. Keep broken reference, command drift and conflicting guidance checks. Give a small library credit for a single precise route.
- [Lulla et al.](https://arxiv.org/abs/2601.20404v2) found 28.64% lower median runtime and 16.58% fewer output tokens across 124 PRs in ten repositories with comparable completion behavior. [Gloaguen et al.](https://arxiv.org/abs/2602.11988v3) found no general success improvement and over 20% higher average inference cost. [Khatri](https://arxiv.org/abs/2607.27250) found no measurable correctness difference across 17 tasks in three repositories, with limited precision. These studies measure different endpoints and populations. Drop the promise that any 30–50 lines are a huge upgrade. Ask what non-obvious mistake the instruction prevents.
- [Shanto et al.](https://arxiv.org/abs/2611.02383v2) found divergent guidance in 16.1% of 386 manually compared section pairs. Investigate disagreements in equivalent scopes. Two files with different bytes can legitimately address different tools.
- [Vercel's Next.js experiment](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals) got 100% with an 8 KB documentation index and 79% with explicitly prompted skills. That index would land below repofit's top 6 KiB band. [SkillsBench v4](https://arxiv.org/abs/2602.12670v4) found curated skills improved average pass rate from 33.9% to 50.5% across 87 tasks and 18 model/harness configurations. These are compatible results. The task, retrieval method and quality of the procedure matter. Neither evaluates a quota of four installed skills.
- [OpenAI's newer skill guidance](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra) warns about overloaded and conflicting descriptions. The [Agent Skills specification](https://agentskills.io/specification) requires a meaningful 1–1,024 character description and recommends a body under 500 lines. The 40-character floor and English trigger regex are repofit preferences. Test false triggers, missed triggers and output quality using [OpenAI's skill evaluation method](https://developers.openai.com/blog/eval-skills). Accept shared test suites with a demonstrable mapping to a skill.

### What gets loaded

The [classifier](../../packages/engine/src/evidence/subsystems/agent-config.ts#L18) and [canonical root](../../packages/corpus-default/src/probes/_shared/agent-tree.ts) model a common tree. Keep that inventory. Add a per-client view showing what a session would actually see from a chosen working directory, with an explicit unknown when user settings matter.

| Client | Current behavior to represent |
|---|---|
| [Codex](https://learn.chatgpt.com/docs/agent-configuration/agents-md) | A nonempty `AGENTS.override.md` wins over `AGENTS.md` in the same directory. One file per directory, from root to working directory, configurable fallbacks and 32 KiB default combined budget. |
| [Claude Code](https://code.claude.com/docs/en/memory) | Version 2.1.277+ supports direct AGENTS.md loading in eligible sessions. Project CLAUDE files, including `.claude/CLAUDE.md`, take precedence by default. Settings and imports can change that. Keep working imports when needed. |
| [GitHub Copilot](https://docs.github.com/en/copilot/reference/custom-instructions-support) | Supported instructions differ across IDE, cloud agent and review. Verify support for the intended surface before suggesting a pointer. |
| [Gemini CLI](https://geminicli.com/docs/cli/gemini-md/) and [Google Antigravity](https://codelabs.developers.google.com/getting-started-agy-ide) | Gemini CLI supports configured context filenames. Antigravity documents workspace rules under `.agents/rules/`. Detect these separately and keep personal settings out of repository scores. |

With in-memory trees, an override-only Codex project and a project containing only `.claude/CLAUDE.md` both scored 0 on root presence, while an empty `AGENTS.md` scored 100. The current nested budget can sum multiple clients' files in the same ancestor. A universal recommendation to symlink or use `@AGENTS.md` assumes import behavior the scanner has not established. Show an effective load trace and identify the first ignored or truncated file.

### Verification, architecture and safety

- [Nicholas Carlini at Anthropic](https://www.anthropic.com/research/building-c-compiler) describes fast sampled checks and compact progress signals. [Spotify Engineering](https://www.engineering.atspotify.com/2025/12/feedback-loops-background-coding-agents-part-3) runs component-specific verifiers before PR creation. [Birgitta Böckeler at Thoughtworks](https://martinfowler.com/articles/sensors-for-coding-agents.html) places checks at different points in development and delivery. Keep fast local feedback and full CI. Requiring all five gates at pre-commit can make the local path needlessly slow.
- [Simon Willison](https://simonwillison.net/guides/agentic-engineering-patterns/red-green-tdd/) emphasizes observing a regression test fail before the fix. [Addy Osmani](https://addyosmani.com/blog/ai-coding-workflow/) favors a clear plan and small verifiable steps. [Anthropic's harness experiments](https://www.anthropic.com/research/harness-design-long-running-apps) show that the extra value of an evaluator changes with the task and model. Keep reasoned analysis optional. Promote behavior checks with positive and negative controls.
- [Stripe's integration benchmark](https://stripe.com/blog/can-ai-agents-build-real-stripe-integrations) exercises realistic environments and [Vercel's evaluation guidance](https://vercel.com/blog/agent-evals) emphasizes repeated end-to-end trials. [Factory's readiness product](https://factory.ai/product/agent-readiness) covers development environments, observability and task discovery alongside familiar hygiene checks. These are useful gaps to investigate. Treat its maturity levels as a product comparison pending independent validation.
- [OpenAI's prompt injection guidance](https://openai.com/safety/prompt-injections/) and [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use) support layered controls. Keep the untrusted-content wording check advisory. Report declared permissions, review requirements and isolation separately. Do not equate explanatory prose with enforcement. Treat captured argv, stdout, stderr, judge errors and source snippets as potentially sensitive before exporting reports. Make shared diagnostics redacted by default.

### The two newer scanners

**Structural analysis is the most promising extension.** Preserve the distinction between declared policy, lexical matches, judgments and observed execution. Surface index coverage ahead of findings. On repofit, 89 entries were truncated for a module excerpt alone. A suppression observation in AGENTS.md points at an instruction forbidding a bypass. That illustrates why the heuristic should stay informational. Keep [valid and invalid policy controls](../../packages/engine/src/evidence/structural/experiments.ts) and distinguish incomplete setup from rejection by the right rule. Snapshot experiments currently reject symlinks, including the kind used by this project's skill directory. Explain incompatibilities before suggesting an experiment.

The [verification descriptor](../../packages/engine/src/evidence/structural/readiness.ts) already has start, reset, seed, inspect and fault capabilities. Preserve the unknown state when absent. Add optional evidence from a trusted smoke run with an expected observation, cleanup result and scope. For a CLI, check an example's output and exit status. For a service, check a seeded flow and observable state. Never assume every project needs a web server.

**Keep the comments policy opt-in.** Of 228 recommendations, 156 were classified as API contracts, 67 as refactors, three as rationale and two as invariants. All were manual. The [classifier](../../packages/engine/src/evidence/structural/comments.ts#L150) treats nearly every JSDoc-shaped block as an API contract, including the overview in `.dependency-cruiser.cjs`. The narrow edit policy is prudent. The value of those 228 manual tasks remains unproven. [Google's review guidance](https://google.github.io/eng-practices/review/reviewer/looking-for.html) values reasons that code cannot express. [TypeScript supports JSDoc as type information](https://www.typescriptlang.org/docs/handbook/jsdoc-supported-types.html).

Offer a low-noise view for new redundant comments and evidence-backed policy suggestions. Preserve strict mode for teams choosing it. Allow “keep here” for rationale, licenses, compiler directives and API docs. Retain the current narrow edit eligibility. Verify parser, typecheck and public documentation output before broadening it. Report how many recommendations reviewers accepted on changed lines.

## Immediate corrections to fix suggestions

| Advice or detection | What to tell the maintainer instead |
|---|---|
| Generated paths | **Correct the scanner and its own suggested rule together.** Each of `Write(**/__generated__/**)`, `NotebookEdit(...)` and `MultiEdit(...)` alone scored 100 against a generated TypeScript file in an in-memory test. [Claude Code's permission reference](https://code.claude.com/docs/en/permissions) directs path rules to `Edit`. Use `Edit(**/__generated__/**)` for the relevant built-in tools, give the regeneration command, and verify generated output in CI. No live client enforcement experiment was performed. |
| GitHub branch protection | The [adapter](../../packages/engine/src/evidence/subsystems/github-api.ts) interprets HTTP success as protected and every 404 as unprotected. Inspect [classic protection](https://docs.github.com/en/rest/branches/branch-protection) and [active rules for the branch](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch). Report actual review and check requirements. [Private resource access can produce 404](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api). Return unknown for insufficient visibility. Linear history is a team preference. |
| Secrets | Replace the deprecated `gitleaks detect` example with `gitleaks dir --redact .` for current files. Use the appropriate Git mode for history or staged content. The local hook also uses deprecated `protect`. [Gitleaks command reference](https://github.com/gitleaks/gitleaks). Distinguish tool failure from a finding. If a real secret was exposed, revoke or rotate it and follow the project's incident process. |
| Ignored files | Pair `.env.*` with `!.env.example` when the example is intended to be tracked. Check the index independently. Root-level `.claude/settings.local.json` does not cover the probe's own nested example. Use a scoped pattern or `**/.claude/settings.local.json` when intended. [Git ignore semantics](https://git-scm.com/docs/gitignore). |
| Dependencies | Recognize [Python's pylock.toml and named variants](https://packaging.python.org/en/latest/specifications/pylock-toml/). [Go's go.sum](https://go.dev/ref/mod#go-sum-files) records checksums and can legitimately be absent. Match locks to the owning workspace. Distinguish [Dependabot version updates from security updates](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-version-updates) and both from evidence of a blocking audit. |
| Dead code | Remove `deadcode` from the golangci-lint recommendation. The [v2 migration guide](https://golangci-lint.run/docs/product/migration-guide/) lists it as removed. Recognize current configuration and recommend `unused` for the relevant Go version. |
| Script flags | The Docker build example `docker build -f Dockerfile .` scored 70 for force. [Docker defines this flag as file selection](https://docs.docker.com/reference/cli/docker/buildx/build/#file). Interpret flags in command context. Recommend narrowing destructive targets and verifying scope. Substituting another deletion utility alone does not establish safety. |
| Test speed and flakes | Remove the claim that pytest parallelizes by default. [pytest-xdist](https://pytest-xdist.readthedocs.io/en/stable/) offers explicit worker options. Profile first, verify isolation, and retain the full suite. Reproduce flakes and preserve the failing seed or case. Any temporary quarantine should have an owner, expiry and a monitored run. |
| Mutation tests | Surviving mutants warrant investigation. [Equivalent mutants](https://stryker-mutator.io/docs/mutation-testing-elements/equivalent-mutants/) can survive even good assertions. Ask the maintainer to pick a behavior-changing survivor and add a focused regression test. |
| Type checking | This project's only escape-hatch finding was `skipLibCheck`, at info severity. It cost 20 probe points, but the fix text discussed `any` and ignores. The latency probe recommends the same setting. Explain the [speed versus declaration accuracy tradeoff](https://www.typescriptlang.org/tsconfig/skipLibCheck.html), measure the difference and look for duplicate dependencies before suggesting a change. |

### How the five automatic fixes should behave

Keep dry run as the default. For every [fix plan](../../packages/corpus-default/src/fixers/), preview the actual diff, explain what remains manual and offer a scoped recheck. The current [dry run](../../packages/engine/src/cli/apply.ts#L139) shows paths and action summaries. A planned write is insufficient proof that the finding will clear.

1. **Agent guidance, static and generated.** The text recommends AGENTS.md. Both planners write CLAUDE.md. Respect an existing instruction convention, otherwise offer a portable AGENTS.md with detected commands, sources and task routes. Mark unknowns and never invent a command. An empty scaffold should earn no claim of usefulness.
2. **README, static and generated.** Populate known commands and their working directory. Keep unknown license or publishing details explicit. Identify which excerpts leave the checkout before online generation and treat those excerpts as data.
3. **Local settings.** Name each tracked path and show the matching ignore rule. Adding an ignore does not untrack a file. Preserve manual review of index changes and report the remaining failure.
4. **Gitignore.** Offer only missing applicable categories, preserve exceptions and shared editor configuration, and verify the resulting patterns against representative paths.
5. **EditorConfig.** Infer indentation and line endings from existing configuration where possible. If ambiguous, show the proposed defaults and a sample diff. Avoid creating a second contradictory formatting policy.

A stronger diagnostic for this checkout would read “The selected test command passed twice and then failed in structural-analysis.test.ts at line 510. One of two child servers signaled readiness. Rerun that case alone and compare startup times with the 500 ms timeout.” That gives the operator a location, observed failure, next action and success condition.

## Disposition of all 84 probes

Each probe appears once below. **Keep** means the underlying signal is useful. **Revise** means change detection, scope, explanation or evidence before relying on it. **Policy** means the expectation should depend on explicit project choices or applicability. These are review recommendations. Any scoring change needs its own compatibility and calibration decision.

| Probe or group | Disposition | Review focus |
|---|---|---|
| `agent.commands-resolve`, `readme.commands-runnable` | Revise | Resolve in the owning workspace. A recognized tool or a root script is only static evidence. Show commands skipped by the parser. |
| `agent.references-resolve`, `docs.links-resolved` | Keep | High-value, local and actionable. Show file, line, unresolved target and closest valid destination when unambiguous. |
| `agent.guidance-present`, `agent.harness-adapters-thin`, `agent.nested-guides-routed` | Revise | Model real loading and valid alternatives. Flag inaccessible guidance and conflicting scopes over missing tables. |
| `agent.guidance-aligned`, `agent.guidance-fresh`, `agent.guidance-quality` | Keep | Request citations for contradictions. Distinguish insufficient sampling from stale claims. Accept concise boundaries in any wording. |
| `agent.root-budget`, `agent.root-routes`, `agent.nested-guidance-lean` | Policy | Six links for top marks and a 200-byte minimum for nested guidance are conventions. Show actual loaded bytes and missing routes by task. |
| `agent.shared-files-portable`, `agent.skills-single-source` | Revise | Exclude quoted examples. Detect actual conflicts, dangling pointers and stale copies. Allow intentional client-specific content. |
| `agent.skills-present` | Policy | Count separately. Zero recurring workflows can be a valid choice. |
| `agent.skill-descriptions-trigger`, `agent.skill-evals-present`, `agent.skills-quality` | Revise | Separate specification validity, inferred trigger quality, existing files and observed task success. A file under evals is weak evidence. |
| `agent.generated-paths-protected`, `agent.local-settings-not-committed` | Revise | Correct client permission matching, negative predicates and nested fixes first. |
| `agent.untrusted-content-framed` | Keep | Limit the claim to wording. Show which external input sources the detector recognized. |
| `arch.declared-policy-assessment`, `arch.fitness-tests-configured` | Keep | Preserve explicit opt-in for policy. Pair tool detection with separate evidence that the rule rejects a bad example. |
| `arch.coupling-hotspots`, `arch.boundaries-clear` | Revise | Show graph coverage, unresolved imports, churn and actual boundary violations. Avoid blanket renames of common directory names. |
| `arch.doc-present`, `arch.doc-quality` | Revise | Follow the project's own index to architecture and invariants. Show sampled and omitted pages. |
| `build.configured`, `format.configured`, `lint.configured`, `types.configured`, `tests.runner-configured` | Keep | Identify which workspace and stack each declaration covers. Apply only relevant phases. |
| `build.clean`, `lint.clean`, `types.clean`, `tests.clean` | Keep | Show exact suite, exit, duration and first actionable failure. Separate setup, timeout, failure and intermittent results. |
| `format.clean`, `tests.agent-safe-command` | Revise | Resolve and preview the actual command, avoid ambiguous auto-selection and preserve explicit overrides. |
| `ci.configured`, `ci.runs-build`, `ci.runs-lint`, `ci.runs-tests`, `ci.runs-typecheck` | Revise | Parse supported provider steps, distinguish nonblocking jobs, and avoid four penalties for an unsupported provider. |
| `hooks.precommit-present`, `hooks.gates-lint-test-build` | Policy | Account for equivalent local, pre-push and remote checks. Measure time to useful feedback. |
| `changelog.strategy-declared`, `commits.conventional-followed`, `editorconfig.present` | Policy | Detect declared release, commit and style requirements before prescribing tools. |
| `contracts.machine-readable`, `generated.code-marked` | Keep | Link schema, generator and validation command. Offer an opt-in regeneration diff. |
| `dead.code-configured`, `deps.audit-configured`, `deps.lockfile-present` | Revise | Refresh tool recognition and resolve evidence at dependency and workspace boundaries. |
| `docs.adr-presence`, `docs.adr-quality`, `docs.contributing-present` | Policy | Accept equivalent decision records and contribution paths. Focus on the reasoning a future maintainer needs. |
| `docs.readme-present`, `docs.readme-clarity` | Keep | Prefer a verified minimal example with prerequisites and an expected result. |
| `docs.readme-substance` | Revise | Seven English heading patterns can reward empty sections and miss good localized documentation. |
| `errors.actionability`, `runtime.dev-loop-bootable` | Revise | Show the judge's inference alongside observed diagnostics and smoke outcomes when available. |
| `git.branch-protection`, `gitignore.comprehensive`, `safety.dangerous-script-flags` | Revise | Use effective rules, specific matching samples and command-aware checks. |
| `latency.build`, `latency.lint`, `latency.test-suite`, `latency.typecheck` | Revise | Keep measurement. Label machine, command and cache conditions. Use repeated observations for gating and distinguish warm from first observed. |
| `secrets.dotenv-gitignored`, `secrets.precommit-scan-configured`, `secrets.scan-clean` | Revise | Distinguish ignore patterns, tracked paths, installed scanners, invocation and scan scope. Include non-Node entry points. |
| `size.directory-depth`, `size.large-files`, `size.repo-token-estimate` | Policy | Useful navigation clues. Depth includes generated paths. Bytes divided by four estimates broad context. Neither measures tokens spent per task. |
| `specs.present`, `specs.quality`, `specs.test-traceability` | Policy | Recognize issue-based acceptance criteria, contracts and examples. Trace behavior to tests even when names differ. |
| `tests.deterministic`, `tests.oracle-quality`, `tests.failure-actionability`, `tests.cover-public-surface` | Revise | Share test discovery across probes. Sample across packages and risks. Focus on behavior, including CLI and integration contracts. |
| `tests.mutation-configured` | Policy | Keep optional and distinguish a named script from measured fault detection. |
| `types.escape-hatches` | Revise | Make diagnostics language-specific and explain the actual item that affected the score. |

Test discovery deserves a shared evidence subsystem. In isolated cases `tests.deterministic` returned N/A for each of `pkg/cache_test.go`, `pkg/test_cache.py`, `Cache.Tests/CacheTests.cs` and `src/test/java/CacheTest.java`. Several judged probes reuse that narrow regex, while [public surface coverage](../../packages/corpus-default/src/probes/tests-cover-public-surface.ts#L8) already handles additional conventions. The first six alphabetical files used for oracle quality and failure actionability can represent just one package.

## How to decide what earns points next

1. **Protect the existing contract.** Add paired regressions for the cases above, including the inverse of each finding. Test all reporters and the fixing path together. Of 364 declared probe fixtures, 24 probes lacked an explicit N/A fixture. Document genuinely universal checks and add missing applicability boundaries elsewhere.
2. **Measure recommendation quality.** Sample findings by stack, project size and impact. Have maintainers independently label whether the evidence is correct, the advice is feasible and the recheck verifies the intended improvement. Track false positives, missed cases, accepted suggestions, changes that clear a warning without improving behavior, and unintended writes.
3. **Test the premise on real tasks.** Start with a library, CLI, service and monorepo across supported stacks. Use paired fresh checkouts and identical tasks, changing one recommendation at a time. Include a setup task, a localized bug, a cross-package change and an invalid change a checker should reject. Pin the model, client, tool permissions and budgets. Repeat, randomize order and hold out repositories for validation.
4. **Separate outcomes.** Measure independent acceptance tests, regressions, time to first useful failure, total time, tokens, interventions and unintended edits. Report spread and missing runs. Compare with simple predictors such as stack and repository size. Test whether whole-repository size adds information after accounting for the files actually read.
5. **Ship in order.** First repair reporting, expiry, command selection and stale advice. Next improve CI parsing, effective guidance and test discovery. Then pilot verification evidence and per-workspace summaries as advisory output. Revisit bands, weights and defaults only after comparing old and proposed scores on the same projects and reviewing baseline migration.
