# 09d - `packages/tui`: tela alternativa, listas de seleção e componentes (lane T4, fase 2)

Lane T4 do épico de revisão. Caminhos próprios: `packages/tui/src/alt-screen/**`, `test/alt-screen/**`,
`src/selection-lists/**`, `test/selection-lists/**`, `src/components/**`, `test/components/**`, `test/manual/**`,
`test/bench/**`. Prefixo dos achados: U09D. Base: HEAD `ab68d66dd`.

## Inventário

| Arquivo (sob `packages/tui/`) | Linhas (base -> atual) | Lido | Achados |
|---|---|---|---|
| src/alt-screen/alt-screen-flash.ts | 51 -> 77 | sim | U09D-003; recebe `describeError` e a composição de flashes |
| src/alt-screen/alt-screen-frame.ts | novo, 169 | sim | extraído de `tui-alt-screen.ts` |
| src/alt-screen/alt-screen-search.ts | 327 -> 620 | sim | U09D-020; recebe `AltScreenSearchSession` |
| src/alt-screen/mouse/scrollbar-interaction.ts | novo, 110 | sim | extraído |
| src/alt-screen/mouse/sgr-mouse.ts | novo, 101 | sim | extraído |
| src/alt-screen/public-hooks.ts | 62 | sim | nenhum |
| src/alt-screen/scroll-to-end-indicator.ts | novo, 49 | sim | extraído |
| src/alt-screen/selection/clipboard-copy.ts | novo, 37 | sim | extraído; U09D-002 |
| src/alt-screen/selection/text-selection.ts | novo, 516 | sim | extraído; U09D-004/005 |
| src/alt-screen/tui-alt-screen.ts | 1852 (1873 no HEAD) -> 776 | sim | U09D-001..006, U09D-019 |
| src/alt-screen/wheel-scroll.ts | 82 | sim | nenhum |
| src/components/box.ts | 148 -> 155 | sim | U09D-008, U09D-021 |
| src/components/cancellable-loader.ts | 40 -> 41 | sim | U09D-011 |
| src/components/loader.ts | 128 -> 126 | sim | U09D-018 |
| src/components/mouse-region.ts | 33 | sim | nenhum |
| src/components/spacer.ts | 28 | sim | nenhum |
| src/components/text.ts | 115 | sim | U09D-017, U09D-021 |
| src/components/truncated-text.ts | 65 -> 66 | sim | U09D-007 |
| src/selection-lists/select-list.ts | 281 | sim | U09D-009; S9 sem efeito |
| src/selection-lists/settings-list.ts | 336 | sim | U09D-009, U09D-010, U09D-021 |
| test/alt-screen/exit-paths.test.ts | 119 | sim | testes de U09D-001 |
| test/alt-screen/host-callbacks.test.ts | 153 | sim | testes de U09D-002..006 |
| test/alt-screen/mouse-components.test.ts | 311 -> 312 | sim | tipagem estrita |
| test/alt-screen/public-hooks.test.ts | 143 | sim | nenhum |
| test/alt-screen/tui-alt-screen.test.ts | 2546 -> removido | sim | dividido em `test/alt-screen/tui-alt-screen/` |
| test/alt-screen/tui-alt-screen/alt-screen-test-support.ts | novo, 45 | sim | suporte comum + `lineAt` |
| test/alt-screen/tui-alt-screen/tui-alt-screen-images.test.ts | novo, 416 | sim | 12 casos |
| test/alt-screen/tui-alt-screen/tui-alt-screen-overlay-input.test.ts | novo, 406 | sim | 12 casos |
| test/alt-screen/tui-alt-screen/tui-alt-screen-rendering-and-indicator.test.ts | novo, 303 | sim | 9 casos |
| test/alt-screen/tui-alt-screen/tui-alt-screen-search-and-keyboard.test.ts | novo, 456 | sim | 13 casos |
| test/alt-screen/tui-alt-screen/tui-alt-screen-selection.test.ts | novo, 589 | sim | 20 casos |
| test/alt-screen/tui-alt-screen/tui-alt-screen-wheel-and-scrollbar.test.ts | novo, 398 | sim | 12 casos |
| test/alt-screen/wheel-scroll.test.ts | 47 | sim | nenhum |
| test/bench/alt-screen-large-transcript-bench.ts | 167 | sim | nenhum |
| test/bench/render-churn-bench.ts | 204 | sim | U09D-016 |
| test/components/box.test.ts | novo, 50 | sim | testes de U09D-008 |
| test/components/loader.test.ts | 94 -> 114 | sim | teste de U09D-011 |
| test/components/text.test.ts | 12 | sim | nenhum |
| test/components/truncated-text.test.ts | 129 -> 147 | sim | teste de U09D-007 |
| test/manual/chat-simple.ts | 130 -> 137 | sim | U09D-012 |
| test/manual/image-test.ts | 57 -> 61 | sim | U09D-013 |
| test/manual/key-tester.ts | 124 | sim | U09D-014 |
| test/manual/viewport-overwrite-repro.ts | 108 -> 105 | sim | U09D-015 |
| test/selection-lists/select-list.test.ts | 131 -> 148 | sim | teste de U09D-009 |
| test/selection-lists/settings-list.test.ts | 116 -> 160 | sim | testes de U09D-009/010 |

Total na base: 7867 linhas; atual: 8596 (testes novos e cabeçalhos de import dos arquivos divididos).

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|---|---|---|---|---|---|
| U09D-001 | média | src/alt-screen/tui-alt-screen.ts `afterTerminalStop` | `exit-paths.test.ts` "restores the terminal and rethrows when the final document render throws during stop": vermelho com o código de `ab68d66dd` (saída sem `\x1b[?1049l`); `altScreenActive` já era falso, então o handler de saída também não saía da tela alternativa | `try/catch/finally`: escreve a saída da tela alternativa e relança; capacidades restauradas no `finally` (`renderMainScreenDocument`) | corrigido (1ª execução; vermelho reproduzido nesta) |
| U09D-002 | média | src/alt-screen/tui-alt-screen.ts `copyActiveSelectionToClipboard` | `host-callbacks.test.ts` "flashes a failure instead of leaking a rejection...": vermelho (`Error: clipboard gone`, rejeição não tratada a partir do soltar do mouse) | `try/catch` em volta de `copySelection`, mensagem "Copy failed: ..." | corrigido (idem) |
| U09D-003 | média (segurança) | src/alt-screen/alt-screen-flash.ts `flash` | `host-callbacks.test.ts` "strips terminal sequences and control characters from flash messages": vermelho (OSC `\x1b]0;pwned` do host chegava ao terminal) | `replaceControlCharacters(stripTerminalSequences(message))` | corrigido (idem) |
| U09D-004 | média (segurança) | src/alt-screen/tui-alt-screen.ts clique em link | `host-callbacks.test.ts` "opens only safe OSC 8 targets from the transcript": vermelho (`javascript:alert(1)` chegava a `openUrl`) | só abre alvos aceitos por `isSafeHyperlinkTarget` (dono: `image/terminal-image.ts`) | corrigido (idem) |
| U09D-005 | baixa | src/alt-screen/tui-alt-screen.ts clique em link | `host-callbacks.test.ts` "flashes the error when the host URL opener throws": vermelho (erro engolido por `catch {}` vazio) | flash "Open link failed: ..." | corrigido (idem) |
| U09D-006 | baixa | src/alt-screen/tui-alt-screen.ts colar com botão direito | `host-callbacks.test.ts` "flashes the error when the host right-click paste throws": vermelho (`catch {}` vazio) | flash "Paste failed: ..." | corrigido (idem) |
| U09D-007 | baixa | src/components/truncated-text.ts `render` | `truncated-text.test.ts` "never exceeds width when padding exceeds it": vermelho `width 1: "  \u001b[0m.\u001b[0m  "` (5 colunas em largura 1) | padding limitado a `Math.min(p, Math.max(0, Math.floor((width-1)/2)))` | corrigido |
| U09D-008 | baixa | src/components/box.ts `render`/`handleMouse` | `box.test.ts` (novo, 2 casos): vermelho `width 1: "  x"`; o caso de mouse também falhava | `paddingXFor(width)` privado com o mesmo limite, usado no render e no mouse | corrigido |
| U09D-009 | baixa | src/selection-lists/select-list.ts:81, settings-list.ts (lista vazia) | vermelho `"  No matching commands"` e `"  No settings available"` mais largos que a largura pedida | `truncateToWidth(..., width, "")` | corrigido |
| U09D-010 | baixa | src/selection-lists/settings-list.ts `closeSubmenu` | `settings-list.test.ts`: `navigateTo` desconhecido reabria o submenu (`opened` 2, esperado 1) | `selectItem` devolve `boolean`; ativa só quando acha o alvo, senão restaura `submenuItemIndex` | corrigido |
| U09D-011 | baixa | src/components/cancellable-loader.ts `handleInput` | `loader.test.ts`: segundo Esc chamava `onAbort` de novo (AbortSignal é de uso único) | `if (this.aborted) return;` | corrigido |
| U09D-012 | baixa | test/manual/chat-simple.ts | rastreio: `/clear` (`splice(2, n-3)`) mantinha a 1ª mensagem; `/delete` com guarda `> 3` não apagava a única; loader removido sem `stop()` (intervalo vivo); Ctrl+C anunciado não saía (modo raw não gera SIGINT) | `splice(1, n-2)`, guarda `> 2`, `loader.stop()`, saída por `addInputListener` + `matchesKey(data, "ctrl+c")` | corrigido (sem teste: o script abre um ProcessTerminal real) |
| U09D-013 | baixa | test/manual/image-test.ts | `import "fs"`, `editor as any`, Ctrl+C cru não casa no protocolo Kitty | `node:fs`, `Component` real, `matchesKey` | corrigido (idem) |
| U09D-014 | baixa | test/manual/key-tester.ts | `padEnd` mede unidades UTF-16; C0/C1 crus chegavam ao terminal; `charCodeAt` partia pares substitutos | `truncateToWidth(line, width, "...", true)`, `\xNN` para C0/C1, `codePointAt` | corrigido (idem) |
| U09D-015 | baixa | test/manual/viewport-overwrite-repro.ts | no erro parava uma TUI nova (não a iniciada) e engolia o erro do `stop`; largura por `line.length` | `ui` no escopo do módulo, erro do `stop` relatado, `truncateToWidth` | corrigido (idem) |
| U09D-016 | baixa | test/bench/render-churn-bench.ts | bytes contados como `data.length` (UTF-16); cast `as SamplingNode` | `Buffer.byteLength(data)`; cast removido (tipo compatível) | corrigido (bench não rodado) |
| U09D-017 | info | src/components/text.ts `render` | ramo `[""]` inalcançável | removido | corrigido |
| U09D-018 | info | src/components/loader.ts | `ui: TUI \| null` sempre definido; `render` sem `override` | `private readonly ui: TUI`, `override render` | corrigido |
| U09D-019 | info | src/alt-screen/tui-alt-screen.ts `handleMouseEvent` | `this.mousePressTarget!` evitável | alvo lido uma vez em variável local | corrigido |
| U09D-020 | info | src/alt-screen/alt-screen-search.ts | `findAltScreenSearchMatches` exportada só para teste | removida; testes usam `new AltScreenSearchIndex().search(...).matches` | corrigido |
| U09D-021 | info | box.ts, settings-list.ts, text.ts | `invalidate?.()` em método obrigatório; `newValue` `string \| undefined` sem estreitar; opcionais sem `\| undefined` | chamada direta, `if (newValue === undefined) return;`, `T \| undefined` | corrigido |

Suspeitos descartados: S9 (`SelectList` seta para cima em lista filtrada vazia deixa `selectedIndex = -1`): sem efeito
observável, `render` mostra a mensagem de vazio, Enter e mouse guardam o item e `setFilter` zera o índice; não mudado.
S12 (índices de `RegExpExecArray`) virou erro estrito e foi tratado na divisão. S13 falsificado por leitura (ver Diário).

## TDD

Vermelho reproduzido nesta execução com `src/alt-screen/tui-alt-screen.ts` e `alt-screen-flash.ts` de `ab68d66dd`
(cópia temporária, restaurada; `git status` limpo depois), comando
`NYCODE_TUI_STRICT=1 node --test test/alt-screen/exit-paths.test.ts test/alt-screen/host-callbacks.test.ts`:

```text
✖ restores the terminal and rethrows when the final document render throws during stop
  AssertionError: missing "\u001b[?1049l" in "\u001b[?2026h\u001b[?1006l...\u001b[?7h\u001b[?2026l"
✖ flashes a failure instead of leaking a rejection when the host copySelection rejects   Error: clipboard gone
✖ strips terminal sequences and control characters from flash messages   an OSC from the host must not reach the terminal
✖ opens only safe OSC 8 targets from the transcript   Expected values to be strictly deep-equal
✖ flashes the error when the host URL opener throws   The expression evaluated to a falsy value
✖ flashes the error when the host right-click paste throws   The expression evaluated to a falsy value
ℹ pass 3  ℹ fail 6
```

Verde com o código atual (baseline abaixo). Os outros 3 casos de `exit-paths.test.ts` (parada normal, handler de
`exit` sem `stop`, SIGTSTP) passaram com o código antigo: são testes de caracterização pedidos pelo brief (restauração
em todo caminho de saída), não provas de correção.

Achados novos desta execução, vermelho visto antes de cada correção (`node --test <arquivo>`):

```text
✖ truncated-text: width 1: "  \u001b[0m.\u001b[0m  "                     (U09D-007)
✖ box: width 1: "  x"; o caso de mouse também falhava                      (U09D-008)
✖ select-list: "  No matching commands" mais largo que 5                (U09D-009)
✖ settings-list: "  No settings available" mais largo que 5             (U09D-009)
✖ settings-list: opened 2 !== 1 com navigateTo desconhecido               (U09D-010)
✖ loader: onAbort chamado 2 vezes                                        (U09D-011)
```

Verde depois: box 2/2, truncated-text 10/10, select-list 7/7, settings-list 6/6, loader 5/5.

## Estrutura

Antes (HEAD `0ed4c70f8`): 2 violações nos caminhos próprios, `src/alt-screen/tui-alt-screen.ts` 1873 linhas e
`test/alt-screen/tui-alt-screen.test.ts` 2546 linhas. Depois: 0 violações (`structure.py` filtrado pelos 8 caminhos).
`src/alt-screen/` tem 7 arquivos de código diretos (`alt-screen-flash`, `alt-screen-frame`, `alt-screen-search`,
`public-hooks`, `scroll-to-end-indicator`, `tui-alt-screen`, `wheel-scroll`) e os subdiretórios `mouse/` (2) e
`selection/` (2). `test/alt-screen/` tem 5 arquivos diretos e `tui-alt-screen/` (7). Maior arquivo próprio agora:
`tui-alt-screen.ts` 776. Ripple: tirar `packages/tui/src/alt-screen/tui-alt-screen.ts` de
`scripts/ci/lint/structure-upstream.txt:63`.

## Mapa de renomeações

Nenhum mapa de movimentação usado; as divisões são edições desta lane. Nenhum importador fora dos caminhos
próprios muda: de fora só se importam `TuiAltScreen` e `TuiAltScreenOptions` de `tui-alt-screen.ts`, que ficam.

| Antes | Depois |
|---|---|
| `tui-alt-screen.ts`: sync output, cache Kitty, `renderFrameUpdate` interno | `alt-screen-frame.ts` (`KittyImageCache`, `renderFrameUpdate`, `deleteProtocolImages`) |
| `tui-alt-screen.ts`: indicador de ir ao fim | `scroll-to-end-indicator.ts` |
| `tui-alt-screen.ts`: parse SGR e criação de eventos | `mouse/sgr-mouse.ts` |
| `tui-alt-screen.ts`: hover e arraste da barra de rolagem | `mouse/scrollbar-interaction.ts` (`ScrollbarInteraction`) |
| `tui-alt-screen.ts`: seleção de texto, auto-rolagem, links | `selection/text-selection.ts` (`TextSelection`) |
| `tui-alt-screen.ts`: cópia OSC 52 / `copySelection` | `selection/clipboard-copy.ts` (`copyTextToClipboard`) |
| `tui-alt-screen.ts`: estado da busca e realces | `alt-screen-search.ts` (`AltScreenSearchSession`) |
| `tui-alt-screen.ts`: composição de flashes, `describeError` | `alt-screen-flash.ts` |
| `alt-screen-search.ts`: `findAltScreenSearchMatches` | removida (U09D-020) |
| `test/alt-screen/tui-alt-screen.test.ts` | `test/alt-screen/tui-alt-screen/{alt-screen-test-support.ts, tui-alt-screen-{rendering-and-indicator,wheel-and-scrollbar,search-and-keyboard,images,selection,overlay-input}.test.ts}` |

## Tipagem estrita

`tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride
--noFallthroughCasesInSwitch`, filtrado pelos caminhos próprios: 113 antes, 0 depois. tsc normal: 0 em `packages/tui`.
Sem `!`, cast, `any` nem `@ts-ignore` novos; testes estreitam com `lineAt(lines, index)` (`assert.ok`).

| Arquivo | Antes | Depois |
|---|---|---|
| src/alt-screen/tui-alt-screen.ts (e os extraídos) | 60 | 0 |
| test/components/truncated-text.test.ts | 14 | 0 |
| test/selection-lists/select-list.test.ts | 11 | 0 |
| src/components/text.ts | 11 | 0 |
| src/components/box.ts | 4 | 0 |
| test/bench/render-churn-bench.ts | 3 | 0 |
| test/alt-screen/tui-alt-screen.test.ts (dividido) | 3 | 0 |
| test/alt-screen/mouse-components.test.ts | 3 | 0 |
| src/selection-lists/settings-list.ts | 2 | 0 |
| test/manual/chat-simple.ts | 1 | 0 |
| src/components/loader.ts | 1 | 0 |

## Testes

Baseline da área (HEAD `0ed4c70f8`, `slot.py node-test ... "test/alt-screen/**" "test/selection-lists/**"
"test/components/**"`): 135 testes, 135 passam, 0 falham, 0 pulados.

Depois: 142 testes, 142 passam, 0 falham, 0 pulados (`/tmp/t4/area2.txt`; 7 casos novos: box 2, truncated-text 1,
select-list 1, settings-list 2, loader 1). Divisão de `tui-alt-screen.test.ts`: `it(` 78 antes e 78 depois, `assert`
312 antes e 312 depois.

Cobertura (`--experimental-test-coverage`, área inteira), linhas / ramos / funções dos arquivos de `src/` próprios:
alt-screen-flash 100/76/92, alt-screen-frame 100/99/100, alt-screen-search 98,6/79/92, scrollbar-interaction
100/96/100, sgr-mouse 97/96/100, public-hooks 100/100/100, scroll-to-end-indicator 100/79/100, clipboard-copy
100/100/100, text-selection 97,9/86/100, tui-alt-screen 98,7/92/94, wheel-scroll 98,8/82/100, box 81,9/74/62,
cancellable-loader 100/100/100, loader 95/94/87, mouse-region 94/100/80, text 84/86/71, truncated-text 97/100/75,
select-list 96,8/83/95, settings-list 93/80/89. Todos >= 80% em linhas; medido só com os testes desta área (outros
pacotes também exercitam `box` e `text`).

## Achados herdados

`rg` dos caminhos próprios em `docs/audits/plano-remediacao-2026-11-27.md` (linhas 514-873 e o resto):

| id | onde | veredito |
|---|---|---|
| S06G2R1-001 | `tui-alt-screen.ts` overlay mais alto que o terminal | corrigido de fato: `showOverlay` limita `maxHeight` a `100%`; teste "...(S06G2R1-001)" em `tui-alt-screen-overlay-input.test.ts` verde |
| S06G2R1-002 | arraste da barra não terminava quando o soltar caía num overlay | corrigido de fato: `ScrollbarInteraction` roda antes do despacho ao overlay enquanto arrasta; teste "ends a scrollbar drag when the release lands on an overlay opened mid-drag" verde |
| S02R1-1, S02R2-10, S02R2-9, S02R3-1 | citam `components/text.ts`, `loader.ts`, `select-list.ts` como contexto | obsoleto para esta lane: `Text` preserva ANSI por projeto; a correção (sanear no chamador, `sanitizarExibicao`) é do coding-agent e está marcada FIXED `971531dd0` |
| S06R1-4 | `components/input.ts` | obsoleto para esta lane: o arquivo agora é `src/line-editing/input.ts`, fora dos caminhos próprios |
| S06G2R0-001/003/004, s06-002 | `components/editor.ts` | obsoleto para esta lane: o editor saiu de `components/` (lane do editor) |

## Ripples fora do escopo

Formato: `caminho | antigo exato | novo exato | por quê`.

- `scripts/ci/lint/residuo/residuo-allow.txt:46 | packages/tui/test/alt-screen/tui-alt-screen.test.ts | earendil-works/pi-tui | terceiros | sample text for URL wrapping | packages/tui/test/alt-screen/tui-alt-screen/tui-alt-screen-selection.test.ts | earendil-works/pi-tui | terceiros | sample text for URL wrapping | o teste foi dividido; a string está na linha 266 do arquivo novo`
- `scripts/ci/lint/structure-upstream.txt:63 | packages/tui/src/alt-screen/tui-alt-screen.ts | (linha removida) | o arquivo tem 776 linhas e não pode ficar na lista de exceções`
- T3, `packages/tui/src/tui/tui.ts:1151` (`TuiBase.stop`): sem `try/finally`; se `afterTerminalStop` lança (U09D-001 relança de propósito), `ownsTerminal` fica `true` e o ouvinte de SIGTSTP fica preso. Sugestão: restaurar esse estado num `finally`.
- T6, `packages/tui/src/image/terminal-image.ts:817` (`isSafeHyperlinkTarget`): alvo sem esquema é aceito, inclusive `-x`; verificar se o abridor do host (`open`/`xdg-open`) recebe o alvo depois de `--`, senão rejeitar alvos que começam com `-`.
- Auditorias históricas (`docs/audits/{kimicode,dsh,codex}-vs-nycode/...`) citam `test/tui-alt-screen.test.ts` e `findAltScreenSearchMatches`: registro de época, não atualizar; só nota.

## Linhas de CHANGELOG

Para `packages/tui/CHANGELOG.md`, `## [Unreleased]` / `### Fixed` (arquivo da T2):

- Fixed the alternate screen staying active when the final document render throws during `stop()`.
- Fixed fullscreen copy, link-open and right-click paste errors being swallowed or leaking as unhandled rejections; they now show an error flash.
- Fixed flash messages passing terminal control sequences from the host to the terminal.
- Fixed fullscreen OSC 8 link clicks opening unsafe targets such as `javascript:` URLs.
- Fixed `Box` and `TruncatedText` rendering wider than the requested width when padding exceeds it.
- Fixed `SelectList` and `SettingsList` empty-list messages exceeding narrow widths.
- Fixed `SettingsList` reopening the current submenu when `navigateTo` names an unknown item.
- Fixed `CancellableLoader` calling `onAbort` again on each Escape after it was aborted.

## Candidatos a teste de propriedade

`fast-check` resolve só por hoisting (declarado em `packages/coding-agent/package.json`, não em
`packages/tui/package.json`, que é da T2); usá-lo aqui criaria dependência fantasma. Candidatos, se a T2 declarar
`fast-check` como devDependency de `packages/tui`:

- `Box`, `TruncatedText`, `Text`: para todo texto (com SGR, CJK, emoji) e toda largura >= 1, `visibleWidth(linha) <= width`.
- `parseSgrMouseEvent` / `parseWheelEvent` (`mouse/sgr-mouse.ts`): toda string termina em `undefined` ou num evento com coordenadas inteiras >= 0; ida e volta com o formato `\x1b[<b;x;yM`.
- `AltScreenSearchIndex.search`: todo segmento devolvido cabe em `[0, visibleWidth(linha)]` e `startCol < endCol`.
- `TextSelection.getText`: selecionar a linha inteira devolve `stripTerminalSequences(linha).trimEnd()`.

## Como rodar os scripts manuais e benchmarks

Interativos, num terminal real (não rodados nesta lane):

- `cd packages/tui && node test/manual/chat-simple.ts` (Ctrl+C sai; `/clear`, `/delete`).
- `cd packages/tui && node test/manual/key-tester.ts` (mostra a sequência de cada tecla; Ctrl+C sai).
- `cd packages/tui && node test/manual/image-test.ts [imagem.png]` (padrão `/tmp/test-image.png`).
- `node packages/tui/test/manual/viewport-overwrite-repro.ts` a partir da raiz (tmux 80x12, instruções no cabeçalho).

Benchmarks (não rodados, proibido nesta lane):

- `node --experimental-strip-types packages/tui/test/bench/alt-screen-large-transcript-bench.ts` (raiz).
- `cd packages/tui && node test/bench/render-churn-bench.ts`.

## O que não foi feito e por quê

- Benchmarks não rodados (proibido pelo brief); a correção de U09D-016 só muda a contagem de bytes e o tipo.
- Scripts manuais não rodados: abrem um ProcessTerminal real ao importar; U09D-012..015 foram corrigidos por rastreio de código, sem teste automático.
- Teste de propriedade não escrito (dependência não declarada em `packages/tui`); candidatos acima.
- Ripples (residuo-allow, structure-upstream, T3, T6) não aplicados: arquivos de outras lanes.
- Um `biome check --write` anterior rodou sobre todo `packages/tui/test`; pode ter reformatado arquivos de outras lanes (por exemplo `test/keyboard/keybindings.test.ts`). Só formatação; conferir no diff integrado.
- `npm run check`, `./test.sh` e build não rodados (proibidos); o gate integrado é do orquestrador.

## Diário

- 2026-12-02: relatório criado; inventário feito. Próximo: baseline de testes e leitura.
- 2026-12-03 (2ª execução, HEAD `0ed4c70f8`): a 1ª execução parou sem handback. Em disco (checkpoint 4,
  `git diff --stat ab68d66dd HEAD`): `alt-screen-flash.ts` saneia mensagens de flash; `tui-alt-screen.ts` restaura a
  tela principal quando o render final lança em `stop()`, flasha falhas de `copySelection`/`openUrl`/colar com botão
  direito em vez de engolir, e só abre alvos OSC 8 seguros (`isSafeHyperlinkTarget`); testes novos
  `test/alt-screen/exit-paths.test.ts` (4 casos) e `test/alt-screen/host-callbacks.test.ts` (5 casos). O vermelho de
  cada teste não foi registrado: esta execução o reproduz revertendo a correção. Próximo: baseline da área.
- 2026-12-03: baseline da área 135/135; vermelho dos 6 testes herdados reproduzido (U09D-001..006). Lidos por
  inteiro: alt-screen-flash, public-hooks, wheel-scroll, alt-screen-search, components/*e selection-lists/*.
  Suspeitos anotados (a confirmar): S1 `TruncatedText` estoura a largura quando `width <= 2*paddingX`; S2 `Box` idem
  (`width < paddingX + 1`); S3 `SelectList` "  No matching commands" e `SettingsList` "  No settings available" sem
  truncar; S4 `SettingsList.closeSubmenu` com `navigateTo` desconhecido reabre o submenu do item atual; S5
  `CancellableLoader` chama `onAbort` de novo a cada Esc depois de abortado; S6 `settings-list.ts:296` `newValue`
  `string | undefined` (strict); S7 `Text.render` ramo `[""]` morto; S8 `invalidate?.()` em método obrigatório
  (`Box`, `SettingsList`); S9 `SelectList` seta/cima em lista vazia deixa `selectedIndex = -1`; S10 `Loader.ui`
  tipado `TUI | null` mas sempre definido. Próximo: ler `tui-alt-screen.ts`.
- 2026-12-03: `src/alt-screen/tui-alt-screen.ts` lido por inteiro (1873). Suspeitos novos: S11 `!` em
  `this.mousePressTarget!` (`handleMouseEvent`) evitável; S12 índices de `RegExpExecArray` (`sgr[1]`, `match[1]`) e
  `segments[i]` em `getWordSelection` sob `noUncheckedIndexedAccess`; S13 coordenada SGR enorme (`parseInt` -> `Infinity`).
  Observação fora do escopo (T3): `TuiBase.stop` (`src/tui/tui.ts:1151`) não usa `finally`, então se
  `afterTerminalStop` lança, `ownsTerminal` fica `true` e o ouvinte de SIGTSTP fica. Próximo: ler os testes.
- 2026-12-03: lidos por inteiro: exit-paths, host-callbacks, mouse-components, public-hooks, wheel-scroll,
  test/components/*, test/selection-lists/*; `tui-alt-screen.test.ts` linhas 1-1580. Próximo: 1581-2546.
- 2026-12-03: lidos por inteiro o resto de `tui-alt-screen.test.ts`, os 4 scripts manuais e os 2 benchmarks.
  Baselines: tsc estrito 113 erros nos caminhos próprios (`/tmp/t4/strict-mine-before.txt`); estrutura 2
  violações (`tui-alt-screen.ts` 1873, `tui-alt-screen.test.ts` 2546); fragmentos de caminho 0 nos 8 caminhos.
  Suspeitos novos: S14 `chat-simple` `/clear` apaga a mensagem de boas-vindas? (`splice(2, n-3)` com só 1 `Text`
  inicial: remove a 1ª mensagem do usuário e mantém... ver correção), `/delete` com guarda `> 3` e comentário errado,
  loader removido sem `stop()` (intervalo continua); S15 `image-test` importa `"fs"` e usa `editor as any`; S16
  `key-tester` `fit` usa `padEnd` (largura em unidades UTF-16) e `repr` deixa C0/C1 crus chegarem ao terminal,
  `charCodeAt` parte pares substitutos; S17 `viewport-overwrite-repro` no erro para uma TUI nova em vez da iniciada e
  usa `line.length`/`padEnd`; S18 `render-churn-bench` conta `data.length` (UTF-16) como bytes e usa cast
  `profile.head as SamplingNode`; S19 `findAltScreenSearchMatches` exportada só para teste. Próximo: testes vermelhos.
- 2026-12-02 19:00 (retomada após 429): `git status` nos caminhos próprios limpo (só este relatório alterado);
  baselines estrito (113) e de estrutura (2) refeitos, iguais. S13 falsificado por leitura: coordenadas SGR enormes
  passam por `Math.min/Math.max` em `getSelectionPoint`/`getScrollSelectionPoint` ou por testes de contenção em
  retângulo (`getScrollViewsAt`), então nada sai da tela. Próximo: testes vermelhos de S1-S5.
- 2026-12-02 19:10: testes vermelhos escritos e vistos falhar: S1 (`truncated-text.test.ts`), S2
  (`box.test.ts`, novo, 2 casos), S3 (`select-list.test.ts`, `settings-list.test.ts`), S4 (`settings-list.test.ts`),
  S5 (`loader.test.ts`). Próximo: correções.
- 2026-12-02 19:20: S1-S5 corrigidos e verdes (box 2/2, truncated-text 10/10, select-list 7/7, settings-list 6/6,
  loader 5/5). Junto: S6 (`newValue` estreitado), S8 (`invalidate()` sem `?.`). Próximo: limpezas S7/S10/S11 e
  tipagem estrita de components.
- 2026-12-02 19:35: limpezas feitas: S7 (ramo `[""]` morto em `Text`), S10 (`Loader.ui` `readonly TUI`), S11 (sem `!`
  em `handleMouseEvent`); campos opcionais de `Text`/`Box` como `T | undefined`; `override render` no `Loader`.
  Scripts manuais e bench corrigidos (S14-S18) por rastreio de código: `chat-simple` (`/clear` mantinha a 1ª
  mensagem, `/delete` não apagava a única mensagem, loader não parado, Ctrl+C anunciado não saía em modo raw);
  `image-test` (`node:fs`, Ctrl+C no protocolo Kitty, sem `as any`); `key-tester` (`fit` com `truncateToWidth` e
  preenchimento, C0/C1 escapados, `codePointAt`); `viewport-overwrite-repro` (restaura a TUI iniciada, sem `catch`
  vazio, largura por `truncateToWidth`); `render-churn-bench` (bytes por `Buffer.byteLength`, sem cast). Próximo:
  dividir `tui-alt-screen.ts`.
- 2026-12-02 20:10: `src/alt-screen/tui-alt-screen.ts` dividido (1873 -> 776): `alt-screen-frame.ts` (cache Kitty e
  escrita do quadro), `scroll-to-end-indicator.ts`, `mouse/sgr-mouse.ts`, `mouse/scrollbar-interaction.ts`,
  `selection/text-selection.ts`, `selection/clipboard-copy.ts`; sessão de busca e realces em `alt-screen-search.ts`
  (`AltScreenSearchSession`); composição de flashes e `describeError` em `alt-screen-flash.ts`. Marcadores K10 ficaram
  no mesmo arquivo. Nenhum importador externo muda (só `TuiAltScreen`/`TuiAltScreenOptions` são importados de fora).
  `findAltScreenSearchMatches` removida (S19). `test/alt-screen/tui-alt-screen.test.ts` dividido em
  `test/alt-screen/tui-alt-screen/` (suporte + 6 arquivos): `it(` 78 antes, 78 depois; `assert` 312 antes, 312 depois.
  Área: 142/142 verdes. Próximo: tipagem estrita dos testes, checagens, achados herdados.
- 2026-12-02 20:25: erros estritos dos testes corrigidos com `lineAt(lines, index)` (estreita com `assert.ok`, sem
  `!` nem cast). Checagens: tsc estrito 113 -> 0 nos caminhos próprios; tsc normal 0 em `packages/tui`; imports
  relativos exit 0; estrutura 0 violações nos caminhos próprios; fragmentos de caminho 0 nos 8 caminhos; área 142/142
  (`/tmp/t4/area2.txt`). Próximo: achados herdados, ripples e seções do relatório.
- 2026-12-02 20:35: cobertura medida (`node --test --experimental-test-coverage`, área inteira, 142/142): todo arquivo
  de `src/` próprio com linhas >= 81,94% (`box.ts` o menor). `fast-check` resolve só por hoisting (declarado em
  `packages/coding-agent/package.json`, não em `packages/tui/package.json`): teste de propriedade não escrito,
  candidatos listados. S9 rebaixado: sem efeito observável (`setFilter` zera o índice). Próximo: seções finais.
- 2026-12-02 20:50: relatório completo (inventário, achados U09D-007..021, estrutura, mapa, tipagem, testes,
  herdados, ripples, CHANGELOG, candidatos de propriedade, como rodar, pendências). Próximo: handback.

## Verificação do orquestrador (2026-12-02, drenagens 5 e 6)

- Vermelho reobservado numa cópia isolada do pacote (`node-test-red-check.py`): U09D-003 (mensagem de flash saneada),
  U09D-004 (clique em link só abre alvo seguro) e U09D-011 (`CancellableLoader` aborta uma vez), cada um `OK (with the
  fix: exit 0; without it: exit 1)`; a rodada com as 25 especificações do `tui` deu `25 proven, 0 not proven`.
- Pacote inteiro depois da integração (commit `018d373b6`): `tests 1411 / pass 1409 / fail 0 / skipped 2`.
- Ripples aplicados: `residuo-allow.txt:46` (caminho do teste dividido); a linha de `tui-alt-screen.ts` saiu de
  `structure-upstream.txt`; o ripple para T3 (`TuiBase.stop` sem `finally`) virou U09C-S12, corrigido por TDD; a nota
  para T6 sobre `isSafeHyperlinkTarget` foi respondida por U09F-002. Linhas de CHANGELOG entraram no `[Unreleased]`.
- Ficam: os scripts manuais e os benchmarks do pacote não foram executados (abrem um terminal real; bench fora do
  escopo de verificação).
