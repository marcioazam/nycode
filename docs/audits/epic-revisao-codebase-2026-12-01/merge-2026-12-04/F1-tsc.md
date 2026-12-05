# Lane F1 — Correção de erros `tsc` (chord tests: host/queries e registries)

## Inventário

| Arquivo | Erros | Causa | Correção |
| --- | ---: | --- | --- |
| `packages/chord/test/host/queries/named-query/facade-lifecycle-and-gaps.test.ts` | 68 | Imports faltantes após split do `named-query.test.ts`: `Plugin` (caía no `Plugin` global do DOM, causando 36 erros TS2353/TS2741/TS2740), `failures` (3 erros TS2304), `oneOf` (1 erro TS2304) e `method` (3 erros TS2304). A ausência de `oneOf`/`method` deixou `Screen.members` com `more`/`show` como `any`, corrompendo `LocalMembers<M>` e causando 25 erros em cascata (TS7006, TS2741, TS2339, TS18047). | Importados `method` e `oneOf` de `../../../../src/contracts/index.ts`, `failures` de `../../../support/observation.ts` e `type Plugin` de `./named-query-test-support.ts`. |
| `packages/chord/test/host/queries/named-query/facade-reads-and-moves.test.ts` | 34 | Imports faltantes após split do `named-query.test.ts`: `int` (1 erro TS2552), `failures` (8 erros TS2304), `Host` (1 erro TS2304) e `Plugin` (caía no `Plugin` global do DOM, causando 24 erros TS2353/TS2741/TS2322). | Importados `int` de `../../../../src/contracts/index.ts`, `type Host` de `../../../../src/host/index.ts`, `failures` de `../../../support/observation.ts` e `type Plugin` de `./named-query-test-support.ts`. |
| `packages/chord/test/host/queries/named-query/joins-projection-and-staging.test.ts` | 5 | Imports faltantes para o bloco portado de `ab160f5f3` (`a reference's named queries, made on first use`): `serveSessions`, `eq`, `ReferenceQuery`, `currentVersion` e `expectCollected` (5 erros TS2304). | Importados `currentVersion` de `../../../../src/contracts/internal.ts`, `type ReferenceQuery` de `../../../../src/host/queries/named-query.ts`, `eq` de `../../../../src/store/expression/expression.ts`, `expectCollected` de `../../../support/observation.ts` e `serveSessions` de `./named-query-test-support.ts`. |
| `packages/chord/test/host/queries/named-query/reloads.test.ts` | 4 | Import faltante de `listOf` (1 erro TS2304) em `Screen`, deixando `items` como `any`, corrompendo `LocalMembers<M>` e causando 3 erros TS7006 (`ctx` e `row` implicitamente `any`). | Importado `listOf` de `../../../../src/contracts/index.ts`. |
| `packages/chord/test/registries/record/contributions-and-reloads.test.ts` | 18 | Imports faltantes após portar os testes de `ab160f5f3` (`a provider served again`): `changesOf` (2 erros TS2304), `delivered` (15 erros TS2304) e 1 erro TS7006 em cascata (`call` implicitamente `any`). | Importados `changesOf` e `delivered` de `../../support/observation.ts`. |

## Decisões

- **`type Plugin` nos testes de fachada**: importado diretamente de `./named-query-test-support.ts` em `facade-lifecycle-and-gaps.test.ts` e `facade-reads-and-moves.test.ts`, evitando alterar `facade-test-support.ts` sem necessidade e mantendo consistência com `reloads.test.ts` e `joins-projection-and-staging.test.ts`.
- **`currentVersion` e `ReferenceQuery` em `joins-projection-and-staging.test.ts`**: importados dos mesmos módulos usados pelos testes irmãos no épico (`../../../../src/contracts/internal.ts` e `../../../../src/host/queries/named-query.ts`), conferindo que `ReferenceQuery.label` (`get label(): string`) e `currentVersion(Many).members.queries` (`ReadonlyMap<string, QueriesData>`) existem com os tipos esperados.
- **Nenhum arquivo auxiliar alterado**: apenas os 5 arquivos listados em `F1-errors.txt` foram editados. Nenhum teste, asserção ou tipo foi enfraquecido.

## Ripples fora do escopo

| path | exact old | exact new | why |
| --- | --- | --- | --- |

Nenhum.

## Não resolvido

Nenhum. Todos os 129 erros listados em `F1-errors.txt` foram mapeados e corrigidos.

## Diário

- 2026-12-04 11:17: Relatório criado com inventário dos 5 arquivos (129 erros). Iniciando inspeção dos diretórios e dos commits de referência (`ca986040f`, `a33b036f3`, `ab160f5f3`).
- 2026-12-04 11:20: Leitura completa dos 5 arquivos de teste, dos 3 arquivos `*-test-support.ts`, dos exports em `src/` e `test/support/observation.ts`, e dos imports de referência em `ab160f5f3`. Todos os 129 erros têm causa raiz em imports faltantes após os splits do épico (incluindo colisão de `Plugin` com o tipo global do DOM e cascata de `LocalMembers<M>` por `listOf`/`method`/`oneOf` não importados).
- 2026-12-04 11:22: Aplicadas as correções de imports nos 5 arquivos. Validações executadas:
  - `check-named-imports.py`: 0 `MISSING`.
  - `fix-merge-specifiers.py`: 0 `UNRESOLVED`.
  - `biome check --write` (no worktree do épico): `Checked 5 files in 697ms. No fixes applied.`
  - `rg` por marcadores de conflito: nenhum encontrado.
  - Limites estruturais: todos os arquivos <= 800 linhas (máx. 753 em `contributions-and-reloads.test.ts`), diretórios com 6 (`named-query/`) e 3 (`record/`) arquivos de código (<= 7).
- 2026-12-04 11:23: Relatório finalizado. Lane F1 concluída.
