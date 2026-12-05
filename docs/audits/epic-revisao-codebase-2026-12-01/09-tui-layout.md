# 09 - Layout de `packages/tui` (lane L07, fase 1)

Lane de layout (contrato: `contrato-de-layout.md`). Só movimentos e renomeações com `git mv` e ajuste de
especificadores de import; nenhuma mudança de lógica. Este relatório é o checkpoint: uma execução retomada começa
pelo "Diário" e pelo "Mapa de movimentos" (o script `/tmp/tui-layout-move.py` lê os blocos `text` do mapa; se `/tmp`
sumiu, o script pode ser reescrito a partir da descrição no Diário #2).

## Estado

COMPLETO (fase 1): 100 movimentos aplicados e verificados na árvore integrada (ver Estrutura, Testes, Ripples e Diário). Uma lane de fase 2 por linha da Partição.

## Inventário (antes)

| Diretório | Arquivos de código diretos | Linhas | Limite 7 |
|---|---|---|---|
| `src/` | 30 | 16 094 | estourado |
| `src/components/` | 18 | 6 117 | estourado |
| `test/` | 69 (61 `*.test.ts` + 8 de apoio) | 26 187 | estourado |
| `test/fixtures/` | 3 código (`.cjs`, `.ts`) + 2 `.c` | 345 | ok |
| `native/darwin`, `native/linux`, `native/win32` | 1 cada (`build.sh`/`build.mjs`) | - | ok |

Caminhos que não mudam, e por quê:

- `src/index.ts`: `tsconfig.json:70` (`@nycode/tui`), `apps/p2/tsconfig.json:69`, `vitest.base.ts:63`,
  `packages/coding-agent/tsconfig.examples.json:8`, `package.json` `main`/`types` (`dist/index.js`).
- `src/native-module-path.ts`: âncora de caminho. `getNativeModuleCandidates` calcula
  `join(dirname(import.meta.url), "..", nativePath)`; o arquivo precisa ficar um nível abaixo da raiz do pacote
  (em `src/` e em `dist/`) para achar `native/`. Movê-lo exigiria mudar a lógica e as asserções de
  `test/native-module-path.test.ts`. `native-platform.ts` e `native-modifiers.ts` ficam com ele (trio coeso:
  carregador do addon nativo).
- `native/**`: `package.json` `files` e `scripts`, `scripts/create-source-archive.sh:122-133`,
  `scripts/build-binaries.sh:196`.
- `test/virtual-terminal.ts` e `test/test-themes.ts`: importados por caminho relativo profundo por 16 arquivos de
  `apps/p2/test/p2/` e 6 de `packages/coding-agent/test/`. São o contrato de teste entre pacotes; ficam na raiz de
  `test/` (convenção existente mantida de propósito: mover geraria 23 ripples em caminhos de outras lanes).
- `test/fixtures/**`: diretório de apoio nomeado; os `.c` incluem `../../native/linux/src/...` por caminho relativo
  e os testes nativos (que ficam na raiz de `test/`) resolvem `./fixtures/` e `../native/` por `import.meta.url`.
- `tsconfig.json:71` (`@nycode/tui/*` -> `packages/tui/src/*`) é curinga sobre o diretório `src/`; nenhum import
  `@nycode/tui/<subcaminho>` existe no repositório (`rg '@nycode/tui/'` fora de configs: zero).

## Árvore alvo

```text
packages/tui/
  src/
    index.ts                 entrada pública do pacote (não move)
    native-module-path.ts    âncora de caminho do addon nativo (não move)
    native-platform.ts       carregador do addon nativo por plataforma (não move)
    native-modifiers.ts      consulta de modificador pressionado via addon (não move)
    tui/                     runtime do TUI: modelo de componente, Container, overlays, TuiBase, renderer da tela principal
      tui.ts (1714)  tui-main-screen.ts
    alt-screen/              modo tela cheia: TuiAltScreen, busca, flash, aceleração da roda, hooks públicos K10
      tui-alt-screen.ts (1852)  alt-screen-search.ts  alt-screen-flash.ts  wheel-scroll.ts  public-hooks.ts
    layout/                  árvore de layout dos frames: nós stack/scroll, componentes de pilha e rolagem, barra de rolagem
      layout.ts  layout-node.ts  scrollbar-image.ts  stack.ts  h-stack.ts  v-stack.ts  scroll-view.ts
    terminal/                E/S do terminal: ProcessTerminal, buffer de sequências do stdin, protocolo OSC 7501
      terminal.ts  stdin-buffer.ts  program-status.ts
    keyboard/                teclado: parser de teclas (kitty e legado) e tabela de keybindings
      keys.ts (1539)  keybindings.ts
    color/                   cor: modelo e SGR, conversão Oklab/OKHSL, parser das respostas OSC de cor
      colors.ts  oklab.ts  terminal-colors.ts
    ansi-text/               texto com ANSI: largura visível, quebra, truncamento, fatiamento, sanitização
      ansi-text.ts (1581, era utils.ts)
    markdown/                Markdown para linhas de terminal, com LaTeX para Unicode
      markdown.ts (1165)  latex.ts (1698)
    editor/                  editor multilinha e a interface de editor substituível
      editor.ts (2634)  editor-component.ts
    line-editing/            edição de linha estilo readline: Input de uma linha, kill ring, undo, navegação por palavra
      input.ts  kill-ring.ts  undo-stack.ts  word-navigation.ts
    autocomplete/            provedores de autocomplete e casamento fuzzy
      autocomplete.ts (900)  fuzzy.ts
    image/                   imagens no terminal: protocolos kitty/iTerm2, dimensões, componente Image
      terminal-image.ts (851)  image.ts
    selection-lists/         listas navegáveis por teclado: SelectList e SettingsList
      select-list.ts  settings-list.ts
    components/              widgets-folha e contêineres simples
      box.ts  spacer.ts  text.ts  truncated-text.ts  loader.ts  cancellable-loader.ts  mouse-region.ts
  test/
    virtual-terminal.ts      terminal xterm headless (contrato de teste entre pacotes; não move)
    test-themes.ts           temas de teste (contrato de teste entre pacotes; não move)
    native-module-path.test.ts  native-platform.test.ts  native-clipboard-linux.test.ts   espelham src/native-*.ts
    image-line-export.test.ts   espelha src/index.ts (seam K15)
    fixtures/                fixtures dos testes nativos e do exit-restore (não move)
    tui/                     testes de src/tui/
      overlay/               testes do compositor de overlays de src/tui/tui.ts (6 arquivos; mantém test/tui <= 7)
    alt-screen/  layout/  terminal/  keyboard/  color/  ansi-text/  markdown/  editor/
    line-editing/  autocomplete/  image/  selection-lists/  components/     espelham src/<área>/
    manual/                  scripts interativos de demonstração e repro (não são testes automáticos)
    bench/                   benchmarks de render (rodados à mão)
```

Decisões de desenho:

- `src/components/` deixa de ser o balde de tudo que implementa `Component`: cada widget vai para a área do seu
  domínio (editor, markdown, image, layout...) e sobram em `components/` os 7 widgets-folha sem domínio próprio.
- `ansi-text/` nasce com um arquivo só: nenhum grupo irmão serve (não é E/S de terminal) e a fase 2 divide o arquivo
  de 1581 linhas ali dentro (lista de responsabilidades em "Partição proposta").
- `test/tui/overlay/` não tem diretório espelho em `src/`: os 6 arquivos testam o compositor de overlays que hoje
  mora dentro de `src/tui/tui.ts`; a fase 2, ao dividir `tui.ts`, cria o módulo correspondente.
- Testes que entram pelo `index.ts` mas testam uma área (`colors.test.ts`, `latex.test.ts`) vão para a área testada.

## Mapa de movimentos e renomeações

Formato: `old -> new`, relativo a `packages/tui/`. Um bloco por lote; o script aplica um lote por vez (`git mv` +
reescrita dos especificadores relativos de todos os arquivos de `src/` e `test/`). Renomeações de arquivo (nome
diferente, não só diretório): `src/utils.ts -> src/ansi-text/ansi-text.ts` e
`test/bug-regression-isimageline-startswith-bug.test.ts -> test/image/is-image-line-regression.test.ts`.

Lote B1 (áreas-folha de `src/`):

```text
src/colors.ts -> src/color/colors.ts
src/oklab.ts -> src/color/oklab.ts
src/terminal-colors.ts -> src/color/terminal-colors.ts
src/keys.ts -> src/keyboard/keys.ts
src/keybindings.ts -> src/keyboard/keybindings.ts
src/terminal.ts -> src/terminal/terminal.ts
src/stdin-buffer.ts -> src/terminal/stdin-buffer.ts
src/program-status.ts -> src/terminal/program-status.ts
src/utils.ts -> src/ansi-text/ansi-text.ts
src/autocomplete.ts -> src/autocomplete/autocomplete.ts
src/fuzzy.ts -> src/autocomplete/fuzzy.ts
src/components/input.ts -> src/line-editing/input.ts
src/kill-ring.ts -> src/line-editing/kill-ring.ts
src/undo-stack.ts -> src/line-editing/undo-stack.ts
src/word-navigation.ts -> src/line-editing/word-navigation.ts
src/terminal-image.ts -> src/image/terminal-image.ts
src/components/image.ts -> src/image/image.ts
src/components/markdown.ts -> src/markdown/markdown.ts
src/latex.ts -> src/markdown/latex.ts
src/components/editor.ts -> src/editor/editor.ts
src/editor-component.ts -> src/editor/editor-component.ts
src/components/select-list.ts -> src/selection-lists/select-list.ts
src/components/settings-list.ts -> src/selection-lists/settings-list.ts
```

Lote B2 (`src/tui`, `src/alt-screen`, `src/layout`):

```text
src/tui.ts -> src/tui/tui.ts
src/tui-main-screen.ts -> src/tui/tui-main-screen.ts
src/tui-alt-screen.ts -> src/alt-screen/tui-alt-screen.ts
src/alt-screen-search.ts -> src/alt-screen/alt-screen-search.ts
src/components/alt-screen-flash.ts -> src/alt-screen/alt-screen-flash.ts
src/wheel-scroll.ts -> src/alt-screen/wheel-scroll.ts
src/public-hooks.ts -> src/alt-screen/public-hooks.ts
src/layout.ts -> src/layout/layout.ts
src/layout-node.ts -> src/layout/layout-node.ts
src/scrollbar-image.ts -> src/layout/scrollbar-image.ts
src/components/stack.ts -> src/layout/stack.ts
src/components/h-stack.ts -> src/layout/h-stack.ts
src/components/v-stack.ts -> src/layout/v-stack.ts
src/components/scroll-view.ts -> src/layout/scroll-view.ts
```

Lote B3 (testes das áreas-folha):

```text
test/colors.test.ts -> test/color/colors.test.ts
test/terminal-colors.test.ts -> test/color/terminal-colors.test.ts
test/keys.test.ts -> test/keyboard/keys.test.ts
test/keybindings.test.ts -> test/keyboard/keybindings.test.ts
test/terminal.test.ts -> test/terminal/terminal.test.ts
test/stdin-buffer.test.ts -> test/terminal/stdin-buffer.test.ts
test/program-status.test.ts -> test/terminal/program-status.test.ts
test/regression-sigwinch-kill-eacces.test.ts -> test/terminal/regression-sigwinch-kill-eacces.test.ts
test/terminal-hygiene.test.ts -> test/terminal/terminal-hygiene.test.ts
test/exit-restore.test.ts -> test/terminal/exit-restore.test.ts
test/wrap-ansi.test.ts -> test/ansi-text/wrap-ansi.test.ts
test/truncate-to-width.test.ts -> test/ansi-text/truncate-to-width.test.ts
test/visible-width.test.ts -> test/ansi-text/visible-width.test.ts
test/slice-graphemes.test.ts -> test/ansi-text/slice-graphemes.test.ts
test/tab-width.test.ts -> test/ansi-text/tab-width.test.ts
test/regression-regional-indicator-width.test.ts -> test/ansi-text/regression-regional-indicator-width.test.ts
test/regression-slice-by-column-ansi-order.test.ts -> test/ansi-text/regression-slice-by-column-ansi-order.test.ts
test/autocomplete.test.ts -> test/autocomplete/autocomplete.test.ts
test/autocomplete-fd-query.test.ts -> test/autocomplete/autocomplete-fd-query.test.ts
test/autocomplete-mid-prompt.test.ts -> test/autocomplete/autocomplete-mid-prompt.test.ts
test/autocomplete-poison.test.ts -> test/autocomplete/autocomplete-poison.test.ts
test/autocomplete-skill-slash.test.ts -> test/autocomplete/autocomplete-skill-slash.test.ts
test/fuzzy.test.ts -> test/autocomplete/fuzzy.test.ts
test/input.test.ts -> test/line-editing/input.test.ts
test/input-paste-sanitize.test.ts -> test/line-editing/input-paste-sanitize.test.ts
test/word-navigation.test.ts -> test/line-editing/word-navigation.test.ts
test/terminal-image.test.ts -> test/image/terminal-image.test.ts
test/bug-regression-isimageline-startswith-bug.test.ts -> test/image/is-image-line-regression.test.ts
test/markdown.test.ts -> test/markdown/markdown.test.ts
test/latex.test.ts -> test/markdown/latex.test.ts
test/editor.test.ts -> test/editor/editor.test.ts
test/editor-actions.test.ts -> test/editor/editor-actions.test.ts
test/editor-history-keybindings.test.ts -> test/editor/editor-history-keybindings.test.ts
test/editor-paste-wrap-regressions.test.ts -> test/editor/editor-paste-wrap-regressions.test.ts
test/select-list.test.ts -> test/selection-lists/select-list.test.ts
test/settings-list.test.ts -> test/selection-lists/settings-list.test.ts
test/text.test.ts -> test/components/text.test.ts
test/truncated-text.test.ts -> test/components/truncated-text.test.ts
test/loader.test.ts -> test/components/loader.test.ts
```

Lote B4 (testes de `tui`, `alt-screen`, `layout`; scripts manuais e benchmarks):

```text
test/tui-render.test.ts -> test/tui/tui-render.test.ts
test/tui-shrink.test.ts -> test/tui/tui-shrink.test.ts
test/tui-cell-size-input.test.ts -> test/tui/tui-cell-size-input.test.ts
test/container.test.ts -> test/tui/container.test.ts
test/child-lines.test.ts -> test/tui/child-lines.test.ts
test/suspend-signal.test.ts -> test/tui/suspend-signal.test.ts
test/overlay-non-capturing.test.ts -> test/tui/overlay/overlay-non-capturing.test.ts
test/overlay-options.test.ts -> test/tui/overlay/overlay-options.test.ts
test/overlay-short-content.test.ts -> test/tui/overlay/overlay-short-content.test.ts
test/overlay-terminal-image.test.ts -> test/tui/overlay/overlay-terminal-image.test.ts
test/regression-overlay-cjk-boundary.test.ts -> test/tui/overlay/regression-overlay-cjk-boundary.test.ts
test/tui-overlay-style-leak.test.ts -> test/tui/overlay/tui-overlay-style-leak.test.ts
test/tui-alt-screen.test.ts -> test/alt-screen/tui-alt-screen.test.ts
test/public-hooks.test.ts -> test/alt-screen/public-hooks.test.ts
test/wheel-scroll.test.ts -> test/alt-screen/wheel-scroll.test.ts
test/mouse-components.test.ts -> test/alt-screen/mouse-components.test.ts
test/layout.test.ts -> test/layout/layout.test.ts
test/scrollbar-image.test.ts -> test/layout/scrollbar-image.test.ts
test/chat-simple.ts -> test/manual/chat-simple.ts
test/image-test.ts -> test/manual/image-test.ts
test/key-tester.ts -> test/manual/key-tester.ts
test/viewport-overwrite-repro.ts -> test/manual/viewport-overwrite-repro.ts
test/alt-screen-large-transcript-bench.ts -> test/bench/alt-screen-large-transcript-bench.ts
test/render-churn-bench.ts -> test/bench/render-churn-bench.ts
```

Edições de conteúdo previstas além de especificadores de import (todas são strings de caminho de arquivo movido):

- `package.json` script `test`: `test/*.test.ts` -> `\"test/**/*.test.ts\"` (glob resolvido pelo `node --test`, não
  pelo shell, para alcançar os subdiretórios).
- `README.md`: 4 menções a `test/chat-simple.ts` -> `test/manual/chat-simple.ts`.
- `test/terminal/exit-restore.test.ts`: `new URL("./fixtures/exit-without-stop.ts", ...)` -> `../fixtures/...`.
- Comentários e mensagens de uso que citam o próprio caminho nos scripts de `test/manual/` e `test/bench/`.

## Estrutura

Antes (comando de estrutura, 2026-12-01): 20 achados em `packages/tui`.

- `over-7-code-files`: `src` 30, `src/components` 18, `test` 69.
- `over-800-lines` (17): `src/autocomplete.ts` 900, `src/keys.ts` 1539, `src/latex.ts` 1698,
  `src/terminal-image.ts` 851, `src/tui-alt-screen.ts` 1852, `src/tui.ts` 1714, `src/utils.ts` 1581,
  `src/components/editor.ts` 2634, `src/components/markdown.ts` 1165, `test/autocomplete.test.ts` 853,
  `test/editor.test.ts` 4516, `test/markdown.test.ts` 2077, `test/overlay-non-capturing.test.ts` 1289,
  `test/stdin-buffer.test.ts` 877, `test/terminal-image.test.ts` 977, `test/tui-alt-screen.test.ts` 2546,
  `test/tui-render.test.ts` 1196.

Depois (2026-12-01, `structure.py --project-root .`, filtrado a `packages/tui`): 0 achados `over-7-code-files`
(maior diretório: 7 arquivos de código em `src/layout`, `src/components` e `test/ansi-text`). 17 achados
`over-800-lines`, os mesmos 17 arquivos de antes, agora nos caminhos novos (contagem atual, o biome reordenou imports
em alguns): `src/alt-screen/tui-alt-screen.ts` 1852, `src/ansi-text/ansi-text.ts` 1581,
`src/autocomplete/autocomplete.ts` 900, `src/editor/editor.ts` 2638, `src/image/terminal-image.ts` 851,
`src/keyboard/keys.ts` 1539, `src/markdown/latex.ts` 1698, `src/markdown/markdown.ts` 1171, `src/tui/tui.ts` 1720,
`test/alt-screen/tui-alt-screen.test.ts` 2546, `test/autocomplete/autocomplete.test.ts` 853,
`test/editor/editor.test.ts` 4516, `test/image/terminal-image.test.ts` 977, `test/markdown/markdown.test.ts` 2077,
`test/terminal/stdin-buffer.test.ts` 877, `test/tui/tui-render.test.ts` 1196,
`test/tui/overlay/overlay-non-capturing.test.ts` 1289. Todos entram na Partição (fase 2).

## Testes

Baseline (antes do primeiro movimento, env limpo do contrato, `NYCODE_TUI_STRICT=1 node --test test/*.test.ts`,
61 arquivos): `tests 1242, suites 202, pass 1240, fail 0, skipped 2`, exit 0, 6,7 s.
`tsc --noEmit` filtrado a `packages/tui`: 0 erros.

Final (2026-12-01, árvore integrada, env limpo do contrato com `NYCODE_TUI_STRICT=1`,
`node --test "test/**/*.test.ts"`, o glob do script `test` de `package.json`): 61 arquivos de teste
(`find test -name '*.test.ts'`), `tests 1242, suites 202, pass 1240, fail 0, cancelled 0, skipped 2`, exit 0, 7,1 s:
idêntico ao baseline (mesmo número de testes, suites e skips), logo o glob novo alcança todos os arquivos movidos.
`tsc --noEmit` do repositório inteiro: sem saída (a ripple de `packages/coding-agent/test/interactive-mode-status.test.ts`
já foi aplicada pelo orquestrador). `node scripts/check-ts-relative-imports.mjs`: exit 0.
`node_modules/.bin/biome check --write packages/tui`: 118 arquivos, nenhum ajuste. Cobertura: não medida (sem mudança de
lógica; só caminhos e especificadores).

## Ripples fora do escopo

Levantamento: `rg -n "tui/src/|tui/test/|packages/tui/"` sobre o repositório inteiro, fora de `packages/tui`,
`node_modules`, `docs/audits`, `CHANGELOG.md`, `package-lock.json` e `*.jsonl`. Formato: `arquivo:linha | texto antigo |
texto novo | por quê`. Os caminhos que não mudaram (`src/index.ts`, `test/virtual-terminal.ts`, `test/test-themes.ts`,
`native/**`, `src/native-*.ts`, curinga `packages/tui/src/*` dos tsconfigs) não geram ripple.

Já aplicada pelo orquestrador (conferida no disco): `packages/coding-agent/test/interactive-mode-status.test.ts:5-6`
(`../../tui/src/tui.ts` -> `../../tui/src/tui/tui.ts`; `../../tui/src/tui-main-screen.ts` ->
`../../tui/src/tui/tui-main-screen.ts`).

Gates que quebram se não forem aplicadas (ripples obrigatórias):

| # | Arquivo:linha | Texto antigo | Texto novo | Por quê |
|---|---|---|---|---|
| 1 | `scripts/fork/seams.txt:17` | `packages/tui/test/public-hooks.test.ts` | `packages/tui/test/alt-screen/public-hooks.test.ts` | `check-seams.sh` exige o teste da costura K10 |
| 2 | `scripts/fork/seams.txt:23` | `packages/tui/src/components/editor.ts` | `packages/tui/src/editor/editor.ts` | marcador `nycode: K16` agora mora lá |
| 3 | `scripts/fork/seams.txt:23` | `packages/tui/test/editor-actions.test.ts` | `packages/tui/test/editor/editor-actions.test.ts` | teste da K16 |
| 4 | `scripts/fork/seams.txt:28` | `packages/tui/src/layout.ts` | `packages/tui/src/layout/layout.ts` | marcador `nycode: K21` agora mora lá |
| 5 | `scripts/fork/seams.txt:28` | `packages/tui/test/scrollbar-image.test.ts` | `packages/tui/test/layout/scrollbar-image.test.ts` | teste da K21 |
| 6 | `scripts/ci/lint/structure-upstream.txt:60` | `packages/tui/src/autocomplete.ts` | `packages/tui/src/autocomplete/autocomplete.ts` | lista de arquivos upstream acima de 800 linhas |
| 7 | `scripts/ci/lint/structure-upstream.txt:61` | `packages/tui/src/components/editor.ts` | `packages/tui/src/editor/editor.ts` | idem |
| 8 | `scripts/ci/lint/structure-upstream.txt:62` | `packages/tui/src/components/markdown.ts` | `packages/tui/src/markdown/markdown.ts` | idem |
| 9 | `scripts/ci/lint/structure-upstream.txt:63` | `packages/tui/src/keys.ts` | `packages/tui/src/keyboard/keys.ts` | idem |
| 10 | `scripts/ci/lint/structure-upstream.txt:64` | `packages/tui/src/latex.ts` | `packages/tui/src/markdown/latex.ts` | idem |
| 11 | `scripts/ci/lint/structure-upstream.txt:65` | `packages/tui/src/terminal-image.ts` | `packages/tui/src/image/terminal-image.ts` | idem |
| 12 | `scripts/ci/lint/structure-upstream.txt:66` | `packages/tui/src/tui-alt-screen.ts` | `packages/tui/src/alt-screen/tui-alt-screen.ts` | idem |
| 13 | `scripts/ci/lint/structure-upstream.txt:67` | `packages/tui/src/tui.ts` | `packages/tui/src/tui/tui.ts` | idem |
| 14 | `scripts/ci/lint/structure-upstream.txt:68` | `packages/tui/src/utils.ts` | `packages/tui/src/ansi-text/ansi-text.ts` | idem (o arquivo muda de nome e some na fase 2; a linha sai quando o arquivo ficar abaixo de 800) |
| 15 | `scripts/ci/lint/residuo/residuo-allow.txt:46` | `packages/tui/test/tui-alt-screen.test.ts` | `packages/tui/test/alt-screen/tui-alt-screen.test.ts` | allowlist de resíduo por caminho |
| 16 | `scripts/ci/lint/residuo/residuo-allow.txt:77` | `packages/tui/src/latex.ts` | `packages/tui/src/markdown/latex.ts` | idem |
| 17 | `scripts/ci/lint/residuo/residuo-allow.txt:78` | `packages/tui/test/latex.test.ts` | `packages/tui/test/markdown/latex.test.ts` | idem |
| 18 | `scripts/ci/lint/residuo/residuo-allow.txt:79` | `packages/tui/test/markdown.test.ts` | `packages/tui/test/markdown/markdown.test.ts` | idem |

Instruções e documentação que nomeiam caminho movido (não quebram gate, mas ficam erradas):

| # | Arquivo:linha | Texto antigo | Texto novo |
|---|---|---|---|
| 19 | `AGENTS.md:37` | `packages/tui/src/keybindings.ts` | `packages/tui/src/keyboard/keybindings.ts` |
| 20 | `.nycode/skills/terminal-design.md:13` | `packages/tui/src/tui.ts` with `tui-main-screen.ts` (inline, native scrollback) and `tui-alt-screen.ts` | `packages/tui/src/tui/tui.ts` with `tui/tui-main-screen.ts` (inline, native scrollback) and `alt-screen/tui-alt-screen.ts` |
| 21 | `.nycode/skills/terminal-design.md:16-17` | `packages/tui/src/components/*` (`text`, `truncated-text`, `box`, `v-stack`, `h-stack`, `scroll-view`, `select-list`, `settings-list`, `loader`, `markdown`, `editor`) | `packages/tui/src/{components,layout,selection-lists,markdown,editor}/*` (`components/text`, `components/truncated-text`, `components/box`, `layout/v-stack`, `layout/h-stack`, `layout/scroll-view`, `selection-lists/select-list`, `selection-lists/settings-list`, `components/loader`, `markdown/markdown`, `editor/editor`) |
| 22 | `.nycode/skills/terminal-design.md:18` | `packages/tui/src/utils.ts` | `packages/tui/src/ansi-text/ansi-text.ts` (a fase 2 divide o arquivo: reescrever para a pasta `packages/tui/src/ansi-text/`) |
| 23 | `.nycode/skills/terminal-design.md:20` | `packages/tui/src/keybindings.ts` | `packages/tui/src/keyboard/keybindings.ts` |
| 24 | `.nycode/skills/terminal-design.md:27` | `packages/tui/src/components/loader.ts` | `packages/tui/src/components/loader.ts` (não muda: `loader.ts` ficou em `components/`) |
| 25 | `docs/fork/2026-11-20-fork-do-pi.md:121` | `packages/tui/src/keybindings.ts` | `packages/tui/src/keyboard/keybindings.ts` |
| 26 | `packages/coding-agent/docs/extensions.md:3122` | `.../blob/main/packages/tui/src/tui.ts` | `.../blob/main/packages/tui/src/tui/tui.ts` |
| 27 | `docs/migration/nycode-core/02-arquitetura-alvo.md:188` | `packages/tui/src/components/editor.ts` | `packages/tui/src/editor/editor.ts` |
| 28 | `docs/migration/nycode-core/02-arquitetura-alvo.md:193` | `packages/tui/src/layout.ts` | `packages/tui/src/layout/layout.ts` |
| 29 | `docs/migration/nycode-core/08-sincronizacao-upstream.md:171` | `packages/tui/src/components/editor.ts` | `packages/tui/src/editor/editor.ts` |
| 30 | `docs/migration/nycode-core/08-sincronizacao-upstream.md:176` | `packages/tui/src/layout.ts` | `packages/tui/src/layout/layout.ts` |
| 31 | `docs/migration/nycode-core/08-sincronizacao-upstream.md:251` | `packages/tui/test/image-line-export.test.ts` | sem mudança (arquivo ficou em `test/`); a menção a `terminal-image.ts` vira `image/terminal-image.ts` |
| 32 | `docs/migration/nycode-core/08-sincronizacao-upstream.md:252` | `packages/tui/test/editor-actions.test.ts` | `packages/tui/test/editor/editor-actions.test.ts` |
| 33 | `docs/migration/nycode-core/08-sincronizacao-upstream.md:257` | `packages/tui/src/scrollbar-image.ts` | `packages/tui/src/layout/scrollbar-image.ts` |
| 34 | `docs/perf/render-leveza-2026-11-24.md:210` | `packages/tui/test/loader.test.ts`, `packages/tui/test/child-lines.test.ts` | `packages/tui/test/components/loader.test.ts`, `packages/tui/test/tui/child-lines.test.ts` |
| 35 | `docs/harness/repo-harness-sota-2026-11-26.md:138` e `:203` | `tui/src/components/loader.ts:11`; `packages/tui/src/tui.ts` | `tui/src/components/loader.ts:11` (sem mudança); `packages/tui/src/tui/tui.ts` (registro histórico: pode ficar) |

Não são ripples (conferido): `vitest.base.ts:63`, `tsconfig.json:70-71`, `apps/p2/tsconfig.json:69-70`,
`packages/coding-agent/examples/tsconfig.json:182-185`, `packages/coding-agent/tsconfig.examples.json:8`,
`scripts/check-entry-graphs.mjs:30` (todos apontam para `src/index.ts` ou o curinga `src/*`, que não mudam); os 23
imports de `packages/tui/test/virtual-terminal.ts` e `test-themes.ts` em `apps/p2/test/p2/` e
`packages/coding-agent/test/` (arquivos fixos de propósito); `scripts/create-source-archive.sh` (só `native/**`);
`scripts/harness/repo/test_git_guard.py` e `bench/tests/classify/test_affects.py` (strings de exemplo de comando,
sem leitura de arquivo); `docs/migration/**` com `packages/tui/src/` ou `src/index.ts` (diretório e arquivo que
permanecem); `.github/` (nenhuma menção). `packages/tui/test/autocomplete/autocomplete.test.ts:330,340` cita
`packages/tui/src/autocomplete.ts` como nome de arquivo de um fixture em diretório temporário (dado de teste, não
caminho real; não editado).

Ripples futuras da fase 2 (alerta): a divisão de `tui.ts` (53 arquivos importam), `ansi-text.ts` (42), `terminal-image.ts`
(17), `keys.ts`, `editor.ts` e `tui-alt-screen.ts` (11 e 9) muda especificadores em arquivos de outras lanes; ver "Regra
de fronteira" na Partição. A linha K16 de `seams.txt` aponta para `editor.ts` e terá de seguir o marcador `nycode: K16`
quando o `Editor` for dividido; K10 aponta o diretório `packages/tui/src/` e continua válida.

## `src/utils.ts` (catch-all por nome): onde está e o que fazer

Nome ruim e arquivo gigante (1 580 linhas originais, hoje 1 581 por causa da ordem dos imports). Fase 1 já o renomeou e
moveu: `packages/tui/src/utils.ts` -> `packages/tui/src/ansi-text/ansi-text.ts` (diretório `ansi-text/`, 42 arquivos
importadores, nenhuma importação fora do pacote). `index.ts` só reexporta símbolos dele, sem mudar o contrato.
Responsabilidades, com intervalo de linhas do arquivo atual e o nome-alvo da fase 2 (lane L6; diretório
`src/ansi-text/`, com a pasta `measure/` para o que é só medida; nenhuma pasta passa de 7 arquivos):

| Linhas | Responsabilidade | Módulo alvo |
|---|---|---|
| 4-25, 183-243 | segmentadores de grafema e palavra (`getGraphemeSegmenter`, `getWordSegmenter`, `segmentGraphemes`, `graphemesOf`, `isStandaloneGrapheme*`) | `ansi-text/measure/grapheme-segmentation.ts` |
| 27-53, 244-387, 564-586 | largura em células (`couldBeEmoji`, regex de largura zero, cache, `graphemeWidth`, `clusterWidth`, `visibleWidth`, `asciiVisibleWidth`) | `ansi-text/measure/display-width.ts` |
| 54-63, 1167-1182 | classes de caractere de quebra: CJK, pontuação, separadores de autocomplete, espaço (`cjkBreakRegex`, `autocompleteSeparatorRegex`, `PUNCTUATION_REGEX`, `isWhitespaceChar`, `isPunctuationChar`) | `ansi-text/measure/character-classes.ts` |
| 389-421, 448-454, 525-562, 587-627 | reconhecer, extrair, remover e normalizar sequências ANSI e caracteres de controle (`stripTerminalSequences`, `extractAnsiCode(s)`, `replaceControlCharacters`, `normalizeTerminalOutput`, `ansiCodeLength`) | `ansi-text/ansi-sequences.ts` |
| 493-523, 628-688 | hiperlinks OSC 8 (`getOsc8LinkAtColumn`, `parseOsc8Hyperlink`, `formatOsc8*`, `getActiveOsc8Close`) | `ansi-text/osc8-hyperlinks.ts` |
| 689-938, 1260-1281, 1498-1504 | estado de estilo SGR (`AnsiCodeTracker`, `updateTrackerFromText`, `getActiveBackgroundAnsi`, `applyBackgroundToLine`, tracker em pool) | `ansi-text/ansi-style-tracker.ts` |
| 422-447, 939-1166, 1183-1259, 1043-1046 | quebra de linha com ANSI (`splitIntoTokensWithAnsi`, `wrapTextWithAnsi`, `wrapSingleLine`, `breakLongWord`, `flattenLines`) | `ansi-text/word-wrap.ts` |
| 75-182, 1282-1423 | truncamento por largura (`truncateFragmentToWidth`, `finalizeTruncatedResult`, `truncateToWidth`) | `ansi-text/truncate-to-width.ts` |
| 455-492, 1424-1581 | fatiamento por coluna e células de grafema (`getGraphemeCellRange`, `sliceByColumn`, `sliceWithWidth`, `extractSegments`) | `ansi-text/column-slicing.ts` |

Tamanhos estimados: nenhum módulo passa de uns 330 linhas. `ansi-text.ts` deixa de existir; os 42 importadores passam a
apontar para os módulos novos (ver "Regra de fronteira").

## Partição proposta para a fase 2

Medição: `wc -l` dos arquivos rastreados por `git ls-files packages/tui` (2026-12-01); total de código e teste
de `src/` e `test/` = 45 328 linhas, mais 1 382 de `native/**` (C, Objective-C, shell, `.mjs`). Cada arquivo de
`packages/tui` pertence a exatamente uma lane; caminhos disjuntos. "Dono" lista diretórios completos (código e teste
do mesmo domínio) mais os arquivos soltos; arquivos de documentação do pacote (`README.md`, `CHANGELOG.md`,
`package.json`, `tsconfig.build.json`) ficam com L2 (a lane que também é dona de `src/index.ts`).

| Lane | Dono (caminhos) | Linhas (src + test [+ outros]) | Arquivos acima de 800 |
|---|---|---|---|
| L1 editor | `src/editor/`, `test/editor/` | 2 712 + 5 066 = 7 778 | `editor.ts` 2638, `editor.test.ts` 4516 |
| L2 markdown, edição de linha, entrada do pacote | `src/markdown/`, `test/markdown/`, `src/line-editing/`, `test/line-editing/`, `src/index.ts`, `test/virtual-terminal.ts`, `test/test-themes.ts`, `test/image-line-export.test.ts`, arquivos de raiz do pacote | 2 869 + 2 672 + 728 + 994 + 208 + 219 + 38 + 11 = 7 739 | `markdown.ts` 1171, `latex.ts` 1698, `markdown.test.ts` 2077 |
| L3 runtime do TUI e layout | `src/tui/`, `test/tui/` (inclui `overlay/`), `src/layout/`, `test/layout/` | 2 396 + (1 573 + 2 312) + 1 032 + 431 = 7 744 | `tui.ts` 1720, `tui-render.test.ts` 1196, `overlay-non-capturing.test.ts` 1289 |
| L4 tela cheia e widgets | `src/alt-screen/`, `test/alt-screen/`, `src/selection-lists/`, `test/selection-lists/`, `src/components/`, `test/components/`, `test/manual/`, `test/bench/` | 2 374 + 3 047 + 617 + 247 + 557 + 235 + 419 + 371 = 7 867 | `tui-alt-screen.ts` 1852, `tui-alt-screen.test.ts` 2546 |
| L5 teclado, terminal e addon nativo | `src/keyboard/`, `test/keyboard/`, `src/terminal/`, `test/terminal/`, `src/native-modifiers.ts`, `src/native-module-path.ts`, `src/native-platform.ts`, `test/native-*.test.ts`, `test/fixtures/`, `native/**` | 1 878 + 797 + 1 255 + 1 562 + 109 + 392 + 345 + 1 382 = 7 720 | `keys.ts` 1539, `stdin-buffer.test.ts` 877 |
| L6 texto, imagem, autocomplete e cor | `src/ansi-text/`, `test/ansi-text/`, `src/autocomplete/`, `test/autocomplete/`, `src/image/`, `test/image/`, `src/color/`, `test/color/` | 1 581 + 694 + 1 108 + 1 338 + 1 018 + 1 161 + 691 + 271 = 7 862 | `ansi-text.ts` 1581, `autocomplete.ts` 900, `terminal-image.ts` 851, `autocomplete.test.ts` 853, `terminal-image.test.ts` 977 |

Soma das lanes: 7 778 + 7 739 + 7 744 + 7 867 + 7 720 + 7 862 = 46 710 = 45 328 (`src/`+`test/`) + 1 382 (`native/**`).
Nenhum arquivo ficou sem dono (`git ls-files packages/tui`: `src/**`, `test/**`, `native/**` e os 4 arquivos de raiz).

Regra de fronteira (decisão para o orquestrador): um módulo dividido tem importadores em outras lanes (`tui.ts` 53 arquivos,
`ansi-text.ts` 42, `terminal-image.ts` 17, `keys.ts` 11, `editor.ts` 11, `autocomplete.ts` 10, `tui-alt-screen.ts` 9).
Nenhuma lane edita arquivo de outra: cada lane lista os importadores externos como ripple (`arquivo | import antigo |
import novo`) e o orquestrador aplica depois com um script único de reescrita (mesmo método da fase 1); enquanto isso a lane
mantém `tsc` limpo só nos próprios caminhos (os erros restantes são exatamente as ripples). Para cortar o atrito, o
caminho antigo pode ficar como reexportação fina (`export * from`) só durante a fase 2 e sai na integração. `src/index.ts`
(L2) é o único arquivo de entrada: as lanes que mudam o módulo de origem de um símbolo público pedem a ripple de
`index.ts` do mesmo modo. A regra de 7 arquivos por diretório vale também depois da divisão: onde a conta estoura, a
lane cria subdiretório (os nomes abaixo já respeitam isso).

### Divisões propostas por arquivo (acima de 800 linhas)

Linhas aproximadas entre parênteses, do arquivo atual. Divide-se por responsabilidade; métodos de classe viram
funções ou colaboradores que recebem o estado explícito (a lane decide, sem mudar comportamento nem asserção).

**L1: `src/editor/editor.ts` (2638).** Fica em `editor.ts` o estado, o construtor, os acessores e `handleInput` enxuto
(~450). Sai para:
- `editor/text/paste-markers.ts`: regex e funções de marcador `[paste #n]`, `segmentWithMarkers`, `expandPasteMarkers`,
  `handlePaste` (36-110, 1116-1133, 1373-1450).
- `editor/text/word-wrap-line.ts`: `TextChunk`, `wordWrapLine` (111-226).
- `editor/text/visual-lines.ts`: `layoutText`, `buildVisualLineMap`, `findVisualLineAt`, `moveToVisualLine`,
  `computeVerticalMoveColumn` (1024-1111, 1625-1759, 1982-2039).
- `editor/editing/cursor-movement.ts`: `moveCursor`, `pageScroll`, palavra, `jumpToChar`, início e fim de linha (1760-1770,
  2040-2143, 2284-2335).
- `editor/editing/text-deletion.ts`: backspace, delete, apagar até início ou fim da linha, por palavra (1504-1614, 1771-1981).
- `editor/editing/history-and-undo.ts`: histórico de prompts, undo, kill ring e yank (442-508, 2144-2283).
- `editor/completion/editor-autocomplete.ts`: constantes, `buildTriggerPattern`, requisição, debounce e UI do autocomplete
  (256-286, 2336-2638).
- `editor/editor-render.ts`: `render`, bordas, `createScrollBorder`, `handleMouse` (287-304, 526-710).

**L1: `test/editor/editor.test.ts` (4516).** `test/editor/` tem 4 arquivos; criar `test/editor/support/editor-test-support.ts`
(cabeçalho e helpers, 1-44) e dividir os `describe`s: `editor-history-and-accessors.test.ts` (46-418), `editor-unicode.test.ts`
(419-759), `editor-wrapping.test.ts` (760-1215), `editor-kill-ring.test.ts` (1216-1612), `editor-undo.test.ts` (1613-2149),
`editor-autocomplete-triggers.test.ts` e `editor-autocomplete-selection.test.ts` (2150-3192, divididos pelos `describe`
internos), `editor-cursor-movement.test.ts` (character jump 3193-3413 + sticky column 3414-3915),
`editor-paste-markers.test.ts` (3916-4516). Como passam de 7, ficam em `test/editor/input/`, `test/editor/layout/` e
`test/editor/autocomplete/`.

**L2: `src/markdown/latex.ts` (1698).** Para `src/markdown/latex/` (a pasta `markdown/` fica com `markdown.ts` e satélites):
- `symbol-tables.ts`: `SYMBOLS`, `NEGATED_SYMBOLS`, `BLACKBOARD`, `ACCENTS` (3-229, 389-431, 581-601).
- `command-sets.ts`: operadores, relações, espaçamento, fontes, tamanhos, invólucros (230-388, 510-580).
- `script-formatting.ts`: sobrescritos e subscritos, fração, raiz, normalização (432-509, 602-690).
- `math-layout.ts`: nós de layout, marcadores, `renderLayout`, `joinLayouts`, `normalizeOutput` (691-881).
- `latex-parser.ts`: `LatexParser` núcleo (sequências, scripts, argumentos, grupos brutos) (882-1077, 1316-1405).
- `latex-commands.ts`: `parseCommand` (1078-1315).
- `latex-environments.ts`: ambientes, matriz, `cases` (1406-1669).
- `render-latex.ts`: `RenderLatexOptions`, `renderLatex` (1670-1698).

**L2: `src/markdown/markdown.ts` (1171).** Fica o `Markdown` (render, cache, estilo padrão, ~600). Sai para:
`markdown/markdown-types.ts` (`DefaultTextStyle`, `MarkdownTheme`, `MarkdownOptions`, 249-314),
`markdown/latex-tokenizer.ts` (tokenizador marked com LaTeX, 14-180),
`markdown/token-cleanup.ts` (frases parciais, comentários HTML, 181-235),
`markdown/blocks/markdown-lists.ts` (898-966), `markdown/blocks/markdown-tables.ts` (`wrapCellText`, `getLongestWordWidth`
e render de tabela, 967-1171), `markdown/blocks/markdown-inline.ts` (`renderInlineTokens`, 780-898).

**L2: `test/markdown/markdown.test.ts` (2077).** Cabeçalho vai para `test/markdown/support/markdown-test-support.ts` (1-30);
arquivos: `markdown-lists.test.ts` (143-404), `markdown-tables.test.ts` (405-828), `markdown-latex.test.ts` (860-1151),
`markdown-spacing-and-blockquotes.test.ts` (1266-1656), `markdown-inline-styling.test.ts` (transforms, reuse, images, combined,
escapes, thinking, strikethrough, CJK, wrap boundary, 32-142 + 829-859 + 1152-1265 + 1657-1804), `markdown-links-and-html.test.ts`
(1805-2077). Subpastas: `test/markdown/blocks/` e `test/markdown/inline/`.

**L3: `src/tui/tui.ts` (1720).** `src/tui/` fica com no máximo 7 arquivos; overlays vão para `src/tui/overlay/`:
- `tui/mouse-events.ts`: tipos e despacho de mouse (34-128).
- `tui/component.ts`: `Component`, `Focusable`, `isFocusable`, marcadores de cursor, `renderFakeCursor`, ouvintes de entrada (130-231).
- `tui/container.ts`: `Container`, `ChildLines`, `renderChildLines`, `dispatchMouseToChildLines` (375-495).
- `tui/tui-contract.ts`: `TUI`, `TuiMode`, `TuiStopOptions`, `ViewportTUI`, `isViewportTUI` (557-612).
- `tui/terminal-color-query.ts`: consulta e resposta de cores do terminal, relatório de esquema, tamanho de célula (165-197, 1333-1414, 1697-1720).
- `tui/overlay/overlay-types.ts`: âncora, margem, opções, handle, tipos de pilha e restauração de foco (233-372, 258-272).
- `tui/overlay/overlay-focus.ts`: restauração de foco (745-870, 812-870).
- `tui/overlay/overlay-compositing.ts`: `compositeTuiLine`, `hideImagesUnderOverlay`, layout e composição de overlays (496-556, 1415-1654).
- `tui/tui-base.ts`: `TuiBase` com ciclo de vida, agendamento de render e entrada (614-744, 874-1332 sem as partes acima, ~550).

**L3: testes grandes.** `test/tui/` tem 6 arquivos mais `overlay/`.
- `tui-render.test.ts` (1196) -> `test/tui/render/`: `tui-render-test-support.ts` (1-118), `tui-render-scheduling.test.ts`
  (119-408), `tui-kitty-image-cleanup.test.ts` (409-683), `tui-render-diff.test.ts` (684-1196: resize, shrink, diferencial, cursor falso).
- `overlay-non-capturing.test.ts` (1289) -> `test/tui/overlay/non-capturing/`: `overlay-focus-management-{capture,restore}.test.ts`
  (56-875, divididos pelos `it`), `overlay-focus-guards.test.ts` (876-1158), `overlay-rendering-order.test.ts` (1159-1289).

**L4: `src/alt-screen/tui-alt-screen.ts` (1852).** Fica a classe `TuiAltScreen` (ciclo de vida, `getPrimaryScrollView`, render, ~550).
Sai para:
- `alt-screen/alt-screen-protocol.ts`: constantes de escape, limites e tipos internos (65-170).
- `alt-screen/kitty-image-cache.ts`: cache de imagens Kitty fora da tela (91-96, 481-541).
- `alt-screen/mouse/sgr-mouse.ts`: decodificação SGR, evento de roda, `createMouseEvent`, despacho para o layout (849-935, 1023-1100).
- `alt-screen/mouse/scrollbar-interaction.ts`: barra de rolagem, hover, arraste (1105-1197).
- `alt-screen/selection/text-selection.ts`: pontos, palavra, linha, contagem de cliques, auto-scroll, texto ativo, realce (943-953, 1198-1550 menos cópia, 1633-1698).
- `alt-screen/selection/clipboard-copy.ts`: cópia da seleção e erro de cópia (1501-1549, 314-326).
- `alt-screen/alt-screen-search.ts` (já existe, 327): recebe `toggleSearch` e derivados e realce de busca (571-715, 1550-1632).
- `alt-screen/overlay-indicators.ts`: indicador de ir ao fim e flashes (1703-1852).

**L4: `test/alt-screen/tui-alt-screen.test.ts` (2546).** Um único `describe`; dividir por `it` em `test/alt-screen/tui-alt-screen/`:
`alt-screen-test-support.ts` (1-66), `-rendering-and-indicator.test.ts` (68-359), `-wheel-and-scrollbar.test.ts` (360-744),
`-search.test.ts` (745-1025), `-keyboard-scroll.test.ts` (1026-1236), `-kitty-images.test.ts` (1237-1650),
`-selection.test.ts` (1651-2154), `-overlay-input.test.ts` (2155-2546). Limites por `it`, conferir na leitura.

**L5: `src/keyboard/keys.ts` (1539).** `src/keyboard/` hoje tem 2 arquivos; cabe:
- `keyboard/key-ids.ts`: tipos `KeyId`, `Key` (46-257).
- `keyboard/legacy-sequences.ts`: tabelas de sequências legadas (400-536).
- `keyboard/kitty-protocol.ts`: Kitty e modifyOtherKeys: estado do protocolo, análise, `isKeyRelease`, `isKeyRepeat`, `decodeKittyPrintable`,
  `decodePrintableKey` (31-45, 258-399, 537-858, 1467-1539).
- `keyboard/key-matching.ts`: `parseKeyId`, `matchesKey`, `matchesKeyUncached`, caches (860-1330).
- `keyboard/key-parsing.ts`: `parseKey`, `formatParsedKey` (1331-1466).

**L5: `test/terminal/stdin-buffer.test.ts` (877)** -> `test/terminal/stdin-buffer/`: `stdin-buffer-sequences.test.ts` (1-196),
`stdin-buffer-replies-and-input.test.ts` (197-533), `stdin-buffer-paste-and-lifecycle.test.ts` (534-877).

**L6: `src/ansi-text/ansi-text.ts` (1581):** ver a tabela da seção anterior.

**L6: `src/autocomplete/autocomplete.ts` (900).** Fica o `CombinedAutocompleteProvider` (308-558, 889-900, ~300). Sai para:
`autocomplete/autocomplete-types.ts` (251-307), `autocomplete/path-prefix.ts` (8-150: delimitadores, `buildFdPathQuery`, extração de prefixo,
valor de conclusão), `autocomplete/fd-walker.ts` (151-250), `autocomplete/file-suggestions.ts` (`getFileSuggestions`, `scoreEntry`,
prefixo escopado e `expandHomePath`, 559-888).

**L6: `src/image/terminal-image.ts` (851).** `image/` fica com `image.ts` mais:
`image/terminal-capabilities.ts` (8-218: capacidades, células), `image/image-protocols.ts` (219-384: `isImageLine`, Kitty e iTerm2),
`image/kitty-image-metadata.ts` (385-601), `image/image-dimensions.ts` (602-742), `image/image-fallback.ts` (743-851: `renderImage`,
hiperlink, `imageFallback`; `hyperlink` e `isSafeHyperlinkTarget` ficam aqui).

**L6: testes.** `test/autocomplete/autocomplete.test.ts` (853) -> `autocomplete-fd-suggestions.test.ts` (117-579) e
`autocomplete-path-completion.test.ts` (1-116 + 580-853). `test/image/terminal-image.test.ts` (977) ->
`is-image-line.test.ts` (1-220), `terminal-capabilities.test.ts` (221-514), `kitty-and-iterm2-encoding.test.ts` (515-837),
`image-fallback-and-hyperlink.test.ts` (838-977); `test/image/` passa a 6 arquivos.

Observação de ordem: os testes mudam junto com o código que testam dentro da mesma lane; as lanes L1 a L6 não se tocam
exceto pelas ripples de especificador acima, que o orquestrador aplica depois de integrar cada lane. Nada disso foi
executado nesta fase: a partição é proposta, medida só por contagem de linhas.

## O que não foi feito e por quê

- Nenhuma divisão de arquivo nem mudança de lógica (fase 2). 17 arquivos continuam acima de 800 linhas.
- Ripples listadas acima não aplicadas por esta lane (fora de `packages/tui`; o orquestrador aplica). Exceção já feita pelo
  orquestrador: `packages/coding-agent/test/interactive-mode-status.test.ts`.
- `test/virtual-terminal.ts`, `test/test-themes.ts`, `src/index.ts`, `src/native-*.ts` e `native/**` não foram movidos (contratos
  entre pacotes e do addon nativo; razões em "Caminhos que não mudam").
- Cobertura não medida: nenhum código mudou de lógica.
- Não rodados: `npm run check` completo, `./test.sh`, suites de `apps/p2` e `packages/coding-agent` (proibidos nesta fase;
  a suíte do coding-agent que importa `tui/src/tui/tui.ts` fica para o gate da integração).
- Os intervalos de linha da partição são estimativas por declaração (varredura `rg`), não por leitura integral dos arquivos
  grandes; cada lane de fase 2 confirma os limites ao ler o arquivo.

## Diário

- 2026-12-01 #1: contratos lidos (`contrato-de-layout.md`, `contrato-de-lane.md`, `agent-contract.md`, AGENTS.md).
  Inventário de `packages/tui` feito (`wc -l`, grafo de imports de `src/` e de `test/`). `git status --porcelain --
  packages/tui` vazio no início (nenhuma execução anterior deixou movimentos). Baseline medido (seção Testes).
- 2026-12-01 #2: árvore alvo e mapa completo escritos acima ANTES de qualquer movimento. Nada movido. Próximo:
  escrever `/tmp/tui-layout-move.py` (lê um bloco do mapa pelo nome do lote; para cada arquivo de `src/` e `test/`
  resolve cada especificador relativo contra o caminho antigo, aplica o mapa ao alvo e ao próprio arquivo, recalcula
  o caminho relativo; depois `git mv` e grava) e aplicar B1, B2, B3, B4 nessa ordem, com `tsc` filtrado após cada um.
- 2026-12-01 #3: lote B1 APLICADO por inteiro (23 `git mv`, 169 especificadores em 76 arquivos); `tsc --noEmit` filtrado a `packages/tui`: 0 erros. Próximo: B2.
- 2026-12-01 #4: lote B2 APLICADO por inteiro (14 `git mv`, 130 especificadores em 62 arquivos); `tsc` de `packages/tui`: 0 erros. Erros esperados fora do escopo (ripple): `packages/coding-agent/test/interactive-mode-status.test.ts(5)` e `(6)` TS2307 (`../../tui/src/tui.ts`, `../../tui/src/tui-main-screen.ts`). Próximo: B3.
- 2026-12-01 #5: lote B3 APLICADO por inteiro (39 `git mv` de testes). Próximo: B4, depois script `test` do package.json, README e comentários de caminho.
- 2026-12-01 #6: lote B4 APLICADO por inteiro (24 `git mv`). Todos os 100 movimentos do mapa feitos. Falta: script `test` do package.json (`test/**/*.test.ts`), README (`test/manual/chat-simple.ts`), comentários de caminho, tsc, biome, testes, estrutura, ripples.
- 2026-12-01 #7 (retomada, run 2): estado reconstruído do disco (`git status`: 12 R, 88 RM, 12 M em `packages/tui`; `package.json` com o glob `test/**/*.test.ts`, README com `test/manual/chat-simple.ts` e fixture `exit-without-stop.ts` já editados). Sem caminhos antigos em comentários (`rg` só achou nome de arquivo de fixture em `autocomplete.test.ts`, dado de teste).
- 2026-12-01 #8: verificação: tsc do repositório sem saída; `check-ts-relative-imports` exit 0; biome 118 arquivos sem ajuste; testes com o glob do script (env limpo): 61 arquivos, 1242 tests, 1240 pass, 2 skipped, 0 fail = baseline; estrutura: 0 `over-7-code-files`, 17 `over-800-lines`.
- 2026-12-01 #9: ripples levantadas (35 linhas, 18 obrigatórias para gates: `seams.txt`, `structure-upstream.txt`, `residuo-allow.txt`); `utils.ts` mapeado por declaração; partição em 6 lanes (46 710 linhas) escrita. Relatório completo.
