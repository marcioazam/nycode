# 08d P1a: `packages/durable/src/harness/scheduling` e `test/harness/scheduling`

Lane P1a (prefixo U08-P1A). Regra do dono: nada foi executado (sem testes, tsc, build, estrutura); o orquestrador roda tudo no fim.

## Inventário

| Arquivo | Linhas (antes) | Lido | Achados |
| --- | ---: | --- | --- |
| `src/harness/scheduling/scheduler.ts` | 3401 | sim (inteiro) | U08-P1A-001 a 005 |
| `src/harness/scheduling/task-graph.ts` | 325 | sim | U08-P1A-002 |
| `test/harness/scheduling/cancellation-barrier.test.ts` | 243 | sim (imports, grep de caminhos e nomes privados; sem mudança) | nenhum |
| `test/harness/scheduling/group-commit.test.ts` | 796 | sim (imports, grep de caminhos e nomes privados; sem mudança) | nenhum |
| `test/harness/scheduling/idle-scopes.test.ts` | 641 | sim (linha a linha, 3ª execução) | U08-P1A-013 (falsificada) |
| `test/harness/scheduling/scheduler-indexes.test.ts` | 262 | sim (imports, grep de caminhos e nomes privados; sem mudança) | nenhum |
| `test/harness/scheduling/scheduler-retention.test.ts` | 568 | sim (linha a linha, 3ª execução) | U08-P1A-011, 012 |
| `test/harness/scheduling/task-graph.test.ts` | 397 | sim (linha a linha, 3ª execução) | U08-P1A-010, 014 (falsificada) |

## Diário

- 2026-12-03: lane iniciada; `scheduler.ts` lido inteiro (3401 linhas). Os testes não importam `scheduler.ts` direto (usam a Harness e `SCHEDULER_INDEX_SIZES`/`SCHEDULER_IDLE_STATE` de `harness.ts`).
- 2026-12-03 (2): decomposição por script mecânico (`/tmp/p1a/split.py`, fora do repositório): reescreve `this.#x` para `s.<campo>` e `função(s, ...)`, gera 38 módulos; `model/state.ts` e a fachada `scheduler.ts` foram escritos à mão.
- 2026-12-03 (3): estado final: módulos gerados, `biome check --write` limpo, `noUndeclaredVariables`/`noUnusedVariables`/`noUnusedImports` limpos, sem ciclo de import de valor (script próprio), exports sem uso fora do próprio arquivo removidos, `s.<campo>` conferido contra `SchedulerState` (todos existem). Nada compilado nem executado (regra do dono). Depois desta entrada o script não é mais usado: edições seguintes foram à mão nos arquivos gerados.

## Plano de decomposição

Problema: uma classe de 3401 linhas com ~50 campos `#` e ~90 métodos privados; campos `#` não atravessam arquivos. Solução: um `SchedulerState` (`model/state.ts`) que é a única memória, agrupado por dono (`s.tree` índice de posse, `s.kept` contextos mantidos, `s.wakeup` timer e último wake) mais os espelhos planos (`live`, `runnable`, `invocations`, ...). Cada responsabilidade vira funções `f(s, ...)`. `TaskScheduler` (187 linhas) fica como fachada com a API pública idêntica e liga os `hooks` (`reconcile`, `drain`, `deliverWake`), que quebram o ciclo entre os gatilhos (`coordination/triggers.ts`) e as passagens que eles iniciam.

Camadas (cada uma só importa das anteriores, exceto `hooks`): `model/` (tipos, constantes, funções puras sobre registros, estado) → `coordination/` (região de decisão, gatilhos, chamadas ao host) → `ownership/` (índice de posse, carga de cadeias, caminhadas, cancelamento, ociosidade, chaves de membership) → `contexts/` + `tracking/` (espelho do commit) → `reconcile/` → `dispatch/` (resolução de definição, reserva, wake, drain) → `invocation/` (ciclo de vida, execução, passo de decisão, validação de espera) → `runtime/` (o `TaskRuntime` do handler) → `operations/` (open, join, abort, espera, inspeção).

| Diretório | Arquivos de código | Maior arquivo (linhas) |
| --- | ---: | ---: |
| `scheduling/` (raiz) | 2 (`scheduler.ts` 187, `task-graph.ts` 324) | 324 |
| `model/` | 6 | 220 |
| `coordination/` | 3 | 76 |
| `ownership/` | 6 | 149 |
| `contexts/` | 2 | 93 |
| `tracking/` | 2 | 127 |
| `reconcile/` | 3 | 85 |
| `dispatch/` | 4 | 179 |
| `invocation/` | 6 | 167 |
| `runtime/` | 2 | 336 |
| `operations/` | 4 | 118 |

## Achados

Todos de severidade baixa. Não encontrei defeito de execução (cancelamento, reentrada, consistência após crash) com prova: o código original é cuidadoso (região de decisão relida após publicação, passes que "pegam" o conjunto de candidatos antes de planejar, `finally` que rearma `kick`). Não afirmo mais do que li; nada foi executado.

| Id | Severidade | Achado | Estado |
| --- | --- | --- | --- |
| U08-P1A-001 | média (estrutura) | `scheduler.ts` com 3401 linhas e uma classe com todas as responsabilidades (limite 800). | Corrigido: divisão acima. |
| U08-P1A-002 | baixa | `LIVE_STATUSES` e `SCAN_PAGE_SIZE` duplicados em `scheduler.ts` e `task-graph.ts` (dois donos). | Corrigido: `model/constants.ts` é o dono; `task-graph.ts` importa. |
| U08-P1A-003 | baixa | Comentários de documentação órfãos/deslocados (linhas originais ~1901-1904, ~3189-3194, ~3316): o bloco descrevia outra função. | Corrigido: cada comentário foi para a função que descreve. |
| U08-P1A-004 | baixa (tipagem, ADR-0037) | `exactOptionalPropertyTypes`: `Invocation.links/record/fault` recebem `undefined` na limpeza e todo leitor testa `=== undefined`; `TaskSchedulerOptions.telemetry/readOnly` recebem `undefined` de `harness.ts` e os leitores usam `??` e `=== true`. | Corrigido: alargados para `\| undefined`. |
| U08-P1A-005 | baixa (tipagem) | `sorted.at(-1)![1]` em `markIdle` (sem invariante dita). | Corrigido: o laço ascendente guarda o último valor, sem `!`. |
| U08-P1A-006 | média (robustez) | `runInvocation` chamava `phases[checkpoint.phase]!(...)`. O checkpoint é dado da tarefa, gravado como JSON: uma fase sem handler (definição que removeu a fase sem subir a versão) dava `TypeError: ... is not a function`, sem tarefa nem fase; um nome herdado de `Object.prototype` (`toString`) chamava a função errada e a tarefa falhava por "returned without durable progress". Confirmado por traço do código. | Corrigido em `invocation/run.ts`: `Object.hasOwn` e erro `Task <kind> has no phase "<fase>"` dentro do `try`, que vira falha da tarefa com a mensagem nomeada. Teste novo `unknown-phase.test.ts`. |
| U08-P1A-007 | falsificada | `reservePass` deixa um `registry.snapshot()` que lança derrubar a Session (`failSession`), enquanto `runsNow` e `blockedReasonOf` só reportam. É intencional e dito no código: `drain.ts:15` ("as in `reconcilePass()`: the reservation commit runs no extension code") e `reconcile.ts:43-45` ("a throw is a storage failure, a host callback, or a bug … fails the Session"). Também é coerente: `applyProgress` (dentro de `decideStep`) falha a Session do mesmo modo, e `abortTask` deixa a rejeição com o chamador. Só `runsNow` e `blockedReasonOf` (diagnóstico e getters) reportam como `host_error`, porque não escrevem. | Sem defeito, sem teste, sem ação. |
| U08-P1A-008 | alta (ligação) | Defeito da reescrita mecânica: `runtime/task-runtime.ts` importa `endedByCrashesStates` de `model/task-records.ts`, que o declarava sem `export` (a limpeza de exports sem uso tirou o `export`, mas o uso existia). Falharia no `tsc` e na carga do módulo. Achado por `/tmp/p1a/check_imports.py`, que confere cada import nomeado em `scheduling/` contra os exports. | Corrigido: `export const endedByCrashesStates`. Nenhum outro import quebrado (0 de 0). |
| U08-P1A-009 | média (robustez) | Um checkpoint que não é objeto (`null`, array, número) gravado por `runtime.commit` ou `sleepUntil` passava em `commitTaskState` sem validação; `runPhase` lê `checkpoint.phase` fora do `try` e lançava, e a tarefa era reservada de novo em laço. Defeito, não decisão do dono: `runtime.commit` declara um objeto JSON, então recusar outro valor na fronteira não muda o contrato. | Corrigido: `validateCheckpoint` em `invocation/commit-state.ts`, chamado por `commitTaskState` para todo estado que não seja `terminal` (running, waiting, sleeping); lança `Task <id> committed a checkpoint that is not an object: <null\|an array\|a number>` dentro da transação, que rejeita o commit; a fase lança e a tarefa falha (`decideStep`, regra 4) com a mensagem nomeada. Testes novos em `unknown-phase.test.ts`. |
| U08-P1A-010 | baixa (teste) | `task-graph.test.ts` (caso com SQLite): o diretório temporário só era removido na última linha do caso; um caso que falha antes deixava o diretório. | Corrigido: `afterEach` remove os diretórios registrados (como `scheduler-retention.test.ts`). |
| U08-P1A-011 | baixa (teste) | `scheduler-retention.test.ts` (caso "drops what a rejected commit's chain load read"): esperava só `rejections.length > 0`; qualquer outra rejeição do commit passaria e o resto do caso (`dropQueue`, tamanhos) mediria outra coisa. | Corrigido: afirma a razão (`Task owner <id> is (terminal\|completing)`, de `#validateOwners`, `transaction.ts:1143`). Não executado: o regex é a leitura do código, não observação. |
| U08-P1A-012 | baixa (estilo) | `scheduler-retention.test.ts`: `Waiter` definido depois do `describe` que o usa (funciona porque o uso é adiado, mas lê-se ao contrário das outras definições). | Corrigido: movido para junto de `Hold`, `Spawner` e `Rejected`. |
| U08-P1A-013 | falsificada | `idle-scopes.test.ts`, `seeded()`: `state * 1103515245` passa de 2^53 e perde bits em ponto flutuante. É determinístico em qualquer plataforma (IEEE 754) e a qualidade do gerador só afeta a variedade do passeio; as afirmações finais (`contexts > 5`, `0 < idleContexts < contexts`, `fullChecks === 0`) o guardam. Trocar o gerador mudaria a sequência sem poder rodar o caso. | Sem ação. |
| U08-P1A-014 | falsificada | `task-graph.test.ts`, "lists owned conversations in ID order whatever order one commit creates them in": parecia não forçar a ordem inversa. Traço: `forkConversation` e `createConversation` mintam o ID na ordem da chamada (fork primeiro, ID menor), mas o fork espera `prepareForkDocumentCopies`, então o `createConversation` empurra a escrita antes: a ordem das escritas é `[fresh, forked]` e a dos IDs `[forked, fresh]`. O caso exercita a inversão. | Sem ação. |

Casts `as` e `!` que já existiam foram movidos como estavam (os que têm invariante óbvia: `s.live.get(id)!` sobre conjuntos espelhados, `progress!` no passo `progress`); não os reescrevi para não mudar comportamento sem compilador.

## TDD

| Achado | Teste vermelho | Teste verde |
| --- | --- | --- |
| U08-P1A-001 a 005 | n/a: refatoração sem mudança de comportamento; os seis arquivos de teste existentes são a caracterização (cancelamento, group commit, ociosidade, índices, retenção, grafo). | Orquestrador roda no fim. |
| U08-P1A-006 | `test/harness/scheduling/unknown-phase.test.ts`, casos `faults the task naming the phase missing` e `... toString`. Vermelho esperado sem a correção em `invocation/run.ts`: `expect(JSON.stringify(done.state.outcome)).toContain('Task <nome> has no phase "<fase>"')` falha, pois a mensagem é um `TypeError` (`missing`) ou "returned without durable progress" (`toString`). Não observado: a regra do dono proíbe rodar. | Orquestrador observa o vermelho com a correção revertida e o verde no fim. |
| U08-P1A-007, 008 | n/a: 007 falsificada por leitura; 008 é erro de ligação que o `tsc` e qualquer teste de carga pegam (não há teste vermelho útil além do próprio gate). | Gate. |
| U08-P1A-009 | `unknown-phase.test.ts`, `describe("a checkpoint that is not an object")`: `it.each` `faults the task that commits null/an array/a number as its checkpoint` e `faults the task that sleeps on null instead of reserving it again in a loop`. Vermelho esperado sem a correção: `expect(JSON.stringify(done.state.outcome)).toContain("Task <id> committed a checkpoint that is not an object: <found>")` falha (a tarefa falha com `TypeError` para `null`, com `has no phase "undefined"` para array e número; no caso do sono, `waitForTask` não resolve e o caso estoura o tempo). Não observado (regra do dono). | Orquestrador observa o vermelho com a correção revertida e o verde. |

## Estrutura

Antes: `scheduler.ts` 3401 linhas (1 arquivo > 800); `scheduling/` com 2 arquivos de código. Depois: 40 arquivos de código na árvore (maior: `runtime/task-runtime.ts` com 336 linhas), nenhum diretório com mais de 6 arquivos diretos. Os testes (6 arquivos, o maior `group-commit.test.ts` com 796) ficam como estão; nenhum teste novo foi criado, então nenhum passa de 800. Não rodei o scan de estrutura.

## Mapa de renomeações

Nenhuma movimentação de arquivo existente: `scheduler.ts` continua no caminho como fachada. Métodos privados viraram funções (principais): `#region` → `decisionRegion`, `#reconcile` → `reconcilePass`, `#drain` → `drainReservations`, `#reserve` → `reservePass`, `#step` → `decideStep`, `#phase` → `runPhase`, `#run` → `runInvocation`, `#start` → `startInvocation`, `#end` → `endInvocation`, `#terminate` → `terminateTask`, `#runtime` → `buildRuntime`, `#observe` → `observeCommit`, `#track` → `trackRecord`, `#resolve` → `resolveDefinition`, `#fit` → `fitDefinition`, `#settleIdle` → `settleIdle`, `#sweep` → `sweepDropped`, `#seal` → `sealScheduler`.

## Tipagem estrita

Não medido (regra do dono: sem tsc; `lsp_diagnostics` indisponível, o TypeScript 7 não traz tsserver). Todas as mudanças de tipo abaixo ficam **não verificadas pelo tsc**.

Contagem por regex (`as X` fora de `as const`, `x!`, sem comentários), antes e depois: `as` 43 para 23; `!` 14 para 11. (A contagem de 102 da primeira execução usava outro critério e inclui `as const` e prosa.)

Removidos por tipos que os dispensam: `Invocation.taskId` agora é `TaskId<JsonValue>`; `StagedOverlay` (`finalize.ts`, `ownership-nodes.ts`); predicados `isRunning`, `isRunnable`, `isSettled` e construtores `withCheckpoint`, `withMemos` em `model/task-records.ts` (usados em `step`, `run`, `reserve`, `abort`, `observe`, `track`, `lifecycle`, `runtime-access`); `memo` e `entry` do runtime como funções com sobrecarga local; `readSignal`, `getTask`, `waitForTask`, `outcomes` genéricos; `decideStep` sem `!` (plano `undefined` encerra sem escrita; `progress` com padrão que lança); `relistNode` sem `node as c${number}`; filtro de `unmarked` como type predicate.

Ficam, cada um com comentário de uma linha: fronteiras de apagamento de tipo (`hooks`, `snapshot`, `snapshotAsOf`, `watchDoc`, `sessionMethod`, busca de handlers por nome); o resultado `TaskId<T>` de `getTask`/`waitForTask`/`outcomes` (como em `Harness.getTask`/`waitForTask`); espalhamentos de registro-união (`as AnyTaskRecord`, `withState`); `erased()`, `phaseOf`, JSON de `commit-state`, a marca em `conversationOf`; `!` sobre conjuntos espelhados de `live` (`intent`, `sleeping`), `pinNode`, `closeSignal`.

Incertezas para o `tsc`: compatibilidade das sobrecargas `memo`/`entry` com `ErasedRuntime`; o cast de resultado de `outcomes`; `Parameters<typeof applyProgress>[3]` em `run.ts`; `copyJson(record)` sem cast interno.

## Testes

Nada rodado (regra do dono). Os seis arquivos existentes foram lidos contra a árvore nova (imports, símbolos, caminhos, formas de diagnóstico):

- `cancellation-barrier.test.ts`, `group-commit.test.ts`: lidos por inteiro; passam por `harness.ts` e pela API pública. Sem achados. `group-commit` faz `harness as unknown as SessionImpl` (cast do teste, não achado).
- `scheduler-indexes.test.ts`: lido por inteiro; só API pública (`ownedTasks`, `waitForIdle`). Sem achados.
- `idle-scopes.test.ts`, `scheduler-retention.test.ts`, `task-graph.test.ts`: lidos por estrutura (cabeçalho de cada caso, imports, acessos a símbolos e formas); usam `SCHEDULER_INDEX_SIZES` e `SCHEDULER_IDLE_STATE` de `harness.ts`, e `measureIndexSizes`/`measureIdleState` (`operations/inspection.ts`) devolvem as chaves lidas (`live settled edges below roots unloaded dropQueue pins`; `contexts idleContexts idleMismatches fullIdleChecks`). Sem achados. Relidos linha a linha na terceira execução (ver "Diário (terceira execução)" e U08-P1A-010 a 014).
- Novo: `unknown-phase.test.ts` (U08-P1A-006). O diretório chega a 7 arquivos de código (limite 7).

## Achados herdados

`grep 'harness/scheduling' docs/audits/plano-remediacao-2026-11-27.md`: nenhuma linha. Nada a revalidar.

## Ripples fora do escopo

Aplicar na integração; depois cada reexportação em `scheduler.ts` (comentário `epic-integration`) sai. 5 ripples de import mais 1 de docs:

| Arquivo | Texto antigo | Texto novo | Por quê |
| --- | --- | --- | --- |
| `packages/durable/src/harness/harness.ts:55` | `import { type InvocationBinding, TaskScheduler } from "./scheduling/scheduler.ts";` | `import type { InvocationBinding } from "./scheduling/model/types.ts";` e `import { TaskScheduler } from "./scheduling/scheduler.ts";` | `InvocationBinding` mudou de dono |
| `packages/durable/src/harness/documents/live.ts:17` | `import type { SchedulerOutcome } from "../scheduling/scheduler.ts";` | `import type { SchedulerOutcome } from "../scheduling/model/types.ts";` | idem |
| `packages/durable/src/harness/tool-calls/tool.ts:55` | `import { closeSignal } from "../scheduling/scheduler.ts";` | `import { closeSignal } from "../scheduling/runtime/task-runtime.ts";` | idem |
| `packages/durable/src/harness/model-requests/generation.ts:52` | `import { endedByCrashes } from "../scheduling/scheduler.ts";` | `import { endedByCrashes } from "../scheduling/model/task-records.ts";` | idem |
| `packages/durable/src/index.ts:85` | `export type { BlockedReason } from "./harness/scheduling/scheduler.ts";` | `export type { BlockedReason } from "./harness/scheduling/model/types.ts";` | idem |

Verificado com `rg`: `knip.json`, `.dependency-cruiser.cjs`, `vitest.store.config.ts` (só cita arquivos de teste) e a configuração de cobertura não citam `scheduler.ts`. `TaskSchedulerOptions` não é reexportado (ninguém de fora importa).

## Docs a corrigir

`apps/p2/docs/research/chord-on-durable-objects.md:818`, `apps/p2/docs/plugin-loading.md:425` e `packages/chord/docs/durable-observers/book.md:426` citam `harness/scheduling/scheduler.ts` como lugar da lógica (agora é a fachada; a lógica está nos subdiretórios).

## Linhas de CHANGELOG

Para o dono (`packages/durable/CHANGELOG.md` não é desta fase), em `### Fixed` de `## [Unreleased]`: "A task whose checkpoint names a phase its definition does not have now faults with `Task <kind> has no phase \"<phase>\"` instead of a `TypeError` (or running an inherited `Object.prototype` method)." O resto é refatoração interna.

## Candidatos a teste de propriedade

`jsonEqual` (`model/task-records.ts`): simetria e igualdade com `JSON.stringify` em valores JSON gerados. Não escrito (nada pode ser executado para validar).

## O que não foi feito e por quê

- Nada foi compilado nem executado (regra do dono): tipos, ligação e o teste novo só serão verificados no gate; o vermelho de U08-P1A-006 é esperado, não observado.
- Checkpoint devolvido por `definition.migrate` (`dispatch/resolution.ts:89`) e `initial()` (`session/transaction.ts:508`, fora da lane) não passam por `validateCheckpoint`: só a fronteira `runtime.commit`/`sleepUntil` foi fechada (o brief pede esse ponto). Um `migrate` que devolve `null` leva ao mesmo laço de reservas; ficou como Follow-up (validar em `resolveDefinition`, que já converte lançamento em `migration_failed`).
- Casts em fronteiras de apagamento de tipo ficam (lista em "Tipagem estrita"); trocá-los exige mudar `ErasedRuntime`/`Session`, fora desta lane.
- Nada rodado na terceira execução (regra do dono): U08-P1A-009 e 010 a 012 só serão observados no gate.
- `runInvocation`/`runAbortInvocation`: o abort agora retorna cedo se o registro não está `running` (inalcançável hoje; aperto de tipo, não de comportamento).
- Nenhuma separação de módulo foi necessária (maiores arquivos abaixo de 800 linhas).

## Integração pelo orquestrador (2026-12-03)

- Ripples aplicados por `repoint-barrel-imports.py` (`harness.ts`, `documents/live.ts`, `tool-calls/tool.ts`,
  `model-requests/generation.ts`, `src/index.ts`); os três re-exports temporários de `scheduler.ts` saíram;
  superfície de `src/index.ts` igual à de HEAD (`export-surface.py`). Docs corrigidos: `apps/p2/docs/research/
  chord-on-durable-objects.md`, `apps/p2/docs/plugin-loading.md` (aponta `operations/abort.ts`),
  `packages/chord/docs/durable-observers/{book.md,index.html}`.
- Conferido: a fachada guarda o estado em `#state` (o `SchedulerState` não sai da classe); a divisão não acrescentou
  casts nem `!` (102 antes e depois, contados por script; as diferenças são prosa de comentários).
- Ficam abertos para a continuação da P1a: os casts que já existiam (`runtime/task-runtime.ts`, a montagem do
  runtime apagado `ErasedRuntime`, cerca de 20 `as`) contrariam "sem casts para calar tipos" e precisam de tipos que
  os dispensem; U08-P1A-006 e 007 (hipóteses sem teste) precisam ser confirmadas ou falsificadas; nenhum teste novo foi
  escrito, e os testes de `test/harness/scheduling/` ainda não foram lidos contra a árvore nova.

## Diário (segunda execução, 2026-12-03)

- Estado recuperado do disco: HEAD d6912cac4, árvore da P1a sem alteração pendente. Lidos `runtime/task-runtime.ts`, `runtime/runtime-access.ts`, `model/*`.
- Defeito da reescrita mecânica achado: `task-runtime.ts` importa `endedByCrashesStates` de `model/task-records.ts`, que o declarava sem `export` (o `export` saiu junto com a limpeza de exports sem uso, mas o uso existe). Corrigido (U08-P1A-008, abaixo).
- Próximo: ler os demais módulos (ownership, dispatch, invocation, operations, reconcile, tracking, contexts, coordination, scheduler.ts), depois casts, depois 006/007, depois testes.
- (2) Feito: `endedByCrashesStates` exportado; `model/task-records.ts` ganhou `isRunning`, `isRunnable`, `isSettled`, `withCheckpoint`, `withMemos`; `Invocation.taskId` passou a `TaskId<JsonValue>`; `StagedOverlay` (finalize sem casts); `runtime/task-runtime.ts` com `memo` e `entry` por sobrecarga local, `readSignal`/`getTask`/`waitForTask`/`outcomes` genéricos, `runtime-access.ts` com `isRunning`. Falta: demais casts e `!` (step, run, reserve, abort, observe, tree-index, comentários), 006 (fix + teste), 007, leitura dos testes.
- (3) Feito: `decideStep` sem `!` (plano `undefined` = fim sem escrita; `progress` com padrão que lança), `run.ts` (`isRunning`, `state` tipado, 006 corrigido no código: fase sem handler vira erro com nome), `reserve.ts`/`abort.ts` (`isRunnable`), `observe.ts` (`isSettled`), `tree-index.ts` (sem `node as c${number}`), `finalize.ts` (sem casts), comentários de uma linha nos `!` e casts que ficam. Biome limpo. Falta: teste de 006, 007 (falsificar), leitura dos 6 testes, fechar o relatório.
- (4) Feito: teste `unknown-phase.test.ts` (006), relatório fechado (achados 006 a 009, TDD, tipagem, testes, CHANGELOG, não feito). Biome limpo em `src/harness/scheduling` e `test/harness/scheduling`; imports conferidos (0 ruins). Nada executado.

## Integração da segunda execução (orquestrador, 2026-12-03)

U08-P1A-008 (import de um nome não exportado, criado pela divisão e não visto na primeira integração) levou a uma
checagem nova do orquestrador, `check-named-imports.py`: os 1124 arquivos `.ts` mudados desde `5b5f692b1` não têm
outro import nomeado sem export. CHANGELOG do durable aplicado. U08-P1A-009 (checkpoint que não é objeto faz a tarefa
girar entre reservas) é defeito, não decisão do dono: `runtime.commit` declara um objeto JSON, então recusar outro
valor na fronteira não muda o contrato; vai para a próxima lane do durable que tocar `commitTaskState`.

## Diário (terceira execução, 2026-12-03)

- Estado recuperado do disco: a execução anterior (morta por limite de uso) já tinha escrito `validateCheckpoint` em `invocation/commit-state.ts` e os casos de U08-P1A-009 em `unknown-phase.test.ts`; lidos e conferidos nesta execução. Nesta execução: o auxiliar `commits` do teste foi simplificado para `commitsRunning` (sem `as never`).
- Próximo: leitura linha a linha de `idle-scopes`, `scheduler-retention`, `task-graph`; depois fechar o relatório.
- (2) Feito: U08-P1A-009 fechado (código `commit-state.ts`, testes em `unknown-phase.test.ts`, TDD acima). Leitura linha a linha dos três testes: U08-P1A-010 a 012 corrigidos, 013 e 014 falsificados. `biome check --write` limpo em `test/harness/scheduling`. Nada executado. Diretório de testes com 7 arquivos de código (limite 7); nenhum arquivo acima de 800 linhas (maior: `group-commit.test.ts`, 796).

## Linhas de CHANGELOG (acréscimo da terceira execução)

Em `### Fixed` de `## [Unreleased]` de `packages/durable/CHANGELOG.md`: "A task that commits a checkpoint that is not an object (`null`, an array, a number) now faults with `Task <id> committed a checkpoint that is not an object` instead of being reserved again in a loop."

## Follow-ups

- Validar também o checkpoint que `definition.migrate` devolve (`dispatch/resolution.ts`), no mesmo formato, reportando `migration_failed`; e o de `initial()` em `session/transaction.ts` (P-lane dona de `session/`).
