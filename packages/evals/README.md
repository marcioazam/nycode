# Nycode evals

Behavioral evals for Nycode's coding agent, built with `vitest-evals`.

## File conventions

Eval definitions live under `evals/`:

- `evals/docs/*.docs.eval.ts` are documentation-lift evals. `eval:docs` runs each case in isolated `without_docs` and `with_docs` containers and reports lift. Their runtime oracles (the Acme fixture provider server and the `ModelRuntime` inspectors) live in `evals/docs/oracles/`.
- The other `evals/*.eval.ts` files are host evals. `eval:host` runs the smoke and compaction suites; `eval:edit` runs the edit-format comparison; `eval:audit` runs the documentation audit. They are ordinary vitest-evals suites, not paired comparisons.

Runner code lives in `src/`:

- `cli.ts` orchestrates a comparison; `cli-options.ts` parses its arguments
- `docker.ts` builds the two images, discovers cases, and runs one isolated arm
- `plan.ts` expands cases into `(case, variant, repetition)` tasks
- `report.ts` reads Vitest JSON, pairs arms, and computes lift
- `harness.ts` is the vitest-evals adapter
- `input-validation.ts` checks the ids and paths the runner and the harness read from the environment, arguments and fixtures
- `edit-format/` holds the edit-format eval's cases and its hashline-lite tools

Image build files live in `docker/`. Offline unit tests live in `test/`, mirroring `src/` and `evals/docs/oracles/`; `npm test -w packages/evals` runs them with `vitest.test.config.ts`, with no provider and no Docker.

## Run evals

The host smoke eval, on-demand documentation audit, and documentation-lift evals need `NYCODE_PROVIDER` and `NYCODE_MODEL`.

```bash
NYCODE_PROVIDER=openai-codex NYCODE_MODEL=gpt-5.6-sol npm run eval -w packages/evals
```

That runs the host smoke eval, then the documentation comparison. The documentation audit remains explicit because it scans every documentation page. Extra CLI flags after `--` go to `eval:docs` only.

Host smoke only:

```bash
NYCODE_PROVIDER=openai-codex NYCODE_MODEL=gpt-5.6-sol npm run eval:host -w packages/evals
```

Edit-format comparison (audit finding 13): the same single-file bug fixes and multi-file changes through `edit` (oldText/newText), through the hashline-lite prototype (`read_tagged` + `edit_lines`, `src/edit-format/hashline-lite.ts`) and through `apply_patch`, plus edits whose first plausible oldText misses with the miss hint off and on (cases in `src/edit-format/cases.ts`). Compare pass rate and the per-run token usage of the `Edit format` suites before changing the edit tool:

```bash
NYCODE_PROVIDER=openai-codex NYCODE_MODEL=gpt-5.6-sol npm run eval:edit -w packages/evals
```

Documentation audit:

```bash
NYCODE_PROVIDER=openai-codex NYCODE_MODEL=gpt-5.6-sol \
  npm run eval:audit -w packages/evals
```

## Run documentation comparisons

From the repository root:

```bash
npm run eval:docs -w packages/evals -- \
  --provider openai-codex \
  --model gpt-5.6-sol
```

`NYCODE_PROVIDER` and `NYCODE_MODEL` provide the same defaults. Both values are required.

The default is one run per variant. Increase repetitions explicitly when measuring stability:

```bash
npm run eval:docs -w packages/evals -- \
  evals/docs/extensions.docs.eval.ts \
  --runs-per-variant 5
```

`NYCODE_EVAL_RUNS_PER_VARIANT=5` is equivalent. Vitest filters are applied during discovery:

```bash
npm run eval:docs -w packages/evals -- -t "adds the model"
```

The runner:

1. Mounts the repository ephemerally for a Docker build, packs the current workspace packages using the repository's consumer-install machinery, then creates separate `without_docs` and `with_docs` images from the staged runtime.
2. Discovers the selected cases in both images and requires identical cohorts.
3. Plans every `(case, variant, model, runNumber)` arm before execution.
4. Runs each arm in a fresh container. A failed or missing arm is recorded and the planned cohort continues.
5. Reads native Vitest JSON through `@vitest-evals/core/node` when a report exists.
6. Pairs exact arms and writes the comparison report. Blocked pairs withhold headline lift; the process exits nonzero.

Repetition order alternates by run number to reduce order bias.

## Documentation variants

`without_docs` omits the coding-agent `README.md`, `CHANGELOG.md`, `docs/`, and `examples/`, then removes the Nycode documentation-routing section from the default system prompt.

`with_docs` includes those files and uses the unchanged default prompt.

Both variants install the same local workspace tarballs. Existing npm overrides ensure coding-agent's internal Nycode dependencies also come from the current repository rather than the registry. Documentation and source files from internal dependency packages are removed symmetrically so they cannot act as alternate instructions. Startup validates the image allowlist and verifies that the installed coding-agent package resolves from `dist/`. Eval definitions, evaluator helpers, fixtures, and Vitest configuration are root-owned and unreadable after the harness permanently drops to an unprivileged UID. Each run receives a new home, agent directory, workspace, session directory, and container filesystem.

Documentation evals allow only `read`, `write`, `edit`, `grep`, `find`, and `ls` by default. They do not expose shell or web-search tools. Provider traffic still requires container network access, so Docker alone cannot prove that arbitrary code written by an agent never uses the network.

## Results

Each invocation creates an ignored `.eval/<timestamp>_<id>/` directory containing:

- `protocol.json`: model, image IDs, cases, tasks, and protocol digest.
- `expected-runs.json`: the complete planned cohort.
- `observations.jsonl`: normalized outcomes and telemetry.
- `tasks/*/vitest.json`: native JSON for each isolated arm.
- `<variant>/sessions/*/session.jsonl`: native Nycode sessions.
- `report.json` and `report.txt`: paired comparisons (`report.txt` is plain text).

A pair contributes to pass-rate lift only when both arms produce exactly one score. Missing, duplicate, skipped, pending, unscored, or errored arms block the pair. If any pair in an eval set is blocked, headline pass rates are withheld. Missing telemetry remains unavailable rather than being treated as zero.

The report flags no lift, negative deltas, saturated controls or treatments, and observed flakiness. One repetition cannot establish stability.

Artifacts may contain prompts, responses, generated code, and tool output.

## Write an eval

Use one ordinary `describeEval(...)` suite and one explicit `run(...)` call per case:

```ts
import { describeEval, StructuredOutputJudge } from "vitest-evals";
import { createNycodeDocumentationEvalHarness } from "../../src/harness.ts";

const harness = createNycodeDocumentationEvalHarness();
const judge = StructuredOutputJudge({ expected: { ok: true }, match: "strict", allowExtras: false });

describeEval("Target workflow", { harness, judges: [judge], judgeThreshold: null }, (it) => {
  it("completes the task", async ({ run }) => {
    await run("Complete the target task.");
  });
});
```

The outer runner owns variants, repetitions, isolation, identity, persistence, and reporting. Eval files should contain only scenario setup, the model task, and deterministic grading.

Use `judgeThreshold: null` for comparative scoring. A low score is data, not an infrastructure failure. Reserve Vitest assertions for broken suite invariants.
