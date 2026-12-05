# Relatório da lane CH21 (`packages/chord`: `store/columns`, `store/commits`, `store/expression`, `store/queries`, `store/reads`)

Célula: `CH21`  
Prefixo de achados: `U07-CH21`  
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): `store/reads/**`, `store/expression/**`, `store/commits/**`, `store/columns/**`, `store/queries/**`

## Diário

- `2026-12-03 12:27`: Início da lane CH21. Verificado estado em disco: `07f-chord-ch21.md` inexistente, `git status` limpo nos caminhos próprios. Inventário levantado (42 arquivos, 7 820 linhas; zero arquivos > 800 linhas e zero diretórios > 7 arquivos).
- `2026-12-03 12:30`: Lidos `progresso.md`, `07f-chord-ch20.md`, `src/store/README.md`, `src/store/tables/{table,table-evolve}.ts` e todos os 12 arquivos de `store/columns/**` (`src` + `test`). Confirmado defeito de chaves do `Object.prototype` (`__proto__`, `constructor`, `toString`, `valueOf`) em `RowCodec` (`rows.ts:97-172`) e em `SCALAR_TYPES[String(fields.type)]` (`columns.ts:156`).
- `2026-12-03 12:33`: Lidos `src/store/step.ts`, `src/store/commit-step/commit-writes.ts`, `src/store/archive/archive.ts`, todos os 11 arquivos de `store/commits/**` (`src` + `test`) e todos os 6 arquivos de `store/expression/**` (`src` + `test`). Confirmados defeitos em `applier.ts` (`checkWhere` aceita chaves do `Object.prototype` como nomes de coluna; `putParams` e `versionsOf` leem `row[name]` / `versions[name]` da cadeia de protótipo; `checkExpr` aceita `{ json: undefined }` / não-JSON e strings com NUL sem recusar como `invalid/args`), `expression.ts` (`compileSet` atribui `node[name]` em `{}` corrompendo `__proto__`) e `evaluate.ts` (`matches` / `evaluate` / `applySet` leem e gravam chaves do `Object.prototype` em `{}` quebrando semântica `NULL` e `__proto__`). Próximo passo: ler `store/queries/**` e `store/reads/**` na íntegra.

## Inventário

| Arquivo | Linhas | Lido | Achados |
|---------|-------:|------|---------|
| `packages/chord/src/store/columns/column-set.ts` | 130 | sim | nenhum |
| `packages/chord/src/store/columns/columns.ts` | 189 | sim | `U07-CH21-002` |
| `packages/chord/src/store/columns/host-column.ts` | 46 | sim | nenhum |
| `packages/chord/src/store/columns/json-column.ts` | 80 | sim | nenhum |
| `packages/chord/src/store/columns/rows.ts` | 251 | sim | `U07-CH21-001` |
| `packages/chord/src/store/columns/text.ts` | 51 | sim | nenhum |
| `packages/chord/src/store/commits/allocator.ts` | 33 | sim | nenhum |
| `packages/chord/src/store/commits/applier.ts` | 425 | sim | `U07-CH21-003`, `U07-CH21-004` |
| `packages/chord/src/store/commits/apply-batch.ts` | 99 | sim | nenhum |
| `packages/chord/src/store/commits/outbox.ts` | 105 | sim | nenhum |
| `packages/chord/src/store/commits/refusal.ts` | 43 | sim | nenhum |
| `packages/chord/src/store/commits/writes.ts` | 8 | sim | nenhum |
| `packages/chord/src/store/expression/evaluate.ts` | 133 | sim | `U07-CH21-005` |
| `packages/chord/src/store/expression/expression.ts` | 730 | sim | `U07-CH21-006` |
| `packages/chord/src/store/expression/sql.ts` | 296 | sim | ver `quote` |
| `packages/chord/src/store/queries/live-query.ts` | 189 | não | - |
| `packages/chord/src/store/queries/open-query.ts` | 225 | não | - |
| `packages/chord/src/store/queries/page.ts` | 43 | não | - |
| `packages/chord/src/store/queries/query.ts` | 249 | não | - |
| `packages/chord/src/store/reads/read-plan.ts` | 436 | não | - |
| `packages/chord/src/store/reads/read.ts` | 157 | não | - |
| `packages/chord/src/store/reads/reads.ts` | 265 | não | - |
| `packages/chord/src/store/reads/skip.ts` | 95 | não | - |
| `packages/chord/test/store/columns/column-set.test.ts` | 94 | sim | nenhum |
| `packages/chord/test/store/columns/columns.test.ts` | 91 | sim | caso novo p/ `-002` |
| `packages/chord/test/store/columns/host-column.test.ts` | 39 | sim | nenhum |
| `packages/chord/test/store/columns/json-column.test.ts` | 58 | sim | nenhum |
| `packages/chord/test/store/columns/rows.test.ts` | 103 | sim | casos novos p/ `-001` |
| `packages/chord/test/store/columns/text.test.ts` | 62 | sim | nenhum |
| `packages/chord/test/store/commits/allocator.test.ts` | 24 | sim | nenhum |
| `packages/chord/test/store/commits/applier.test.ts` | 146 | sim | casos novos p/ `-003`, `-004` |
| `packages/chord/test/store/commits/apply-batch.test.ts` | 291 | sim | caso novo p/ `-004` |
| `packages/chord/test/store/commits/outbox.test.ts` | 167 | sim | nenhum |
| `packages/chord/test/store/commits/refusal.test.ts` | 67 | sim | nenhum |
| `packages/chord/test/store/expression/evaluate.test.ts` | 243 | sim | casos novos p/ `-005` |
| `packages/chord/test/store/expression/expression.test.ts` | 186 | sim | casos novos p/ `-006` |
| `packages/chord/test/store/expression/sql.test.ts` | 106 | sim | nenhum |
| `packages/chord/test/store/queries/live-query.test.ts` | 366 | não | - |
| `packages/chord/test/store/queries/query.test.ts` | 82 | não | - |
| `packages/chord/test/store/reads/read-plan.test.ts` | 426 | não | - |
| `packages/chord/test/store/reads/reads.test.ts` | 293 | não | - |
| `packages/chord/test/store/reads/skip.test.ts` | 698 | não | - |

## Suspeitos a investigar

1. Suspeito herdado de CH20 (`07f-chord-ch20.md`): `COLUMN_NAME` (`packages/chord/src/store/columns/columns.ts:115`) aceita `__proto__` e `Editor.add` atribui `this.#schemas[name] = column` em objeto com protótipo `Object.prototype`, potencialmente mutando o protótipo em vez de criar propriedade própria. Confirmar ou falsificar e, se confirmado, corrigir com armazenamento seguro quanto a protótipo (`Object.create(null)` ou `Map`) test-first.
2. SQL gerado apenas com parâmetros ligados ou quoting próprio de identificadores do store; valores nunca devem alcançar texto SQL em `expression/` ou `queries/`.
3. Leituras sob commits concorrentes (`reads/`, `queries/`).
4. Ordenação de commits e rollback em caso de exceção no meio (`commits/`).

## Achados

_(em andamento)_

## TDD

_(em andamento)_

## Estrutura

- Antes: 0 violações nos caminhos próprios (máx. 730 linhas em `expression.ts`; máx. 6 arquivos diretos em `columns/` e `commits/`).
- Depois: _(em andamento)_

## Mapa de renomeações

_(nenhuma até o momento)_

## Tipagem estrita

_(sob OWNER RULE: sem execução de `tsc`; análise estática manual por arquivo e registro por tipo segundo ADR-0037)_

## Testes

_(sob OWNER RULE: nenhuma execução de suíte ou arquivo de teste pela lane; o orquestrador executa na verificação final)_

## Achados herdados

_(em revalidação: `S04B2-002`, `S04R2-S3-F`, relação com `S04R2-2`)_

## Linhas de CHANGELOG

_(em andamento)_

## Docs a corrigir

_(em andamento)_

## Ripples fora do escopo

_(em andamento)_

## Candidatos a teste de propriedade

_(em andamento)_

## O que não foi feito e por quê

_(em andamento)_
