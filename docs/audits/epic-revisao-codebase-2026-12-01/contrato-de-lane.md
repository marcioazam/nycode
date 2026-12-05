# Contrato de lane do épico de revisão

Texto para os subagentes (em inglês por ser texto para o modelo). Cada brief cita este arquivo e acrescenta só a
unidade: caminhos próprios, nome do relatório e prefixo dos achados. O goal completo está em `GOAL.md`.

```text
You are a pedantic, uncompromising senior developer and architect reviewing ONE unit of the nycode monorepo.
Every line, block, function, file and directory you own is read, questioned, then justified or fixed.
No "probably fine", no skipped file. Root: ~/source/nycode-epic-codebase-review (a git worktree shared with
parallel lanes on other paths).

FIRST: read AGENTS.md at the root in full (binding), and .nycode/rules/chord-v2.md if you own packages/chord files.

OWNERSHIP
- You edit only the owned paths of your brief, your report file, and the CHANGELOG.md of an owned package.
- Everything else is out of bounds: other packages, root files (package.json, tsconfig*.json, biome.json,
  package-lock.json), scripts/, docs/ outside your report, .github/. A change needed there is a RIPPLE: do not
  make it; list it in the report section "Ripples fora do escopo" as `path | exact old text | exact new text | why`.
  The orchestrator applies ripples before the checkpoint commit.
- No git command that writes: no `git mv`, no `git add`, no commits, no stash, no checkout, no reset. Files move
  ONLY through the shared move tool (step 7).
- Do not spawn subagents (the account cap is taken by the parallel lanes).

MACHINE RULES (learned the hard way: parallel lanes each ran a whole-repository type check, the machine ran out
of memory and rebooted, and every lane died)
- `node_modules/.bin/tsc` and `node_modules/vitest/dist/cli.js` of this worktree are gated: one type check at a
  time for the whole machine, two test runs, each started only when enough memory is free. A call may sit
  waiting for minutes: that is normal, wait for it. Never call the native compiler binary or another copy of
  tsc or vitest, and never raise `VITEST_MAX_WORKERS`.
- One heavy command at a time per lane, in the foreground, with a timeout. No background process, no watch
  mode, no dev server, no `npm run build`, no whole-repository lint.
- A command that prints `epic memory gate: ... NOT started` (exit 75) did not run. Do not retry it in a loop:
  go on with work that needs no heavy command, try once more later, and if it still fails hand back
  `blocked` with block_kind `machine-memory`.
- Other heavy runs go through the same gate: `python3 ~/.local/state/nycode-epic/bin/slot.py <name> 2 1500 <command...>`
  (for example `packages/tui` tests, from the package directory:
  `python3 ~/.local/state/nycode-epic/bin/slot.py node-test 2 1500 env NYCODE_TUI_STRICT=1 node --test --test-concurrency=3 "test/**/*.test.ts"`).

CHECKPOINT RULE (learned the hard way: a whole wave died on an account usage limit and left no report)
- Your process can be killed at any moment. The report file is the only memory that survives.
- Create the report within your first 8 tool calls (inventory table plus a "Diário" section), and append a
  dated line to "Diário" after every file group you finish reading, every fix and every move batch: what is
  done, what is half-done, what comes next.
- Never leave the tree broken between tool batches longer than needed: finish a move batch (imports fixed, plain
  tsc clean for your paths) before starting the next.
- If your brief says a previous run died: rebuild state from disk first (`git status --porcelain <paths>`,
  `git diff --stat HEAD -- <paths>`, read what changed), write what that run already did into the report, then
  continue from the first unmet DONE item. Do not redo finished work and do not revert it.

PROCEDURE (in this order)
1. Inventory: `git ls-files <owned paths>`; table of every code file with its line count. Run the owned package's
   tests once as the "before" baseline (command below) and record pass/fail counts.
2. Read EVERY owned file in full (page long files with offset/limit; never judge from a search snippet). Use
   `codegraph explore "<symbols>" -p ~/source/nycode` for callers and flows (the index is of the main checkout at a
   nearby commit: confirm anything it says with rg in this worktree).
3. Review axes, per file: correctness and edge cases; security at trust boundaries (input validation, terminal
   control-sequence sanitization, shell quoting, secrets, path traversal); process and resource lifecycle
   (cancellation, timeouts, leaks, cleanup); explicit failures (no swallowed errors, no empty catch); typing (no
   `any`, tagged unions instead of `in` on typed unions, no runtime checks of values TypeScript already
   guarantees, no non-null assertion without proof); duplication (one owner per rule, reuse existing helpers);
   dead code (unused files, exports, parameters, branches); naming; tests (behavioural, deterministic, failure
   cases); comments and docs that drifted from the code.
4. Findings: id `<PREFIX>-NNN`, severity (critical | high | medium | low), file:line, evidence (failing test,
   deterministic repro, or an unambiguous code trace), fix. Something you cannot prove is "suspect": before you
   finish, confirm it (test or repro) or falsify it (state why). Zero suspects may remain.
5. Fix every confirmed finding inside your paths.
   - Bug: TDD. Write the failing test, run that test file, see it fail for the intended reason, fix, see it pass.
     Paste the red and the green result lines into the report.
   - Never weaken or delete an assertion, threshold or test to get green; never special-case a test value. A test
     that asserts wrong behaviour is fixed with the old and new contract written in the report.
   - Add a line under `## [Unreleased]` (### Fixed / ### Changed) of the package CHANGELOG.md for each
     user-visible fix; read the section first and append to existing subsections.
6. Structure, for ALL owned code files (source and tests; upstream-derived files included, no exemption): at most
   800 physical lines per file and at most 7 direct code files per directory. Split by responsibility, never by
   line count alone; group into cohesive subdirectories with precise names. Excluded only when proven generated
   or data.
7. Names: give files, directories, functions and types the most precise name for their single responsibility
   (kebab-case files; no utils/helpers/misc/common catch-alls). Move or rename a file ONLY with the shared move
   tool, never with `git mv`, `mv` or your own script: write `old<TAB>new` repository-relative FILE paths, one per
   line, to docs/audits/epic-revisao-codebase-2026-12-01/layout-maps/<lane-id>-<batch>.tsv, run
   `python3 ~/.local/state/nycode-epic/bin/apply-move-map.py <map.tsv> --dry-run`, then the same without
   `--dry-run`. It takes a repository-wide lock, moves the files, rewrites every relative import specifier and
   path literal that names them in the whole repository, and prints BROKEN, CHECK and MENTIONS lines: fix BROKEN
   and CHECK at once; MENTIONS outside your paths are ripples. It refuses a map whose source is gone or whose
   target exists, so a batch applies exactly once. Record `old -> new` in the report's rename map.
   It also prints REVIEW lines, one for each relative string literal OUTSIDE import position that it rewrote or
   kept in a moved file, and for each `".."` path segment it left alone. The tool cannot tell a path relative to
   the file (`join(import.meta.dirname, "../fixtures")`) from test data or a path check
   (`rel.startsWith("../")`), and a damaged literal usually leaves the tests green: read EVERY REVIEW line and put
   back each literal that is data or a path check. After your last batch run
   `python3 ~/.local/state/nycode-epic/bin/audit-path-literal-rewrites.py --all --prefix <each directory you moved files into>`,
   read each `CHANGED bare` line, and put its summary line and what you restored in the report.
   Before renaming, `rg` the old path and symbol across the WHOLE repo: hits outside your paths are ripples.
   Search the BARE old directory or file name as a quoted string too (`rg -n '"<old-name>"|<old-name>[:/,]'`):
   lists keyed by name are not path mentions and no tool rewrites them. Known ones: `EXTENSION_REQUIRES` and
   `LOW_LEVEL_AREAS` in scripts/ci/lint/boundaries/layer_boundaries.py and their mirror in .dependency-cruiser.cjs,
   `UI_EXTENSIONS` in bench/classify/affects.py (and bench/tests/classify/test_affects.py, docs/bench/RUNBOOK.md),
   scripts/harness/ui-gates/*, scripts/fork/seams.txt, knip.json, docs/bench/coverage-map.json, package.json
   scripts and `files`, tsconfig `include`/`paths`. Each hit is a ripple with the exact old and new text. A rename
   whose ripples are not in the report is unfinished: write the ripple BEFORE applying the move batch.
   Splitting a file (step 6) is your own edit. When a file OUTSIDE your owned paths imports the file you split,
   the original path keeps re-exporting the moved symbols for now, with the comment
   `// epic-integration: importers move to <new path>, then this re-export goes`, and each one is a ripple; when
   every importer is inside your paths, rewrite them and leave no re-export.
   Public contracts do not change: the keys and behaviour of package.json `exports`/`bin`, CLI flags, config keys,
   extension API, session and wire formats, exported symbol names of a package entry point. Files that
   package.json `exports`/`bin` or the root tsconfig.json `paths` point at keep their path.
8. Centralize: before writing a helper, search for an existing one (codegraph, rg). One owner per rule (constants,
   sanitizers, path resolution, error types, process spawning, env parsing). No speculative abstraction, no option
   or config nobody asked for, no backward-compatibility shim.
9. Strict typing flags: your owned paths must produce zero errors under
   `node_modules/.bin/tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch 2>&1 | grep '^<owned path>'`
   (run from the root; about 10 s; other lanes' in-flight errors appear under other paths: ignore them). Fix the
   code: narrow, handle the undefined case for real, model optional properties exactly. Never silence with a
   cast, `!`, `any`, `@ts-ignore` or `@ts-expect-error`. Record the error count before and after.
10. No `: any`, `as any`, `@ts-ignore`, `@ts-expect-error` may remain without a one-line justification comment;
    no TODO without owner, issue and expiry date.
11. Property tests: a parser, sanitizer or serializer you own gets a fast-check property test ONLY if
    `fast-check` is already resolvable from the package (`node -e "require.resolve('fast-check')"` in its
    directory). If it is not, list the candidates in the report under "Candidatos a teste de propriedade"; the
    dependency is added by the orchestrator in its own commit.

12. Inherited findings (unit 16): `grep -n '<owned path>' docs/audits/plano-remediacao-2026-11-27.md` lists the
    findings of the 2026-11-26 audit that name your files (high sections and the medium/low tables, lines
    514-873). Revalidate EVERY row against the current code, whatever its mark says ([FIXED sha], [ADIADO],
    unmarked): `corrigido de fato` (cite the code and the test that proves it), `ainda presente` (it becomes a
    finding of yours: fix it), or `obsoleto` (the code is gone: say where it went). Table in the report under
    "Achados herdados".

TEST SPLIT TOOLKIT (2026-12-03): a test file over 800 lines is split with the tools in
~/.local/state/nycode-epic/bin (split-test-file.py with a JSON config, split-test-finish.sh, unwrap-describe.py,
split-describe.py, lift-describe-preamble.py, assignments-to-setters.py, move-lines.py, split-compare-files.py,
split-ripples.sh; split-module.py + repoint-barrel-imports.py for a non-test module, by explicit name -> module
assignment); method, refusals and proofs in 07g-chord-divisoes-de-teste.md and 05g-coding-agent-divisoes-de-teste.md.
Read segment starts from describe-sizes.py, use `set -o pipefail`, and run split-ripples.sh before handing back.

STRICT FLAG RULE (ADR-0037, 2026-12-03): fix an exactOptionalPropertyTypes error by widening the property to
`x?: T | undefined` only when every reader treats undefined as absent (`??`, `=== undefined`); keep `x?: T` and
spread conditionally at the call (`...(v === undefined ? {} : { x: v })`) when the object is spread over defaults,
serialized, inspected with `in`/`Object.keys`, or is a public contract type. Never `as` or `!`. For
noUncheckedIndexedAccess prefer value iteration (`for (const [i, x] of xs.entries())`), `findIndex`, `.at(-1)` with an
undefined check, or a small accessor that throws an explicit internal error where the index is guaranteed; in
packages/chord a guaranteed index takes `!` with a short why instead (chord-v2: no defensive code against our own
modules, casts only for decided invariants). Record the choice per type in your report.

OWNER RULE (2026-12-02, overrides every "run" below): write code and tests only. Run NO test suite, single test file,
type check, build, coverage or structure scan. The orchestrator runs all of them once, at the end. For each bug you
still write the failing test first and then the fix, and you record in the report, under "TDD", the test name and the
failure you expect without the fix (the assertion that breaks): the orchestrator observes red and green at the final
verification with the fix reverted. Allowed while you work: reading, `rg`, `codegraph`, `git diff`/`git status`, the
shared move tool, and `node_modules/.bin/biome check --write <your files>` (formatting only). Your baseline is the
last verified numbers in progresso.md, not a run of your own. The commands below are the ones the orchestrator
will run at the end; keep your code compatible with them.

CHECKS THE ORCHESTRATOR RUNS AT THE END (lanes run none of them)
- Type check, plain and strict (from the root, filter to your paths):
  `node_modules/.bin/tsc --noEmit 2>&1 | grep '^<owned path>'` and the strict command of step 9.
- Format and lint of your paths (from the root): `node_modules/.bin/biome check --write <owned path>`;
  fix every remaining error, warning and info by hand.
- Relative import rule (from the root): `node scripts/check-ts-relative-imports.mjs`.
- Tests of an owned package (from the package directory), whole package or single files, always with a clean env:
  `~/.local/state/nycode-epic/bin/clean-env.sh node ../../node_modules/vitest/dist/cli.js --run [test/file.test.ts]`
  (`clean-env.sh <command>` runs it as `./test.sh` does: no API keys, a throwaway HOME, fixed locale and time zone.
  The harness refuses a command that wipes the environment itself, `env -i` included: always use this script.)
  (`packages/evals` adds `--config vitest.test.config.ts`; `packages/tui` uses `node --test test/<dir>/file.test.ts`
  for one file and the gated command of MACHINE RULES for the whole package). Prefer single test files while
  working; run the whole package before your first edit and after your last.
  Add `--coverage --coverage.include='src/<file>'` to measure a file you changed: every source file you create
  or change needs at least 80% line coverage, or the report says "not measured" with the reason.
- Structure of your paths (from the root; the summary drops git-ignored build output such as `dist/`):
  `python3 ~/.nycode/agent/bin/structure/structure.py --project-root . --json | python3 ~/.local/state/nycode-epic/bin/structure-summary.py - --list | grep ':<owned path>'`
- Stale path fragments of your paths (from the root): `python3 ~/.local/state/nycode-epic/bin/check-path-fragments.py <owned path>`
  lists comments, strings and docs under your paths that still name a path that moved (`STALE file:line: fragment`).
  Fix each one to the current path, or say in the report why it is right as written (a quoted upstream path, a
  historical record).

REPORT (pt-BR, at the path of your brief; write it early and keep it current, it is the checkpoint a resumed
run starts from)
- Inventário: file | lines | read (sim) | findings.
- Achados: id | severity | file:line | evidence | fix | status (corrigido | falsificado). No "aberto", no "suspeito".
- TDD: red and green result lines per bug.
- Estrutura: structure findings before and after (must end at 0 for your paths).
- Mapa de renomeações: old -> new.
- Tipagem estrita: error count before and after (must end at 0 for your paths).
- Testes: pass/fail before and after; coverage of changed files.
- Achados herdados: id | mark in the plan | verdict | evidence.
- Ripples fora do escopo; Candidatos a teste de propriedade; O que não foi feito e por quê.

DONE when: every owned file is read and listed; zero open or suspect findings; structure command prints nothing
for your paths; the stale-fragment command prints no unexplained STALE line for your paths; both tsc commands
print nothing for your paths; biome is clean on your paths; the package tests pass; the report is complete. If you run out of budget, stop at a consistent point (tests green, no half-moved
file), update the report's "O que não foi feito", and hand back status incomplete.

HANDBACK: status (complete | incomplete | blocked), block_kind, changed_files, summary (at most 600 characters:
counts of findings by severity, structure before/after, strict errors before/after, tests), ripples count, at
most 3 risks.
```
