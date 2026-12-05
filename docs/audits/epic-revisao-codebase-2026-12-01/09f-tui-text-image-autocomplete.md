# 09f: revisão da fase 2 de packages/tui (lane T6: texto ANSI, autocomplete, imagem, cor)

Lane T6 do épico de revisão. Caminhos próprios: `packages/tui/src/ansi-text/**`, `packages/tui/test/ansi-text/**`,
`packages/tui/src/autocomplete/**`, `packages/tui/test/autocomplete/**`, `packages/tui/src/image/**`,
`packages/tui/test/image/**`, `packages/tui/src/color/**`, `packages/tui/test/color/**`. Prefixo dos achados: U09F.
HEAD no início: `0ed4c70f8`. Primeira execução da lane (sem relatório anterior).

## Inventário

| arquivo | linhas (antes) | lido | achados |
|---|---|---|---|
| src/ansi-text/ansi-text.ts | 1581 | sim | |
| src/autocomplete/autocomplete.ts | 900 | sim | |
| src/autocomplete/fuzzy.ts | 208 | sim | |
| src/color/colors.ts | 367 | sim | |
| src/color/oklab.ts | 233 | sim | |
| src/color/terminal-colors.ts | 91 | sim | |
| src/image/image.ts | 167 | sim | |
| src/image/terminal-image.ts | 851 | sim | |
| test/ansi-text/regression-regional-indicator-width.test.ts | 52 | sim | |
| test/ansi-text/regression-slice-by-column-ansi-order.test.ts | 17 | sim | |
| test/ansi-text/slice-graphemes.test.ts | 23 | sim | |
| test/ansi-text/tab-width.test.ts | 108 | sim | |
| test/ansi-text/truncate-to-width.test.ts | 127 | sim | |
| test/ansi-text/visible-width.test.ts | 33 | sim | |
| test/ansi-text/wrap-ansi.test.ts | 334 | sim | |
| test/autocomplete/autocomplete-fd-query.test.ts | 19 | sim | |
| test/autocomplete/autocomplete-mid-prompt.test.ts | 135 | sim | |
| test/autocomplete/autocomplete-poison.test.ts | 75 | sim | |
| test/autocomplete/autocomplete-skill-slash.test.ts | 98 | sim | |
| test/autocomplete/autocomplete.test.ts | 853 | sim | |
| test/autocomplete/fuzzy.test.ts | 158 | sim | |
| test/color/colors.test.ts | 47 | sim | |
| test/color/terminal-colors.test.ts | 224 | sim | |
| test/image/is-image-line-regression.test.ts | 184 | sim | |
| test/image/terminal-image.test.ts | 977 | sim | |
| src/ansi-text/ansi-sequences.ts (novo) | 131 | escrito | U09F-001, U09F-008 |
| src/ansi-text/ansi-style-tracker.ts (novo) | 276 | escrito | |
| src/ansi-text/column-slicing.ts (novo) | 205 | escrito | |
| src/ansi-text/osc8-hyperlinks.ts (novo) | 87 | escrito | |
| src/ansi-text/truncate-to-width.ts (novo) | 256 | escrito | |
| src/ansi-text/word-wrap.ts (novo) | 324 | escrito | |
| src/ansi-text/measure/character-classes.ts (novo) | 30 | escrito | |
| src/ansi-text/measure/display-width.ts (novo) | 225 | escrito | |
| src/ansi-text/measure/grapheme-segmentation.ts (novo) | 90 | escrito | |
| src/autocomplete/autocomplete-types.ts (novo) | 54 | escrito | |
| src/autocomplete/fd-walker.ts (novo) | 141 | escrito | U09F-003, U09F-004 |
| src/autocomplete/path-prefix.ts (novo) | 112 | escrito | U09F-005 |
| src/image/image-dimensions.ts (novo) | 231 | escrito | U09F-006, U09F-007 |
| src/image/image-fallback.ts (novo) | 67 | escrito | |
| src/image/image-protocols.ts (novo) | 237 | escrito | |
| src/image/kitty-image-metadata.ts (novo) | 165 | escrito | |
| src/image/terminal-capabilities.ts (novo) | 201 | escrito | U09F-002 |
| test/autocomplete/autocomplete-test-helpers.ts (novo) | 53 | escrito | |
| test/image/image-component.test.ts (novo) | 221 | escrito | |
| test/image/image-dimensions.test.ts (novo) | 158 | escrito | U09F-006, U09F-007 |
| test/image/image-fallback-and-hyperlink.test.ts (novo) | 108 | escrito | U09F-002 |
| test/image/terminal-capabilities.test.ts (novo) | 344 | escrito | |

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|---|---|---|---|---|---|
| U09F-001 | média | src/ansi-text/ansi-text.ts:616 (`ansiCodeLength`) | uma string OSC/APC seguia além de um ESC que não fosse ST até o próximo BEL/ST: `stripTerminalSequences("\x1b]0;t\x1b[31mred\x07")` devolvia `""` (engolia CSI e texto visível; largura 0 para texto que o terminal mostra); e a busca era O(n²): `visibleWidth("\x1b]".repeat(100000))` levava 14026 ms | dentro de OSC/APC, ESC seguido de `\` fecha a sequência; qualquer outro ESC devolve 0 (não é sequência, como as outras não terminadas). Mesma entrada: 12 ms | corrigido |
| U09F-002 | média | src/image/terminal-image.ts:817 (`isSafeHyperlinkTarget`) | alvo sem esquema era aceito (`scheme === undefined`): `-x`, `docs/readme.md`, `/usr/bin/xterm`, `\\host\share\run.exe` viravam OSC 8 e, no clique em tela cheia (`text-selection.ts:412`), iam para `openBrowser` (coding-agent `browser/open-browser.ts`, apps/p2 `hosts/tui-clipboard.ts`), que passa o alvo como argumento único a xdg-open/open/`rundll32 url.dll,FileProtocolHandler` sem `--`: `-x` vira opção e caminho vira arquivo local (no Windows pode executar; não verificado em Windows) | exigir esquema explícito em http, https, file, mailto | corrigido |
| U09F-003 | média | src/autocomplete/autocomplete.ts:196 (`walkDirectoryWithFd`) | stderr do fd ia para `pipe` e nunca era lido: com mais de um buffer de pipe (~64 KB) de avisos (ex.: muitos links quebrados com `--follow`) o fd bloqueia, `close` nunca chega e a sugestão `@` fica pendente até o abort | `stdio: ["ignore", "pipe", "ignore"]` | corrigido |
| U09F-004 | média | src/autocomplete/autocomplete.ts:187 | o padrão ia como argumento solto: `@-foo` vira a opção `-foo` do fd (erro, lista vazia; `@-H` etc. mudam o comportamento) | `args.push("--", padrão)` | corrigido |
| U09F-005 | baixa | src/autocomplete/autocomplete.ts:649-739 (`getFileSuggestions`) | todo prefixo começado por `~` era tratado como home: `~notes` buscava em `process.cwd()` (não em `basePath`) via `dirname` relativo e sugeria `~/~notes.txt` | só `~` e `~/...` são home (`isHomePrefix`); o ramo de nome solto usa `displayPrefix === "~"` | corrigido |
| U09F-006 | baixa | src/image/terminal-image.ts:602, 688 (`getPngDimensions`, `getWebpDimensions`) | PNG checava só 4 bytes da assinatura e não o tipo do primeiro chunk; WebP VP8 não checava o start code `9d 01 2a` e VP8L não checava o byte 0x2f: arquivo corrompido ou de outro tipo devolvia tamanho lixo (usado no layout das linhas da imagem e no limite de pixels do coding-agent) | assinatura PNG completa + `IHDR` nos bytes 12-15; start code VP8 nos bytes 23-25; byte 20 = 0x2f no VP8L | corrigido |
| U09F-007 | média | src/image/terminal-image.ts:623 (`getJpegDimensions`) | só SOF0-2 eram lidos; bytes de preenchimento 0xFF e marcadores sem comprimento (TEM, RST, SOI, EOI) desviavam a varredura; SOF que terminava exatamente no fim do buffer era perdido (`offset < length - 9`). Com `null`, coding-agent `image/image-process.ts:95` pula o limite de 100M pixels contra bomba de descompressão: um JPEG 30000x30000 com um byte `FF` de preenchimento antes do SOF0 (ou um SOF9 aritmético) passava sem a checagem | aceitar todo SOFn (C0-CF exceto C4, C8, CC), pular 0xFF de preenchimento e os marcadores sem comprimento, limite `offset + 9 <= length` | corrigido |
| U09F-008 | baixa | src/ansi-text/ansi-sequences.ts (`stripTerminalSequences`; antes ansi-text.ts:389) | achado pelo teste de propriedade: o ESC solto (que não abre sequência completa) era mantido, e ao remover a sequência seguinte ele se juntava ao texto depois dela numa sequência nova: `"\x1b\x1b[0m[2J"` virava `"\x1b[2J"` (limpar tela), e a saída não era idempotente nem tinha a mesma largura da entrada. Todo chamador que imprime o resultado remove C0 depois (sem injeção hoje), mas busca e seleção da tela cheia mapeiam colunas pelo texto despido | o ESC que não abre sequência completa é descartado (largura zero em `visibleWidth`, então a largura não muda) | corrigido |

## TDD

- U09F-001: teste `does not let an OSC or APC string interrupted by another escape swallow the text after it`
  (test/ansi-text/visible-width.test.ts). Vermelho: `✖ ... actual: '', expected: '\x1B]0;tred\x07'` (pass 5, fail 1).
  Verde após a correção: pass 6, fail 0; wrap-ansi 27/0, truncate-to-width 16/0.
- U09F-002: teste `refuses targets without an allowed scheme` (test/image/terminal-image.test.ts, describe
  `hyperlink`). Vermelho: `AssertionError: -x actual: true, expected: false`. Verde: terminal-image.test.ts pass 84,
  fail 0. Contrato antigo: alvo sem esquema era seguro. Novo: só http, https, file, mailto com esquema explícito. Efeito
  conhecido: link Markdown relativo (`[x](docs/a.md)`) passa a sair como texto sem OSC 8 (T2 `markdown-inline.ts:75`);
  todos os chamadores internos de `hyperlink()` passam URL absoluta (https ou `pathToFileURL`). O teste de T5
  `test/terminal/terminal-hygiene.test.ts:20` afirmava o contrato antigo e agora falha (pass 4, fail 1): ripple 4.
- U09F-003 e U09F-004: describe `fd process handling` em test/autocomplete/autocomplete-fd-query.test.ts, com um
  script de shell no lugar do fd (roda sem fd instalado). Vermelho: `✖ completes when fd writes more than a pipe
  buffer to stderr (3008ms) AssertionError ... actual: undefined` (só terminou pelo abort de 3 s) e `✖ passes a query
  starting with a dash as the pattern after --`; pass 2, fail 2. Verde: pass 4, fail 0. A suíte real do fd
  (`fd @ file suggestions`, pulada aqui por falta de `fd` no PATH) rodou com `fdfind` ligado como `fd` num PATH
  temporário: autocomplete.test.ts pass 41, fail 0, com o `--`.
- U09F-005: teste `completes a name starting with ~ relative to the base path` (autocomplete.test.ts, describe
  `dot-slash path completion`). Vermelho: `AssertionError: ~no actual: undefined expected: [ '~notes.txt' ]`. Verde:
  pass 18, fail 0. Checagem manual com HOME temporário: `~`, `~/`, `~/ab`, `~/sub/`, `~/sub/z` seguem completando em
  `~/...`.
- U09F-006 e U09F-007: novo test/image/image-dimensions.test.ts (9 testes). Vermelho: pass 1, fail 8 (`✖ reads every
  start-of-frame marker ... AssertionError: 192`, `✖ skips fill bytes and standalone markers`, `✖ refuses a broken
  signature or a first chunk other than IHDR`, `✖ reads lossy VP8 after its start code`, `✖ reads lossless VP8L after
  its signature byte` etc.). Verde: image-dimensions + terminal-image pass 93, fail 0. Checagem extra: 21 imagens reais
  do repositório (todas PNG) continuam com dimensões (0 nulos).
- U09F-008: propriedade `stripping terminal sequences is idempotent and keeps the visible width` vermelha
  (`Counterexample: ["\u001b[\u001b]0;title\u0007a"] actual: '' expected: '\x1B[a'`) e teste concreto `drops a
  stray ESC instead of joining it with the text after a removed sequence` vermelho (`actual: '\x1B[2J' expected:
  '[2J'`). Verde: visible-width.test.ts pass 10, fail 0. As duas asserções de `stripTerminalSequences` no teste de
  U09F-001 mudaram junto (o ESC solto agora sai: `"]0;tred\x07"`, `"_abold\\"`), pelo novo contrato.
  Consumidores fora da lane (alt-screen, layout, editor/text, markdown, terminal): 618 testes, 617 pass; a única
  falha é `terminal-hygiene.test.ts:20` (ripple R1, esperado).

## Estrutura

Antes: 5 arquivos acima de 800 linhas. Depois: 0 violações de estrutura nos meus caminhos (`structure.py` + resumo).

| arquivo | antes | depois |
|---|---|---|
| src/ansi-text/ansi-text.ts | 1581 | 24 (fachada pública permanente) + 9 módulos (maior: word-wrap.ts, 324) |
| src/autocomplete/autocomplete.ts | 900 | 628 + autocomplete-types.ts 54, path-prefix.ts 112, fd-walker.ts 141 |
| src/image/terminal-image.ts | 851 | 51 (fachada pública permanente) + 5 módulos (maior: image-protocols.ts, 237) |
| test/autocomplete/autocomplete.test.ts | 853 | 357 + autocomplete-fd-query.test.ts 540 (era 19) + autocomplete-test-helpers.ts 53 |
| test/image/terminal-image.test.ts | 977 | 357 + terminal-capabilities 344, image-component 221, image-fallback-and-hyperlink 108 |

Arquivos de código por diretório: src/ansi-text 7, src/ansi-text/measure 3, src/autocomplete 5, src/image 7, src/color 3,
test/ansi-text 7, test/autocomplete 7, test/image 6, test/color 2. Grafo de importação sem ciclos (`KITTY_PREFIX` foi
para `kitty-image-metadata.ts` para cortar o ciclo com `image-protocols.ts`). As divisões moveram declarações de topo
inteiras por script (checagem de multiconjunto de linhas: 0 linhas perdidas); só o comentário de `wrapTextWithAnsi`
mudou de lugar junto da sua função.

## Mapa de renomeações

Nenhuma. Todo arquivo original continua no mesmo caminho; as divisões criaram arquivos novos ao lado. Nada passou pelo
script de mapa de movimentos.

## Tipagem estrita

tsc estrito (`--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride
--noFallthroughCasesInSwitch`) nos meus caminhos: 110 -> 0. Antes: ansi-text.ts 3, colors.ts 20, oklab.ts 18,
terminal-colors.ts 2, image.ts 5, terminal-image.ts 15, wrap-ansi.test.ts 20, terminal-colors.test.ts 2,
terminal-image.test.ts 25. Correções por estreitamento (`assert.ok`, desestruturação com padrão `""`, tuplas
rotuladas, `| undefined` explícito em campos opcionais), sem cast, `!`, `any` ou `@ts-ignore` novos; os casts
`as Vector` de oklab.ts saíram. tsc simples: 0 erros no repositório inteiro na última rodada. Ripple 3 de T3
(`TerminalColors` com `| undefined`) também zerou o erro estrito de T3 em `terminal-color-query.ts`.

`!` pré-existentes mantidos (compilam no modo estrito; mudança fora do pedido): `src/image/image.ts:39`
(`keys().next().value!` com `size > 32`) e 9 em autocomplete.test.ts / autocomplete-fd-query.test.ts.

## Testes

Área (4 globs, `NYCODE_TUI_STRICT=1`, gated): 221 testes no início -> 244 no fim, 244 pass, 0 fail, 0 skip.
Casos `it(`/`test(` por pasta (grep, HEAD -> agora): ansi-text 63 -> 69, autocomplete 79 -> 82, image 93 -> 107,
color 10 -> 10. Divisões de teste conferidas antes/depois: autocomplete 46 = 18 + 28 casos; terminal-image
84 = 34 + 30 + 11 + 9 casos. Os `console.log` de autocomplete.test.ts saíram.

A suíte real do fd (`fd @ file suggestions`) fica pulada sem `fd` no PATH; rodou com `PATH=/tmp/t6-fdbin:$PATH`
(`fd` -> `/usr/bin/fdfind`): 41/41.

Cobertura (`--experimental-test-coverage`, só os testes da área), linhas / ramos:
ansi-text.ts 100/100, ansi-sequences.ts 96.95/98.21, ansi-style-tracker.ts 81.88/71.21, column-slicing.ts
83.41/82.35, osc8-hyperlinks.ts 97.70/97.56 (era 72.41), truncate-to-width.ts 98.44/97.78 (era 77.73), word-wrap.ts
98.15/93.68, character-classes.ts 93.33/100, display-width.ts 99.11/98.81, grapheme-segmentation.ts 96.67/91.30,
autocomplete.ts 81.05/80.12, fd-walker.ts 92.20/82.14, path-prefix.ts 91.96/92.11, fuzzy.ts 98.08/92.31,
colors.ts 85.25/75.31, oklab.ts 98.08/91.49, terminal-colors.ts 87.10/82.14, image-dimensions.ts 90.48/87.80 (era
72.29), image-fallback.ts 100/88.89, image-protocols.ts 89.03/61.54, image.ts 97.01/94.29, kitty-image-metadata.ts
98.18/48.57, terminal-capabilities.ts 90.55/98.84, terminal-image.ts 100/100. `autocomplete-types.ts` só tem tipos.
Todo arquivo próprio >= 80% de linhas. Testes novos de cobertura: propriedade com reticências arbitrárias,
`getOsc8LinkAtColumn`, GIF, entrada curta, VP8X e `calculateImageRows`.

Consumidores fora da lane (alt-screen, layout, editor/text, markdown, terminal): 618 testes, 617 pass, 1 fail
(`terminal-hygiene.test.ts:20`, ripple R1).

## Achados herdados

- S06G3R0-001 (grafema mais largo que a largura no wrap): contrato aceito mantido; o teste de propriedade de wrap
  usa largura >= 3 por isso.
- S06G3R0-002 e S06G3R0-S2-F: conferidos no código atual e cobertos pelos testes da área (sem regressão).
- S02R1-4: não é desta lane.

## Ripples recebidos de outras lanes

- T3 R1: `image.ts` importa `Component` de `../tui/component.ts`. Aplicado.
- T3 R2: imports de `tab-width.test.ts` atualizados. Aplicado.
- T3 R3: campos de `TerminalColors` com `| undefined`. Aplicado.
- Nota de T4 sobre `isSafeHyperlinkTarget`: respondida por U09F-002.

## Ripples fora do escopo

Formato: `caminho | texto antigo exato | texto novo exato | por quê`. `\n` marca quebra de linha.

- R1 (T5) `packages/tui/test/terminal/terminal-hygiene.test.ts:20` |   `assert.ok(isSafeHyperlinkTarget("docs/readme.md"));` |   `assert.ok(!isSafeHyperlinkTarget("docs/readme.md"));` | U09F-002: alvo sem esquema deixou de ser seguro (o host abre o alvo com xdg-open/open/rundll32, que leem `-x` como opção e caminho como arquivo). O teste afirma o contrato antigo e falha hoje (pass 4, fail 1).
- R2 `packages/tui/src/index.ts:26-32` | `export {\n type AutocompleteItem,\n type AutocompleteProvider,\n type AutocompleteSuggestions,\n CombinedAutocompleteProvider,\n type SlashCommand,\n} from "./autocomplete/autocomplete.ts";` | `export type {\n AutocompleteItem,\n AutocompleteProvider,\n AutocompleteSuggestions,\n SlashCommand,\n} from "./autocomplete/autocomplete-types.ts";\nexport { CombinedAutocompleteProvider } from "./autocomplete/autocomplete.ts";` | os tipos saíram de `autocomplete.ts` para `autocomplete-types.ts` (divisão); a reexportação temporária some depois.
- R3 (T1) `packages/tui/src/editor/completion/editor-autocomplete.ts:1-6` | `import {\n type AutocompleteItem,\n type AutocompleteProvider,\n type AutocompleteSuggestions,\n MID_PROMPT_COMMAND,\n} from "../../autocomplete/autocomplete.ts";` | `import type {\n AutocompleteItem,\n AutocompleteProvider,\n AutocompleteSuggestions,\n} from "../../autocomplete/autocomplete-types.ts";\nimport { MID_PROMPT_COMMAND } from "../../autocomplete/autocomplete.ts";` | idem.
- R4 (T1) `packages/tui/src/editor/editor-component.ts:1` | `import type { AutocompleteProvider } from "../autocomplete/autocomplete.ts";` | `import type { AutocompleteProvider } from "../autocomplete/autocomplete-types.ts";` | idem.
- R5 (T1) `packages/tui/test/editor/completion/editor-autocomplete-menu.test.ts:3` | `import { type AutocompleteProvider, CombinedAutocompleteProvider } from "../../../src/autocomplete/autocomplete.ts";` | `import type { AutocompleteProvider } from "../../../src/autocomplete/autocomplete-types.ts";\nimport { CombinedAutocompleteProvider } from "../../../src/autocomplete/autocomplete.ts";` | idem.
- R6 (T1) `packages/tui/test/editor/completion/editor-autocomplete-requests.test.ts:7` | `import { type AutocompleteProvider, CombinedAutocompleteProvider } from "../../../src/autocomplete/autocomplete.ts";` | `import type { AutocompleteProvider } from "../../../src/autocomplete/autocomplete-types.ts";\nimport { CombinedAutocompleteProvider } from "../../../src/autocomplete/autocomplete.ts";` | idem.
- R7 (T1) `packages/tui/test/editor/editing/editor-undo.test.ts:3` | `import type { AutocompleteProvider } from "../../../src/autocomplete/autocomplete.ts";` | `import type { AutocompleteProvider } from "../../../src/autocomplete/autocomplete-types.ts";` | idem.

`test/manual/chat-simple.ts` importa só `CombinedAutocompleteProvider`, que fica em `autocomplete.ts`: sem ripple.
`ansi-text.ts` e `terminal-image.ts` seguem como fachadas públicas permanentes (mesmas exportações), então seus 42 e 17
importadores externos não precisam de ripple.

## Linhas de CHANGELOG

Para `packages/tui/CHANGELOG.md`, `## [Unreleased]` (dono: T2):

- `### Fixed`
  - Fixed `visibleWidth` and `stripTerminalSequences` swallowing visible text after an OSC/APC string interrupted by another escape sequence, and their quadratic time on unterminated OSC strings (U09F-001)
  - Fixed hyperlinks accepting targets without a scheme; only http, https, file and mailto targets become OSC 8 links (U09F-002)
  - Fixed `@` file suggestions hanging when fd writes a lot to stderr (U09F-003)
  - Fixed `@` file suggestions passing a query starting with `-` to fd as an option (U09F-004)
  - Fixed path completion treating `~name` as the home directory (U09F-005)
  - Fixed PNG and WebP dimension parsing accepting corrupt headers (U09F-006)
  - Fixed JPEG dimension parsing missing SOF3-SOF15 frames, fill bytes and standalone markers (U09F-007)
  - Fixed `stripTerminalSequences` keeping a stray ESC that could join the following text into a new escape sequence (U09F-008)

## Candidatos a teste de propriedade

Feito (fast-check, semente fixa 9, 500 execuções por propriedade), em `test/ansi-text/visible-width.test.ts`
(a pasta já tem 7 arquivos): texto gerado de fragmentos (largos, combinantes, emoji, bandeira, tab, SGR, OSC 8, OSC/APC
terminados e não terminados, ESC solto).
- `stripTerminalSequences` é idempotente e mantém `visibleWidth`: falhou na primeira rodada com o contraexemplo
  `"\x1b[\x1b]0;title\x07a"` (U09F-008); verde após a correção.
- `truncateToWidth(texto, w)` e com reticências nunca passa de `w` (w de 1 a 30): verde de primeira.
- `wrapTextWithAnsi(texto, w)`: o contraexemplo `["🇨🇳", 1]` é o contrato aceito em S06G3R0-001 (grafema mais largo
  que a largura fica sozinho na linha), então a propriedade vale para w de 3 a 30 (o fragmento mais largo é o tab, 3):
  verde.

Outros candidatos não feitos: `sliceByColumn`/`extractSegments` (largura do recorte = pedida, salvo grafema largo na
borda) e `getImageDimensions` com bytes aleatórios (nunca lança).

## O que não foi feito e por quê

- Ripple 5 (regex de controle C0/C1 duplicada com T1/T2): fica como proposta; centralizar exigiria API nova em
  ansi-text e mudanças nos arquivos de T1/T2.
- SGR `38;5` malformado (ex.: `38;5` sem índice seguido de `5` lido como blink): não corrigido; baixo impacto e o
  comportamento dos terminais diverge.
- A união `SlashCommand | AutocompleteItem` distinguida com `in`: é tipo de API pública; trocar por união marcada
  quebra consumidores externos (fora do pedido).
- `!` pré-existentes (1 em image.ts, 9 em testes de autocomplete): compilam no estrito; não tocados.
- Cobertura medida só com os testes da área (não com a suíte inteira); ramos abaixo de 80% em
  kitty-image-metadata.ts (48.57), image-protocols.ts (61.54), ansi-style-tracker.ts (71.21), colors.ts (75.31).
- Não verificado em Windows nem macOS (U09F-002 no Windows: `rundll32` com caminho; U09F-004 com fd do Windows).
- Suíte completa, `npm run check`, build e `./test.sh`: não rodados (regra da lane; o orquestrador roda o gate).

## Diário

- 2026-12-02 19:35: relatório criado; inventário com 25 arquivos (8 de código-fonte, 17 de teste). Próximo: baseline
  dos testes da área, leitura dos documentos de contexto.
- 2026-12-02 19:50: baseline da área (gated, 4 globs): 221 testes, 221 pass, 0 fail, 0 skip (a suíte `fd @ file
  suggestions` de autocomplete.test.ts fica pulada: `fd` não existe no PATH desta máquina, só `fdfind`). tsc simples: 0
  erros nos meus caminhos; tsc estrito: 110 erros (ansi-text.ts 3, colors.ts 20, oklab.ts 18, terminal-colors.ts 2,
  image.ts 5, terminal-image.ts 15, wrap-ansi.test.ts 20, terminal-colors.test.ts 2, terminal-image.test.ts 25).
  Estrutura: 5 over-800. Fragmentos: 4 STALE em autocomplete.test.ts (nomes de fixture em diretório temporário).
  fast-check resolve no pacote. Todos os 25 arquivos lidos por inteiro. Próximo: achados com TDD (U09F-001..),
  depois divisões, tipagem estrita, teste de propriedade.
- 2026-12-02 20:20: U09F-001 e U09F-002 com vermelho e verde registrados. Próximo: U09F-003/004 (fd falso),
  005 (til), 006/007 (cabeçalhos de imagem).
- 2026-12-02 20:40: U09F-003, 004, 005 com vermelho e verde. Próximo: U09F-006/007 (cabeçalhos de imagem).
- 2026-12-02 21:00: U09F-006/007 com vermelho e verde. Próximo: ripples 1-3 e 5 (controle C0/C1 em ansi-text),
  depois divisões.
- 2026-12-02 21:25: ripples 1, 2 e 3 (de T3) aplicados. `ansi-text.ts` dividido por declaração de topo (script, sem
  reescrever corpo; checagem de multiconjunto de linhas: 0 linhas perdidas) em 9 módulos; `ansi-text.ts` vira fachada
  pública permanente (10 linhas, mesmas exportações). Grafo de importação sem ciclos. Biome limpo. Área: 235 testes,
  235 pass, 0 fail. Próximo: divisão de autocomplete.ts e terminal-image.ts.
- 2026-12-02 22:05: `terminal-image.ts` dividido em 5 módulos (fachada pública permanente); `KITTY_PREFIX` foi para
  `kitty-image-metadata.ts` para tirar o ciclo com `image-protocols.ts`. `autocomplete.ts` dividido (tipos,
  prefixo de caminho, fd); ripples R2-R7 escritos. Testes divididos sem renomear: autocomplete 46/46 casos,
  terminal-image 84/84 casos. tsc simples 0 nos meus caminhos; relative-imports passa; área 235/235. Próximo:
  estrutura e tipagem estrita.
- 2026-12-02 22:40: tipagem estrita 110 -> 0 nos meus caminhos (sem cast, `!`, `any` nem `@ts-ignore`; os casts
  `as Vector` de oklab.ts saíram). tsc simples 0. O erro de T3 em `terminal-color-query.ts:34` sumiu com o ripple 3.
  Biome limpo; área 235/235. Próximo: teste de propriedade (fast-check).
- 2026-12-02 23:05: teste de propriedade feito; achou U09F-008 (ESC solto em stripTerminalSequences), corrigido com
  vermelho e verde. Área: 239/239. Próximo: cobertura, checagens finais, completar relatório e handback.
- 2026-12-02 23:30: testes de cobertura (VP8X, GIF, entrada curta, calculateImageRows, getOsc8LinkAtColumn,
  reticências arbitrárias). Área 244/244; todo arquivo próprio >= 80% de linhas. tsc estrito 0 nos meus caminhos,
  tsc simples 0 no repositório, biome limpo, relative-imports exit 0, estrutura 0 violações nos meus caminhos.
  Fragmentos: 4 STALE em autocomplete-fd-query.test.ts (291, 476, 478, 497): nomes de fixture em diretório
  temporário, não caminhos reais. Relatório completo; handback.

## Verificação do orquestrador (2026-12-03)

Conferido contra o disco, não contra o texto do handback.

- **Código das correções lido por inteiro**: `src/ansi-text/ansi-sequences.ts`,
  `src/image/{terminal-capabilities,image-fallback,image-dimensions}.ts`, `src/autocomplete/{fd-walker,path-prefix}.ts`.
- **Vermelho reobservado**: 10 especificações novas em `red-specs/tui.json` (U09F-001, 002, 003, 004, 005 e 008 com uma
  cada; U09F-006 e U09F-007 com duas cada), rodadas por `node-test-red-check.py` numa cópia isolada do pacote: a correção
  é revertida, o teste falha, a correção volta, o teste passa. Saída: `10 proven, 0 not proven`, cada linha
  `OK (with the fix: exit 0; without it: exit 1)`.
- **Testes**: área do T6 (`test/{ansi-text,autocomplete,image,color}/**`) `tests 244 / pass 244 / fail 0`; com os
  consumidores (`test/terminal/**`, `test/editor/**`) depois dos ripples: `tests 625 / pass 625 / fail 0 / skipped 0`.
  `tsc --noEmit` do repositório: exit 0. biome limpo nos arquivos editados. Estrutura: `packages/tui` com 0 violações.
- **Ripples aplicados** (as lanes donas já tinham terminado):
  - R1 `test/terminal/terminal-hygiene.test.ts`: o teste afirmava o contrato antigo (alvo sem esquema é seguro), que
    U09F-002 mudou de propósito. A asserção saiu do caso "links http, https, file and mailto targets" e o segundo caso
    passou a afirmar o contrato novo com duas asserções (`!isSafeHyperlinkTarget("docs/readme.md")` e
    `hyperlink("x", "docs/readme.md") === "x"`). Nenhuma asserção foi afrouxada: o contrato mudou e o teste o segue.
  - R3 a R7: os tipos de autocomplete passam a ser importados de `autocomplete/autocomplete-types.ts` em
    `src/editor/completion/editor-autocomplete.ts`, `src/editor/editor-component.ts` e em três testes de
    `test/editor/**` (só o especificador do import mudou).
  - **R2 pendente**: `src/index.ts` é da lane T2 (ainda viva). Entra na integração do pacote, junto com a remoção da
    reexportação temporária de tipos em `autocomplete.ts`.
- **Ajustes do orquestrador na área**:
  - `src/image/image-dimensions.ts`: quatro `Buffer#slice(...).toString("ascii")` (método obsoleto) viraram
    `buffer.toString("ascii", início, fim)`; saiu o `if (buffer.length < 30) return null;` do ramo VP8X, que era código
    morto (a função já recusa menos de 30 bytes antes de olhar o tipo do bloco).
  - `test/autocomplete/autocomplete-test-helpers.ts`: a busca do binário tenta `fd` e depois `fdfind` (nome do pacote no
    Debian e no Ubuntu). Antes, numa máquina só com `fdfind`, os 28 casos que usam o fd de verdade eram pulados sem
    aviso. Agora `test/autocomplete/**` roda `tests 82 / pass 82 / fail 0 / skipped 0` (fdfind 10.3.0). O CI já cria o
    link `fd`, então lá nada muda.
- **Mudanças de contrato avaliadas**:
  - U09F-008 (`stripTerminalSequences` descarta um ESC solto): conferidos todos os chamadores fora do pacote
    (`apps/p2/src/tui/render-context.ts`, `packages/coding-agent/src/modes/interactive/mode-ui/helpers.ts:102,184`,
    `components/login/login-dialog.ts:158`, `extensions/sticky-prompt/index.ts`). Todos removem caracteres de controle
    depois ou só comparam texto. Seguro.
  - U09F-002 (alvo de OSC 8 sem esquema é recusado): aceito de forma provisória. O contrato antigo veio do PR #460
    (`54b85cb0e`) com uma asserção deliberada, mas um alvo relativo nunca abriu o arquivo certo: `openBrowser`
    (`packages/coding-agent/src/browser/open-browser.ts`) chama o abridor do sistema com `cwd: "/"`. Fica na lista de
    decisões do dono, com a alternativa de resolver links relativos do Markdown para `file://` absoluto.
- **Achado derivado, enviado à lane T2** (dona de `src/markdown/blocks/markdown-inline.ts`): com hyperlinks ligados, um
  link cujo alvo é recusado mostra só o texto e o destino some da tela (`[os docs](docs/a.md)` vira `os docs`). O
  esperado é o mesmo `texto (href)` do ramo sem hyperlinks, com o href sanitizado e um só caminho de código. Vira o
  próximo achado U09B, por TDD.
- **Suspeita nova, fora deste pacote**: um alvo `file:` controlado pelo modelo é aceito e, ao clicar, vai para
  `openBrowser`. No macOS `open` executa `.app` e `.command`; no Windows `rundll32 url.dll,FileProtocolHandler` executa
  o arquivo; no Linux um `.desktop` pode ser lançado. Não confirmada nem refutada: vai para a lane de segurança do
  coding-agent (frente W2).
- **Imprecisões do relatório**:
  - "Sem `!`" vale só para o código novo. Há 10 asserções não nulas que já existiam nos arquivos da área:
    `path-prefix.ts` 2, `fuzzy.ts` 2, `display-width.ts` 2, `image-protocols.ts` 1, `word-wrap.ts` 1,
    `grapheme-segmentation.ts` 1, `image.ts` 1 (o relatório cita só `image.ts`). Ficam fora do critério de pronto do
    épico; contadas, não perseguidas.
  - `fd-walker.ts` e `autocomplete.ts` importam módulos nativos sem o prefixo `node:`. A regra do biome está desligada
    no repositório inteiro (`useNodejsImportProtocol: off`, 160 imports em 64 arquivos): liga-se e corrige-se de uma
    vez na varredura de fechamento, com um só dono.
  - Cobertura de ramos abaixo de 80% em quatro arquivos (`kitty-image-metadata.ts` 48,57; `image-protocols.ts` 61,54;
    `ansi-style-tracker.ts` 71,21; `colors.ts` 75,31). O critério do épico é por linhas, e por linhas todos passam;
    os ramos ficam como trabalho de teste em aberto.
- **`scripts/ci/lint/structure-upstream.txt`**: saíram as 7 linhas do tui que já não passam de 800 linhas
  (`autocomplete.ts`, `editor.ts`, `keys.ts`, `terminal-image.ts`, `tui-alt-screen.ts`, `tui.ts`, `ansi-text.ts`).
  As duas de `src/markdown/` ficam para o handback do T2.
- **Não verificado**: comportamento no Windows e no macOS; as propostas do relatório que não viraram correção
  (centralizar as expressões C0/C1 com T1 e T2, SGR `38;5` malformado, `SlashCommand | AutocompleteItem` distinguidos
  com `in`, que é API pública).
