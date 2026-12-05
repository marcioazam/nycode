# Relatório de Revisão — Célula EXT37 (`extensions/transcript-rendering` — parte 2)

- **Célula**: `EXT37`
- **Worktree**: `~/source/nycode-epic-codebase-review` (branch `epic/codebase-review-2026-12-01`, `HEAD` `fe5e1035f`)
- **Prefixo de achados**: `U02-EXT37`
- **Escopo**: `packages/coding-agent/{src,test}/extensions/transcript-rendering/{*,tools/**,plan/**,subagents/**,header/**,icons/**,tool-headers/**}` (excluindo subdiretórios de `EXT36`: `motion/**`, `question/**`, `mcp/**`, `memory/**`, `frame/**`, `run/**`)

## Inventário

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| `packages/coding-agent/src/extensions/transcript-rendering/compact.ts` | 115 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/diff.ts` | 346 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/header.ts` | 209 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/icons.ts` | 330 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/index.ts` | 217 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/plan/execute-message.ts` | 105 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/plan/index.ts` | 39 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/plan/plan-complete.ts` | 140 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/plan/plan-state.ts` | 70 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/plan/progress-block.ts` | 158 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/subagents/status.ts` | 89 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/subagents/subagent-card.ts` | 465 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/tool-headers/edit-header-background.ts` | 24 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/tool-headers/read-chips.ts` | 131 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/tools.ts` | 41 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/tools/base.ts` | 170 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/tools/builtin.ts` | 572 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/tools/other-tools.ts` | 552 | sim (orquestrador) | ver achados |
| `packages/coding-agent/src/extensions/transcript-rendering/working.ts` | 254 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/compact.test.ts` | 237 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/diff.test.ts` | 384 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/header/header-visibility.test.ts` | 54 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/header/header.test.ts` | 450 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/icons/icon-preferences.test.ts` | 61 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/icons/icons.test.ts` | 328 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/icons/index-icon-settings.test.ts` | 29 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/index.test.ts` | 287 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/plan/index.test.ts` | 80 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/plan/plan-message-and-progress.test.ts` | 351 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/theme-contrast.test.ts` | 240 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/cache.test.ts` | 130 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/calls/call-status-and-time.test.ts` | 500 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/calls/call-subagent-and-question.test.ts` | 735 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/calls/shell-card-background-and-dissolve.test.ts` | 480 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/calls/shell-card-layout.test.ts` | 453 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/cards/answer-block.test.ts` | 126 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/cards/mcp-line.test.ts` | 164 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/cards/memory-line.test.ts` | 196 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/cards/plan-complete.test.ts` | 228 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/cards/result-frame.test.ts` | 273 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/cards/run-strip.test.ts` | 120 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/cards/subagent-card.test.ts` | 432 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/read-chips.test.ts` | 270 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/resolver.test.ts` | 21 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/tool-render-fixtures.ts` | 147 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/tools/tools.test.ts` | 763 | sim (orquestrador) | ver achados |
| `packages/coding-agent/test/extensions/transcript-rendering/working.test.ts` | 345 | sim (orquestrador) | ver achados |

## Achados

Revisão concluída pelo orquestrador em 2026-12-05 (a lane caiu sem cota de Gemini antes de registrar achados).

| ID | Sev. | Arquivo | Achado | Correção |
| --- | --- | --- | --- | --- |
| U02-EXT37-001 | alta | `tools/base.ts` | `describe()` desenhava o `pattern` e a pasta (`path`) de grep e find, argumentos do modelo, sem sanitizar: OSC 52, limpeza de tela e bidi chegavam ao terminal | `plano` (`sanitizarTextoPlano` numa linha) no padrão e em `relPath`, cujos três usos são de exibição |
| U02-EXT37-002 | alta | `tools/builtin.ts` | o cabeçalho do edit desenhava a pasta (`fileDir`) do caminho do modelo crua; só o nome passava por `linkArquivo` | coberto por `relPath` (001) |
| U02-EXT37-006 | alta | `plan/plan-state.ts` | as etapas do plano (entrada `plan-mode` e a linha `Start with:`, texto do modelo) iam cruas para `execute-message.ts` | sanitizadas na extração (`etapasDe`, `planoDoTexto`) |
| U02-EXT37-007 | alta | `tools/other-tools.ts` | o resultado do `run` (final da saída de um processo arbitrário, o nome e o texto não reconhecido) era desenhado cru quando expandido | `sanitizarTextoPlano` sobre o texto do resultado, uma vez, antes do parse |
| U02-EXT37-008 | média | `tools/builtin.ts` | a primeira linha do erro das ferramentas (ecoa caminho do modelo ou texto de arquivo) saía crua em `errorComponent` e no `erro` da moldura | `primeiroErro` sanitiza; o corpo do bash continua em `sanitizarExibicao` (mantém as cores SGR, intencional) |
| U02-EXT37-003 | baixa | `tools/builtin.ts`, `tools/other-tools.ts`, `tool-headers/read-chips.ts` | 12 `as never` desnecessários (os temas locais são subconjuntos estruturais com `get*Ansi` opcionais) | removidos; `tsc` 0 |
| U02-EXT37-004 | baixa | `plan/plan-state.ts` | `type Entrada = Record<string, any>` (regra do repo: sem `any`) | `Record<string, unknown>`; `Date.parse(String(e.timestamp))` |
| U02-EXT37-005 | média | `index.ts`, `header.ts`, `plan/index.ts` | 14 `as never` na fronteira dos patches de protótipo de componentes do Nycode (`CustomMessageComponent`, `UserMessageComponent`, `AssistantMessageComponent`, `TUI`, `ThemeColor`) | **pendente**: removê-los dá 14 erros reais de tipo; pede tipar os patches (fora do mínimo desta célula) |
| U02-EXT37-009 | média | `plan/progress-block.ts` (158 linhas) e o gancho em `plan/index.ts` | `globalThis.__nyPlanoBloco` não tem leitor em nenhum lugar do repositório (nem no `main`): o patch `zzzz…-plan-bloco-hook` que o consumia era do harness antigo. Código morto com testes próprios | **decisão do dono** (AGENTS.md: perguntar antes de remover código que parece intencional) |
| U02-EXT37-010 | baixa | `plan/*`, `subagents/*`, `icons.ts`, `other-tools.ts` | cerca de 30 `!` de índice e de grupo de regex | pendente (sem risco: grupos obrigatórios das regex) |

## TDD

Testes novos, todos vistos vermelhos antes da correção e verdes depois:

- U02-EXT37-001/002: `tools/tools.test.ts` "cabeçalhos de grep, find e edit sem sequências de terminal dos args".
- U02-EXT37-006: `plan/plan-message-and-progress.test.ts` "etapas do plano saem sem sequências de terminal".
- U02-EXT37-007: `tools/calls/call-status-and-time.test.ts` (dentro de "run A"), três formatos de resultado expandidos.
- U02-EXT37-008: `tools/tools.test.ts` "linha de erro das ferramentas sem sequências de terminal".

O bidi aparece escapado e visível (`<U+202E>`), o contrato de `sanitizarTextoPlano`.

## Estrutura

- **Antes**: 0 arquivos acima de 800 linhas (máx. 763 em `test/extensions/transcript-rendering/tools/tools.test.ts`); máx. 7 arquivos diretos por diretório (`src/extensions/transcript-rendering` com 7 e `test/extensions/transcript-rendering/tools/cards` com 7).
- **Depois**: igual; nenhum arquivo novo.

## Mapa de renomeações

Nenhuma. Novos: `primeiroErro` (`tools/builtin.ts`), `plano` local em `tools/base.ts` e `plan/plan-state.ts`.

## Tipagem estrita (ADR-0037)

12 `as never` e 1 `any` removidos; 14 `as never` (U02-EXT37-005) e cerca de 30 `!` (U02-EXT37-010) pendentes.

## Testes

Orquestrador, 2026-12-05: `test/extensions/transcript-rendering` 324 passed, 1 skipped; `tsc --noEmit` 0 erros.

## Achados herdados

Nenhuma linha em `docs/audits/plano-remediacao-2026-11-27.md` cita `transcript-rendering` (confirmado por `grep -n 'transcript-rendering'`).

## Ripples fora do escopo

- U02-EXT37-009: decisão do dono sobre `progress-block.ts`.

## Candidatos a teste de propriedade

Os renderers de `tools/*`: para qualquer argumento ou resultado string, a saída não tem OSC nem CSI fora do SGR (não escrito).

## O que não foi feito e por quê

- Cobertura e o `./test.sh` completo ficam para o gate final do épico. U02-EXT37-005, 009 e 010 pendentes (ver achados).

## Diário

- 2026-12-04: Leitura integral do brief, `contrato-de-lane.md`, `AGENTS.md`, ADRs 0034..0039, relatório modelo `01b-coding-agent-core-rest-a.md` e `progresso.md`. `codegraph sync` concluído. Inventário inicial de 47 arquivos (19 `src` + 28 `test`, 11.911 linhas) levantado e checkpoint criado. Próximo passo: ler os arquivos de `src/` e `test/` em grupos coesos.
- 2026-12-05: lane caiu sem cota; o orquestrador concluiu a revisão com TDD (001, 002, 003, 004, 006, 007, 008).
