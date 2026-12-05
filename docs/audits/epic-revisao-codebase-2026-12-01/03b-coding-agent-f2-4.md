# 03b F2-4: coding-agent modes/interactive (raiz), mode-ui, mode-actions

Lane F2-4. Prefixo dos achados: U03-F24. Caminhos: `packages/coding-agent/src/modes/interactive/*.ts` (so os arquivos diretos), `mode-ui/**`, `mode-actions/**` e o espelho em `test/modes/interactive/` (arquivos diretos, `mode-ui/`, `mode-actions/`, `interactive-mode/`).
OWNER RULE: nada foi executado (sem testes, tsc, build, estrutura). Baseline: ultimo verificado em progresso.md.

## Inventário

Estado final (linhas atuais; todos lidos em profundidade, nenhum arquivo acima de 800 linhas).

| Arquivo | Linhas | Lido | Achados |
|---|---|---|---|
| chat-viewport.ts | 46 | sim | - |
| external-editor.ts | 94 | sim | F24-005, F24-006 |
| interactive-mode.ts | 685 | sim | F24-001, F24-008 |
| model-catalog-refresh.ts | 51 | sim | - |
| model-search.ts | 44 | sim | - |
| program-status-reporter.ts | 111 | sim | - |
| tui-renderer.ts | 82 | sim | F24-001 |
| mode-ui/extension-chrome.ts | 443 | sim | F24-002, F24-008 |
| mode-ui/extension-dialogs.ts | 470 | sim | F24-002, F24-008 |
| mode-ui/input.ts | 714 | sim | F24-004, F24-008 |
| mode-ui/interactive-mode-options.ts | 32 | sim (novo) | F24-001 |
| mode-ui/method-types.ts | 363 | sim | F24-001 |
| mode-ui/resources.ts | 531 | sim | F24-002 |
| mode-ui/startup-info.ts | 631 | sim | F24-002, F24-003 |
| mode-ui/chrome-components/{built-in-header,editor-capabilities,expandable-text,held-container}.ts | 22/32/31/9 | sim (novos) | F24-001 |
| mode-ui/command-text/{resume-command,shell-word}.ts | 24/7 | sim (novos) | F24-001 |
| mode-ui/crash/crash-diagnostics.ts | 30 | sim (novo) | F24-001, F24-002 |
| mode-ui/display-text/sanitize-display-text.ts | 17 | sim (novo) | F24-002 |
| mode-ui/provider-auth/{anthropic-subscription,login-guidance,login-provider-completion}.ts | 6/18/48 | sim (novos) | F24-001 |
| mode-ui/transcript-items/{bash-truncation,compaction-types,reasoning-drops,render-items}.ts | 23/12/51/22 | sim (novos) | F24-001, F24-009 |
| mode-actions/auth.ts | 674 | sim | F24-010 |
| mode-actions/chat.ts | 479 | sim | F24-009, F24-011 |
| mode-actions/commands.ts | 742 | sim | U16-001, F24-012, F24-013 |
| mode-actions/events.ts | 542 | sim | F24-002 |
| mode-actions/lifecycle.ts | 622 | sim | F24-002 |
| mode-actions/selectors.ts | 682 | sim | F24-014 |
| mode-actions/session-selectors.ts | 483 | sim | F24-015 |

mode-ui/helpers.ts (353 linhas, catch-all) foi apagado e dividido nos subdiretorios acima; nenhum importador resta (rg limpo em src, test, scripts e docs; so `scripts/fork/seams.txt` o cita: ripple).

## Diário

- Leitura de contrato e brief feita. U16-001: o ripple (keybindings.reload antes do session.reload) ja esta aplicado em mode-actions/commands.ts:103-104; falta o teste do /reload. helpers.ts lido; so importadores dentro do meu escopo (mode-actions, mode-ui, interactive-mode.ts) e scripts/fork/seams.txt (ripple, marcador K10).

- 2026-12-03 (diario 3, retomada): estado do disco: helpers.ts apagado e sem importadores (rg limpo, so scripts/fork/seams.txt K10 = ripple); os 6 arquivos de mode-actions ja tem diff (imports repontados); test/modes/interactive/mode-actions/reload-command.test.ts existe (U16-001). Ripple da F2-7 aplicado em commands.ts handleArminSaysHi (playArmin3d com fallback inline). Proximo: ler e revisar auth, chat, commands, events, selectors, session-selectors em profundidade; testes do sanitizador; split de arquivos grandes se algum passar de 800; identificadores portugueses (so os de `notices/` fora do escopo).
- 2026-12-03 (diario 4): auth.ts lido e revisado: U03-F24-010 (showAuthPrompt mostrava o prompt antes de ver o signal abortado) corrigido + teste test/modes/interactive/mode-actions/auth-prompt.test.ts; `await` de funcao void removidos. Proximo: chat.ts, commands.ts, events.ts, selectors.ts, session-selectors.ts.
- 2026-12-03 (diario 5): chat.ts lido e revisado: U03-F24-011 (motivos de reasoning drop e `note` de cache_warm iam ao terminal sem sanitizar) corrigido; testes: assistant-diagnostics.test.ts (novo caso), mode-actions/chat-notices.test.ts, mode-ui/sanitize-display-text.test.ts (inclui propriedade fast-check). Proximo: commands.ts, events.ts, selectors.ts, session-selectors.ts.
- 2026-12-03 (diario 6): commands.ts lido e revisado: U03-F24-012 (nome de sessao, chave de uso e descricao de atalho de extensao sem sanitizar), U03-F24-013 (/debug: chmod 0600 tambem em log antigo); testes mode-actions/commands-output.test.ts. Armin ripple aplicado. Proximo: events.ts, selectors.ts, session-selectors.ts.
- 2026-12-03 (diario 7): events.ts lido e revisado (import morto sanitizeDisplayLine removido; `.entries()` -> `.values()`); teste mode-actions/status-lines.test.ts cobre showError/showWarning/showStatus/showManagedToolStatus. Proximo: selectors.ts, session-selectors.ts, lifecycle.ts (releitura rapida), depois relatorio final + biome.
- 2026-12-03 (diario 8): selectors.ts lido e revisado: U03-F24-014 (showTrustSelector deixava escapar erro de leitura/gravacao do trust store: a excecao chegaria ao handler de uncaughtException) corrigido + test/modes/interactive/mode-actions/trust-selector-command.test.ts. test/.../mode-actions ja tem 7 arquivos (limite): novos testes de session-selectors vao para interactive-mode/sessions. Proximo: session-selectors.ts.

## Achados

Prefixo U03-F24 (abreviado F24-NNN abaixo). Tudo corrigido; nenhum aberto ou suspeito.

| id | sev | local | evidencia | correcao | status |
|---|---|---|---|---|---|
| F24-001 | medium | mode-ui/helpers.ts | nome catch-all com 6 responsabilidades (componentes de chrome, itens de transcript, auth de provedor, texto de comando, crash, opcoes) e casts `as TruncationResult` para fabricar resultados | dividido em `chrome-components/`, `transcript-items/`, `provider-auth/`, `command-text/`, `crash/` e `interactive-mode-options.ts`; `truncatedBashOutput` substitui os dois casts; importadores repontados | corrigido |
| F24-002 | high | lifecycle.ts showError/showWarning, events.ts showStatus/showManagedToolStatus/compaction_end, extension-dialogs showExtensionError (+pilha), resources.ts (rotulos compactos), startup-info.ts (formatPath/formatDisplayPath/formatScopeGroups), lifecycle.ts (versao, pacotes) | texto de provedor, extensao e nomes de arquivo ia a `ThemedText` com sequencias de escape intactas (OSC 52 grava no clipboard) | novo `mode-ui/display-text/sanitize-display-text.ts` (`sanitizeDisplayLine/Lines`, sobre `stripTerminalSequences` e `replaceControlCharacters` de @nycode/tui) aplicado em cada ponto | corrigido |
| F24-003 | medium | startup-info.ts getShortPath | `startsWith("..")` tratava a pasta `..hidden` como fora do pacote | `relativePath !== ".."` (+ separador) | corrigido |
| F24-004 | medium | input.ts colagem de imagem | temp file criado com modo padrao e sobrescrevendo | `{ mode: 0o600, flag: "wx" }` | corrigido |
| F24-005 | medium | external-editor.ts | editor que apaga o arquivo temporario fazia a promessa rejeitar a partir de um key handler | `editInExternalEditor` devolve `status: "failed"` | corrigido |
| F24-006 | low | external-editor.ts | no Windows (`shell: true`) caminho com espaco virava dois argumentos | `editorFileArgument` | corrigido |
| F24-007 | low | todos os mode-actions | comentario de cabecalho duplicado e copiado ("Interactive mode for the coding agent") | removido | corrigido |
| F24-008 | low | interactive-mode.ts, extension-chrome/dialogs, input.ts | flags estritas: propriedades opcionais, `timeout`/`label` espalhados condicionalmente, `onExtensionShortcut = () => false`, `match?.[1] ?? ...` | ver "Tipagem estrita" | corrigido |
| F24-009 | low | chat.ts maybeShowThinkingDropNotice, commands.ts | laco com indice e `!`; casts de TruncationResult | `findLast` + `truncatedBashOutput` | corrigido |
| F24-010 | medium | auth.ts showAuthPrompt | com o `signal` ja abortado o prompt era mostrado e so depois rejeitava (dialogo preso, promise pendente) | checagem do signal antes de criar o prompt; `await` de funcoes `void` removidos | corrigido |
| F24-011 | high | chat.ts maybeShowThinkingDropNotice, addCacheWarmingUsage | `reason` (JSON do provedor na sessao) e `note` (arquivo de sessao, inclusive importado) iam ao terminal sem sanitizar | `sanitizeDisplayLine` | corrigido |
| F24-012 | medium | commands.ts handleNameCommand, handleSessionCommand, handleHotkeysCommand | nome de sessao, chave `provider/model` do uso e descricao de atalho de extensao sem sanitizar | `sanitizeDisplayLine` | corrigido |
| F24-013 | medium | commands.ts handleDebugCommand | o dump (tela e todas as mensagens) era gravado com modo padrao; `mode` so vale em arquivo novo | `mode: 0o600` + `chmodSync` | corrigido |
| F24-014 | high | selectors.ts showTrustSelector | `getEntry` (store corrompido) e `setMany` (EACCES, lock) lancavam fora de qualquer try: erro dentro do callback do seletor chega ao handler de uncaughtException e derruba a TUI; a confirmacao "Saved trust decision" era mostrada antes de gravar | try/catch nos dois, `showError`, sem confirmacao falsa | corrigido |
| F24-015 | low | session-selectors.ts | copia campo a campo de `ScopedModel` (erro de exactOptionalPropertyTypes); `getSessionFile()!` | repassa `newScopedModels`; erro explicito + `dispose` | corrigido |
| U16-001 | medium | commands.ts handleReloadCommand | o merge em memoria do claude-compat (session_start) era descartado se `keybindings.reload()` rodasse depois do `session.reload` | ordem ja corrigida (reload antes); teste novo | corrigido |

Falsificados: nenhum suspeito restou. Mantido por decisao: `Model<any>` (10 usos em mode-actions, method-types e login-guidance) segue a assinatura publica de `AgentSession` (`get model(): Model<any>`); trocar por `Model<Api>` quebraria `model.api === "unknown"` em `isUnknownModel`, e a mudanca de contrato e do dono do core.

## TDD

Nada foi executado (OWNER RULE). Para cada bug: teste, e a falha esperada sem a correcao.

| Teste | Falha esperada sem a correcao |
|---|---|
| test/modes/interactive/mode-actions/reload-command.test.ts "registers the in-memory claude-compat shortcuts after the keybindings reload, not before" | com `keybindings.reload()` depois do `session.reload`: `order` vira `["session.reload","keybindings.reload"]` e `app.tools.expand` volta a `"ctrl+o"` (esperado `"alt+o"`) |
| test/modes/interactive/mode-actions/auth-prompt.test.ts "rejects an already aborted login without putting a prompt on screen" | `dialog.showPrompt` foi chamado (`not.toHaveBeenCalled` falha) |
| test/modes/interactive/mode-actions/chat-notices.test.ts "keeps terminal escape sequences of a session-file note out of the transcript" | a saida contem `]52` |
| test/modes/interactive/interactive-mode/status-and-notices/assistant-diagnostics.test.ts "keeps terminal escape sequences in a provider-reported reason..." | a saida contem `]52` e BEL |
| test/modes/interactive/mode-actions/commands-output.test.ts "/debug leaves the log readable by its owner only..." | `mode & 0o777` e `0o644` em vez de `0o600` |
| idem "/name shows a session name ... without its terminal escape sequences" | a saida contem `]52` |
| test/modes/interactive/mode-actions/status-lines.test.ts (4 testes: showError, showWarning, showStatus, showManagedToolStatus) | a saida contem `]52` |
| test/modes/interactive/mode-actions/trust-selector-command.test.ts "reports an unreadable trust store..." e "reports a failed save..." | `not.toThrow` falha (o erro escapa); no segundo, `showStatus` tambem seria chamado |
| test/modes/interactive/mode-ui/sanitize-display-text.test.ts | testes de contrato do sanitizador (OSC 52, CSI, controles, propriedade fast-check: nunca devolve caractere de controle) |
| test/modes/interactive/mode-ui/startup-info.test.ts "getShortPath" (`..hidden`) | devolve o caminho absoluto em vez de `..hidden/a.ts` |
| test/modes/interactive/external-editor.test.ts ("reports a prompt file the editor removed...", "editorFileArgument") | a promessa rejeita com ENOENT; sem `editorFileArgument` nao ha como citar o caminho |
| test/modes/interactive/interactive-mode/input/clipboard-paste-file-paths.test.ts (modo do temp file) | `mode & 0o077` diferente de 0 |

## Estrutura

- Antes: `mode-ui/helpers.ts` (nome catch-all, 353 linhas); `mode-ui/` com 7 arquivos diretos.
- Depois (contado por leitura do disco, nenhum scan rodado): raiz de `modes/interactive` 7 arquivos; `mode-ui/` 7 diretos + 6 subdiretorios coesos (2 a 4 arquivos cada); `mode-actions/` 7; nenhum arquivo acima de 800 linhas (maior: commands.ts, 742). Testes: `test/modes/interactive/` 7 diretos, `mode-actions/` 7, `mode-ui/` 2, `interactive-mode/.../status/` 6 (novo `interactive-mode-method.ts`), nenhum acima de 800 linhas (maior: status-and-autocomplete 705).

## Mapa de renomeações

Sem uso da ferramenta de mover: `helpers.ts` foi dividido por escrita (edicao propria, todos os importadores estao dentro do meu escopo).

- `mode-ui/helpers.ts` ->
  - `BuiltInHeader` -> `mode-ui/chrome-components/built-in-header.ts`; `ActiveEditor`/`isEmbeddedStatus`/`embeddedStatusColor` -> `chrome-components/editor-capabilities.ts`; `ExpandableText`/`isExpandable` -> `chrome-components/expandable-text.ts`; `HeldContainer` -> `chrome-components/held-container.ts`
  - `formatResumeCommand` -> `command-text/resume-command.ts`; `quoteIfNeeded` -> `command-text/shell-word.ts`
  - `isDeadTerminalError`/`formatCrashExtensionHint` -> `crash/crash-diagnostics.ts`
  - login: `provider-auth/{anthropic-subscription,login-guidance,login-provider-completion}.ts`
  - transcript: `transcript-items/{bash-truncation,compaction-types,reasoning-drops,render-items}.ts`
  - `InteractiveModeOptions` -> `mode-ui/interactive-mode-options.ts`; `ExtensionDialogComponent` -> `extension-dialogs.ts`; `ExtensionChangelogUpdate` -> `startup-info.ts`; `createFuzzyAutocompleteItems` -> privado em `input.ts`.
- Identificadores em portugues: nenhum restou nos meus caminhos. Os que aparecem sao chamadas a exports de `notices/` (`recarregando`, `recarregado`, `semPrefixo`, `confianca`, `compactada`, `retryInicio`, `retryFim`, `caixaNeutra`, `semSugestaoDeBug`) e de `resume-divider/` (`mostrarRetomada`), fora do meu escopo: ver Ripples. O alias de import `avisos` virou `notices`.

## Tipagem estrita

Nao medido (OWNER RULE: nenhum tsc rodado); numeros antes/depois ficam para o orquestrador. Corrigido por leitura, sem cast, `!`, `any` ou ts-ignore (ADR-0037), por tipo:

- `x?: T | undefined` (todo leitor trata undefined como ausente): `InteractiveMode.activeSelectorToken/activeSelectorDispose/onInputCallback/unsubscribe/autoCompactionEscapeHandler/retryEscapeHandler`, opcoes de `addMessageToChat` (`messageId`, `timestamp`), `scopeLabel` de formatScopeGroups, retorno de `readPackageJson`.
- `x?: T` mantido e espalhado condicionalmente na chamada (objeto espalhado/serializado/contrato publico): `status` de `AuthSelectorProvider`, `description` de `ExtensionSelectorComponent`, `timeout` das opcoes de dialogos, `operations` de `executeBash`, `customInstructions` de `navigateTree`, `withSession` de `switchSession` (`withSessionOption`), `images` de `session.prompt`, campos de `SlashCommand`, as quatro chaves de `navigateTree` vindas de extensao.
- `onExtensionShortcut`: `= () => false` (limpar com `undefined` nao e permitido pela propriedade opcional; um handler que nao reivindica nada e equivalente).
- noUncheckedIndexedAccess: iteracao por valor (`entries()`), `.at(-1)`, `findLast`, `findIndex`/`indexOf`, desestruturacao `[only] = list` com checagem, `firstProvider`; `getSessionFile()!` virou erro explicito.
- Testes: todos os `: any`/`as any` de `interactive-mode/status-and-notices/**` (77 usos em 5 arquivos) trocados por `interactiveModeMethod(name)` (`status/interactive-mode-method.ts`, `Reflect.get` no prototype) e por tipos inferidos; os fakes que se referenciam no proprio inicializador usam uma `const` auxiliar (`ui`) ou `Object.assign`.

## Testes

Nenhum executado. Baseline: ultimo verificado em progresso.md. Cobertura nao medida. Arquivos de teste novos: `mode-actions/{reload-command,auth-prompt,chat-notices,commands-output,status-lines,trust-selector-command}.test.ts`, `mode-ui/sanitize-display-text.test.ts`, mais casos novos em `external-editor`, `startup-info`, `assistant-diagnostics`, `clipboard-paste-file-paths`. Nenhum teste removido ou enfraquecido; a conversao de `any` manteve cada teste e cada assercao. Property test: `fast-check` resolve no pacote e o sanitizador ganhou propriedade.

## Achados herdados

| id | marca | veredito | evidencia |
|---|---|---|---|
| S06R1-1 | FIXED bd84331d0 | corrigido de fato | `selectors.ts` flushCompactionQueue: `consumed` por indice, `restoreQueue` so devolve o nao consumido e chama `session.clearQueue()`; coberto em `interactive-mode/runtime-events/compaction-events.test.ts` e `sessions/tree-navigation.test.ts` |
| S06R1-3 | FIXED f5cdf8387 | corrigido de fato | `events.ts` auto_retry_start so captura `retryEscapeHandler` quando `undefined`; `status-and-notices/retry-escape.test.ts` ("restores original Escape handler after consecutive auto_retry_start attempts") |
| S06R1-6 | FIXED d54842e06 | corrigido de fato | `session-selectors.ts` renameSession com `try/finally dispose`; o erro de gravacao e tratado no componente (`components/session-selectors/session-selector-rename-error.test.ts`, fora do meu escopo) |
| S06R0-7 | FIXED 1a5feb4f5 | corrigido de fato | `commands.ts` handleBashCommand: `finally` limpa `this.bashComponent` so se ainda for o proprio; `runtime-events/bash-concurrency.test.ts` |
| S06R2-6 | FIXED 1a5feb4f5 | obsoleto (moveu) | `bug-report.ts` vive agora em `modes/interactive/session-sharing/bug-report.ts`, fora dos meus caminhos |
| T01R17-5 | FIXED 9a0f2de87 | corrigido de fato | `interactive-mode/sessions/clone-command.test.ts` cobre sucesso, vazio, fork cancelado e fork rejeitado |

## Ripples fora do escopo

1. `scripts/fork/seams.txt:17` | `K10 | packages/tui/src/ packages/coding-agent/src/modes/interactive/mode-ui/helpers.ts | nycode: K10[[:space:]] | ...` | trocar `packages/coding-agent/src/modes/interactive/mode-ui/helpers.ts` por `packages/coding-agent/src/modes/interactive/mode-ui/chrome-components/built-in-header.ts` | o marcador `nycode: K10` do NO_COLOR mora agora em `built-in-header.ts`.
2. Identificadores em portugues exportados por `modes/interactive/notices/` (`recarregando`, `recarregado`, `semPrefixo`, `confianca`, `compactada`, `retryInicio`, `retryFim`, `caixaNeutra`, `semSugestaoDeBug`) e `modes/interactive/resume-divider/` (`mostrarRetomada`): renomear nos donos e depois nas chamadas de `mode-actions/{commands,lifecycle,chat,events,session-selectors}.ts`, `mode-ui/{extension-dialogs,resources}.ts` (meus arquivos: repontar no mesmo commit). Fora do meu escopo; `NYCODE_AVISOS` e variavel publica e fica.
3. Ripple da F2-7 aplicado em `mode-actions/commands.ts` `handleArminSaysHi` (`playArmin3d(this.renderer, () => {...})`): feito, nao pendente.

## Linhas de CHANGELOG (packages/coding-agent/CHANGELOG.md, `## [Unreleased]`, ### Fixed)

- Terminal escape sequences from providers, extensions, session files and file names no longer reach the TUI in error, warning, status, session-info, shortcut-list and resource rows.
- `/trust` no longer crashes the TUI when the trust store cannot be read or written, and no longer reports a decision it did not save.
- `/debug` writes its log owner-only, also over an older log; pasted clipboard images are saved owner-only.
- A login already cancelled no longer shows its API key or code prompt.
- External editor: a prompt file the editor removed is reported as a failed edit; temp paths with spaces work on Windows.

## Candidatos a teste de propriedade

Nenhum alem do sanitizador, ja coberto.

## O que não foi feito e por quê

- Nenhum teste, tsc, biome de verificacao final, estrutura ou cobertura foi rodado (OWNER RULE); `biome check --write` rodou so como formatador nos arquivos tocados (limpo no fim).
- Contagem de erros estritos antes/depois e cobertura: nao medidas.
- `Model<any>` mantido (justificado em Achados). `lifecycle.ts`, `resources.ts` e `startup-info.ts` foram revistos na retomada anterior; nesta retomada nao foram relidos linha a linha.
- Os renomes de identificadores portugueses de `notices/` e `resume-divider/` dependem dos donos desses diretorios.

## Nota do orquestrador para a retomada (2026-12-03 06:40Z)

- A F2-7 (components) foi feita e depende de dois pontos seus: `input-area/footer.ts` e `messages/assistant-message.ts`
  importam `mode-ui/display-text/sanitize-display-text.ts` (que você criou): mantenha o caminho e os nomes exportados.
- Ripple da F2-7 em `mode-actions/commands.ts` (seu caminho), `handleArminSaysHi` (~linha 615): trocar
  `if (playArmin3d(this.renderer)) return;` seguido das três linhas do Armin inline por
  `playArmin3d(this.renderer, () => {` + as mesmas três linhas + `});` (U03-F27-003: `playArmin3d` recebe o fallback
  inline e o chama quando carregar ou iniciar a sobreposição falha). Aplique e registre no seu relatório.
