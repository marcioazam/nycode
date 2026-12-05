# L07A — layout de packages/chord/src/{host,store} e testes

Lane de layout (fase 1, só movimentos). Contrato: `contrato-de-layout.md`. Caminhos próprios:
`packages/chord/src/host/**`, `packages/chord/src/store/**`, `packages/chord/test/host/**`,
`packages/chord/test/store/**`.

## Diário

- 2026-12-01 inventário feito: src/host=45, src/store=45, test/host=41, test/store=38 arquivos de código diretos. Nenhum entry point de `exports`/tsconfig `paths`/vitest.base.ts em host ou store. Próximo: ler cabeçalhos, baseline de testes.
- 2026-12-01 cabeçalhos e grafo de imports lidos; árvore alvo e mapas escritos (`layout-maps/L07A-host.tsv`, `layout-maps/L07A-store.tsv`); baseline de testes rodando. Próximo: aplicar L07A-host.

## Árvore alvo

Sem renomeações de arquivo: os nomes atuais já seguem o vocabulário do design (`docs/design.md`) e tirar prefixos
(`reference-events.ts` → `reference/events.ts`) criaria dois `events.ts` em `host/`, e dois `writes.ts` em `store/`.
Os testes espelham a fonte: `test/<area>/<sub>/<arquivo>.test.ts`.

`src/host/` (fica: `index.ts`, `internal.ts`, `host.ts`, `host-data.ts`, `facet.ts`, `uuid.ts`; o host, suas facetas,
operações de dados do host, ids de encarnação e os dois barris)
- `call-context/`: o `ctx` dos handlers e os escopos raiz (`ctx.ts`, `root.ts`).
- `object/`: o ciclo de vida de um objeto e de suas tentativas: `object.ts`, `attempt.ts`, o prazo de ativação
  (`deadline.ts`), a checagem de dependências (`dependencies.ts`), sinais de despertar (`retry-on.ts`), nativos
  (`native.ts`) e fontes seguidas (`follow.ts`).
- `routines/`: rotinas e sua espera e retentativa (`routines.ts`, `sleep.ts`, `backoff.ts`).
- `reference/`: referências e seu vínculo ao objeto (`reference.ts`, `reference-events.ts`, `reference-keys.ts`,
  `reference-source.ts`, `ref-state.ts`, `parked.ts`).
- `members/`: tipos de membro: a checagem de membros, a entrega de eventos e os membros adaptados (`members.ts`,
  `events.ts`, `adapted.ts`).
- `queries/`: consultas nomeadas, leitores, declarações de leitura, listas e paginação (`named-query.ts`,
  `query-reader.ts`, `read-declarations.ts`, `list.ts`, `tiling.ts`).
- `admission/`: decisões sobre o chamador: admissão, admissão de rota e chaves de revogação (`admission.ts`,
  `route-admission.ts`, `revocation.ts`).
- `routing/`: para onde vai um pedido: rotas, destino e o índice de pedidos não vinculados (`route.ts`,
  `destination.ts`, `unbound.ts`, `unbound-clock.ts`).
- `reload/`: staging por plugin, prontidão de reinício, trabalho antigo e ciclos de reload (`staging.ts`,
  `readiness.ts`, `old-work.ts`, `reload-cycle.ts`).
- `status/`: watchables de estado do host para o app (`activity.ts`, `presence.ts`).

`src/store/` (fica: `index.ts`, `store.ts`, `backend.ts`, `schema.ts`, `step.ts`, `catalog.ts`, `engine.ts`; o núcleo:
abrir sobre um backend, esquema próprio, catálogo registrado, passo de commit e o motor de documentos)
- `commits/`: o que um commit grava e como commits gravados são aplicados e lidos: vocabulário de escrita, aplicador,
  aplicação em lote, alocador de ids, outbox e recusa (`writes.ts`, `applier.ts`, `apply-batch.ts`, `allocator.ts`,
  `outbox.ts`, `refusal.ts`).
- `owners/`: donos de dados fora dos objetos: a API de adaptadores e as claims (`adapter.ts`, `claims.ts`).
- `tables/`: definições de tabela, versões, migração, escritas e handles (`table.ts`, `table-evolve.ts`,
  `table-history.ts`, `table-migration.ts`, `table-writes.ts`, `table-changes.ts`, `table-handle.ts`).
- `columns/`: colunas, conjuntos de colunas, codec de linhas e ordem de texto (`columns.ts`, `column-set.ts`,
  `host-column.ts`, `json-column.ts`, `rows.ts`, `text.ts`).
- `expression/`: a linguagem de expressões, seu avaliador JS e o SQL gerado (`expression.ts`, `evaluate.ts`, `sql.ts`).
- `queries/`: consultas como dados, páginas, consultas abertas e ao vivo (`query.ts`, `page.ts`, `open-query.ts`,
  `live-query.ts`).
- `reads/`: leituras mantidas atuais: planos, leituras, registro e teste de skip (`read-plan.ts`, `read.ts`, `reads.ts`,
  `skip.ts`).
- `archive/`: arquivos, export, import, migração de import, JSONL e dados de um host (`archive.ts`, `export.ts`,
  `import.ts`, `import-migration.ts`, `jsonl.ts`, `host-data.ts`).

`test/store/schema-baseline.sql` fica junto de `test/store/schema.test.ts`.

## Mapa de movimentos e renomeações

Máquina-legível: `layout-maps/L07A-host.tsv` (77 linhas) e `layout-maps/L07A-store.tsv` (71 linhas), `old<TAB>new`.
Renomeações de arquivo: nenhuma.
