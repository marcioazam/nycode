# Relatorio de revisao — Lane EXT27 (`packages/coding-agent/{src,test}/extensions/{accounts,apply-patch,claude-rules,code-blocks,cross-session,plan-gate,process-tree,sheet-dialogs,status-line,tool-search,workflows}`)

- **Unidade / celula**: U02-EXT27
- **Branch / base**: `epic/codebase-review-2026-12-01` (base HEAD `5a86ddd7f`, `./test.sh` verde em `a0883ea11`)
- **Worktree**: `~/source/nycode-epic-codebase-review`
- **Regra do dono**: escrita de codigo e testes apenas; nenhuma execucao de `vitest`, `tsc`, `npm run check`, `npm run build`, `./test.sh`, cobertura ou `structure.py` durante a lane. Validacao de formatacao/lint feita exclusivamente com `~/source/nycode-epic-codebase-review/node_modules/.bin/biome check --write` nos arquivos modificados/criados da lane.

## Inventario

63 arquivos base lidos integralmente + 10 novos arquivos de teste de endurecimento (`hardening.test.ts`), totalizando 73 arquivos (13.750 linhas).

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| `src/extensions/accounts/alias.ts` | 256 | sim | U02-EXT27-004, U02-EXT27-005 |
| `src/extensions/accounts/commands.ts` | 335 | sim | U02-EXT27-007 |
| `src/extensions/accounts/config.ts` | 150 | sim | U02-EXT27-001, U02-EXT27-002 |
| `src/extensions/accounts/index.ts` | 9 | sim | — |
| `src/extensions/accounts/pool.ts` | 309 | sim | U02-EXT27-006 |
| `src/extensions/accounts/state.ts` | 160 | sim | U02-EXT27-001, U02-EXT27-002, U02-EXT27-003 |
| `src/extensions/apply-patch/apply.ts` | 138 | sim | U02-EXT27-009 |
| `src/extensions/apply-patch/hunks.ts` | 118 | sim | — |
| `src/extensions/apply-patch/index.ts` | 57 | sim | — |
| `src/extensions/apply-patch/tool.ts` | 103 | sim | U02-EXT27-008 |
| `src/extensions/claude-rules/index.ts` | 609 | sim | U02-EXT27-011 |
| `src/extensions/claude-rules/omit-claude-md.ts` | 62 | sim | U02-EXT27-010 |
| `src/extensions/code-blocks/blocks.ts` | 259 | sim | U02-EXT27-012, U02-EXT27-013 |
| `src/extensions/code-blocks/index.ts` | 352 | sim | U02-EXT27-015 |
| `src/extensions/code-blocks/languages.ts` | 9 | sim | — (gerado) |
| `src/extensions/code-blocks/syntax.ts` | 308 | sim | U02-EXT27-014 |
| `src/extensions/cross-session/index.ts` | 273 | sim | U02-EXT27-020, U02-EXT27-021 |
| `src/extensions/cross-session/protocol.ts` | 129 | sim | — |
| `src/extensions/cross-session/server.ts` | 506 | sim | U02-EXT27-016, U02-EXT27-017, U02-EXT27-018, U02-EXT27-019 |
| `src/extensions/cross-session/socket-dir.ts` | 123 | sim | — |
| `src/extensions/plan-gate/index.ts` | 417 | sim | U02-EXT27-022, U02-EXT27-023 |
| `src/extensions/process-tree/index.ts` | 73 | sim | U02-EXT27-026 |
| `src/extensions/process-tree/tree.ts` | 77 | sim | U02-EXT27-024, U02-EXT27-025 |
| `src/extensions/sheet-dialogs/confirm.ts` | 298 | sim | U02-EXT27-028, U02-EXT27-029 |
| `src/extensions/sheet-dialogs/index.ts` | 16 | sim | U02-EXT27-031 |
| `src/extensions/sheet-dialogs/info.ts` | 209 | sim | U02-EXT27-031 |
| `src/extensions/sheet-dialogs/overview-panel.ts` | 149 | sim | U02-EXT27-030, U02-EXT27-031 |
| `src/extensions/sheet-dialogs/sheet.ts` | 193 | sim | U02-EXT27-027, U02-EXT27-031 |
| `src/extensions/status-line/config.ts` | 64 | sim | U02-EXT27-032 |
| `src/extensions/status-line/index.ts` | 700 | sim | U02-EXT27-034, U02-EXT27-035 |
| `src/extensions/status-line/rate-limits.ts` | 85 | sim | U02-EXT27-033 |
| `src/extensions/status-line/rows.ts` | 72 | sim | U02-EXT27-032 |
| `src/extensions/tool-search/index.ts` | 18 | sim | — |
| `src/extensions/tool-search/tool.ts` | 486 | sim | U02-EXT27-036, U02-EXT27-037 |
| `src/extensions/workflows/index.ts` | 247 | sim | U02-EXT27-038, U02-EXT27-039 |
| `src/extensions/workflows/journal.ts` | 290 | sim | U02-EXT27-040, U02-EXT27-041 |
| `src/extensions/workflows/runner.ts` | 586 | sim | U02-EXT27-043, U02-EXT27-044, U02-EXT27-045 |
| `src/extensions/workflows/stagger.ts` | 132 | sim | U02-EXT27-042 |
| `test/extensions/accounts/hardening.test.ts` | 181 | novo | — |
| `test/extensions/apply-patch/apply-patch.test.ts` | 235 | sim | U02-EXT27-009 |
| `test/extensions/apply-patch/hardening.test.ts` | 61 | novo | — |
| `test/extensions/apply-patch/hooks.test.ts` | 113 | sim | — |
| `test/extensions/apply-patch/tool-swap.test.ts` | 129 | sim | — |
| `test/extensions/claude-rules/context-files.test.ts` | 149 | sim | — |
| `test/extensions/claude-rules/hardening.test.ts` | 40 | novo | — |
| `test/extensions/claude-rules/rearm-after-compaction.test.ts` | 115 | sim | — |
| `test/extensions/claude-rules/resources-env.test.ts` | 54 | sim | — |
| `test/extensions/claude-rules/rules-notice.test.ts` | 57 | sim | — |
| `test/extensions/code-blocks/blocks.test.ts` | 215 | sim | U02-EXT27-015 |
| `test/extensions/code-blocks/hardening.test.ts` | 81 | novo | — |
| `test/extensions/code-blocks/index.test.ts` | 127 | sim | — |
| `test/extensions/code-blocks/mermaid.test.ts` | 114 | sim | — |
| `test/extensions/code-blocks/syntax.test.ts` | 255 | sim | U02-EXT27-015 |
| `test/extensions/cross-session/hardening.test.ts` | 176 | novo | — |
| `test/extensions/cross-session/security-and-uds.test.ts` | 231 | sim | U02-EXT27-019 |
| `test/extensions/plan-gate/bash-mutation.test.ts` | 100 | sim | — |
| `test/extensions/plan-gate/index.test.ts` | 448 | sim | U02-EXT27-023 |
| `test/extensions/process-tree/hardening.test.ts` | 108 | novo | — |
| `test/extensions/process-tree/tree.test.ts` | 91 | sim | — |
| `test/extensions/sheet-dialogs/confirm.test.ts` | 124 | sim | U02-EXT27-031 |
| `test/extensions/sheet-dialogs/hardening.test.ts` | 147 | novo | — |
| `test/extensions/sheet-dialogs/info.test.ts` | 186 | sim | U02-EXT27-031 |
| `test/extensions/sheet-dialogs/overview-panel.test.ts` | 100 | sim | U02-EXT27-031 |
| `test/extensions/sheet-dialogs/sheet.test.ts` | 125 | sim | U02-EXT27-031 |
| `test/extensions/status-line/default-config.test.ts` | 42 | sim | — |
| `test/extensions/status-line/fallback.test.ts` | 139 | sim | — |
| `test/extensions/status-line/hardening.test.ts` | 94 | novo | — |
| `test/extensions/status-line/provider.test.ts` | 320 | sim | U02-EXT27-035 |
| `test/extensions/status-line/statusline-multiline.test.ts` | 129 | sim | — |
| `test/extensions/tool-search/hardening.test.ts` | 72 | novo | — |
| `test/extensions/tool-search/tool-search.test.ts` | 413 | sim | U02-EXT27-037 |
| `test/extensions/workflows/hardening.test.ts` | 156 | novo | — |
| `test/extensions/workflows/workflow-runner.test.ts` | 246 | sim | U02-EXT27-045 |

## Achados

| ID | Severidade | Arquivo:linha | Evidencia | Correcao | Status |
| --- | --- | --- | --- | --- | --- |
| U02-EXT27-001 | alto | `src/extensions/accounts/config.ts:23-135`, `src/extensions/accounts/state.ts:19-105` | Chaves de prototipo (`__proto__`, `constructor`, `prototype`) em `auth.json` (`$meta`, `labels`, `pools`) ou `multi-accounts-state.json` podiam poluir/ler propriedades herdadas em objetos literais. | Bloqueadas chaves de prototipo via `FORBIDDEN_KEYS` na leitura/escrita de `config.ts` e `state.ts`. | corrigido |
| U02-EXT27-002 | alto | `src/extensions/accounts/config.ts:110-142`, `src/extensions/accounts/state.ts:80-120` | Escritas em `auth.json` e `multi-accounts-state.json` usavam `writeFileSync` direto ou tmp proprio sem centralizacao/verificacao de symlink no arquivo de lock. | Migrado para `atomicWriteFileSync(..., { mode: 0o600 })` de `_shared/util/atomic-write.ts` e adicionada checagem `lstatSync` contra symlink no lock de `state.ts`. | corrigido |
| U02-EXT27-003 | medio | `src/extensions/accounts/state.ts:55-95` | `resetAt` lia cabecalhos HTTP com case sensivel e aceitava horarios UTC fora de faixa (`hour >= 24`, `minute >= 60`). | Normalizacao case-insensitive de cabecalhos e validacao estrita `hour < 24 && minute < 60`. | corrigido |
| U02-EXT27-004 | alto | `src/extensions/accounts/alias.ts:107-127` | `relay()` nao tratava rejeicao assincrona do iterador nem vinculava `void`, podendo gerar `unhandledRejection` e travar consumidores de `out`. | Adicionado `try/catch` com propagacao via `out.end(...)` e `void (async () => ...)()`. | corrigido |
| U02-EXT27-005 | medio | `src/extensions/accounts/alias.ts:60-210` | 4 assercoes non-null (`!`) e propriedades opcionais atribuidas diretamente sob `exactOptionalPropertyTypes`. | Removidos todos os `!` com narrowing explicito e usados spreads condicionais (ADR-0037). | corrigido |
| U02-EXT27-006 | alto | `src/extensions/accounts/pool.ts:95-270` | `pool.ts` nao verificava `options?.signal?.aborted` antes de tentar proximas contas, abandonava `inner.result()` sem `.catch(() => {})` (risco de `unhandledRejection`) e tinha 5 `!` + spreads nao-estritos. | Adicionada guarda de aborto, `.catch(() => {})` no stream abandonado, remocao dos 5 `!` e spreads condicionais. | corrigido |
| U02-EXT27-007 | medio | `src/extensions/accounts/commands.ts:55-290` | Notificacoes pendentes interpolavam texto sem sanitizar escapes de terminal e havia 3 `!`. | Aplicado `sanitizarTextoPlano` nas notificacoes e removidos os 3 `!`. | corrigido |
| U02-EXT27-008 | medio | `src/extensions/apply-patch/tool.ts:45-95` | Execucao do patch nao checava `signal?.aborted` antes de confirmar escritas em disco. | Adicionadas checagens de `signal?.aborted` antes da gravacao/commit. | corrigido |
| U02-EXT27-009 | baixo | `src/extensions/apply-patch/apply.ts:115-135`, `test/extensions/apply-patch/apply-patch.test.ts:1-25` | `catch {}` silencioso no rollback sem justificativa e `await import("node:fs")` inline no teste (violando regra de imports top-level). | Comentado motivo do rollback best-effort em `apply.ts` e movido `node:fs` para import top-level em `apply-patch.test.ts`. | corrigido |
| U02-EXT27-010 | medio | `src/extensions/claude-rules/omit-claude-md.ts:20-55` | `readFileSync` sem `try/catch` falhava toda a resolucao se um arquivo desaparecesse/fosse ilegivel e ordem de diretorios nao era deterministica. | Envolvido `readFileSync` em `try/catch` e ordenada a lista de entradas. | corrigido |
| U02-EXT27-011 | medio | `src/extensions/claude-rules/index.ts:80-590` | 6 incompatibilidades sob `tsc-strict` (`joinFlowSequence`, `parsePaths`, `parseFrontmatter`, `options.appendSystemPrompt = undefined`, `theme.bold!`). | Corrigidos indices com narrowing, substituido por `delete options.appendSystemPrompt` e removido `theme.bold!`. | corrigido |
| U02-EXT27-012 | alto | `src/extensions/code-blocks/blocks.ts:25-120` | `CATALOG.tags[t]` retornava metodos de `Object.prototype` (ex. `"toString"`), gerando crash em runtime; `parseBgAnsi` aceitava RGB > 255; largura `< 2` podia gerar `repeat` negativo. | Guardado com `Object.hasOwn(CATALOG.tags, t)`, validado RGB `<= 255` e feito clamp de largura minima. | corrigido |
| U02-EXT27-013 | medio | `src/extensions/code-blocks/blocks.ts:130-245` | Erros de tipagem estrita em `mix`, `contrast`, `detectLang` e spread de cor sob `exactOptionalPropertyTypes`. | Corrigido narrowing e spreads condicionais sem `as`/`!`. | corrigido |
| U02-EXT27-014 | alto | `src/extensions/code-blocks/syntax.ts:70-290` | `p.byClass[cls]` sem `Object.hasOwn` colidia com propriedades de `Object.prototype`; retorno `Style` violava `exactOptionalPropertyTypes` e havia acessos indexados nao verificados. | Adicionado `Object.hasOwn(p.byClass, cls)`, spreads condicionais em `Style` e narrowing em indices. | corrigido |
| U02-EXT27-015 | medio | `src/extensions/code-blocks/index.ts:45-330`, `test/extensions/code-blocks/{blocks,syntax}.test.ts` | `wlCopy` nao tratava erro em `stdin` nem timeout (podia travar/gerar EPIPE nao tratado); `any` e `!` em testes e comparacao solta de mermaid. | Adicionado handler `stdin.on("error")`, timeout 3s com `unref?.()`, checagem estrita `lang.name === "mermaid"` e removidos `any`/`!` nos testes. | corrigido |
| U02-EXT27-016 | critico | `src/extensions/cross-session/server.ts:70-260` | Buffer UDS sem limite maximo no servidor e cliente permitia OOM por frame arbitrario sem newline; conexoes nao anexavam handler `socket.on("error")`. | Aplicado limite `MAX_FRAME_BYTES` (1 MiB) com encerramento imediato da conexao/rejeicao no cliente e adicionado `socket.on("error")`. | corrigido |
| U02-EXT27-017 | alto | `src/extensions/cross-session/server.ts:120-210` | `start()` e `writeMetadata()` nao verificavam symlink pendente (`lstatSync`) nem usavam escrita atomica `0o600`; `listActiveAgents` nao validava confinamento do socket no diretorio esperado, extensao `.sock`, tipo socket e `uid`. | Adicionadas checagens `lstatSync`, migrado metadata para `atomicWriteFileSync(..., { mode: 0o600 })` e validado confinamento + `isSocket()` + `uid === expectedUid` em `listActiveAgents`. | corrigido |
| U02-EXT27-018 | medio | `src/extensions/cross-session/server.ts:270-440` | `sendFrameAndAwaitAck`, `sendCrossSessionMessage` e `subscribeUntilIdle` nao propagavam `AbortSignal` nem validavam `Number.isFinite` em `timeoutMs`/`maxWaitMs`. | Propagado `AbortSignal` (limpando timers/sockets no aborto) e validados limites com `Number.isFinite`. | corrigido |
| U02-EXT27-019 | medio | `src/extensions/cross-session/server.ts:320-480`, `test/extensions/cross-session/security-and-uds.test.ts` | `ack!`, `!` em testes e propriedades opcionais sob `exactOptionalPropertyTypes`. | Removidos todos os `!` e aplicados spreads condicionais. | corrigido |
| U02-EXT27-020 | alto | `src/extensions/cross-session/index.ts:80-170` | Mensagens cross-session podiam fechar a tag delimitadora `</cross-session-message>` no prompt (prompt-fence breakout) e injetar sequencias ANSI/OSC na UI. | Escapado `</cross-session-message` no delimitador de prompt e aplicado `sanitizarTextoPlano` nos textos exibidos. | corrigido |
| U02-EXT27-021 | medio | `src/extensions/cross-session/index.ts:175-260` | `ctx.ui.confirm(...)` sem `.catch` podia causar rejeicao nao tratada; `send_message` nao repassava `signal`. | Encadeado `.catch` seguro e repassado `signal` para envio/espera. | corrigido |
| U02-EXT27-022 | alto | `src/extensions/plan-gate/index.ts:60-210` | Deteccao de edicao ignorava ferramentas `"apply_patch"` e `"notebook_edit"`, permitindo contornar o gate de plano; `b.id`/`toolCallId` podiam casar com strings vazias; `getBranch()` era chamado multiplas vezes e `ts` nao checava `Number.isFinite`. | Incluidos `"apply_patch"` e `"notebook_edit"`, exigido ID nao-vazio, cacheada chamada unica a `getBranch()`, validado `Number.isFinite(ts)` e corrigido comentario de caminho obsoleto. | corrigido |
| U02-EXT27-023 | medio | `src/extensions/plan-gate/index.ts`, `test/extensions/plan-gate/index.test.ts` | 5 `any` explicitos e ~20 acessos indexados nao verificados em `index.ts`; 3 `any` e 8 erros `TS2379` em `msg()` do teste. | Removidos todos os `any`, aplicado narrowing e spread condicional em `msg()`. | corrigido |
| U02-EXT27-024 | alto | `src/extensions/process-tree/tree.ts:15-55` | `sessionTree` nao tinha guarda contra ciclos em PPID (loop infinito/stack overflow em `/proc` adversario/mutante) e `readProc` nao validava formato malformado de `/proc/<pid>/stat` (nomes com parenteses ou campos faltantes). | Adicionado conjunto `visited` contra ciclos e validacao estrita do parse de `/proc/<pid>/stat`. | corrigido |
| U02-EXT27-025 | medio | `src/extensions/process-tree/tree.ts:56-77` | `formatTree` nao sanitizava nomes de processos/cmdline contra sequencias de controle de terminal nem protegia `cap` contra larguras invalidas. | Aplicado `sanitizarTextoPlano` e clamp de largura minima em `formatTree`. | corrigido |
| U02-EXT27-026 | medio | `src/extensions/process-tree/index.ts:20-65` | Segunda varredura de `/proc` entre descoberta e exibicao introduzia TOCTOU. | Extraida subarvore a partir de um unico snapshot de processos. | corrigido |
| U02-EXT27-027 | medio | `src/extensions/sheet-dialogs/sheet.ts:118-128` | Checagens hardcoded `matchesKey(data, "escape"\|"ctrl+c"\|"up"\|"down"\|"enter")`violam regra de keybindings configuraveis (`AGENTS.md`). | Substituidas por `getKeybindings().matches(data, "tui.select.*")`. | corrigido |
| U02-EXT27-028 | alto | `src/extensions/sheet-dialogs/confirm.ts:39-100` | `CATALOG[title]` sem `Object.hasOwn` retornava funcoes de `Object.prototype` (ex. `"toString"`); `CartaoConfirmar` nao sanitizava `labels` e deixava payloads OSC intactos em `this.message`. | Guardado `CATALOG` com `Object.hasOwn` e sanitizados `labels` e `message` com `sanitizarTextoPlano`. | corrigido |
| U02-EXT27-029 | medio | `src/extensions/sheet-dialogs/confirm.ts:160,245` | Tupla de bordas sem `as const` falhava `noUncheckedIndexedAccess`; timer de timeout de confirmacao nao chamava `unref?.()` nem checava `Number.isFinite`. | Adicionado `as const`, guarda `Number.isFinite(opts.timeout)` e `timer.unref?.()`. | corrigido |
| U02-EXT27-030 | alto | `src/extensions/sheet-dialogs/overview-panel.ts:28-98` | `bypassOn()` duplicado lia apenas env var, ignorando bloqueio por politica gerenciada ou flag CLI (`--restricted`), exibindo estado de bypass incorreto; `model`, `thinking` e `project` nao eram sanitizados. | Substituido por `isBypassOn()` centralizado de `core/permissions/bypass-state.ts` e aplicado `sanitizarTextoPlano`. | corrigido |
| U02-EXT27-031 | medio | `src/extensions/sheet-dialogs/{sheet,confirm,info,overview-panel,index}.ts`, `test/extensions/sheet-dialogs/*.test.ts` | Multiplos `any` explicitos (`index.ts`, `confirm.ts`, `info.ts`, `overview-panel.ts` e testes), 17 `!` em `info.ts`, `lines[i]!` em `sheet.ts` e `ThemeLike` incompativel com `Theme` real sem cast. | Removidos todos os `any` e `!`, narrowed `SheetFgColor`/`SheetBgColor` para compatibilidade estrutural direta com `ExtensionAPI`/`ExtensionUIContext` (zero casts em `index.ts`) e aplicados spreads condicionais + widening ADR-0037 em `Line`/`SheetModel`. | corrigido |
| U02-EXT27-032 | alto | `src/extensions/status-line/config.ts:20-26`, `src/extensions/status-line/rows.ts:17,59` | `padding: Infinity` ou negativo gerava `RangeError` em `" ".repeat(padding)`; `refreshInterval: Infinity` gerava `TimeoutOverflowWarning` (loop de 1ms); `bridge!` em `rows.ts`. | Validado `Number.isFinite` e clamp (`padding` em `[0, 64]`, `refreshInterval` em `[1, 86400]`) em `config.ts` e `rows.ts`; removido `bridge!`. | corrigido |
| U02-EXT27-033 | medio | `src/extensions/status-line/rate-limits.ts:14-20` | `normalizeHeaders` gravava chaves arbitrarias sem filtrar `__proto__`/`constructor`/`prototype`. | Filtradas chaves bloqueadas antes da atribuicao em `normalizeHeaders`. | corrigido |
| U02-EXT27-034 | medio | `src/extensions/status-line/index.ts:438-687` | `retry-after` de resposta 429 ia direto para `ctx.ui.notify` sem sanitizacao; `session_shutdown` nao cancelava script em voo (`killInflight`) nem limpava `rerunQueued`; timers (`refreshTimer`, `debounceTimer`, `limite`) nao chamavam `unref?.()`. | Sanitizado `retry-after` com `sanitizarTextoPlano`, chamado `killInflight?.()` + reset de `rerunQueued` no shutdown e adicionado `.unref?.()` nos timers. | corrigido |
| U02-EXT27-035 | medio | `src/extensions/status-line/index.ts:677`, `test/extensions/status-line/provider.test.ts:228` | `sectionBridge.onPlanChange = undefined` falhava `exactOptionalPropertyTypes` (`TS2412`); `widgetFactory!` no teste. | Substituido por `delete sectionBridge.onPlanChange` e removida assercao `!` no teste. | corrigido |
| U02-EXT27-036 | alto | `src/extensions/tool-search/tool.ts:105-140,320-330` | `Bm25Ranker` produzia `0 / 0 = NaN` quando `k1 === 0` ou `b === 1` com `textLength === 0`; `schemaText` entrava em stack overflow se o objeto JS de schema contivesse ciclo direto (sem `$ref`). | Guardado denominador `count > 0 && count + norm > 0` e movida verificacao `seen.has(schema)` para a entrada de `schemaText` (passando `new Set()` vazio na raiz). | corrigido |
| U02-EXT27-037 | medio | `src/extensions/tool-search/tool.ts:194,228,474`, `test/extensions/tool-search/tool-search.test.ts:82` | Acessos indexados nao verificados (`segments[len-1]`, `sig`/`doc`, `split()[0]`, `rank()[0]`) sob `noUncheckedIndexedAccess`. | Adicionados fallbacks/guards explicitos sem `!`. | corrigido |
| U02-EXT27-038 | alto | `src/extensions/workflows/index.ts:141-150` | Matching `w.filePath.endsWith(params.file!)` aceitava sufixos arbitrarios como `".js"` (escolhendo arquivo imprevisto) e `fs.readFileSync` sem `try/catch` explodia sem retorno estruturado. | Trocado para correspondencia exata (`name`, `basename` ou caminho relativo normalizado), removido `!` e adicionado `try/catch` com resposta de erro limpa. | corrigido |
| U02-EXT27-039 | medio | `src/extensions/workflows/index.ts:161-220` | Propriedades opcionais passadas diretamente para `runDeterministicWorkflow` violavam `exactOptionalPropertyTypes`; `/workflow` notificava `workflowId`/`name`/`filePath` sem sanitizacao. | Aplicados spreads condicionais e `sanitizarTextoPlano` nas notificacoes. | corrigido |
| U02-EXT27-040 | alto | `src/extensions/workflows/journal.ts:47-105` | `canonicalJson` estourava pilha em referencias circulares; `loadExisting` falhava integralmente em linha final truncada por crash (sem `\n`) e fazia `JSON.parse(...) as WorkflowJournalEntry` sem validar formato na fronteira de confianca. | Adicionada deteccao de ciclo (`seen: Set<object>`) lancando `TypeError`, validador estrutural `isValidJournalEntry` (incl. `Number.isFinite`) e tolerancia a linha final truncada sem `\n`. | corrigido |
| U02-EXT27-041 | alto | `src/extensions/workflows/journal.ts:63-70,168-174` | `workflowJournalPath` nao conferia confinamento do caminho resolvido dentro de `<agentDir>/workflows`; `append()` nao recusava symlink antes de anexar e aplicar `chmod 0o600`. | Adicionada verificacao `path.dirname(candidate) === baseDir` e recusa de symlink via `lstatSync` em `append()`. | corrigido |
| U02-EXT27-042 | medio | `src/extensions/workflows/stagger.ts:42-85` | `PrefixCacheStagger(NaN)` propagava `NaN` para `setTimeout`; `let resolveGate!: () => void` usava assercao de atribuicao definitiva `!`. | Fallback para `DEFAULT_PREFIX_STAGGER_MS` quando `!Number.isFinite(staggerMs)` e substituicao por `(() => void) \| undefined` com `resolveGate?.()`. | corrigido |
| U02-EXT27-043 | alto | `src/extensions/workflows/runner.ts:114-212` | `Semaphore.acquire()` nao aceitava `AbortSignal` (workers na fila ficavam pendurados no aborto); `parallel(..., { maxConcurrency: NaN })` calculava `count = NaN` e executava 0 workers; `defaultAbortableWait` nao validava `Number.isFinite`/clamp nem chamava `unref?.()`; `phase()` usava `pop()` cego em vez de `lastIndexOf`. | Adicionado suporte a `AbortSignal` em `Semaphore.acquire`, validado `Number.isFinite(options.maxConcurrency)`, protegido `defaultAbortableWait` e corrigido `phase()` com `lastIndexOf`. | corrigido |
| U02-EXT27-044 | alto | `src/extensions/workflows/runner.ts:252-470` | Listener de aborto em `options.signal` vazava quando o workflow terminava antes do aborto; `handleHostCall` nao tinha `try/catch` externo (erro de I/O no journal ou arg circular travava QuickJS permanentemente) e fazia cast cego em `call.args`. | Removido listener `onParentAbort` no `finally`, envolvido `handleHostCall` em `try/catch` entregando erro ao sandbox e adicionado parser de fronteira `parseAgentCallPayload`. | corrigido |
| U02-EXT27-045 | medio | `src/extensions/workflows/runner.ts:268,519`, `test/extensions/workflows/workflow-runner.test.ts:127` | `timeoutMs` e `error.name` violavam `exactOptionalPropertyTypes`; `let releaseLeaderStream!` no teste. | Aplicados spreads condicionais em `runner.ts` e removido `!` em `workflow-runner.test.ts`. | corrigido |

## TDD

Como a execucao de `vitest` esta suspensa durante a lane pela regra do dono (2026-12-02), cada teste abaixo registra a falha esperada sem a correcao e o comportamento validado com a correcao.

| Achado(s) | Arquivo de teste | Caso de teste | Falha esperada sem a correcao |
| --- | --- | --- | --- |
| U02-EXT27-001, U02-EXT27-002 | `test/extensions/accounts/hardening.test.ts` | `ignores prototype keys in config and state`, `refuses symlink lock` | Poluicao/leitura de `__proto__`/`constructor` ou sobrescrita atraves de symlink no lock. |
| U02-EXT27-003 | `test/extensions/accounts/hardening.test.ts` | `resetAt handles case-insensitive headers and rejects invalid UTC hours/minutes`, `property: resetAt` | Cabecalho `Retry-After` ignorado ou horario `25:99 UTC` aceito gerando timestamp invalido. |
| U02-EXT27-004, U02-EXT27-006 | `test/extensions/accounts/hardening.test.ts` | `relay surfaces iterator errors without unhandledRejection`, `pool respects pre-aborted signal` | `unhandledRejection` ao falhar stream ou tentativa extra de conta mesmo com `signal.aborted === true`. |
| U02-EXT27-008, U02-EXT27-009 | `test/extensions/apply-patch/hardening.test.ts` | `aborts before committing patch`, `property: applyChunks preserves line integrity` | Arquivo alterado em disco mesmo com `signal.aborted === true`. |
| U02-EXT27-010, U02-EXT27-011 | `test/extensions/claude-rules/hardening.test.ts` | `skips unreadable CLAUDE.md gracefully`, `property: parseFrontmatter` | Excecao `EACCES`/`ENOENT` abortando resolucao ou crash em frontmatter malformado. |
| U02-EXT27-012, U02-EXT27-014 | `test/extensions/code-blocks/hardening.test.ts` | `ignores Object.prototype tags and classes`, `clamps tiny widths`, `property: resolveLang/detectLang/renderCodeBlock` | `TypeError` em `CATALOG.tags["toString"]` ou `byClass["constructor"]`, ou `RangeError` em `repeat(-1)`. |
| U02-EXT27-016, U02-EXT27-017, U02-EXT27-018, U02-EXT27-020 | `test/extensions/cross-session/hardening.test.ts` | `rejects oversized UDS frames`, `ignores symlink/non-socket entries in listActiveAgents`, `escapes prompt fence`, `property: encodeFrame/parseFrame` | Crescimento ilimitado de buffer UDS, aceitacao de symlink em `listActiveAgents` ou fechamento prematuro de `</cross-session-message>`. |
| U02-EXT27-022 | `test/extensions/plan-gate/index.test.ts` | casos para `apply_patch` e `notebook_edit` + IDs vazios | `apply_patch`/`notebook_edit` ignorados pelo gate de plano ou match falso por `id === ""`. |
| U02-EXT27-024, U02-EXT27-025 | `test/extensions/process-tree/hardening.test.ts` | `breaks PPID cycles`, `handles malformed /proc stat`, `sanitizes ANSI in formatTree`, `property: sessionTree/formatTree` | Stack overflow/loop infinito em ciclo PPID ou escapes ANSI/OSC vazando na arvore. |
| U02-EXT27-027, U02-EXT27-028, U02-EXT27-030 | `test/extensions/sheet-dialogs/hardening.test.ts` | `labelsFor ignores Object.prototype keys`, `CartaoConfirmar strips OSC and CSI`, `painelModel sanitizes escapes`, `registerPainel respects CLI bypass disable policy`, `property: parseInfo/labelsFor/compact` | `labelsFor("toString")` retornando funcao; sequencia `\x1b]52` presente na saida; `/painel` exibindo `bypass ligado` apesar de `--restricted`. |
| U02-EXT27-032, U02-EXT27-033 | `test/extensions/status-line/hardening.test.ts` | `clamps and rejects non-finite padding and refreshInterval`, `statusRows handles negative/NaN/Infinity padding`, `normalizeHeaders ignores prototype keys`, `property: parseRateLimits/liveRateLimits/statusRows/renderStatusRows` | `RangeError: Invalid count value` em `" ".repeat(Infinity)` ou `TimeoutOverflowWarning` com `refreshInterval: Infinity`. |
| U02-EXT27-036 | `test/extensions/tool-search/hardening.test.ts` | `Bm25Ranker avoids NaN when k1=0 or b=1`, `createToolSearchDocument handles circular JS schema objects`, `property: tokenize and Bm25Ranker invariants` | `score === NaN` em `k1: 0`/`b: 1` ou `RangeError: Maximum call stack size exceeded` em schema ciclico. |
| U02-EXT27-038, U02-EXT27-040, U02-EXT27-041, U02-EXT27-042, U02-EXT27-043 | `test/extensions/workflows/hardening.test.ts` | `canonicalJson rejects circular references`, `WorkflowJournal recovers from truncated trailing line and refuses symlink appends`, `PrefixCacheStagger falls back on NaN`, `parallel() with NaN maxConcurrency runs all items`, `workflow tool file lookup rejects '.js'`, `property: canonicalJson and workflowJournalPath` | Stack overflow em `canonicalJson`, `SyntaxError` em linha truncada de crash, escrita em symlink, 0 workers em `parallel` com `NaN`, ou match indevido de `file: ".js"`. |

## Estrutura

- **Antes**: 0 arquivos > 800 linhas; 0 diretorios > 7 arquivos diretos; 0 nomes catch-all (`utils`/`helpers`/`misc`).
- **Depois**: 0 arquivos > 800 linhas (maior arquivo: `src/extensions/status-line/index.ts` com 700 linhas); 0 diretorios > 7 arquivos diretos (maximo: 6 arquivos em `src/extensions/accounts`); 0 nomes catch-all.

## Mapa de renomeacoes

Nenhuma renomeacao ou movimentacao de arquivos foi necessaria.

## Tipagem estrita (ADR-0037)

- **Contagem de erros `tsc`**: nao medida (OWNER RULE — proibido rodar `tsc`).
- **Invariantes verificados estaticamente (`rg`)**: 0 `: any` / `as any` / `<any>`, 0 `!` non-null assertions, 0 `@ts-ignore` / `@ts-expect-error`, 0 `await import()` inline, 0 imports relativos `.js`, 0 `matchesKey()` hardcoded em toda a lane EXT27 (`src/` e `test/`).
- **Decisoes ADR-0037 por arquivo**:
  - **Spreads condicionais** (onde presenca de chave importa): `accounts/alias.ts`, `accounts/pool.ts`, `code-blocks/blocks.ts`, `code-blocks/syntax.ts`, `cross-session/server.ts`, `plan-gate/index.test.ts` (`msg()`), `sheet-dialogs/overview-panel.ts` (`PainelData`), `workflows/index.ts` (`runDeterministicWorkflow`), `workflows/runner.ts` (`sandbox.start`, `parseAgentCallPayload`, `error.name`).
  - **`delete` em vez de `= undefined`**: `claude-rules/index.ts` (`delete options.appendSystemPrompt`), `status-line/index.ts` (`delete sectionBridge.onPlanChange`).
  - **Alargamento para `| undefined`** (justificado pois todos os leitores tratam `undefined` como ausente e `test/extensions/sheet-dialogs/info.test.ts:92,94` asserta `{ kind: "row", ..., right: undefined }` com `assert.deepEqual`): `Line` (`right?: string | undefined; value?: string | undefined`) e `SheetModel` (`right?: string | undefined`) em `src/extensions/sheet-dialogs/sheet.ts`.
  - **Tipagem estrutural sem casts**: `SheetFgColor`/`SheetBgColor` em `sheet-dialogs/sheet.ts` tornam `Theme` real e mocks de teste ambos atribuiveis a `ThemeLike`, eliminando qualquer cast em `sheet-dialogs/index.ts`.

## Testes

- **Execucao `vitest`**: nao executada (OWNER RULE — proibido rodar `vitest`).
- **Validacao `biome`**: executado `~/source/nycode-epic-codebase-review/node_modules/.bin/biome check --write` nos 53 arquivos modificados/criados da lane — **exit 0, 0 erros, 0 warnings, 0 infos**.
- **Novos arquivos de teste (10 arquivos, todos com testes de propriedade `fast-check`)**:
  - `test/extensions/accounts/hardening.test.ts`
  - `test/extensions/apply-patch/hardening.test.ts`
  - `test/extensions/claude-rules/hardening.test.ts`
  - `test/extensions/code-blocks/hardening.test.ts`
  - `test/extensions/cross-session/hardening.test.ts`
  - `test/extensions/process-tree/hardening.test.ts`
  - `test/extensions/sheet-dialogs/hardening.test.ts`
  - `test/extensions/status-line/hardening.test.ts`
  - `test/extensions/tool-search/hardening.test.ts`
  - `test/extensions/workflows/hardening.test.ts`
- **Arquivos de teste existentes endurecidos (11 arquivos)**: `apply-patch.test.ts`, `blocks.test.ts`, `syntax.test.ts`, `security-and-uds.test.ts`, `plan-gate/index.test.ts`, `confirm.test.ts`, `info.test.ts`, `overview-panel.test.ts`, `sheet.test.ts`, `provider.test.ts`, `tool-search.test.ts`, `workflow-runner.test.ts` (12 no total).

## Achados herdados

Revalidacao contra `docs/audits/plano-remediacao-2026-11-27.md`:

- **S02R1-15** (`src/extensions/plan-gate/index.ts`): **corrigido de fato** — `sanitizarTextoPlano` aplicado em `gapsOf` e `gateComponent`, coberto em `test/extensions/plan-gate/index.test.ts:319-346`.
- **S02R1-11** (`src/extensions/code-blocks/blocks.ts`): **corrigido de fato** — `blockId` usa SHA-256 base64url, coberto em `test/extensions/code-blocks/blocks.test.ts:186-207`.
- **S02R1-8** (`resources/statusline/calm-statusline.mjs`, citando `src/extensions/status-line/rows.ts` como contexto): **corrigido de fato** — `cleanText` aplicado em `resources/statusline/calm-statusline.mjs:225-247` (arquivo primario fora dos caminhos da lane EXT27, apenas inspecionado).

## Ripples fora do escopo

1. **`packages/tui/src/keyboard/keybindings.ts` (`TUI_KEYBINDINGS`)**: nao existe acao `tui.input.backtab` (para `shift+tab` / `\x1b[Z`). Por isso `src/extensions/sheet-dialogs/confirm.ts:137` mantem `data === "\x1b[Z"` comentado ate existir binding dedicado em `packages/tui`.
2. **`packages/coding-agent/src/extensions/subagent/fleet-ui/section.ts`**: `sectionBridge.onPlanChange?: () => void` nao inclui `| undefined`; corrigido na nossa ponta com `delete sectionBridge.onPlanChange` em `src/extensions/status-line/index.ts:677`, mas vale conferir outros consumidores fora da lane EXT27.
3. **`packages/coding-agent/test/accounts/{config,state}.test.ts`**: os testes legados de `accounts` residem fora de `test/extensions/accounts/**` (fora dos caminhos EXT27). Nao foram editados nesta lane; as correcoes em `src/extensions/accounts/{config,state}.ts` preservam compatibilidade com seus contratos e os novos testes vivem em `test/extensions/accounts/hardening.test.ts`.

## Candidatos a teste de propriedade

Todos os parsers, sanitizadores, serializadores e ranqueadores identificados na lane receberam testes de propriedade com `fast-check`:
- `accounts/state.ts` (`resetAt`)
- `apply-patch/hunks.ts` (`applyChunks`)
- `claude-rules/index.ts` (`parseFrontmatter`)
- `code-blocks/blocks.ts` (`resolveLang`, `detectLang`, `renderCodeBlock`)
- `cross-session/protocol.ts` (`encodeFrame`, `parseFrame`)
- `process-tree/tree.ts` (`sessionTree`, `formatTree`)
- `sheet-dialogs/{info,confirm,overview-panel}.ts` (`parseInfo`, `labelsFor`, `compact`)
- `status-line/{rate-limits,rows}.ts` (`normalizeHeaders`, `parseRateLimits`, `liveRateLimits`, `statusRows`, `renderStatusRows`)
- `tool-search/tool.ts` (`tokenize`, `Bm25Ranker.rank`)
- `workflows/journal.ts` (`canonicalJson`, `workflowJournalPath`)

## O que nao foi feito e por que

- Execucao de `vitest`, `tsc --noEmit`, `npm run check`, `npm run build`, `./test.sh`, cobertura e `structure.py` omitida por determinacao da regra do dono (2026-12-02) — serao executadas na etapa de integracao/validacao do epico.
- Nao foram feitos `git add`, `git commit`, `git stash` ou `git restore`, preservando a arvore compartilhada entre celulas.

## Diario

- 2026-12-04: Leitura integral dos 63 arquivos base da lane EXT27 concluida e revalidados os achados herdados (`S02R1-15`, `S02R1-11`, `S02R1-8`).
- 2026-12-04: Aplicadas correcoes e testes de endurecimento + propriedades `fast-check` em todos os 11 grupos de extensoes (Batches A–G, 53 arquivos tocados/criados).
- 2026-12-04: Eliminados todos os `any`, `!`, `await import()` inline, `matchesKey()` hardcoded e casts desnecessarios; `biome check --write` verde (exit 0) nos 53 arquivos da lane.
