# U08-P6b: packages/durable, storage sqlite + testing + testes sqlite/benchmarks/e2e

Lane P6b. Prefixo dos achados: U08-P6b. HEAD inicial: `315f26b46d7b6bd6d0b9900c509be2a0d6056270`. O brief autorizou tsc raiz e vitest focado nesta lane; benchmarks foram apenas type-check/estáticos e os e2e live ficaram sem rede/chaves.

## Inventário

Contagem final corrigida: 48 arquivos (a contagem inicial de 49 no diário era erro aritmético). Todos foram lidos integralmente.

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| `packages/durable/src/storage/sqlite/cloudflare.ts` | 15 | sim | nenhum |
| `packages/durable/src/storage/sqlite/commit/commit.ts` | 487 | sim | nenhum |
| `packages/durable/src/storage/sqlite/commit/statements.ts` | 105 | sim | nenhum |
| `packages/durable/src/storage/sqlite/database.ts` | removido | sim | U08-P6b-003 |
| `packages/durable/src/storage/sqlite/index.ts` | 8 | sim | nenhum |
| `packages/durable/src/storage/sqlite/node.ts` | 24 | sim | U08-P6b-002 |
| `packages/durable/src/storage/sqlite/schema/migrations.ts` | 158 | sim | nenhum |
| `packages/durable/src/storage/sqlite/schema/rows.ts` | 77 | sim | nenhum |
| `packages/durable/src/storage/sqlite/schema/schema.ts` | 63 | sim | nenhum |
| `packages/durable/src/storage/sqlite/storage.ts` | 748 | sim | U08-P6b-001 |
| `packages/durable/src/testing/assertions.ts` | 39 | sim | nenhum |
| `packages/durable/src/testing/env-conformance.ts` | 643 | sim | U08-P6b-005 |
| `packages/durable/src/testing/index.ts` | 28 | sim | nenhum |
| `packages/durable/src/testing/runner.ts` | 38 | sim | nenhum |
| `packages/durable/src/testing/storage/commit-writes.ts` | 20 | sim | U08-P6b-005 |
| `packages/durable/src/testing/storage/conformance/addresses.ts` | 326 | sim | nenhum |
| `packages/durable/src/testing/storage/conformance/batches.ts` | 274 | sim | nenhum |
| `packages/durable/src/testing/storage/conformance/commits.ts` | 343 | sim | nenhum |
| `packages/durable/src/testing/storage/conformance/documents.ts` | 492 | sim | nenhum |
| `packages/durable/src/testing/storage/conformance/helpers.ts` | 124 | sim | nenhum |
| `packages/durable/src/testing/storage/conformance/scans.ts` | 607 | sim | U08-P6b-002 |
| `packages/durable/src/testing/storage/storage-benchmark.ts` | 500 | sim | U08-P6b-002 |
| `packages/durable/src/testing/storage/storage-conformance.ts` | 22 | sim | nenhum |
| `packages/durable/src/testing/types.ts` | 46 | sim | nenhum |
| `packages/durable/test/benchmarks/harness/codemode-bench.ts` | 97 | sim | nenhum |
| `packages/durable/test/benchmarks/harness/conversation-view-bench.ts` | 243 | sim | U08-P6b-005 |
| `packages/durable/test/benchmarks/harness/nested/nested-images-bench.ts` | 307 | sim | U08-P6b-004, U08-P6b-005 |
| `packages/durable/test/benchmarks/harness/nested/nested-tools-bench.ts` | 254 | sim | U08-P6b-004 |
| `packages/durable/test/benchmarks/harness/observer-heap-bench.ts` | 105 | sim | U08-P6b-004 |
| `packages/durable/test/benchmarks/harness/scheduler/scheduler-fanout-bench.ts` | 75 | sim | U08-P6b-004 |
| `packages/durable/test/benchmarks/harness/scheduler/scheduler-memory-bench.ts` | 130 | sim | U08-P6b-004 |
| `packages/durable/test/benchmarks/harness/tool-output-bench.ts` | 306 | sim | U08-P6b-002 |
| `packages/durable/test/benchmarks/heap-retained.ts` | 26 | sim | nenhum |
| `packages/durable/test/benchmarks/storage/document-append-bench.ts` | 54 | sim | nenhum |
| `packages/durable/test/benchmarks/storage/session-document-cache-bench.ts` | 112 | sim | U08-P6b-005 |
| `packages/durable/test/benchmarks/storage/storage-memory-bench.ts` | 241 | sim | nenhum |
| `packages/durable/test/benchmarks/storage/storage.bench.ts` | 195 | sim | U08-P6b-002 |
| `packages/durable/test/e2e/provider-session-cache-e2e.test.ts` | 127 | sim | U08-P6b-002 |
| `packages/durable/test/e2e/system-order-cache-e2e.test.ts` | 139 | sim | nenhum |
| `packages/durable/test/storage/sqlite/cloudflare.test.ts` | 88 | sim | nenhum |
| `packages/durable/test/storage/sqlite/commit.test.ts` | 625 | sim | nenhum |
| `packages/durable/test/storage/sqlite/facade.test.ts` | 253 | sim | nenhum |
| `packages/durable/test/storage/sqlite/migrations.test.ts` | 410 | sim | nenhum |
| `packages/durable/test/storage/sqlite/schema-baseline.sql` | 102 | sim | nenhum |
| `packages/durable/test/storage/sqlite/storage/batches.test.ts` | 224 | sim | regressão de U08-P6b-001 |
| `packages/durable/test/storage/sqlite/storage/conformance.test.ts` | 28 | sim | nenhum |
| `packages/durable/test/storage/sqlite/storage/persistence-and-recovery.test.ts` | 692 | sim | propriedade JSON adicionada |
| `packages/durable/test/storage/sqlite/storage/storage-test-support.ts` | 53 | sim | nenhum |

## Diário

- 2026-12-05: relatório criado no início da lane; inventário levantado. Próximo: baseline focado e leitura integral por grupos.
- 2026-12-05 (2): baseline SQLite verde: 7 arquivos, 148 passed, 1 skipped (149). e2e sem `NYCODE_LIVE_E2E`: 2 arquivos/2 testes skipped, sem rede. tsc plain: 0 erros nos caminhos próprios. Strict: 16 erros próprios.
- 2026-12-05 (3): lidos integralmente todos os 48 arquivos do escopo. Candidatos: 16 erros strict, `database.ts` morto, cabeçalhos de benchmarks com caminhos anteriores ao reagrupamento.
- 2026-12-05 (4): U08-P6b-001 confirmado com TDD; correção em `storage.ts`; vermelho e verde registrados abaixo.
- 2026-12-05 (5): strict próprio corrigido para zero; `database.ts` morto removido; cabeçalhos, casts e non-null assertions de prova corrigidos; CHANGELOG atualizado.
- 2026-12-05 (6): adicionada propriedade fast-check de round-trip JSON em SQLite; o primeiro rascunho da propriedade reusava o endereço singleton e foi corrigido para chave única antes da aceitação. Verificação final: plain tsc exit 0, strict próprio 0, biome limpo, SQLite+consumidores de conformance verdes.

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U08-P6b-001 | high | `packages/durable/src/storage/sqlite/storage.ts:239`, `:686`, `:719-730` | Cópia de documento cuja base persistida tinha sido apagada resolvia `{kind:"refused",stored:1}` e comitia o lote anterior, em vez de rejeitar a transação inteira. Red: `AssertionError: promise resolved "{ kind: 'refused', stored: 1, …(1) }" instead of rejecting`. | Introduzido `DocumentCopyRefusal`; só erros de pedido de cópia viram refusal. Base ausente, JSON quebrado, ops inválidas e falhas de driver rejeitam a transação. Regressão em `batches.test.ts:119` também exige rollback e nenhum receipt. | corrigido |
| U08-P6b-002 | low | 16 posições strict em `node.ts`, `conformance/scans.ts`, `storage-benchmark.ts`, `tool-output-bench.ts`, `storage.bench.ts`, `provider-session-cache-e2e.test.ts` | `tsc --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`: 16 erros próprios antes. | Seguindo ADR-0037: espalhamentos condicionais para contratos opcionais, iteração por pares fixture/dataset com erro interno explícito, estreitamento real do token live e guarda explícita no índice da tabela constante. Sem cast/`!`/`any`. | corrigido |
| U08-P6b-003 | low | `packages/durable/src/storage/sqlite/database.ts:1` | Re-export/fachada de uma linha sem importadores no repositório; já constava como não usado em `00-ferramentas.md`. | Arquivo removido. Busca posterior não encontrou referência própria; o único hit parecido é `packages/chord/test/sqlite/database.test.ts`, fora do escopo e sobre outro arquivo. | corrigido |
| U08-P6b-004 | low | cabeçalhos de `nested-images-bench.ts:11`, `nested-tools-bench.ts:10`, `scheduler-fanout-bench.ts:6`, `scheduler-memory-bench.ts:7`, `observer-heap-bench.ts:5` | Os comandos documentados apontavam para caminhos anteriores ao reagrupamento em subdiretórios; `check-path-fragments.py` confirmou a categoria. | Cinco comandos de exemplo atualizados para os caminhos atuais. | corrigido |
| U08-P6b-005 | low | `commit-writes.ts:18`, `env-conformance.ts:51`, `conversation-view-bench.ts:189`, `nested-images-bench.ts:132`, `session-document-cache-bench.ts:35` | Escape hatches de prova/tipagem: `stored!`, `env.listFiles!`, `as never` e brand manual de `TaskId`. | `commitWrites` falha explicitamente se o storage omitir o receipt; helper `listFilesOf` centraliza a capacidade opcional; benchmarks usam `idFromNumber` ou um objeto de usage completo e tipado. | corrigido |

Nenhum suspeito restou aberto. Nenhuma assertion existente foi removida ou enfraquecida; a regressão nova ganhou assertion adicional de `receipts` vazio.

## TDD de U08-P6b-001

Teste: `rejects the whole call when a copy source's stored base is missing` em `packages/durable/test/storage/sqlite/storage/batches.test.ts`.

Vermelho observado antes da correção:

```text
AssertionError: promise resolved "{ kind: 'refused', stored: 1, …(1) }" instead of rejecting
Test Files 1 failed (1)
Tests 1 failed | 6 skipped (7)
```

Verde observado depois da correção:

```text
Test Files 1 passed (1)
Tests 1 passed | 6 skipped (7)
```

Verde final do arquivo inteiro:

```text
Test Files 1 passed (1)
Tests 7 passed (7)
```

## Estrutura

Antes: 0 violações próprias; todos os arquivos do inventário estavam abaixo de 800 linhas e todos os diretórios próprios abaixo de 7 arquivos de código diretos. Depois: 0 violações próprias. `database.ts` foi removido, não movido.

Comando executado: `python3 ~/.nycode/agent/bin/structure/structure.py --project-root . --json` seguido do resumo. A varredura global sai 1 por violações pré-existentes fora da lane; filtrada aos caminhos próprios: 0 linhas. Não houve split nem rename.

## Mapa de renomeações

Nenhum.

## Tipagem estrita

- Antes: 16 erros strict nos caminhos próprios.
- Depois: 0 erros strict nos caminhos próprios (`tsc` strict global ainda exit 1 por erros fora da lane; na última contagem 5473 linhas globais, nenhuma própria).
- Plain final: `timeout 580 npx tsc --noEmit -p tsconfig.json` exit 0; 0 erros próprios e nenhum erro global no momento da corrida.
- `node scripts/checks/check-ts-relative-imports.mjs`: exit 0.
- Biome final nos caminhos próprios: exit 0, `Checked 46 files`, `No fixes applied`.

Escolhas strict: propriedades opcionais de contratos públicos/consultas foram preservadas como ausentes com spread condicional; índices garantidos receberam erro interno explícito ou iteração por valor; nenhum widening de contrato, cast, `!` ou supressão foi usado para esses erros.

## Testes

Antes:

```text
test/storage/sqlite: Test Files 7 passed (7); Tests 148 passed | 1 skipped (149)
test/e2e: Test Files 2 skipped (2); Tests 2 skipped (2)
```

Depois:

```text
test/storage/sqlite + consumidores storage de conformance:
Test Files 11 passed (11); Tests 406 passed | 2 skipped (408)
```

Esse comando combinou `test/storage/sqlite`, `test/storage/memory.test.ts`, `test/storage/jsonl/conformance.test.ts`, `test/storage/store/storage.test.ts` e `test/storage/indexeddb.test.ts`. O subconjunto SQLite final é 150 passed | 1 skipped (151): baseline + regressão de cópia + propriedade JSON.

Consumidores de env-conformance:

```text
packages/durable test/env/node-conformance.test.ts: 1 passed; Tests 51 passed (51)
packages/env test/execution-env/conformance.test.ts: 1 passed; Tests 58 passed (58)
```

e2e final sem `NYCODE_LIVE_E2E` e sem chaves:

```text
Test Files 2 skipped (2); Tests 2 skipped (2)
```

Cobertura medida com v8:

- `src/storage/sqlite/node.ts`: 100% linhas.
- `src/storage/sqlite/storage.ts`: 98.01% linhas.
- `src/testing/storage/commit-writes.ts`: 100% linhas.
- `src/testing/storage/conformance/scans.ts`: 100% linhas.
- `src/testing/env-conformance.ts`: 83.01% linhas.
- `src/testing/storage/storage-benchmark.ts`: não medido; seu consumidor é benchmark manual e o brief proibiu executar benchmarks longos.

## Achados herdados

| id | marca no plano | veredito | evidência |
| --- | --- | --- | --- |
| S04B2-001 | `[FIXED 9a0f2de87]` low | corrigido de fato | `storage.ts:71-76` usa `id <= Number.MAX_SAFE_INTEGER` na primeira scan descendente. Regressão `includes Number.MAX_SAFE_INTEGER records on descending first scans, matching MemoryStorage` em `persistence-and-recovery.test.ts:576` cobre conversas, tasks e submissions e passa. |

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

`fast-check` resolve a partir de `packages/durable`. Propriedade escrita nesta lane: `round-trips arbitrary JSON document values through SQL serialization` em `persistence-and-recovery.test.ts`, com 40 casos por execução. A expectativa usa canonicalização JSON e `copyJson` para provar strict JSON sem cast.

Candidato restante, não escrito: migrar o gerador pseudo-aleatório manual de `test/storage/sqlite/commit.test.ts` para fast-check, preservando seeds reproduzíveis; não foi feito porque a suíte já tem diferencial dirigido por seeds contra `MemoryStorage` e a migração seria ampliação de escopo sem achado concreto.

## O que não foi feito

- Benchmarks não foram executados, conforme instrução: mudanças neles foram verificadas por leitura, biome e tsc apenas.
- e2e live não executado: sem `NYCODE_LIVE_E2E=1` e sem credenciais/rede no ambiente limpo; os dois arquivos pulam limpo.
- Cobertura de `src/testing/storage/storage-benchmark.ts` não medida porque seu consumidor é benchmark manual proibido nesta lane.
- A suíte SSH externa de conformance não foi executada: requer `NYCODE_ENV_SSH_HOST` e configuração SSH; os consumidores locais/pipe passaram.
