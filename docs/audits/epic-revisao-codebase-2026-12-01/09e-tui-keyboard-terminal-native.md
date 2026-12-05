# 09e: packages/tui, lane T5 (teclado, terminal, addon nativo), fase 2

Lane T5 do épico de revisão. Prefixo de achados: U09E. Mapas de movimento: `layout-maps/T5-<lote>.tsv`.
Brief: `~/.local/state/nycode-epic/briefs/tui-phase2.md` (COMMON + LANE T5). Escopo: `packages/tui/src/keyboard/**`,
`test/keyboard/**`, `src/terminal/**`, `test/terminal/**`, `src/native-modifiers.ts`, `src/native-module-path.ts`,
`src/native-platform.ts`, `test/native-clipboard-linux.test.ts`, `test/native-module-path.test.ts`,
`test/native-platform.test.ts`, `test/fixtures/**`, `native/**`.

## Estado

Concluído (2026-12-02, noite), sobre HEAD `0ed4c70f8` mais a árvore de trabalho compartilhada. Nenhum commit, nenhum
comando git de escrita. Toda edição está nos caminhos próprios e neste relatório.

## Inventário (`git ls-files` + arquivo novo; linhas no fim da lane)

Caminhos relativos a `packages/tui/`. Os 6 `.node` em `native/*/prebuilds/` são binários reais (ELF, Mach-O, PE32+,
confirmado com `file`), não ponteiros LFS: dados, fora da contagem de código, não lidos linha a linha.

| Arquivo | Linhas | Lido em full | Achados |
|---|---|---|---|
| native/clipboard.h | 208 | sim | nenhum |
| native/darwin/README.md | 22 | sim | nenhum |
| native/darwin/build.sh | 69 | sim | nenhum |
| native/darwin/src/darwin-platform.m | 132 | sim | nenhum |
| native/linux/README.md | 23 | sim | nenhum |
| native/linux/build.sh | 65 | sim | nenhum |
| native/linux/src/clipboard-worker.h | 70 | sim | nenhum |
| native/linux/src/linux-platform-x11.c | 274 | sim | nenhum |
| native/napi.h | 91 | sim | nenhum |
| native/win32/README.md | 31 | sim | nenhum |
| native/win32/build.mjs | 232 | sim | nenhum |
| native/win32/src/win32-platform.c | 241 | sim | nenhum |
| src/keyboard/key-ids.ts | 178 | sim | U09E-011 |
| src/keyboard/key-matching.ts | 506 | sim | U09E-012 |
| src/keyboard/key-parsing.ts | 160 | sim | U09E-001 |
| src/keyboard/keybindings.ts | 342 | sim | U09E-004, U09E-006 |
| src/keyboard/keys.ts | 33 | sim | nenhum |
| src/keyboard/protocol/key-codes.ts | 147 | sim | U09E-011 |
| src/keyboard/protocol/kitty-protocol.ts | 390 | sim | U09E-009 |
| src/keyboard/protocol/legacy-sequences.ts | 154 | sim | nenhum |
| src/native-modifiers.ts | 13 | sim | nenhum |
| src/native-module-path.ts | 31 | sim | nenhum |
| src/native-platform.ts | 65 | sim | nenhum |
| src/terminal/program-status.ts | 54 | sim | nenhum |
| src/terminal/stdin-buffer.ts | 522 | sim | U09E-002, U09E-003, U09E-008 |
| src/terminal/terminal.ts | 653 | sim | U09E-005, U09E-007, U09E-010 |
| test/fixtures/clipboard-reader.cjs | 31 | sim | nenhum |
| test/fixtures/clipboard-worker-test.c | 64 | sim | nenhum |
| test/fixtures/clipboard-worker-test.cjs | 66 | sim | nenhum |
| test/fixtures/clipboard-x11-test.c | 177 | sim | nenhum |
| test/fixtures/exit-without-stop.ts | 7 | sim | nenhum |
| test/keyboard/keybindings.test.ts | 99 | sim | nenhum |
| test/keyboard/keys.test.ts | 722 | sim | nenhum |
| test/native-clipboard-linux.test.ts | 247 | sim | nenhum |
| test/native-module-path.test.ts | 45 | sim | nenhum |
| test/native-platform.test.ts | 100 | sim | nenhum |
| test/terminal/exit-restore.test.ts | 41 | sim | nenhum |
| test/terminal/program-status.test.ts | 51 | sim | nenhum |
| test/terminal/regression-sigwinch-kill-eacces.test.ts | 62 | sim | U09E-013 |
| test/terminal/stdin-buffer.test.ts | 621 | sim | dividido (Estrutura) |
| test/terminal/terminal-hygiene.test.ts | 66 | sim | nenhum |
| test/terminal/terminal.test.ts | 473 | sim | nenhum |
| test/terminal/stdin-buffer-paste.test.ts | 306 | sim | novo (divisão) |
| native/*/prebuilds/*/*.node (6 binários) | n/a | n/a (binário) | n/a |

## Divisão de `src/keyboard/keys.ts` (feita pela primeira execução, commitada no checkpoint 4)

`keys.ts` (1539 linhas) virou:

| Módulo | Símbolos exportados |
|---|---|
| `src/keyboard/key-ids.ts` | `KeyId`, `Key` (tipos de identificador de tecla e o construtor tipado) |
| `src/keyboard/key-matching.ts` | `matchesKey` |
| `src/keyboard/key-parsing.ts` | `parseKey` |
| `src/keyboard/protocol/key-codes.ts` | `SYMBOL_KEYS`, `SHIFTED_SYMBOL_KEYS`, `MODIFIER_NAMES`, `MODIFIERS`, `LOCK_MASK`, `CODEPOINTS`, `ARROW_CODEPOINTS`, `FUNCTIONAL_CODEPOINTS`, `KITTY_FUNCTIONAL_PUA_START/END`, `normalizeKittyFunctionalCodepoint`, `normalizeShiftedLetterIdentityCodepoint`, `getLogicalShiftedSymbolCandidate` |
| `src/keyboard/protocol/kitty-protocol.ts` | `setKittyProtocolActive`, `isKittyProtocolActive`, `KeyEventType`, `isKeyRelease`, `isKeyRepeat`, `parseKittySequence`, `matchesKittySequence`, `parseModifyOtherKeysSequence`, `matchesModifyOtherKeys`, `matchesPrintableModifyOtherKeys`, `decodeKittyPrintable`, `decodePrintableKey` |
| `src/keyboard/protocol/legacy-sequences.ts` | `LEGACY_KEY_SEQUENCES`, `LEGACY_SEQUENCE_KEY_IDS`, `matchesLegacySequence`, `matchesLegacyModifierSequence`, `isWindowsTerminalSession`, `matchesRawBackspace` |
| `src/keyboard/keys.ts` (33 linhas) | re-export com `// epic-integration: ...` de `Key`, `KeyId`, `matchesKey`, `parseKey`, `decodeKittyPrintable`, `decodePrintableKey`, `isKeyRelease`, `isKeyRepeat`, `isKittyProtocolActive`, `KeyEventType`, `setKittyProtocolActive` |

Importadores de `keyboard/keys.ts` fora dos meus caminhos (ripples): `src/index.ts`, `src/tui/tui.ts`,
`src/alt-screen/tui-alt-screen.ts`, `src/editor/editor.ts`, `src/line-editing/input.ts`, `test/manual/key-tester.ts`.
Dentro dos meus caminhos ainda passam pelo re-export: `test/keyboard/keys.test.ts`, `test/terminal/terminal.test.ts`,
`test/terminal/stdin-buffer.test.ts`: reescritos nesta execução para os módulos novos.

## Achados

Severidade: média = efeito visível ao usuário; baixa = código morto, contrato frouxo, deriva de nome ou doc.
TDD: vermelho e verde colados abaixo (execução do arquivo único, `NYCODE_TUI_STRICT=1 node --test <arquivo>`).

| ID | Sev. | Arquivo:linha (HEAD) | Problema | Estado |
|---|---|---|---|---|
| U09E-001 | baixa | `src/keyboard/key-parsing.ts:104` | `LEGACY_SEQUENCE_KEY_IDS[data]` é objeto com protótipo: `parseKey("constructor")` devolvia `Object`, `parseKey("toString")` uma função, em vez de `undefined`. | corrigido (`Object.hasOwn`), teste novo em keys.test |
| U09E-002 | média | `src/terminal/stdin-buffer.ts:275` e `:505` | Texto fora de sequência saía uma unidade UTF-16 por vez: emoji virava dois surrogates soltos (`['a','\ud83d','\ude00','b']`), e o dedupe Kitty (`\x1b[128512u😀`) falhava e duplicava o emoji. | corrigido (um code point por evento; dedupe compara `String.fromCodePoint`), 2 testes |
| U09E-003 | média | `src/terminal/stdin-buffer.ts:216-228` | Depois de um cabeçalho de resposta reconhecido (`\x1b]11;`) sem terminador, toda a entrada seguinte, inclusive Enter e Ctrl+C, ficava retida sem prazo (buffer `'\x1b]11;rgb:0000abc\rx'`). | corrigido: C0 (exceto ESC, BEL, CAN, SUB) ou DEL dentro da resposta descarta a resposta e mantém a tecla, como o ESC já fazia. Teste novo |
| U09E-004 | baixa | `src/keyboard/keybindings.ts:250` | `keybinding in this.definitions` aceita membros do protótipo: binding de usuário `constructor` entrava nas reivindicações e gerava conflito falso. | corrigido (`Object.hasOwn`), teste novo |
| U09E-005 | baixa | `src/terminal/terminal.ts:574,578` | `COLUMNS=-5` dava `columns === -5` (`" ".repeat(-5)` lança); `1.5` também passava. | corrigido (`positiveInteger`), asserções novas no teste de dimensões |
| U09E-006 | baixa | `src/keyboard/keybindings.ts:284` | `getDefinition` devolvia `undefined` tipado como `KeybindingDefinition` para id sem definição (erro strict). | agora lança `Unknown keybinding: <id>`; o único chamador externo (`coding-agent/.../command-palette/keybindings.ts:91,95`) já desreferencia o retorno, passa só ids resolvidos. Teste novo (lança e caminho feliz) |
| U09E-007 | baixa | `src/terminal/terminal.ts:24,40` | `parseKeyboardProtocolNegotiationSequence` e `KeyboardProtocolNegotiationSequence` exportados sem uso fora do arquivo (nem em `index.ts`). | export removido |
| U09E-008 | baixa | `src/terminal/stdin-buffer.ts` (várias) | Ramos mortos: guardas `!data.startsWith(...)` sempre falsas em `isCompleteCsi/Osc/Dcs/ApcSequence`; fallback SGR idêntico à regex; ramo "meta key" igual ao retorno final; doc "Split accumulated buffer" sobre a função errada. | removidos; doc movida para `extractCompleteSequences` |
| U09E-009 | baixa | `src/keyboard/protocol/kitty-protocol.ts:60-61,64,97,144,363` | `_lastEventType` escrito em 5 pontos e nunca lido; docs de `isKeyRelease`/`isKeyRepeat` falavam do "último evento"; regex CSI-u duplicada; `typeof shiftedKey === "number"` num `number \| undefined`. | removido, docs corrigidas, regex única `KITTY_CSI_U_REGEX`, `!== undefined` |
| U09E-010 | baixa | `src/terminal/terminal.ts:91` | `normalizeAppleTerminalInput` é invólucro de uma linha de `normalizeNativeShiftEnterInput`, sem chamador além de 4 testes próprios (mesmas entradas já cobertas). | NÃO removido: AGENTS.md manda perguntar antes de remover código que parece intencional e removê-lo apaga 4 testes. Fica para o dono decidir |
| U09E-011 | baixa | `src/keyboard/key-ids.ts:33-64` x `protocol/key-codes.ts:3-35` | Lista de 31 símbolos duplicada (tipo `SymbolKey` e `SYMBOL_KEYS`). | `SymbolKey` derivado de `SYMBOL_KEY_LIST as const` em key-codes.ts (import type) |
| U09E-012 | baixa | `src/keyboard/key-matching.ts:463` | `(isLetter \|\| isDigit \|\| SYMBOL_KEYS.has(key))` sempre verdadeiro dentro do bloco que já exige isso. | condição e `isDigit` órfão removidos |
| U09E-013 | baixa | `test/terminal/regression-sigwinch-kill-eacces.test.ts:42` | Nome "preserves other error codes" contradiz a asserção (EPERM é ignorado). | renomeado "ignores other error codes such as EPERM" |

Falsificados (sonda, sem mudança):
- Custo quadrático do scan de `extractCompleteSequences` (`buffer.slice(pos)` por caractere): V8 fatia em O(1); 40k
  caracteres em ~8 ms.
- Falso positivo de `isKeyRelease` por substring (`:3u` em texto): StdinBuffer emite texto um caractere por vez e o
  conteúdo de paste é protegido pelo marcador `\x1b[200~`.
- Caminho `Buffer` de `StdinBuffer.process`: byte único > 127 vira Meta (ESC + byte-128) e UTF-8 inválido vira U+FFFD;
  `ProcessTerminal` usa `setEncoding("utf8")`, então nenhum chamador do produto passa Buffer. Contrato fixado por
  teste novo, sem mudança de comportamento. Um Buffer UTF-8 partido entre chunks viraria mojibake: limitação
  documentada aqui, não corrigida (nenhum chamador).

Nativo (C, ObjC, shell, .mjs), revisão só por leitura, sem compilar nem executar: nenhum defeito. Conferidos limites
(`dib_pixel_offset`, `size <= UINT32_MAX - 14`, `total > SIZE_MAX - length - 1`), liberações nos caminhos de erro,
códigos de retorno de N-API, `GlobalLock/Unlock` pareados, `CloseClipboard`/`DestroyWindow` no fim. Símbolos N-API v1
sem checagem existem em Node e Bun. Comportamento em macOS/Windows: não verificado.

`test/terminal/terminal-hygiene.test.ts` cobre mais de uma área, mas é o pacote coerente da regressão de higiene do
terminal (auditoria 27); mantido.

### TDD: vermelho e verde

- U09E-001: vermelho `✖ does not resolve Object.prototype members as legacy sequences` (`AssertionError: constructor`);
  verde `keys.test.ts`: `ℹ pass 68 ℹ fail 0`.
- U09E-004/006: vermelho `actual: [ { key: 'ctrl+x', keybindings: [Array] } ]` e `Missing expected exception.`;
  verde `keybindings.test.ts`: `ℹ pass 9 ℹ fail 0`.
- U09E-002: vermelho `actual: [ 'a', '\ud83d', '\ude00', 'b' ]` e `actual: [ '\x1B[128512u', '\ud83d', '\ude00' ]`;
  U09E-003: vermelho `actual: '\x1B]11;rgb:0000abc\rx'`; verde `stdin-buffer.test.ts`: `ℹ tests 100 ℹ pass 100 ℹ fail 0`
  (antes da divisão).
- U09E-005: vermelho `AssertionError: -5 actual: -5`; verde `terminal.test.ts`: `ℹ pass 29 ℹ fail 0`.
- Guarda nova (sem vermelho, protege a correção de U09E-002): codepoint Kitty > U+10FFFF não entra no dedupe, porque
  `String.fromCodePoint` lançaria `RangeError`.

## Estrutura

- `test/terminal/stdin-buffer.test.ts` (909 linhas com os testes novos; 877 no HEAD) dividido sem mudar teste nem
  asserção: o describe "Bracketed Paste" foi para `test/terminal/stdin-buffer-paste.test.ts` com `beforeEach`,
  `afterEach` e helpers próprios. Contagem de `it(` (linhas): antes 84; depois 66 + 18 = 84. Contagem de testes
  executados da área: 227 antes e depois da divisão.
  Efeito colateral corrigido: o `beforeEach` aninhado antigo criava um segundo StdinBuffer sem destruir o externo.
- `test/terminal`: 7 arquivos de código (no limite). `src/keyboard`: 5 + `protocol/` (3). `src/terminal`: 3.
- Checagem de estrutura (`structure.py` + `structure-summary.py --list`): nenhuma linha para os meus caminhos.
- Fragmentos de caminho velhos (`check-path-fragments.py`) em src/keyboard, src/terminal, test/keyboard,
  test/terminal, native: 0.

## Mapa de renomeações

Nenhum movimento por `apply-move-map.py` nesta execução (a divisão de teste criou arquivo novo; não há mapa
`layout-maps/T5-*.tsv`). Importadores próprios reescritos para os módulos novos: `test/keyboard/keys.test.ts`,
`test/terminal/terminal.test.ts`, `test/terminal/stdin-buffer.test.ts`.

## Tipagem estrita

`tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`
filtrado aos meus caminhos: 15 erros antes, 0 depois. Sem cast, `!`, `any` ou ts-ignore novos (os `!` pré-existentes
em kitty-protocol e stdin-buffer ficaram). `tsc --noEmit` simples: 0 nos meus caminhos; o único erro do repo é de
outra lane (`test/alt-screen/tui-alt-screen.test.ts(6,2)`, `findAltScreenSearchMatches`).

## Testes

- Área (gated, `NYCODE_TUI_STRICT=1`, keyboard + terminal + native-*): antes 219 (217 pass, 2 skipped); depois
  227 (225 pass, 0 fail, 2 skipped: clipboard nativo Linux sem dependências e helper win32/darwin).
- Novos: 8 casos (keys 1, keybindings 2, stdin-buffer 5) e asserções de COLUMNS/LINES no teste de dimensões.
- Cobertura (`--experimental-test-coverage`, só testes de keyboard + terminal, linhas): key-ids 100, key-matching
  99.2, key-parsing 100, keybindings 92.1, key-codes 100, kitty-protocol 95.1, legacy-sequences 100, program-status
  100, stdin-buffer 98.9, terminal 80.1 (terminal.ts cobre o resto via outros testes do pacote; não medido aqui).
  `native-*.ts` não medidos nesta rodada.
- biome check e `check-ts-relative-imports.mjs`: limpos.

## Achados herdados (`plano-remediacao-2026-11-27.md`, linhas 514-873)

| ID | Caminho antigo | Revalidação |
|---|---|---|
| S06R0-1 | `packages/tui/src/keys.ts:1400` | corrigido de fato: `parseKey("\x1b[1~") === "home"`, `"\x1b[4~"` → `end`; teste em keys.test.ts:664-666 |
| s06-suspect-3-F | `packages/tui/src/stdin-buffer.ts:348` | corrigido de fato: `pasteTimeout` (2 s) e `maxPasteSize` (4 MiB); testes em stdin-buffer-paste.test.ts:124,149 |

Nenhuma outra linha do intervalo cita os meus caminhos.

## Ripples fora do escopo

1. `packages/tui/src/index.ts` | `} from "./keyboard/keys.ts";` (fim do bloco `export { decodeKittyPrintable, ... setKittyProtocolActive }`, linhas 135-146) | três exports: `export { Key, type KeyId } from "./keyboard/key-ids.ts";`, `export { matchesKey } from "./keyboard/key-matching.ts";`, `export { parseKey } from "./keyboard/key-parsing.ts";` e `export { decodeKittyPrintable, isKeyRelease, isKeyRepeat, isKittyProtocolActive, type KeyEventType, setKittyProtocolActive } from "./keyboard/protocol/kitty-protocol.ts";` | importador do re-export de keys.ts
2. `packages/tui/src/tui/tui.ts:28` | `import { isKeyRelease, matchesKey } from "../keyboard/keys.ts";` | `import { matchesKey } from "../keyboard/key-matching.ts";` + `import { isKeyRelease } from "../keyboard/protocol/kitty-protocol.ts";` | idem
3. `packages/tui/src/alt-screen/tui-alt-screen.ts:10` | `import { isKeyRelease } from "../keyboard/keys.ts";` | `import { isKeyRelease } from "../keyboard/protocol/kitty-protocol.ts";` | idem
4. `packages/tui/src/editor/editor.ts:3` | `import { decodePrintableKey, matchesKey } from "../keyboard/keys.ts";` | `import { matchesKey } from "../keyboard/key-matching.ts";` + `import { decodePrintableKey } from "../keyboard/protocol/kitty-protocol.ts";` | idem
5. `packages/tui/src/line-editing/input.ts:9` | `import { decodeKittyPrintable } from "../keyboard/keys.ts";` | `import { decodeKittyPrintable } from "../keyboard/protocol/kitty-protocol.ts";` | idem
6. `packages/tui/test/manual/key-tester.ts:3`, `test/manual/chat-simple.ts:10`, `test/manual/image-test.ts:6` | `import { matchesKey } from "../../src/keyboard/keys.ts";` | `import { matchesKey } from "../../src/keyboard/key-matching.ts";` | idem
7. Depois de 1-6: apagar `packages/tui/src/keyboard/keys.ts` (meu caminho; só re-export com `// epic-integration`).
8. `scripts/ci/lint/structure-upstream.txt:60` | `packages/tui/src/keyboard/keys.ts` | (remover a linha) | o arquivo tem 33 linhas e sai depois do item 7.

## Linhas de CHANGELOG

Para `packages/tui/CHANGELOG.md`, `## [Unreleased]` → `### Fixed` (lane T2 aplica):

- Fixed emoji and other characters outside the Basic Multilingual Plane being split into lone surrogates by `StdinBuffer`, which also duplicated them under the Kitty keyboard protocol
- Fixed an unterminated terminal reply (color, version or graphics query) holding all later input, including Enter and Ctrl+C; a control key now drops the partial reply
- Fixed `parseKey` and `KeybindingsManager` treating `Object.prototype` member names such as `constructor` as key sequences or keybinding ids
- Fixed negative or fractional `COLUMNS`/`LINES` values being used as terminal dimensions
- `KeybindingsManager.getDefinition` now throws for an id without a definition instead of returning `undefined`

## Candidatos a teste de propriedade

Não escritos nesta execução (fast-check resolve do pacote):
- `parseKey(s)` devolve string ou `undefined` para qualquer string, e nunca lança.
- `StdinBuffer`: para texto sem ESC, a concatenação dos eventos é igual à entrada e cada evento é um code point,
  independentemente de como a entrada é partida em chunks.
- `StdinBuffer`: sequências CSI completas partidas em qualquer ponto produzem o mesmo evento único.

## O que não foi feito

- U09E-010 (`normalizeAppleTerminalInput`) não removido: decisão do dono.
- Testes de propriedade acima.
- Nativo não compilado nem executado; macOS e Windows não verificados. Suite nativa Linux pulada (Xvfb/xclip/xcb
  ausentes).
- Cobertura de `native-*.ts` e cobertura de terminal.ts pela suíte completa do pacote não medidas.
- Gate completo (`npm run check`, `./test.sh`) não rodado: fica para o orquestrador.

## Diário

- 2026-12-01 #1 (1ª execução): contratos e brief lidos; inventário por `wc -l`. `fast-check` resolve do pacote.
- 2026-12-02 #2 (2ª execução): estado reconstruído do disco. A 1ª execução dividiu `keys.ts` (tabela acima) e
  ajustou imports em `keybindings.ts` e `terminal/terminal.ts`; `git status` limpo nos meus caminhos. Próximo:
  baseline dos testes da área, leitura integral de todos os arquivos.
- 2026-12-02 #3: baseline da área (`test/keyboard/**`, `test/terminal/**`, `test/native-*.test.ts`): 219 testes,
  217 pass, 0 fail, 2 skipped (clipboard nativo Linux sem DISPLAY e helper Windows). Strict tsc antes: 15 erros nos
  meus caminhos (keybindings.ts 1, kitty-protocol.ts 1, stdin-buffer.ts 1, terminal.ts 10, stdin-buffer.test.ts 2).
  Lidos em full: src/keyboard/*(todos), src/terminal/* (todos), src/native-*.ts. Achados candidatos confirmados
  por sonda: `parseKey("constructor")` devolve uma função (lookup em objeto com protótipo). Próximo: ler testes,
  nativos, registrar achados.
- 2026-12-02 #4 (retomada após 429): nenhuma edição de código ainda. Lidos em full: todos os testes de
  test/keyboard e test/terminal, test/fixtures/exit-without-stop.ts, native/clipboard.h, napi.h,
  linux/src/*, darwin/src/*.m, win32/src/*.c, os três scripts de build. Candidatos confirmados por sonda:
  (a) parseKey em chaves do protótipo; (b) StdinBuffer parte caractere astral (emoji) em dois surrogates soltos e o
  dedupe Kitty falha (`"\x1b[128512u😀"` emite 3 eventos); (c) cabeçalho de resposta OSC sem terminador retém toda
  a digitação (inclusive Enter) sem prazo; (d) `_lastEventType` morto; (e) `normalizeAppleTerminalInput` e
  `parseKeyboardProtocolNegotiationSequence` exportados sem uso externo; (f) `in` com protótipo em
  KeybindingsManager; (g) ramos mortos em stdin-buffer (guardas repetidas, fallback SGR idêntico à regex);
  (h) lista de símbolos duplicada (tipo SymbolKey x SYMBOL_KEYS); (i) regex CSI-u duplicada em kitty-protocol.
  Falsificado: custo quadrático do scan (V8 fatia em O(1); 40k chars em 8 ms). Próximo: ler testes nativos e
  fixtures restantes, depois TDD dos achados.
- 2026-12-02 #5: lidos test/native-*.test.ts, fixtures (clipboard-*.c/.cjs) e READMEs nativos: sem defeito.
  TDD feito: U09E-001 (parseKey em membros do protótipo) e U09E-004 (`in` em KeybindingsManager.rebuild) +
  getDefinition lança para id sem definição. Vermelho visto (3 testes), verde: keys.test 68/68, keybindings 9/9.
  Próximo: TDD de U09E-002 (astral) e U09E-003 (resposta OSC sem terminador) em stdin-buffer.
- 2026-12-02 #6: TDD feito em stdin-buffer: U09E-002 (astral: 2 testes vermelhos, `['a','\ud83d','\ude00','b']` e
  `['\x1b[128512u','\ud83d','\ude00']`) e U09E-003 (resposta sem terminador: buffer retinha
  `'\x1b]11;rgb:0000abc\rx'`). Decisão: C0/DEL dentro de resposta reconhecida descarta a resposta e mantém a tecla,
  como o ESC já fazia (emitir como Alt+] digitaria `11;rgb:...` no editor). Guarda nova: codepoint Kitty > U+10FFFF
  não entra no dedupe (String.fromCodePoint lançaria). Teste de contrato do caminho Buffer (U+FFFD, byte alto =
  Meta) passa sem mudança. stdin-buffer.test 100/100, terminal.test 29/29. Próximo: limpezas baixas + strict.
- 2026-12-02 #7: limpezas em kitty-protocol (`_lastEventType` removido, doc de isKeyRelease/isKeyRepeat corrigida,
  regex CSI-u única, `shiftedKey !== undefined`, campos opcionais `| undefined`). terminal.ts: TDD de U09E-005
  (COLUMNS/LINES `-5` davam largura -5; vermelho `actual: -5`, verde 29/29) com `positiveInteger`;
  `parseKeyboardProtocolNegotiationSequence` e o tipo deixam de ser exportados. `normalizeAppleTerminalInput`
  NÃO removido (AGENTS.md: perguntar antes de remover código intencional; fica como achado). Próximo: strict tsc.
- 2026-12-02 #8: strict: campos de terminal.ts `T | undefined`, stdin-buffer `charCodeAt`, literais em
  stdin-buffer.test (sem `replies[0]`), `KeyId` tipado no teste novo. Ramos mortos de stdin-buffer removidos
  (guardas `startsWith`, fallback SGR, ramo meta). `SymbolKey` derivado de `SYMBOL_KEY_LIST` (key-codes.ts);
  condição sempre verdadeira de key-matching removida (+ `isDigit` órfão). Teste renomeado em
  regression-sigwinch ("ignores other error codes such as EPERM"). Divisão: `stdin-buffer.test.ts` (909 linhas,
  84 `it(`) → `stdin-buffer.test.ts` (621, 66) + `stdin-buffer-paste.test.ts` (306, 18). Importadores próprios
  reescritos para os módulos novos. Biome e relative-imports limpos. Próximo: testes da área + strict tsc.
- 2026-12-02 #9: área gated 227 testes (225 pass, 0 fail, 2 skipped); strict 0 e tsc simples 0 nos meus caminhos;
  estrutura e fragmentos limpos; herdados S06R0-1 e s06-suspect-3-F revalidados (corrigidos de fato); cobertura
  medida; relatório completo (achados, ripples, CHANGELOG). Lane concluída; handback a seguir.

## Verificação do orquestrador (2026-12-02, drenagens 5 e 6)

- Vermelho reobservado numa cópia isolada do pacote (`node-test-red-check.py`): U09E-001 (`parseKey` ignora membros de
  `Object.prototype`), U09E-003 (tecla de controle descarta resposta sem terminador) e U09E-005 (`COLUMNS` tem de ser
  inteiro positivo), cada um `OK`; rodada completa do `tui`: `25 proven, 0 not proven`.
- Ripples aplicados no checkpoint 7 (`018d373b6`): os 8 importadores de `keyboard/keys.ts` (itens 1 a 6) passaram aos
  módulos donos por `repoint-barrel-imports.py`, `keys.ts` foi apagado (item 7) e a linha dele já não estava em
  `structure-upstream.txt` (item 8). Linhas de CHANGELOG no `[Unreleased]` (a de `getDefinition` em `### Changed`).
- Pacote inteiro depois da integração: `tests 1411 / pass 1409 / fail 0 / skipped 2`.
- Ficam com o dono: U09E-010 (`normalizeAppleTerminalInput` sem uso; remover apaga 4 testes) e o risco de
  `getDefinition` lançar para extensão de terceiros. O código nativo não foi compilado (macOS e Windows não
  verificados).
