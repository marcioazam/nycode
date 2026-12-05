# L08A: layout de packages/durable/src (fase 1, só movimentos)

## Diário

- Plano e mapas escritos (layout-maps/L08A-*.tsv). Nada movido ainda. Próximo: baseline de testes, depois aplicar os 3 lotes na ordem root, harness, tools-sqlite-testing.

- Baseline de testes feito (ver Testes). Próximo: lote root.
- 2026-12-02 (run morreu no reboot das 12:30): o orquestrador aplicou os 3 mapas (37 movimentos) e commitou em ab68d66dd (tsc e npm run check limpos). Run L08B retomado: conferi cada linha dos 3 TSV contra o disco (fonte ausente e alvo presente nos 37), `git diff --stat -M 6fe7959d5 HEAD -- packages/durable/src` = 65 arquivos, 256 inserções, 236 remoções (só especificadores). Nenhum movimento de src faltando, nenhum mapa novo L08A necessário. Relatório completado; testes em 08b-durable-test-layout.md.

## Árvore alvo (diretórios alterados; o resto de src não muda)

- `src/` (6 arquivos): index.ts (entrada pública), errors.ts, ids.ts, timers.ts, truncate.ts, types.ts.
- `src/definitions/`: defineDoc, defineEntry, defineSignal, defineTask (documents, entries, signals, tasks).
- `src/tool-search/`: index.ts e tool-search.ts (entrada pública), ranking.ts (era src/search.ts, ranking BM25 usado por codemode e tool-search).
- `src/harness/` (6): harness.ts, types.ts, context.ts, submissions.ts, telemetry.ts, util.ts.
- `src/harness/documents/`: documentos embutidos da conversa (agent, inbox, live, provider, usage).
- `src/harness/extensions/`: definição e registro de extensões (define, registry, registry-reader).
- `src/harness/scheduling/`: scheduler e grafo de tasks vivas (scheduler, task-graph).
- `src/harness/tool-calls/`: execução de chamadas de tool e parks (tool, parks).
- `src/harness/model-requests/`: tasks embutidas que chamam o modelo e seus apoios (generation, compaction, prompt, partial-changes, assign-json).
- `src/harness/conversation-view/`: visão estrutural e transcript (view, transcript).
- `src/tools/` (6): index.ts (entrada pública), bash, edit, read, write, env.
- `src/tools/file-operations/`: apoio de edit/write/read em arquivos (edit-diff, file-mutation-queue, path-utils).
- `src/tools/image-input/`: detecção de formato e processamento de imagem de `read` (image-format, image-processor).
- `src/storage/sqlite/` (5): index, cloudflare, node (entradas públicas), storage, database.
- `src/storage/sqlite/schema/`: esquema, migrações e mapeamento de linhas (schema, migrations, rows).
- `src/storage/sqlite/commit/`: escrita de um commit (commit, statements).
- `src/testing/` (5): index (entrada pública), assertions, env-conformance, runner, types.
- `src/testing/storage/`: suíte e benchmark de Storage (commit-writes, storage-benchmark, storage-conformance).

## Mapa de movimentos e renomeações

Ver os TSV em `layout-maps/L08A-root.tsv`, `L08A-harness.tsv`, `L08A-tools-sqlite-testing.tsv` (old<TAB>new, completo).
Renomeações: src/search.ts -> tool-search/ranking.ts; harness/json.ts -> model-requests/assign-json.ts; tools/image.ts -> tools/image-input/image-format.ts.
Não renomeados de propósito: harness/util.ts (mistura Waiters, scanAll, closedError, optionalExtension, conversationEntries: a divisão por dono é da fase 2).

## Testes

Baseline (de packages/durable, env limpo, `vitest --run` da suíte inteira, sem build): 24 arquivos carregaram e passaram, 598 testes passados, 2 pendentes, 0 falhos; 84 arquivos de test não carregaram porque `@nycode/ai` não está compilado (sem dist: `Cannot find package '@nycode/ai/...'`), logo não rodaram. A lista por arquivo está em /tmp/l08a-base-ok.json (arquivo: [passados, falhos]).

## Estrutura

- Antes (src): 5 diretórios com mais de 7 arquivos de código: src (11), src/harness (25), src/storage/sqlite (10), src/testing (8), src/tools (11).
- Depois: 0 achados over-7 em packages/durable/src (nem no pacote inteiro, com a fase de testes de 08b). Maior diretório de src: 7 arquivos (images, session). Contagens diretas atuais: src 6, definitions 4, harness 6 (+6 subdiretórios), tools 6, storage/sqlite 5, testing 5, tool-search 3, ver a árvore alvo.
- 13 fontes continuam acima de 800 linhas (fase 2): src/types.ts 1492, codemode/codemode.ts 1112, env/node.ts 1237, harness/types.ts 1240, harness/model-requests/generation.ts 1375, harness/scheduling/scheduler.ts 3401, harness/tool-calls/tool.ts 1501, session/session.ts 2109, session/transaction.ts 1364, storage/indexeddb.ts 1275, storage/memory.ts 895, storage/jsonl/storage.ts 967, testing/storage/storage-conformance.ts 2148.

## Testes (final)

Baseline e final no estado após os movimentos de src e de test: 24 arquivos carregam e passam, 598 testes passados, 2 pendentes, 0 falhos; 84 arquivos não carregam (sem dist de `@nycode/ai`), igual à baseline de src. Detalhes e comparação por arquivo em 08b. tsc filtrado vazio, check-ts-relative-imports ok, biome limpo.

## Ripples (src)

Os caminhos antigos de src só sobrevivem em registros históricos de docs/audits (não editados); nenhum arquivo fora do pacote precisa de edição por causa dos movimentos de src. Os ripples dos movimentos de test (knip.json, packages/chord/docs/benchmarks.md, docs/MEMORY.md) estão em 08b.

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
