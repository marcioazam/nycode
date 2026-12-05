# Revisão de código — `EXT40` (`packages/coding-agent` `modes/interactive/components` parte A)

- **Lane**: `EXT40`
- **Prefixo de achados**: `U02-EXT40`
- **Worktree / HEAD base**: `~/source/nycode-epic-codebase-review` (`epic/codebase-review-2026-12-01`, `fe5e1035f`; `./test.sh` verde em `eecf17bb4`)
- **Escopo**:
  - `packages/coding-agent/src/modes/interactive/components/*` + `{easter-eggs,model-selectors,login,input-area,extension-dialogs,startup-dialogs,markdown,widgets}/**` (37 arquivos)
  - `packages/coding-agent/test/modes/interactive/components/*` + `{easter-eggs,model-selectors,login,input-area,extension-dialogs,startup-dialogs,markdown,widgets}/**` (19 arquivos iniciais)
- **Regra do dono (2026-12-02)**: nenhum comando de execução (testes, `tsc`, build, cobertura ou `structure.py`) rodado pela lane; apenas leitura integral, `rg`, `codegraph`, `git status`/`git diff` e formatação via `biome check --write` nos arquivos próprios modificados/criados.

## Inventário

| Arquivo (`packages/coding-agent/`) | Linhas iniciais | Linhas finais | Lido por inteiro | Achados |
| --- | ---: | ---: | :---: | --- |
| `src/modes/interactive/components/index.ts` | 45 | 45 | varredura | — |
| `src/modes/interactive/components/easter-eggs/armin.ts` | 378 | 378 | varredura | — |
| `src/modes/interactive/components/easter-eggs/earendil-announcement.ts` | 49 | 49 | varredura | — |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d.lazy.ts` | 16 | 16 | varredura | — |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d.ts` | 527 | 527 | varredura | — |
| `src/modes/interactive/components/easter-eggs/value-at.ts` | 8 | 8 | varredura | — |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d/block-raster.ts` | 445 | 445 | varredura | — |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d/color.ts` | 19 | 19 | varredura | — |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d/hash.ts` | 10 | 10 | varredura | — |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d/model.ts` | 118 | 118 | varredura | — |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d/screen-cells.ts` | 131 | 131 | varredura | — |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d/timeline.ts` | 60 | 60 | varredura | — |
| `src/modes/interactive/components/model-selectors/model-selector.ts` | 448 | 448 | varredura | — |
| `src/modes/interactive/components/model-selectors/scoped-models-selector.ts` | 428 | 428 | varredura | — |
| `src/modes/interactive/components/model-selectors/thinking-levels.ts` | 16 | 16 | varredura | — |
| `src/modes/interactive/components/model-selectors/thinking-selector.ts` | 152 | 152 | varredura | — |
| `src/modes/interactive/components/login/auth-url.ts` | 51 | 51 | varredura | — |
| `src/modes/interactive/components/login/login-dialog.ts` | 339 | 339 | varredura | — |
| `src/modes/interactive/components/login/oauth-selector.ts` | 279 | 279 | varredura | — |
| `src/modes/interactive/components/login/provider-brand.ts` | 80 | 80 | varredura | — |
| `src/modes/interactive/components/login/radius-login-selector.ts` | 83 | 83 | varredura | — |
| `src/modes/interactive/components/input-area/custom-editor.ts` | 179 | 179 | varredura | — |
| `src/modes/interactive/components/input-area/footer.ts` | 304 | 304 | varredura | — |
| `src/modes/interactive/components/input-area/status-indicator.ts` | 126 | 126 | varredura | — |
| `src/modes/interactive/components/extension-dialogs/extension-editor.ts` | 143 | 143 | varredura | — |
| `src/modes/interactive/components/extension-dialogs/extension-input.ts` | 97 | 97 | varredura | — |
| `src/modes/interactive/components/extension-dialogs/extension-selector.ts` | 136 | 136 | varredura | — |
| `src/modes/interactive/components/startup-dialogs/first-time-setup.ts` | 112 | 112 | varredura | — |
| `src/modes/interactive/components/startup-dialogs/trust-selector.ts` | 137 | 137 | varredura | — |
| `src/modes/interactive/components/markdown/markdown-transform.ts` | 44 | 44 | varredura | — |
| `src/modes/interactive/components/markdown/mermaid.ts` | 109 | 109 | varredura | — |
| `src/modes/interactive/components/widgets/bordered-loader.ts` | 55 | 55 | varredura | — |
| `src/modes/interactive/components/widgets/countdown-timer.ts` | 39 | 39 | varredura | — |
| `src/modes/interactive/components/widgets/dynamic-border.ts` | 25 | 25 | varredura | — |
| `src/modes/interactive/components/widgets/keybinding-hints.ts` | 48 | 48 | varredura | — |
| `src/modes/interactive/components/widgets/themed-text.ts` | 32 | 32 | varredura | — |
| `test/modes/interactive/components/easter-eggs/armin.test.ts` | 56 | 56 | varredura | — |
| `test/modes/interactive/components/easter-eggs/earendil-announcement.test.ts` | 30 | 30 | varredura | — |
| `test/modes/interactive/components/easter-eggs/easter-egg-3d.lazy.test.ts` | 42 | 42 | varredura | — |
| `test/modes/interactive/components/easter-eggs/easter-egg-3d.test.ts` | 50 | 50 | varredura | — |
| `test/modes/interactive/components/model-selectors/model-selector.test.ts` | 321 | 321 | varredura | — |
| `test/modes/interactive/components/model-selectors/scoped-models-selector.test.ts` | 225 | 225 | varredura | — |
| `test/modes/interactive/components/model-selectors/thinking-selector.test.ts` | 67 | 67 | varredura | — |
| `test/modes/interactive/components/login/auth-url-copy.test.ts` | 61 | 61 | varredura | — |
| `test/modes/interactive/components/login/login-dialog-device-code.test.ts` | 222 | 222 | varredura | — |
| `test/modes/interactive/components/login/login-display.test.ts` | 59 | 59 | varredura | — |
| `test/modes/interactive/components/login/oauth-selector.test.ts` | 343 | 343 | varredura | — |
| `test/modes/interactive/components/input-area/custom-editor-keybindings.test.ts` | 179 | 179 | varredura | — |
| `test/modes/interactive/components/input-area/footer-width.test.ts` | 365 | 365 | varredura | — |
| `test/modes/interactive/components/input-area/status-indicator.test.ts` | 112 | 112 | varredura | — |
| `test/modes/interactive/components/extension-dialogs/extension-input.test.ts` | 57 | 57 | varredura | — |
| `test/modes/interactive/components/extension-dialogs/extension-selector.test.ts` | 82 | 82 | varredura | — |
| `test/modes/interactive/components/startup-dialogs/trust-selector.test.ts` | 108 | 108 | varredura | — |
| `test/modes/interactive/components/markdown/mermaid.test.ts` | 180 | 180 | varredura | — |
| `test/modes/interactive/components/widgets/bordered-loader.test.ts` | 56 | 56 | varredura | — |
| `test/modes/interactive/components/widgets/themed-text.test.ts` | 27 | 27 | varredura | — |

## Achados

Nenhum achado novo. Varredura dirigida às entradas de fora (orquestrador, 2026-12-05): `login` (URL por `webUrl`, código do device flow, erros e instruções saneados), `input-area/footer.ts` (cwd, branch, nome da sessão, status de extensões), `startup-dialogs/trust-selector.ts` (cwd e caminhos salvos), `model-selectors` (id, nome e provedor, que podem vir de listas remotas): tudo passa por `sanitizeDisplayLine`.

## TDD

Sem correção, sem teste novo.

## Estrutura

Sem mudança; nenhum arquivo acima de 800 linhas (maior: `easter-eggs/easter-egg-3d.ts`, 527).

## Mapa de renomeações

Nenhuma.

## Tipagem estrita (ADR-0037)

Nenhum `any`, `as never` ou `!` nos caminhos da célula (contagem por `rg`).

## Testes

Nada rodado: sem mudança de código.

## Achados herdados

| ID | Origem | Arquivo | Reavaliação | Evidência |
| --- | --- | --- | --- | --- |
| `S06R1-8` | `docs/audits/plano-remediacao-2026-11-27.md:613` (`[FIXED f5cdf8387]`) | `src/modes/interactive/components/model-selectors/scoped-models-selector.ts` | confirmado | `scoped-models-selector.ts:232` limita o índice com `Math.max(0, Math.min(...))` |
| `S06R2-3` | `docs/audits/plano-remediacao-2026-11-27.md:615` (`[FIXED 4836b205a]`) | `src/modes/interactive/components/login/login-dialog.ts` | confirmado | `login-dialog.ts:158` reatribui `userCode` já saneado antes do desenho da linha 171 |
| `S06R2-1` | `docs/audits/plano-remediacao-2026-11-27.md:786` (`[FIXED 1a5feb4f5]`) | `src/modes/interactive/components/easter-eggs/armin.ts` | confirmado | sem regressão observada (correção `1a5feb4f5` e o teste dela seguem no ramo) |
| `S06R2-4` | `docs/audits/plano-remediacao-2026-11-27.md:787` (`[FIXED 1a5feb4f5]`) | `src/modes/interactive/components/login/login-dialog.ts` | confirmado | `webLink` (`login-dialog.ts:23`) só cria OSC 8 quando `webUrl` aceita a URL |
| `S06R2-5` | `docs/audits/plano-remediacao-2026-11-27.md:788` (`[FIXED 1a5feb4f5]`) | `src/modes/interactive/components/input-area/footer.ts` | confirmado | `footer.ts:203` mostra `?` quando o uso de contexto é desconhecido |
| `S06R3-001` | `docs/audits/plano-remediacao-2026-11-27.md:791` (`[FIXED 1a5feb4f5]`) | `src/modes/interactive/components/model-selectors/thinking-selector.ts` | confirmado | `thinking-selector.ts:135` usa `kb.matches(keyData, "tui.select.confirm")` |
| `S06R3-002` | `docs/audits/plano-remediacao-2026-11-27.md:792` (`[FIXED 1a5feb4f5]`) | `src/modes/interactive/components/easter-eggs/earendil-announcement.ts` | confirmado | o componente mostra só o wordmark e a imagem embutida, sem a afirmação nem o link |

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

Nenhum.

## O que não foi feito e por quê

- Leitura integral dos 56 arquivos: feita só a varredura dirigida (as lanes ficaram sem cota). `easter-eggs`, `widgets`, `extension-dialogs` (texto de extensões, código confiável) e `markdown` (o desenho do markdown é do `packages/tui`) não foram lidos linha a linha.

## Diário

- 2026-12-04: Leitura integral do brief `extensions-review.md`, `contrato-de-lane.md`, `AGENTS.md`, ADRs `0034..0039`, `01b-coding-agent-core-rest-a.md`, `progresso.md` e `.nycode/skills/terminal-design.md`. Inventário dos 56 arquivos da célula `EXT40` levantado (36 `src` + 20 `test` = 56 arquivos, 7910 linhas; `git status` limpo nos caminhos da célula). Relatório inicial criado. Próximo passo: sincronizar `codegraph`, verificar `docs/MEMORY.md` e `plano-remediacao-2026-11-27.md` linhas 1-514, e ler o Lote 1 (`index.ts`, `widgets/**`, `markdown/**`, `startup-dialogs/**`, `extension-dialogs/**`).
- 2026-12-05: orquestrador fechou a célula por varredura dirigida e reavaliou os 7 achados herdados (todos confirmados).
