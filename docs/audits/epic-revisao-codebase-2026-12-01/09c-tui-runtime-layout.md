# 09c: revisão de `packages/tui` runtime do TUI e layout (lane T3, fase 2)

Prefixo dos achados: U09C. Caminhos próprios: `packages/tui/src/tui/**`, `packages/tui/test/tui/**` (inclui
`overlay/`), `packages/tui/src/layout/**`, `packages/tui/test/layout/**`.
Base da primeira execução: HEAD `ab68d66dd`. Base desta execução (reinício): HEAD `0ed4c70f8` (checkpoint 4 =
`20d4ef2d9` mais merge de `origin/main`), `git status` limpo nos caminhos próprios.

## Estado herdado da execução interrompida

- No disco (commitado no checkpoint 4): só o lote de movimentos `layout-maps/T3-1.tsv`, dois arquivos de teste
  movidos sem mudança de conteúdo (só especificadores de import):
  `test/tui/tui-render.test.ts -> test/tui/render/differential-render.test.ts` e
  `test/tui/overlay/overlay-non-capturing.test.ts -> test/tui/overlay/non-capturing/overlay-focus-restore.test.ts`.
  A divisão desses dois arquivos (o plano era recortar o resto em arquivos irmãos) não foi feita.
- Nenhuma correção, nenhuma divisão de código-fonte. Nenhum arquivo conta como lido por esta execução.
- Notas recuperadas (não verificadas) viram suspeitos na seção Achados assim que confirmados ou falsificados.

## Inventário

| Arquivo | Linhas | Lido | Achados |
|---|---|---|---|
| `src/layout/h-stack.ts` | 44 | sim | |
| `src/layout/layout-node.ts` | 51 | sim | |
| `src/layout/layout.ts` | 486 | sim | |
| `src/layout/scroll-view.ts` | 224 | sim | |
| `src/layout/scrollbar-image.ts` | 40 | sim | |
| `src/layout/stack.ts` | 154 | sim | |
| `src/layout/v-stack.ts` | 33 | sim | |
| `src/tui/tui-main-screen.ts` | 676 | sim | |
| `src/tui/tui.ts` | 1720 | sim | |
| `test/layout/layout.test.ts` | 389 | sim | |
| `test/layout/scrollbar-image.test.ts` | 42 | sim | |
| `test/tui/child-lines.test.ts` | 51 | sim | |
| `test/tui/container.test.ts` | 91 | sim | |
| `test/tui/overlay/non-capturing/overlay-focus-restore.test.ts` | 1289 | sim | |
| `test/tui/overlay/overlay-options.test.ts` | 584 | sim | |
| `test/tui/overlay/overlay-short-content.test.ts` | 62 | sim | |
| `test/tui/overlay/overlay-terminal-image.test.ts` | 250 | sim | |
| `test/tui/overlay/regression-overlay-cjk-boundary.test.ts` | 46 | sim | |
| `test/tui/overlay/tui-overlay-style-leak.test.ts` | 81 | sim | |
| `test/tui/render/differential-render.test.ts` | 1196 | sim | |
| `test/tui/suspend-signal.test.ts` | 108 | sim | |
| `test/tui/tui-cell-size-input.test.ts` | 82 | sim | |
| `test/tui/tui-shrink.test.ts` | 45 | sim | |

## Achados

Caminhos relativos a `packages/tui/`. Linhas no código atual (depois da divisão).

| Id | Severidade | Arquivo:linha | Evidência | Correção | Estado |
|---|---|---|---|---|---|
| U09C-S1 | média | `src/tui/tui-main-screen.ts:308`, `:525`, `:606` | O render completo escrevia uma linha mais larga que o terminal sem a guarda do caminho diferencial; o terminal quebrava a linha e deslocava a tela. O README diz que a linha é cortada. Teste "cuts an overflowing line in a full render too" vermelho: `actual: 'xxxxxxxxxxxxxxxxxxxx'` | `fitRenderedLine()` única nos dois caminhos: corta com `truncateToWidth`, ou lança erro com `NYCODE_TUI_STRICT=1` | corrigido |
| U09C-S2 | média | `src/tui/tui-main-screen.ts:550` | `NYCODE_TUI_DEBUG=1` gravava o render em `/tmp/tui` fixo (diretório compartilhado, nome previsível). O teste vermelho deixou um `render-*.log` em `/tmp/tui`, que foi removido | O dump de debug só é gravado em `logDirectory`; sem ele, nada é gravado | corrigido |
| U09C-S3 | baixa | `src/tui/tui-base.ts:165` | `setTerminalColorSchemeNotifications(true)` antes de `start()` escrevia `\x1b[?2031h` num terminal que o TUI ainda não controla. Vermelho: `actual: [ '\x1B[?2031h' ], expected: []` | Escreve só com `ownsTerminal`; o modo é aplicado em `start()`. Escopo reduzido: renderizar antes de `start()` é contrato usado por 10 arquivos de teste de outras lanes | corrigido (escopo reduzido) |
| U09C-S4 | baixa | `src/tui/terminal-color-query.ts:113`, `src/tui/tui-base.ts:208` | `stop()` deixava pendentes as consultas de cor (OSC 10/11/4): a promessa só resolvia no timeout, depois que o terminal já tinha sido devolvido. Vermelho: `actual: undefined, expected: { r: 0, g: 0, b: 0 }` | `TerminalColorQueries.settle()` em `stop()`: resolve as pendentes com o que já chegou e limpa `deliver` das que já expiraram; o timer zera `query.timer` | corrigido |
| U09C-S5 | info | `src/tui/mouse-events.ts:68`, `src/layout/stack.ts:26` | `in` em uniões tipadas (`"target" in result`, `"render" in child`) | Mantidos com comentário: são API pública sem tag usada por extensões; pôr tag quebraria a API | mantido, justificado |
| U09C-S6 | alta | `src/tui/tui-main-screen.ts:614`, `:647` | Sem `logDirectory`, o dump de overflow ia para `os.tmpdir()/nycode-tui-crash.log`: nome fixo em diretório compartilhado, `writeFileSync` segue symlink, modo 0644, então o conteúdo do transcript ficava legível por outros usuários | `crashLogDirectory()`: `logDirectory` ou `mkdtemp` `nycode-tui-XXXX` (0700); arquivo gravado com modo 0600 | corrigido |
| U09C-S7 | info | `src/tui/overlay/overlay-layout.ts:4`, `src/tui/tui-main-screen.ts:661` | Regex de porcentagem repetida 3x; `compositeLineAt` era invólucro de uma linha; comentário "Component interface" fora do lugar; `if (buffer)` sempre verdadeiro | `parsePercent` único (mantém a ordem das operações em ponto flutuante); `compositeLineAt` inlinado; comentário movido; `if` removido. `child.invalidate?.()` em `container.ts:102` mantido: componentes de extensões são JavaScript e podem não ter `invalidate` (o mesmo padrão aparece em 4 lugares do coding-agent) | corrigido |
| U09C-S8 | baixa | `src/tui/component.ts:65` | Regex OSC 133 copiada 3x (`layout.ts`, `tui-main-screen.ts`, `alt-screen/tui-alt-screen.ts`) | `OSC133_ZONE_PREFIX` agora tem dono único em `component.ts`. A cópia em `tui-alt-screen.ts` é ripple | corrigido nos caminhos próprios; ripple |
| U09C-S9 | baixa | `src/layout/layout-node.ts:31`, `src/layout/layout.ts:172` | Cast `node.state as ScrollView` | `ScrollLayoutNode.state: ScrollView`; `ScrollLayoutState` (sem uso) removido; cast eliminado | corrigido |
| U09C-S10 | info | `test/tui/overlay/overlay-short-content.test.ts` | `console.log` dentro de teste em vez de mensagem de asserção | Texto movido para a mensagem da asserção | corrigido |
| U09C-S11 | média | `src/tui/tui.ts` (1720 linhas), testes de 1289 e 1196 linhas | Arquivos acima do limite de 800 linhas | Divisão em camadas (seção Estrutura); testes divididos sem renomear | corrigido |
| U09C-S12 | média | `src/tui/tui-base.ts:212` (`stop`) | Achado da lane T4 (ripple em `09d`), confirmado pelo orquestrador: quando um gancho de `stop()` lança depois de o terminal ser devolvido (a tela alternativa relança de propósito o erro do render final, U09D-001), `ownsTerminal` ficava `true` e o ouvinte de SIGTSTP ficava registrado; com ele, Ctrl+Z deixa de suspender o processo. Teste vermelho "removes the listener when a stop() hook throws after the terminal was restored": `AssertionError: 1 == 0` | `try/finally` em volta dos quatro passos de restauração; o `finally` zera `ownsTerminal` e atualiza o ouvinte. Só `afterTerminalStop` roda código de componente; os outros três passos só escrevem sequências e ficam no mesmo `try` | corrigido (orquestrador) |

### Contrato de teste alterado (U09C-S6)

- Antes: "writes the crash dump to the OS temp directory instead of a home-directory default", que esperava
  `<os.tmpdir()>/nycode-tui-crash.log`.
- Depois: "writes the crash dump to a private directory under the OS temp directory", que espera um diretório
  `nycode-tui-XXXX` com modo 0700 sob `os.tmpdir()`, o arquivo `nycode-tui-crash.log` com modo 0600, e a mensagem de
  erro citando esse caminho.
- Motivo: o contrato antigo fixava o defeito de segurança S6 (nome previsível em diretório compartilhado, arquivo
  legível por todos). O que o teste antigo protegia continua garantido: o dump nunca vai para o diretório home.

## Estrutura

`tui.ts` (1720 linhas) foi dividido numa cadeia de herança `Container -> TuiOverlayHost -> TuiBase`. `TuiBase`
sozinho tinha 1111 linhas. Nas importações entre as camadas, `import type` foi usado onde possível, para evitar
ciclos ESM.

| Arquivo | Linhas | Conteúdo |
|---|---|---|
| `src/tui/tui.ts` | 107 | contrato `TUI` mais reexportações marcadas `// epic-integration: importers move to <novo caminho>, then this re-export goes` |
| `src/tui/tui-base.ts` | 464 | `TuiBase extends TuiOverlayHost` |
| `src/tui/tui-main-screen.ts` | 690 | sem mudança de forma |
| `src/tui/component.ts` | 76 | `Component`, `Focusable`, marcadores de cursor, `OSC133_ZONE_PREFIX` |
| `src/tui/container.ts` | 121 | `Container`, `renderChildLines` |
| `src/tui/mouse-events.ts` | 99 | tipos e despacho de mouse |
| `src/tui/terminal-color-query.ts` | 120 | `TerminalColorQueries` |
| `src/tui/overlay/overlay-host.ts` | 495 | `TuiOverlayHost`: foco, pilha de overlays, composição |
| `src/tui/overlay/overlay-layout.ts` | 151 | `resolveOverlayLayout` |
| `src/tui/overlay/overlay-types.ts` | 136 | tipos públicos de overlay |
| `src/tui/overlay/overlay-compositing.ts` | 70 | `compositeTuiLine`, `hideImagesUnderOverlay` |

Diretórios: `src/tui/` 7 arquivos de código; `src/tui/overlay/` 4; `test/tui/render/` 6; `test/tui/overlay/non-capturing/` 6;
`test/tui/overlay/` 6; `test/tui/` 6. Maior arquivo de teste: `overlay-options.test.ts` (585 linhas). Checagem
`structure.py`: nenhuma violação nos caminhos próprios. `check-path-fragments.py`: 0 fragmentos órfãos.

## Mapa de renomeações

- `packages/tui/test/tui/tui-render.test.ts -> packages/tui/test/tui/render/differential-render.test.ts` (T3-1, execução anterior)
- `packages/tui/test/tui/overlay/overlay-non-capturing.test.ts -> packages/tui/test/tui/overlay/non-capturing/overlay-focus-restore.test.ts` (T3-1, execução anterior)
- Nesta execução não houve renomeação: os arquivos novos foram criados ao lado dos antigos. O lote T3-2 não foi usado.

## Tipagem estrita

Com `--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`: 33
erros nos caminhos próprios antes e 1 depois. O erro restante é `src/tui/terminal-color-query.ts:34` (TS2375). Ele só
some com o ripple de `TerminalColors` em `src/color/terminal-colors.ts`, arquivo da lane T6 (veja Ripples).

## Testes

- Área própria (`test/tui/**`, `test/layout/**`, `NYCODE_TUI_STRICT=1`): `ℹ tests 173 / ℹ pass 173 / ℹ fail 0 /
  ℹ skipped 0`. Baseline: 166. Novos: 4 de TDD e 3 de propriedade.
- Divisões: `render/` com 41 `it(` antes e 41 depois; `non-capturing/` com 47 antes e 47 depois. Os nomes dos testes e
  a contagem de `assert.` são os mesmos.
- Cobertura de linhas (`--experimental-test-coverage`, só testes próprios): `tui-main-screen.ts` 93.9,
  `tui-base.ts` 87.1, `terminal-color-query.ts` 90.0, `overlay-host.ts` 90.5, `overlay-layout.ts` 100,
  `component.ts` 100, `container.ts` 91.7, `mouse-events.ts` 85.9, `tui.ts` 98.1, `layout.ts` 93.4,
  `scroll-view.ts` 86.7, `stack.ts` 95.5, `layout-node.ts` 100. Exceção: `h-stack.ts` tem 29.6, porque só os testes
  próprios entram na medição. A única mudança nesse arquivo foi uma linha de import.
- Também rodaram `test/alt-screen/**` e `test/color/terminal-colors.test.ts`: `ℹ tests 117 / ℹ pass 117`.
- tsc simples sem erros no repositório; Biome limpo; `check-ts-relative-imports` passa.

## Achados herdados

| Achado | Arquivo citado | Situação | Prova |
|---|---|---|---|
| S06G2R2-001 | `src/tui.ts:1173` | corrigido de fato | `test/tui/render/render-scheduling.test.ts`: "renders after restart when requestRender was called while stopped" e a variante `(true)` |
| S06G2R2-002 | `src/tui.ts:329` | corrigido de fato | `test/tui/overlay/non-capturing/overlay-no-op-guards.test.ts`: "hideOverlay() removes the visual-topmost overlay after focus() reordering" |
| S06G2R2-003 | `src/tui.ts:322` | corrigido de fato | `overlay-no-op-guards.test.ts`: "setHidden(false) after hide() is a no-op and does not focus removed overlay" |
| S06R0-9 | `src/tui-main-screen.ts:187` | corrigido de fato | `test/tui/render/kitty-image-cleanup.test.ts`: "does not delete or re-emit Kitty images strictly below the changed range" |
| T06R2-1 | `test/overlay-options.test.ts:50` | corrigido de fato | `test/tui/overlay/overlay-options.test.ts:72-74` confere uma única linha e o corte em 20 colunas |

As linhas de `tui-alt-screen.ts` (S06G2R1-001, S06G2R1-002) são da lane T4.

## Ripples fora do escopo

Formato: arquivo | texto antigo exato | texto novo exato | motivo. `\n` e `\t` são quebra de linha e tab.

- `packages/coding-agent/test/interactive-mode-status.test.ts` | `import { type Component, Container, type Focusable, type OverlayHandle, type TUI } from "../../tui/src/tui/tui.ts";` | `import type { Component, Focusable } from "../../tui/src/tui/component.ts";\nimport { Container } from "../../tui/src/tui/container.ts";\nimport type { OverlayHandle } from "../../tui/src/tui/overlay/overlay-types.ts";\nimport type { TUI } from "../../tui/src/tui/tui.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/alt-screen/alt-screen-flash.ts` | `import { type Component, compositeTuiLine } from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";\nimport { compositeTuiLine } from "../tui/overlay/overlay-compositing.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/alt-screen/alt-screen-search.ts` | `import type { Component, Focusable, OverlayHandle, OverlayOptions } from "../tui/tui.ts";` | `import type { Component, Focusable } from "../tui/component.ts";\nimport type { OverlayHandle, OverlayOptions } from "../tui/overlay/overlay-types.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/alt-screen/mouse/sgr-mouse.ts` | `import type { TuiMouseButton, TuiMouseEvent } from "../../tui/tui.ts";` | `import type { TuiMouseButton, TuiMouseEvent } from "../../tui/mouse-events.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/alt-screen/scroll-to-end-indicator.ts` | `import { compositeTuiLine } from "../tui/tui.ts";` | `import { compositeTuiLine } from "../tui/overlay/overlay-compositing.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/alt-screen/tui-alt-screen.ts` | `import {\n\ttype Component,\n\tContainer,\n\tCURSOR_MARKER,\n\tdispatchMouseEvent,\n\ttype OverlayHandle,\n\ttype OverlayOptions,\n\tretargetMouseEvent,\n\tTuiBase,\n\ttype TuiMouseDispatchResult,\n\ttype TuiMouseDispatchTarget,\n\ttype TuiMouseEvent,\n\ttype TuiStopOptions,\n\tVIEWPORT_TUI,\n\ttype ViewportTUI,\n} from "../tui/tui.ts";` | `import { type Component, CURSOR_MARKER, OSC133_ZONE_PREFIX } from "../tui/component.ts";\nimport { Container } from "../tui/container.ts";\nimport {\n\tdispatchMouseEvent,\n\tretargetMouseEvent,\n\ttype TuiMouseDispatchResult,\n\ttype TuiMouseDispatchTarget,\n\ttype TuiMouseEvent,\n} from "../tui/mouse-events.ts";\nimport type { OverlayHandle, OverlayOptions } from "../tui/overlay/overlay-types.ts";\nimport { TuiBase } from "../tui/tui-base.ts";\nimport { type TuiStopOptions, VIEWPORT_TUI, type ViewportTUI } from "../tui/tui.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/components/box.ts` | `import {\n\ttype ChildLines,\n\ttype Component,\n\tdispatchMouseToChildLines,\n\trenderChildLines,\n\ttype TuiMouseDispatchResult,\n\ttype TuiMouseEvent,\n} from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";\nimport { type ChildLines, dispatchMouseToChildLines, renderChildLines } from "../tui/container.ts";\nimport type { TuiMouseDispatchResult, TuiMouseEvent } from "../tui/mouse-events.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/components/mouse-region.ts` | `import {\n\ttype Component,\n\tdispatchMouseEvent,\n\ttype TuiMouseDispatchResult,\n\ttype TuiMouseEvent,\n\ttype TuiMouseEventResult,\n} from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";\nimport {\n\tdispatchMouseEvent,\n\ttype TuiMouseDispatchResult,\n\ttype TuiMouseEvent,\n\ttype TuiMouseEventResult,\n} from "../tui/mouse-events.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/components/spacer.ts` | `import type { Component } from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/components/text.ts` | `import type { Component } from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/components/truncated-text.ts` | `import type { Component } from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/editor/editor-component.ts` | `import type { Component } from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/editor/editor.ts` | `import {\n\ttype Component,\n\tCURSOR_MARKER,\n\ttype Focusable,\n\trenderFakeCursor,\n\ttype TUI,\n\ttype TuiMouseEvent,\n\ttype TuiMouseEventResult,\n} from "../tui/tui.ts";` | `import {\n\ttype Component,\n\tCURSOR_MARKER,\n\ttype Focusable,\n\trenderFakeCursor,\n} from "../tui/component.ts";\nimport type { TuiMouseEvent, TuiMouseEventResult } from "../tui/mouse-events.ts";\nimport type { TUI } from "../tui/tui.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/image/image.ts` | `import type { Component } from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/index.ts` | `export {\n\ttype Component,\n\tContainer,\n\tCURSOR_MARKER,\n\tcompositeTuiLine,\n\ttype Focusable,\n\tisFocusable,\n\tisViewportTUI,\n\ttype OverlayAnchor,\n\ttype OverlayBounds,\n\ttype OverlayHandle,\n\ttype OverlayMargin,\n\ttype OverlayOptions,\n\ttype OverlayUnfocusOptions,\n\trenderFakeCursor,\n\ttype SizeValue,\n\ttype TUI,\n\ttype TuiInputListener,\n\ttype TuiInputListenerResult,\n\ttype TuiMode,\n\ttype TuiMouseButton,\n\ttype TuiMouseEvent,\n\ttype TuiMouseEventResult,\n\ttype TuiMouseEventType,\n\ttype TuiStopOptions,\n\ttype ViewportTUI,\n} from "./tui/tui.ts";` | `export {\n\ttype Component,\n\tCURSOR_MARKER,\n\ttype Focusable,\n\tisFocusable,\n\trenderFakeCursor,\n\ttype TuiInputListener,\n\ttype TuiInputListenerResult,\n} from "./tui/component.ts";\nexport { Container } from "./tui/container.ts";\nexport type {\n\tTuiMouseButton,\n\tTuiMouseEvent,\n\tTuiMouseEventResult,\n\tTuiMouseEventType,\n} from "./tui/mouse-events.ts";\nexport { compositeTuiLine } from "./tui/overlay/overlay-compositing.ts";\nexport type {\n\tOverlayAnchor,\n\tOverlayBounds,\n\tOverlayHandle,\n\tOverlayMargin,\n\tOverlayOptions,\n\tOverlayUnfocusOptions,\n\tSizeValue,\n} from "./tui/overlay/overlay-types.ts";\nexport {\n\tisViewportTUI,\n\ttype TUI,\n\ttype TuiMode,\n\ttype TuiStopOptions,\n\ttype ViewportTUI,\n} from "./tui/tui.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/line-editing/input.ts` | `import {\n\ttype Component,\n\tCURSOR_MARKER,\n\ttype Focusable,\n\trenderFakeCursor,\n\ttype TuiMouseEvent,\n\ttype TuiMouseEventResult,\n} from "../tui/tui.ts";` | `import {\n\ttype Component,\n\tCURSOR_MARKER,\n\ttype Focusable,\n\trenderFakeCursor,\n} from "../tui/component.ts";\nimport type { TuiMouseEvent, TuiMouseEventResult } from "../tui/mouse-events.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/markdown/markdown.ts` | `import type { Component } from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/selection-lists/select-list.ts` | `import type { Component, TuiMouseEvent, TuiMouseEventResult } from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";\nimport type { TuiMouseEvent, TuiMouseEventResult } from "../tui/mouse-events.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/selection-lists/settings-list.ts` | `import type { Component, TuiMouseEvent, TuiMouseEventResult } from "../tui/tui.ts";` | `import type { Component } from "../tui/component.ts";\nimport type { TuiMouseEvent, TuiMouseEventResult } from "../tui/mouse-events.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/alt-screen/mouse-components.test.ts` | `import { Container, type TuiMouseEvent, type TuiMouseEventType } from "../../src/tui/tui.ts";` | `import { Container } from "../../src/tui/container.ts";\nimport type { TuiMouseEvent, TuiMouseEventType } from "../../src/tui/mouse-events.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/alt-screen/tui-alt-screen/tui-alt-screen-overlay-input.test.ts` | `import type { TuiMouseEvent } from "../../../src/tui/tui.ts";` | `import type { TuiMouseEvent } from "../../../src/tui/mouse-events.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/alt-screen/tui-alt-screen/tui-alt-screen-rendering-and-indicator.test.ts` | `import { CURSOR_MARKER } from "../../../src/tui/tui.ts";` | `import { CURSOR_MARKER } from "../../../src/tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/alt-screen/tui-alt-screen/tui-alt-screen-selection.test.ts` | `import { renderFakeCursor } from "../../../src/tui/tui.ts";` | `import { renderFakeCursor } from "../../../src/tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/ansi-text/tab-width.test.ts` | `import { type Component, CURSOR_MARKER, type TUI } from "../../src/tui/tui.ts";` | `import { type Component, CURSOR_MARKER } from "../../src/tui/component.ts";\nimport type { TUI } from "../../src/tui/tui.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/bench/alt-screen-large-transcript-bench.ts` | `import { Container } from "../../src/tui/tui.ts";` | `import { Container } from "../../src/tui/container.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/bench/render-churn-bench.ts` | `import { type Component, Container, CURSOR_MARKER } from "../../src/tui/tui.ts";` | `import { type Component, CURSOR_MARKER } from "../../src/tui/component.ts";\nimport { Container } from "../../src/tui/container.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/components/box.test.ts` | `import type { Component, TuiMouseEvent } from "../../src/tui/tui.ts";` | `import type { Component } from "../../src/tui/component.ts";\nimport type { TuiMouseEvent } from "../../src/tui/mouse-events.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/editor/text/editor-layout.test.ts` | `import { FAKE_CURSOR_START, renderFakeCursor } from "../../../src/tui/tui.ts";` | `import { FAKE_CURSOR_START, renderFakeCursor } from "../../../src/tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/line-editing/input-paste-sanitize.test.ts` | `import { CURSOR_MARKER, FAKE_CURSOR_END, FAKE_CURSOR_START } from "../../src/tui/tui.ts";` | `import { CURSOR_MARKER, FAKE_CURSOR_END, FAKE_CURSOR_START } from "../../src/tui/component.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/manual/image-test.ts` | `import type { Component, TUI } from "../../src/tui/tui.ts";` | `import type { Component } from "../../src/tui/component.ts";\nimport type { TUI } from "../../src/tui/tui.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/manual/key-tester.ts` | `import type { Component, TUI } from "../../src/tui/tui.ts";` | `import type { Component } from "../../src/tui/component.ts";\nimport type { TUI } from "../../src/tui/tui.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/manual/viewport-overwrite-repro.ts` | `import type { Component, TUI } from "../../src/tui/tui.ts";` | `import type { Component } from "../../src/tui/component.ts";\nimport type { TUI } from "../../src/tui/tui.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/test/markdown/markdown.test.ts` | `import type { Component, TUI } from "../../src/tui/tui.ts";` | `import type { Component } from "../../src/tui/component.ts";\nimport type { TUI } from "../../src/tui/tui.ts";` | símbolos saíram de `tui.ts` (divisão U09C-S11); a reexportação temporária some depois
- `packages/tui/src/alt-screen/tui-alt-screen.ts` | `const OSC133_ZONE_PREFIX = /^(?:\\x1b\\]133;[ABC](?:\\x07\|\\x1b\\\\))+/;\n` | `` (linha removida; o import acima passa a trazer `OSC133_ZONE_PREFIX` de `../tui/component.ts`) | U09C-S8: regex OSC 133 com dono único em `src/tui/component.ts`
- `packages/tui/src/color/terminal-colors.ts` | `\tforeground?: RgbColor;` | `\tforeground?: RgbColor \| undefined;` | tipagem estrita: `terminal-color-query.ts:34` cria o objeto com chaves explícitas `undefined`, que os testes comparam com `deepStrictEqual`
- `packages/tui/src/color/terminal-colors.ts` | `\tbackground?: RgbColor;` | `\tbackground?: RgbColor \| undefined;` | idem
- `packages/tui/src/color/terminal-colors.ts` | `\tpalette?: RgbColor[];` | `\tpalette?: RgbColor[] \| undefined;` | idem

São 37 linhas: 33 de import (inclui `src/index.ts`, que é da T2, e `tui-alt-screen.ts`, que é da T4), 1 de OSC 133 e 3 de
`TerminalColors` (uma mudança, em três campos). `scripts/fork/seams.txt` não cita caminhos de `src/tui/` e não precisa
de ripple.

## Candidatos a teste de propriedade

- `resolveOverlayLayout` já tem teste: `test/tui/overlay/overlay-layout.property.test.ts`, com 3 propriedades (fica
  dentro das margens; largura em porcentagem sem desvio de arredondamento; string que não é porcentagem cai na largura
  padrão). Resultado: 3/3.
- `fast-check` resolve a partir de `packages/tui` só porque o npm o elevou (*hoist*) do `coding-agent`; não está
  declarado em `packages/tui/package.json`. O agent e o schema já fazem o mesmo. A entrada de dependência fica com a
  T2 ou o orquestrador.
- Outros candidatos: `fitRenderedLine` (largura de saída menor ou igual à do terminal para qualquer linha) e
  `compositeTuiLine` (largura preservada na composição).

## Linhas de CHANGELOG (`packages/tui`, `### Fixed`)

- Uma linha mais larga que o terminal num render completo agora é cortada, ou lança erro com
  `NYCODE_TUI_STRICT=1`, como no render diferencial.
- O dump de crash por overflow, sem `logDirectory`, vai para um diretório privado (0700) sob o diretório temporário do
  sistema, com arquivo 0600.
- Os dumps de render de `NYCODE_TUI_DEBUG=1` são gravados só em `logDirectory`, e não mais em `/tmp/tui`.
- Os relatórios de esquema de cor (`?2031h`) só são ativados depois de `start()`.
- `stop()` liquida as consultas de cor do terminal que ainda estão pendentes.

## O que não foi feito

- Os 37 ripples não foram aplicados (são arquivos de outras lanes). Até a integração, as reexportações temporárias de
  `tui.ts` mantêm os importadores externos funcionando.
- Renderizar antes de `start()` continua permitido (decisão S3).
- `fast-check` continua sem declaração em `package.json`.
- Não rodaram: build, `npm run check`, `./test.sh` e as suítes de outras lanes (o coding-agent inclusive).

## Diário

- 2026-12-01: relatório criado; inventário feito. Próximo: baseline dos testes de `test/tui/**` e `test/layout/**`.
- 2026-12-02 (reinício): estado reconstruído do disco (acima). Próximo: baseline, leitura completa.
- 2026-12-02: baseline `test/tui/**` + `test/layout/**`: 166 testes, 166 passam, 0 falham, 0 pulados.
  Lidos por completo: `src/tui/tui.ts`, `src/tui/tui-main-screen.ts`. Próximo: `src/layout/*`, depois os testes.
- 2026-12-02: lidos `src/layout/*` (7 arquivos). Tipagem estrita antes: 33 erros nos caminhos próprios
  (`/tmp/t3-strict-mine-before.txt`: 12 em `tui-main-screen.ts`, 17 em `tui.ts`, 1 em `overlay-options.test.ts`, 3 em
  `differential-render.test.ts`). Novos suspeitos: S8 regex OSC 133 triplicada (`layout.ts:20`,
  `tui-main-screen.ts:9`, `alt-screen/tui-alt-screen.ts:77`); S9 `layout.ts:165` cast `node.state as ScrollView`.
  Próximo: ler os testes.
- 2026-12-02: todos os 23 arquivos próprios lidos por completo (inventário: sim). Decisão sobre S3: renders antes de
  `start()` (`renderNow`/`requestRender`) são contrato usado por 10 arquivos de teste de outras lanes que nunca chamam
  `start()` (p.ex. `test/editor/support/editor-test-support.ts`, `coding-agent/test/output-pad.test.ts`); fica fora.
  Corrige-se só a escrita de modo `?2031h` antes de `start()`. Próximo: TDD de S1, S2, S3, S4, S6.
- 2026-12-02 19:00: retomada após 429; disco sem mudança nos caminhos próprios (só este relatório).
- 2026-12-02: TDD S3+S4 em `test/tui/terminal-color-query.test.ts` (novo). Vermelho: `ℹ tests 2 / ℹ pass 0 / ℹ fail 2`
  (`actual: [ '\x1B[?2031h' ], expected: []`; `actual: undefined, expected: { r: 0, g: 0, b: 0 }`). Correção em
  `tui.ts`: `setTerminalColorSchemeNotifications` escreve só com `ownsTerminal`; `stop()` chama
  `settleTerminalColorQueries()`. Verde (com `test/color/terminal-colors.test.ts`): `ℹ tests 8 / ℹ pass 8 / ℹ fail 0`.
  Próximo: TDD S1, S2, S6 em `tui-main-screen.ts`.
- 2026-12-02: TDD S1+S2+S6 em `differential-render.test.ts` (2 testes novos, 1 contrato alterado). Vermelho:
  `ℹ tests 3 / ℹ pass 0 / ℹ fail 3` (S2: `actual: false` e um `render-*.log` gravado em `/tmp/tui`, removido; S1:
  `the cut line does not wrap onto the next row, actual: 'xxxxxxxxxxxxxxxxxxxx'`; S6: mensagem citava
  `<tmp>/nycode-tui-crash.log`). Correção em `tui-main-screen.ts`: `fitRenderedLine()` única para os dois caminhos,
  `crashLogDirectory()` (mkdtemp 0700, arquivo 0600), dump de debug só em `logDirectory`. Verde do arquivo:
  `ℹ tests 41 / ℹ pass 41 / ℹ fail 0`. A asserção nova de S1 foi ajustada de `"x".repeat(40)` para
  `${"x".repeat(37)}...` (o corte usa `truncateToWidth` com reticências, como no caminho diferencial); continua
  vermelha sem a correção. Próximo: S5, S7, S8, S9, S10.
- 2026-12-02: S5 (comentários nos dois `in`, API pública sem tag), S7 (`parsePercent` único preservando a ordem das
  operações em ponto flutuante; `compositeLineAt` inlinado; comentário "Component interface" no lugar; `if (buffer)`
  removido), S8 (`OSC133_ZONE_PREFIX` exportado de `tui.ts`, não público em `index.ts`; `layout.ts` e
  `tui-main-screen.ts` importam; cópia em `alt-screen/tui-alt-screen.ts:77` é ripple), S9 (`ScrollLayoutNode.state:
  ScrollView`, `ScrollLayoutState` removido por não ter uso; cast eliminado), S10 (`console.log` trocado pela mensagem
  da asserção). Área própria: `ℹ tests 170 / ℹ pass 170 / ℹ fail 0 / ℹ skipped 0` (166 + 4 novos). Próximo: divisão
  de `tui.ts`.
- 2026-12-02: plano da divisão de `tui.ts` (1731 linhas; `TuiBase` sozinho tem 1111): camada nova
  `overlay/overlay-host.ts` (`TuiOverlayHost extends Container`: foco, pilha de overlays, restauração de foco,
  `compositeOverlays`), `tui-base.ts` (`TuiBase extends TuiOverlayHost`), `component.ts`, `mouse-events.ts`,
  `container.ts`, `terminal-color-query.ts`, `overlay/overlay-types.ts`, `overlay/overlay-layout.ts`,
  `overlay/overlay-compositing.ts`; `tui.ts` fica com o contrato `TUI` e reexportações. 43 importadores fora dos
  caminhos próprios viram ripples. Em andamento.
- 2026-12-02: divisão de `tui.ts` aplicada (script de recorte por linhas a partir da cópia `/tmp/tui-orig.ts`):
  `tui.ts` 108, `tui-base.ts` 457, `component.ts` 76, `container.ts` 121, `mouse-events.ts` 99,
  `terminal-color-query.ts` 120, `overlay/overlay-host.ts` 495, `overlay/overlay-layout.ts` 151,
  `overlay/overlay-types.ts` 134, `overlay/overlay-compositing.ts` 70. Importadores próprios reescritos. tsc simples
  sem erros no repositório; Biome limpo; área própria `ℹ tests 170 / ℹ pass 170 / ℹ fail 0`. Próximo: ripples dos
  importadores externos, divisão dos dois testes grandes, tipagem estrita.
- 2026-12-02: ripples dos importadores externos gerados (33 de import + 1 de OSC 133; `/tmp/t3-ripples.md`, a colar
  na seção Ripples). Testes grandes divididos sem renomear (arquivos novos ao lado): `test/tui/render/` (6 arquivos,
  `it(` 41 antes / 41 depois, mesmos nomes, mesma contagem de `assert.`) e `test/tui/overlay/non-capturing/`
  (6 arquivos, `it(` 47 antes / 47 depois, mesmos nomes, mesma contagem de `assert.`). tsc simples limpo, Biome limpo,
  área própria `ℹ tests 170 / ℹ pass 170 / ℹ fail 0`. Próximo: tipagem estrita.
- 2026-12-02: tipagem estrita nos caminhos próprios: 33 erros antes, 1 depois (`terminal-color-query.ts:34`, depende
  do ripple em `src/color/terminal-colors.ts`: campos de `TerminalColors` passam a `?: RgbColor | undefined`, porque o
  resultado leva chaves explícitas `undefined` que os testes comparam com `deepStrictEqual`). Próximo: checagens de
  estrutura, caminhos e importações; achados herdados.
- 2026-12-02: estrutura sem violações nos caminhos próprios; `check-path-fragments` com 0 órfãos; `check-ts-relative-imports`
  passa. Achados herdados revalidados: os 5 estão corrigidos de fato, cada um com o teste que prova. Próximo: teste de
  propriedade.
- 2026-12-02: `fast-check` resolve a partir de `packages/tui` (elevado do coding-agent). Novo
  `test/tui/overlay/overlay-layout.property.test.ts`: `ℹ tests 3 / ℹ pass 3 / ℹ fail 0`. Próximo: rodada final.
- 2026-12-02: rodada final da área própria com cobertura: `ℹ tests 173 / ℹ pass 173 / ℹ fail 0 / ℹ skipped 0`.
  Relatório completo; lane encerrada.

## Verificação do orquestrador (2026-12-02, noite)

- Disco confere com o relatório: `src/tui/` 7 arquivos, `src/tui/overlay/` 4, maior arquivo `tui-main-screen.ts` 690;
  `test/tui/` 6, `test/tui/render/` 6, `test/tui/overlay/` 6, `test/tui/overlay/non-capturing/` 6. `structure.py` no
  repositório inteiro: nenhuma linha em `packages/tui`.
- Vermelho reobservado com a correção revertida, numa cópia isolada do pacote
  (`~/.local/state/nycode-epic/bin/node-test-red-check.py ~/.local/state/nycode-epic/red-specs/tui.json`): S1
  (`cuts an overflowing line in a full render too`: `ℹ pass 0 / ℹ fail 1`), S4 (`stop() settles unanswered color
  queries…`: `ℹ fail 1`) e S12 (`AssertionError: 1 == 0`). Com a correção: `ℹ pass 1 / ℹ fail 0` nos três.
- Erro de tipo no teste de propriedade (o tsc do repositório inteiro acusava 2 erros, só neste arquivo:
  `overlay-layout.property.test.ts(24,75) TS2322` e `(84,64) TS2345`). Causa: o gerador `percent` montava
  `` `${whole}.${tenth}%` ``, que o TypeScript não aceita como `` `${number}%` ``, e estava anotado como `SizeValue`,
  que `Number.parseFloat` não aceita. Correção sem cast: o gerador monta o número primeiro
  (`` `${(whole * 10 + tenth) / 10}%` ``) e devolve `` `${number}%` ``. O gerador deixou de produzir a grafia `12.0%`;
  os dois ramos da expressão regular de `parsePercent` (com e sem casa decimal) continuam cobertos. Nenhuma asserção
  mudou. `tsc --noEmit` do repositório: exit 0.
- U09C-S12 (linha nova na tabela de Achados): TDD pelo orquestrador em `test/tui/suspend-signal.test.ts` (1 teste
  novo) e `src/tui/tui-base.ts`. `suspend-signal.test.ts` + `test/alt-screen/exit-paths.test.ts`:
  `ℹ tests 12 / ℹ pass 12 / ℹ fail 0`.
- Áreas T3 + T4 + T5 juntas (`test/tui/**`, `test/layout/**`, `test/alt-screen/**`, `test/selection-lists/**`,
  `test/components/**`, `test/keyboard/**`, `test/terminal/**`, `test/native-*.test.ts`, `NYCODE_TUI_STRICT=1`), antes
  do teste novo: `ℹ tests 542 / ℹ pass 539 / ℹ fail 1 / ℹ skipped 2`. A falha é
  `test/terminal/terminal-hygiene.test.ts:20` (`isSafeHyperlinkTarget("docs/readme.md")`), efeito da mudança de
  contrato U09F-002 da lane T6, ainda em execução, que já a listou como ripple R1.
- Risco em aberto para a drenagem: o `vitest.config.ts` do coding-agent liga `NYCODE_TUI_STRICT=1` em todos os testes,
  então S1 (linha larga demais num render completo agora lança erro no modo estrito) pode acusar componente do
  coding-agent que não corta a própria linha. Conferir nas listas "Falhas que já existiam" das lanes L05C/D/E e em
  `test/suite/**`; cada caso é defeito do componente, a corrigir, não a esconder.
- Linha de CHANGELOG a mais (`### Fixed`): `stop()` que lança no render final da tela alternativa não deixa mais o
  ouvinte de SIGTSTP registrado.
- Pendente: os 37 ripples (depois que T2 e T6 terminarem) e a declaração de `fast-check` em `package.json`.
