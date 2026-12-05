<p align="center">
  <img src="docs/assets/nycode-pixel.svg" alt="Nycode" width="480">
</p>

<p align="center">
  <a href="https://github.com/marcioazam/Nycode/releases/latest"><img src="https://img.shields.io/badge/release-beta-orange?style=flat-square" alt="Beta"></a>
  <a href="https://github.com/marcioazam/Nycode/releases/latest"><img src="https://img.shields.io/github/v/release/marcioazam/Nycode?style=flat-square" alt="Latest beta release"></a>
  <a href="https://github.com/marcioazam/Nycode/actions/workflows/ci.yml"><img src="https://github.com/marcioazam/Nycode/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/marcioazam/Nycode/actions/workflows/ci-security.yml"><img src="https://github.com/marcioazam/Nycode/actions/workflows/ci-security.yml/badge.svg" alt="Security"></a>
  <a href="https://github.com/marcioazam/Nycode/actions/workflows/codeql.yml"><img src="https://github.com/marcioazam/Nycode/actions/workflows/codeql.yml/badge.svg" alt="CodeQL"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/marcioazam/Nycode"><img src="https://api.scorecard.dev/projects/github.com/marcioazam/Nycode/badge" alt="OpenSSF Scorecard"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License"></a>
</p>

# Nycode

Nycode is a terminal coding agent with its harness built in: extensions, hooks, skills, agents, themes, a status line and a native TypeScript permission engine ship inside one standalone binary. It reads and edits files, runs shell commands, talks to many model providers, and can be driven [interactively](packages/coding-agent/docs/usage.md), in [print or JSON mode](packages/coding-agent/docs/cli.md), over [RPC](packages/coding-agent/docs/rpc.md) or from the [TypeScript SDK](packages/coding-agent/docs/sdk.md).

Nycode is in **beta**. The latest [GitHub Release](https://github.com/marcioazam/Nycode/releases/latest) is the beta to install. Behavior can still change. Versions stay on `2.0.x`, the line opened by `2.0.0` when Nycode broke from pi 1.x. Beta is the product stage, not part of the version: a `0.x` number or a `-beta` suffix would sort below the releases already published, and `nycode update` would ignore it.

It is a fork of the pi coding agent. Everything that used to sit outside the agent (a wrapper script, runtime patches, a separate config directory) is part of the product.

## Contents

- [Why Nycode](#why-nycode) · [What is built in](#what-is-built-in)
- [Install](#install) · [First run](#first-run)
- [Where your configuration lives](#where-your-configuration-lives) · [Permissions](#permissions)
- [Benchmarks](#benchmarks) · [Packages](#packages)
- [Development](#development) · [Building standalone binaries](#building-standalone-binaries) · [Security and quality gates](#security-and-quality-gates) · [Supply-chain hardening](#supply-chain-hardening)
- [Contributing](#contributing) · [License](#license)

## Why Nycode

The goal: **cost close to Pi Agent, solve at least as many tasks as Claude Code.**

Current numbers of `main` against Pi Vanilla and Claude Code: [Benchmarks](#benchmarks).

## What is built in

- **Terminal UI:** animated header wordmark, capsule composer, tool cards for read, shell, diff and subagents, compact and diff views, sticky prompt with jump-to-end, chat margin, code blocks with copy, image preview, the `calm` status line (HUD) and the built-in themes `nycode-claro`, `nycode-escuro`, `nycode-noite`, `tokyo-night` and `mono`. Motion respects `NYCODE_REDUCED_MOTION` and `NO_COLOR`.
- **Agent workflow:** `subagent` with fleet panel and model routing, `plan-mode` and `plan-gate`, `goal`, `todo`, `question`, `memory`, `git-checkpoint` with `/rewind`, `contexto` (per-session compaction limit), `travar-modelos`, `auto-resume`, `ponytail` and `ralph-loop`.
- **Tools and integrations:** `lsp`, `mcp`, `web_fetch`, `codemode`, `tool-search`, and `llama.cpp`.
- **Safety:** the native permission engine (on by default), hooks, notifications (`/notifications`) and diagnostics (`/diagnostico`, `/doctor`).
- **Lifecycle:** native `/restart` and `/update`, no wrapper script.
- **Resources:** rules, agents, skills, commands and helper scripts under `resources/`, at the lowest precedence, so your own files with the same name win.

## Install

Nycode ships as self-contained binaries (no Node.js, no `npm install`) on the [GitHub Releases](https://github.com/marcioazam/Nycode/releases) page. It is not published to npm. The latest release is the current beta.

Download the archive for your platform (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `windows-x64`, `windows-arm64`) with `SHA256SUMS`, check the hash and put `nycode` on your `PATH` (Linux x64 shown; Windows ships `nycode-<platform>.zip`):

```bash
b=https://github.com/marcioazam/Nycode/releases/latest/download
curl -fsSLO "$b/nycode-linux-x64.tar.gz"
curl -fsSLO "$b/SHA256SUMS"
grep " nycode-linux-x64.tar.gz\$" SHA256SUMS | sha256sum -c -
tar -xzf nycode-linux-x64.tar.gz
mkdir -p ~/.local/share/nycode ~/.local/bin
mv nycode ~/.local/share/nycode/current
ln -sfn ~/.local/share/nycode/current/nycode ~/.local/bin/nycode
nycode --version
```

Verify the build provenance with the [GitHub CLI](https://cli.github.com/) 2.49 or newer:

```bash
gh attestation verify nycode-linux-x64.tar.gz -R marcioazam/Nycode
```

`nycode update` does not replace a standalone binary in place: it prints the Releases URL of the new version.

**From source** (Node.js 22.19 or newer; `--ignore-scripts` is safe, no lifecycle script is needed):

```bash
git clone https://github.com/marcioazam/Nycode.git
cd nycode
npm ci --ignore-scripts
npm run build
node packages/coding-agent/dist/bundle/cli.js
```

`./nycode-test.sh` runs Nycode from the sources without building.

## First run

```bash
cd /path/to/project
nycode
```

Inside Nycode, `/login` (or `nycode auth login <provider>` outside it) connects a subscription or an API key. `?` lists the shortcuts, `/` the commands and `!` runs a shell command. The [documentation](packages/coding-agent/docs/) covers setup and usage in full.

## Where your configuration lives

Your configuration has one home: **`~/.nycode/agent`** (or `NYCODE_CODING_AGENT_DIR`). Nycode does not read the home directory of another tool or agent, and the home directory is never treated as a project.

| Path | What it holds |
|---|---|
| `settings.json` | Settings, including `hooks`, `env`, `statusLine` and `permissions` |
| `AGENTS.md` | Your global instructions (the personal overlay goes here) |
| `rules/`, `skills/`, `agents/`, `commands/`, `output-styles/`, `themes/`, `extensions/` | Your own resources; each wins over the embedded one of the same name |
| `mcp.json`, `lsp.json`, `keybindings.json`, `local.env` | Integrations, keys and the environment file (mode 0600) |
| `plugins/` | Status-line state and optional plugins (`plugins/claude-hud/config.json`) |
| `sessions/`, `memory/`, `plans/` | Your history |

Projects add `.nycode/` and the instruction files of the repository (`AGENTS.md`, `CLAUDE.md`); configuration that can run code or reach the prompt loads only after you trust the project. Machine-wide policy, when an administrator deploys one, is read from `/etc/nycode/managed-settings.json` (`/Library/Application Support/Nycode/` on macOS, `C:\Program Files\Nycode\` on Windows). See [settings](packages/coding-agent/docs/settings.md).

## Permissions

The **native TypeScript permission engine** (`permissions.engine: "native"`, the only engine) checks every tool call before it runs and blocks when it fails ([security](packages/coding-agent/docs/security.md), [SECURITY.md](SECURITY.md)):

- **Modes:** `ask` (default), `auto` and `plan`. Bypass (`--bypass`, `--safe`, `NYCODE_BYPASS_PERMISSIONS`, `local.env` or `permissions.bypass`; precedence flag > env > `local.env` > `settings.json` > off) approves the `ask` prompts and nothing else.
- **Always denied, bypass or not:** destructive filesystem commands (shell forms such as `bash -c`, `eval` and `$()` are re-parsed), download-and-execute pipelines, writes to disk devices, force-push to `main`, `git commit|push|merge --no-verify`, `gh pr merge --admin`, and reads of `.env*` and credential files.
- **Not a sandbox:** it guards against mistakes, not against an adversary. For hard isolation see the four patterns in [containerization](packages/coding-agent/docs/containerization.md) (Gondolin micro-VM, plain Docker, Docker Sandboxes, OpenShell).

## Benchmarks

This section shows only the current state of `main`; older rounds and comparisons stay in [`docs/bench/`](docs/bench/). A difference whose interval crosses zero is reported as "not shown", never as a win. Every pull request that changes agent behavior must pass the `bench-pr` gate (accuracy not worse than `main`, cost at most 10% higher) before it merges; see [docs/bench/RUNBOOK.md](docs/bench/RUNBOOK.md).

### `main` baseline

<!-- bench:base -->
- **Current `main` baseline (2026-12-02, Nycode 2.0.3, `bc9519f`):** 420 of 432 runs pass; mean per-task pass rate 97.6% (90% interval 95.2% to 99.4%, task bootstrap) on 42 tasks, US$ 12.55 in total. It estimates accuracy on this fixed task set, not general accuracy. 4 tasks were re-measured by later pull requests. The `bench-pr` gate compares every pull request against it.
<!-- /bench:base -->

The 42 tasks: 16 internal behavior and security cases (S1), 12 planning cases (S4), 10 multi-module cases (S5) and 4 Terminal-Bench 2.0 tasks (S2, the only external suite; its task files match the official `laude-institute/terminal-bench-2` commit `69671fba` byte for byte). Notes: [docs/bench/baseline-main-2026-12-02.md](docs/bench/baseline-main-2026-12-02.md).

### Latest `bench-pr` round

Ratios are paired against the `main` baseline. After a PASS, `bench-pr` commits the round to the pull request itself (`docs/bench/rounds/`, this line and the baseline above), so the merge carries current data; `python3 -m bench.cli publish --check` fails CI when this README drifts from those files.

<!-- bench:rounds -->
| PR | Head | Date | Verdict | Accuracy vs base (interval) | Cost vs base | Turns vs base | Look | Runs live / reused | Spend |
|---|---|---|---|---|---|---|---|---|---|
| #503 | `5223b05` | 2026-12-02 | PASS | -0.4 to +4.0 pp (90%) | 1.010x | 1.00x | 2 | 180 / 0 | US$ 4.39 |
<!-- /bench:rounds -->

### Against Pi Vanilla and Claude Code

Latest comparison: Nycode `main` at `0d39431` (2026-11-25), Claude Sonnet 5.5. Claude Code 2.1.323 and pi 1.5.2 are the stored references, not re-run (10 days apart, not paired in time). Source: [docs/bench/sota-2026-11-25.md](docs/bench/sota-2026-11-25.md). Replace this table when a newer comparison runs.

| Suite | Nycode | Pi Vanilla | Claude Code |
|---|---|---|---|
| 42 tasks: solved | 95.6% | **97.6%** | 95.2% |
| 42 tasks: cost (sum of per-task means) | US$ 1.58 | **US$ 1.32** | US$ 3.38 |
| 12 harder tasks (36 runs): solved | 35 of 36 | 32 of 36 | **36 of 36** |
| 12 harder tasks: cost | **US$ 1.70** | US$ 1.77 | US$ 2.62 |

- **Accuracy:** tie with Claude Code (+0.4 points on 42 tasks, 90% interval -4.4 to +7.9; -1 run in 36 on the harder suite). Against Pi Vanilla: -2.0 points on 42 tasks (-6.3 to +3.2, not shown) and +8.3 points on the harder suite (0.0 to +13.9).
- **Cost:** 0.47x of Claude Code on 42 tasks and 0.65x on the harder suite; 0.96x of Pi Vanilla on the harder suite and about 1.0x on the local suites (1.2x overall, driven by 4 single-run Terminal-Bench tasks).

### Limits

- One model, one machine, Python-heavy tasks; 38 of the 42 tasks are this project's own and S4 and S5 are close to saturated, so the gate separates cost and turns better than accuracy, and differences under about 6 points cannot be resolved.
- The references are stored runs, not interleaved with the Nycode arm; the auth modes differ between arms (subscription login for Nycode and Claude Code, API key for Pi Vanilla).
- Wall-clock time is not gated (it depends on API and machine load).

### Reproduce

The runner is in [`bench/`](bench/); its arms (`pi-vanilla`, `cc-vanilla` and `nycode`) are in [`bench/arms.toml`](bench/arms.toml). Real rounds spend model tokens, are capped by `--budget-usd` and need the credentials described in the [runbook](docs/bench/RUNBOOK.md). The commands below are dry runs and spend nothing:

```bash
python3 bench/run.py run --arm nycode --tier baseline --model claude-sonnet-5-5 --budget-usd 40 --dry-run  # the 42 tasks
python3 bench/run.py run --arm nycode --tier hard --model claude-sonnet-5-5 --budget-usd 40 --dry-run      # the harder suite
```

## Packages

| Package | Description |
|---------|-------------|
| **[@nycode/coding-agent](packages/coding-agent)** | The interactive coding agent CLI |
| **[@nycode/agent-core](packages/agent)** | Agent runtime with tool calling and state management |
| **[@nycode/ai](packages/ai)** | Unified multi-provider LLM API (OpenAI, Anthropic, Google and more) |
| **[@nycode/tui](packages/tui)** | Terminal UI library with differential rendering |
| **[@nycode/mcp](packages/mcp)** | Standalone Model Context Protocol client |
| **[@nycode/codemode](packages/codemode)** | Sandboxed JavaScript execution whose only capability is calling injected tools |
| **[@nycode/schema](packages/schema)** | JSON Schema validation without `eval`: drafts 2020-12 and 7, compiled into plain closures |
| **[@nycode/chord](packages/chord)** | Object runtime for apps across processes: contracts, documents, a store, links, plugins with hot reload, HTTP, workers, web and terminal clients |
| **[@nycode/durable](packages/durable)** | Durable conversation, task and document runtime |
| **[@nycode/env](packages/env)** | Remote execution environments for Durable: a small daemon deployed over SSH and its client |
| **[@nycode/telemetry](packages/telemetry)** | Vendor-neutral telemetry contracts, reference adapter, conformance tests and typed schemas |

## Development

```bash
npm install --ignore-scripts  # Install all dependencies without running lifecycle scripts
npm run build         # Refresh model data, then build all packages
npm run build:offline # Rebuild using existing model data without network access
npm run check         # Lint, format, and type check
./test.sh            # Run tests (skips LLM-dependent tests without API keys)
./nycode-test.sh         # Run nycode from sources (can be run from any directory)
```

### Using local packages outside the monorepo

Build every public package into one coherent local artifact set:

```bash
npm run pack:packages -- --out .artifacts/nycode-packages
```

This refreshes model data before building `nycode-ai`. To avoid network access when
model data is already hydrated, pass `--offline-model-data`.

Then configure an external project to consume one package and resolve all of
its Nycode dependencies from the same artifact set. npm is the default:

```bash
node scripts/package-install/use-local-packages.mjs \
  --manifest .artifacts/nycode-packages/manifest.json \
  --consumer ../my-project \
  --package @nycode/durable \
  --package @nycode/agent-core
cd ../my-project
npm install --ignore-scripts
```

For a pnpm project, point `--consumer` at the workspace root:

```bash
node scripts/package-install/use-local-packages.mjs \
  --manifest .artifacts/nycode-packages/manifest.json \
  --consumer ../my-project \
  --package @nycode/agent-core \
  --package-manager pnpm
cd ../my-project
pnpm install --ignore-scripts
```

Repeat `--package` for each direct dependency. The command updates the
consumer's `package.json` with content-addressed local `file:` references. It
writes transitive overrides to `package.json` for npm or `pnpm-workspace.yaml`
for pnpm. Keep the artifact directory available while installing or updating
the consumer. Re-run both commands after changing Nycode source.

## Building standalone binaries

The binaries on the [Releases](https://github.com/marcioazam/Nycode/releases) page are built by the `publish.yml` workflow with this script. To build them from a checkout, hydrate the model data and run the build script:

```bash
npm ci --ignore-scripts
npm run hydrate:model-data
./scripts/build-binaries.sh --skip-install --platform linux-x64 --out "$PWD/out"
```

The script builds the executable with its runtime assets for the platform you name (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `windows-x64`, `windows-arm64`; all of them when `--platform` is omitted). Pass `--offline-model-data` to use the bundled model data instead of refreshing it. `./scripts/build/create-source-archive.sh --version <version> --ref <git-ref> --out <archive.tar.gz>` creates the deterministic source archive that releases carry.

## Security and quality gates

Every pull request and push to `main` is verified by SHA-pinned, least-privilege GitHub Actions workflows:

| Workflow | What it verifies |
| --- | --- |
| [`ci.yml`](.github/workflows/ci.yml) | Offline/online build, Biome lint/format, `tsc --noEmit`, pinned deps, entry-graph budgets, `install-lock` sync, changelog immutability, full workspace test suites (`coding-agent`, `chord`, `durable`, `other` including Rust `nycode-env` daemon) and MCP conformance |
| [`ci-static.yml`](.github/workflows/ci-static.yml) | Python (`ruff`, `mypy --strict`, `pytest` + `diff-cover >= 80%`), Shell (`shellcheck`, `shfmt`), Markdown (`markdownlint`), fork seam inventory (`seams 25/25 --strict`), residue/scope gates, structure budgets and mutation checks |
| [`ci-security.yml`](.github/workflows/ci-security.yml) | Hardened runner (`egress-policy: block`) running `gitleaks`, `trufflehog`, `semgrep`, `osv-scanner`, `actionlint` and `zizmor` |
| [`codeql.yml`](.github/workflows/codeql.yml) | GitHub CodeQL SAST across `javascript-typescript`, `python` and `actions` |
| [`dependency-review.yml`](.github/workflows/dependency-review.yml) | GitHub Dependency Review on pull requests (fails on `high`+ advisories) |
| [`scorecard.yml`](.github/workflows/scorecard.yml) | OpenSSF Scorecard supply-chain score with SARIF upload and published results |
| [`npm-audit.yml`](.github/workflows/npm-audit.yml) | Daily production dependency audit, `npm audit signatures --omit=dev` and recursive OSV scan |
| [`publish.yml`](.github/workflows/publish.yml) | Deterministic source archive, 6-platform standalone binaries, cross-OS smoke tests (Linux, macOS, Windows), `SHA256SUMS` and keyless SLSA build-provenance attestations |
| [`merge-policy.yml`](.github/workflows/merge-policy.yml) | Enforces squash merges for normal PRs and merge commits only for upstream syncs (D-07) |

Branch protection on `main` (ruleset `main`): no deletion, no force push, squash or merge only, conversations resolved,
and these required checks on the up-to-date head: `build-check`, `test (coding-agent)`, `test (durable)`,
`test (chord)`, `test (other)`, `mcp-conformance`, `ci-static`, `ci-security` and `instruction-budget`. It requires
0 approving reviews (owner decision 2026-11-24): this is a single-maintainer repository, so the checks are the gate,
not a review count nobody else can satisfy.

See [SECURITY.md](SECURITY.md) for the threat model, scope and private vulnerability reporting, and [SUPPORT.md](SUPPORT.md) for where to get help.

## Supply-chain hardening

We treat npm dependency changes as reviewed code changes.

- Direct external and internal workspace dependencies are pinned to exact versions, enforced by `npm run check:pinned-deps`.
- `.npmrc` sets `save-exact=true` and `min-release-age=2` to avoid same-day dependency releases during npm resolution; `.github/dependabot.yml` applies a 7-day cooldown and groups only `minor`/`patch` npm updates (breaking majors arrive via upstream syncs; security updates stay enabled).
- `package-lock.json` is the dependency ground truth. Pre-commit blocks accidental lockfile commits unless `NYCODE_ALLOW_LOCKFILE_CHANGE=1` is set.
- `npm run check` verifies pinned direct deps, native TypeScript import compatibility, and the generated coding-agent install lock.
- `packages/coding-agent/install-lock/` is generated from the root lockfile to pin transitive dependencies for release installs, and `npm run check` fails when it is out of date. The npm package does not pin transitive dependencies.
- Nycode is not published to npm. Releases are GitHub Releases of this repository with `SHA256SUMS` and build-provenance attestations (`gh attestation verify <file> -R marcioazam/Nycode`). `npm run pack:packages` and `npm run release:local` build and smoke-test the tarballs locally.
- `nycode update` installs with `--ignore-scripts`.
- CI installs with `npm ci --ignore-scripts`, and a scheduled GitHub workflow (`npm-audit.yml`) runs a production dependency audit and `npm audit signatures --omit=dev`.
- Install lock generation has an explicit allowlist for dependency lifecycle scripts; new lifecycle-script deps fail checks until reviewed.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines and [AGENTS.md](AGENTS.md) for project rules (for humans and agents alike).

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
