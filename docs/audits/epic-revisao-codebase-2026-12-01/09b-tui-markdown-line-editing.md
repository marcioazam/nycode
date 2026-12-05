# 09b - packages/tui fase 2, lane T2 (markdown, edição de linha, entrada do pacote)

Lane T2 da fase 2. Prefixo de achados: U09B. Base: HEAD `0ed4c70f8`, branch `epic/codebase-review-2026-12-01`, worktree `~/source/nycode-epic-codebase-review`. Este relatório é o checkpoint: uma execução retomada começa pelo "Diário".

## Estado

COMPLETO (2026-12-02). Todos os arquivos próprios lidos; 27 achados, 25 corrigidos (cada bug com teste escrito antes, vermelho antes da correção e verde agora) e 2 registrados sem correção (025 e 026, decisão do dono, ver "O que não foi feito"). Testes da área 349/349, tsc estrito 0 nos caminhos próprios, Biome limpo, estrutura sem violação própria. Nada foi commitado. O único item no índice do git é a renomeação `latex.ts` -> `latex/latex-parser.ts`, feita pela ferramenta de movimento (`RM`); o resto está no work tree, sem `git add`.

## Inventário

Caminhos próprios: `packages/tui/src/markdown/**`, `packages/tui/test/markdown/**`, `packages/tui/src/line-editing/**`, `packages/tui/test/line-editing/**`, `packages/tui/src/index.ts`, `packages/tui/test/virtual-terminal.ts`, `packages/tui/test/test-themes.ts`, `packages/tui/test/image-line-export.test.ts`, e na raiz do pacote `package.json`, `README.md`, `CHANGELOG.md`, `tsconfig.build.json`.

| Arquivo | Linhas antes | Linhas depois | Lido | Achados |
|---|---|---|---|---|
| src/markdown/markdown.ts | 1171 | 524 (+ 8 arquivos extraídos) | sim | 001-007, 022, 023 |
| src/markdown/latex.ts | 1698 | movido para `latex/latex-parser.ts` 706 (+ 6 arquivos) | sim | 008-012, 022, 023 |
| src/line-editing/input.ts | 537 | 551 (+ `paste-sanitize.ts` 55) | sim | 013-018, 023 |
| src/line-editing/kill-ring.ts | 46 | 51 | sim | 019, 020 |
| src/line-editing/undo-stack.ts | 28 | 35 | sim | 019 |
| src/line-editing/word-navigation.ts | 117 | 113 | sim | 020 |
| src/index.ts | 208 | 208 | sim | 025 |
| test/markdown/markdown.test.ts | 2077 | 302 (+ 6 arquivos) | sim | 022, 023 |
| test/markdown/latex.test.ts | 595 | 610 | sim | 021 |
| test/line-editing/input.test.ts | 754 | 754 | sim | 023 |
| test/line-editing/input-paste-sanitize.test.ts | 49 | 49 | sim | 013 |
| test/line-editing/word-navigation.test.ts | 191 | 191 | sim | - |
| test/virtual-terminal.ts | 219 | 219 | sim | 023 |
| test/test-themes.ts | 38 | 38 | sim | - (o README importava este arquivo, 024) |
| test/image-line-export.test.ts | 11 | 11 | sim | - |
| package.json | 63 | 63 | sim | 026 |
| tsconfig.build.json | 8 | 8 | sim | - |
| README.md | 952 | 995 | sim | 024 |
| CHANGELOG.md | 1413 | 1420 | sim | - (`[Unreleased]` atualizado) |

Arquivos novos (todos próprios): `src/markdown/{markdown-types,markdown-parser,latex-tokenizer,token-cleanup,source-sanitizer}.ts`, `src/markdown/blocks/markdown-{inline,lists,tables}.ts`, `src/markdown/latex/{symbol-tables,command-sets,script-formatting,math-layout,latex-environments,render-latex}.ts`, `src/line-editing/paste-sanitize.ts`, `test/markdown/{latex-hardening,markdown-hardening,markdown-latex}.test.ts`, `test/markdown/blocks/{lists,quotes-and-spacing,tables}.test.ts`, `test/markdown/inline/{links,styling}.test.ts`, `test/markdown/support/markdown-test-support.ts`, `test/line-editing/{input-hardening,paste-sanitize}.test.ts`.

## Achados

Linhas citadas são do HEAD `0ed4c70f8` (árvore antiga extraída em `/tmp/t2/old`, não versionada). "Estado" nunca é "aberto": ou corrigido com teste, ou registrado com a razão.

| Id | Sev. | Arquivo:linha (HEAD) | Evidência | Correção | Estado |
|---|---|---|---|---|---|
| U09B-001 | high | `markdown/markdown.ts:573` (`renderToken`) e `:374` (`render`) | A fonte Markdown não era saneada: ESC, OSC 52 (escrita na área de transferência), CSI `2J` e OSC 0 (título) chegavam crus às linhas renderizadas em 10 dos 11 tipos de fonte (texto, code span, bloco e linguagem de código, link, autolink, URL solta, título, tabela, citação), com e sem hiperlinks. Vermelho: 20 de 22 casos. A correção antiga (S06G3R0-S2-F) tratava só a contabilidade de largura. | `markdown/source-sanitizer.ts` remove sequências ESC e C1 e controles C0/DEL (mantém tab, LF, CR) antes de `transform`; só `transform` pode inserir sequências (imagem inline). Varredura linear. | corrigido |
| U09B-002 | medium | `markdown/markdown.ts:573` | Citação, lista e ênfase aninhadas em 5000 níveis (`>`, `>`, `-`, `1.`, `*a`) lançavam `RangeError: Maximum call stack size exceeded` por `Markdown.render`. | `Markdown.render` captura `RangeError` e devolve `renderPlainText` (texto simples quebrado em linhas). | corrigido |
| U09B-003 | medium | `markdown/markdown.ts:381,459` | `paddingX` sem limite: `new Markdown("hi there", 1, 0, theme).render(1)` devolvia linhas de 3 colunas (`[" h "," i ",...]`); com `NYCODE_TUI_STRICT=1` isso derruba o TUI. | `paddingX` efetivo = `min(paddingX, max(0, floor((width-1)/2)))`. | corrigido |
| U09B-004 | high | `markdown/markdown.ts:134` (`tokenizeBlockLatex`), `:160-170` | `$$`/`\[` abertos procuravam o fechamento no resto do documento a cada abertura que o marked perguntava: quadrático. `$$\n` x30000 = 4,5 s, x60000 = 19 s, x120000 = 77-94 s no HEAD (hoje 48/138/253 ms). Um `$$` sem fechamento também engolia o documento todo (`["=","","# Heading"]`). | `DISPLAY_MATH_LIMIT = 8192` (exportado): fechado ou pendente, o bloco de matemática só é reconhecido dentro da janela; um bloco maior fica texto. Mudança semântica documentada no CHANGELOG e no README. | corrigido |
| U09B-005 | medium | `markdown/markdown.ts:162` (`start` da extensão `latexBlock`) | O `start` devolvia o índice 0 de qualquer parágrafo e cortava no 2º caractere: `a$$b$$ c` renderizava `["a","b c"]` e `x\[y\] z` renderizava `["x","","\[y\] z"]`. Vermelho no HEAD: `["a ...","b c ..."]`. | `blockLatexStart` (exportado) só corta onde `tokenizeBlockLatex` reconhece um bloco de verdade, andando só pelas linhas do parágrafo atual. | corrigido |
| U09B-006 | medium | `markdown/markdown.ts:162` (efeito sobre o marked) | Cortar o parágrafo em toda linha com `$$` fazia o marked aplicar a regra de `lheading` ao resto da fonte uma vez por linha: quadrático mesmo com a janela da 004. | O `start` para na primeira linha em branco e só corta onde há bloco; `parseMarkdown("$$\n"x20000).length === 1`. | corrigido |
| U09B-007 | low | `markdown/markdown.ts:57` (`findClosingDelimiter`) | Fechamento procurado no resto da fonte: tabela precedida de `\[` órfão, x8000, levava 519 ms (hoje 93 ms). | Mesma janela de 8192 da 004. | corrigido |
| U09B-008 | high | `markdown/latex.ts:779` (`renderLayout`) | Fonte com um caractere de marcador privado (U+F0000-U+F0005) ou NUL: `renderLayout` segue o marcador de volta para si mesmo e estoura a pilha; o `RangeError` escapava por `renderLatex` e por matemática inline do Markdown. | `RESERVED_CHARACTER_PATTERN`: `renderLatex` devolve `undefined` quando a fonte tem esses caracteres. | corrigido |
| U09B-009 | medium | `markdown/latex.ts:1139,1154,1208` | Tabelas indexadas por comando vindo de texto não confiável leem a cadeia de protótipos: `\constructor` renderizava `function Object() { [native code] }`; o mesmo para `toString`, `valueOf`, `\not{...}`, `\hat{...}`, `\mathbb{...}`. | `lookup()` com `Object.hasOwn` em `symbol-tables.ts`. | corrigido |
| U09B-010 | medium | `markdown/latex.ts:758-759,827-873` | `Math.max(...layouts.map(...))` e `lines.push(...)` com argumentos espalhados: ambiente com 200000 linhas lançava `RangeError` (`matrix`, `cases`, `aligned`). | `maxOf` e `appendAll` (laços) em `math-layout.ts`. | corrigido |
| U09B-011 | medium | `markdown/latex.ts:945,957,973` | `result.trimEnd()` sobre o resultado inteiro a cada operador achata a string a cada passo: `=` x100000 levava 2 s (quadrático). O teste exige menos de 40 caracteres varridos por caractere da fonte; `relation` e `negative space` falhavam. | `OutputBuffer` com corte do fim em O(1) amortizado. Hoje `=` x60000 = 6 ms; `a_b` em display x60000 = 106 ms. | corrigido |
| U09B-012 | medium | `markdown/latex.ts:1413` (`findEnvironmentEnd`) | Um `indexOf` do marcador de fim por nível de aninhamento: `\begin{equation}` x3000 aninhado levava 3 s. | Varredura única linear que conta aberturas e fechamentos. | corrigido |
| U09B-013 | medium | `line-editing/input.ts:426-440` (`handlePaste`) | Colar `\u0090` (C1 DCS) x20000/40000/80000 levava 168/667/2845 ms: a regex de string C1 sem terminador relê o resto a cada início. | `line-editing/paste-sanitize.ts` (`sanitizePaste`): regex só para sequências com ESC e CSI C1, mais `stripC1Strings` linear para DCS/SOS/OSC/PM/APC C1; mesma semântica (o trecho inteiro some). Hoje 1 ms nos três tamanhos. | corrigido |
| U09B-014 | low | `line-editing/input.ts:428` | `pushUndo()` rodava antes da limpeza: colar só sequências de escape registrava um passo de undo que não muda nada. | O passo só é gravado quando o texto limpo não é vazio. | corrigido |
| U09B-015 | low | `line-editing/input.ts:111` | O marcador `\x1b[201~` era procurado desde 0 a cada pedaço: 200300000 caracteres varridos para 200000 colados (quadrático). | Busca a partir do trecho que ainda pode conter um marcador partido (`max(0, tamanho anterior - 5)`). | corrigido |
| U09B-016 | medium | `line-editing/input.ts:48,259,453-455` | `mask` de mais de uma unidade de código (ex.: `"🔒"`): a coluna do cursor contava 1 por grapheme (`"> 🔒[🔒]🔒"` com o cursor no lugar errado) e o clique do mouse mapeava para as colunas do valor escondido. | Cursor = `graphemeCount * mask.length` unidades de máscara; `handleMouse` usa a largura da máscara. | corrigido |
| U09B-017 | low | `line-editing/input.ts:76` (`setValue`) | O cursor mantido após `setValue` podia cair dentro de um par substituto ou cluster (`'\ud83dz\ude42x'` ao editar). | `setValue` encaixa o cursor no início do grapheme (`graphemeStart`). | corrigido |
| U09B-018 | medium | `line-editing/input.ts:453` (`render`) | Valor definido por `setValue` com controles (`"a\x1b[2Jb\x07\x9d52;c;QQ==\x9c\n\x7f"`) saía cru na linha: o Input podia enviar sequências ao terminal. | `render` mostra C0 como U+2400+código, DEL como U+2421, C1 como U+FFFD. | corrigido |
| U09B-019 | low | `line-editing/kill-ring.ts:8`, `undo-stack.ts:8` | Sem limite de tamanho: 1000 mortes e 5000 snapshots ficavam retidos (`structuredClone` por passo) enquanto o Input vivesse. | `KillRing(maxEntries = 120)` e `UndoStack(maxEntries = 1000)` descartam o mais antigo. Argumento aditivo de construtor. | corrigido (efeito de comportamento em T1, ver R6) |
| U09B-020 | low | `kill-ring.ts:23,38`, `word-navigation.ts:42,54` | Asserções não nulas `!` (`this.ring.pop()!`, `segments[length - 1]!`, `matches[length - 1]!`). | Guardas explícitas; `PUNCTUATION_GLOBAL` no nível do módulo. | corrigido |
| U09B-021 | low | `test/markdown/latex.test.ts:~510` (HEAD) | Teste de tempo de relógio (`performance.now`) para um caso linear: flaky em máquina carregada. | Substituído por contagem de passos: `charAt` com 50k contra 100k espaços, razão <= 2,5. Contrato antigo (tempo) e novo (passos) em "Testes". | corrigido |
| U09B-022 | medium | `latex.ts` 1698 linhas, `markdown.ts` 1171, `markdown.test.ts` 2077 | Três arquivos acima de 800 linhas (limite do contrato e de `AGENTS.md`); os dois de código estavam em `structure-upstream.txt`. | Divisão por responsabilidade (ver "Estrutura" e "Mapa de renomeações"). | corrigido |
| U09B-023 | low | caminhos próprios | `tsc` com as flags estritas (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`): 123 erros (latex.ts 3, markdown.ts 100, markdown.test.ts 17, input.test.ts 1, virtual-terminal.ts 2). | 0 erros hoje, sem `any`, `!`, cast novo nem `@ts-ignore` (ver "Tipagem estrita"). | corrigido |
| U09B-024 | low | `README.md` | Deriva do README: Input sem opções, `onEscape`, `mask`, `clear()`, sanitização do paste, teclas `Alt+D`, `Ctrl+Y`/`Alt+Y`, `Ctrl+-`; Markdown sem `MarkdownOptions`, `codeBlockIndent`, sanitização, matemática, tabelas; interface `Terminal` sem `restoreOnExit`, `drainInput`, `kittyProtocolActive`, `setTitle`, `setProgress`, `setProgramStatus`; `ImageOptions` sem `imageId`; o Quick Start importava `./test/test-themes.ts`, que o pacote não publica (`files` só lista `dist` e `native`). | README atualizado contra o código; o Quick Start usa um tema inline. | corrigido |
| U09B-025 | low | `src/index.ts` | 61 dos 185 exports nomeados não são usados fora de `packages/tui` (lista em R7). É API pública: remover é decisão de versão. | `index.ts`: só o caminho de `renderLatex` mudou (`./markdown/latex/render-latex.ts`); nada removido nem reordenado. | registrado (decisão do dono; sem edição) |
| U09B-026 | low | `package.json:5,45` | Há `main` e `types`, mas não há campo `exports`: qualquer subcaminho `dist/**` é importável, então a superfície pública é maior que `index.ts` e a divisão em subpastas vira API de fato. Nenhum importador fora do pacote usa subcaminho de `dist` (`rg "@nycode/tui/"`: só mapas de `paths` do tsconfig e nomes de `Symbol.for`). | Sem mudança: o brief proíbe editar `package.json`. | registrado (decisão do dono; sem edição) |
| U09B-027 | medium | `markdown/blocks/markdown-inline.ts:79-84` (`case "link"`, igual no HEAD em `markdown.ts`) | Com `hyperlinks: true`, um link cujo destino `isSafeHyperlinkTarget` recusa (sem esquema http, https, file ou mailto: `[the docs](docs/a.md)`, `[section](#usage)`, `[x](/etc/hosts)`, `[x](javascript:alert(1))`, `[x](<-rf>)`) saía só com o texto: `hyperlink()` devolve o texto puro e o ramo OSC 8 nunca imprime o destino. Sem hiperlinks o mesmo link mostra `the docs (docs/a.md)`. O usuário perdia a única informação de para onde o link vai (contrato novo de `isSafeHyperlinkTarget` em `image/image-fallback.ts`, U09F-002 da lane T6). Vermelho: 7 casos (`/tmp/t2/red-links.txt`). | O ramo OSC 8 só vale quando `getCapabilities().hyperlinks && isSafeHyperlinkTarget(token.href)`; os outros casos caem no mesmo ramo de fallback de antes (um só caminho, sem cópia): texto estilizado mais `(href)` quando difere do texto. Um destino permitido continua OSC 8 sem URL impressa. O destino impresso passa pela mesma sanitização do resto do texto (o `source-sanitizer.ts` remove sequências da fonte antes do parse; há teste com `\x1b]52` e `\x1b[2J` no destino). | corrigido |

## TDD

Ordem seguida: divisões puras com testes verdes, depois testes novos rodados contra a árvore antiga (HEAD extraído em `/tmp/t2/old`) para ver o vermelho, depois as correções. Os tempos do vermelho são evidência e não entram nos testes: os testes de desempenho contam passos (caracteres lidos, passos de `charAt`) ou usam limite estrutural.

### Vermelho (HEAD `0ed4c70f8`)

Markdown e LaTeX:

```text
comando: cd /tmp/t2/old && NYCODE_TUI_STRICT=1 node --test test/markdown/latex-hardening.test.ts test/markdown/markdown-hardening.test.ts
ℹ tests 37
ℹ pass 4
ℹ fail 32
ℹ skipped 1
```

O pulado é `scans a long run of unterminated sequences in one pass`: no HEAD não termina em 600 s (R5), então foi pulado só na rodada vermelha; no estado atual ele roda e passa. Os 4 que passam são guardas do comportamento que já valia. Mensagens de falha escolhidas:

```text
AssertionError: \constructor -> function Object() { [native code] }
Actual message: "Maximum call stack size exceeded"                (deep nesting; reserved marker; 200000 rows)
AssertionError: width 1 padding 1: [" h "," i "," t "," h "," e "," r "," e "]
AssertionError: ["=","","# Heading"]                              (bounds how far an unclosed $$ looks for math)
AssertionError: "```js\u001b]0;title\u0007 ...\n  code ..."       (code language)
AssertionError: "│ quote \u001b[2J ..."                            (blockquote)
```

Controles na fonte, só esse grupo (`--test-name-pattern "reaches the output"`):

```text
ℹ tests 22
ℹ pass 2        (link title: o título não é renderizado; guarda)
ℹ fail 20
```

Corte no meio da linha (005), arquivo `/tmp/t2/midline-red.test.ts` (o mesmo teste vive em `markdown-hardening.test.ts`):

```text
ℹ tests 1
ℹ pass 0
ℹ fail 1
AssertionError: ["a   ...","b c ..."]
```

Input (`test/line-editing/input-hardening.test.ts` contra o HEAD):

```text
ℹ tests 9
ℹ pass 1        (guarda: texto normal acumulado)
ℹ fail 8
✖ puts the cursor on the right masked character for a mask longer than one code unit
✖ maps a click to the masked columns, not to the columns of the hidden value
✖ moves a cursor left inside a grapheme to the start of the grapheme
✖ does not record an undo step for a paste that adds nothing
✖ looks for the end marker only in the new part of the buffer     (200300000 characters scanned for 200000)
✖ renders control characters of a set value as visible placeholders, never raw
✖ keeps the most recent kills when the ring is full               (1000 entries)
✖ keeps the most recent snapshots when the stack is full          (5000 snapshots)
```

`test/line-editing/paste-sanitize.test.ts` (9 casos) cobre `sanitizePaste` diretamente; no HEAD a função não existe (a lógica estava inline em `handlePaste`), e o quadrático foi medido com `/tmp/t2/probe12.ts`:

```text
old 20000  168 ms     old 40000  667 ms     old 80000  2845 ms
tui 20000    1 ms     tui 40000    1 ms     tui 80000     1 ms
```

U09B-027, `test/markdown/inline/links.test.ts` (14 casos novos) contra a árvore sem a correção (`/tmp/t2/red-links.txt`):

```text
$ NYCODE_TUI_STRICT=1 node --test test/markdown/inline/links.test.ts
ℹ tests 25
ℹ pass 18
ℹ fail 7
✖ shows "the docs (docs/a.md)" without an OSC 8 link (hyperlinks true)
✖ shows "section (#usage)" without an OSC 8 link (hyperlinks true)
✖ shows "x (/etc/hosts)" without an OSC 8 link (hyperlinks true)
✖ shows "x (javascript:alert(1))" without an OSC 8 link (hyperlinks true)
✖ shows "x (-rf)" without an OSC 8 link (hyperlinks true)
✖ links an allowed target without printing it, next to a refused one
✖ prints the target without control characters (hyperlinks true)
    actual: 'the docs',   expected: 'the docs (docs/a.md)'
```

Os 7 que passam são guardas: os mesmos 5 destinos com `hyperlinks: false`, o texto igual ao destino e o destino sem controles com `hyperlinks: false`.

### Verde (árvore atual, depois da última edição de código)

```text
$ NYCODE_TUI_STRICT=1 node --test test/markdown/latex-hardening.test.ts test/markdown/markdown-hardening.test.ts test/line-editing/input-hardening.test.ts test/line-editing/paste-sanitize.test.ts
ℹ tests 63
ℹ pass 63
ℹ fail 0
ℹ skipped 0

$ python3 ~/.local/state/nycode-epic/bin/slot.py node-test 2 1500 env NYCODE_TUI_STRICT=1 node --test --test-concurrency=3 "test/markdown/**/*.test.ts" "test/line-editing/**/*.test.ts" test/image-line-export.test.ts
ℹ tests 363
ℹ suites 63
ℹ pass 363
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
```

Tempos depois da correção (Markdown, `/tmp/t2/probe7new.ts`; não entram em testes): `$$\n` x30000/60000/120000 = 48/138/253 ms (HEAD 4,5 s/19 s/77-94 s); `\[\n\n` x30000/60000/120000 = 476/978/2004 ms, linear (dobra com N); `$$ x\n\n` = 350/496/997 ms; `\[` órfão mais tabela x8000 = 93 ms (HEAD 519 ms).

## Estrutura

Antes (`structure.py`, caminhos próprios): 3 violações de tamanho (`latex.ts` 1698, `markdown.ts` 1171, `test/markdown/markdown.test.ts` 2077 linhas). Depois: 0 violações próprias.

Arquivos de código diretos por diretório (limite 7): `src/markdown` 6, `src/markdown/latex` 7, `src/markdown/blocks` 3, `src/line-editing` 5, `test/markdown` 5, `test/markdown/blocks` 3, `test/markdown/inline` 2, `test/markdown/support` 1, `test/line-editing` 5. O maior arquivo próprio é `latex/latex-parser.ts` com 706 linhas, depois `input.ts` 551 e `markdown.ts` 524. A proposta da fase 1 tinha 8 arquivos em `latex/`; `latex-parser.ts` absorveu o que seria o 8º para ficar em 7.

Comando: `python3 ~/.nycode/agent/bin/structure/structure.py --project-root . --json | python3 ~/.local/state/nycode-epic/bin/structure-summary.py - --list | grep -E ':packages/tui/(src/(markdown|line-editing|index)|test/(markdown|line-editing))'`: sem linhas.

## Mapa de renomeações

Mapa versionado: `docs/audits/epic-revisao-codebase-2026-12-01/layout-maps/T2-markdown-latex.tsv`, aplicado com `apply-move-map.py` (só o movimento de `latex.ts`). As extrações abaixo são edições minhas, sem mapa (código novo, não movido).

| Origem | Destino |
|---|---|
| `src/markdown/latex.ts` | `src/markdown/latex/latex-parser.ts` (movido) |
| `src/markdown/latex.ts` (tabelas de símbolos) | `src/markdown/latex/symbol-tables.ts` |
| `src/markdown/latex.ts` (conjuntos de comandos) | `src/markdown/latex/command-sets.ts` |
| `src/markdown/latex.ts` (sub/sobrescritos) | `src/markdown/latex/script-formatting.ts` |
| `src/markdown/latex.ts` (layout 2D e marcadores) | `src/markdown/latex/math-layout.ts` |
| `src/markdown/latex.ts` (ambientes) | `src/markdown/latex/latex-environments.ts` |
| `src/markdown/latex.ts` (`renderLatex`, `RenderLatexOptions`) | `src/markdown/latex/render-latex.ts` |
| `src/markdown/markdown.ts` (tipos e interfaces) | `src/markdown/markdown-types.ts` (`markdown.ts` reexporta os tipos) |
| `src/markdown/markdown.ts` (instância do marked) | `src/markdown/markdown-parser.ts` |
| `src/markdown/markdown.ts` (extensões de LaTeX) | `src/markdown/latex-tokenizer.ts` |
| `src/markdown/markdown.ts` (limpeza de tokens) | `src/markdown/token-cleanup.ts` |
| `src/markdown/markdown.ts` (render inline/listas/tabelas) | `src/markdown/blocks/markdown-{inline,lists,tables}.ts` |
| (novo) | `src/markdown/source-sanitizer.ts`, `src/line-editing/paste-sanitize.ts` |
| `test/markdown/markdown.test.ts` | `test/markdown/markdown.test.ts` (17), `markdown-latex.test.ts` (21), `blocks/lists.test.ts` (16), `blocks/quotes-and-spacing.test.ts` (16), `blocks/tables.test.ts` (15), `inline/links.test.ts` (11), `inline/styling.test.ts` (12), `support/markdown-test-support.ts` (helpers) |

Auditoria de literais de caminho (`audit-path-literal-rewrites.py --all` nos quatro prefixos: `src/markdown`, `test/markdown`, `src/line-editing`, `test/line-editing`, depois da nota do orquestrador sobre o `apply-move-map.py`): `0 CHANGED bare; 0 CHANGED anchored; 0 NEW bare; 0 NEW anchored`. Nada a restaurar nem a manter. Só `latex.ts` passou pela ferramenta; as demais divisões foram edições minhas.

Contagem de `it(`: 108 antes, 108 depois nos sete arquivos no momento da divisão (17+21+16+16+15+11+12); depois, `links.test.ts` ganhou 4 `it(` da U09B-027. `latex.test.ts` 25, `input.test.ts` 40, `input-paste-sanitize` 2, `word-navigation` 19, `image-line-export` 1: iguais antes e depois.

Importadores: `src/index.ts` aponta `renderLatex` para `./markdown/latex/render-latex.ts` (única edição do arquivo). Nenhum importador fora dos meus caminhos usa `markdown/latex.ts`. `markdown.ts` mantém um reexport de tipos de `markdown-types.ts` (`// epic-integration: importers move to <new path>, then this re-export goes`); o único importador de fora é o bench (R4).

## Tipagem estrita

Comando (raiz): `node_modules/.bin/tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`, depois filtro nos caminhos próprios.

- Antes: 123 erros nos caminhos próprios (`/tmp/t2/tsc-strict-before-t2.txt`): `latex.ts` 3, `markdown.ts` 100, `markdown.test.ts` 17, `input.test.ts` 1, `virtual-terminal.ts` 2.
- Depois: 0 (`/tmp/t2/tsc-strict-final.txt`). O total da árvore inteira é 5501 erros estritos em arquivos de outras lanes e de outros pacotes; fora do escopo. `tsc --noEmit` simples: 0 na árvore inteira.
- Como: guardas `tokens[i] === undefined`, tipos de campo `| undefined` (`mask?: string | undefined`, handlers do `VirtualTerminal`), laços no lugar de espalhamentos, `emStrong` por espalhamento condicional, guarda de `match[2]`. As verificações de tipo em tempo de execução de `html`/`default` em `renderToken` saíram, porque os tipos já garantem; o `default` ignora tokens sem texto inline e `case "image"` renderiza o texto alternativo.
- Sem `any`, sem `!`, sem cast novo, sem `@ts-ignore`. Casts que já existiam e não silenciam erro estrito: `as Tokens.List`, `as Tokens.Table`, `as LatexToken` (o marked não etiqueta esses tokens de modo que o TypeScript discrimine).

## Testes

Área, via gate (`slot.py node-test`), depois da última edição de código (correção da U09B-027): 363 casos, 363 passam. Por pasta: `test/markdown/**` 283 (224 originais + 59 novos), `test/line-editing/**` 79 (61 + 18 novos), `test/image-line-export.test.ts` 1. Base antes desta lane: 286. Antes da U09B-027 eram 349 (269 + 79 + 1).

Arquivos novos: `latex-hardening.test.ts` (5 `it(`, 9 casos), `markdown-hardening.test.ts` (13 `it(`, 36 casos), `input-hardening.test.ts` (9), `paste-sanitize.test.ts` (9 casos). Total de novos: 63, mais 14 casos da U09B-027 em `test/markdown/inline/links.test.ts` (4 `it(` novos além dos 11 de antes, com laços): 77.

Contratos antigos trocados (o teste estava errado ou obsoleto; o pedido e a especificação valem mais que o teste):

1. `latex.test.ts` ~510, teste de tempo de relógio: contrato antigo = "renderizar N espaços leva menos que X ms"; novo = o número de chamadas de `charAt` com 100k espaços é no máximo 2,5x o de 50k. Motivo: relógio depende da máquina (U09B-021).
2. Images, `keeps hard breaks after an inline image as separate rows`: contrato antigo = a sequência APC da imagem vinha na fonte Markdown crua; novo = a APC entra por `{ transform: () => transformed }`, o único caminho que pode inserir sequências depois da 001. O que o teste prova (quebra dura depois de imagem inline vira linha separada) não mudou.
3. `markdown-latex.test.ts`, `renders a table after an orphan \[ opener` e `does not pair an unclosed \[ with a later \[ across a table`: contrato antigo = o esperado tinha linhas de artefato (`""`, `"\\"`, `""`) deixadas pelo corte no meio da linha (005); a entrada `"\\\\["` é `\\[`, barra escapada mais `[`. Novo = sem linhas sobrando; a tabela e o texto aparecem uma vez cada.

Cobertura: não medida (`scripts/ci/run-static.sh` mede `BASE..HEAD` e exige commit, que esta lane não faz). Cada arquivo novo de código tem teste direto ou pelos testes de hardening e pelos 108 casos do Markdown.

## Achados herdados

Linhas 514-873 de `docs/audits/plano-remediacao-2026-11-27.md`, só o que toca meus arquivos. Todos conferidos por execução em `/tmp/t2/probe13.ts` na árvore atual:

| Id herdado | Estado no plano | Verificação agora |
|---|---|---|
| S06G3R1-001 (`\pi`/`\Pi` viraram `nycode`) | FIXED `f5cdf8387` | `\pi` = "π", `\Pi` = "Π", `\nycode` = `undefined`; teste em `latex.test.ts:537`. Continua corrigido. |
| S06G3R1-002 (marcadores PUA em limites de `\sum_{i=1}^{2^{N}}`) | FIXED `f5cdf8387` | `renderLatex("\\sum_{i=1}^{2^{N}} x", { display: true })` = `" N\n2\n ∑  x\ni=1"`, sem PUA. Continua corrigido; a 008 fecha o caso de PUA vindo da fonte. |
| S06G3R0-S2-F (ESC em texto do assistente) | FIXED `49b11cf02` | A contabilidade de largura estava certa, mas OSC 52 e CSI ainda chegavam crus ao terminal em 10 tipos de fonte: fechado de fato por U09B-001. |
| S06G3R1-003 (recursão sem limite no LaTeX) | FIXED `49b11cf02` | 5000 grupos aninhados não lançam (`renderLatex` devolve `undefined`). Continua corrigido; U09B-002 trata o aninhamento do Markdown, que o plano não cobria. |
| S06G3R1-F1 (ambientes homônimos aninhados) | FIXED `49b11cf02` | `\begin{matrix}\begin{matrix}a&b\end{matrix}&c\end{matrix}` = `"a │ b │ c"`. Continua corrigido; a 012 trocou o algoritmo por uma varredura linear e o teste herdado segue verde. |
| S06R1-5 (clique do Input com prompt fixo de 2 colunas) | FIXED `49b11cf02` | Teste em `input.test.ts:118`. Continua corrigido; a 016 cobre o caso da máscara. |
| S06R1-4 (sanitização do paste) | consta no plano | `input-paste-sanitize.test.ts` verde; a 013 troca a regex quadrática por `sanitizePaste` linear com o mesmo contrato. |

## Ripples fora do escopo

Formato: `caminho | texto antigo exato | texto novo exato | motivo`. A ordem das linhas muda quando outras lanes editam os mesmos arquivos, então o texto vale mais que o número. Nas linhas reais dos arquivos `residuo-allow.txt` o separador é ` | `.

R1. `scripts/ci/lint/structure-upstream.txt` (linhas 57 e 58 hoje) | remover as duas linhas, `packages/tui/src/markdown/markdown.ts` e `packages/tui/src/markdown/latex.ts` | (nenhuma; as duas linhas somem) | `markdown.ts` tem 524 linhas e `latex.ts` não existe mais; `AGENTS.md` proíbe manter na lista arquivo que já cumpre o limite.

R2. `scripts/ci/lint/residuo/residuo-allow.txt:77` | `packages/tui/src/markdown/latex.ts | \b[Pp]i: "[πΠ]" | falso-positivo | LaTeX Greek letter pi symbol mapping` | `packages/tui/src/markdown/latex/symbol-tables.ts | \b[Pp]i: "[πΠ]" | falso-positivo | LaTeX Greek letter pi symbol mapping` | o mapeamento `pi: "π"` e `Pi: "Π"` mora em `symbol-tables.ts` (linhas 21 e 39).

R3. `scripts/ci/lint/residuo/residuo-allow.txt:79` | `packages/tui/test/markdown/markdown.test.ts | \\pi\b | falso-positivo | LaTeX Greek letter pi test cases` | (remover a linha) | depois da divisão o único `\pi` de teste está em `test/markdown/latex.test.ts:537`, já coberto pela linha 78 (`\\+[Pp]i\b`); `grep` não acha `\\pi` nos outros arquivos de teste novos.

R4. `packages/tui/test/bench/alt-screen-large-transcript-bench.ts:25` (dono: lane do bench de tui) | `import { Markdown, type MarkdownTheme } from "../../src/markdown/markdown.ts";` | `import { Markdown } from "../../src/markdown/markdown.ts";` mais uma linha nova `import type { MarkdownTheme } from "../../src/markdown/markdown-types.ts";` | hoje funciona pelo reexport de tipos que deixei em `markdown.ts`; quando o importador mudar, o reexport sai. `test/manual/chat-simple.ts:11` importa só `Markdown`: sem mudança.

R5. `packages/tui/src/ansi-text/` (dono: lane de `ansi-text`; só proveniência, sem ação desta lane) | HEAD: `stripTerminalSequences`, `extractAnsiCode` e `wrapTextWithAnsi` eram quadráticos em sequências OSC/APC sem terminador: `"\x1b]".repeat(20000)` = 581 ms (`strip`) e 1973 ms (`wrapTextWithAnsi`), x40000 = 2338 e 9284 ms; `"\x1b_"` igual | árvore de trabalho atual (a lane dona já está dividindo o diretório e `ansiCodeLength` agora encerra a busca no próximo ESC): 0-1 ms e 13-29 ms para as mesmas entradas | motivo do registro: o teste `scans a long run of unterminated sequences in one pass` de `markdown-hardening.test.ts` não terminava no HEAD. Ele passa hoje pelo `source-sanitizer.ts` (varredura linear própria, que não depende de `ansi-text`), então não há acoplamento com essa correção.

R6. `packages/tui/src/editor/editor-document.ts` e `packages/tui/src/editor/editing/text-edits.ts` (T1) | usam `UndoStack` e `KillRing` sem argumento | sem mudança de texto | efeito de comportamento da 019: depois de 1000 passos de undo (e 120 mortes) o mais antigo é descartado também no Editor. Não rodei os testes do Editor (são de T1).

R7. Exports sem uso fora do pacote (U09B-025), só informação: CellDimensions, ColorMixSpace, ImageOptions, ImageProtocol, ImageRenderOptions, ImageTheme, IndexedColor, KeyEventType, KeybindingConflict, KeybindingDefinition, LoaderIndicatorOptions, MarkdownOptions, MouseRegionHandler, OklchChannels, OklchColorValue, OverlayBounds, OverlayMargin, OverlayUnfocusOptions, PrimaryScrollRect, RenderLatexOptions, RgbColorValue, ScrollViewOptions, ScrollViewScrollToOptions, SelectListTruncatePrimaryContext, SizeValue, StackChild, StackEntry, StackEntryOptions, StackOptions, StdinBuffer, StdinBufferEventMap, StdinBufferOptions, TerminalColorScheme, TuiAltScreenOptions, TuiInputListener, TuiInputListenerResult, TuiMouseButton, TuiMouseEventType, TuiStopOptions, ViewportTUI, allocateImageId, calculateImageRows, compositeTuiLine, deleteAllKittyImages, deleteKittyImage, encodeITerm2, encodeKitty, formatProgramStatus, getCellDimensions, getGifDimensions, getJpegDimensions, getPngDimensions, getWebpDimensions, isAppleTerminalSession, isFocusable, isKeyRepeat, isKittyProtocolActive, parseTerminalColorSchemeReport, renderLatex, setCellDimensions. Vários são só tipos de opções que uma API pública precisa exportar. O dono decide por versão; o brief manda não remover nem reordenar.

R8. `packages/tui/package.json` (U09B-026) | sem campo `exports` | sem texto novo (decisão do dono) | se o dono quiser fechar a superfície pública, `exports` precisa listar `.` e qualquer subcaminho que importadores usem; hoje nenhum importador fora do pacote usa subcaminho de `dist`.

## Candidatos a teste de propriedade

`fast-check` resolve a partir do `node_modules` da raiz (`node_modules/fast-check/lib/cjs/fast-check.js`), mas não é dependência declarada de `packages/tui` e o brief proíbe mexer em `package.json`; nenhum teste de propriedade foi adicionado. Candidatos, com a propriedade:

- `renderLatex(s, { display })` para qualquer string: nunca lança; a saída, quando existe, não contém U+F0000-U+F0005 nem NUL.
- `Markdown.render(width)` para qualquer fonte, `width >= 1` e `paddingX >= 0`: nunca lança; toda linha tem `visibleWidth <= width`; sem controles C0/C1 fora do que o tema ou `transform` insere.
- `sanitizePaste(s)`: idempotente; a saída não contém C0, DEL nem C1; `length <= 4 * s.length` (tab vira 4 espaços).
- `sanitizeMarkdownSource(s)`: idempotente; preserva `\t`, `\n` e `\r`; nunca aumenta o comprimento.
- `findEnvironmentEnd`: igual a uma implementação de referência (contagem ingênua por nível) em fontes pequenas com `\begin`/`\end` aleatórios.
- `blockLatexStart(s)`: se devolve índice `i`, então `tokenizeBlockLatex(s.slice(i))` reconhece um bloco.
- `KillRing` e `UndoStack`: `length <= cap` e a ordem de `pop` é a ordem inversa dos últimos `cap` `push`.

## O que não foi feito

- U09B-025 e U09B-026: exports sem uso e o campo `exports` do `package.json` ficam como achado; remover ou fechar a API pública muda a versão e o brief proíbe editar `package.json`.
- Colar `\x1b[200~` sem `\x1b[201~` direto em `Input.handleInput` deixa o `Input` em modo de colagem com o buffer sem limite. No TUI real, `stdin-buffer` (CHANGELOG `[Unreleased]`) já limita uma colagem que nunca termina; o caso só vale quando o `Input` é alimentado direto. Que sinal aborta a colagem (tamanho, tempo, outro ESC) é decisão de especificação, então não implementei.
- Matemática inline pendente (`looksLikePendingDollarMath` sobre o resto sem limite) e as regexes do próprio marked não têm janela; nas sondagens não ficaram quadráticas (a do `\[\n\n` x120000 leva 2 s, linear). Risco residual.
- `$$ prosa $$` na mesma linha continua virando matemática inline por desenho (`Pay 5$$ now and 6$$ later` renderiza `Pay 5now and 6 later`): comportamento do marked mais a extensão, não corrigido por esta lane.
- Nenhum teste de propriedade (ver seção acima); cobertura não medida; sem E2E.
- Não rodei `npm run check`, `./test.sh`, `npm test`, build, a suíte completa de `packages/tui`, os testes do Editor (T1) nem `scripts/ci/run-static.sh`: a regra da lane manda rodar só os checks que não compilam nada e os testes da área; o gate integrado cabe ao orquestrador.
- Casts que já existiam (`as Tokens.List`, `as Tokens.Table`, `as LatexToken`) ficaram.

## Diário

- 2026-12-01 #1: brief e contratos lidos; inventário criado (`git ls-files`, `wc -l`). Relatório 09b não existia. Próximo: baseline de testes da área, estrutura, tsc estrito, leitura dos arquivos.
- 2026-12-02 #2 (execução nova do T2, HEAD `0ed4c70f8`): inventário conferido no disco (`git status` vazio para os caminhos próprios, `wc -l` igual à tabela; nenhuma mudança de código da execução anterior). Próximo: baseline de testes da área, estrutura, tsc plain e estrito, leitura dos arquivos.
- 2026-12-02 #3: lidos src/markdown/markdown.ts e src/markdown/latex.ts inteiros. Sondagens (scripts em /tmp/t2/probe1.ts e probe2.ts, nao versionados) CONFIRMARAM por execucao: (a) `\constructor`/`\toString` no LaTeX devolvem "function Object() { [native code] }" (SYMBOLS[command] le a cadeia de prototipos); (b) marcador PUA literal na fonte (`\frac{U+F0000 0 U+F0001}{x}`) causa RangeError em renderLayout; (c) matriz com 200000 linhas -> RangeError (spread em Math.max/min); (d) blockquote/lista/enfase aninhados em 5000 niveis -> RangeError escapa de Markdown.render; (e) ESC/OSC 52/CSI em texto, codespan, bloco de codigo, lang e href passam crus para as linhas; (f) Markdown com paddingX=1 em width 2 devolve linhas de 3 colunas; (g) quadraticos medidos: `$$\n` x30000 = 5 s, `\begin{equation}` x3000 aninhado = 3 s, `=` x100000 no LaTeX = 2 s. Proximo: ler line-editing, index.ts, testes e arquivos de raiz; depois escrever os testes vermelhos.
- 2026-12-02 #4: leitura completa de todos os arquivos próprios de código e teste (README e CHANGELOG ainda não). Baseline: testes da área 286/286 verdes (gate `slot.py node-test`), tsc estrito 123 erros nos caminhos próprios (3 latex.ts, 100 markdown.ts, 17 markdown.test.ts, 1 input.test.ts, 2 virtual-terminal.ts), tsc plain 0, estrutura: 3 violações (latex.ts 1698, markdown.ts 1171, markdown.test.ts 2077). Contagem `it(`/`test(` antes: markdown.test 108, latex.test 25, input.test 40, input-paste-sanitize 2, word-navigation 19, image-line-export 1 (= 195 linhas; o runner conta 286 casos por laços). Ordem de trabalho: (1) divisão de latex.ts e markdown.ts e dos testes (extração pura, testes verdes), (2) testes vermelhos novos sobre os módulos divididos, (3) correções, (4) tipagem estrita, (5) relatório.
- 2026-12-02 #5: `latex.ts` movido por `apply-move-map.py` (mapa `layout-maps/T2-markdown-latex.tsv`) para `src/markdown/latex/latex-parser.ts` e extraído em 7 arquivos de `src/markdown/latex/` (symbol-tables, command-sets, script-formatting, math-layout, latex-environments, latex-parser 670 linhas, render-latex). Importadores `index.ts` e `markdown.ts` apontam para `render-latex.ts`. latex.test.ts verde (116 casos), tsc plain 0 nos caminhos próprios. Próximo: dividir markdown.ts.
- 2026-12-02 #6: `markdown.ts` dividido (markdown-types, markdown-parser, latex-tokenizer, token-cleanup, source-sanitizer a criar, blocks/markdown-{inline,lists,tables}); `markdown.test.ts` dividido em 7 arquivos (108 `it(` antes e depois; 224 casos verdes). Testes vermelhos novos: `test/markdown/latex-hardening.test.ts` e `markdown-hardening.test.ts`; vermelho no HEAD: 37 casos, 32 falham, 4 guardas passam, 1 (`unterminated sequences`) não termina em 600 s no HEAD (quadrático em ansi-text), pulado na rodada vermelha. Resumo em `/tmp/t2/red-block.md` (copiar para a seção TDD). Próximo: correções do latex (buffer de saída, lookup, reservados, sem spread, findEnvironmentEnd linear) e do Markdown (RangeError, padding, sanitizador, janela do `$$`).
- 2026-12-02 #7: latex fixes (OutputBuffer, lookup, reservados, maxOf/appendAll, findEnvironmentEnd linear) e markdown fixes (sanitizador, RangeError, padding, janela DISPLAY_MATH_LIMIT=8192, blockLatexStart so corta onde ha bloco) verdes: test/markdown/** 269 casos. Achado novo: start da extensao cortava paragrafo no 2o caractere (`a$$b$$ c` -> [a, 'b c']); testes 'orphan \\[' e 'unclosed \\[ later' tinham o artefato no esperado (contrato antigo: linhas '' e '\\' sobrando; novo: sem sobras). Proximo: Input (TDD), tipagem estrita, README/CHANGELOG, relatorio.
- 2026-12-02 #8: Input: sanitizePaste (paste-sanitize.ts, C1 linear), pushUndo so com paste nao vazio, mascara multi-unidade (cursor e mouse), setValue encaixa no grafema, controles viram placeholders no render, busca do marcador de fim so no trecho novo, KillRing (120) e UndoStack (1000) limitados, sem `!` em kill-ring/word-navigation. Testes novos: input-hardening (9, 8 vermelhos no HEAD: /tmp/t2/red-input.full.txt) e paste-sanitize (9). Quadratico do paste no HEAD medido com /tmp/t2/probe12.ts. Proximo: tipagem estrita, README/CHANGELOG, relatorio.
- 2026-12-02 #9: tipagem estrita 123 -> 0 nos caminhos próprios (tsc plain 0). README reescrito contra o código (Input, Markdown, Terminal, ImageOptions, Quick Start sem import de teste) e CHANGELOG `[Unreleased]` com 2 Changed e 5 Fixed. Herdados conferidos por execução (probe13). 61 de 185 exports sem uso externo.
- 2026-12-02 #10: relatório completo. Vermelho recolhido no relatório (a pasta /tmp não é versionada): markdown+latex 37 casos/32 falham, controles 22/20, Input 9/8, corte no meio da linha 1/1. R5 revisto: o quadrático de `ansi-text` já foi corrigido na árvore de trabalho pela lane dona (medido: 0-1 ms contra 581-2338 ms no HEAD). Verificação final: testes da área 349/349 (markdown 269, line-editing 79, image 1), tsc estrito 0 nos caminhos próprios, tsc plain 0, Biome limpo em 41 arquivos, `check-ts-relative-imports` limpo, estrutura sem violação própria, `check-path-fragments` 0. Ripples R1-R8 listados.
- 2026-12-02 #11: segunda nota do orquestrador (defeito do `apply-move-map.py` em literais fora de import): auditoria rodada, `0 CHANGED bare; 0 CHANGED anchored; 0 NEW bare; 0 NEW anchored`, nada restaurado. Sondagem `/tmp/t2/probe15.ts` achou U09B-027 (link com destino recusado perde o destino quando `hyperlinks` é true); a primeira nota não está no meu contexto, então registrei sem corrigir.
- 2026-12-02 #12: nota 1 do orquestrador recebida (U09B-027 é o assunto). Teste primeiro: 14 casos em `links.test.ts`, 7 vermelhos. Correção em `markdown-inline.ts` (condição `hyperlinks && isSafeHyperlinkTarget(href)`, fallback único). Verde: `links.test.ts` 25/25, `test/markdown/**` 283/283, área 363/363, tsc estrito 0 nos caminhos próprios, tsc simples 0, Biome limpo, `check-ts-relative-imports` limpo. CHANGELOG (Fixed) e README (Features do Markdown) atualizados. Nada em `src/image/**` nem `test/image/**` foi tocado.
