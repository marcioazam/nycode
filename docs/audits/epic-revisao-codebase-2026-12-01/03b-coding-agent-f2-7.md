# F2-7: `coding-agent` components (easter-eggs, extension-dialogs, input-area, markdown, messages, tool-output, widgets)

Lane F2-7 da fase 2 do `coding-agent` (brief `~/.local/state/nycode-epic/briefs/coding-agent-phase2.md`), feita por um
fork da sessão principal em 2026-12-03 enquanto a conta das lanes estava em 429. Prefixo U03-F27. Nada executado
(regra do dono): só leitura, `rg` e `biome check --write` nos arquivos próprios.

Caminhos próprios (em `packages/coding-agent/src` e no espelho `test/`):
`modes/interactive/components/{easter-eggs,extension-dialogs,input-area,markdown,messages,tool-output,widgets}/**`.

## Inventário

| Arquivo | Linhas | Lido | Achados |
|---|---|---|---|
| `src/modes/interactive/components/easter-eggs/armin.ts` | 399 | sim | |
| `src/modes/interactive/components/easter-eggs/earendil-announcement.ts` | 49 | sim | |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d.lazy.ts` | 22 | sim | |
| `src/modes/interactive/components/easter-eggs/easter-egg-3d.ts` | 1294 | sim | |
| `test/modes/interactive/components/easter-eggs/armin.test.ts` | 37 | sim | |
| `test/modes/interactive/components/easter-eggs/earendil-announcement.test.ts` | 30 | sim | |
| `src/modes/interactive/components/extension-dialogs/extension-editor.ts` | 145 | sim | |
| `src/modes/interactive/components/extension-dialogs/extension-input.ts` | 94 | sim | |
| `src/modes/interactive/components/extension-dialogs/extension-selector.ts` | 136 | sim | |
| `test/modes/interactive/components/extension-dialogs/extension-selector.test.ts` | 82 | sim | |
| `src/modes/interactive/components/input-area/custom-editor.ts` | 164 | sim | |
| `src/modes/interactive/components/input-area/footer.ts` | 300 | sim | |
| `src/modes/interactive/components/input-area/status-indicator.ts` | 126 | sim | |
| `test/modes/interactive/components/input-area/custom-editor-keybindings.test.ts` | 92 | sim | |
| `test/modes/interactive/components/input-area/footer-width.test.ts` | 353 | sim | |
| `test/modes/interactive/components/input-area/status-indicator.test.ts` | 111 | sim | |
| `src/modes/interactive/components/markdown/markdown-transform.ts` | 36 | sim | |
| `src/modes/interactive/components/markdown/mermaid.ts` | 96 | sim | |
| `test/modes/interactive/components/markdown/mermaid.test.ts` | 167 | sim | |
| `src/modes/interactive/components/messages/assistant-message.ts` | 264 | sim | |
| `src/modes/interactive/components/messages/branch-summary-message.ts` | 99 | sim | |
| `src/modes/interactive/components/messages/compaction-summary-message.ts` | 102 | sim | |
| `src/modes/interactive/components/messages/custom-entry.ts` | 70 | sim | |
| `src/modes/interactive/components/messages/custom-message.ts` | 138 | sim | |
| `src/modes/interactive/components/messages/skill-invocation-message.ts` | 96 | sim | |
| `src/modes/interactive/components/messages/user-message.ts` | 89 | sim | |
| `test/modes/interactive/components/messages/assistant-message.test.ts` | 381 | sim | |
| `test/modes/interactive/components/messages/collapsible-message-components.test.ts` | 158 | sim | |
| `test/modes/interactive/components/messages/custom-message.test.ts` | 84 | sim | |
| `test/modes/interactive/components/messages/extension-keybinding-hints.test.ts` | 82 | sim | |
| `test/modes/interactive/components/messages/user-message.test.ts` | 88 | sim | |
| `src/modes/interactive/components/tool-output/bash-execution.ts` | 223 | sim | |
| `src/modes/interactive/components/tool-output/diff.ts` | 180 | sim | |
| `src/modes/interactive/components/tool-output/tool-execution.ts` | 423 | sim | |
| `src/modes/interactive/components/tool-output/visual-truncate.ts` | 98 | sim | |
| `test/modes/interactive/components/tool-output/bash-execution-width.test.ts` | 80 | sim | |
| `test/modes/interactive/components/tool-output/code-highlighter.test.ts` | 71 | sim | |
| `test/modes/interactive/components/tool-output/diff.test.ts` | 53 | sim | |
| `test/modes/interactive/components/tool-output/output-pad.test.ts` | 94 | sim | |
| `test/modes/interactive/components/tool-output/tool-execution.test.ts` | 777 | sim | |
| `src/modes/interactive/components/widgets/bordered-loader.ts` | 68 | sim | |
| `src/modes/interactive/components/widgets/countdown-timer.ts` | 39 | sim | |
| `src/modes/interactive/components/widgets/dynamic-border.ts` | 25 | sim | |
| `src/modes/interactive/components/widgets/keybinding-hints.ts` | 48 | sim | |
| `src/modes/interactive/components/widgets/themed-text.ts` | 32 | sim | |
| `test/modes/interactive/components/widgets/themed-text.test.ts` | 26 | sim | |

Depois da divisão e das mudanças: `easter-eggs/easter-egg-3d.ts` 527 linhas; novos `easter-eggs/value-at.ts` (8),
`easter-eggs/easter-egg-3d/{block-raster,color,hash,model,screen-cells,timeline}.ts` (445, 19, 10, 118, 131, 60);
testes novos `easter-eggs/easter-egg-3d.test.ts`, `easter-eggs/easter-egg-3d.lazy.test.ts`,
`extension-dialogs/extension-input.test.ts`, `tool-output/visual-truncate.test.ts`, `widgets/bordered-loader.test.ts`.
58 arquivos `.ts` nos caminhos próprios (src e test).

## Achados

| Id | Severidade | Arquivo:linha | Evidência | Correção | Status |
|---|---|---|---|---|---|
| U03-F27-001 | média | `easter-eggs/easter-egg-3d.ts` (1294 linhas) | limite de 800 | dividido por responsabilidade em `easter-egg-3d/` (rasterizador, modelo, linha do tempo, células da tela, cor, hash); o arquivo fica com a animação (527) | corrigido |
| U03-F27-002 | baixa | `easter-eggs/easter-egg-3d.ts` (variante `nycode-logo`, `nycodeLogoModel`, `Model.origin`) | o único gatilho (`playNycodeLogo3d`, clique no logo do cabeçalho) saiu no PR #445 (`6b88004fe`, removeu `nycode-logo.ts`); `rg` não acha outro chamador | variante, modelo do logo, cores e todos os ramos de `origin` removidos; `playEasterEgg3d(tui, screen, egg)` virou `playArmin3dOverlay(tui, screen)` | corrigido |
| U03-F27-003 | baixa | `easter-eggs/easter-egg-3d.ts:97` e `easter-egg-3d.lazy.ts:12` | `playing = true` antes de `await tui.queryTerminalColors`; uma exceção depois disso deixava `playing` preso (a animação nunca mais tocava na sessão), e a rejeição escapava sem tratamento (o segundo argumento de `.then` só trata a falha do `import()`), que por sua vez era engolida por `() => {}` com `true` já devolvido | `try`/`catch` devolve `playing` a `false` e propaga; `playArmin3d(tui, playInline)` chama o Armin inline quando o terminal não é fullscreen e quando carregar ou iniciar falha (ripple 1) | corrigido |
| U03-F27-004 | baixa | `easter-eggs/easter-egg-3d*.ts`, `armin.ts` | 110 `!` sobre índices garantidos por construção (buffers, ids de face, matriz 3x3, tabelas braille) | `valueAt` (`easter-eggs/value-at.ts`, lança erro interno explícito; ADR-0037) e iteração por `entries()` onde dá | corrigido |
| U03-F27-005 | baixa | `easter-eggs/armin.ts:104` | a linha "ARMIN SAYS HI" não era cortada: com menos de 14 colunas passa da largura, a TUI corta e registra o defeito (e lança com `NYCODE_TUI_STRICT=1`) | cortada como as linhas da grade | corrigido |
| U03-F27-006 | média | `extension-dialogs/extension-input.ts:38` | `input(title, placeholder)` da API de extensão promete o placeholder; o diálogo recebia `_placeholder` e o descartava, embora `Input` da TUI suporte placeholder | `new Input({ placeholder, placeholderStyle })` com espalhamento condicional | corrigido |
| U03-F27-007 | baixa | `extension-dialogs/extension-editor.ts:58` | cópia da regra `VISUAL`/`EDITOR`/`notepad`/`nano`, dona em `SettingsManager.getExternalEditorCommand` | `environmentExternalEditorCommand()` exportado do dono (ripple 2), usado nos dois lugares; o parâmetro do construtor segue opcional (classe pública) | corrigido |
| U03-F27-008 | média | `input-area/footer.ts:163-175` | `cwd`, branch e nome da sessão (que extensões podem definir) chegavam crus ao terminal: um nome com `\x1b]52;...` escreveria na área de transferência | `sanitizeDisplayLine` (dono: `mode-ui/display-text/sanitize-display-text.ts`, da F2-4) | corrigido |
| U03-F27-009 | média | `messages/assistant-message.ts:249-260` | `errorMessage` (resposta do provedor ou erro lançado) ia cru ao terminal, nos dois caminhos (avisos e texto de fallback); `sanitizeErrorText` do `ai` só mascara segredos | `sanitizeDisplayLines` (mantém quebras de linha) antes dos dois caminhos | corrigido |
| U03-F27-010 | baixa | `messages/custom-message.ts:97` | o renderizador de extensão que lança era engolido em silêncio; o irmão `custom-entry.ts` mostra `[tipo] renderer failed: ...` | mesma linha de erro sobre o render padrão | corrigido |
| U03-F27-011 | baixa | `messages/*.ts`, `tool-output/*.ts`, `widgets/bordered-loader.ts`, `input-area/footer.ts` | `exactOptionalPropertyTypes`: campos `private x?: T` recebendo `T \| undefined`; `createMarkdownTransform` passava `messageId: undefined` a `MarkdownTransformContext` (tipo público) | campos privados `x: T \| undefined` (só a classe lê); contexto com espalhamento condicional | corrigido |
| U03-F27-012 | baixa | `easter-eggs/armin.ts:68,233-380` | `effectState: Record<string, unknown>` lido com 6 `as` (um por efeito); embaralhamento e revelação copiados entre `fade` e `dissolve` | união com tag `EffectState`, `shuffledPositions()` e `tickReveal()` únicos | corrigido |
| U03-F27-013 | baixa | `tool-output/visual-truncate.ts:46` | `slice(-maxVisualLines)` com 0 é `slice(0)`: mostrava todas as linhas e as contava todas como puladas (latente: os chamadores passam constantes positivas) | `slice(length - max)` | corrigido |
| U03-F27-014 | baixa | `tool-output/diff.ts:12-18,55,113-150` | 5 `line[index]!`, índices de `lines[i]` sem checagem; `replaceTabs` sanitiza o texto todo (nome errado); `filePath?: string` recebe `rawPath ?? undefined` de `core/tools/renderers/edit.ts` | `charAt` (devolve `""` fora do intervalo), cursor que termina em `undefined`, `sanitizeDiffLine`; `filePath?: string \| undefined` (tipo público alargado: ninguém lê o campo) | corrigido |
| U03-F27-015 | média | `tool-output/bash-execution.ts:85` | `appendOutput` só tirava ANSI: BEL, backspace e outros C0 de saída devolvida por extensão (`commands.ts:666`) ou restaurada de sessão (`chat.ts:62`) chegavam ao terminal; o comentário citava `tui-renderer.ts executeBashCommand`, que não existe | `sanitizeBinaryOutput(stripAnsi(...))`, o mesmo do executor | corrigido |
| U03-F27-016 | baixa | `tool-output/bash-execution.ts:110` | `exitCode !== null` sobre `number \| undefined` (o executor já converte `null` em `undefined`) | removido | corrigido |
| U03-F27-017 | baixa | `tool-output/tool-execution.ts` | `any` em `args`, `rendererState`, `details`, `ToolDefinition<any, any, any>`; `previousImages[index]` sem checagem | `unknown` em `args`, `rendererState` e `details`; `ToolRenderers[...]` nos tipos de retorno; ficam justificados o `ToolDefinition<any, any, any>` do construtor (público: callers passam definições completas, até como literal, e o `tool-execution.test.ts:398` mostra que estreitar para `ToolRenderers` quebraria um literal com `parameters`) e o cast `content as any` (parâmetro público frouxo de `updateResult`) | corrigido |
| U03-F27-018 | baixa | `widgets/bordered-loader.ts` | 3 `as CancellableLoader` e `"dispose" in this.loader && typeof ...` (união tipada distinguida com `in`) | união com tag `Spinner`; `dispose` chama `stop()`, que os dois loaders têm | corrigido |
| U03-F27-019 | baixa | `input-area/footer.ts:10-13` | o comentário de `sanitizeStatusText` dizia remover "outros caracteres de controle"; ela não remove (de propósito: extensões colorem status com ANSI) | comentário corrigido | corrigido |
| U03-F27-020 | baixa | `input-area/status-indicator.ts`, `messages/{assistant-message,compaction-summary-message}.ts` | identificador em português: `import * as avisos` | `notices` (as funções `retryLinha`, `corRetry`... são da F2-5) | corrigido |
| U03-F27-021 | baixa | testes `tool-output/bash-execution-width`, `tool-output/tool-execution`, `input-area/status-indicator`, `messages/{assistant,user}-message` | `stub: any`, `ToolDefinition<any, ...>`, 12 `!` | `TUI`, `TSchema`, `?? ""` (a asserção continua falhando quando a linha falta) | corrigido |
| U03-F27-022 | baixa | `markdown/markdown-transform.ts:31` | `catch` só com comentário que dizia o quê, não por quê | comentário diz por quê (o transcript renderiza a cada quadro) | corrigido |
| U03-F27-023 | baixa | `markdown/mermaid.ts:13` e testes `input-area/footer-width`, `messages/{user,assistant}-message`, `tool-output/bash-execution-width` | `exactOptionalPropertyTypes`/`noUncheckedIndexedAccess` nos testes: `theme: options.theme` (pode ser `undefined`) em `theme?: MermaidTheme`; 12 `stripAnsi(render(n)[i])`; `lines[0].startsWith`; laços por índice; tipo `{ messageId?: string }` recebendo `string \| undefined` | `theme?: MermaidTheme \| undefined` (lido só como presente ou não); `?? ""`, `.at(-1)`, `entries()`, tipo do coletor exato | corrigido |

## TDD

Nada executado (regra do dono). Vermelho esperado com a correção revertida:

| Achado | Teste | Vermelho esperado sem a correção |
|---|---|---|

| U03-F27-003 | `easter-eggs/easter-egg-3d.test.ts` "plays again after a start that failed" | `expected [] to have a length of 1` (o segundo `playArmin3dOverlay` volta cedo com `playing` preso) |
| U03-F27-003 | `easter-eggs/easter-egg-3d.lazy.test.ts` "falls back to the inline Armin when the overlay fails to start" e "plays the inline Armin at once when the terminal is not in fullscreen mode" | `expected "spy" to be called once` (sem o fallback, ninguém chama `playInline`); o terceiro caso caracteriza |
| U03-F27-005 | `easter-eggs/armin.test.ts` "keeps every line, the closing message included, within a narrow width" | `expected 14 to be less than or equal to 1` (largura 1) |
| U03-F27-006 | `extension-dialogs/extension-input.test.ts` "shows the placeholder while the value is empty..." | `expected '...' to contain 'feature/my-branch'`; o segundo caso caracteriza envio e cancelamento |
| U03-F27-008 | `input-area/footer-width.test.ts` "drops terminal sequences and control characters from the session name" | `expected '...' not to contain '\x1b]52'` |
| U03-F27-009 | `messages/assistant-message.test.ts` "drops terminal sequences from the error and abort messages it shows, keeping line breaks" | `[error] expected '...' not to contain '\x1b]52'` |
| U03-F27-010 | `messages/custom-message.test.ts` "shows the default rendering and the renderer's error when the renderer throws" | `expected '...' to contain '[status] renderer failed: boom'` |
| U03-F27-013 | `tool-output/visual-truncate.test.ts` "shows nothing and skips everything when the limit is 0" | `expected { visualLines: [4 linhas], skippedCount: 4 } to equal { visualLines: [], skippedCount: 4 }`; os outros casos caracterizam |
| U03-F27-015 | `tool-output/bash-execution-width.test.ts` "drops escape sequences and control characters from appended output" | `expected 'a\x07bcd\x08e\n' to be 'abcde\n'` |
| U03-F27-018 | `widgets/bordered-loader.test.ts` (3 casos) | caracterização da refatoração: verdes antes e depois |

## Estrutura

Antes: `easter-eggs/easter-egg-3d.ts` com 1294 linhas (único arquivo acima de 800 nos caminhos próprios). Depois: maior
arquivo 777 (`test/.../tool-output/tool-execution.test.ts`), maior fonte 527; nenhum diretório acima de 7 arquivos de
código (`easter-eggs/` 5, `easter-eggs/easter-egg-3d/` 6). Conferido por `wc -l` e `find -maxdepth 1`; o
`structure.py` não foi rodado (regra do dono).

## Mapa de renomeações

- `easter-eggs/easter-egg-3d.ts` -> dividido; novos `easter-eggs/easter-egg-3d/*.ts` (arquivos novos, não movidos).
- `easter-eggs/easter-egg-3d/value-at.ts` -> `easter-eggs/value-at.ts` (`layout-maps/F2-7-1.tsv`, ferramenta de movimentos).
- `playEasterEgg3d` -> `playArmin3dOverlay` (só `easter-egg-3d.lazy.ts` chama); tipo `EasterEgg3d` removido.
- `replaceTabs` -> `sanitizeDiffLine` (local a `tool-output/diff.ts`).
- alias `avisos` -> `notices` (3 arquivos).

## Tipagem estrita

Não medida (nada executado). Lido e corrigido à mão: índices (`valueAt`, `charAt`, `entries()`, cursor até
`undefined`), opcionais exatos (campos privados alargados; `MarkdownTransformContext`, `InputOptions` e
`CancellableLoader.onAbort` com espalhamento condicional ou `delete`, por serem tipos públicos de outros donos),
`noImplicitOverride` já atendido. Por tipo: campos privados -> `| undefined`; `RenderDiffOptions.filePath` (público)
-> `string | undefined` (nenhum leitor); `MarkdownTransformContext` (público, de `core`) -> espalhamento condicional.

## Testes

Nada executado. 5 arquivos de teste novos e 7 alterados (lista no Inventário e no TDD). Cobertura não medida.

## Achados herdados

| Id | Marca no plano | Veredito | Evidência |
|---|---|---|---|
| S06F-OSC133 | [FIXED `1a5feb4f5`] | corrigido de fato | `assistant-message.ts` `render`: uma linha só recebe `START + END + FINAL` antes do conteúdo; `assistant-message.test.ts` confere as zonas |
| S06R2-1 | [FIXED `1a5feb4f5`] | corrigido de fato | `armin.ts` `initEffect` marca colunas sem pixel como assentadas; `armin.test.ts` "settles all columns and stops its timer" |
| S06R2-5 | [FIXED `1a5feb4f5`] | corrigido de fato | `footer.ts` mostra `?` quando `percent` é nulo; `footer-width.test.ts` "renders ? instead of 0.0%..." |
| S06R3-002 | [FIXED `1a5feb4f5`] | corrigido de fato | `earendil-announcement.ts` sem a afirmação; `earendil-announcement.test.ts` |

## Ripples fora do escopo

Formato: `caminho | texto antigo | texto novo | por quê`.

1. `packages/coding-agent/src/modes/interactive/mode-actions/commands.ts` (`handleArminSaysHi`, ~linha 615) |
   `if (playArmin3d(this.renderer)) return;` seguido das três linhas do Armin inline
   (`this.chatContainer.addChild(new Spacer(1)); this.chatContainer.addChild(new ArminComponent(this.ui)); this.ui.requestRender();`) |
   `playArmin3d(this.renderer, () => {` + as mesmas três linhas + `});` | U03-F27-003: `playArmin3d` agora recebe o
   fallback inline e o chama também quando carregar ou iniciar a sobreposição falha (antes devolvia `true` e a falha
   era engolida). Sem este ripple o fallback nunca roda e o tsc acusa o argumento que falta.

2. `packages/coding-agent/src/core/settings/settings-manager.ts` (`getExternalEditorCommand`, ~linha 1049) |
   `const environmentEditor = process.env.VISUAL || process.env.EDITOR;` / `if (environmentEditor) {` /
   `return environmentEditor;` / `}` / `return process.platform === "win32" ? "notepad" : "nano";` |
   `return environmentExternalEditorCommand();` e, no nível do módulo,
   `/** The external editor from the environment ($VISUAL, then $EDITOR), else the platform's default. */` +
   `export function environmentExternalEditorCommand(): string { return process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "nano"); }` |
   U03-F27-007: a mesma regra estava copiada em `extension-editor.ts`, que agora importa esta função (sem o ripple o
   import não resolve).

## Linhas de CHANGELOG

Para `packages/coding-agent/CHANGELOG.md`, `## [Unreleased]` / `### Fixed`:

- The 3D Armin falls back to the inline Armin when it cannot load or start, and plays again after a failed start
- Extension input dialogs show the placeholder the extension passed
- Directory, branch and session names in the footer, provider error messages and `!` command output returned by extensions or restored from a session no longer pass escape sequences or control characters to the terminal
- A custom message whose extension renderer throws shows the error above its default rendering
- The Armin easter egg's closing line no longer overflows terminals narrower than 14 columns

## Docs a corrigir

Nenhum doc de `/docs` cita `playEasterEgg3d`, `nycodeLogoModel` ou os caminhos divididos (`rg` em `docs/` e
`packages/coding-agent/docs/`).

## Candidatos a teste de propriedade

`parseScreen` (`easter-egg-3d/screen-cells.ts`): toda linha produz no máximo `width` colunas e nenhuma célula contém
ESC. `parseDiffLine` (`tool-output/diff.ts`): linear e total sobre qualquer string. Não escritos.

## O que não foi feito e por quê

- Nada executado (regra do dono): tsc, testes, cobertura e `structure.py` ficam para a verificação final.
- Todos os arquivos próprios (fonte e teste) lidos por inteiro.
- Decisão do dono: teclas fixas `"\n"`, `"j"` e `"k"` em `extension-dialogs/extension-{input,selector}.ts` (o
  `AGENTS.md` proíbe tecla fixa; tirá-las muda comportamento e pô-las nos padrões muda contrato público, a mesma
  categoria da decisão pendente sobre as teclas fixas do editor).
- Decisão do dono: o título do anúncio (`earendil-announcement.ts`) diz "nycode" minúsculo; a regra de marca pede
  "Nycode", e a regra do dono diz que eu não mudo a UI do harness.
- Decisão do dono: estreitar `ToolExecutionComponent.updateResult` ao tipo de conteúdo do agente (tiraria o último
  `as any`) quebra quem usa o SDK.
- `DynamicBorder` desenha 1 coluna com largura 0; não verifiquei se a TUI chega a renderizar com largura 0.
- Mantidos com motivo: os `catch` dos renderizadores de ferramenta em `tool-execution.ts` (o render genérico já mostra
  a chamada e o resultado); o `catch` de `markdown-transform.ts`.
- Integração: `input-area/footer.ts` e `messages/assistant-message.ts` importam
  `mode-ui/display-text/sanitize-display-text.ts`, criado pela F2-4 e ainda sem commit: integrar a F2-4 antes ou junto.
  `extension-editor.ts` depende do ripple 2.
- Para outras lanes: F2-5 (`notices/causes.ts` `blocoErro` mostra `mensagem` e `codigo` do servidor sem sanear; daqui
  ela já recebe o texto saneado, mas o dono do bloco deve sanear também; identificadores em português em `notices/`);
  F2-2 (`text/ansi.ts` `stripAnsi` checa `typeof` de um parâmetro já tipado `string`); `core` (`core/tools/renderers/
  edit.ts:154` distingue a prévia com `"error" in component.preview`).

## Diário

- 2026-12-03 06:15Z: relatório criado com o inventário (46 arquivos). Herdados a revalidar: S06F-OSC133, S06R2-1,
  S06R2-5, S06R3-002. Próximo: ler easter-eggs (inclui `easter-egg-3d.ts`, 1294 linhas, a dividir).
- 2026-12-03 06:40Z: `easter-egg-3d.ts` (1294) lido inteiro e dividido por faixas de linha exatas (script
  `/tmp/f27/split-3d.py`, com prova de que cada linha caiu em um só arquivo; `split-module.py` recusou o arquivo por
  uma crase dentro de uma classe de caracteres de regex, lida como template). Código morto `nycode-logo` removido
  (U03-F27-002), falha de partida corrigida com teste (U03-F27-003), 110 `!` trocados por `valueAt` (U03-F27-004).
  Ripple em `mode-actions/commands.ts` escrito. Próximo: ler `armin.ts`, `earendil-announcement.ts` e os testes de
  easter-eggs; depois extension-dialogs.
- 2026-12-03 07:00Z: easter-eggs fechado: `armin.ts` reescrito (estado por efeito como união com tag, sem os 6 `as`;
  `valueAt` nos índices; embaralhamento e revelação deduplicados; linha "ARMIN SAYS HI" cortada à largura,
  U03-F27-005 com teste), `valueAt` movido para `easter-eggs/value-at.ts` (mapa `layout-maps/F2-7-1.tsv`),
  `earendil-announcement.ts` e testes lidos. Herdados S06R2-1 e S06R3-002: corrigidos de fato. Próximo:
  extension-dialogs.
- 2026-12-03 07:25Z: extension-dialogs, input-area, markdown e messages lidos. Corrigidos com teste: placeholder do
  diálogo de input (U03-F27-006), nome de sessão e cwd saneados no footer (U03-F27-008), erro e aborto saneados em
  assistant-message (U03-F27-009), falha do renderizador visível em custom-message (U03-F27-010). Sem teste (não é
  comportamento): regra do editor externo centralizada por ripple (U03-F27-007), campos privados `?:` alargados para
  `| undefined` e contexto de transformador com espalhamento condicional (U03-F27-011), laço de assistant-message sem
  índice, alias `avisos` -> `notices`. Depende do `mode-ui/display-text/sanitize-display-text.ts` da F2-4 (sem
  commit). Próximo: tool-output e widgets.
- 2026-12-03 07:50Z: tool-output e widgets lidos e corrigidos (U03-F27-013 a 018, 021); relatório fechado. Lane
  completa no código; testes próprios lidos só por varredura (ver "O que não foi feito").
- 2026-12-03 08:05Z: testes de input-area, markdown, user-message, diff e bash-execution-width lidos por inteiro; erros
  estritos dos testes corrigidos (U03-F27-023); caso de caracterização do bloco de várias linhas em `diff.test.ts`
  (cobre o ramo reescrito de `renderDiff`).
- 2026-12-03 08:20Z: lidos por inteiro `tool-execution`, `code-highlighter`, `output-pad` e `custom-message`. A leitura de
  `tool-execution.test.ts:398` (literal com `parameters`) mostrou que estreitar o construtor para `ToolRenderers` quebrava
  o tipo público: revertido para `ToolRenderers | ToolDefinition<any, any, any>` com o porquê no código. Nenhum teste
  depende de `messageId: undefined` como chave presente no contexto do transformador.
- 2026-12-03 08:30Z: lidos por inteiro `assistant-message`, `collapsible-message-components` e
  `extension-keybinding-hints`; cobrem a reescrita do laço de raciocínio (sequências adjacentes com bloco vazio, rótulo
  vazio, espaçamento, clique por sequência, sequência final). Todos os 46 arquivos do inventário lidos.
