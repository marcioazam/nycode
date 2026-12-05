# Revisao de codigo — `EXT24` (`antigravity-acp`, `question`, `claude-commands`)

- **Lane**: `EXT24`
- **Prefixo de achados**: `U02-EXT24`
- **Data**: `2026-12-04`
- **Escopo**:
  - `packages/coding-agent/src/extensions/antigravity-acp/**` e `packages/coding-agent/test/extensions/antigravity-acp/**`
  - `packages/coding-agent/src/extensions/question/**` e `packages/coding-agent/test/extensions/question/**`
  - `packages/coding-agent/src/extensions/claude-commands/**` e `packages/coding-agent/test/extensions/claude-commands/**`
- **Regra do dono (2026-12-02)**: nenhum comando de execucao (testes, `tsc`, build, cobertura ou `structure.py`) foi rodado; apenas leitura integral, `rg`, `git status`/`git diff` (somente leitura) e formatacao/lint via `biome check --write` nos arquivos da lane.

## Inventario

Total: 70 arquivos (13520 linhas; 66 originais + 4 novos arquivos de teste).

| Arquivo (`packages/coding-agent/`) | Linhas | Lido por inteiro | Achados |
| --- | ---: | :---: | --- |
| `src/extensions/antigravity-acp/LICENSE` | 21 | sim | — |
| `src/extensions/antigravity-acp/acp/policy/client-identity.ts` | 54 | sim | — |
| `src/extensions/antigravity-acp/acp/policy/compliance.ts` | 63 | sim | tipagem estrita (ADR-0037) |
| `src/extensions/antigravity-acp/acp/policy/headless-oauth.ts` | 203 | sim | U02-EXT24-011 |
| `src/extensions/antigravity-acp/acp/policy/permission-policy.ts` | 25 | sim | — |
| `src/extensions/antigravity-acp/acp/policy/quota.ts` | 148 | sim | U02-EXT24-010 |
| `src/extensions/antigravity-acp/acp/policy/usage-quota.ts` | 58 | sim | U02-EXT24-010 |
| `src/extensions/antigravity-acp/acp/process/antigravity.ts` | 200 | sim | U02-EXT24-012 |
| `src/extensions/antigravity-acp/acp/process/bounded-stream.ts` | 158 | sim | U02-EXT24-012 |
| `src/extensions/antigravity-acp/acp/process/credential-storage.ts` | 133 | sim | — |
| `src/extensions/antigravity-acp/acp/process/process.ts` | 278 | sim | tipagem estrita (ADR-0037) |
| `src/extensions/antigravity-acp/acp/process/proxy.ts` | 67 | sim | — |
| `src/extensions/antigravity-acp/acp/protocol/connection.ts` | 600 | sim | U02-EXT24-013, U02-EXT24-019 |
| `src/extensions/antigravity-acp/acp/protocol/diagnostics.ts` | 189 | sim | tipagem estrita (ADR-0037) |
| `src/extensions/antigravity-acp/acp/protocol/errors.ts` | 54 | sim | — |
| `src/extensions/antigravity-acp/acp/protocol/events.ts` | 90 | sim | U02-EXT24-014 |
| `src/extensions/antigravity-acp/acp/protocol/prompt-watchdog.ts` | 87 | sim | — |
| `src/extensions/antigravity-acp/acp/protocol/session-state.ts` | 167 | sim | tipagem estrita (ADR-0037) |
| `src/extensions/antigravity-acp/acp/setup/runtime-cache.ts` | 103 | sim | U02-EXT24-015 |
| `src/extensions/antigravity-acp/acp/setup/runtime-manifest.ts` | 193 | sim | tipagem estrita (ADR-0037) |
| `src/extensions/antigravity-acp/acp/setup/session-store.ts` | 92 | sim | U02-EXT24-015 |
| `src/extensions/antigravity-acp/acp/setup/setup-errors.ts` | 21 | sim | — |
| `src/extensions/antigravity-acp/acp/setup/setup.ts` | 735 | sim | U02-EXT24-016 |
| `src/extensions/antigravity-acp/acp/setup/store-lock.ts` | 28 | sim | — |
| `src/extensions/antigravity-acp/acp/setup/wizard.ts` | 56 | sim | — |
| `src/extensions/antigravity-acp/assets/runtime-manifest.json` | 352 | sim | — |
| `src/extensions/antigravity-acp/assets/supervisor.mjs` | 101 | sim | — |
| `src/extensions/antigravity-acp/auth.ts` | 23 | sim | — |
| `src/extensions/antigravity-acp/command-completions.ts` | 38 | sim | U02-EXT24-018 |
| `src/extensions/antigravity-acp/config.ts` | 99 | sim | U02-EXT24-015 |
| `src/extensions/antigravity-acp/constants.ts` | 14 | sim | — |
| `src/extensions/antigravity-acp/index.ts` | 425 | sim | tipagem estrita (ADR-0037) |
| `src/extensions/antigravity-acp/mcp/bridge.ts` | 254 | sim | U02-EXT24-018 |
| `src/extensions/antigravity-acp/mcp/schema.ts` | 245 | sim | U02-EXT24-018 |
| `src/extensions/antigravity-acp/models.ts` | 316 | sim | tipagem estrita (ADR-0037) |
| `src/extensions/antigravity-acp/provider.ts` | 178 | sim | — |
| `src/extensions/antigravity-acp/runtime/account.ts` | 248 | sim | U02-EXT24-013 |
| `src/extensions/antigravity-acp/runtime/binding-pool.ts` | 628 | sim | U02-EXT24-019 |
| `src/extensions/antigravity-acp/runtime/bindings.ts` | 289 | sim | tipagem estrita (ADR-0037) |
| `src/extensions/antigravity-acp/runtime/runtime.ts` | 659 | sim | U02-EXT24-013, U02-EXT24-017, U02-EXT24-019 |
| `src/extensions/antigravity-acp/runtime/shared-runtime.ts` | 59 | sim | — |
| `src/extensions/antigravity-acp/runtime/status.ts` | 83 | sim | U02-EXT24-010 |
| `src/extensions/antigravity-acp/stream/context.ts` | 340 | sim | U02-EXT24-019 |
| `src/extensions/antigravity-acp/stream/json.ts` | 17 | sim | — |
| `src/extensions/antigravity-acp/stream/pi-events.ts` | 141 | sim | — |
| `src/extensions/antigravity-acp/stream/usage.ts` | 87 | sim | — |
| `test/extensions/antigravity-acp/policy-mcp-stream-hardening.test.ts` | 171 | sim | TDD U02-EXT24-010, U02-EXT24-011, U02-EXT24-015, U02-EXT24-018 + fast-check |
| `test/extensions/antigravity-acp/process-protocol-setup-hardening.test.ts` | 149 | sim | TDD U02-EXT24-012, U02-EXT24-014, U02-EXT24-015, U02-EXT24-016 + fast-check |
| `test/extensions/antigravity-acp/runtime-hardening.test.ts` | 147 | sim | TDD U02-EXT24-010, U02-EXT24-013, U02-EXT24-017 + fast-check |
| `src/extensions/question/ask.ts` | 166 | sim | U02-EXT24-008 |
| `src/extensions/question/index.ts` | 135 | sim | U02-EXT24-008 |
| `src/extensions/question/overlay.ts` | 387 | sim | U02-EXT24-008 |
| `src/extensions/question/remote.ts` | 168 | sim | U02-EXT24-007 |
| `src/extensions/question/types.ts` | 168 | sim | U02-EXT24-006 |
| `src/extensions/question/view.ts` | 362 | sim | U02-EXT24-009, S02R2-7 (corrigido de fato) |
| `test/extensions/question/question-bypass.test.ts` | 37 | sim | — |
| `test/extensions/question/question-dialog.test.ts` | 214 | sim | — |
| `test/extensions/question/question-fixtures.ts` | 140 | sim | tipagem estrita (remocao de `any`/`!`) |
| `test/extensions/question/question-hardening.test.ts` | 351 | sim | TDD U02-EXT24-006..009 + fast-check |
| `test/extensions/question/question-nav.test.ts` | 576 | sim | tipagem estrita (remocao de `as never`/`!`) |
| `test/extensions/question/question-view.test.ts` | 189 | sim | tipagem estrita (remocao de `!`) |
| `test/extensions/question/question.test.ts` | 45 | sim | — |
| `src/extensions/claude-commands/expand.ts` | 260 | sim | U02-EXT24-001, U02-EXT24-002, U02-EXT24-003 |
| `src/extensions/claude-commands/index.ts` | 629 | sim | U02-EXT24-004, U02-EXT24-005 |
| `src/extensions/claude-commands/scope.ts` | 66 | sim | tipagem estrita (ADR-0037) |
| `test/extensions/claude-commands/commands-override-restore.test.ts` | 170 | sim | — |
| `test/extensions/claude-commands/commands-print.test.ts` | 160 | sim | — |
| `test/extensions/claude-commands/hardening.test.ts` | 254 | sim | TDD U02-EXT24-001..005 + fast-check |
| `test/extensions/claude-commands/project-dir.test.ts` | 18 | sim | — |
| `test/extensions/claude-commands/runbook-commands.test.ts` | 139 | sim | tipagem estrita (remocao de `!`) |

## Achados

Resumo por severidade: **9 alta**, **7 media**, **3 baixa** (19 achados no total, **19 corrigidos**, **0 abertos**, **0 suspeitos**).

| ID | Severidade | Arquivo | Evidencia | Correcao | Estado |
| --- | --- | --- | --- | --- | --- |
| `U02-EXT24-001` | media | `src/extensions/claude-commands/expand.ts` | Substituicao de `${user_config.<chave>}` acessava `plugin.userConfig[key]` sem verificar propriedade propria, permitindo vazar propriedades de `Object.prototype` (`constructor`, `toString`). | Guardado com `Object.hasOwn(plugin.userConfig, key)` antes de ler o valor. | corrigido |
| `U02-EXT24-002` | media | `src/extensions/claude-commands/expand.ts` | `readManifestCommands` aceitava entradas nao-string em `manifest.commands`, podendo gerar caminhos invalidos ou `TypeError` ao normalizar. | Filtradas entradas exigindo `typeof entry === "string"` antes do processamento. | corrigido |
| `U02-EXT24-003` | baixa | `src/extensions/claude-commands/expand.ts` | `shellExecutionDisabled` tratava JSON valido mas nao-objeto (`null`, array, primitivo) acessando propriedade e caindo em aviso falso de JSON invalido. | Validado objeto plano nao-array (`typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)`) retornando `false` sem aviso espurio. | corrigido |
| `U02-EXT24-004` | alta | `src/extensions/claude-commands/index.ts` | Interceptador de `tool_call` lia `pendingPathRules[event.toolName]` sem checar propriedade propria; nomes como `toString`/`constructor` podiam retornar funcoes do prototipo como regras. | Substituido por guarda `Object.hasOwn(pendingPathRules, event.toolName)` antes da leitura. | corrigido |
| `U02-EXT24-005` | alta | `src/extensions/claude-commands/index.ts` | Em modo print headless, o timer de polling de inicio nao era cancelado quando `agent_settled` vencia, entradas em `settledWaiters` podiam vazar em erro/shutdown e `slashCommandBudget` aceitava `contextWindow` nao finito (`NaN`/`Infinity`). | Cancelamento garantido do timer em `finally`, remocao deterministica de `settledWaiters`, drenagem de waiters em `session_shutdown`/`session_start` e validacao `Number.isFinite(contextWindow)` em `slashCommandBudget`. | corrigido |
| `U02-EXT24-006` | media | `src/extensions/question/types.ts` | `parseAskUserQuestionTimeout` aceitava `0` e valores cujo resultado em milissegundos ultrapassava `2_147_483_647` (overflow de `setTimeout` no Node.js que dispara imediatamente). | Exigido `Number.isSafeInteger(amount) && amount > 0` e limite superior `ms <= 2_147_483_647`. | corrigido |
| `U02-EXT24-007` | alta | `src/extensions/question/remote.ts` | `matchMultiSelectIndices` usava `pos === 0` em vez de `chosen.length === 0` (falhando quando o primeiro rotulo e vazio) e fazia backtracking sem memoizacao ($O(2^N)$ em rotulos construidos como `a`, `a, a`). | Corrigida condicao para `chosen.length === 0` e adicionada memoizacao de estados falhos `(start, pos, hasChosen)` eliminando explosao exponencial. | corrigido |
| `U02-EXT24-008` | alta | `src/extensions/question/ask.ts`, `overlay.ts`, `index.ts` | `askViaOverlay` e `askViaDialogs` ignoravam `signal?: AbortSignal` (ficando pendentes apos cancelamento), `finish` carecia de guarda de idempotencia entre `handleInput`/`idleTick`/`dispose`, `batch.initial.index` fora da faixa nao era limitado e `allOptions[st.index]` nao tinha checagem de limites. | Propagado `signal?: AbortSignal` com `raceAbort` e limpeza de listener, adicionada flag `finished` idempotente, clamp em `batch.initial.index` e estreitamento seguro de `allOptions[st.index]`. | corrigido |
| `U02-EXT24-009` | media | `src/extensions/question/view.ts` | `buildQuestionLines` podia lancar `RangeError` em `repeat(...)` quando `view.width <= 0` ou negativo. | Limitado `width = Math.max(0, Math.floor(view.width))`, largura interna `Math.max(1, width - 2)` e paddings com `Math.max(0, ...)`. | corrigido |
| `U02-EXT24-010` | media | `src/extensions/antigravity-acp/acp/policy/usage-quota.ts`, `quota.ts`, `runtime/status.ts` | Timestamps de reset fora da faixa valida de `Date` (`Number.MAX_SAFE_INTEGER`, `Infinity`, `NaN`) faziam `new Date(ms).toISOString()` lancar `RangeError: Invalid time value`. | Validado `Number.isFinite(date.getTime())` nos tres modulos, omitindo ou tratando timestamps invalidos sem lancar excecao. | corrigido |
| `U02-EXT24-011` | media | `src/extensions/antigravity-acp/acp/policy/headless-oauth.ts` | URLs de redirect/callback malformadas lancavam `TypeError` cru sem contexto e o arquivo de captura OAuth era gravado de forma nao atomica (`writeFileSync`). | Parsing de URL encapsulado com mensagem contextual clara e persistencia migrada para `atomicWriteFileSync`. | corrigido |
| `U02-EXT24-012` | alta | `src/extensions/antigravity-acp/acp/process/antigravity.ts`, `bounded-stream.ts` | Descritor de arquivo vazava se `readSync` lancasse excecao; `boundedNdjsonStream` nao cancelava o reader subjacente em `cancel()` ou erro; `readBoundedText` nao cancelava o reader ao estourar o limite de bytes. | `closeSync` movido para `finally`; adicionado `cancel()` + flag `cancelled` e cancelamento em erro no `boundedNdjsonStream`; cancelamento explicito do reader ao exceder limite em `readBoundedText`. | corrigido |
| `U02-EXT24-013` | alta | `src/extensions/antigravity-acp/acp/protocol/connection.ts`, `runtime/account.ts`, `runtime/runtime.ts` | `initialize` nao recebia `signal`; `verifyApiKey` nao checava `signal.aborted` antes/depois das etapas assincronas; `runQueued` podia consumir `humanInputs` ou iniciar execucao mesmo apos o sinal ter sido abortado na fila. | Propagado `signal` para `initialize(signal)`, adicionadas checagens pre/pos-aborto em `verifyApiKey` e guarda de aborto dentro do `try/finally` da fila em `runQueued` antes de consumir `humanInputs`. | corrigido |
| `U02-EXT24-014` | alta | `src/extensions/antigravity-acp/acp/protocol/events.ts` | Atualizacoes de sessao vindas do processo remoto ACP podiam conter sequencias ANSI (CSI/OSC/DCS/ESC) e caracteres de controle C0/C1 injetados diretamente no terminal. | Adicionada sanitizacao completa de sequencias ANSI e controles C0/C1 em `mapSessionUpdate` e tipagem segura `toolContentText(content: unknown)`. | corrigido |
| `U02-EXT24-015` | alta | `src/extensions/antigravity-acp/acp/setup/runtime-cache.ts`, `session-store.ts`, `config.ts` | `officialCachePath` concatenava a chave de cache sem validacao (risco de path traversal via `../`); gravacoes de cache, sessao e configuracao usavam `writeFileSync` nao atomico. | Validada chave de cache com `/^[a-z0-9_-]+$/u` (rejeitando traversal) e migradas escritas em `runtime-cache.ts`, `session-store.ts` e `config.ts` para `atomicWriteFileSync`. | corrigido |
| `U02-EXT24-016` | alta | `src/extensions/antigravity-acp/acp/setup/setup.ts` | `isStaleLock` considerava `EPERM` de `process.kill(pid, 0)` como processo morto e aceitava PIDs invalidos (`<= 0`/nao-inteiro); `pointCurrentAt` fazia `unlinkSync` + `symlinkSync` nao atomico; `configureDefaultAuth` fazia spread de `settings.json` nao-objeto (ex.: string virava `{ "0": ... }`) e gravava sem atomicidade. | `isStaleLock` trata `EPERM` como processo vivo e valida inteiro `pid > 0`; `pointCurrentAt` usa symlink temporario + `renameSync` atomico; `configureDefaultAuth` valida objeto plano e grava via `atomicWriteFileSync`. | corrigido |
| `U02-EXT24-017` | media | `src/extensions/antigravity-acp/runtime/runtime.ts` | `findPermissionResult` aceitava `optionId` nao-string vindo de payload externo sem validacao. | Validado `optionId` como `string \| undefined`, negando resultados malformados. | corrigido |
| `U02-EXT24-018` | baixa | `src/extensions/antigravity-acp/mcp/schema.ts`, `mcp/bridge.ts`, `command-completions.ts` | `Projection` era uniao nao marcada discriminada com `"error" in projection` (violando `AGENTS.md`) e especificacoes de subcomandos em `command-completions.ts` tinham tipagem frouxa. | `Projection` convertida para uniao marcada (`kind: "ok" \| "error"`) atualizando`mcp/bridge.ts`, e introduzido tipo explicito`SubcommandSpec` em `command-completions.ts`. | corrigido |
| `U02-EXT24-019` | baixa | `src/extensions/antigravity-acp/runtime/binding-pool.ts`, `runtime/runtime.ts`, `acp/protocol/connection.ts`, `stream/context.ts` | Presenca de assercoes de atribuicao definitiva (`let created!:`, `let release!:`), cast `as ToolResultMessage`, imports no meio de `connection.ts` e pontos incompativeis com `exactOptionalPropertyTypes`/`noUncheckedIndexedAccess`. | Removidos todos os `!` e casts, movidos imports para o topo de `connection.ts` e aplicados spreads condicionais (`systemPrompt`, `tools`, `agentVersion`) e estreitamentos de indice. | corrigido |

## TDD

Regra do dono (2026-12-02): testes nao foram executados nesta lane; cada teste foi escrito antes da correcao com a falha esperada documentada abaixo para validacao na onda centralizada.

| ID | Arquivo de teste | Caso de teste | Falha esperada sem a correcao |
| --- | --- | --- | --- |
| `U02-EXT24-001` | `test/extensions/claude-commands/hardening.test.ts` | `does not leak Object.prototype properties through user_config placeholders` | `${user_config.constructor}` ou `${user_config.toString}` expandiria texto da funcao do prototipo em vez de permanecer vazio/ignorado. |
| `U02-EXT24-002` | `test/extensions/claude-commands/hardening.test.ts` | `ignores non-string entries in plugin manifest.commands instead of coercing them` | Entradas numericas/objetos/`null` em `manifest.commands` seriam coercidas ou lancariam `TypeError` em `path.resolve`. |
| `U02-EXT24-003` | `test/extensions/claude-commands/hardening.test.ts` | `treats valid JSON null or non-object settings.json as false without warning about invalid JSON` | `settings.json` contendo `null` ou `[]` dispararia `TypeError` capturado no `catch` e emitiria aviso falso de JSON invalido. |
| `U02-EXT24-004` | `test/extensions/claude-commands/hardening.test.ts` | `does not read Object.prototype on pendingPathRules during tool_call checks` | `toolName: "toString"` ou `"constructor"` encontraria funcao herdada de `Object.prototype` em `pendingPathRules` e quebraria a verificacao de regras. |
| `U02-EXT24-005` | `test/extensions/claude-commands/hardening.test.ts` | `cancels the print-mode start poll timer when agent_settled wins and unblocks on session_shutdown` | Timer de polling permaneceria ativo apos `agent_settled` e promessa pendente ficaria travada em `session_shutdown`. |
| `U02-EXT24-006` | `test/extensions/question/question-hardening.test.ts` | `rejects zero and overflowing values in parseAskUserQuestionTimeout` | `"0s"` retornaria `0` e valores acima de 24 dias retornariam milissegundos acima de `2_147_483_647` em vez de `undefined`. |
| `U02-EXT24-007` | `test/extensions/question/question-hardening.test.ts` | `matches multi-select indices with empty leading label and avoids exponential backtracking` | Rotulo inicial vazio nao casaria por causa de `pos === 0`, e entrada com prefixos repetidos (`a`, `a, a`) entraria em backtracking exponencial travando o teste. |
| `U02-EXT24-008` | `test/extensions/question/question-hardening.test.ts` | `cancels askViaOverlay on abort signal and keeps finish idempotent` / `clamps out-of-range batch.initial.index and cancels askViaDialogs on abort` | `askViaOverlay` e `askViaDialogs` nao resolveriam ao abortar `signal`, `finish` duplo chamaria `done` mais de uma vez e `batch.initial.index` fora dos limites falharia ao indexar a pergunta. |
| `U02-EXT24-009` | `test/extensions/question/question-hardening.test.ts` | `does not throw RangeError in buildQuestionLines for zero or negative widths` | `buildQuestionLines` lancaria `RangeError: Invalid count value` em `repeat` para `width: 0` ou `-5`. |
| `U02-EXT24-010` | `test/extensions/antigravity-acp/policy-mcp-stream-hardening.test.ts`, `runtime-hardening.test.ts` | `does not throw RangeError on out-of-range reset timestamps in quotaExhaustion and parseUsageQuota` / `omits invalid numeric reset timestamps in quotaFromPrompt instead of throwing RangeError` | `quotaExhaustion`, `parseUsageQuota` e `quotaFromPrompt` lancariam `RangeError: Invalid time value` em `toISOString()`. |
| `U02-EXT24-011` | `test/extensions/antigravity-acp/policy-mcp-stream-hardening.test.ts` | `writes OAuth capture file atomically and wraps malformed redirect/callback URLs` | URL malformada lancaria `TypeError` sem contexto de OAuth e escrita direta nao passaria por escrita atomica. |
| `U02-EXT24-012` | `test/extensions/antigravity-acp/process-protocol-setup-hardening.test.ts` | `cancels the underlying reader when boundedNdjsonStream readable is cancelled or errors` | `reader.cancel()` nunca seria chamado quando o consumidor cancelava o stream ou quando ocorria erro de leitura/limite. |
| `U02-EXT24-013` | `test/extensions/antigravity-acp/runtime-hardening.test.ts` | `aborts verifyApiKey immediately when signal is already aborted and forwards signal to initialize` | `verifyApiKey` ignoraria `signal` ja abortado e `connection.initialize` nao receberia o `AbortSignal`. |
| `U02-EXT24-014` | `test/extensions/antigravity-acp/process-protocol-setup-hardening.test.ts` | `strips ANSI escape sequences and C1 control characters in mapSessionUpdate` | Sequencias `[31m`, OSC `]0;...` e controles C1 (``) permaneceriam intactos no texto emitido por `mapSessionUpdate`. |
| `U02-EXT24-015` | `test/extensions/antigravity-acp/policy-mcp-stream-hardening.test.ts`, `process-protocol-setup-hardening.test.ts` | `persists config atomically without leaving temporary files behind` / `rejects path traversal keys in readCachedOfficialRelease and writeCachedOfficialRelease` | Chaves como `../escape` resolveriam fora do diretorio de cache em vez de lancar erro de validacao. |
| `U02-EXT24-016` | `test/extensions/antigravity-acp/process-protocol-setup-hardening.test.ts` | `repairs non-object settings.json in configureDefaultAuth without spreading string characters` | `settings.json` contendo `"corrupt"` seria transformado em `{ "0": "c", "1": "o", ... }` pelo spread sobre string. |
| `U02-EXT24-017` | `test/extensions/antigravity-acp/runtime-hardening.test.ts` | `denies permission results with non-string optionId in findPermissionResult` | Payload com `optionId: 123` ou objeto seria aceito como permissao valida em vez de negado. |
| `U02-EXT24-018` | `test/extensions/antigravity-acp/policy-mcp-stream-hardening.test.ts` | `returns a tagged union from projectToolSchema` | Retorno de `projectToolSchema` nao possuiria discriminador `kind: "ok" \| "error"`. |

## Estrutura

- **Antes**: 0 violacoes (66 arquivos originais, 12.341 linhas; maior arquivo `src/extensions/antigravity-acp/acp/setup/setup.ts` com 720 linhas <= 800; maximo de 7 arquivos diretos por diretorio em `src/extensions/antigravity-acp/acp/setup`, `src/extensions/antigravity-acp` e `test/extensions/question`; 0 nomes catch-all).
- **Depois**: 0 violacoes (70 arquivos, 13520 linhas; maior arquivo `src/extensions/antigravity-acp/acp/setup/setup.ts` com 735 linhas <= 800; maximo de 7 arquivos de codigo diretos por diretorio em `src/extensions/antigravity-acp/acp/setup` <= 7; 0 nomes catch-all).
- Nota de limite por diretorio: os novos testes de `question` foram acrescentados em `test/extensions/question/question-hardening.test.ts` para manter exatamente 7 arquivos de codigo diretos em `test/extensions/question/` (evitando subir para 8).

## Mapa de renomeacoes

Nenhuma renomeacao ou movimentacao de arquivos foi necessaria.

## Tipagem estrita (ADR-0037)

- **Scan estatico (`!`, `: any`, `as any`, `as never`, `@ts-ignore`, `@ts-expect-error`, imports relativos `.js`, `await import(`)**: **0 ocorrencias** em todos os 70 arquivos da lane apos a revisao.
- **Decisoes de `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noImplicitOverride` e `noFallthroughCasesInSwitch` por area**:
  - `claude-commands` (`expand.ts`, `scope.ts`, `index.ts`, `runbook-commands.test.ts`): spreads condicionais para `mode`, `killed`, `argumentHint` e `whenToUse`; estreitamento de `lines[index] ?? ""` e guarda de `rules` em `scope.ts`; removida checagem de runtime redundante em `ModelLike` tipado; corrigido comentario de caminho obsoleto (`internal/command-file.ts` -> `../_shared/commands/command-file.ts`); traduzidos comentarios em portugues; removidos 4 `!` em `runbook-commands.test.ts`.
  - `question` (`types.ts`, `ask.ts`, `remote.ts`, `overlay.ts`, `view.ts`, `index.ts`, `question-fixtures.ts`, `question-view.test.ts`, `question-nav.test.ts`): spreads condicionais em `types.ts`, `ask.ts`, `remote.ts`; propriedades opcionais dos view-models internos `QuestionView` e `QuestionView1` ampliadas explicitamente com `| undefined` (ADR-0037 — consumidores tratam `undefined` como ausente e objetos nao sao serializados nem espalhados sobre defaults); estreitamento de indices em `index.ts` e `view.ts`; traduzido comentario em portugues em `view.ts`; removidos `: any`, `as never`, variavel morta `_nav`, 6 `!` e indexacao insegura em `stripAnsi` (`charAt`) em `question-fixtures.ts`.
  - `antigravity-acp` (26 arquivos de `src/`): `Projection` convertida para uniao marcada (`kind: "ok" | "error"`); `SubcommandSpec` tipado em `command-completions.ts`; removidos todos os `!` (incluindo `let created!:`, `let release!:`) e cast `as ToolResultMessage`; spreads condicionais para `systemPrompt`, `tools`, `agentVersion` e campos opcionais em `config.ts`, `models.ts`, `index.ts`, `stream/context.ts`, `acp/protocol/*`, `acp/setup/*`, `acp/process/*` e `runtime/*`; movidos imports do meio do arquivo para o topo em `acp/protocol/connection.ts`; documentados com comentario de fronteira de protocolo/wire os `in` em `acp/protocol/session-state.ts` e `runtime/runtime.ts:642` (unioes de formato wire congelado do SDK ACP).
- **Contagem de erros `tsc`**: nao medida (regra do dono — proibido rodar `tsc`).

## Testes

- **Novos arquivos de teste criados (4)**:
  - `test/extensions/claude-commands/hardening.test.ts` (5 regressoes TDD `U02-EXT24-001..005` + 2 propriedades `fast-check`)
  - `test/extensions/antigravity-acp/policy-mcp-stream-hardening.test.ts` (5 regressoes TDD `U02-EXT24-010`, `U02-EXT24-011`, `U02-EXT24-015`, `U02-EXT24-018` + 6 propriedades `fast-check`)
  - `test/extensions/antigravity-acp/process-protocol-setup-hardening.test.ts` (4 regressoes TDD `U02-EXT24-012`, `U02-EXT24-014`, `U02-EXT24-015`, `U02-EXT24-016` + 2 propriedades `fast-check`)
  - `test/extensions/antigravity-acp/runtime-hardening.test.ts` (3 regressoes TDD `U02-EXT24-010`, `U02-EXT24-013`, `U02-EXT24-017` + 2 propriedades `fast-check`)
- **Arquivos de teste existentes expandidos/limpos (5)**:
  - `test/extensions/question/question-hardening.test.ts` (5 novas regressoes TDD `U02-EXT24-006..009` + 3 propriedades `fast-check`)
  - `test/extensions/question/question-fixtures.ts`, `question-view.test.ts`, `question-nav.test.ts` e `test/extensions/claude-commands/runbook-commands.test.ts` (limpeza de tipagem estrita sem `!`/`any`/`as never`).
- **Formatacao e lint estatico**: `biome check` executado nas 6 arvores de `EXT24` — **67 arquivos verificados, 0 erros, 0 avisos, 0 infos** (os outros 3 arquivos sao `LICENSE`, `runtime-manifest.json` e `supervisor.mjs`).
- **Execucao e cobertura**: nao medidas nesta lane (regra do dono 2026-12-02).

## Achados herdados

| ID | Marcacao no plano | Veredito | Evidencia |
| --- | --- | --- | --- |
| `S02R2-7` | `docs/audits/plano-remediacao-2026-11-27.md` (linha 717) — `src/extensions/question/view.ts:263` | **corrigido de fato** | Confirmado na leitura integral de `src/extensions/question/view.ts` e reforcado contra entradas malformadas/larguras invalidas em `U02-EXT24-007` e `U02-EXT24-009`. |

## Ripples fora do escopo

| Caminho | Texto antigo exato | Texto novo exato | Motivo |
| --- | --- | --- | --- |
| `packages/coding-agent/src/extensions/_shared/ui/question-nav.ts:75` | `export type Effect = { done: Answer } \| { edit: EditKind } \| "redraw" \| undefined;` | `export type Effect = { kind: "done"; done: Answer } \| { kind: "edit"; edit: EditKind } \| { kind: "redraw" } \| undefined;` (atualizando retornos em `question-nav.ts` e o consumidor `question/overlay.ts:238`) | Uniao nao marcada em `_shared/ui` (fora do escopo de `EXT24`) obriga uso de `"done" in effect` em `src/extensions/question/overlay.ts:238` (comentado no local). |
| `packages/coding-agent/test/antigravity-acp/**` (47 arquivos) | Uso remanescente de assercoes `!` e `Record<string, any>` nos testes fora de `test/extensions/antigravity-acp/**` | Remover `!` e substituir `Record<string, any>` por `Record<string, unknown>` na lane dona de `test/antigravity-acp/**` | A suite existente de `antigravity-acp` reside fora dos caminhos de `EXT24`; contratos publicos foram preservados para manter compatibilidade total. |

## Candidatos a teste de propriedade

Implementados nesta lane com `fast-check` (15 propriedades no total):
- `claude-commands`: `slashCommandBudget`, `slashCommandToolDescription` (`test/extensions/claude-commands/hardening.test.ts`)
- `question`: `matchMultiSelectIndices`, `parseAskUserQuestionTimeout`, `shortHeader` (`test/extensions/question/question-hardening.test.ts`)
- `antigravity-acp`: `projectToolSchema`, `neutralizeSlashCommands`, `canonicalJson`, `quotaExhaustion`, `completeAntigravityArguments`, `redact` (`policy-mcp-stream-hardening.test.ts`); `compareRuntimeVersions`, `archiveNameMatchesVersion` (`process-protocol-setup-hardening.test.ts`); `quotaFromPrompt`, `usageFromPrompt` (`runtime-hardening.test.ts`)

Candidatos remanescentes para rodadas futuras (nao bloqueantes):
- `boundedNdjsonStream` sob fragmentacao arbitraria de chunks UTF-8 multibyte.
- `buildQuestionLines` garantindo `visibleWidth(line) <= width` para qualquer largura `>= 2` e opcoes arbitrarias.

## O que nao foi feito e por que

- Execucao de `vitest`, `tsc --noEmit` (normal e estrito), `npm run build`, cobertura de testes e `structure.py` nao foi realizada por determinacao explicita da regra do dono (2026-12-02) no contrato de lane; ficara para a rodada centralizada do orquestrador.
- Os dois ripples listados acima (`_shared/ui/question-nav.ts` e `test/antigravity-acp/**`) estao fora dos caminhos de propriedade de `EXT24` e nao foram tocados.
- Comportamento intencional de revisita em `src/extensions/question/overlay.ts` (fluxo `multiSelect` com `wasCustom`) foi preservado sem alteracao destrutiva conforme `AGENTS.md`.

## Diario

- 2026-12-04: Leitura integral do brief `extensions-review.md`, `contrato-de-lane.md`, `AGENTS.md`, relatorio modelo `01b-coding-agent-core-rest-a.md` e verificacao do achado herdado `S02R2-7` (`corrigido de fato`).
- 2026-12-04: Inventario e leitura integral de todos os 66 arquivos originais de `EXT24` (7 `claude-commands`, 13 `question`, 46 `antigravity-acp`) e mapeamento de chamadores externos (`claude-skills/skill-tool.ts`, `test/antigravity-acp/**`, `_shared/ui/question-nav.ts`).
- 2026-12-04: Lote 1 (`claude-commands`, `U02-EXT24-001..005`): criado `test/extensions/claude-commands/hardening.test.ts`, corrigidos `expand.ts`, `scope.ts`, `index.ts` e `runbook-commands.test.ts`; `biome check --write` limpo.
- 2026-12-04: Lote 2 (`question`, `U02-EXT24-006..009`): expandido `test/extensions/question/question-hardening.test.ts` (mantendo 7 arquivos diretos no diretorio), corrigidos `types.ts`, `ask.ts`, `remote.ts`, `overlay.ts`, `view.ts`, `index.ts`, `question-fixtures.ts`, `question-view.test.ts` e `question-nav.test.ts`; `biome check --write` limpo.
- 2026-12-04: Lote 3A/3B/3C (`antigravity-acp`, `U02-EXT24-010..019`): criados `policy-mcp-stream-hardening.test.ts`, `process-protocol-setup-hardening.test.ts` e `runtime-hardening.test.ts`, corrigidos 26 arquivos em `src/extensions/antigravity-acp/**`; `biome check --write` limpo.
- 2026-12-04: Auditoria estatica completa em todos os 70 arquivos (0 `!`, 0 `any`, 0 `as never`, 0 `@ts-ignore`/`@ts-expect-error`, 0 `.js` relativo, 0 `await import(`, `biome check` 67/67 limpo), atualizado `packages/coding-agent/CHANGELOG.md` e consolidado relatorio final.
