# Lane TF-CHORD — Correção de testes e H-045 (2026-12-04)

## Inventário

| file | case | cause | fix | test vs code |
|---|---|---|---|---|
| `packages/chord/test/data/errors/chord-error.test.ts` | `stackless > makes a ChordError with its code, reason and message, and no frame in its stack` | (a) Renomeação no layout (`bf03e74c3`): `test/data/errors.test.ts` virou `test/data/errors/chord-error.test.ts`, mas a linha 21 ainda verificava `.toContain("errors.test.ts")` no stack. | Atualizado `.toContain("chord-error.test.ts")`. | test |
| `packages/chord/test/host/admission/admission/decision-values.test.ts` | `a decision's value > an allow whose value has no canonical JSON breaks the decision: settle and now return it, neither throws` | (b) Teste adicionado pela lane CH11 (`4dfcc39c2`) quando `Decision.#read` ainda chamava `canonicalJson` (`JSON.stringify`). No merge da `main` (`ab160f5f3`, decisão hot-path `24dc95064`), `Decision.#read` passou a comparar valores diretamente via `sameJson` (`src/data/plain-json.ts`) sem serializar nem validar valores de rota (`version: undefined`). | Atualizado o caso para verificar o comportamento decidido da `main`: `settle` e `now` comparam diretamente sem serializar JSON, não lançam para `1n`, retornam `{ kind: "allow", value: 1n }` e reutilizam o mesmo veredito (`toBe`). | test |
| `packages/chord/test/store/owners/adapter.test.ts` | `OwnerTable > prepares reads that bind their values: a limit parameter, a literal 1, a key lookup` | (a/c) Teste novo da CH20 (`1daf0d6d4`, anterior ao merge de `ab160f5f3`) ainda esperava `/LIMIT \?$/`, enquanto `main` adotou `BOUND_LIMIT = "LIMIT +?"` (D83, ERNDL-1297) em `src/store/expression/sql.ts` / `OwnerTable.prepare`. | Atualizado o regex para `/LIMIT \+\?$/`. | test |
| `packages/chord/test/host/list-cost.test.ts` | `statements compiled per run (D83) > a window's runs and loads compile nothing once their statements are prepared, whatever their limits` | Regressão externa do SQLite 3.54.0/3.54.1 embarcado no Node 24.22.3 e 26.13.1 locais (`sqlite3_clear_bindings()` ignora `Vdbe.smimask` e expira toda instrução com filtro `col = ?` em consulta `ORDER BY`/`JOIN`; fix upstream SQLite `535a77cf5a` / Node.js `#66800`). Nenhum round-trip extra nem falha de cache no código do Chord: exatamente as 4 execuções após `before` recompilam (2 cargas + 2 corridas com `WHERE group = ? ORDER BY ...`). | Não alterado (defeito do upstream SQLite 3.54.1 já registrado em `docs/fork/syncs/2026-12-03-b31a891949ca.md`; não adicionar `skip` nem enfraquecer asserção). | nenhum (SQLite 3.54.1) |
| `packages/chord/test/host/queries/named-query/joins-projection-and-staging.test.ts` | `statements compiled per page and per run (D83) > a page of another size compiles nothing once its statement is prepared` | Mesma regressão do SQLite 3.54.1 (`sqlite3_clear_bindings()` / `smimask`): as 2 chamadas `ofTeam.page` (`WHERE team = ? ... ORDER BY ...`) recompilam (+2). Nenhum bug no código do Chord. | Não alterado (ver "Não resolvido"). | nenhum (SQLite 3.54.1) |
| `packages/chord/test/host/queries/named-query/joins-projection-and-staging.test.ts` | `statements compiled per page and per run (D83) > a named live query compiles nothing on a second write by its joined owner` | Mesma regressão do SQLite 3.54.1 (`sqlite3_clear_bindings()` / `smimask`): 1 escrita aciona 1 execução da consulta com `JOIN` e `WHERE ... = ?` (+1). Nenhum bug no código do Chord. | Não alterado (ver "Não resolvido"). | nenhum (SQLite 3.54.1) |
| `packages/chord/test/store/archive/export.test.ts` | `parts > a second export compiles nothing: every page's statement is prepared once` | Mesma regressão do SQLite 3.54.1 (`sqlite3_clear_bindings()` / `smimask`): as 3 chamadas `listRevisions` (`WHERE document_id = ? AND seq > ? ORDER BY seq LIMIT +?`) recompilam (+3), enquanto scans sem `=` (`listRecords` e páginas de tabela) compilam 0. Nenhum bug no código do Chord. | Não alterado (ver "Não resolvido"). | nenhum (SQLite 3.54.1) |
| `packages/chord/test/store/engine.test.ts` | `pages of records and revisions (D83) > a page of another limit compiles nothing once its statement is prepared` | Mesma regressão do SQLite 3.54.1 (`sqlite3_clear_bindings()` / `smimask`): 7 das 8 consultas têm filtro `col = ?` + `ORDER BY` (+7); somente `listRecords` (`WHERE id > ? ORDER BY id LIMIT +?`, sem `=`) compila 0. Reproduzido em `node:sqlite` isolado até sem `LIMIT` (`SELECT id FROM docs WHERE host = ? ORDER BY id` recompila a cada `all()`). | Não alterado (ver "Não resolvido"). | nenhum (SQLite 3.54.1) |
| `packages/chord/src/store/columns/columns.ts` | H-045: `COLUMN_NAME` aceita `__proto__` (alcançando `this.#schemas[name] = column` em `Editor.add`, `Editor.rename` e `applier.ts`) | `COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/` casa `"__proto__"`, permitindo mutação de protótipo em `Editor.add` (`table-evolve.ts:176`) e aceitação em `describeColumns`/`applier.ts`. | `COLUMN_NAME` atualizado para `/^(?!__proto__$)[A-Za-z_][A-Za-z0-9_]*$/` e `checkColumnName` retorna mensagem explícita (`column "__proto__" is reserved`), protegendo `describeColumns`, `Editor.add`, `Editor.rename` e `applier.ts` num único dono. Testes adicionados antes da correção em `columns.test.ts` e `table-evolve.test.ts`. | code + test (TDD) |

## TDD (H-045)

- **Vermelho** (antes da correção em `packages/chord/src/store/columns/columns.ts`):
  - `test/store/columns/columns.test.ts`: `checks names: the pattern, no two equal ignoring case, no $` falhou com `AssertionError: expected true to be false` em `COLUMN_NAME.test("__proto__")`.
  - `test/store/tables/table-evolve.test.ts`: `refuses adding a __proto__ column at declaration` e `refuses renaming a column to __proto__ at declaration` falharam com `AssertionError: expected [Function] to throw an error`.
- **Verde** (após a correção):
  - `test/store/columns/columns.test.ts`: 6/6 passaram.
  - `test/store/tables/table-evolve.test.ts`: 30/30 passaram.

## Verificação dos testes alterados e Biome

- `node_modules/.bin/biome check --write` nos 6 arquivos alterados: limpo (`Checked 6 files in 714ms. No fixes applied.`).
- `test/data/errors/chord-error.test.ts`: 21/21 passaram.
- `test/host/admission/admission/decision-values.test.ts`: 15/15 passaram.
- `test/store/owners/adapter.test.ts`: 10/10 passaram.
- `test/store/columns/columns.test.ts`: 6/6 passaram.
- `test/store/tables/table-evolve.test.ts`: 30/30 passaram.
- Limites estruturais: todos os arquivos alterados <= 351 linhas (teto 800); nenhum arquivo novo criado em diretório.

## Ripples

Nenhum arquivo fora de `packages/chord/**` precisa de alteração para os 3 casos corrigidos e H-045.
Nota para a lane `TF-DUR-ENV`: as 2 falhas de `compiles` em `packages/durable` (`persistence-and-recovery.test.ts` `[1, 4]` e `storage.test.ts` `[1, 5]`) têm exatamente a mesma causa raiz (SQLite 3.54.1 `sqlite3_clear_bindings()` ignorando `Vdbe.smimask`, importando `COUNTS_COMPILES` de `packages/chord/test/sqlite/fake-durable-object-storage.ts`).

## Não resolvido

- **5 casos D83 de contagem de compilações (`COUNTS_COMPILES`)** em `list-cost.test.ts` (1), `joins-projection-and-staging.test.ts` (2), `export.test.ts` (1) e `engine.test.ts` (1):
  - **Causa raiz provada**: bug upstream do SQLite 3.54.0/3.54.1 (embarcado nos Node 24.22.3 e 26.13.1 desta máquina). Em `node:sqlite`, `StatementSync.all()`/`get()`/`run()` chama `sqlite3_clear_bindings()` antes de religar parâmetros; no SQLite 3.54.1, `sqlite3_clear_bindings()` checa `p->expmask` ignorando `p->smimask` e marca `p->expired = 1` em toda consulta com `WHERE col = ?` + `ORDER BY`/`JOIN`, recompilando a cada chamada mesmo sem `LIMIT` ou com `LIMIT 5` literal.
  - **Confirmação de ausência de regressão no épico**: cada contagem observada (7, 3, 2, 1, 4) bate exatamente com o número de execuções de consultas com `col = ?` + `ORDER BY`/`JOIN` no trecho medido; consultas sem `=` (`listRecords`, `database.test.ts` com `>=`, lookups por chave) compilam 0. Nenhuma consulta ou round-trip extra foi introduzido pelo épico.
  - **Resolução externa**: corrigido no SQLite (check-in `535a77cf5a`, para 3.54.2) e mitigado no Node.js (`#66800`). No CI (Node 22, sem `setAuthorizer`), `COUNTS_COMPILES` é `false` e os testes são pulados; localmente, passam assim que o runtime trouxer SQLite 3.54.2+ ou Node com `#66800`. Conforme `docs/fork/syncs/2026-12-03-b31a891949ca.md` e a regra do contrato (não enfraquecer asserções nem adicionar `skip`), os 5 testes não foram alterados.

## Diário

- 2026-12-04: Relatório criado. Leitura do contrato `test-fix-2026-12-04.md`, `.claude/rules/chord-v2.md`, `contrato-de-lane.md`, `epic-triage.tsv`, `epic-test.clean.log` e `erros-historico.md` (H-045).
- 2026-12-04: Reproduzidas as 7 suítes com falha de `packages/chord`. Isolada em `node:sqlite` (Node 24.22.3 / 26.13.1, SQLite 3.54.1) a regressão `sqlite3_clear_bindings()` / `smimask` (`535a77cf5a` / Node `#66800`), confirmando que as 5 falhas D83 não são bug de código nem round-trip extra (mesmo diagnóstico de `docs/fork/syncs/2026-12-03-b31a891949ca.md`).
- 2026-12-04: Confirmada a causa das 3 falhas reais de teste (`chord-error.test.ts` por renomeação, `adapter.test.ts` por `BOUND_LIMIT` D83, `decision-values.test.ts` por `sameJson` `24dc95064` na `main`).
- 2026-12-04: H-045 corrigido em TDD: testes vermelhos em `columns.test.ts` e `table-evolve.test.ts`, correção em `src/store/columns/columns.ts`, testes verdes.
- 2026-12-04: Biome limpo nos 6 arquivos alterados; 5 arquivos de teste rodados e verdes.
