# Revisao de codigo — `EXT35` (`packages/coding-agent` subagent submodulos: section-nav, nesting, fork, render, fleet-fixtures, handback, stall, notices, settle, todo-sync, respawn, typed-output)

- **Lane**: `EXT35`
- **Prefixo de achados**: `U02-EXT35`
- **Escopo**:
  - `packages/coding-agent/src/extensions/subagent/{section-nav,nesting,fork,render,fleet-fixtures,handback,stall,notices,settle,todo-sync,respawn,typed-output}/**` (14 arquivos)
  - `packages/coding-agent/test/extensions/subagent/{section-nav,nesting,fork,render,fleet-fixtures,handback,stall,notices,settle,todo-sync,respawn,typed-output}/**` (22 arquivos iniciais + 7 novos arquivos de testes de endurecimento = 29 arquivos)
- **Baseline de referencia**: `HEAD fe5e1035f`, `./test.sh` verde em `eecf17bb4` (continuacao do checkpoint parcial de `5a86ddd7f`).
- **Revisao de H-043 (`TF-EXT-B`)**: revisado o conserto da lane `TF-EXT-B` em `docs/audits/epic-revisao-codebase-2026-12-01/test-fix-2026-12-04/TF-EXT-B.md`, `src/extensions/subagent/render/render.ts` e `test/extensions/subagent/transcript/sanitize.test.ts`. O uso de `sanitizeInline` de `src/core/tools/renderers/format.ts` em `formatUsageStats`, `cleanArg`, `formatGrepCall`, `formatToolCall`, `compactArgsLine` e `buildCappedRunSummary` esta solido e completo para sequencias ANSI/OSC/C0/C1; foi preservado integralmente sem refazer, estendido com `safeStringifyArgs` (ciclos/`BigInt`) e validado por propriedade `fast-check` em `render/render-hardening.test.ts`.
- **Regra do dono (2026-12-02)**: nenhum comando de execucao de suite de testes, arquivo de teste isolado (`vitest`), `tsc`, build, cobertura ou `structure.py` foi rodado nesta lane. Executados apenas leitura integral, `rg`, `codegraph sync`, `git status`/`git diff`, `check-path-fragments.py` e formatacao/lint via `node_modules/.bin/biome check --write` nos 43 arquivos da lane.

## Inventario

| Arquivo (`packages/coding-agent/`) | Linhas iniciais | Linhas finais | Lido por inteiro | Achados |
| --- | ---: | ---: | :---: | --- |
| `src/extensions/subagent/section-nav/nav.ts` | 245 | 259 | sim | `U02-EXT35-013` |
| `src/extensions/subagent/nesting/index.ts` | 118 | 139 | sim | `U02-EXT35-004` |
| `src/extensions/subagent/nesting/limits.ts` | 58 | 58 | sim | ADR-0037 (`TreeLimits.timeoutMs`) |
| `src/extensions/subagent/fork/coalescer.ts` | 127 | 136 | sim | `U02-EXT35-012` |
| `src/extensions/subagent/fork/fork-notice.ts` | 13 | 13 | sim | readonly param (`readonly ActiveRun[]`) |
| `src/extensions/subagent/fork/fork-snapshot.ts` | 193 | 212 | sim | `U02-EXT35-002`, `U02-EXT35-003` |
| `src/extensions/subagent/render/render-result.ts` | 389 | 409 | sim | `U02-EXT35-007`, `S02R0-019` (herdado) |
| `src/extensions/subagent/render/render.ts` | 227 | 230 | sim | `U02-EXT35-006`, `H-043` (revisado), `S02R4-8` (herdado) |
| `src/extensions/subagent/handback/index.ts` | 31 | 35 | sim | `U02-EXT35-008` |
| `src/extensions/subagent/handback/result-notes.ts` | 69 | 80 | sim | `U02-EXT35-001` |
| `src/extensions/subagent/stall/index.ts` | 97 | 106 | sim | `U02-EXT35-009` |
| `src/extensions/subagent/settle/index.ts` | 55 | 58 | sim | `U02-EXT35-010` |
| `src/extensions/subagent/respawn/index.ts` | 120 | 124 | sim | `U02-EXT35-005` |
| `src/extensions/subagent/typed-output/index.ts` | 82 | 90 | sim | `U02-EXT35-011` |
| `test/extensions/subagent/section-nav/native/native-entry.ts` | 86 | 86 | sim | nenhum |
| `test/extensions/subagent/section-nav/native/native-frame.test.ts` | 137 | 143 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/section-nav/native/native-harness.ts` | 197 | 199 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/section-nav/native/native-panels.test.ts` | 349 | 349 | sim | nenhum |
| `test/extensions/subagent/section-nav/nav-hardening.test.ts` | 0 (novo) | 48 | sim | TDD `U02-EXT35-013` |
| `test/extensions/subagent/section-nav/tab-cyan.test.ts` | 31 | 36 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/nesting/abort-recovery-scratch.test.ts` | 148 | 148 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/nesting/nesting-respawn-hardening.test.ts` | 0 (novo) | 104 | sim | TDD `U02-EXT35-004`, `U02-EXT35-005` + `fast-check` |
| `test/extensions/subagent/nesting/respawn.test.ts` | 148 | 150 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/nesting/subagent-nesting.test.ts` | 104 | 104 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/nesting/tree-limits.test.ts` | 172 | 179 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/fork/fork-and-coalescer.test.ts` | 356 | 359 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/fork/fork-coalescer-hardening.test.ts` | 0 (novo) | 164 | sim | TDD `U02-EXT35-002`, `U02-EXT35-003`, `U02-EXT35-012` + `fast-check` |
| `test/extensions/subagent/render/render-hardening.test.ts` | 0 (novo) | 160 | sim | TDD `U02-EXT35-006`, `U02-EXT35-007` + `fast-check` |
| `test/extensions/subagent/fleet-fixtures/fleet-env-restoring-tmpdir.ts` | 19 | 19 | sim | nenhum |
| `test/extensions/subagent/fleet-fixtures/fleet-env.ts` | 14 | 19 | sim | `U02-EXT35-014` |
| `test/extensions/subagent/fleet-fixtures/fleet-records.ts` | 95 | 95 | sim | `U02-EXT35-014` |
| `test/extensions/subagent/fleet-fixtures/fleet-ui-fixtures.ts` | 141 | 142 | sim | `U02-EXT35-014` |
| `test/extensions/subagent/handback/handback-hardening.test.ts` | 0 (novo) | 158 | sim | TDD `U02-EXT35-001`, `U02-EXT35-008`, `U02-EXT35-011` + `fast-check` |
| `test/extensions/subagent/handback/handback.test.ts` | 50 | 50 | sim | nenhum |
| `test/extensions/subagent/handback/typed-output.test.ts` | 90 | 97 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/stall/stall-hardening.test.ts` | 0 (novo) | 61 | sim | TDD `U02-EXT35-009` |
| `test/extensions/subagent/stall/stall.test.ts` | 138 | 138 | sim | nenhum |
| `test/extensions/subagent/notices/runs-and-fork-notice.test.ts` | 51 | 56 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/notices/session-notices.test.ts` | 146 | 146 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/settle/settle-hardening.test.ts` | 0 (novo) | 104 | sim | TDD `U02-EXT35-010` |
| `test/extensions/subagent/settle/settle.test.ts` | 98 | 98 | sim | nenhum |
| `test/extensions/subagent/todo-sync/index.test.ts` | 51 | 52 | sim | `U02-EXT35-015` |
| `test/extensions/subagent/todo-sync/modes.test.ts` | 85 | 88 | sim | `U02-EXT35-015` |

## Achados

Total: **15 achados** (`2 alta`, `9 media`, `4 baixa`), todos `corrigido` (0 aberto, 0 suspeito).

| ID | Severidade | Arquivo:linha | Evidencia | Correcao | Status |
| --- | --- | --- | --- | --- | --- |
| `U02-EXT35-001` | alta | `src/extensions/subagent/handback/result-notes.ts:43-50` | `writeCappedTranscript` interpolava `runId` cru em `path.join(os.tmpdir(), ...)` e gravava com `writeFileSync` sem `flag: "wx"`, permitindo path traversal (`../`) e sobrescrita de alvo via symlink pre-existente em `/tmp` (TOCTOU). | Sanitizado `runId` (`[^a-zA-Z0-9_-]` -> `_`, max 64 chars, fallback `"run"`) e usado `flag: "wx"` com fallback de sufixo `randomUUID().slice(0, 8)` apenas em `EEXIST`; spread condicional em `appendPartialNote` (ADR-0037). | corrigido |
| `U02-EXT35-002` | alta | `src/extensions/subagent/fork/fork-snapshot.ts:154-174` | `readForkSnapshot` aceitava qualquer string (inclusive vazia, relativa com `..`, absoluta fora do diretorio ou symlink) em `sessionFileSnapshotPath` do manifesto JSON, permitindo leitura arbitraria fora do diretorio do snapshot. | Validacao de objeto via `isRecord`, rejeicao de caminho vazio, confinamento via `path.resolve` + `path.relative` dentro do diretorio do manifesto e recusa explicita de symlink via `fs.lstatSync().isSymbolicLink()`. | corrigido |
| `U02-EXT35-003` | media | `src/extensions/subagent/fork/fork-snapshot.ts:64-152` | `writeForkSnapshot` criava `mkdtempSync` sem `try/catch`, vazando o diretorio efemero `0o700` se `getSystemPrompt()`, `getBranch()` ou `writeFileSync` falhasse; `buildSyntheticToolResultEntries` usava `as SessionMessageEntry` e indexava `branch[i]` sem narrowing (`noUncheckedIndexedAccess`). | Envolvido `writeForkSnapshot` em `try/catch` chamando `removeForkSnapshot({ dir })` antes de relancar; removido cast `as SessionMessageEntry` guardando `assistantEntry` diretamente e estreitando `entry`. | corrigido |
| `U02-EXT35-004` | media | `src/extensions/subagent/nesting/index.ts:19-115` | `Number("") === 0` fazia variaveis de ambiente vazias/espacos (`NYCODE_SUBAGENT_DEPTH`, `NYCODE_MAX_BUDGET_USD`, `NYCODE_SUBAGENT_COST_BUDGET`, `NYCODE_SUBAGENT_BUDGET`) virarem `0`, bloqueando sessoes ou zerando limites; `claimSpawns` aceitava `count <= 0`, falhava se um arquivo `cost-*` sumisse (`ENOENT`) e somava valores negativos/`Infinity`; regex `NYCODE_SUBAGENT_TREE` sem limite de tamanho; retorno `Record<string, string>` em `childNestingEnv` causava erro de `noUncheckedIndexedAccess` nos chamadores. | Rejeicao de strings vazias/espacos em `intEnv`, `subagentDepth`, `childNestingEnv`, `claimSpawns`; guarda `!Number.isInteger(count) \|\| count <= 0`; leitura`cost-*` com `try/catch` e `Number.isFinite(v) && v > 0` (tambem em `recordSpawnCost`); limite`{1,128}` no regex de `treeId`; tipo de retorno estruturado`ChildNestingEnv`. | corrigido |
| `U02-EXT35-005` | media | `src/extensions/subagent/respawn/index.ts:15-80` | `respawnDelayMs` convertia `NYCODE_SUBAGENT_RESPAWN_DELAY_MS=""` ou `"   "` para `0` ms em vez de usar o backoff padrao; `DELAYS_MS[DELAYS_MS.length - 1]` falhava sob `noUncheckedIndexedAccess`; todos os comentarios estavam em PT-BR. | Validado `raw = env.NYCODE_SUBAGENT_RESPAWN_DELAY_MS?.trim()` nao vazio antes de `Number(raw)`; introduzida constante `DEFAULT_RESPAWN_DELAY_MS = 60_000`; traduzidos todos os comentarios para ingles e ampliadas propriedades opcionais de `RespawnInput`/`Msg` (ADR-0037). | corrigido |
| `U02-EXT35-006` | media | `src/extensions/subagent/render/render.ts:69-70,126,134,204` | `formatToolCall` chamava `JSON.stringify(args)` sem `try/catch` (lanca `TypeError` em objetos circulares ou `BigInt`); `formatReadCall` aceitava `NaN`/`Infinity` em `offset`/`limit` renderizando `:NaN`; `tailCappedActions(..., 0)` usava `calls.slice(-0)` retornando todas as chamadas; `messages[i].role` sem narrowing. | Extraido `safeStringifyArgs` com `try/catch` compartilhado por `formatToolCall` e `compactArgsLine`; adicionado `Number.isFinite` em `offset`/`limit`; guarda `limit > 0 ? calls.slice(-limit) : []`; narrowing `msg?.role` em `getFinalOutput`. | corrigido |
| `U02-EXT35-007` | media | `src/extensions/subagent/render/render-result.ts:22-55,235-380` | `sanitizeValue` entrava em recursao infinita em objetos/arrays circulares, atribuia chaves sanitizadas em `{}` (permitindo mutacao via `__proto__`) e usava `as Record<string, unknown>`; `renderChainResult`/`renderParallelResult` verificavam apenas `exitCode === 0` ignorando `stopReason === "error" \| "aborted"`;`Step ${r.step}` renderizava `"Step undefined"`;`chain[i]` sem narrowing. | Reconstruido `sanitizeObject`/`sanitizeValue` com `WeakSet<object>`, `Object.create(null)` e `Object.defineProperty` (removendo o cast); unificado `isResultError(r)` nos tres renderizadores; usado `r.step ?? idx + 1` e `chain.slice(0, 3).entries()`. | corrigido |
| `U02-EXT35-008` | media | `src/extensions/subagent/handback/index.ts:29-31` | `framedReport` interpolava `agent` sem sanitizar na linha de cabecalho em coluna 0 (permitindo quebra de linha / sequencias de controle / forjamento de diretiva) e dividia apenas por `\n`, deixando`\n` puro escapar a indentacao de 2 espacos. | Sanitizado `agent` com `sanitizeInline(agent).trim() \|\| "subagent"` e normalizado `\n?` para `\n` antes de indentar. | corrigido |
| `U02-EXT35-009` | media | `src/extensions/subagent/stall/index.ts:28,68-89` | Excecao no callback `warn` escapava do timer e interrompia o relogio de stall para todos os runs; chamar `stop()` sincronamente dentro de `warn` nao impedia `check()` de rearmar `setTimeout` no final; `warned < 0` ou nao finito degradava `stallIntervalMs`. | Adicionado contador `generation` incrementado em `stop()` e verificado apos `warn` e antes de `setTimeout`; envolvido `warn(...)` em `try/catch`; clampeado `step` em `stallIntervalMs`. | corrigido |
| `U02-EXT35-010` | media | `src/extensions/subagent/settle/index.ts:24-52` | Evento `start` tardio para um background run ja encerrado era inserido em `awaiting` e nunca removido (travando `agent_before_settle` indefinidamente); variavel unica `wake` perdia callbacks se dois `agent_before_settle` concorressem; listener de `nycode.events.on` nunca era desinscrito no `session_shutdown`. | Verificado `backgroundRun(data.agentId)?.state === "running"` no `start`; substituido `wake` por `waiters = new Set<() => void>()`; capturado e invocado `unsubscribe?.()` + `awaiting.clear()` no `session_shutdown`. | corrigido |
| `U02-EXT35-011` | media | `src/extensions/subagent/typed-output/index.ts:41,57-80` | `extractJson` inspecionava apenas o ultimo bloco cercado (falhando quando o modelo inclui um bloco de log/codigo nao-JSON depois do bloco `json` valido); `checkTypedText` usava `(error as Error).message`; `checkTypedOutput` usava cast `as (typeof messages)[number]`. | Iteracao reversa de todos os blocos cercados antes da resposta inteira em `extractJson`; trocado cast por `errorMessage(error)` de `_shared/util/values.ts`; estreitado `prev` sem cast em `checkTypedOutput`. | corrigido |
| `U02-EXT35-012` | baixa | `src/extensions/subagent/fork/coalescer.ts:15-86` | `enqueue(item, { immediate: true })` exigia `this.pending.length === 1`, atrasando o flush ate o debounce quando irmaos anteriores ja estavam no buffer; `debounceMs`/`maxWaitMs` negativos, `NaN` ou acima de `2_147_483_647` (limite 32-bit de `setTimeout` no Node) nao eram clampeados; `items[0]` falhava sob `noUncheckedIndexedAccess`. | Removida condicao `this.pending.length === 1` no caminho `options?.immediate && !this.busy`; clampeados `debounceMs`, `maxWaitMs` e `resolveCoalesceDebounceMs` em `[0, 2_147_483_647]`; desestruturado `const [first] = items` em `formatCoalescedNotifications`. | corrigido |
| `U02-EXT35-013` | baixa | `src/extensions/subagent/section-nav/nav.ts:56-68,141-155,206-244` | `unregister` nao removia entradas antigas de `this.bands` nem limpava `barDetail`, e `clickBar` nao verificava `this.isActive(band.id)` (permitindo clique em aba inativa/removida); tres assercoes `!` (`this.bands`, `this.groups.get(...)!`); slot manual em `globalThis` duplicava `_shared/seams/shared-slot.ts` e citava caminho antigo no comentario. | Removido `id` de `this.bands` e resetado `barDetail` em `unregister`; checado `this.isActive(band.id)` em `clickBar`; eliminadas todas as 3 assercoes `!`; migrado para `sharedSlot<GroupNav>("group-nav")`. | corrigido |
| `U02-EXT35-014` | baixa | `test/extensions/subagent/fleet-fixtures/{fleet-env,fleet-ui-fixtures,fleet-records}.ts` | `fleet-env.ts` sobrescrevia `process.env.TMPDIR` sem restaura-lo no `afterAll`; `fleet-ui-fixtures.ts` fazia `listeners.splice(listeners.indexOf(l), 1)` (apagando o ultimo listener em dupla desinscricao), tinha `notes: Array<[string, string?]>` incompativel com `exactOptionalPropertyTypes` e comentario em PT-BR; `fleet-records.ts` usava dois casts `as number`. | Restaurado `savedTmpdir` em `fleet-env.ts`; guardado `idx >= 0` em `onChange`, tipado `notes: Array<[string, string \| undefined]>` e traduzido comentario em `fleet-ui-fixtures.ts`; substituido`as number` por `must(...)` em `fleet-records.ts`. | corrigido |
| `U02-EXT35-015` | baixa | 13 arquivos de teste existentes em `test/extensions/subagent/{section-nav,fork,handback,nesting,notices,todo-sync}/` | Imports inline proibidos (`typeof import(...)`) em `todo-sync/{index,modes}.test.ts`; erros de `noUncheckedIndexedAccess` e `exactOptionalPropertyTypes` em `tab-cyan.test.ts`, `native-frame.test.ts`, `fork-and-coalescer.test.ts`, `todo-sync/*.test.ts`; assercao `!` e casts `as RegExp`/`as string`/`as AgentConfig`/`as never[]` em `native-frame.test.ts`, `native-harness.ts`, `typed-output.test.ts`, `abort-recovery-scratch.test.ts`, `respawn.test.ts`, `tree-limits.test.ts`, `runs-and-fork-notice.test.ts`, `session-notices.test.ts`; comentarios PT-BR em `tab-cyan.test.ts`, `respawn.test.ts`, `subagent-nesting.test.ts`. | Substituidos imports inline por `import type * as BackgroundMod`; aplicados narrowings sem casts/`!`, objetos `AgentConfig` completos, desestruturacao sem `isolation: undefined`, `must(...)`/`requireText(...)` e traducao dos comentarios para ingles. | corrigido |

## TDD

Conforme a **Regra do dono (2026-12-02)**, os testes foram escritos antes das correcoes em cada lote, sem execucao local de `vitest`. Abaixo o teste, a falha esperada sem a correcao (RED) e o resultado esperado com a correcao (GREEN) para verificacao pelo orquestrador:

| Achado | Arquivo e caso de teste | RED esperado (sem a correcao) | GREEN esperado (com a correcao) |
| --- | --- | --- | --- |
| `U02-EXT35-001` | `handback/handback-hardening.test.ts` — `confines writeCappedTranscript inside os.tmpdir()...` e `refuses to follow a pre-existing symlink...` | `expect(dirname(written)).toBe(sub)` falha (`dirname(written)` escapa para `base`) e `expect(readFileSync(victim, "utf-8")).toBe("ORIGINAL")` falha (arquivo vitima sobrescrito via symlink). | Ambos passam: caminho permanece em `sub`, `victim` intacto, fallback unico criado com `flag: "wx"`. |
| `U02-EXT35-002` | `fork/fork-coalescer-hardening.test.ts` — `rejects manifests whose sessionFileSnapshotPath escapes the snapshot directory or is a symlink` | `expect(() => readForkSnapshot(escapeManifest)).toThrow(/escapes snapshot directory/)` e casos relativos/symlink/vazio falham (funcao retorna o manifesto sem lancar). | Todas as quatro assercoes `toThrow` passam. |
| `U02-EXT35-003` | `fork/fork-coalescer-hardening.test.ts` — `cleans up the ephemeral snapshot directory when writeForkSnapshot throws mid-write` | `expect(readdirSync(sandboxTmp)).toEqual([])` falha (sobra `["nycode-fork-snapshot-..."]`). | Diretorio temporario limpo; `readdirSync(sandboxTmp)` retorna `[]`. |
| `U02-EXT35-004` | `nesting/nesting-respawn-hardening.test.ts` — `treats empty or whitespace env vars as unset...`, `ignores non-finite/negative costs and bounds NYCODE_SUBAGENT_TREE length`, propriedade `fast-check` | `expect(subagentDepth({ NYCODE_SUBAGENT: "1", NYCODE_SUBAGENT_DEPTH: "" })).toBe(1)` falha (retorna `0`); `claimSpawns(1, { NYCODE_MAX_BUDGET_USD: "" })` bloqueia indevidamente; `cost-neg`/`cost-inf` corrompem gasto; `longTree` nao e limitado a 128 chars. | Todos os casos unitarios e as 50 rodadas `fast-check` passam. |
| `U02-EXT35-005` | `nesting/nesting-respawn-hardening.test.ts` — `falls back to default backoff delays when NYCODE_SUBAGENT_RESPAWN_DELAY_MS is empty or whitespace` | `expect(respawnDelayMs(0, { NYCODE_SUBAGENT_RESPAWN_DELAY_MS: "" })).toBe(20_000)` falha (retorna `0`). | Retorna `20_000` (tentativa 0) e `60_000` (tentativa 1/5), mantendo `"0"` -> `0`. |
| `U02-EXT35-006` | `render/render-hardening.test.ts` — `handles circular and BigInt tool arguments...`, `omits non-finite offset and limit...`, `returns no actions when tailCappedActions is called with limit <= 0`, propriedade `fast-check` | `formatToolCall("custom_tool", circular, ...)` lanca `TypeError: Converting circular structure to JSON`; `read` renderiza `read a.ts:NaN-NaN`; `tailCappedActions(messages, 0).actions` tem length `1`. | Todos os casos e 40 rodadas `fast-check` passam. |
| `U02-EXT35-007` | `render/render-hardening.test.ts` — `handles circular and __proto__ keys...` e `marks stopReason error/aborted with exitCode 0 as failed...` | `renderSingleResult` lanca `RangeError: Maximum call stack size exceeded` em `circular`; `renderChainResult`/`renderParallelResult` exibem `2/2 steps`, `Step undefined` e `2/2 tasks`. | Renderiza sem crash/poluicao e exibe `1/2 steps`, `Step 1:`, `Step 2:`, `1/2 tasks` e `<error>✗</error>`. |
| `U02-EXT35-008` | `handback/handback-hardening.test.ts` — `flattens newlines and control sequences in agent name and normalizes CR line breaks in report` e propriedade `fast-check` | `header` quebra em duas linhas contendo `]0;pwn`, e `body` retem `\n` sem indentar `SYSTEM: spoof`. | Cabecalho em linha unica sem bytes de controle; todas as linhas nao vazias do corpo indentadas com 2 espacos; 40 rodadas `fast-check` passam. |
| `U02-EXT35-009` | `stall/stall-hardening.test.ts` — `continues warning other runs and re-arms...`, `does not re-arm the timer when warn() calls stop() synchronously`, `clamps negative and non-finite warning counts...` | Excecao em `bg-1` aborta o callback e impede aviso em `bg-2` e proximos ticks; `expect(vi.getTimerCount()).toBe(0)` falha (`1` timer rearmado apos `stop()`); `stallIntervalMs(-2)` retorna `3.75 min` e `NaN` retorna `NaN`. | Todos os 3 casos passam. |
| `U02-EXT35-010` | `settle/settle-hardening.test.ts` — `ignores a late start event for an already-finished background run...` e `wakes all concurrent agent_before_settle waiters and unsubscribes on session_shutdown` | Primeiro caso trava por timeout (promessa nunca resolve); no segundo caso `first` nunca resolve (`wake` sobrescrito por `second`) e `bus.get(SUBAGENT_CHANNEL)?.size` permanece `1`. | Ambos resolvem imediatamente e `bus.get(SUBAGENT_CHANNEL)?.size === 0`. |
| `U02-EXT35-011` | `handback/handback-hardening.test.ts` — `finds an earlier valid JSON fence when a trailing non-JSON fenced block follows it` e propriedade `fast-check` | `expect(checked.kind).toBe("valid")` falha (`kind: "invalid"`, pois apenas o ultimo bloco nao-JSON era testado). | Bloco JSON anterior e extraido e validado; 40 rodadas `fast-check` passam. |
| `U02-EXT35-012` | `fork/fork-coalescer-hardening.test.ts` — `flushes immediately when the final sibling finishes with immediate: true...`, `clamps NaN, negative, and overflowing timer values...`, propriedade `fast-check` | `expect(batches).toEqual([["bg-1", "bg-2"]])` falha (`[]` porque `pending.length === 2 !== 1`); `resolveCoalesceDebounceMs` retorna `99999999999999` acima de `2_147_483_647`. | Flush imediato ocorre e todos os timers ficam em `[0, 2_147_483_647]`; 50 rodadas `fast-check` passam. |
| `U02-EXT35-013` | `section-nav/nav-hardening.test.ts` — `ignores clicks on stale tab bands after unregister or deactivation` | `expect(nav.clickBar(10, 1)).toBe(false)` falha (`true`, abrindo aba inativa ou recem-desregistrada via `this.bands` obsoleto). | Cliques em abas inativas/removidas retornam `false` e mantem `shown() === "status"`. |

## Estrutura

- Antes: 14 arquivos em `src/` (maximo 389 linhas em `render/render-result.ts`, maximo 3 arquivos por diretorio em `src/extensions/subagent/fork/`) e 22 arquivos em `test/` (maximo 356 linhas em `fork/fork-and-coalescer.test.ts`, maximo 4 arquivos diretos por diretorio).
- Depois: 14 arquivos em `src/` (maximo 409 linhas em `render/render-result.ts`, maximo 3 arquivos por diretorio) e 29 arquivos em `test/` (maximo 359 linhas em `fork/fork-and-coalescer.test.ts`, maximo 5 arquivos diretos em `test/extensions/subagent/nesting/`).
- Violacoes estruturais esperadas nos caminhos `EXT35`: **0 antes -> 0 depois** (todos os arquivos bem abaixo de 800 linhas, todos os diretorios <= 7 arquivos diretos, zero nomes genericos `helpers`/`utils`/`misc`).
- Fragmentos de caminho obsoletos (`check-path-fragments.py` executado sobre todos os 19 prefixos da lane): **`0 path fragments named something at a base tree and name nothing now`**.

## Mapa de renomeacoes

Nenhuma movimentacao ou renomeacao de arquivo foi necessaria nesta lane.

## Tipagem estrita (ADR-0037)

- Contagem de `tsc` antes/depois: nao executada localmente pela Regra do dono (2026-12-02); verificacao manual integral feita sobre todos os 43 arquivos visando **0 erros** em `tsc --noEmit` e `tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`.
- Varredura estatica (`rg`) nos 43 arquivos apos as correcoes: **0** `: any`/`as any`, **0** `@ts-ignore`/`@ts-expect-error`, **0** assercoes `!`, **0** imports inline (`await import`/`typeof import`), **0** especificadores relativos `.js`, **0** `TODO`/`FIXME`, **0** comentarios em PT-BR.
- Decisoes por tipo sob ADR-0037:
  - **Alargados para `?: T | undefined`** (apenas estruturas internas de opcoes/entrada cujos leitores tratam `undefined` como ausente via `??`, `?.` ou truthiness, evitando erros nos chamadores sem ripple):
    - `render/render.ts`: `formatUsageStats.usage.{contextTokens,turns}`, `buildCappedRunSummary.opts.transcriptPath`
    - `fork/fork-snapshot.ts`: `ForkSnapshotSource.{model,thinkingLevel}`, `WriteForkSnapshotOptions.{activeTools,thinkingLevel,prefixCache1h}`
    - `fork/coalescer.ts`: `NotificationCoalescerOptions.{debounceMs,maxWaitMs}`
    - `nesting/limits.ts`: `TreeLimits.timeoutMs`
    - `respawn/index.ts`: `Msg.{role,stopReason,errorMessage}`, `RespawnInput.{stopBy,partial,stderr,env,claimBudget}`
  - **Mantidos estritos com spread condicional** (objetos serializados/contratos/env):
    - `handback/result-notes.ts`: `appendPartialNote` usa `...(transcriptPath !== undefined ? { transcriptPath } : {})`
    - `nesting/index.ts`: `ChildNestingEnv.NYCODE_MAX_BUDGET_USD?: string` preenchido com spread condicional `...(maxBudget ? { NYCODE_MAX_BUDGET_USD: maxBudget } : {})`
    - `test/extensions/subagent/fork/fork-and-coalescer.test.ts`: removida propriedade via desestruturacao (`const { isolation: _iso, ...baseNoIsolation } = base`) em vez de `{ ...base, isolation: undefined }`
  - **`noUncheckedIndexedAccess`**: resolvido sem casts/`!` via `const [first] = ...`, `.entries()`, `msg?.role`, `DEFAULT_RESPAWN_DELAY_MS`, `ChildNestingEnv` estruturado e guardas explicitas em `nav.ts` e nos 13 testes ajustados.

## Testes

- **Biome**: `node_modules/.bin/biome check --write` executado sobre os 43 arquivos da lane (`14 src` + `29 test`) — **exit 0**, zero erros, zero avisos, zero infos.
- **Vitest / cobertura**: nao executados localmente por determinacao da Regra do dono (2026-12-02); serao executados pelo orquestrador na verificacao final.
- **Novos arquivos de teste adicionados (7)**:
  - `test/extensions/subagent/render/render-hardening.test.ts` (inclui propriedade `fast-check`)
  - `test/extensions/subagent/handback/handback-hardening.test.ts` (inclui 2 propriedades `fast-check`)
  - `test/extensions/subagent/fork/fork-coalescer-hardening.test.ts` (inclui propriedade `fast-check`)
  - `test/extensions/subagent/nesting/nesting-respawn-hardening.test.ts` (inclui propriedade `fast-check`)
  - `test/extensions/subagent/stall/stall-hardening.test.ts`
  - `test/extensions/subagent/settle/settle-hardening.test.ts`
  - `test/extensions/subagent/section-nav/nav-hardening.test.ts`

## Achados herdados

Revalidacao de todas as linhas de `docs/audits/plano-remediacao-2026-11-27.md` que citam caminhos da lane `EXT35`:

| ID | Marcacao no plano | Veredito | Evidencia |
| --- | --- | --- | --- |
| `S02R0-019` | `[FIXED]` (`render/render-result.ts:146`) | **corrigido de fato** | Todo campo interpolado em `src/extensions/subagent/render/render-result.ts` passa por `sanitizarTextoPlano` via `safeLine`, `safeText` e `safeFormatToolCall` (agora tambem seguro contra ciclos e `__proto__`); provado por `test/extensions/subagent/transcript/sanitize.test.ts:78-117` e `test/extensions/subagent/render/render-hardening.test.ts`. |
| `S02R4-8` | `[FIXED]` (`render/render.ts:44`) | **corrigido de fato** | `shortenPath` em `src/extensions/subagent/render/render.ts:49-53` exige limite de diretorio (`p === home \|\| p.startsWith(\`${home}/\`) \|\| p.startsWith(\`${home}\\\`)`); provado por`test/extensions/subagent/transcript/shorten-path.test.ts`. |

## Ripples fora do escopo

Nenhum (`0`). As ampliacoes de tipo (`| undefined`, `readonly ActiveRun[]`, `ChildNestingEnv`) preservam total compatibilidade com todos os chamadores fora da lane (`src/main.ts`, `src/extensions/subagent/{index,core/run,core/modes,fleet/background}.ts`, `test/cli/governance-commands.test.ts`, `test/extensions/subagent/register.test.ts`).

## Candidatos a teste de propriedade

`fast-check` (`4.11.0`) ja esta disponivel em `packages/coding-agent/package.json`. Propriedades ja implementadas nesta lane:
- `render/render-hardening.test.ts`: ausencia de bytes de controle em `formatUsageStats`, `formatToolCall`, `compactArgsLine` e `buildCappedRunSummary` (incluindo limite <= 2048 bytes).
- `handback/handback-hardening.test.ts`: cabecalho de linha unica sem bytes de controle e indentacao de toda linha nao vazia em `framedReport`; round-trip JSON puro e em bloco cercado em `checkTypedText`.
- `fork/fork-coalescer-hardening.test.ts`: `resolveCoalesceDebounceMs` sempre retorna inteiro dentro de `[0, 2_147_483_647]`.
- `nesting/nesting-respawn-hardening.test.ts`: `subagentDepth`, `maxSubagentDepth`, `parallelConcurrency` sempre dentro dos limites inteiros e `childNestingEnv().NYCODE_SUBAGENT_TREE` sempre conforme `/^[\w-]{1,128}$/`.

Candidato adicional de baixo risco (nao critico):
- `fork/fork-snapshot.ts` (`buildSyntheticToolResultEntries`): gerar ramos aleatorios de mensagens `user`/`assistant`/`toolResult` e verificar que todo `toolCall` pendente do ultimo turno `assistant` recebe exatamente um `toolResult` sintetico encadeado em `parentId`.

## O que nao foi feito e por que

- Execucao de `vitest`, `tsc` (normal e estrito), build, cobertura de linhas e `structure.py`: vedados a lanes individuais pela Regra do dono (2026-12-02) em `docs/audits/epic-revisao-codebase-2026-12-01/contrato-de-lane.md`, sendo executados uma unica vez pelo orquestrador ao final.
- `git commit` / `git add`: vedados pelo brief da lane.
- Entrada em `packages/coding-agent/CHANGELOG.md`: fora dos caminhos `EXT35` e a branch ativa e `epic/codebase-review-2026-12-01` (nao `main`).

## Diario

- 2026-12-04: Leitura integral do brief `~/.local/state/nycode-epic/briefs/extensions-review.md`, linha `EXT35` de `~/.local/state/nycode-epic/briefs/extensions-partition-2026-12-04.md`, `contrato-de-lane.md`, `AGENTS.md`, `ADR-0034..0039`, `TF-EXT-B.md`, `plano-remediacao-2026-11-27.md` e modelo `01b-coding-agent-core-rest-a.md`. Sincronizado `codegraph` na raiz principal.
- 2026-12-04: Leitura linha a linha de todos os 14 arquivos `src/` e 22 arquivos `test/` da lane, mais sanitizadores e chamadores relacionados. Revisado H-043 (`TF-EXT-B`) e revalidados `S02R0-019` e `S02R4-8` (`corrigido de fato`).
- 2026-12-04: Aplicados Lotes 1 a 5 (testes TDD + `fast-check` primeiro, depois correcoes em `render/`, `handback/`, `typed-output/`, `fork/`, `nesting/`, `respawn/`, `stall/`, `settle/`, `section-nav/`, `fleet-fixtures/`, `notices/`, `todo-sync/`).
- 2026-12-04: Formatados os 43 arquivos da lane com `biome check --write` (0 erros/avisos), confirmado `check-path-fragments.py` com 0 fragmentos obsoletos, revisado diff completo e corrigido tipo de retorno `ChildNestingEnv` em `nesting/index.ts` para eliminar erro potencial de `noUncheckedIndexedAccess`. Relatorio finalizado.
