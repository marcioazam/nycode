# Relatorio de revisao — Celula EXT31 (`extensions/plan-mode`, `extensions/run`, `extensions/dap`)

- **Unidade / Celula**: `EXT31` (`U02-EXT31`)
- **Escopo**:
  - `packages/coding-agent/src/extensions/plan-mode/**` + `packages/coding-agent/test/extensions/plan-mode/**`
  - `packages/coding-agent/src/extensions/run/**` + `packages/coding-agent/test/extensions/run/**`
  - `packages/coding-agent/src/extensions/dap/**` + `packages/coding-agent/test/extensions/dap/**`
- **Worktree**: `~/source/nycode-epic-codebase-review` (branch `epic/codebase-review-2026-12-01`, `HEAD` `fe5e1035f`, `./test.sh` verde em `eecf17bb4`)
- **Regra do dono (2026-12-02)**: apenas leitura, edicao de codigo/testes, move tool compartilhada e `biome check --write`; nenhum teste, `tsc`, `npm run check`, `npm run build`, cobertura ou `structure.py` executado nesta lane.

## Inventario

Todos os 52 arquivos originais (51 de codigo + 1 `README.md`) foram lidos integralmente sem linhas puladas; apos o split de `plan-mode/utils.ts` e a criacao das suites de endurecimento e propriedade, o escopo encerra com 56 arquivos (13.204 linhas totais).

| Arquivo | Linhas (antes -> depois) | Lido | Achados |
| --- | --- | --- | --- |
| `packages/coding-agent/src/extensions/dap/client.ts` | 145 -> 276 | sim | `U02-EXT31-001`, `U02-EXT31-002` |
| `packages/coding-agent/src/extensions/dap/index.ts` | 247 -> 358 | sim | `U02-EXT31-002`, `U02-EXT31-003` |
| `packages/coding-agent/src/extensions/plan-mode/README.md` | 67 -> 67 | sim | - |
| `packages/coding-agent/src/extensions/plan-mode/actions/clear-context.ts` | 125 -> 131 | sim | `U02-EXT31-011` |
| `packages/coding-agent/src/extensions/plan-mode/actions/enter-tool.ts` | 151 -> 151 | sim | import atualizado por `EXT31-1.tsv` |
| `packages/coding-agent/src/extensions/plan-mode/actions/plan-lint.ts` | 125 -> 142 | sim | `U02-EXT31-012` |
| `packages/coding-agent/src/extensions/plan-mode/actions/skill-path.ts` | 21 -> 21 | sim | - |
| `packages/coding-agent/src/extensions/plan-mode/index.ts` | 786 -> 758 | sim | `S02B0-003`, `S02B0-004` (corrigidos); `U02-EXT31-011`, tipagem estrita |
| `packages/coding-agent/src/extensions/plan-mode/lint/dependencies.ts` | 36 -> 37 | sim | tipagem estrita (`noUncheckedIndexedAccess`) |
| `packages/coding-agent/src/extensions/plan-mode/manage.ts` | 113 -> 124 | sim | `U02-EXT31-009`, `U02-EXT31-010` |
| `packages/coding-agent/src/extensions/plan-mode/messages.ts` | 181 -> 188 | sim | tipagem estrita (`findLast`, `findLastExecuteIndex`) |
| `packages/coding-agent/src/extensions/plan-mode/modal.ts` | 145 -> 144 | sim | `S02R5-2` (corrigido); tipagem estrita |
| `packages/coding-agent/src/extensions/plan-mode/plan-tasks.ts` (de `utils.ts`) | 714 -> 282 | sim | `U02-EXT31-015` (renomeado e enxugado apos split) |
| `packages/coding-agent/src/extensions/plan-mode/policy/bash-allowlist.ts` | novo -> 280 | sim | `S02B0-007` (corrigido); `U02-EXT31-015` (extraido de `utils.ts`) |
| `packages/coding-agent/src/extensions/plan-mode/policy/tool-policy.ts` | novo -> 197 | sim | `U02-EXT31-015` (extraido de `utils.ts`, fix `canonicalTarget` em `/`) |
| `packages/coding-agent/src/extensions/plan-mode/render/done-paint.ts` | 123 -> 141 | sim | tipagem estrita (`Rgb`, spreads condicionais), comentarios pt-BR -> en |
| `packages/coding-agent/src/extensions/plan-mode/render/done-view.ts` | 297 -> 306 | sim | `S02R2-3`, `S02R2-4` (corrigidos); remocao de `!`, comentarios pt-BR -> en |
| `packages/coding-agent/src/extensions/plan-mode/section.ts` | 709 -> 731 | sim | `S02B0-008` (corrigido); `U02-EXT31-009`, `U02-EXT31-013` |
| `packages/coding-agent/src/extensions/plan-mode/sync/todo-sync.ts` | 37 -> 39 | sim | `U02-EXT31-014` (caminho obsoleto + comentarios pt-BR -> en) |
| `packages/coding-agent/src/extensions/plan-mode/table.ts` | 286 -> 288 | sim | `S02R2-5` (corrigido); `U02-EXT31-013` |
| `packages/coding-agent/src/extensions/run/detect.ts` | 197 -> 213 | sim | `S02R4-4` (corrigido); `U02-EXT31-007` |
| `packages/coding-agent/src/extensions/run/index.ts` | 171 -> 178 | sim | `U02-EXT31-007`, tipagem estrita |
| `packages/coding-agent/src/extensions/run/registry.ts` | 429 -> 429 | sim | tipagem estrita (`exactOptionalPropertyTypes`, sem `!`) |
| `packages/coding-agent/src/extensions/run/section.ts` | 403 -> 403 | sim | `S02R0-017` (corrigido); tipagem estrita |
| `packages/coding-agent/src/extensions/run/shell.ts` | 396 -> 461 | sim | `S02R3-3` (corrigido); `U02-EXT31-004`, `U02-EXT31-005`, `U02-EXT31-006` |
| `packages/coding-agent/src/extensions/run/tool.ts` | 194 -> 198 | sim | `U02-EXT31-008` |
| `packages/coding-agent/src/extensions/run/view.ts` | 213 -> 215 | sim | `S02R3-4` (corrigido); tipagem estrita |
| `packages/coding-agent/test/extensions/dap/dap.test.ts` | 121 -> 248 | sim | regressoes `U02-EXT31-001..003` + propriedade `fast-check` |
| `packages/coding-agent/test/extensions/dap/fake-adapter.mjs` | 88 -> 88 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/actions/skill-path-and-clear.test.ts` | 338 -> 338 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/fake-nycode-api.ts` | 135 -> 135 | sim | `Loose` justificado (6 consumidores externos) |
| `packages/coding-agent/test/extensions/plan-mode/framing/plan-framing.test.ts` | 166 -> 166 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/plan-hardening.test.ts` | novo -> 307 | sim | regressoes `U02-EXT31-009..015` + 4 propriedades `fast-check` |
| `packages/coding-agent/test/extensions/plan-mode/rules/plan-cache-keep.test.ts` | 46 -> 46 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/rules/plan-done-rule.test.ts` | 26 -> 26 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/rules/plan-no-interrupt.test.ts` | 126 -> 126 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/rules/plan-sota.test.ts` | 619 -> 621 | sim | imports atualizados para `policy/*` e `plan-tasks.ts` |
| `packages/coding-agent/test/extensions/plan-mode/rules/plan-stalled.test.ts` | 41 -> 41 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/rules/plan-state.test.ts` | 459 -> 459 | sim | `S02B0-003` (corrigido) |
| `packages/coding-agent/test/extensions/plan-mode/rules/tree-write-flags.test.ts` | 37 -> 37 | sim | `S02B0-007` (corrigido); import atualizado para `policy/bash-allowlist.ts` |
| `packages/coding-agent/test/extensions/plan-mode/section/plan-section-collapse.test.ts` | 328 -> 328 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/section/plan-section-fixtures.ts` | 241 -> 241 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/section/plan-section.test.ts` | 385 -> 385 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/table.test.ts` | 451 -> 451 | sim | `S02R2-5` (corrigido) |
| `packages/coding-agent/test/extensions/plan-mode/view/plan-done-view.test.ts` | 263 -> 263 | sim | `S02R2-3`, `S02R2-4` (corrigidos) |
| `packages/coding-agent/test/extensions/plan-mode/view/plan-modal.test.ts` | 320 -> 320 | sim | `S02R5-2` (corrigido); import atualizado por `EXT31-1.tsv` |
| `packages/coding-agent/test/extensions/plan-mode/view/plan-open-fallback.test.ts` | 96 -> 96 | sim | `S02B0-004` (corrigido) |
| `packages/coding-agent/test/extensions/plan-mode/view/plan-source-reset.test.ts` | 116 -> 116 | sim | `S02B0-008` (corrigido) |
| `packages/coding-agent/test/extensions/plan-mode/view/todo-active.test.ts` | 102 -> 102 | sim | import atualizado por `EXT31-1.tsv` |
| `packages/coding-agent/test/extensions/plan-mode/view/todo-follow-active.test.ts` | 43 -> 43 | sim | - |
| `packages/coding-agent/test/extensions/plan-mode/view/todo-widget-mode.test.ts` | 56 -> 56 | sim | - |
| `packages/coding-agent/test/extensions/run/log-cap-and-wait.test.ts` | 99 -> 102 | sim | remocao de `!` |
| `packages/coding-agent/test/extensions/run/run-hardening.test.ts` | novo -> 256 | sim | regressoes `U02-EXT31-004..008` + 3 propriedades `fast-check` |
| `packages/coding-agent/test/extensions/run/run-section.test.ts` | 738 -> 744 | sim | `S02R3-4`, `S02R4-4`, `S02R0-017` (corrigidos); remocao de `!` |
| `packages/coding-agent/test/extensions/run/start-shell-log-error.test.ts` | 46 -> 46 | sim | `S02R3-3` (corrigido) |
| `packages/coding-agent/test/extensions/run/wait-handoff.test.ts` | 259 -> 259 | sim | - |

## Achados

1. **`U02-EXT31-001` (Alta — `dap/client.ts`)**: Framing DAP sem limite de cabecalho (`MAX_HEADER_BYTES`) ou corpo (`MAX_FRAME_BYTES`), fila `events` sem teto (`MAX_QUEUED_EVENTS`), `stdin` sem handler de `error` (crash por `EPIPE`), timers de requisicao nao limpos no settle/fail, waiters de `waitForEvent` vazando apos timeout e ausencia de cancelamento por `AbortSignal`.
   - **Correcao**: Extraidos `encodeDapFrame`, `decodeDapFrames` e `parseDapMessage` com limites `MAX_HEADER_BYTES = 8 KiB`, `MAX_FRAME_BYTES = 16 MiB` e `MAX_QUEUED_EVENTS = 1000`; handler `stdin.on("error")` conectado a `failAll`; limpeza deterministica de timers e waiters (com `AbortSignal`); `takeOutput()` em O(n); validacao de mensagens wire sem casts inseguros.
2. **`U02-EXT31-002` (Alta — `dap/index.ts`)**: `DEFAULT_ADAPTERS` mutavel compartilhado entre chamadas (`loadAdapters` retornava referencias diretas), JSON invalido em `~/.nycode/dap.json` derrubava a tool, chaves de prototipo (`__proto__`, `constructor`, `prototype`) e entradas com `command` vazio ou `launch` array eram aceitas, e lookup `adapters[name]` nao usava `Object.hasOwn`.
   - **Correcao**: `cloneDefaultAdapters()` cria copia fresca por carga; `loadAdapters()` trata `JSON.parse` invalido retornando defaults, filtra chaves de prototipo e entradas invalidas, e `debug` usa `Object.hasOwn(adapters, name)` com carga unica por chamada.
3. **`U02-EXT31-003` (Media — `dap/index.ts`)**: `params.program` omitido sobrescrevia `adapter.launch.program` com `undefined`, `threadId` nao validava `Number.isFinite`, `AbortSignal` nao era propagado as operacoes de sessao/step, e erros/respostas usavam casts `as` em vez de `instanceof Error` e parsers de borda.
   - **Correcao**: `launch` preserva `adapter.launch.program` quando `params.program` esta ausente; `threadId` exige inteiro finito; `signal` propagado para `client.request`/`waitForEvent`; `params` tipado com `Static<typeof debugParams>` e respostas wire validadas sem `as`.
4. **`U02-EXT31-004` (Alta — `run/shell.ts`)**: Poller de processos vivos era singleton global de modulo (`let poller`), de modo que multiplos `RunRegistry` (sessoes concorrentes ou testes) sobrescreviam/cancelavam o poller uns dos outros.
   - **Correcao**: Mapa `pollers = new Map<RunRegistry, ReturnType<typeof setInterval>>()` com ciclo de vida isolado por instancia de `RunRegistry`.
5. **`U02-EXT31-005` (Alta — `run/shell.ts`)**: Corrida entre `stopRun()` e o `await sandbox.wrapCommand(...)` assincrono em `startShell`: um `stopRun` chamado enquanto o sandbox ainda resolvia marcava o run como parado, mas `startShell` continuava e spawneava o processo orfao logo depois; `stopRun` tambem nao era idempotente.
   - **Correcao**: `stopRun` e idempotente (ignora runs ja finalizados e marca estado de cancelamento); `startShell` recheca `registry.get(id)?.state !== "running"` apos o `await` antes de fazer `spawn` ou abrir stream.
6. **`U02-EXT31-006` (Media — `run/shell.ts`)**: `adoptRunningProcess` ignorava processo ja encerrado (`child.exitCode !== null || child.signalCode !== null`), inicializava `writtenBytes = 0` ignorando bytes ja presentes no log em disco (furando o teto de log), nao fazia flush de `StringDecoder.end()` no encerramento, `alive()` quebrava com nomes de processo contendo `)`/`
` em `/proc/<pid>/stat` e `tree()` nao protegia contra ciclos de PPID.
   - **Correcao**: `adoptRunningProcess` trata processo ja finalizado imediatamente, inicializa `writtenBytes` via `statSync(logPath).size`, faz flush de `decoder.end()` no exit; `alive()` usa `lastIndexOf(")")`; `tree()` mantem conjunto `visited` evitando loops infinitos e remove `!`.
7. **`U02-EXT31-007` (Alta — `run/detect.ts`, `run/index.ts`)**: `detect.ts` classificava o operador de redirecionamento `|&` como background `&`, `lastTopLevel` falhava com aspas escapadas `"` dentro de strings duplas, e `run/index.ts` nao passava `inst.nonce` para `extractPid` nem liberava nonces em `tool_result` / `session_shutdown` (vazamento do `Set` de nonces ativos).
   - **Correcao**: `|&` tratado como pipe (nao background); `lastTopLevel` pula escapes `\.` dentro de aspas duplas; `releaseNonce` exportado e chamado em `tool_result` e `session_shutdown`; `extractPid(c.text, inst.nonce)` vincula o marcador ao nonce exato da chamada.
8. **`U02-EXT31-008` (Media — `run/tool.ts`)**: A tool `run` nao validava `Number.isFinite` em `lines`, `cursor` e `timeout_s`, aceitava `task_id` vazio ou so espacos, e usava casts de erro em vez de `instanceof Error`.
   - **Correcao**: Guards `Number.isFinite` para parametros numericos, validacao de `task_id.trim()` nao vazio, e formatacao de erro segura com `instanceof Error`.
9. **`U02-EXT31-009` (Alta — `plan-mode/manage.ts`, `plan-mode/section.ts`)**: `drawerLines` e `PlanSection` renderizavam campos controlados por modelo/sessao (`item.text`, `item.description`, `item.note`, `info.agent`, `info.file`, `info.state`, `compactDoing`, `todo.doing`, `flash`, nomes de agentes em `lanes`) sem sanitizacao de sequencias ANSI/OSC/C0.
   - **Correcao**: Sanitizacao via `sanitizarTextoPlano` aplicada em `drawerLines` (`cleanInline` e linhas de descricao) e em todos os textos dinamicos de `PlanSection`.
10. **`U02-EXT31-010` (Baixa — `plan-mode/manage.ts`)**: Campos vazios/so controle no drawer apos sanitizacao podiam gerar separadores ou linhas residuais.
    - **Correcao**: Fatos vazios filtrados apos `cleanInline`, preservando o bloco enquadrado limpo.
11. **`U02-EXT31-011` (Alta — `plan-mode/index.ts`, `plan-mode/actions/clear-context.ts`)**: Duplicacao entre `promptNextAction` (inline em `index.ts`, omitindo `PLAN_RESET_CHOICE` do menu efetivo enquanto ainda testado por `plan-state.test.ts`) e `promptPlanNextAction` (em `actions/clear-context.ts`, testado por `skill-path-and-clear.test.ts`), elevando `index.ts` para 786 linhas e mantendo dois caminhos divergentes de menu pos-plano.
    - **Correcao**: Removido o duplicado de `index.ts` e unificado em `promptPlanNextAction` (`actions/clear-context.ts`), que despacha tanto `PLAN_RESET_CHOICE` (via `host.startFreshExecution`, preservando `plan-state.test.ts` e o handoff WP-15) quanto `CLEAR_CONTEXT_CHOICE` (via `clearContextAndExecute`, preservando `skill-path-and-clear.test.ts`), reduzindo `index.ts` para 758 linhas.
12. **`U02-EXT31-012` (Media — `plan-mode/actions/plan-lint.ts`)**: `lintPlan` fechava cerca ```` ``` ```` ao encontrar `~~~` interno (falsos positivos de placeholder em exemplos Markdown) e ignorava intervalos de criterios de aceitacao em ordem reversa (`AC3-AC1`).
    - **Correcao**: Reuso de `fenceMarker`/`stepFence` de `_shared/shell/strip-comments.ts` para cercas conformes a CommonMark, e normalizacao `Math.min`/`Math.max` nos intervalos `ACa-ACb`.
13. **`U02-EXT31-013` (Media — `plan-mode/table.ts`, `plan-mode/section.ts`)**: `spendSince` somava entradas com `timestamp` invalido (`NaN`), `section.ts` substituia estado `waiting` com `row.replace("pausado", "em espera")` (corrompendo o texto da tarefa se ela contivesse a palavra `"pausado"`), e `PlanSection.restore()` aceitava qualquer string em `mark.status` em vez de validar `"skipped"` e `Number.isInteger(step)`.
    - **Correcao**: `Number.isFinite(at)` em `spendSince`; estado `"waiting"` de primeira classe em `tableRow(..., { waiting: true })`; validacao estrita de `status === "skipped"` e `Number.isInteger(step)` em `PlanSection.restore()`.
14. **`U02-EXT31-014` (Baixa — `plan-mode/sync/todo-sync.ts`)**: Comentario apontava para caminho obsoleto (`_shared/events/plan-steps.ts`) e mantinha comentarios em portugues em arquivo de codigo.
    - **Correcao**: Atualizado o comentario/referencia para o caminho vigente, traduzidos comentarios para ingles e ajustado spread condicional sob `exactOptionalPropertyTypes`.
15. **`U02-EXT31-015` (Media — `plan-mode/utils.ts` -> `plan-tasks.ts` + `policy/{bash-allowlist,tool-policy}.ts`)**: Arquivo catch-all `utils.ts` (714 linhas) misturava 3 responsabilidades distintas (parsing/restauracao de tarefas, allowlist de bash e politica de tools/diretorios); alem disso, `isTodoItem` em `restoredPlanState` nao validava tipos de `status`/`doing`/`note`/`agent` nem `Number.isFinite(step)`, e `canonicalTarget` removia o primeiro caractere de arquivos diretamente sob `/` ao fatiar `abs.slice(cur.length + 1)`.
    - **Correcao**: Renomeado `utils.ts` -> `plan-tasks.ts` via `EXT31-1.tsv` + `apply-move-map.py` e extraidos `policy/bash-allowlist.ts` e `policy/tool-policy.ts`; validacao completa de `TodoItem` em `isTodoItem`; `canonicalTarget` usa `basename(abs)`/juncao segura para diretorio raiz; mantidos apenas 2 re-exports temporarios (`isSafeCommand`, `plansDir`) em `plan-tasks.ts` marcados com `// epic-integration:` para os 2 importadores fora do escopo.

## TDD

Todas as correcoes foram precedidas por casos de regressao direcionados (nao executados nesta lane por OWNER RULE 2026-12-02; abaixo o comportamento vermelho esperado antes do fix e o teste correspondente):

| Achado | Falha esperada antes do fix (vermelho) | Teste adicionado |
| --- | --- | --- |
| `U02-EXT31-001` | Header > 8 KiB / corpo > 16 MiB acumula sem rejeitar; waiter timed-out permanece registrado ou ignora abort | `packages/coding-agent/test/extensions/dap/dap.test.ts` (`U02-EXT31-001`) |
| `U02-EXT31-002`, `U02-EXT31-003` | `dap.json` invalido lanca excecao; `__proto__` aceito; `adapter.launch.program` apagado quando `params.program` omitido | `packages/coding-agent/test/extensions/dap/dap.test.ts` (`U02-EXT31-002`, `U02-EXT31-003`) |
| `U02-EXT31-004` | Segundo `RunRegistry` substitui poller do primeiro, deixando runs orfaos | `packages/coding-agent/test/extensions/run/run-hardening.test.ts` (`U02-EXT31-004`) |
| `U02-EXT31-005` | `stopRun` durante wrap assincrono do sandbox ainda dispara `spawn` | `packages/coding-agent/test/extensions/run/run-hardening.test.ts` (`U02-EXT31-005`) |
| `U02-EXT31-006` | `adoptRunningProcess` trava em processo ja encerrado e perde bytes UTF-8 pendentes | `packages/coding-agent/test/extensions/run/run-hardening.test.ts` (`U02-EXT31-006`) |
| `U02-EXT31-007` | `cmd \|& cat` classificado como background; `"` quebra `lastTopLevel`; nonce errado aceito | `packages/coding-agent/test/extensions/run/run-hardening.test.ts` (`U02-EXT31-007`) |
| `U02-EXT31-008` | `task_id: "   "` ou `lines: NaN` aceitos sem rejeicao | `packages/coding-agent/test/extensions/run/run-hardening.test.ts` (`U02-EXT31-008`) |
| `U02-EXT31-009`, `U02-EXT31-010` | Sequencias `[31m`, `]8;;`, ``, `\n` vazam no drawer e no cabecalho de `PlanSection` | `packages/coding-agent/test/extensions/plan-mode/plan-hardening.test.ts` (`U02-EXT31-009`) |
| `U02-EXT31-011` | `promptPlanNextAction` nao despacha `PLAN_RESET_CHOICE` para `host.startFreshExecution` | `packages/coding-agent/test/extensions/plan-mode/plan-hardening.test.ts` (`U02-EXT31-011`) |
| `U02-EXT31-012` | `~~~` fecha ```` ``` ```` gerando erro de placeholder; `AC3-AC1` acusa AC nao coberto | `packages/coding-agent/test/extensions/plan-mode/plan-hardening.test.ts` (`U02-EXT31-012`) |
| `U02-EXT31-013` | `spendSince` soma timestamp `NaN`; `tableRow` corrompe texto `"pausado"`; `restore` aceita `status: "blocked"` | `packages/coding-agent/test/extensions/plan-mode/plan-hardening.test.ts` (`U02-EXT31-013`) |
| `U02-EXT31-015` | `restoredPlanState` aceita `status` invalido / `NaN` step / `doing` string; `canonicalTarget` fatia path na raiz `/` | `packages/coding-agent/test/extensions/plan-mode/plan-hardening.test.ts` (`U02-EXT31-015`) |

## Estrutura

Todos os 56 arquivos estao em `<= 800` linhas (maximo: `packages/coding-agent/src/extensions/plan-mode/index.ts` com 758 linhas) e todos os 16 diretorios estao em `<= 7` arquivos diretos de codigo:

| Diretorio | Arquivos de codigo diretos (teto: 7) |
| --- | --- |
| `packages/coding-agent/src/extensions/dap` | 2 |
| `packages/coding-agent/src/extensions/plan-mode` | 7 |
| `packages/coding-agent/src/extensions/plan-mode/actions` | 4 |
| `packages/coding-agent/src/extensions/plan-mode/lint` | 1 |
| `packages/coding-agent/src/extensions/plan-mode/policy` | 2 |
| `packages/coding-agent/src/extensions/plan-mode/render` | 2 |
| `packages/coding-agent/src/extensions/plan-mode/sync` | 1 |
| `packages/coding-agent/src/extensions/run` | 7 |
| `packages/coding-agent/test/extensions/dap` | 2 |
| `packages/coding-agent/test/extensions/plan-mode` | 3 |
| `packages/coding-agent/test/extensions/plan-mode/actions` | 1 |
| `packages/coding-agent/test/extensions/plan-mode/framing` | 1 |
| `packages/coding-agent/test/extensions/plan-mode/rules` | 7 |
| `packages/coding-agent/test/extensions/plan-mode/section` | 3 |
| `packages/coding-agent/test/extensions/plan-mode/view` | 7 |
| `packages/coding-agent/test/extensions/run` | 5 |

## Mapa de renomeacoes

- **Mapa aplicado**: `docs/audits/epic-revisao-codebase-2026-12-01/layout-maps/EXT31-1.tsv`
  - `packages/coding-agent/src/extensions/plan-mode/utils.ts` -> `packages/coding-agent/src/extensions/plan-mode/plan-tasks.ts`
- **Execucao `apply-move-map.py`**: 18 literais/specifiers de caminho reescritos em 18 arquivos, todos os specifiers resolvidos (incluindo os 3 importadores externos `plan-gate/index.ts`, `test/config/agent-dir-isolation.test.ts` e `test/extensions/todo/plan/todo-progress.test.ts`).
- **Auditoria `audit-path-literal-rewrites.py --all --prefix packages/coding-agent/src/extensions/plan-mode`**: `0 CHANGED bare; 0 CHANGED anchored; 0 NEW bare; 0 NEW anchored` (as 11 ocorrencias historicas em `docs/audits/` permanecem intactas por serem registros de auditoria).
- **Split subsequente (dentro da celula)**: responsabilidades de `bash-allowlist` e `tool-policy` movidas de `plan-tasks.ts` para `policy/bash-allowlist.ts` e `policy/tool-policy.ts`; todos os importadores internos da celula foram atualizados diretamente para `policy/*`, restando apenas 2 re-exports temporarios `// epic-integration:` em `plan-tasks.ts` para os 2 ripples externos listados abaixo.

## Tipagem estrita (ADR-0037)

- **`exactOptionalPropertyTypes`**:
  - Campos de classe inicializados como `undefined` em `run/registry.ts`, `run/section.ts`, `plan-mode/table.ts`, `plan-mode/section.ts` e `dap/client.ts` foram explicitamente anotados como `: T | undefined`.
  - Objetos literais com propriedades opcionais potencialmente `undefined` (`dap/client.ts`, `dap/index.ts`, `run/detect.ts`, `run/index.ts`, `run/shell.ts`, `run/tool.ts`, `run/registry.ts`, `run/view.ts`, `plan-mode/plan-tasks.ts`, `plan-mode/actions/clear-context.ts`, `plan-mode/render/done-paint.ts`, `plan-mode/section.ts`, `plan-mode/sync/todo-sync.ts`) foram convertidos para spreads condicionais `...(v !== undefined ? { k: v } : {})`.
  - `extractPid` em `run/detect.ts` retorna `{ pid?: number | undefined; text: string }` preservando compatibilidade com `run-section.test.ts:194`.
- **`noUncheckedIndexedAccess` e remocao de `!` / `as`**:
  - Removidos operadores `!` e casts `as` de silenciamento em `dap/client.ts`, `dap/index.ts`, `run/detect.ts`, `run/index.ts`, `run/shell.ts`, `run/registry.ts`, `run/view.ts`, `run/section.ts`, `plan-mode/plan-tasks.ts`, `plan-mode/policy/bash-allowlist.ts`, `plan-mode/policy/tool-policy.ts`, `plan-mode/modal.ts`, `plan-mode/table.ts`, `plan-mode/messages.ts`, `plan-mode/index.ts`, `plan-mode/lint/dependencies.ts`, `plan-mode/render/done-paint.ts`, `plan-mode/render/done-view.ts`, `plan-mode/actions/plan-lint.ts`, `test/extensions/dap/dap.test.ts`, `test/extensions/run/log-cap-and-wait.test.ts` e `test/extensions/run/run-section.test.ts`.
  - Substituido `"message" in entry` + casts em `plan-mode/index.ts` (`rescanCompletion`, `restoreFromBranch`) e `plan-mode/messages.ts` (`findLastExecuteIndex`) por narrowing na tag `entry.type` da uniao `SessionEntry`.
  - `export type Loose = any;` em `test/extensions/plan-mode/fake-nycode-api.ts` foi mantido com comentario de justificativa de 1 linha (linha 5) porque 6 arquivos de teste fora da celula (`goal-plan-exclusion.test.ts`, `todo/external.test.ts`, `todo/plan/todo-progress.test.ts`, `todo/plan/plan-sync.test.ts`, `subagent/todo-sync/index.test.ts`, `subagent/todo-sync/modes.test.ts`) o importam diretamente.
- **Formatacao e lint**: `biome check --write --config-path=~/source/nycode-epic-codebase-review/biome.json` rodado em todos os 41 arquivos modificados/criados da celula (e os 3 arquivos atualizados por `apply-move-map.py`), finalizando com 0 erros, 0 avisos e 0 infos.

## Testes

- `packages/coding-agent/test/extensions/dap/dap.test.ts`: limpeza de diretorios temporarios em `afterEach`, regressoes para `U02-EXT31-001..003` e teste de propriedade `fast-check` para framing `Content-Length`.
- `packages/coding-agent/test/extensions/run/run-hardening.test.ts` (novo): regressoes para `U02-EXT31-004..008` e 3 testes de propriedade `fast-check` (`utf8Tail`, `sanitize`, `instrument`/`extractPid`).
- `packages/coding-agent/test/extensions/plan-mode/plan-hardening.test.ts` (novo): regressoes para `U02-EXT31-009..015` e 4 testes de propriedade `fast-check` (`isSafeCommand`, `numberedMarker`/`numberedStepText`/`cleanStepText`, `drawerLines`, `lintPlan`).
- `packages/coding-agent/test/extensions/plan-mode/rules/tree-write-flags.test.ts` e `plan-sota.test.ts`: imports atualizados para `policy/bash-allowlist.ts`, `policy/tool-policy.ts` e `plan-tasks.ts`.

## Achados herdados

Todos os 12 achados herdados no escopo foram revalidados contra o codigo-fonte e os respectivos testes de regressao:

| ID | Status | Codigo verificado | Teste de regressao |
| --- | --- | --- | --- |
| `S02R2-3` | `corrigido de fato` | `packages/coding-agent/src/extensions/plan-mode/render/done-view.ts` (`clean` via `sanitizarTextoPlano`) | `packages/coding-agent/test/extensions/plan-mode/view/plan-done-view.test.ts:223` |
| `S02R2-4` | `corrigido de fato` | `packages/coding-agent/src/extensions/plan-mode/render/done-view.ts` (`fenceMarker`/`stepFence`) | `packages/coding-agent/test/extensions/plan-mode/view/plan-done-view.test.ts:254` |
| `S02R2-5` | `corrigido de fato` | `packages/coding-agent/src/extensions/plan-mode/table.ts` (`sanitizarTextoPlano` em `tableRow`/`tableDetail`) | `packages/coding-agent/test/extensions/plan-mode/table.test.ts:434` |
| `S02R3-3` | `corrigido de fato` | `packages/coding-agent/src/extensions/run/shell.ts` (cleanup de registro em falha ao abrir log) | `packages/coding-agent/test/extensions/run/start-shell-log-error.test.ts:10` |
| `S02R3-4` | `corrigido de fato` | `packages/coding-agent/src/extensions/run/view.ts` (`sanitize` com `sanitizarTextoPlano`) | `packages/coding-agent/test/extensions/run/run-section.test.ts:672` |
| `S02R4-4` | `corrigido de fato` | `packages/coding-agent/src/extensions/run/detect.ts` (marcador com nonce aleatorio) | `packages/coding-agent/test/extensions/run/run-section.test.ts:203` |
| `S02R5-2` | `corrigido de fato` | `packages/coding-agent/src/extensions/plan-mode/modal.ts` (`sanitizarTextoPlano` nos campos do modal) | `packages/coding-agent/test/extensions/plan-mode/view/plan-modal.test.ts:303` |
| `S02B0-003` | `corrigido de fato` | `packages/coding-agent/src/extensions/plan-mode/index.ts` (`savedTools` consumido ao sair/restaurar) | `packages/coding-agent/test/extensions/plan-mode/rules/plan-state.test.ts:259` |
| `S02B0-004` | `corrigido de fato` | `packages/coding-agent/src/extensions/plan-mode/index.ts` (`mkdtemp` `0o700` + escrita `0o600` exclusiva) | `packages/coding-agent/test/extensions/plan-mode/view/plan-open-fallback.test.ts:25` |
| `S02B0-007` | `corrigido de fato` | `packages/coding-agent/src/extensions/plan-mode/policy/bash-allowlist.ts` (bloqueio `-R`/`-o`/`--output` no `tree`) | `packages/coding-agent/test/extensions/plan-mode/rules/tree-write-flags.test.ts:5` |
| `S02B0-008` | `corrigido de fato` | `packages/coding-agent/src/extensions/plan-mode/section.ts` (`handleInput` preserva origem `todo`, marcas e relogio) | `packages/coding-agent/test/extensions/plan-mode/view/plan-source-reset.test.ts:95` |
| `S02R0-017` | `corrigido de fato` | `packages/coding-agent/src/extensions/run/section.ts` (filtro aceita paste multi-char e astral Unicode, rejeita controles) | `packages/coding-agent/test/extensions/run/run-section.test.ts:715` |

## Ripples fora do escopo

| path | exact old text | exact new text | why |
| --- | --- | --- | --- |
| `packages/coding-agent/src/extensions/plan-gate/index.ts` | `import { isSafeCommand } from "../plan-mode/plan-tasks.ts";` | `import { isSafeCommand } from "../plan-mode/policy/bash-allowlist.ts";` | Split de `plan-mode/utils.ts` (renomeado para `plan-tasks.ts`) em `policy/bash-allowlist.ts`; apos atualizar este import, remover re-export temporario `isSafeCommand` em `plan-tasks.ts`. |
| `packages/coding-agent/test/config/agent-dir-isolation.test.ts` | `import { plansDir } from "../../src/extensions/plan-mode/plan-tasks.ts";` | `import { plansDir } from "../../src/extensions/plan-mode/policy/tool-policy.ts";` | Split de `plan-mode/utils.ts` (renomeado para `plan-tasks.ts`) em `policy/tool-policy.ts`; apos atualizar este import, remover re-export temporario `plansDir` em `plan-tasks.ts`. |

## Candidatos a teste de propriedade

- **Implementados com `fast-check` (8 propriedades)**:
  1. `encodeDapFrame` / `decodeDapFrames` (`test/extensions/dap/dap.test.ts`): round-trip de quadros `Content-Length` sob fragmentacao arbitraria de chunks.
  2. `utf8Tail` (`test/extensions/run/run-hardening.test.ts`): nunca quebra sequencias UTF-8 nem excede o teto de bytes.
  3. `sanitize` (`test/extensions/run/run-hardening.test.ts`): remove sequencias ESC/BEL/CR para qualquer string arbitraria.
  4. `instrument` / `extractPid` (`test/extensions/run/run-hardening.test.ts`): preserva nonce e extrai PID exato sem falso positivo para nonces distintos.
  5. `isSafeCommand` (`test/extensions/plan-mode/plan-hardening.test.ts`): rejeita substituicao de comando (`$(...)`, crases) e redirecionamentos de saida (`>`, `>>`) fora de aspas.
  6. `numberedMarker` / `numberedStepText` / `cleanStepText` (`test/extensions/plan-mode/plan-hardening.test.ts`): nunca lanca excecao e respeita o corte de 50 caracteres.
  7. `drawerLines` (`test/extensions/plan-mode/plan-hardening.test.ts`): nunca emite ``, `` ou `
` crus sob tema plano.
  8. `lintPlan` (`test/extensions/plan-mode/plan-hardening.test.ts`): nunca lanca excecao em entradas multilinhas com cercas arbitrarias.
- **Candidatos adicionais para o integrador / futuras rodadas**:
  - `renderDoneTags` (`plan-mode/render/done-view.ts`): invariante de ausencia de sequencias de controle nao-SGR sob tema plano em texto arbitrario com tags `[DONE:n]` e blocos `PLAN WAITING/BLOCKED`.
  - `planDependencyProblems` (`plan-mode/lint/dependencies.ts`): deteccao deterministica de ciclos sobre grafos aleatorios de tarefas.

## O que nao foi feito e por que

- **Execucao de testes (`vitest`), compilacao/checagem de tipos (`tsc`, `npm run check`, `npm run build`), cobertura e `structure.py`**: proibidos nesta lane pela OWNER RULE (2026-12-02); ficam para a fase de integracao do epico.
- **Convergencia de produto entre `CLEAR_CONTEXT_CHOICE` (`resetLeaf`) e `PLAN_RESET_CHOICE` (`ctx.compact` sem LLM, WP-15)**: ambas as rotas estao preservadas e unificadas em `promptPlanNextAction` (`actions/clear-context.ts`) para manter 100% de compatibilidade com `skill-path-and-clear.test.ts` e `plan-state.test.ts`; decidir qual mecanismo unico deve aparecer no menu de producao e uma decisao de produto para o dono.
- **Remocao de `Loose` em `test/extensions/plan-mode/fake-nycode-api.ts`**: mantido com justificativa documentada por ter 6 consumidores de teste fora do escopo da celula EXT31.

## Diario

- 2026-12-04T20:05: Leitura integral do brief, `contrato-de-lane.md`, `AGENTS.md`, ADRs 0034..0039, modelos `01b-coding-agent-core-rest-a.md` e `02b-extensions-ext30.md`, `progresso.md` e inventario inicial dos 52 arquivos (51 de codigo + 1 `README.md`, 11.989 linhas de codigo).
- 2026-12-04T20:08: Leitura integral concluida de `extensions/dap/**` (4 arquivos) e `extensions/run/**` (11 arquivos); achados herdados `S02R3-3`, `S02R3-4`, `S02R4-4` e `S02R0-017` revalidados como `corrigido de fato`.
- 2026-12-04T20:19: Leitura integral concluida de todos os 37 arquivos de `extensions/plan-mode/**` (`src/` e `test/`; total 52/52 arquivos lidos sem linhas puladas). Revalidados `S02R2-3`, `S02R2-4`, `S02R2-5`, `S02R5-2`, `S02B0-003`, `S02B0-004`, `S02B0-007` e `S02B0-008` como `corrigido de fato`. Identificado achado adicional `U02-EXT31-011`.
- 2026-12-04T21:45: Lote 1 (`extensions/dap/**`) e Lote 2 (`extensions/run/**`) implementados com testes de regressao + `fast-check` e formatados com Biome (0 warnings). Ripples do split de `plan-mode/utils.ts` registrados antes de aplicar `EXT31-1.tsv`.
- 2026-12-04T21:57: Lote 3 (`extensions/plan-mode/**`) concluido: `EXT31-1.tsv` aplicado e auditado (`0 CHANGED / 0 NEW`), split em `policy/{bash-allowlist,tool-policy}.ts`, endurecimentos `U02-EXT31-009..015`, `plan-hardening.test.ts` (regressoes + 4 propriedades `fast-check`), todos os 41 arquivos tocados verificados com Biome (0 erros/avisos), `CHANGELOG.md` atualizado sob `## [Unreleased]`, relatorio finalizado.
