# L08B: layout de packages/durable/test (fase 1, só movimentos)

## Diário

- 2026-12-02: run retomado. Parte 1 (src) verificada: os 37 movimentos de L08A-*.tsv estão no disco (fonte ausente, alvo presente). Árvore alvo e mapa dos testes escritos abaixo; nada de teste movido ainda. Próximo: baseline (tsc filtrado, check-ts-relative-imports, vitest por diretório), depois lotes.

- 2026-12-02: todos os 4 lotes aplicados (175 movimentos); checks finais verdes (tsc filtrado, check-ts-relative-imports, biome, estrutura: 0 over-7, vitest idêntico à baseline). Relatórios 08a e 08b completos. Lane concluída.

## Estado de partida

- test/: 130 arquivos de código direto (+1 .sql), test/examples: 48, test/fixtures: 2. Achados over-7: test e test/examples.
- Configs que nomeiam caminhos de teste: `vitest.config.ts` (setupFiles `./test/setup-document-retention.ts`), `vitest.store.config.ts` (25 includes `test/harness-*.test.ts`, `test/store-storage-node.ts`, alias regex `^\.\./src/storage/sqlite/node\.ts$` casa o especificador literal e quebra com a profundidade nova), `vitest.benchmark.config.ts` (`test/**/*.bench.ts`, sem mudança), `package.json` scripts `bench:*` (caminhos de bench), `test-workers/` (não nomeia test/).
- Caminhos relativos por `import.meta`: image-fixtures/images-wasm-module (resolve de pacote, sem caminho), storage-memory.ts (`new URL("..")` = pacote), tools-images.test.ts (`../src/tools/image-input/image-processor.ts`), env-truncate.test.ts (`./fixtures/*`), sqlite-migrations.test.ts (`sqlite-schema-baseline.sql` irmão), storage-runtime-boundary.test.ts (`../src`).
- Docs que citam test/examples/NN-*.ts: README.md do pacote (43 linhas), docs/suspendable/{book.md,index.html,spec.md} citam só o diretório `test/examples/`. Fora do pacote: `knip.json` (packages/durable entry `test/examples/*.ts`) é ripple.

## Árvore alvo

Convenção do repositório mantida: um teste por arquivo-fonte com nome `<arquivo>.test.ts`; os testes de harness são de comportamento (não 1:1), então agrupo por tema dentro de `test/harness/`, espelhando os subdiretórios de src/harness quando existe um (model-requests, scheduling, tool-calls, extensions, documents, conversation-view). O prefixo de área do nome antigo (`harness-`, `session-`, `env-`, `sqlite-`, `store-storage-`, `codemode-`, `tools-`, `images-`) sai porque o diretório o carrega.

- `test/` (4): truncate.test.ts (era env-truncate: testa src/truncate.ts), types.test.ts, spec-usage.test.ts, setup-document-retention.ts (setup global do vitest). `fixtures/` (2) fica (carregados por `./fixtures/` do truncate.test.ts).
- `test/support/` (6): helpers compartilhados de teste (chat, harness, live, session, task, image-fixtures).
- `test/benchmarks/`: heap-retained.ts (apoio dos benches); `benchmarks/harness/` (7: benches que dirigem o Harness), `benchmarks/storage/` (4: benches de storage e de documentos).
- `test/e2e/` (2): testes contra provedor real (system-order-cache, provider-session-cache).
- `test/codemode/` (5), `test/env/` (5), `test/images/` (2), `test/tool-search/` (2), `test/tools/` (5).
- `test/definitions/` não existe: o teste de definitions vai para `session/documents/`.
- `test/session/` (4): cached-storage, conversation-tails, observers, tables; `session/commits/` (3): adoption, deferred-commits, group-commit; `session/documents/` (6): transactions, checkpoints-migrations, retention, watches, forks, definitions.
- `test/storage/` (4): indexeddb, jsonl, memory, runtime-boundary; `storage/sqlite/` (5 + schema-baseline.sql); `storage/store/` (4: commit, storage, store-storage-node, store-storage-support).
- `test/harness/` (6): lifecycle, conversations, read-only, host-inputs, inspect, reports; subdiretórios: `context/` (2), `telemetry/` (2), `submissions/` (5), `run-control/` (5), `tasks/` (5), `scheduling/` (6), `tool-calls/` (7), `model-requests/` (7), `failure-recovery/` (7), `extensions/` (2), `documents/` (2), `conversation-view/` (4).
- `test/examples/` em 8 grupos temáticos (00-47 mantêm o número): `session-and-tasks` (00,01,02,03,04,08,11), `harness-configuration` (05,06,07,09,10,14), `chat-and-clients` (13,15,17,18,19,20,31), `coding-agents` (16,25,26,27,28,29,47), `subagents-and-child-tasks` (21,22,23,42,43), `run-hooks` (24,32,33,34,44,45,46), `recovery-and-waits` (12,30,38,39,40,41), `on-the-store` (35,36,37).

## Mapa de movimentos

Os TSV completos (old<TAB>new) ficam em `layout-maps/L08B-*.tsv`.
- 2026-12-02: baseline: tsc filtrado vazio; check-ts-relative-imports ok; vitest do pacote inteiro (env limpo): 24 arquivos carregam, 598 passados, 2 pendentes, 0 falhos; 84 arquivos não carregam (@nycode/ai sem dist). Lote examples aplicado (48 movimentos, tsc limpo; README, comentários de cabeçalho e links ajustados por substituição de caminho). Próximo: lote support.
- 2026-12-02: lote support aplicado (22 movimentos: support/, benchmarks/, e2e/, helpers de store). Ajustes manuais: package.json scripts bench:*, cwd de storage-memory-bench.ts (URL ../../..). tsc limpo. Próximo: lote areas.
- 2026-12-02: lote areas aplicado (45 movimentos). Manual: migrations.test.ts nome do baseline .sql; tsc limpo. Próximo: lote harness (60).
- 2026-12-02: lote harness aplicado (60 movimentos). Manual: vitest.store.config.ts (25 includes, alias regex com profundidade variável, comentário). biome --write corrigiu a ordem de imports em 12 arquivos; tsc e check-ts-relative-imports limpos. Próximo: varredura de caminhos antigos, estrutura, testes.

Renomeações além de mudança de diretório: env-truncate.test.ts -> truncate.test.ts (testa src/truncate.ts); harness-structured.test.ts -> tasks/structured-concurrency.test.ts (o nome antigo não dizia o assunto: ownership, waits, completing, abort order); harness-json.test.ts -> model-requests/assign-json.test.ts (testa assign-json.ts); search.test.ts -> tool-search/ranking.test.ts (testa ranking.ts); storage-memory.ts -> benchmarks/storage/storage-memory-bench.ts (é um bench de memória do storage); sqlite-schema-baseline.sql -> storage/sqlite/schema-baseline.sql; demais: só o prefixo de área sai do nome (o diretório o carrega).

Formato `old -> new` (caminhos relativos a packages/durable/), 175 movimentos:

```text
# lote examples (layout-maps/L08B-examples.tsv)
test/examples/00-conversation.ts -> test/examples/session-and-tasks/00-conversation.ts
test/examples/01-documents.ts -> test/examples/session-and-tasks/01-documents.ts
test/examples/02-forks.ts -> test/examples/session-and-tasks/02-forks.ts
test/examples/03-owned-conversations.ts -> test/examples/session-and-tasks/03-owned-conversations.ts
test/examples/04-watches.ts -> test/examples/session-and-tasks/04-watches.ts
test/examples/08-context.ts -> test/examples/session-and-tasks/08-context.ts
test/examples/11-tasks.ts -> test/examples/session-and-tasks/11-tasks.ts
test/examples/05-harness.ts -> test/examples/harness-configuration/05-harness.ts
test/examples/06-configuration.ts -> test/examples/harness-configuration/06-configuration.ts
test/examples/07-harness-conversations.ts -> test/examples/harness-configuration/07-harness-conversations.ts
test/examples/09-registry-reload.ts -> test/examples/harness-configuration/09-registry-reload.ts
test/examples/10-extension-state.ts -> test/examples/harness-configuration/10-extension-state.ts
test/examples/14-system-prompt.ts -> test/examples/harness-configuration/14-system-prompt.ts
test/examples/13-chat.ts -> test/examples/chat-and-clients/13-chat.ts
test/examples/15-real-model.ts -> test/examples/chat-and-clients/15-real-model.ts
test/examples/17-print.ts -> test/examples/chat-and-clients/17-print.ts
test/examples/18-json.ts -> test/examples/chat-and-clients/18-json.ts
test/examples/19-inbox.ts -> test/examples/chat-and-clients/19-inbox.ts
test/examples/20-late-join.ts -> test/examples/chat-and-clients/20-late-join.ts
test/examples/31-transcript.ts -> test/examples/chat-and-clients/31-transcript.ts
test/examples/16-coding-tools.ts -> test/examples/coding-agents/16-coding-tools.ts
test/examples/25-coding-agent.ts -> test/examples/coding-agents/25-coding-agent.ts
test/examples/26-plan-mode.ts -> test/examples/coding-agents/26-plan-mode.ts
test/examples/27-reviewer.ts -> test/examples/coding-agents/27-reviewer.ts
test/examples/28-sandbox-per-conversation.ts -> test/examples/coding-agents/28-sandbox-per-conversation.ts
test/examples/29-tool-override.ts -> test/examples/coding-agents/29-tool-override.ts
test/examples/47-fit-images.ts -> test/examples/coding-agents/47-fit-images.ts
test/examples/21-subagent-foreground.ts -> test/examples/subagents-and-child-tasks/21-subagent-foreground.ts
test/examples/22-subagent-background.ts -> test/examples/subagents-and-child-tasks/22-subagent-background.ts
test/examples/23-child-tasks.ts -> test/examples/subagents-and-child-tasks/23-child-tasks.ts
test/examples/42-parallel-children.ts -> test/examples/subagents-and-child-tasks/42-parallel-children.ts
test/examples/43-subagent-waits.ts -> test/examples/subagents-and-child-tasks/43-subagent-waits.ts
test/examples/24-compaction.ts -> test/examples/run-hooks/24-compaction.ts
test/examples/32-tests-after-edits.ts -> test/examples/run-hooks/32-tests-after-edits.ts
test/examples/33-turn-limit-and-continue.ts -> test/examples/run-hooks/33-turn-limit-and-continue.ts
test/examples/34-submit-in-commit.ts -> test/examples/run-hooks/34-submit-in-commit.ts
test/examples/44-approval-gate.ts -> test/examples/run-hooks/44-approval-gate.ts
test/examples/45-review-on-yield.ts -> test/examples/run-hooks/45-review-on-yield.ts
test/examples/46-after-tools-terminate.ts -> test/examples/run-hooks/46-after-tools-terminate.ts
test/examples/12-recovery.ts -> test/examples/recovery-and-waits/12-recovery.ts
test/examples/30-reload-and-restart.ts -> test/examples/recovery-and-waits/30-reload-and-restart.ts
test/examples/38-signals.ts -> test/examples/recovery-and-waits/38-signals.ts
test/examples/39-ask-a-person.ts -> test/examples/recovery-and-waits/39-ask-a-person.ts
test/examples/40-tool-waits-for-webhook.ts -> test/examples/recovery-and-waits/40-tool-waits-for-webhook.ts
test/examples/41-tool-polls.ts -> test/examples/recovery-and-waits/41-tool-polls.ts
test/examples/35-durable-on-the-store.ts -> test/examples/on-the-store/35-durable-on-the-store.ts
test/examples/36-durable-views.ts -> test/examples/on-the-store/36-durable-views.ts
test/examples/37-harness-registry.ts -> test/examples/on-the-store/37-harness-registry.ts
# lote support (layout-maps/L08B-support.tsv)
test/chat-support.ts -> test/support/chat-support.ts
test/harness-support.ts -> test/support/harness-support.ts
test/live-support.ts -> test/support/live-support.ts
test/session-support.ts -> test/support/session-support.ts
test/task-support.ts -> test/support/task-support.ts
test/image-fixtures.ts -> test/support/image-fixtures.ts
test/heap-retained.ts -> test/benchmarks/heap-retained.ts
test/conversation-view-bench.ts -> test/benchmarks/harness/conversation-view-bench.ts
test/scheduler-fanout-bench.ts -> test/benchmarks/harness/scheduler-fanout-bench.ts
test/scheduler-memory-bench.ts -> test/benchmarks/harness/scheduler-memory-bench.ts
test/nested-tools-bench.ts -> test/benchmarks/harness/nested-tools-bench.ts
test/nested-images-bench.ts -> test/benchmarks/harness/nested-images-bench.ts
test/tool-output-bench.ts -> test/benchmarks/harness/tool-output-bench.ts
test/codemode-bench.ts -> test/benchmarks/harness/codemode-bench.ts
test/storage.bench.ts -> test/benchmarks/storage/storage.bench.ts
test/storage-memory.ts -> test/benchmarks/storage/storage-memory-bench.ts
test/document-append-bench.ts -> test/benchmarks/storage/document-append-bench.ts
test/session-document-cache-bench.ts -> test/benchmarks/storage/session-document-cache-bench.ts
test/system-order-cache-e2e.test.ts -> test/e2e/system-order-cache-e2e.test.ts
test/provider-session-cache-e2e.test.ts -> test/e2e/provider-session-cache-e2e.test.ts
test/store-storage-support.ts -> test/storage/store/store-storage-support.ts
test/store-storage-node.ts -> test/storage/store/store-storage-node.ts
# lote areas (layout-maps/L08B-areas.tsv)
test/codemode.test.ts -> test/codemode/codemode.test.ts
test/codemode-checkpoints.test.ts -> test/codemode/checkpoints.test.ts
test/codemode-describe.test.ts -> test/codemode/describe.test.ts
test/codemode-imports.test.ts -> test/codemode/imports.test.ts
test/codemode-models.test.ts -> test/codemode/models.test.ts
test/env-line-scan.test.ts -> test/env/line-scan.test.ts
test/env-node-conformance.test.ts -> test/env/node-conformance.test.ts
test/env-node-list-race.test.ts -> test/env/node-list-race.test.ts
test/env-node-spill.test.ts -> test/env/node-spill.test.ts
test/env-node.test.ts -> test/env/node.test.ts
test/env-truncate.test.ts -> test/truncate.test.ts
test/images-fit.test.ts -> test/images/fit.test.ts
test/images-wasm-module.test.ts -> test/images/wasm-module.test.ts
test/search.test.ts -> test/tool-search/ranking.test.ts
test/tool-search.test.ts -> test/tool-search/tool-search.test.ts
test/tools.test.ts -> test/tools/tools.test.ts
test/tools-images.test.ts -> test/tools/images.test.ts
test/tools-read-differential.test.ts -> test/tools/read-differential.test.ts
test/tools-read-quoting.test.ts -> test/tools/read-quoting.test.ts
test/tool-args-typebox.test.ts -> test/tools/tool-args-typebox.test.ts
test/indexeddb-storage.test.ts -> test/storage/indexeddb.test.ts
test/jsonl-storage.test.ts -> test/storage/jsonl.test.ts
test/memory-storage.test.ts -> test/storage/memory.test.ts
test/storage-runtime-boundary.test.ts -> test/storage/runtime-boundary.test.ts
test/sqlite-cloudflare.test.ts -> test/storage/sqlite/cloudflare.test.ts
test/sqlite-commit.test.ts -> test/storage/sqlite/commit.test.ts
test/sqlite-facade.test.ts -> test/storage/sqlite/facade.test.ts
test/sqlite-migrations.test.ts -> test/storage/sqlite/migrations.test.ts
test/sqlite-schema-baseline.sql -> test/storage/sqlite/schema-baseline.sql
test/sqlite-storage.test.ts -> test/storage/sqlite/storage.test.ts
test/store-storage-commit.test.ts -> test/storage/store/commit.test.ts
test/store-storage.test.ts -> test/storage/store/storage.test.ts
test/session-cached-storage.test.ts -> test/session/cached-storage.test.ts
test/session-conversation-tails.test.ts -> test/session/conversation-tails.test.ts
test/session-observers.test.ts -> test/session/observers.test.ts
test/session-tables.test.ts -> test/session/tables.test.ts
test/session-adoption.test.ts -> test/session/commits/adoption.test.ts
test/session-deferred-commits.test.ts -> test/session/commits/deferred-commits.test.ts
test/session-group-commit.test.ts -> test/session/commits/group-commit.test.ts
test/session-documents.test.ts -> test/session/documents/transactions.test.ts
test/session-checkpoints-migrations.test.ts -> test/session/documents/checkpoints-migrations.test.ts
test/session-document-retention.test.ts -> test/session/documents/retention.test.ts
test/session-watches.test.ts -> test/session/documents/watches.test.ts
test/session-forks.test.ts -> test/session/documents/forks.test.ts
test/session-definitions.test.ts -> test/session/documents/definitions.test.ts
# lote harness (layout-maps/L08B-harness.tsv)
test/harness-lifecycle.test.ts -> test/harness/lifecycle.test.ts
test/harness-conversations.test.ts -> test/harness/conversations.test.ts
test/harness-read-only.test.ts -> test/harness/read-only.test.ts
test/harness-host-inputs.test.ts -> test/harness/host-inputs.test.ts
test/harness-inspect.test.ts -> test/harness/inspect.test.ts
test/harness-reports.test.ts -> test/harness/reports.test.ts
test/harness-context.test.ts -> test/harness/context/context.test.ts
test/harness-context-range.test.ts -> test/harness/context/context-range.test.ts
test/harness-telemetry.test.ts -> test/harness/telemetry/telemetry.test.ts
test/harness-telemetry-options.test.ts -> test/harness/telemetry/options.test.ts
test/harness-submissions.test.ts -> test/harness/submissions/submissions.test.ts
test/harness-submit-in-commit.test.ts -> test/harness/submissions/submit-in-commit.test.ts
test/harness-inbox.test.ts -> test/harness/submissions/inbox.test.ts
test/harness-failed-run-inbox.test.ts -> test/harness/submissions/failed-run-inbox.test.ts
test/harness-input-entries.test.ts -> test/harness/submissions/input-entries.test.ts
test/harness-after-run.test.ts -> test/harness/run-control/after-run.test.ts
test/harness-continue.test.ts -> test/harness/run-control/continue.test.ts
test/harness-turn-limit.test.ts -> test/harness/run-control/turn-limit.test.ts
test/harness-hook-reads.test.ts -> test/harness/run-control/hook-reads.test.ts
test/harness-hook-tasks.test.ts -> test/harness/run-control/hook-tasks.test.ts
test/harness-tasks.test.ts -> test/harness/tasks/tasks.test.ts
test/harness-structured.test.ts -> test/harness/tasks/structured-concurrency.test.ts
test/harness-signals.test.ts -> test/harness/tasks/signals.test.ts
test/harness-sleep.test.ts -> test/harness/tasks/sleep.test.ts
test/harness-ownership.test.ts -> test/harness/tasks/ownership.test.ts
test/harness-scheduler-indexes.test.ts -> test/harness/scheduling/scheduler-indexes.test.ts
test/harness-scheduler-retention.test.ts -> test/harness/scheduling/scheduler-retention.test.ts
test/harness-task-graph.test.ts -> test/harness/scheduling/task-graph.test.ts
test/harness-idle-scopes.test.ts -> test/harness/scheduling/idle-scopes.test.ts
test/harness-cancellation-barrier.test.ts -> test/harness/scheduling/cancellation-barrier.test.ts
test/harness-group-commit.test.ts -> test/harness/scheduling/group-commit.test.ts
test/harness-tools.test.ts -> test/harness/tool-calls/tools.test.ts
test/harness-tool-gates.test.ts -> test/harness/tool-calls/tool-gates.test.ts
test/harness-tool-hooks.test.ts -> test/harness/tool-calls/tool-hooks.test.ts
test/harness-tool-parks.test.ts -> test/harness/tool-calls/tool-parks.test.ts
test/harness-callers.test.ts -> test/harness/tool-calls/callers.test.ts
test/harness-nested-tools.test.ts -> test/harness/tool-calls/nested-tools.test.ts
test/harness-park-children.test.ts -> test/harness/tool-calls/park-children.test.ts
test/harness-generation.test.ts -> test/harness/model-requests/generation.test.ts
test/harness-deferred-progress.test.ts -> test/harness/model-requests/deferred-progress.test.ts
test/harness-structured-output.test.ts -> test/harness/model-requests/structured-output.test.ts
test/harness-prompt.test.ts -> test/harness/model-requests/prompt.test.ts
test/harness-json.test.ts -> test/harness/model-requests/assign-json.test.ts
test/harness-partial-changes.test.ts -> test/harness/model-requests/partial-changes.test.ts
test/harness-compaction.test.ts -> test/harness/model-requests/compaction.test.ts
test/harness-blocked.test.ts -> test/harness/failure-recovery/blocked.test.ts
test/harness-restart-failure.test.ts -> test/harness/failure-recovery/restart-failure.test.ts
test/harness-generation-recovery.test.ts -> test/harness/failure-recovery/generation-recovery.test.ts
test/harness-tasks-recovery.test.ts -> test/harness/failure-recovery/tasks-recovery.test.ts
test/harness-tools-recovery.test.ts -> test/harness/failure-recovery/tools-recovery.test.ts
test/harness-nested-tools-restart.test.ts -> test/harness/failure-recovery/nested-tools-restart.test.ts
test/harness-storage-failure.test.ts -> test/harness/failure-recovery/storage-failure.test.ts
test/harness-registry.test.ts -> test/harness/extensions/registry.test.ts
test/harness-registry-reader.test.ts -> test/harness/extensions/registry-reader.test.ts
test/harness-live-deltas.test.ts -> test/harness/documents/live-deltas.test.ts
test/harness-run-failure.test.ts -> test/harness/documents/run-failure.test.ts
test/harness-view.test.ts -> test/harness/conversation-view/view.test.ts
test/harness-view-run.test.ts -> test/harness/conversation-view/view-run.test.ts
test/harness-observers.test.ts -> test/harness/conversation-view/observers.test.ts
test/conversation-transcript.test.ts -> test/harness/conversation-view/transcript.test.ts
```

## Edições de conteúdo (só caminhos)

- `package.json`: 10 scripts `bench:*` apontam para `test/benchmarks/{harness,storage}/...`.
- `vitest.store.config.ts`: 25 includes (ordenados), caminho do opener `test/storage/store/store-storage-node.ts`, comentário. O alias era a regex `^\.\./src/storage/sqlite/node\.ts$`, que casa o especificador literal e só valia para testes na raiz de test/; agora `^(\.\./)+src/storage/sqlite/node\.ts$` (qualquer profundidade). Verificado por script: os 52 arquivos que importam `sqlite/node.ts` casam a regex.
- `vitest.config.ts` (setupFiles `./test/setup-document-retention.ts`) e `vitest.benchmark.config.ts` (`test/**/*.bench.ts`) não mudam: o arquivo de setup ficou em test/ e `storage.bench.ts` continua casando.
- `test/benchmarks/storage/storage-memory-bench.ts`: `cwd` do processo filho `new URL("..")` virou `"../../.."` (continua o diretório do pacote).
- `test/storage/sqlite/migrations.test.ts`: lê `schema-baseline.sql` (irmão, renomeado junto).
- `README.md` do pacote: 43 caminhos `test/examples/NN-*.ts` para `test/examples/<grupo>/NN-*.ts` e uma frase dizendo que há um subdiretório por tema; comentários de cabeçalho dos 48 exemplos e dos benches com o comando `node ... test/...`; comentário de `commit.test.ts` (`src/storage/sqlite/commit/commit.ts`).
- `import.meta` relativos: `tools/images.test.ts` (`../../src/...`) e `storage/runtime-boundary.test.ts` (`../../src`) foram reescritos pela ferramenta; `truncate.test.ts` fica em test/ ao lado de `fixtures/`, sem mudança; `images/wasm-module.test.ts` e `support/image-fixtures.ts` resolvem por pacote.
- Imports reordenados pelo `biome check --write` em 12 arquivos (ordem de import após o caminho mudar); nenhuma outra linha de código mudou (conferido por diff: só especificadores, caminhos e ordem de import).

## Estrutura

- Antes (pacote inteiro): 7 achados over-7: src (11), src/harness (25), src/storage/sqlite (10), src/testing (8), src/tools (11), test (129 arquivos de código), test/examples (48).
- Depois: 0 achados over-7 em packages/durable (comando de estrutura). Maior diretório: 7 arquivos de código. Restam 33 achados over-800-lines no pacote (13 fontes em src, 19 testes e docs/suspendable/index.html; por grupo na partição).
- Arquivos de teste > 800 linhas hoje: codemode/codemode.test.ts 1152; env/node.test.ts 1007; harness/context/context.test.ts 990; harness/failure-recovery/tasks-recovery.test.ts 914; harness/model-requests/compaction.test.ts 2652; harness/run-control/after-run.test.ts 1212; harness/submissions/inbox.test.ts 1118; harness/tasks/{ownership 1419, structured-concurrency 1938, tasks 1840}.test.ts; harness/telemetry/telemetry.test.ts 1098; harness/tool-calls/{nested-tools 1358, tool-hooks 806, tools 1322}.test.ts; session/commits/group-commit.test.ts 1017; session/documents/{checkpoints-migrations 872, watches 861}.test.ts; storage/jsonl.test.ts 1429; storage/sqlite/storage.test.ts 932.

## Testes

- Comando: `vitest --run` do pacote, env limpo, sem build (relatório JSON em /tmp).
- Baseline e final idênticos, comparados arquivo a arquivo pelo mapa de movimentos (108 arquivos de teste, 0 diferenças): 24 arquivos carregam e passam, 598 testes passados, 2 pendentes, 0 falhos; 84 arquivos não carregam em nenhum dos dois estados porque `@nycode/ai` não tem `dist` (`Cannot find package '@nycode/ai/...'` / `Failed to resolve entry for package "@nycode/ai"`): são todos os testes que importam `@nycode/ai` (harness, session, codemode, storage/store, e2e, tools/images etc.). Para esses, a prova de que os caminhos resolvem é o tsc limpo (resolve todo especificador relativo) e o check-ts-relative-imports.
- Os 24 que rodam (mesmo conjunto antes, com os nomes antigos): env/line-scan.test.ts, env/node-conformance.test.ts, env/node-list-race.test.ts, env/node-spill.test.ts, env/node.test.ts, harness/model-requests/assign-json.test.ts, harness/telemetry/options.test.ts, images/wasm-module.test.ts, session/conversation-tails.test.ts, storage/indexeddb.test.ts, storage/jsonl.test.ts, storage/memory.test.ts, storage/runtime-boundary.test.ts, storage/sqlite/cloudflare.test.ts, storage/sqlite/commit.test.ts, storage/sqlite/facade.test.ts, storage/sqlite/migrations.test.ts, storage/sqlite/storage.test.ts, tool-search/ranking.test.ts, tools/images.test.ts, tools/read-differential.test.ts, tools/read-quoting.test.ts, tools/tools.test.ts, truncate.test.ts.
- `vitest.store.config.ts`: os 25 includes existem e são encontrados (25 suítes), mas todos falham no mesmo `@nycode/ai` sem dist; sem baseline anterior em execução, mas todos os 25 são testes de harness no mesmo grupo dos 84. O alias por regex foi verificado estaticamente.
- Não executados (exigem build ou workerd, igual antes): `test:workers` (workerd), `bench:*`, e2e contra provedor.
- Checks finais: `tsc --noEmit` filtrado em packages/durable: vazio; `node scripts/check-ts-relative-imports.mjs`: ok; `biome check packages/durable`: limpo (282 arquivos).

## Ripples fora do escopo

Formato `path | texto antigo | texto novo | por quê`:
1. `knip.json` (bloco `packages/durable`, linha 119) | `"entry": ["test/examples/*.ts"],` | `"entry": ["test/examples/*/*.ts"],` | os 48 exemplos agora estão em 8 subdiretórios; sem isso o knip os vê como arquivos sem uso.
2. `packages/chord/docs/benchmarks.md:499` | `packages/durable/test/storage.bench.ts` | `packages/durable/test/benchmarks/storage/storage.bench.ts` | arquivo movido.
3. `packages/chord/docs/benchmarks.md:543` | `packages/durable/test/store-storage.test.ts` | `packages/durable/test/storage/store/storage.test.ts` | arquivo movido.
4. `packages/chord/docs/benchmarks.md:546` | `packages/durable/test/storage-memory.ts` | `packages/durable/test/benchmarks/storage/storage-memory-bench.ts` | movido e renomeado.
5. `docs/MEMORY.md:100` | `packages/durable/test/task-support.ts` | `packages/durable/test/support/task-support.ts` | arquivo movido.
- Históricos, não editados (registros datados de auditoria): ~350 menções a caminhos antigos em 27 arquivos de `docs/audits/` (dsh-vs-nycode, codex-vs-nycode, kimicode-vs-nycode, zcode-vs-nycode, plano-remediacao-2026-11-27.md). Os caminhos antigos de src (L08A) só aparecem nesses registros.
- Nenhum outro arquivo de código fora do pacote importa caminhos movidos (a ferramenta reescreveu o que havia; tsc do pacote limpo; check de imports ok).

## Partição proposta para a fase 2 (src + testes)

| Grupo | Diretórios (src + test) | Linhas | Arquivos > 800 linhas |
|---|---|---|---|
| P1a | src/harness/scheduling; test/harness/scheduling | 6626 | src: scheduler.ts 3401 |
| P1b | test/harness/tasks; test/harness/extensions; src/harness/extensions | 7058 | tasks.test.ts 1840, structured-concurrency.test.ts 1938, ownership.test.ts 1419 |
| P2 | src/harness/tool-calls; src/tools (com file-operations, image-input); test/harness/tool-calls; test/tools | 9905 | tool.ts 1501; tools.test.ts 1322, nested-tools.test.ts 1358, tool-hooks.test.ts 806 |
| P3 | src/harness/model-requests; src/tool-search; test/harness/model-requests; test/harness/context; test/tool-search | 8930 | generation.ts 1375; compaction.test.ts 2652, context.test.ts 990 |
| P4a | src/harness (arquivos diretos, conversation-view, documents); test/harness (arquivos diretos, conversation-view, documents, telemetry) | 10381 | src/harness/types.ts 1240; telemetry.test.ts 1098 |
| P4b | test/harness/submissions; test/harness/run-control; test/harness/failure-recovery | 9676 | inbox.test.ts 1118, after-run.test.ts 1212, tasks-recovery.test.ts 914 |
| P5a | src/session; test/session (arquivos diretos, commits) | 8085 | session.ts 2109, transaction.ts 1364; group-commit.test.ts 1017 |
| P5b | src/ (arquivos raiz); src/definitions; test/session/documents; test/ (arquivos raiz, fixtures, support); test-workers | 9081 | src/types.ts 1492; checkpoints-migrations.test.ts 872, watches.test.ts 861 |
| P6a | src/storage (arquivos diretos, jsonl, store); test/storage (arquivos diretos, store) | 7991 | indexeddb.ts 1275, memory.ts 895, jsonl/storage.ts 967; jsonl.test.ts 1429 |
| P6b | src/storage/sqlite; src/testing; test/storage/sqlite; test/benchmarks; test/e2e | 9666 | testing/storage/storage-conformance.ts 2148; sqlite/storage.test.ts 932 |
| P7 | src/env; src/codemode; src/images; test/env; test/codemode; test/images | 7948 | env/node.ts 1237, codemode/codemode.ts 1112; codemode.test.ts 1152, env/node.test.ts 1007 |
| P8 | test/examples (8 subdiretórios) | 4879 | nenhum |

Soma 100226 linhas (src + test + test-workers, .ts e .sql), igual ao total medido; os grupos são disjuntos e cobrem tudo. Arquivos > 800 linhas fora de src/test: docs/suspendable/index.html (991, é HTML gerado do book.md).

## O que não foi feito e por quê

- Nenhum arquivo foi dividido nem teve conteúdo alterado além de caminhos (contrato de fase 1); os 19 testes e 13 fontes acima de 800 linhas ficam para a fase 2.
- `chat-support`, `harness-support`, `live-support`, `session-support`, `task-support` mantêm o sufixo `-support` dentro de `test/support/` para não colidir em nome com os módulos de src (a divisão de `session-support.ts`, 285 linhas, por dono é da fase 2).
- Execução real dos 84 arquivos que dependem do build de `@nycode/ai`, do `test:workers` e do `vitest.store.config.ts`: exige `npm run build`, proibido nesta lane; a orquestração roda no gate final.
- Documentos arquivados em docs/audits com caminhos antigos: ver Ripples.
