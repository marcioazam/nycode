# U08-P4b: packages/durable, submissions + run-control + failure-recovery

Lane P4b. Prefixo dos achados: U08-P4b. Escopo: `packages/durable/test/harness/submissions`, `test/harness/run-control`, `test/harness/failure-recovery`; fonte exercida só quando um achado exigir conserto, sem editar arquivos da lane P4a.

## Inventário

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| test/harness/failure-recovery/blocked.test.ts | 551 | sim | U08-P4b-001 (parte) |
| test/harness/failure-recovery/generation-recovery.test.ts | 400 | sim | U08-P4b-005 |
| test/harness/failure-recovery/nested-tools-restart.test.ts | 729 | sim | U08-P4b-006 |
| test/harness/failure-recovery/restart-failure.test.ts | 800 | sim | U08-P4b-001, 002, 003 |
| test/harness/failure-recovery/storage-failure.test.ts | 659 | sim | nenhum |
| test/harness/failure-recovery/tasks-recovery/blocked-handover-and-open.test.ts | 508 | sim | nenhum |
| test/harness/failure-recovery/tasks-recovery/recovery-and-crashes.test.ts | 332 | sim | nenhum |
| test/harness/failure-recovery/tasks-recovery/tasks-recovery-test-support.ts | 97 | sim | nenhum |
| test/harness/failure-recovery/tools-recovery.test.ts | 469 | sim | U08-P4b-005 |
| test/harness/run-control/after-run/after-run-test-support.ts | 169 | sim | U08-P4b-001 (parte) |
| test/harness/run-control/after-run/hooks-and-run-end.test.ts | 473 | sim | U08-P4b-004 |
| test/harness/run-control/after-run/tasks-history-and-limits.test.ts | 630 | sim | U08-P4b-004 |
| test/harness/run-control/continue.test.ts | 438 | sim | U08-P4b-001, 002 |
| test/harness/run-control/hook-reads.test.ts | 94 | sim | nenhum |
| test/harness/run-control/hook-tasks.test.ts | 399 | sim | nenhum |
| test/harness/run-control/turn-limit.test.ts | 359 | sim | U08-P4b-001 (parte) |
| test/harness/submissions/failed-run-inbox.test.ts | 82 | sim | nenhum |
| test/harness/submissions/inbox/inbox-test-support.ts | 102 | sim | nenhum |
| test/harness/submissions/inbox/placement-and-resets.test.ts | 460 | sim | nenhum |
| test/harness/submissions/inbox/queue-lifecycle-and-storage.test.ts | 444 | sim | U08-P4b-007 |
| test/harness/submissions/inbox/usage.test.ts | 172 | sim | nenhum |
| test/harness/submissions/input-entries.test.ts | 471 | sim | U08-P4b-008 |
| test/harness/submissions/submissions.test.ts | 337 | sim | nenhum |
| test/harness/submissions/submit-in-commit.test.ts | 661 | sim | nenhum |

## Diário

- 2026-12-04: relatório criado com inventário. `git status --porcelain` dos caminhos próprios antes da edição: vazio. Próximo: leitura integral dos testes de submissions, depois run-control e failure-recovery; baseline de testes conforme autorização explícita do brief.
- 2026-12-04: lidos na íntegra os 9 arquivos de `test/harness/submissions` (inclusive `inbox/`). Baseline focado: 21 arquivos de teste, 266 testes, 0 falhas. `tsc` comum da raiz: exit 0, 0 erros nos caminhos próprios. `tsc` estrito: 5 erros nos caminhos próprios, todos em `run-control/after-run` (atribuição de `undefined` em tipo não alargado). Próximo: ler run-control.
- 2026-12-04: lidos na íntegra os 7 arquivos de `test/harness/run-control` (inclusive `after-run/`). Correção estrita escolhida: trocar as 5 atribuições explícitas de `undefined` por `delete` da propriedade opcional (mesma ausência sem alargar tipo). Demais achados ainda em revalidação. Próximo: ler failure-recovery.
- 2026-12-04 (retomada, segunda worker): a worker anterior morreu no meio da edição de `restart-failure.test.ts` (substituição do sleep fixo `stored()` por espera determinística via `observeCommits`). Estado reconstruído do disco; a edição estava coerente, mas o arquivo passou de 789 para 804 linhas — acima do limite de 800. Lidos na íntegra os 9 arquivos de `failure-recovery` que faltavam. Enxugado `restart-failure.test.ts` para exatamente 800 linhas: `liveValues` passou a usar o helper existente `documentValues` (mesmo filtro, sem duplicá-lo) e `storedLiveValues` deixou de devolver `detach` — morto, porque o harness é morto logo após a espera e um harness morto não publica mais nada. Corrigido U08-P4b-005 (`1 as never` → `ROOT_CONVERSATION_ID`). Verificações finais verdes (seção Testes).

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U08-P4b-001 | medium | afterEach de `blocked.test.ts:25`, `restart-failure.test.ts:52`, `continue.test.ts:52`, `turn-limit.test.ts:32`, `after-run-test-support.ts:33` | `await storage.close(context).catch(() => {})` engolia qualquer falha de close no cleanup — erro de storage real passaria despercebido e invalidaria o teste silenciosamente | `.catch(() => {})` removido nos 5 arquivos: falha de close agora falha o teste | corrigido |
| U08-P4b-002 | high | `restart-failure.test.ts` (`stored()`), `continue.test.ts:~252` | sleep fixo de 50 ms (`setTimeout(resolve, 50)`) para "esperar" commits de progresso chegarem ao Storage antes do crash simulado: corrida real — em máquina lenta o commit não chega e o teste falha intermitente; em máquina rápida o teste não testa o que diz | espera determinística: `observeCommits` observa os commits **armazenados** (`storedLiveValues`) e `waitFor` aguarda o valor `nycode.live` esperado aparecer de fato no storage antes do `kill()` | corrigido |
| U08-P4b-003 | low | `restart-failure.test.ts` | com a edição do achado anterior o arquivo passou de 789 para 804 linhas, acima do limite de 800 | `liveValues` passou a usar o helper existente `documentValues` em vez de refazer o filtro na mão; `storedLiveValues` simplificado (sem `detach` morto). Arquivo em exatamente 800 linhas | corrigido |
| U08-P4b-004 | low | `hooks-and-run-end.test.ts` (3x), `tasks-history-and-limits.test.ts` (2x) | 5 erros de `exactOptionalPropertyTypes`: atribuição explícita de `undefined` a propriedade opcional não alargada (`state.hookGate = undefined` etc.) | trocado por `delete state.hookGate` etc. — mesma ausência sem alargar o tipo, conforme ADR-0037 (os leitores testam presença, não `undefined`) | corrigido |
| U08-P4b-005 | low | `generation-recovery.test.ts:40`, `tools-recovery.test.ts:78,156` | `harness.snapshot(LiveDoc, 1 as never, context)`: cast `as never` desnecessário — `ROOT_CONVERSATION_ID` é exportado por `@nycode/durable` e usado nos arquivos irmãos | substituído por `ROOT_CONVERSATION_ID` nas 3 ocorrências | corrigido |
| U08-P4b-006 | low | `nested-tools-restart.test.ts:613` | `JSON.stringify(result!.content)` para achar um texto de erro: serialização frágil (depende da ordem de chaves e escapa o conteúdo) | extração tipada do texto: `result!.content.map((item) => (item.type === "text" ? item.text : "")).join("\n")` | corrigido |
| U08-P4b-007 | low | `queue-lifecycle-and-storage.test.ts:137` | `expect(JSON.stringify(ops[5])).not.toContain("f2")` — asserção redundante e indireta: a linha anterior já prova que todo op de `ops[5]` carrega array de valores vazio (`(op[4]).length === 0`), o que é mais forte e preciso que a ausência da substring | revertido pelo orquestrador: a asserção não é redundante (o `every` não olha o caminho `op[1]`), fica como estava | mantido |
| U08-P4b-008 | low | `input-entries.test.ts` | helpers duplicados verbatim com `inbox/inbox-test-support.ts` (`answer`, `gated`, `holdTool`, `toolRunning`, `HOLD`) — dois donos para a mesma regra | duplicatas locais removidas; import do support compartilhado. O `holdTool` compartilhado recebe o resultado como parâmetro (os dois call sites passam `{ output: [{ type: "text", text: "held" }] }`) | corrigido |

`as never` restantes nos caminhos próprios são usos intencionais em teste de fronteira: `storage-failure.test.ts:309,311` (requisições inválidas de propósito), `hook-reads.test.ts:35`/`hook-tasks.test.ts:313,320`/`turn-limit.test.ts:293` (ids de tipo errado de propósito), `queue-lifecycle-and-storage.test.ts:438-439` (registro cru de storage montado à mão). Falsificado como achado: são o mecanismo correto para fabricar entrada inválida em teste.

## TDD

Os achados são de testes e higiene de teste, não de código de produção: não há bug de produto exigindo red/green. U08-P4b-001 e U08-P4b-002 tornam os testes *mais* estritos (falham onde antes passavam escondendo erro ou correndo risco de corrida); U08-P4b-002 remove uma fonte de flakiness em vez de introduzir comportamento novo. Sem vermelho observável esperado com a correção revertida além da própria intermitência original.

## Estrutura

Antes: todos os 24 arquivos próprios tinham no máximo 789 linhas; a edição em andamento levou `restart-failure.test.ts` a 804. Depois: máximo 800 linhas (`restart-failure.test.ts`, exatamente no limite). Contagens diretas por diretório inalteradas: submissions 5 (+inbox 4), run-control 4 (+after-run 3), failure-recovery 5 (+tasks-recovery 3). Nenhum diretório excede 7 arquivos de código. `structure.py` filtrado aos caminhos próprios: nada.

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

Antes: 5 erros nos caminhos próprios (`exactOptionalPropertyTypes` em `run-control/after-run`). Depois: 0 — comando estrito do contrato rodado na raiz, filtrado aos caminhos próprios, sem nenhuma linha. `tsc --noEmit` comum da raiz: exit 0.

## Testes

Baseline (antes, anotado pela worker anterior): 21 arquivos, 266 testes, 0 falhas. Depois da retomada: 21 arquivos, **266 testes, 0 falhas** (`vitest --run test/harness/submissions test/harness/run-control test/harness/failure-recovery`, env limpa). Contagem de `it(` por arquivo igual ao HEAD em todos os 10 arquivos tocados — nenhum teste removido. Cobertura: não medida — nenhum arquivo de `src/` foi criado ou alterado (só testes); os comandos do orquestrador medem cobertura de `src/`, que não tem diff nesta lane.

## Achados herdados

`grep` dos caminhos próprios em `docs/audits/plano-remediacao-2026-11-27.md`: nenhuma linha — não há achados herdados nomeando estes arquivos.

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

Nenhum: os caminhos próprios são testes de harness, sem parser/serializador próprio.

## O que não foi feito e por quê

- Cobertura não medida: só testes mudaram, não há `src/` no diff (ver seção Testes).
- `restart-failure.test.ts` ficou em exatamente 800 linhas: dentro do limite, mas qualquer acréscimo futuro exigirá split pelo toolkit do épico. Não dividido agora porque o arquivo é uma única responsabilidade coesa (crashes e restart limit, #11139) e está no limite, não acima.
