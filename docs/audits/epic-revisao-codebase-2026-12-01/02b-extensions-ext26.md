# Revisao de codigo — EXT26 (`extensions/claude-hooks`, `extensions/todo`, `extensions/goal`)

Escopo: `packages/coding-agent/{src,test}/extensions/{claude-hooks,todo,goal}/**` (56 arquivos de codigo iniciais -> 57 arquivos finais, 12.700 linhas; 1 README + 8 fixtures JSON/MD).
Worktree: `~/source/nycode-epic-codebase-review` (HEAD `5a86ddd7f`, `./test.sh` verde em `a0883ea11`).
Prefixo de achados: `U02-EXT26`.
Regra ativa: OWNER RULE (2026-12-02) — somente leitura, edicao de codigo/testes e `biome check --write` nos arquivos da lane; sem rodar `vitest`, `tsc`, `build`, cobertura ou `structure.py`.

## Inventario

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| `src/extensions/claude-hooks/bridge/compaction-events.ts` | 118 | sim | U02-EXT26-014 |
| `src/extensions/claude-hooks/bridge/env-file.ts` | 207 | sim | U02-EXT26-009, U02-EXT26-014 |
| `src/extensions/claude-hooks/bridge/fs-worktree-events.ts` | 361 | sim | U02-EXT26-014 |
| `src/extensions/claude-hooks/bridge/ralph-stop.ts` | 19 | sim | — |
| `src/extensions/claude-hooks/bridge/stop-events.ts` | 232 | sim | U02-EXT26-014 |
| `src/extensions/claude-hooks/bridge/tool-events.ts` | 336 | sim | U02-EXT26-014 |
| `src/extensions/claude-hooks/claude-tools.ts` | 271 | sim | U02-EXT26-014 |
| `src/extensions/claude-hooks/config.ts` | 612 | sim | U02-EXT26-010, U02-EXT26-014 |
| `src/extensions/claude-hooks/decisions.ts` | 621 | sim | U02-EXT26-011, U02-EXT26-014 |
| `src/extensions/claude-hooks/index.ts` | 738 | sim | U02-EXT26-010, U02-EXT26-012, U02-EXT26-014 |
| `src/extensions/claude-hooks/internal/core-notes.ts` | 133 | sim | U02-EXT26-014 |
| `src/extensions/claude-hooks/internal/registry.ts` | 21 | sim | — |
| `src/extensions/claude-hooks/lifecycle.ts` | 216 | sim | U02-EXT26-014 |
| `src/extensions/claude-hooks/matcher.ts` | 274 | sim | U02-EXT26-014 |
| `src/extensions/claude-hooks/runners.ts` | 789 | sim | U02-EXT26-013, U02-EXT26-014 |
| `src/extensions/goal/evaluator-model.ts` | 48 | sim | U02-EXT26-008 |
| `src/extensions/goal/evaluator-retry.ts` | 40 | sim | limpeza de listener de abort |
| `src/extensions/goal/guided.ts` | 38 | sim | U02-EXT26-007 |
| `src/extensions/goal/index.ts` | 772 | sim | U02-EXT26-004, U02-EXT26-006; extracao `ui/panel.ts`; tipagem estrita |
| `src/extensions/goal/session-prefix.ts` | 58 | sim | tipagem estrita |
| `src/extensions/goal/session.ts` | 223 | sim | U02-EXT26-003, U02-EXT26-005; tipagem estrita |
| `src/extensions/goal/stall.ts` | 33 | sim | — |
| `src/extensions/goal/ui/panel.ts` | 57 | sim | novo (extraido de `src/extensions/goal/index.ts`) |
| `src/extensions/todo/external.ts` | 49 | sim | tipagem estrita |
| `src/extensions/todo/index.ts` | 691 | sim | U02-EXT26-001; tipagem estrita |
| `src/extensions/todo/model-gate.ts` | 63 | sim | — |
| `src/extensions/todo/plan-link.ts` | 63 | sim | — |
| `src/extensions/todo/stale-reminder.ts` | 122 | sim | — |
| `src/extensions/todo/status.ts` | 82 | sim | tipagem estrita |
| `src/extensions/todo/turn-check.ts` | 119 | sim | U02-EXT26-002; tipagem estrita |
| `test/extensions/claude-hooks/bridge/events-and-env-file.test.ts` | 346 | sim | U02-EXT26-009/012 (TDD + fc); tipagem estrita |
| `test/extensions/claude-hooks/bridge/hook-rewrite-recheck.test.ts` | 170 | sim | — |
| `test/extensions/claude-hooks/bridge/ralph-stop.test.ts` | 145 | sim | — |
| `test/extensions/claude-hooks/defaults/default-hooks.test.ts` | 235 | sim | — |
| `test/extensions/claude-hooks/defer-and-semaphore.test.ts` | 189 | sim | tipagem estrita |
| `test/extensions/claude-hooks/hook-diag.test.ts` | 105 | sim | tipagem estrita |
| `test/extensions/claude-hooks/hook-on-failure.test.ts` | 102 | sim | tipagem estrita |
| `test/extensions/claude-hooks/hook-sources.test.ts` | 128 | sim | U02-EXT26-010 (TDD); tipagem estrita |
| `test/extensions/claude-hooks/hooks.test.ts` | 421 | sim | U02-EXT26-011/013 (TDD + fc) |
| `test/extensions/claude-hooks/http-hook-cap.test.ts` | 105 | sim | — |
| `test/extensions/claude-hooks/internal/core-notes.test.ts` | 186 | sim | — |
| `test/extensions/claude-hooks/internal/internal-hook.test.ts` | 72 | sim | — |
| `test/extensions/claude-hooks/output/hook-output-and-stop.test.ts` | 111 | sim | U02-EXT26-013 (TDD) |
| `test/extensions/claude-hooks/updated-tool-output.test.ts` | 25 | sim | — |
| `test/extensions/goal/goal-budget.test.ts` | 120 | sim | U02-EXT26-003/005/007 (TDD + fc) |
| `test/extensions/goal/goal-checks.test.ts` | 202 | sim | — |
| `test/extensions/goal/goal-lifecycle.test.ts` | 786 | sim | U02-EXT26-003/004/006 (TDD); tipagem estrita |
| `test/extensions/goal/goal-plan-exclusion.test.ts` | 102 | sim | tipagem estrita |
| `test/extensions/goal/output-limit.test.ts` | 62 | sim | tipagem estrita |
| `test/extensions/todo/external.test.ts` | 153 | sim | tipagem estrita |
| `test/extensions/todo/plan/plan-link.test.ts` | 43 | sim | tipagem estrita |
| `test/extensions/todo/plan/plan-sync.test.ts` | 139 | sim | tipagem estrita |
| `test/extensions/todo/plan/todo-progress.test.ts` | 90 | sim | — |
| `test/extensions/todo/stale-reminder.test.ts` | 247 | sim | tipagem estrita |
| `test/extensions/todo/todo-collapse.test.ts` | 397 | sim | tipagem estrita |
| `test/extensions/todo/todo-status.test.ts` | 412 | sim | U02-EXT26-001 (TDD + fc); tipagem estrita |
| `test/extensions/todo/turn-check.test.ts` | 201 | sim | U02-EXT26-002 (TDD); tipagem estrita |

## Achados

| ID | Severidade | Arquivo | Problema | Resolucao | Status |
| --- | --- | --- | --- | --- | --- |
| `U02-EXT26-001` | media | `src/extensions/todo/index.ts` | `reconstructState` aceitava `nextId` ausente, `NaN`, `< 1` ou `<= maxId` de snapshots corrompidos, causando colisao de IDs em criacoes subsequentes. | `replayNextId` agora valida numero finito inteiro e faz clamp para `Math.max(candidate, maxId + 1)`. | corrigido |
| `U02-EXT26-002` | media | `src/extensions/todo/turn-check.ts` | Snapshot de todos lia `Record<string, any>` sem validar entradas numericas/estrutura, permitindo itens corrompidos e atribuicao de `planStep: undefined`. | Substituido `any` por `Record<string, unknown>` + `isRecord`, iteracao via `branch.entries()`, descarte de itens sem `id` numerico finito e spread condicional de `planStep`. | corrigido |
| `U02-EXT26-003` | alta | `src/extensions/goal/session.ts` | `lastGoalEntry` descartava `data.budget` ao restaurar sessao (violando o contrato de que o orcamento sobrevive ao `--resume`) e nao validava campos de `GoalState`. | Validacao completa de `GoalState` e restauracao validada de `budget` (`tokens`, `timeMs`, `maxIdleTurns`, `verify`, `audit`). | corrigido |
| `U02-EXT26-004` | alta | `src/extensions/goal/index.ts` | Quando `--verify` nao era aprovado (recusado no confirm ou modo headless), `active.budget.verify` permanecia gravado em memoria e persistido em `GOAL_ENTRY`. | `effectiveBudget` remove `verify` quando o comando nao e aprovado antes de atribuir `active` e persistir o estado. | corrigido |
| `U02-EXT26-005` | media | `src/extensions/goal/session.ts` | `parseGoalArgs` aceitava valores fracionarios positivos como `--budget-tokens 0.5` / `--max-idle-turns 0.5`, que sofriam `Math.floor` para `0` e desabilitavam o limite. | Rejeita valores cujo `Math.floor(value) < 1`. | corrigido |
| `U02-EXT26-006` | media | `src/extensions/goal/index.ts` | `session_start` nao chamava `stopRetry()` nem `running.clear()`, vazando `turnRetries` e subagentes de uma sessao anterior em modo RPC. | `session_start` reinicia retries (`stopRetry()`) e limpa `running`; `evaluator-retry.ts` remove o listener `"abort"` ao resolver o timer. | corrigido |
| `U02-EXT26-007` | media | `src/extensions/goal/guided.ts` | `composeGoalArgs` gerava prefixo `". "` com objetivo vazio e usava cast `as "" \| "k" \| "m"`. | Filtra segmentos vazios antes de juntar e remove o cast. | corrigido |
| `U02-EXT26-008` | baixa | `src/extensions/goal/evaluator-model.ts` | `version()` retornava `number[]`, falhando sob `noUncheckedIndexedAccess` ao comparar `[0]` e `[1]`. | Tipado como tupla `[number, number]`. | corrigido |
| `U02-EXT26-009` | alta | `src/extensions/claude-hooks/bridge/env-file.ts` | (1) `parseValue` aceitava aspa simples solta quando misturada a um escape `'\''` valido (`FOO='a'\''b'c'`); (2) `readAndRemoveEnvFile` usava `statSync`/`readFileSync` (seguindo symlinks, bloqueando em FIFOs e lendo arquivo inteiro em memoria antes de fatiar); (3) chaves `__proto__`/`constructor`/`prototype` nao estavam bloqueadas. | Split em `'\''` rejeitando qualquer `'` remanescente; leitura com `O_RDONLY \| O_NOFOLLOW`,`fstatSync(fd).isFile()` e `readSync` limitado a `MAX_ENV_FILE_BYTES`; bloqueio de`__proto__`/`constructor`/`prototype` em `EXTRA_BLOCKED_ENV_RE`. | corrigido |
| `U02-EXT26-010` | alta | `src/extensions/claude-hooks/config.ts`, `src/extensions/claude-hooks/index.ts` | Chaves de prototipo (`toString`, `constructor`, `__proto__`) em `hooks` faziam `...(config[event] ?? [])` lancar `TypeError: not iterable` e derrubavam o carregamento do arquivo; `isUsableMatcher` aceitava arrays (`[]`) como `HookMatcher`. | Bloqueio de chaves de prototipo e leitura com `Object.hasOwn(config, event)` em `mergeHooksJson` e `mergeNonManagedHooks`; `isUsableMatcher` exige `isRecord(entry)`. | corrigido |
| `U02-EXT26-011` | alta | `src/extensions/claude-hooks/decisions.ts` | `tryParseJson` fazia cast sem validar tipos dos campos externos; `reason`/`stopReason`/`systemMessage`/`additionalContext` nao-string lancavam `TypeError: text.replace is not a function` em `sanitizeHookFeedback`/`sanitizeHookContext`; `runUserPromptSubmit` duplicava `failClosedVerdict` e `capHookContext` nao tratava erro de disco. | Validacao de todos os campos na fronteira em `tryParseJson` (`ParsedHookJson`), reuso de `failClosedVerdict` em `runUserPromptSubmit`, `flag: "wx"` + `try/catch` em `capHookContext`. | corrigido |
| `U02-EXT26-012` | media | `src/extensions/claude-hooks/index.ts` | `SessionStart` em `session_start` executava `commands` diretamente sem `passesIfFilter(command, undefined)`, permitindo que hooks com `if` disparassem fora de eventos de tool (inconsistente com `SessionStart` pos-compactacao, `SessionEnd` e demais eventos). | Despacho via `runNotifyHooks(commands, payload, boundRunner(ctx))`. | corrigido |
| `U02-EXT26-013` | media | `src/extensions/claude-hooks/runners.ts` | (1) `child.on("close")` convertia `code === null` (processo morto por sinal como `SIGKILL`/`SIGSEGV`) em `code: 0` (allow silencioso); (2) `lookupPath` lia propriedades herdadas de `Object.prototype` (`constructor`, `toString`); (3) `timeout: Infinity` passava por `declared > 0`; (4) `createConcurrencyLimit(0)` fazia deadlock; (5) `runHttpHook` recriava `new Set(globalAllowedEnvVars)` dentro do `.filter()`. | `code: code ?? (signal ? 1 : 0)`; guarda `Object.hasOwn` + `Reflect.get` em `lookupPath`; `Number.isFinite(declared)` em `timeoutMs`/`sessionEndTimeoutMs`; clamp `Math.max(1, Math.floor(max))` em `createConcurrencyLimit`; hoist de `globalSet`. | corrigido |
| `U02-EXT26-014` | media | `src/extensions/claude-hooks/**` | Violacoes de `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, ADR-0037 (`queue.shift()!`, casts `as`, `: any` em testes), `"regex" in compiled` em uniao tipada (`matcher.ts`), e vazamento de `pendingStops`/`toolStartTimes` em `tool-events.ts` ao bloquear por outra extensao ou reiniciar sessao. | Uniao discriminada `{ kind: "tokens" \| "regex" }` em `matcher.ts`; remocao de`!`,`: any` e casts desnecessarios; spreads condicionais para propriedades opcionais; limpeza de `pendingToolContext`/`pendingStops`/`toolStartTimes` em `tool_execution_end` e `clearPendingContext`. | corrigido |

## TDD

Sob OWNER RULE (2026-12-02) os testes nao foram executados localmente; abaixo a falha esperada no estado vermelho (antes da correcao) e o verde esperado (apos a correcao):

1. `U02-EXT26-001` — `test/extensions/todo/todo-status.test.ts` (`clamps replay nextId above restored todo ids when persisted nextId is corrupt or stale`): antes recebia `id: 1` colidindo com todo restaurado (`id: 5`); depois recebe `id: 6`.
2. `U02-EXT26-002` — `test/extensions/todo/turn-check.test.ts` (`ignores corrupt non-numeric todo snapshot entries without throwing`): antes produzia entrada com `id` nao-numerico/quebrava contagem; depois ignora entradas invalidas e preserva os itens validos.
3. `U02-EXT26-003` — `test/extensions/goal/goal-budget.test.ts` (`lastGoalEntry restores validated budget fields`) e `test/extensions/goal/goal-lifecycle.test.ts`: antes `restored?.budget` era `undefined`; depois restaura `{ tokens, timeMs, maxIdleTurns, verify, audit }`.
4. `U02-EXT26-004` — `test/extensions/goal/goal-lifecycle.test.ts` (`strips unapproved --verify from persisted goal budget in headless mode and on decline`): antes o `GOAL_ENTRY` persistido ainda continha `budget.verify`; depois `budget.verify` e `undefined`.
5. `U02-EXT26-005` — `test/extensions/goal/goal-budget.test.ts` (`rejects fractional values below 1 for --budget-tokens and --max-idle-turns`): antes retornava `{ budget: { tokens: 0 } }` / `{ maxIdleTurns: 0 }`; depois retorna `{ error: ... }`.
6. `U02-EXT26-006` — `test/extensions/goal/goal-lifecycle.test.ts` (`resets pending retries and tracked running subagents on session_start`): antes `running` e `turnRetries` da sessao anterior interferiam na nova sessao; depois iniciam zerados.
7. `U02-EXT26-007` — `test/extensions/goal/goal-budget.test.ts` (`composeGoalArgs omits empty segments cleanly`): antes retornava `". "` ou texto com prefixo `". "`; depois omite segmentos vazios.
8. `U02-EXT26-009` — `test/extensions/claude-hooks/bridge/events-and-env-file.test.ts` (`rejects single-quoted values mixing valid escapes with stray quotes and refuses symlinks (U02-EXT26-009)`): antes `parseEnvFileContent("FOO='a'\''b'c'").set.FOO` era `"a'b'c"` e `readAndRemoveEnvFile(link).set.LEAKED_VAR` era `"secret"`; depois rejeita a linha e retorna `set: {}` preservando o alvo do symlink.
9. `U02-EXT26-010` — `test/extensions/claude-hooks/hook-sources.test.ts` (`ignores prototype event names and array matcher entries without aborting valid hooks`): antes `loadHooks` lancava `TypeError: (config[event] ?? []) is not iterable` em `"toString"`; depois carrega `valid.sh` normalmente e ignora `constructor`/`toString`/`[]`.
10. `U02-EXT26-011` — `test/extensions/claude-hooks/hooks.test.ts` (`ignores non-string JSON decision/context fields without throwing (U02-EXT26-011)`): antes `interpretHookResult`/`surfaceSystemMessages`/`postToolFeedback`/`promptContext` lancavam `TypeError: text.replace is not a function`; depois aplicam fallback/ignoram campos mal tipados sem lancar.
11. `U02-EXT26-012` — `test/extensions/claude-hooks/bridge/events-and-env-file.test.ts` (`never runs a SessionStart hook carrying an \`if\` filter (U02-EXT26-012)`): antes o hook com`if: "Bash(git *)"` criava `filtered.txt`; depois apenas o hook sem`if` executa.
12. `U02-EXT26-013` — `test/extensions/claude-hooks/hooks.test.ts` (`reports non-zero code when a hook child is killed by a signal and ignores Infinity timeouts (U02-EXT26-013)`) e `test/extensions/claude-hooks/output/hook-output-and-stop.test.ts` (`does not traverse inherited prototype keys (U02-EXT26-013)`, `clamps non-positive limits to 1 instead of deadlocking (U02-EXT26-013)`): antes `res.code` era `0`, `timeoutMs` retornava `2_147_483_000`, `substituteInputPaths` resolvia `"Object"` e `createConcurrencyLimit(0)` travava; depois todos satisfazem o contrato.

## Estrutura

- __Antes__: 56 arquivos `.ts` (11.964 linhas), maximo 798 linhas (`src/extensions/goal/index.ts`), maximo 7 arquivos diretos por diretorio.
- __Depois__: 57 arquivos `.ts` (12.700 linhas), __0 arquivos acima de 800 linhas__ (maximo 789 em `src/extensions/claude-hooks/runners.ts`, 786 em `test/extensions/goal/goal-lifecycle.test.ts`, 772 em `src/extensions/goal/index.ts`) e __0 diretorios acima de 7 arquivos diretos__.
- Extracao realizada: `styleOf`, `showGoalPanel` e `registerGoalMessageRenderer` movidos de `src/extensions/goal/index.ts` para `src/extensions/goal/ui/panel.ts` (57 linhas) para manter `goal/index.ts` com folga abaixo de 800 linhas sem aumentar o numero de arquivos diretos em `src/extensions/goal/` (7).

## Mapa de renomeacoes

Nenhuma renomeacao de caminho publico; apenas extracao interna de `src/extensions/goal/ui/panel.ts` (sem consumidores externos).

## Tipagem estrita (ADR-0037)

Verificacao por leitura contra `--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch` em todos os 57 arquivos:
- __Zero__ `: any`, `as any`, `@ts-ignore`, `@ts-expect-error`, `!` (non-null assertions) e `in` sobre unioes tipadas em `src` e `test` de EXT26.
- `exactOptionalPropertyTypes`: propriedades opcionais que podem ser `undefined` foram convertidas para spread condicional na construcao de objetos (`todo/external.ts`, `todo/index.ts`, `todo/turn-check.ts`, `goal/index.ts`, `goal/session.ts`, `goal/session-prefix.ts`, `claude-hooks/decisions.ts`, `claude-hooks/index.ts`, `claude-hooks/lifecycle.ts`, `claude-hooks/runners.ts`, `claude-hooks/bridge/tool-events.ts`, `claude-hooks/bridge/fs-worktree-events.ts`), reservando `| undefined` explicito apenas para campos mutaveis de cache interno (`cachedWidth?: number | undefined`, `cachedLines?: string[] | undefined` em `todo/index.ts`).
- `noUncheckedIndexedAccess`: guardas de existencia em todos os acessos indexados (`messages[i]`, `commands[i]`, `result[kept]`, `parsed[1]`, `inner[i]`, `inner[i + 1]`, `split("\n")[0] ?? ""`, tupla `[number, number]` em `evaluator-model.ts`, e acessos `[0]` em testes).
- Fronteiras externas (`tryParseJson`, `mergeHooksJson`, `isUsableMatcher`, `core-notes.ts`, `fs-worktree-events.ts`, `stop-events.ts`, `turn-check.ts`, `goal/session.ts`): validadas com `isRecord` e `typeof` sem casts inseguros.
- `matcher.ts`: `CompiledMatcher` convertido em uniao discriminada (`kind: "tokens" | "regex"`).

## Testes

- `biome check --write` executado sobre os 57 arquivos da lane: __57 verificados, 0 erros, 0 avisos, 0 infos__.
- Regressoes TDD adicionadas para todos os bugs (`U02-EXT26-001`..`U02-EXT26-013`).
- Testes de propriedade (`fast-check`) adicionados em:
  - `test/extensions/todo/todo-status.test.ts` (`toStatus`, `todoProgress`, `reconcilePlan`);
  - `test/extensions/goal/goal-budget.test.ts` (`parseGoalArgs`, `normalizeReason`/`nextReasonStreak`);
  - `test/extensions/claude-hooks/bridge/events-and-env-file.test.ts` (`parseEnvFileContent` invariantes de bloqueio e disjunção `set`/`unset`);
  - `test/extensions/claude-hooks/hooks.test.ts` (`interpretHookResult` totalidade e escape de `<system-reminder>`).

## Achados herdados

| ID | Origem | Arquivo | Reavaliacao | Evidencia |
| --- | --- | --- | --- | --- |
| `S02R0-003` | `docs/audits/plano-remediacao-2026-11-27.md` (linha 68) | `src/extensions/todo/index.ts` | corrigido de fato | `safeLine`/`sanitizarTextoPlano` aplicados em todos os caminhos de renderizacao de `src/extensions/todo/index.ts`, cobertos por `test/extensions/todo/todo-status.test.ts:212-286`. |
| `L-009` | `docs/audits/epic-revisao-codebase-2026-12-01/erros-historico-logs-locais.md` | `test/extensions/todo/todo-collapse.test.ts` | corrigido de fato | Ambos os stubs (`start` e `boot`) em `test/extensions/todo/todo-collapse.test.ts` ja fornecem `events.on`. |

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

- Implementados nesta lane: `toStatus`/`todoProgress`/`reconcilePlan` (`todo`), `parseGoalArgs`/`normalizeReason`/`nextReasonStreak` (`goal`), `parseEnvFileContent` (`claude-hooks/bridge/env-file.ts`), `interpretHookResult` (`claude-hooks/decisions.ts`).
- Candidatos adicionais futuros (baixa prioridade): `httpUrlAllowed` e `passesIfFilter` (`claude-hooks/config.ts`, `claude-hooks/matcher.ts`) com geradores de padroes glob/regras de permissao.

## O que nao foi feito e por que

- Execucao de `vitest`, `tsc --noEmit`, `npm run build`, cobertura e `structure.py` nao realizada por cumprimento da OWNER RULE (2026-12-02); validacao completa fica para a onda de integracao/verificacao do epico.

## Diario

- 2026-12-04: Leitura integral do brief, `contrato-de-lane.md`, `AGENTS.md`, ADRs 0034..0039, `plano-remediacao-2026-11-27.md`, `erros-historico-logs-locais.md`, modelo `01b-coding-agent-core-rest-a.md` e inventario inicial dos 56 arquivos de EXT26.
- 2026-12-04: Lote 1 (`extensions/todo`, 15 arquivos) lido em inteiro teor; `U02-EXT26-001`..`002` corrigidos; `S02R0-003` e `L-009` revalidados como corrigidos de fato; testes TDD e `fast-check` adicionados; `biome` limpo.
- 2026-12-04: Lote 2 (`extensions/goal`, 12+1 arquivos + README) lido em inteiro teor; `U02-EXT26-003`..`008` corrigidos; `src/extensions/goal/ui/panel.ts` extraido; testes TDD e `fast-check` adicionados; `biome` limpo.
- 2026-12-04: Lote 3 (`extensions/claude-hooks`, 29 arquivos) lido em inteiro teor; `U02-EXT26-009`..`014` corrigidos; testes TDD e `fast-check` adicionados; varredura global de limites estruturais (<= 800 linhas, <= 7 arquivos/dir), tipagem estrita e `biome check --write` sobre os 57 arquivos limpa; `packages/coding-agent/CHANGELOG.md` e este relatorio finalizados.
