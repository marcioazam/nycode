# P1b do durable: extensões da Harness e testes de tarefas (2026-12-03)

Lane P1b da fase 2 do `packages/durable`, feita por um fork da sessão principal enquanto a conta das lanes estava em
429. Caminhos próprios: `src/harness/extensions/**`, `test/harness/tasks/**`, `test/harness/extensions/**`. Nada
executado (regra do dono): só leitura, `rg` e `biome check --write` nos arquivos próprios.

## Inventário

| Arquivo | Linhas | Lido |
|---|---|---|
| `src/harness/extensions/define.ts` | 66 | sim |
| `src/harness/extensions/registry.ts` | 114 | sim |
| `src/harness/extensions/registry-reader.ts` | 34 | sim |
| `test/harness/extensions/registry.test.ts` | 303 | sim |
| `test/harness/extensions/registry-reader.test.ts` | 203 | sim |
| `test/harness/tasks/signals.test.ts` | 690 | sim |
| `test/harness/tasks/sleep.test.ts` | 451 | sim |
| `test/harness/tasks/tasks/*` (5 arquivos) | 1877 | sim |
| `test/harness/tasks/structured-concurrency/*` (6 arquivos) | 2068 | sim |
| `test/harness/tasks/ownership/*` (4 arquivos) | 1480 | sim |

Nenhum arquivo acima de 800 linhas; diretórios: `tasks/` 2 arquivos diretos, `tasks/tasks/` 5,
`tasks/structured-concurrency/` 6, `tasks/ownership/` 4, `extensions/` 2 (teste) e 3 (fonte).

## Achados

| Id | Severidade | Arquivo:linha | Evidência | Correção | Estado |
|---|---|---|---|---|---|
| U08-P1B-001 | média | `src/harness/extensions/registry.ts:91` (`#publish`) | os ouvintes eram chamados em sequência sem isolamento: um que lança impedia os seguintes de serem avisados; o registry é da aplicação e acorda várias Harnesses (cada scheduler assina em `scheduling/operations/lifecycle.ts:24`), então uma Harness ficava com tarefas bloqueadas sem acordar, e `install()`/`uninstall()` lançavam com a publicação já feita; os irmãos isolam cada ouvinte (`notifyBlocked` em `scheduling/coordination/host-calls.ts:69`, `contained` na Session) | todo ouvinte roda; o erro é lançado depois do último (o próprio erro, ou `AggregateError` com vários); comentário de `#publish` diz que a publicação vale | corrigido |
| U08-P1B-002 | baixa | `test/harness/extensions/registry-reader.test.ts:38,90` | `(error as Error).message` e `(error as { reason?: string }).reason`: casts num `catch` | `error instanceof Error ? ... : String(error)` e `isChordError(error)` (exportado por `@nycode/chord`) | corrigido |
| U08-P1B-003 | média | `test/harness/tasks/ownership/ownership-test-support.ts:157` (`waitUntil`) | cópia da espera de `test/support/task-support.ts` (`eventually`) com teto fixo de 2,5 s (500 x 5 ms): a classe de teste instável sob carga que `docs/MEMORY.md` (2026-12-02) registra; 17 usos em `aborts.test.ts` e `holds.test.ts` | removida; os usos chamam `eventually` (teto de 4 s com mínimo de 200 voltas) | corrigido |
| U08-P1B-004 | média | `test/harness/tasks/structured-concurrency/structured-concurrency-test-support.ts:168` (`until`) | repasse de uma linha para `waitFor` de `test/support/chat-support.ts`, uma terceira espera (5 s de relógio, igual ao timeout padrão do vitest, então um atraso vira timeout em vez de "Condition was not reached"); 51 usos em 4 arquivos | `until` removido; os usos chamam `eventually`; `waitFor` fica como ripple para o dono de `test/support` | corrigido aqui; ripple aberto |
| U08-P1B-005 | baixa | `structured-concurrency-test-support.ts:188` | cabeçalho de seção `// ─── Ownership ───` sem código (resto da divisão do arquivo de teste) | removido | corrigido |
| U08-P1B-006 | baixa | `test/harness/tasks/signals.test.ts:524` (`startParent`) | `(record!.state as { readonly on: readonly TaskId[] }).on as [TaskId, TaskId]`: `!` e cast duplo para ler os filhos | estreitamento por `state.status === "waiting"` e erro explícito se faltar um filho | corrigido |
| U08-P1B-007 | baixa | `test/harness/tasks/tasks/tasks-test-support.ts:62` (`markDurably`) e `tasks/abort-and-close.test.ts:195` | `while (!(await harness.getTask(id, context))?.abortRequested) await flush();`: espera sem teto; se a marca não chega, o teste trava até o timeout do vitest em vez de dizer o que faltou | `eventually(...)` (a espera única do pacote) | corrigido |
| U08-P1B-008 | baixa | `test/harness/tasks/tasks/runtime-and-scheduling.test.ts:224,293` | `(storage as { publishing?: ... }).publishing = ...`: cast para instalar o gancho opcional `Storage.publishing`, que `MemoryStorage` não implementa | `const hookable: Storage = storage` (alargamento, sem cast) e a atribuição por ela | corrigido |
| U08-P1B-009 | baixa | `test/harness/tasks/structured-concurrency/tool-rounds.test.ts` (6 usos) e `:290` | usava `waitFor` de `chat-support.ts` (a terceira espera, U08-P1B-004); `(entry.model[0] as ToolResultMessage)` depois de testar `role`, quando o estreitamento pelo `role` (linha 264 do mesmo arquivo) dispensa o cast | `eventually`; variável local estreitada por `role` | corrigido |
| U08-P1B-010 | baixa | `structured-concurrency/waiting-and-completion.test.ts:542` | cabeçalho `// ─── Abort order ───` acima de `describe("definitions and waits")` (o `describe("abort order")` está em `abort-and-boundaries.test.ts`): resto errado da divisão | removido | corrigido |
| U08-P1B-011 | baixa | `structured-concurrency/recovery.test.ts:111` | `((await state(...)) as unknown as { on: TaskId<string>[] }).on` | estreitar por `status === "waiting"`; o tipo de `found.ids` em `parentOf` (`TaskId<string>[]`) contra `on` (`readonly TaskId[]`) depende da variância do `TaskId` marcado, que só o tsc confirma | aberto (para a verificação final) |
| U08-P1B-012 | baixa | `test/harness/tasks/ownership/tools-and-supervisors.test.ts:33,89,155,194` | sentinela `{} as ConversationHandle`; `deferred<{ submitting: Promise<unknown> }>` seguido de `(await submitting) as Submission`; `(error as Error).message` num `catch` | sentinela `"unset"` no tipo; `Promise<Submission>` no `deferred` (o cast some); `error instanceof Error ? ... : String(error)` | corrigido |

## TDD

| Achado | Teste | Vermelho esperado sem a correção |
|---|---|---|
| U08-P1B-001 | `test/harness/extensions/registry.test.ts` "tells every listener of a publication even when one throws, then throws the failure" | `expected [] to deeply equal [ 'a' ]` (o segundo ouvinte nunca roda) |

## Estrutura

Sem mudança necessária (todos os arquivos e diretórios dentro dos limites).

## Tipagem estrita

Nada medido (regra do dono). Lido contra as quatro flags: a fonte (`define.ts`, `registry.ts`, `registry-reader.ts`) não
tem índice sem checagem, opcional atribuído com `undefined`, `override` faltando nem `switch` com queda; `section()` já
usa espalhamento condicional para `tag` (ADR-0037). Nos testes, os casts removidos estão nos achados; ficam, com motivo,
os casts para `SessionImpl` (regressivos #11892 e o tamanho do cache de documentos), os de duplos de dublês de stream e
de valor não JSON proposital (`tool-rounds.test.ts:255,396`), o `setTask` (ripple 2) e U08-P1B-011 (aberto).

## Ripples fora do escopo

Formato: `caminho | texto antigo | texto novo | por quê`.

1. `packages/durable/test/support/task-support.ts` (novo helper) e os 13 usos de `(tx as unknown as { setTask(value: unknown): void }).setTask(...)` em 7 arquivos (`structured-concurrency-test-support.ts`, `recovery.test.ts`, `ownership/aborts.test.ts`, `ownership/holds.test.ts`, `tool-calls/nested-tools/calls-and-keys.test.ts`, `scheduling/scheduler-retention.test.ts`, `scheduling/scheduler-indexes.test.ts`) | o cast duplo repetido | um `writeTaskRecord(tx, record)` em `test/support` com o único cast e o porquê (semear estados que só um crash deixa; `Transaction.setTask` é interno) | um dono por regra; dono: P5b.
2. `packages/durable/test/support/` (novo helper de diretório temporário) | `mkdtemp(join(tmpdir(), ...))` com limpeza própria no `afterEach`, repetido em 66 arquivos de teste do durable (aqui: `sleep.test.ts`, `signals.test.ts`, `structured-concurrency-test-support.ts`, `ownership/*`) | um helper de caminho SQLite temporário com limpeza registrada uma vez | duplicação; dono: P5b.
3. `packages/durable/test/support/task-support.ts` | `gate`/`open` de portões nomeados e `status`/`state` (`(await harness.getTask(id, context))!.state`) copiados em `ownership-test-support.ts` e `structured-concurrency-test-support.ts` | um par de helpers no apoio compartilhado | duplicação de baixa gravidade; dono: P5b.
4. `packages/durable/test/support/chat-support.ts:93` (`waitFor`) e seus chamadores fora destes caminhos | `waitFor(check, timeoutMs)` com pausas de 5 ms e teto de 5 s | `eventually` de `test/support/task-support.ts` | uma regra de espera no pacote (U08-P1B-004); dono: P5b (`test/support`).

## Linhas de CHANGELOG

Para `packages/durable/CHANGELOG.md` (fora desta lane), `## [Unreleased]` / `### Fixed`:

- A registry listener that throws no longer keeps the other listeners (other Harnesses' schedulers) from being woken; the install or uninstall is published and the failure is thrown after every listener ran.

## Docs a corrigir

Nenhum. O comentário de `Registry.install` em `src/harness/types.ts` ("Publishes at once") continua certo; o detalhe do erro de ouvinte está em `#publish`.

## O que não foi feito e por quê

- Nada executado: o vermelho de U08-P1B-001 e todos os testes editados esperam a verificação final; `biome check --write`
  limpo nos arquivos tocados e `check-named-imports.py` sem faltas.
- U08-P1B-011 ficou aberto: trocar o cast depende da variância de `TaskId<R>`, que só o tsc confirma.
- Ripples 1 a 4 são de `test/support` (P5b): `waitFor`, `setTask` por cast, diretório temporário e portões nomeados.
- A troca de `waitUntil`/`until`/`waitFor` por `eventually` muda o passo da espera (pausas de 5 ms por `flush()`) e o
  teto (de 2,5 s ou 5 s para 4 s com mínimo de 200 voltas): um teste que dependia de tempo de relógio passando entre as
  checagens aparece na verificação final.

## Diário

- 07:09Z: relatório criado; inventário.
- 07:15Z: `ownership/*` lidos (U08-P1B-012). Relatório fechado: todos os arquivos lidos por inteiro.
- 07:15Z: `publication.test.ts` e `structured-concurrency/*` lidos (U08-P1B-009 a 011). Próximo: `ownership/{aborts,holds,tools-and-supervisors}.test.ts`.
- 07:14Z: `tasks/tasks/` lido exceto `publication.test.ts` (U08-P1B-007, 008). Mantidos com motivo: os casts para `SessionImpl` em `phases.test.ts:201` e `runtime-and-scheduling.test.ts:228,297` (os regressivos #11892 interceptam `touch` da Session para reproduzir uma corrida; não há seam público e criar um só para teste seria API nova).
- 07:13Z: `sleep.test.ts` e `signals.test.ts` lidos (U08-P1B-006; ripples 2 a 4). Próximo: `tasks/tasks/*`.
- 07:12Z: `registry-reader.test.ts` lido (U08-P1B-002); apoios de `tasks/tasks`, `ownership` e `structured-concurrency` lidos (U08-P1B-003 a 005). Próximo: os arquivos de teste de tarefas, um a um.
- 07:10Z: fonte lida por inteiro; U08-P1B-001 (teste antes da correção); `registry.test.ts` lido. Próximo: `registry-reader.test.ts`, depois os testes de tarefas.

## Integração pelo orquestrador (2026-12-03 07:50Z)

Feita por um fork da sessão principal enquanto a conta das lanes estava em 429. Imports nomeados conferidos
(`check-named-imports.py`), nenhuma asserção removida, CHANGELOG aplicado. Os ripples 1 a 4 (uma espera única
`eventually`, helpers de `setTask`, de diretório temporário e de portões em `test/support/`) vão para a lane P5b, dona
de `test/support/**`. U08-P1B-011 fica aberto até o tsc confirmar a variância de `TaskId<R>`.
