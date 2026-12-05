# 09a: revisão de `packages/tui` editor (lane T1, fase 2)

Prefixo dos achados: U09A. Caminhos próprios: `packages/tui/src/editor/**`, `packages/tui/test/editor/**`.
Primeira execução: base HEAD `ab68d66dd`; parou sem handback, trabalho integrado no checkpoint 4 (`20d4ef2d9`).
Segunda execução (retomada): base HEAD `0ed4c70f8` (checkpoint 4 + merge de origin/main), `git status` limpo nos
caminhos próprios. Todo arquivo abaixo é relido por inteiro nesta execução (coluna "Lido").

## Inventário (HEAD `0ed4c70f8`, `git ls-files`)

| Arquivo | Linhas | Lido (2ª execução) | Achados |
|---|---|---|---|
| `src/editor/completion/autocomplete-triggers.ts` | 69 | sim | |
| `src/editor/completion/editor-autocomplete.ts` | 310 -> 318 | sim | U09A-009, U09A-011 |
| `src/editor/editing/cursor-motion.ts` | 322 | sim | U09A-002/003 (1ª) |
| `src/editor/editing/text-edits.ts` | 442 | sim | |
| `src/editor/editor-component.ts` | 74 | sim | U09A-012 |
| `src/editor/editor-document.ts` | 240 -> 241 | sim | U09A-008 (1ª), U09A-009 |
| `src/editor/editor.ts` | 702 -> 708 | sim | U09A-001/003 (1ª), U09A-010 |
| `src/editor/text/paste-input.ts` | 33 -> 44 | sim | U09A-001 (1ª), U09A-009 |
| `src/editor/text/paste-markers.ts` | 91 | sim | |
| `src/editor/text/visual-lines.ts` | 114 | sim | |
| `src/editor/text/word-wrap-line.ts` | 123 | sim | |
| `test/editor/completion/editor-autocomplete-menu.test.ts` | 488 -> 507 | sim | teste U09A-009 |
| `test/editor/completion/editor-autocomplete-requests.test.ts` | 577 -> 609 | sim | teste U09A-011 |
| `test/editor/editing/editor-character-jump.test.ts` | 267 -> 279 | sim | testes U09A-002/003/010 |
| `test/editor/editing/editor-kill-ring.test.ts` | 404 | sim | |
| `test/editor/editing/editor-sticky-column.test.ts` | 529 | sim | teste U09A-008 |
| `test/editor/editing/editor-undo.test.ts` | 545 | sim | |
| `test/editor/editor-actions.test.ts` | 286 | sim | |
| `test/editor/editor-history-and-accessors.test.ts` | 380 -> 411 | sim | testes U09A-009 |
| `test/editor/editor-history-keybindings.test.ts` | 43 | sim | |
| `test/editor/support/editor-test-support.ts` | 33 | sim | |
| `test/editor/text/editor-layout.test.ts` | 505 | sim | |
| `test/editor/text/editor-paste-markers.test.ts` | 655 | sim | testes U09A-001/003 |
| `test/editor/text/editor-paste-wrap-regressions.test.ts` | 222 | sim | herdados S06G2R0-001/003/004, s06-002 |
| `test/editor/text/editor-unicode.test.ts` | 310 | sim | |

## O que a 1ª execução deixou em disco (reconstruído de `git diff ab68d66dd HEAD`)

- `src/editor/editor.ts` 2638 -> 702 linhas, dividido em camadas (cadeia de classes) e módulos de texto:
  `editor-document.ts`, `editing/cursor-motion.ts`, `editing/text-edits.ts`, `completion/editor-autocomplete.ts`,
  `completion/autocomplete-triggers.ts`, `text/paste-input.ts`, `text/paste-markers.ts`, `text/visual-lines.ts`,
  `text/word-wrap-line.ts`. Mapa símbolo -> arquivo: seção "Divisão de editor.ts".
- `test/editor/editor.test.ts` (4516) dividido em 10 arquivos + `support/editor-test-support.ts` (198/198 nomes de
  `it(`, 562/562 `assert.`, segundo o Diário da 1ª execução; recontado na seção "Testes").
- `editor-paste-wrap-regressions.test.ts` movido para `test/editor/text/` (mapa `layout-maps/T1-1.tsv`).
- Achados corrigidos por TDD com testes no disco: U09A-001, U09A-002, U09A-003, U09A-008 (linhas vermelho/verde
  da 1ª execução não foram gravadas; revalidados nesta execução, ver "TDD").
- U09A-004..007: ids citados só nas notas recuperadas (sem registro); tratados como suspeitos a confirmar ou
  falsificar nesta execução.

## Achados

Severidade: média = efeito visível ao usuário ou ao terminal; baixa = comportamento errado sem efeito fora do editor.
U09A-004..007: ids reservados pela 1ª execução sem registro. As pistas das notas recuperadas foram conferidas no código
desta execução: flag `skipUndoCoalescing` morta (não existe mais), ramos duplicados em `handlePaste` (não existem),
checagem `Array.isArray` em valor tipado (não existe), `explicitTab` sem uso (é lido em `runAutocompleteRequest` e
`getAutocompleteDebounceMs`). Nenhum achado restou nesses ids.

| Id | Sev. | Arquivo:linha | Evidência | Correção | Status |
|---|---|---|---|---|---|
| U09A-001 | média | `src/editor/editor.ts:566`, `src/editor/text/paste-input.ts:34` | Bytes de controle depois de um fim de paste forjado (`\x1b[201~` dentro do paste) e controles decodificados de um evento de tecla iam para o texto e para `render` crus | 1ª execução: filtro de controles na inserção de tecla e em `sanitizePaste`; nesta execução o filtro da tecla passou para `typedText` (editor.ts:48) | corrigido (1ª execução; testes `text/editor-paste-markers.test.ts:609,621`) |
| U09A-002 | baixa | `src/editor/editing/cursor-motion.ts:294` | Salto para trás (Ctrl+Alt+]) a partir da coluna 0 não procurava nas linhas anteriores | 1ª execução, em `jumpToChar` | corrigido (1ª execução; teste `editing/editor-character-jump.test.ts:228`) |
| U09A-003 | baixa | `src/editor/editing/cursor-motion.ts:294`, `src/editor/editor.ts:275` | Salto de caractere e clique na cauda quebrada de um marcador de paste paravam dentro do marcador | 1ª execução: saltos e clique resolvem para o início do marcador (segmentação da linha lógica inteira) | corrigido (1ª execução; testes `editing/editor-character-jump.test.ts:239,266`, `text/editor-paste-markers.test.ts:628`) |
| U09A-008 | baixa | `src/editor/editor-document.ts:236` | `undo` mantinha `snappedFromCursorCol` de um snap anterior; o próximo movimento vertical usava coluna velha | 1ª execução: `undo` zera `snappedFromCursorCol` | corrigido (1ª execução; teste `editing/editor-sticky-column.test.ts:509`) |
| U09A-009 | média | `src/editor/text/paste-input.ts:15`, `src/editor/editor-document.ts:82`, `src/editor/completion/editor-autocomplete.ts:129` | `setText`, `insertTextAtCursor`, `addToHistory` (histórico reidratado de arquivo de sessão) e itens de completion (nomes de arquivo podem ter qualquer byte menos `/` e NUL) guardavam ESC/BEL/C1/DEL; `render` emite as linhas cruas, então um OSC 52 (escrita na área de transferência) ou OSC 0 chegava ao terminal. Vermelho: `actual: 'a\x1B]52;c;ZXZpbA==\x07b\x9B31mc\x7Fd'` | `normalizeText` remove controles exceto `\n` (cobre `setText`, `insertTextAtCursor` e paste); `addToHistory` normaliza; `applyCompletionItem` passa as linhas por `stripControlCharacters` e recalcula a coluna do cursor sobre o texto limpo | corrigido |
| U09A-010 | baixa | `src/editor/editor.ts:313` | No modo de salto, `data.charCodeAt(0) >= 32` aceitava DEL (`\x7f`, Backspace) e C1 como alvo: Backspace era engolido. Vermelho: `actual: 'abc', expected: 'ab'` | `typedText` (editor.ts:48) é o único filtro de texto digitado, usado no modo de salto e na inserção; Backspace cai no tratamento normal e encerra o modo | corrigido |
| U09A-011 | baixa | `src/editor/completion/editor-autocomplete.ts:219` | Provedor que rejeita uma requisição nova deixava aberto o menu da requisição anterior com o prefixo antigo; Tab aplicava `@alpha` sobre `@a` em texto `@ab`. Vermelho: `actual: true, expected: false` (menu aberto) | No `catch`, se nenhuma requisição mais nova assumiu (`startToken === autocompleteStartToken`), fecha o menu e pede render | corrigido |
| U09A-012 | baixa | `src/editor/editor-component.ts:26` | Comentário "Callbacks (required)" sobre `onSubmit?`/`onChange?`, que são opcionais | Comentário passa a "Callbacks (set by the host)" | corrigido |
| U09A-013 | baixa | `src/editor/editor.ts:335` | Suspeita: texto antes de `\x1b[200~` no mesmo chunk seria engolido pelo paste | Não alcançável: `terminal.ts:288` entrega cada paste isolado como `\x1b[200~${content}\x1b[201~` | falsificado |

## TDD

Vermelho (antes da correção, `NYCODE_TUI_STRICT=1 node --test <arquivo>`), verde (depois):

- U09A-009 `editor-history-and-accessors.test.ts` "Control bytes from callers (U09A-009)": vermelho `ℹ pass 26 / ℹ fail 3`, `setText drops control bytes`: `actual: 'a\x1B]52;c;ZXZpbA==\x07b\x9B31mc\x7Fd', expected: 'a]52;c;ZXZpbA==b31mcd'`; `insertTextAtCursor ...`: `actual: 'a\x1B]52;c;ZXZpbA==\x07b\x9B31mc\x7Fd\nz'`. Verde: 3 testes `✔`.
- U09A-009 `completion/editor-autocomplete-menu.test.ts` "drops control bytes from an applied completion ...": vermelho `ℹ pass 13 / ℹ fail 1`, `actual: 'see ev\x1B]0;t\x07il.txt', expected: 'see ev]0;til.txt'`. Verde: `✔ ... (U09A-009) (14.12973ms)`.
- U09A-010 `editing/editor-character-jump.test.ts` "cancels jump mode on Backspace ...": vermelho `ℹ pass 17 / ℹ fail 1`, `actual: 'abc', expected: 'ab'`. Verde: `✔ ... (U09A-010) (1.151698ms)`.
- U09A-011 `completion/editor-autocomplete-requests.test.ts` "closes the menu when the provider rejects a newer request": vermelho `ℹ pass 15 / ℹ fail 1`, `actual: true, expected: false`. Verde: `✔ ... (U09A-011) (4.750914ms)`.
- U09A-001/002/003/008: linhas vermelhas da 1ª execução não gravadas; nesta execução os 7 testes passam no baseline (231/231) e no fim (237/237).
- U09A-012: só comentário, sem teste.

## Divisão de editor.ts (1ª execução; conferida na leitura)

Cadeia de classes, uma instância: `EditorDocument` -> `EditorAutocomplete` -> `EditorCursorMotion` -> `EditorTextEdits` -> `Editor`.

| Arquivo | Responsabilidade |
|---|---|
| `editor-document.ts` | `EditorState`, estado de texto e cursor, registro de pastes, undo, histórico de prompts, `getText`/`getExpandedText`/`getLines`/`getCursor`, `insertTextAtCursorInternal` |
| `completion/editor-autocomplete.ts` | menu de autocomplete: requisições ao provedor, debounce, ordem, aplicação de itens |
| `completion/autocomplete-triggers.ts` | padrões de gatilho e debounce, layout do menu de slash, melhor item |
| `editing/cursor-motion.ts` | movimentos de cursor, coluna fixa, saltos de caractere, linhas visuais |
| `editing/text-edits.ts` | edição: paste, kill ring, yank, apagar, nova linha |
| `editor.ts` | `Editor`: `handleInput`, `render`, clique, `setText`, ações semânticas (seam K16) |
| `text/paste-input.ts` | `normalizeText`, `stripControlCharacters`, `sanitizePaste`, `CONTROL_CHARACTER_REGEX` |
| `text/paste-markers.ts` | marcadores de paste: expansão e segmentação |
| `text/visual-lines.ts` | linhas visuais (quebra) |
| `text/word-wrap-line.ts` | `wordWrapLine` |

Seam `nycode: K16` continua em `src/editor/editor.ts:584`; seu teste `test/editor/editor-actions.test.ts` passa.

## Estrutura

Antes (1ª execução): 2 achados (`src/editor/editor.ts` 2638 linhas, `test/editor/editor.test.ts` 4516). Depois: 0
(comando de estrutura sem linha para `packages/tui/...editor`). Maior arquivo: `editor.ts` 708; `src/editor/` tem 3
arquivos de código diretos, `test/editor/` 3.

## Mapa de renomeações

| Lote | Antigo | Novo |
|---|---|---|
| T1-1 | `packages/tui/test/editor/editor-paste-wrap-regressions.test.ts` | `packages/tui/test/editor/text/editor-paste-wrap-regressions.test.ts` |

`test/editor/editor.test.ts` foi dividido (não movido) em 10 arquivos + `support/editor-test-support.ts`; `src/editor/editor.ts`
dividido nos arquivos da seção acima. Nesta execução nenhuma movimentação. Fragmentos de caminho velhos: 0.

## Tipagem estrita

Antes (1ª execução): 8 erros (todos em `src/editor/editor.ts`). Antes desta execução: 0. Depois: 0 (tsc simples: 0).

## Testes

- `test/editor/**`: 224/224 (1ª execução, antes) -> 231/231 (baseline desta execução) -> 237/237 (fim; 6 testes novos).
- Recontagem no fim: 237 `it(` e 671 `assert.` em `test/editor/**` (a 1ª execução contou 198/198 `it(` e 562/562 `assert.` ao dividir `editor.test.ts`).
- Consumidores fora da área, rodados um a um: `test/terminal/terminal-hygiene` 5/5, `test/autocomplete/autocomplete-mid-prompt` 8/8, `test/tui/render/differential-render` 41/41, `test/image-line-export` 1/1.
- Cobertura de linhas (`node --test --experimental-test-coverage --test-coverage-include='src/editor/**'`, área inteira): `editor-autocomplete.ts` 95.60, `editor-document.ts` 97.51, `editor.ts` 95.06, `paste-input.ts` 97.73, `editor-component.ts` só tipos (sem linhas executáveis). Demais: `autocomplete-triggers` 100, `cursor-motion` 93.48, `text-edits` 93.67, `paste-markers` 97.80, `visual-lines` 99.12, `word-wrap-line` 96.75.

## Achados herdados

| Id | Marca no plano (`docs/audits/plano-remediacao-2026-11-27.md`) | Veredito | Evidência |
|---|---|---|---|
| S06G2R0-001 | FIXED (linha 601) | corrigido de fato | regressão em `test/editor/text/editor-paste-wrap-regressions.test.ts`, passa |
| S06G2R0-003 | FIXED (linha 602) | corrigido de fato | idem |
| S06G2R0-004 | FIXED (linha 769) | corrigido de fato | idem |
| s06-002 | FIXED (linha 868) | corrigido de fato | idem |

## Ripples fora do escopo

| Caminho | Antigo exato | Novo exato | Por quê |
|---|---|---|---|
| `packages/tui/src/keyboard/keybindings.ts` | `defaultKeys: "backspace",` (em `tui.editor.deleteCharBackward`) | `defaultKeys: ["backspace", "shift+backspace"],` | `editor.ts:421,425,560` testam `matchesKey(data, "shift+backspace" \| "shift+delete" \| "shift+space")` fixo, contra a regra do AGENTS.md de não fixar teclas. Depois desta linha e da próxima, T1 remove os `\|\| matchesKey(...)` de `editor.ts`. Muda comportamento: quem sobrescreve o atalho perde Shift+Backspace |
| `packages/tui/src/keyboard/keybindings.ts` | `defaultKeys: ["delete", "ctrl+d"],` (em `tui.editor.deleteCharForward`) | `defaultKeys: ["delete", "ctrl+d", "shift+delete"],` | idem, Shift+Delete. Shift+Space precisa de um id novo (ex.: `tui.editor.insertSpace`, `defaultKeys: "shift+space"`); escolha de nome de config pública fica com o dono de `keybindings.ts` |
| `packages/tui/src/terminal/stdin-buffer.ts` | `function findPasteEndIndex(pasteBuffer: string): number {` | `export function findPasteEndIndex(pasteBuffer: string): number {` | `editor.ts:335` corta o paste no primeiro `\x1b[201~`; o stdin-buffer usa a sua regra. Exportar deixa Editor (T1) e Input (T2) com a mesma regra. Hoje não há injeção (a cauda leva o marcador real e é descartada pelo filtro de U09A-001) |

## Linhas de CHANGELOG (para T2, `packages/tui/CHANGELOG.md`, `### Fixed`)

- Fixed the editor storing and rendering control bytes passed through `setText`, `insertTextAtCursor`, prompt history or autocomplete completions (an OSC sequence in a file name or a replayed prompt reached the terminal)
- Fixed Backspace being swallowed as a target in character-jump mode; it now cancels the jump and deletes
- Fixed a stale autocomplete menu staying open when the provider rejects a newer request

## Candidatos a teste de propriedade

`fast-check` está instalado na raiz (`node_modules/fast-check`).

- `normalizeText`/`sanitizePaste`: para toda string, a saída não casa `[\u0000-\u0009\u000b-\u001f\u007f-\u009f]` e é idempotente.
- `wordWrapLine`: concatenar os pedaços devolve a linha; nenhum pedaço passa da largura (exceto um grafema mais largo que ela).
- `segmentWithMarkers`: a concatenação dos segmentos é o texto; marcador com id válido é um único segmento.

## O que não foi feito e por quê

- Teclas fixas `shift+backspace`/`shift+delete`/`shift+space` em `editor.ts:421,425,560`: corrigir exige defaults ou id novo em `keyboard/keybindings.ts` (fora do escopo, lane T5) e muda config pública; proposto em Ripples.
- Regra de fim de paste compartilhada com `terminal/stdin-buffer.ts`: fora do escopo; proposto em Ripples. Resíduo de U09A-001 sem efeito de segurança hoje.
- Testes de propriedade: só candidatos listados; o brief não pede escrevê-los.
- Mantidos de propósito: `createTestTUI` duplicado em `text/editor-paste-wrap-regressions.test.ts` (tem a variante legacy/kitty), `return result as T` em `withUndoGroup` (seam K16), guardas redundantes de provedor no autocomplete (valor baixo).
- Suíte inteira de `packages/tui` não rodada: o brief manda a área com o comando gated; consumidores do Editor fora da área rodados um a um (seção Testes).

## Diário

- 2026-12-01 (1ª execução): relatório criado; baseline `test/editor/**`: 224 testes, 224 passam. Strict tsc antes: 8 erros (todos em `src/editor/editor.ts`). Estrutura antes: 2 achados (`editor.ts` 2638, `editor.test.ts` 4516).
- 2026-12-01 (1ª execução): achados herdados verificados (S06G2R0-001/003/004, s06-002 corrigidos de fato). `editor.test.ts` dividido; `editor-paste-wrap-regressions.test.ts` movido (T1-1); testes vermelhos de U09A-001/002/003/008; correções em `editor.ts`; depois a divisão de `editor.ts` (não registrada no Diário, reconstruída do disco).
- 2026-12-02 (2ª execução): relatório reescrito com o estado do disco. Próximo: baseline da área, depois leitura integral de todos os arquivos.
- 2026-12-02 (2ª execução): baseline da área `test/editor/**`: 231 testes, 231 passam, 0 falham (224 da 1ª execução + 7 testes de U09A-001/002/003/008). tsc simples: 0 erros nos caminhos próprios (0 no repo). tsc estrito: 0 nos caminhos próprios (5897 em outros caminhos). Estrutura: 0 achados. Fragmentos de caminho: 0. Lidos por inteiro os 11 arquivos de `src/editor/`. Suspeitos a provar: (a) `setText`/histórico/`insertTextAtCursor`/`applyCompletion` guardam bytes de controle que `render` emite crus; (b) modo de salto consome DEL e C1 em vez de cancelar; (c) provedor de autocomplete que rejeita deixa o menu velho com prefixo velho. Próximo: ler os testes.
- 2026-12-02 19:00 (2ª execução, retomada após 429): nenhum arquivo próprio editado ainda (só o relatório). Lidos por inteiro: `editor-actions.test.ts`, `editor-history-keybindings.test.ts`, `support/editor-test-support.ts`. Achado de leitura: o `editor-actions.test.ts` usa `stubTui` com `terminal.columns`, mas o código lê `terminal.rows` (existe) e `terminal.kittyProtocolActive` (ausente, vira falso): ok. Próximo: ler os 10 testes restantes.
- 2026-12-02 19:10: lidos por inteiro `editor-history-and-accessors`, `editing/editor-character-jump`, `editing/editor-kill-ring`, `editing/editor-sticky-column`. Nada novo além dos suspeitos (a)-(c). Próximo: `editing/editor-undo`, `completion/*`, `text/*`.
- 2026-12-02 19:20: lidos por inteiro `editing/editor-undo`, `completion/editor-autocomplete-menu`, `completion/editor-autocomplete-requests`. Nenhum teste cobre provedor que rejeita (suspeito c). Os testes com `setTimeout` real dependem só da ordem dos timers (20 ms < 50 ms; 500 ms > 250 ms), não de tempo de parede: determinísticos. Próximo: `text/*`.
- 2026-12-02 19:35: todos os 25 arquivos próprios lidos por inteiro nesta execução. Próximo: testes vermelhos para U09A-009 (bytes de controle via `setText`/histórico/`insertTextAtCursor`/completion), U09A-010 (modo de salto consome DEL/C1) e U09A-011 (provedor que rejeita deixa menu e prefixo velhos); U09A-012 (comentário "Callbacks (required)" em `editor-component.ts` com membros opcionais) só de comentário.
- 2026-12-02 19:45: testes vermelhos escritos e vistos falhar pelo motivo esperado: U09A-009 (3 em `editor-history-and-accessors`, 1 em `completion/editor-autocomplete-menu`), U09A-010 (1 em `editing/editor-character-jump`), U09A-011 (1 em `completion/editor-autocomplete-requests`). Linhas vermelhas na seção TDD. Próximo: correções em `text/paste-input.ts`, `editor-document.ts`, `completion/editor-autocomplete.ts`, `editor.ts`.
- 2026-12-02 19:55: correções aplicadas (U09A-009 em `text/paste-input.ts` `normalizeText`/`stripControlCharacters`, `editor-document.ts` `addToHistory`, `completion/editor-autocomplete.ts` `applyCompletionItem`; U09A-010 em `editor.ts` `typedText`; U09A-011 no `catch` de `startAutocompleteRequest`; U09A-012 comentário em `editor-component.ts`). Área `test/editor/**`: 237 testes, 237 passam. Próximo: biome, tsc simples e estrito, imports relativos, cobertura, relatório final.
- 2026-12-02 20:10: verificação final: biome limpo (25 arquivos), tsc simples e estrito 0 nos caminhos próprios, imports relativos exit 0, estrutura 0, fragmentos 0, área 237/237 com cobertura (todos os arquivos alterados >= 95% de linhas), consumidores fora da área verdes. Relatório completo. Status: completo.
