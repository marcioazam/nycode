# L13B: scripts/ raiz (a-f) e plano de layout de scripts/

> **MERGED (2026-12-04):** esta lane foi fundida em `13c-scripts-root-g-z-fork.md` (agora cobre L13B+L13C,
prefixo `U13BC`), porque o reagrupamento de `scripts/` em subdiretórios por conceito invalidou a divisão a-f/g-z.

Lane L13B, prefixo de achados `U13B`. Branch `epic/codebase-review-2026-12-01`, HEAD inicial `6fe7959d`.
Escopo próprio: arquivos de código diretamente em `scripts/` cujo nome começa com a-f (32 arquivos, 5261 linhas
com o JSON de baseline), mais `scripts/biome/` e `scripts/fixtures/`. Fora do escopo: g-z e `scripts/fork` (L13C),
`scripts/ci` e `scripts/harness` (L13A).

## Diário

- 2026-12-01 (início): relatório criado; contratos lidos (contrato-de-lane.md, AGENTS.md). Próximo: ler o cabeçalho
  dos 78 arquivos de `scripts/` para o plano de layout (entregável 1), depois a revisão (entregável 2).

- 2026-12-01 (leitura 1): lidos agent-treeshake/browser/durable entries, auto-nycode.sh, biome-check.mjs, build-binaries.sh+test,
  build-coding-agent-bundle.mjs, check-browser-smoke, check-empty-catch(+test,+baseline), check-entry-graphs, check-leaks.sh,
  check-lockfile-commit(+test), check-model-catalog-compat, check-package-install, check-pinned-deps(+test),
  check-released-changelogs(+test), check-runtime-deps(+test), check-ts-relative-imports, coding-agent-smoke(+test),
  create-source-archive.sh, diff-model-catalog.mjs, biome/, fixtures/. Candidatos (a confirmar): check-leaks.sh scan_identifiers
  fail-open se rg falha (regex invalida), check-ts-relative-imports sem teste e cega a .tsx, check-entry-graphs sem teste,
  build-coding-agent-bundle regex importOAuthModule cega se nao casar. Proximo: ler check-refs.py, cost*, edit-tool-stats;
  depois plano de layout (entregavel 1).

## Inventário (arquivos próprios)

| Arquivo | Linhas | Lido | Achados |
|---|---|---|---|
| scripts/agent-treeshake-smoke-entry.ts | 13 | não | |
| scripts/auto-nycode.sh | 75 | não | |
| scripts/biome-check.mjs | 133 | não | |
| scripts/browser-smoke-entry.ts | 31 | não | |
| scripts/build-binaries.sh | 237 | não | |
| scripts/build-binaries.test.mjs | 100 | não | |
| scripts/build-coding-agent-bundle.mjs | 259 | não | |
| scripts/check-browser-smoke.mjs | 162 | não | |
| scripts/check-empty-catch.baseline.json | 29 | não | |
| scripts/check-empty-catch.mjs | 122 | não | |
| scripts/check-empty-catch.test.mjs | 65 | não | |
| scripts/check-entry-graphs.mjs | 209 | não | |
| scripts/check-leaks.sh | 233 | não | |
| scripts/check-lockfile-commit.mjs | 172 | não | |
| scripts/check-lockfile-commit.test.mjs | 119 | não | |
| scripts/check-model-catalog-compat.mjs | 142 | não | |
| scripts/check-package-install.mjs | 22 | não | |
| scripts/check-pinned-deps.mjs | 59 | não | |
| scripts/check-pinned-deps.test.mjs | 63 | não | |
| scripts/check-refs.py | 339 | não | |
| scripts/check-released-changelogs.mjs | 79 | não | |
| scripts/check-released-changelogs.test.mjs | 67 | não | |
| scripts/check-runtime-deps.mjs | 238 | não | |
| scripts/check-runtime-deps.test.mjs | 169 | não | |
| scripts/check-ts-relative-imports.mjs | 105 | não | |
| scripts/coding-agent-smoke.mjs | 51 | não | |
| scripts/coding-agent-smoke.test.mjs | 63 | não | |
| scripts/cost.test.ts | 344 | não | |
| scripts/cost.ts | 313 | não | |
| scripts/create-source-archive.sh | 161 | não | |
| scripts/diff-model-catalog.mjs | 245 | não | |
| scripts/durable-browser-smoke-entry.ts | 8 | não | |
| scripts/edit-tool-stats.mjs | 834 | não | |
| scripts/biome/model-type-comparison.grit | 16 | não | |
| scripts/fixtures/leak/clean.txt | 1 | não | |
