# L13B+L13C (merged): scripts/ inteiro exceto ci/ e harness/

Lanes L13B e L13C fundidas em 2026-12-04 após o reagrupamento de `scripts/` em subdiretórios por conceito, que
invalidou a divisão a-f/g-z. Prefixo dos achados: `U13BC`. Escopo: todo arquivo sob `scripts/` exceto
`scripts/ci/**` e `scripts/harness/**` (L13A) — arquivos da raiz de `scripts/` e
`scripts/{biome,browser-smoke,build,changelog,checks,dependencies,dev,fixtures,fork,model-catalog,package-artifacts,package-install,release,session-core,session-reports}/**`. 86 arquivos, ~13.500 linhas.

## Diário

- 2026-12-04 (merge): relatório reaberto cobrindo as duas lanes; inventário refeito pelo layout novo.
- 2026-12-04 (baseline): `node --test scripts/*/*.test.mjs scripts/*/*.test.ts` 90/90 pass; pytest 25/25 pass.
- 2026-12-04 (leitura): todos os 86 arquivos lidos por completo (fontes e testes), em lotes. Verificação de paths
  quebrados pelo reagrupamento: nenhum import ou referência `scripts/<nome-plano>` sobrou; package.json já aponta
  para os subdiretórios.
- 2026-12-04 (fixes): U13BC-001 (red→green), U13BC-002 (red→green via gate), U13BC-003, U13BC-004, U13BC-005.
- 2026-12-04 (final): node --test 91/91 pass; pytest 25/25; tsc plano 0 erros em scripts/; strict 0 erros em
  scripts/; biome limpo nos arquivos cobertos; bash -n e shellcheck limpos nos 10 shell scripts; estrutura 0
  violações nos paths próprios.

## Inventário

Todos os arquivos lidos (sim em todos). Contagens de linhas no estado atual:

| grupo | arquivos | observação |
|---|---|---|
| raiz de scripts/ | biome-check.mjs, build-binaries.sh, check-leaks.sh, check-refs.py, package-files.mjs, release.mjs, sync-versions.js, refs-allow.txt | 7 de código + 1 dado |
| scripts/biome, scripts/fixtures | model-type-comparison.grit, leak/clean.txt | dados/plugins |
| scripts/browser-smoke | 4 arquivos | lidos |
| scripts/build | build-binaries.test.mjs, build-coding-agent-bundle.mjs, create-source-archive.sh, smoke-test-codemode-binary.mjs | lidos |
| scripts/changelog | check-released-changelogs.mjs + teste | lidos |
| scripts/checks | 7 de código + baseline json + regressions/ (2 testes py) | lidos |
| scripts/dependencies | check-entry-graphs, check-pinned-deps(+t), check-runtime-deps(+t), npm-audit | lidos |
| scripts/dev | auto-nycode.sh, nycode-no-env.test.mjs, profile-coding-agent-node.mjs(+t) | lidos |
| scripts/fork | 7 de código + seams.txt + tests/ (3) | lidos |
| scripts/model-catalog | 6 arquivos | lidos |
| scripts/package-artifacts | 7 arquivos | lidos |
| scripts/package-install | 7 arquivos | lidos |
| scripts/release | 7 arquivos | lidos |
| scripts/session-core | 6 arquivos | lidos |
| scripts/session-reports | 6 arquivos | lidos |

## Achados

| id | severidade | arquivo:linha | evidência | fix | status |
|---|---|---|---|---|---|
| U13BC-001 | high | scripts/session-reports/context-cost-stats.ts:94 | lookup de um cwd só lia o diretório legado `--<slug>--`; SessionManager escreve em `--<slug>-<sha256_12>--` (encodeSessionDir de cost.ts, confirmado em ~/.nycode/agent/sessions), logo o relatório saía vazio para qualquer sessão atual sem `--all-cwds`. Irmãos cost.ts/stats.ts/session-transcripts.ts já usavam findMatchingSessionFiles (bug da mesma classe, D10, já corrigido neles) | usar findMatchingSessionFiles no caso de um cwd | corrigido |
| U13BC-002 | medium | scripts/fork/seams.txt:32 | K25 listava `packages/env/daemon/src/sys/unix.rs`, que virou o diretório `sys/unix/`; check-seams.sh falha fechado (`[ -e ] && grep \|\| found=0`), então a seam K25 estava quebrada:`seams 22/25` com todas as outras 7 entradas de K25 com o marcador presente | path atualizado para `packages/env/daemon/src/sys/unix` (diretório, busca recursiva) | corrigido |
| U13BC-003 | low | scripts/dependencies/check-entry-graphs.mjs:76 | comentário citava `transports/redirect.ts`; o arquivo é `transports/http/same-origin-fetch.ts` (comentário drifted, STALE do check-path-fragments) | comentário corrigido | corrigido |
| U13BC-004 | low | scripts/model-catalog/model-catalog-protocol.ts:134 | único erro strict de scripts/ (`noUncheckedIndexedAccess`): `userAgent[index]` é `string \| undefined` dentro de loop que garante o índice | `charAt(index)` — idêntico em faixa, tipa `string` | corrigido |
| U13BC-005 | low | scripts/session-core/session-transcripts.ts:23 | non-null assertion `c.text!` (o filter provava, mas sem narrowing) | flatMap com narrow `typeof c.text === "string"` | corrigido |

Falsificados / verificados sem ação:

- `scripts/fork/post.sh:9` cita `scripts/preview-packages.test.mjs` (STALE do check-path-fragments): correto como
  está — post.sh roda contra a árvore do upstream (earendil-works/pi), não contra este repositório; o arquivo
  existe na árvore upstream.
- check-leaks.sh scan_gitleaks roda o gitleaks duas vezes por scan (warn para output, error para rc): custo, não bug.
- Nenhum path quebrado pelo reagrupamento: imports relativos `../..` já estavam ajustados, package.json e CI já
  apontam para os subdiretórios; testes validam os caminhos (baseline verde antes de qualquer edição).
- build-binaries.sh, create-source-archive.sh, auto-nycode.sh, fork/*.sh: quoting e exit codes revisados; as
  proteções de `--out` têm testes (build-binaries.test.mjs). shellcheck limpo nos 10 shell scripts.

## TDD

- U13BC-001: teste `finds sessions of one cwd in the hashed SessionManager directory` (context-cost-stats.test.ts).
  Red: `✖ finds sessions of one cwd in the hashed SessionManager directory` (pass 7, fail 1 — sessions 0 sem o fix).
  Green: `ℹ pass 8 / ℹ fail 0`.
- U13BC-002: red = `bash scripts/ci/seams/check-seams.sh` → `K25: marker ... missing` e `seams 22/25`;
  green = K25 some da lista de falhas, `seams 23/25` (K6 e K18 falham por arquivos em packages/, fora do escopo,
  em integração por outras lanes — resource-loader.ts e settings-manager.ts sem o marcador).
- U13BC-004/005: fixes de tipagem sem mudança de comportamento; suite protocol (8/8) e session-transcripts (4/4) verdes.

## Estrutura

Antes e depois: 0 violações nos paths próprios (`structure.py` não imprime nada para scripts/ fora de ci/harness).
Todos os arquivos abaixo de 800 linhas (maior: profile-coding-agent-node.mjs, 705); todos os diretórios com no
máximo 7 arquivos de código diretos. Nenhuma movimentação necessária: o reagrupamento por conceito já estava
coeso e dentro dos limites.

## Mapa de renomeações

(vazio — nenhum arquivo movido)

## Tipagem estrita

Antes: 1 erro strict em scripts/ (model-catalog-protocol.ts:135, noUncheckedIndexedAccess). Depois: 0 erros em
scripts/ no plano e no strict (`--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride
--noFallthroughCasesInSwitch`). Escolha: `charAt` no índice garantido pelo loop (sem cast, sem `!`).

## Testes

- node --test scripts/*/*.test.mjs scripts/*/*.test.ts: antes 90/90 pass; depois 91/91 pass (+1 teste de regressão).
- pytest (check-refs, emoji-spans, fork image/rename): antes 25/25; depois 25/25.
- bash -n + shellcheck nos 10 shell scripts: limpos.
- biome: limpo nos arquivos cobertos pela config (model-catalog-protocol*.ts; o restante de scripts/ é ignorado
  pelo biome.json por decisão do repositório).
- Coverage: não medida — scripts/ não entra no pipeline de coverage do repositório (node --test sem instrumentação);
  os arquivos alterados têm testes comportamentais dedicados que passam.

## Achados herdados

| id | marca no plano | veredito | evidência |
|---|---|---|---|
| S09-S3 (tool-stats XSS) | FIXED 4836b205a | corrigido de fato | serializeJsonForScript escapa `<>&` U+2028/29; teste "escapes script-closing..." verde |
| S09R0-1 (profile TUI) | FIXED 9b3008773 | corrigido de fato | runTuiBenchmarkRun mede até o readiness marker; teardownMs separado; 3 testes verdes |
| S09R0-3 (summaries velhos) | FIXED 12ec167c2 | corrigido de fato | limpeza de summaries stale + 2 testes dedicados verdes |
| S09R0-4 (sanitização terminal) | FIXED 4836b205a | corrigido de fato | sanitizeTerminalText + teste de ANSI/OSC/C1 verde |
| S09R0-5/R0-6 (contextWindow) | FIXED 12ec167c2 | corrigido de fato | testes S09R0-5/6 em session-context-stats.test.mjs verdes |
| S09R1-001/R1-003 (cost.ts) | FIXED 12ec167c2 | corrigido de fato | testes S09R1-001/003 em cost.test.ts verdes |
| S09R1-002 (encoding do dir) | FIXED a1f0edad2 | corrigido de fato | encodeSessionDir com hash + testes verdes |
| S09R1-004 (createRequire alias) | FIXED bd84331d0 | corrigido de fato | requireFns/createRequireFns + testes verdes |
| S09R1-005 (lockfile gate) | FIXED f3e3432f9 | corrigido de fato | isWorkspaceMetadataOnlyChange + 5 testes verdes |
| S09R1-008 (hash do pipeline) | FIXED a1f0edad2 | corrigido de fato | pipeline hash inclui update-lock.mjs; test_image.py verde |
| S09-S4 (build-binaries --out) | FIXED a1f0edad2 | corrigido de fato | validate_output_dir + marker + 3 testes verdes |
| S09R0-7 (percent-encoding) | FIXED a1f0edad2 | corrigido de fato | teste extract S09R0-7 verde |
| T09R0-4 (preview-packages) | FIXED 9b93bc2d6 | obsoleto | scripts/preview-packages.(mjs\|test.mjs) não existe mais no repositório |
| T09R0-6 (UA wall-clock) | FIXED a1f0edad2 | corrigido de fato | teste agora inspeciona o scanner linear no fonte, sem limiar de tempo; verde |

## Ripples fora do escopo

Nenhum ripple exigido pelas correções. Observação fora do escopo: check-seams.sh reporta K6/K18 sem marcador em
`packages/coding-agent/src/core/resources/resource-loader.ts` e `.../settings/settings-manager.ts` (arquivos de
packages/, possivelmente em integração por outras lanes neste worktree).

## Candidatos a teste de propriedade

Nenhum — nenhum parser/sanitizer/serializer novo foi criado; fast-check não é dependência resolvível da raiz de
scripts/.

## O que não foi feito e por quê

- Nenhuma renomeação/movimentação: o layout por conceito já está coeso e dentro dos limites de estrutura; mover
  seria churn sem ganho.
- Coverage não medida (ver seção Testes).
