# TF-DUR — Correção de testes em `packages/durable` (2026-12-04)

## Inventário

| file | case | cause | fix | test vs code |
| --- | --- | --- | --- | --- |
| `packages/durable/test/storage/runtime-boundary.test.ts` | `durable storage runtime boundaries > keeps the portable JSONL subpath free of Node imports` | A extração de `src/storage/jsonl/format.ts` no épico exportou `export const RECLAIM_SUFFIX = ".reclaim";`. A regex de `sourceGraph` (`/\b(import\|export)(\s+type\b)?[^;"']*?(?:from\s*)?["'](\.[^"']+)["']/g`) tornava `from` opcional também para `export`, casando o valor `".reclaim"` como especificador de módulo (`ENOENT` em `src/storage/jsonl/.reclaim`). | Restringir a regex em `sourceGraph` (`RELATIVE_MODULE_SPECIFIER`) para exigir `from` em `import`/`export ... from "./..."` (no início de instrução, sem atravessar `=`/`(`) e aceitar `import "./..."` / `import("./...")` separadamente; narrowing estrito sem casts. Validado: 4/4 passando (`storage/jsonl/index.ts` visita 13 módulos reais). | test |
| `packages/durable/test/storage/sqlite/storage/persistence-and-recovery.test.ts` | `Pico SqliteStorage > scans of another limit compile nothing once their statements are prepared (skipped where node:sqlite has no setAuthorizer)` | Bug upstream no **SQLite 3.54.0/3.54.1** combinado com `node:sqlite` (Node `v24.22.3` e `v26.13.1` locais empacotam SQLite `3.54.1` sem o fix do Node.js `#66800`): SQLite 3.54 marca parâmetros `col = ?` em consultas com `ORDER BY` em `Vdbe.expmask` + `smimask`; `StatementSync` chama `sqlite3_clear_bindings()` antes de cada execução (`all`/`get`/`run`/`iterate`); no SQLite 3.54.0/3.54.1 `sqlite3_clear_bindings()` ignora `smimask` e expira o statement (`p->expired = 1`), forçando recompilação mesmo com `LIMIT 5` literal ou sem `LIMIT`. Os 4 recompiles exatos vêm dos 4 scans com `col = ?` + `ORDER BY` (`scanEntries` DESC/ASC, `scanTasks`, `scanDocuments`); `scanConversations` e `scanSubmissions` (só `id > ?`) têm 0 recompiles. Código (`BOUND_LIMIT = "LIMIT +?"`) e teste estão corretos (mesma causa dos 5 casos D83 falhando em `packages/chord`). | Sem alteração em `packages/durable/**` (enfraquecer a asserção, adicionar `skip` local ou hackear SQL de produção violaria as regras da lane). Requer atualização do runtime (Node com PR `#66800` / SQLite `>= 3.54.2`) **ou** ripple no helper compartilhado `COUNTS_COMPILES` em `packages/chord/test/sqlite/fake-durable-object-storage.ts` (dono: `TF-CHORD`). | externo (runtime Node/SQLite 3.54.1; ver Ripples) |
| `packages/durable/test/storage/store/storage.test.ts` | `reads (slice 6b §1.4, §2.4) > scans of another limit and first-row reads compile nothing once prepared (skipped where node:sqlite has no setAuthorizer)` | Mesma causa upstream (SQLite `3.54.1` + `sqlite3_clear_bindings()` do `node:sqlite` no Node `v24.22.3`/`v26.13.1`). Os 5 recompiles exatos vêm das 5 consultas com `col = ?` + `ORDER BY` (`scanEntries` DESC/ASC, `scanTasks`, `scanDocuments`, `findLatestHeadMarker` com `LIMIT 1` literal); `scanConversations` e `scanSubmissions` têm 0 recompiles. Código (`OwnerTable.prepare` com `BOUND_LIMIT`, `prepareFirst` com `LIMIT 1`) e teste estão corretos. | Sem alteração em `packages/durable/**`. Mesma resolução que o caso acima (atualização do runtime Node/SQLite ou ripple em `COUNTS_COMPILES`). | externo (runtime Node/SQLite 3.54.1; ver Ripples) |

## Ripples

Caso o orquestrador/dono opte por detectar a regressão do runtime no helper compartilhado (em vez de atualizar o Node.js para uma build com Node `#66800` / SQLite `>= 3.54.2`), um único ripple em `packages/chord` (fora dos paths de `TF-DUR`, sob escopo de `TF-CHORD`) resolve os 2 casos de `packages/durable` e os 5 casos D83 de `packages/chord` sem enfraquecer nenhuma asserção em runtimes saudáveis:

| path | exact old | exact new | why |
| --- | --- | --- | --- |
| `packages/chord/test/sqlite/fake-durable-object-storage.ts` | `export const COUNTS_COMPILES = "setAuthorizer" in DatabaseSync.prototype;` | Ver bloco abaixo (`probeCountsCompiles()` testa `SELECT a FROM t WHERE b = ? ORDER BY a LIMIT 1` duas vezes: se o próprio `LIMIT 1` literal recompilar, o runtime sofre do bug `sqlite3_clear_bindings()` do SQLite 3.54.0/3.54.1 e não consegue medir reuso de statements) | `COUNTS_COMPILES` já é o feature-gate de capacidade do `node:sqlite` compartilhado entre `packages/chord` e `packages/durable`. Em SQLite 3.54.0/3.54.1 + `node:sqlite` sem PR `#66800`, até `LIMIT 1` literal recompila em toda chamada; em runtimes corrigidos a sonda retorna `true` e todos os 12 testes rodam intactos. |

Trecho exato sugerido para `packages/chord/test/sqlite/fake-durable-object-storage.ts` (substituindo a linha 115):

```ts
function hasReusableStatements(): boolean {
 if (!("setAuthorizer" in DatabaseSync.prototype)) return false;
 const db = new DatabaseSync(":memory:");
 try {
  db.exec("CREATE TABLE t (a INTEGER PRIMARY KEY, b INTEGER NOT NULL); CREATE INDEX t_b ON t (b, a);");
  let compiles = 0;
  (db as unknown as { setAuthorizer(authorize: (action: number) => number): void }).setAuthorizer((action) => {
   if (action === SQLITE_SELECT) compiles++;
   return SQLITE_OK;
  });
  // SQLite 3.54.0/3.54.1 expires statements with `col = ? ... ORDER BY` on `sqlite3_clear_bindings()`
  // (fixed post-3.54.1 in SQLite 535a77cf and worked around in Node.js #66800), even with a literal `LIMIT 1`.
  const stmt = db.prepare("SELECT a FROM t WHERE b = ? ORDER BY a LIMIT 1");
  stmt.all(1);
  const before = compiles;
  stmt.all(1);
  return compiles === before;
 } finally {
  db.close();
 }
}

export const COUNTS_COMPILES = hasReusableStatements();
```

Nota: `packages/chord/test/sqlite/database.test.ts` (que usa `WHERE n >= ?` sem `col = ?`) pode continuar rodando mesmo em 3.54.1 se usar `"setAuthorizer" in DatabaseSync.prototype`, ou compartilhar `COUNTS_COMPILES`. A alternativa preferível sem nenhum skip de runtime é rodar o gate com Node.js que inclua PR `#66800` (commit `eb663fe6f4d`) ou SQLite `>= 3.54.2`.

## Não resolvido

- `packages/durable/test/storage/sqlite/storage/persistence-and-recovery.test.ts` (`[1, 4]` vs `[1, 0]`) — bloqueado fora de `packages/durable/**`: bug upstream do runtime SQLite `3.54.1` + `node:sqlite` (`sqlite3_clear_bindings()`), sem correção válida dentro de `packages/durable/**` (ver Inventário e Ripples).
- `packages/durable/test/storage/store/storage.test.ts` (`[1, 5]` vs `[1, 0]`) — mesma causa raiz externa (SQLite `3.54.1` + `node:sqlite`).

## Diário

- 2026-12-04: Relatório inicial criado no worktree `~/source/nycode-epic-codebase-review` (HEAD `1cc756fae`).
- 2026-12-04: Reproduzidas as 3 falhas individualmente via `clean-env.sh` + vitest:
  - `runtime-boundary.test.ts`: falhou em `keeps the portable JSONL subpath free of Node imports` (`ENOENT ... src/storage/jsonl/.reclaim`).
  - `persistence-and-recovery.test.ts`: falhou em `scans of another limit compile nothing...` (`[1, 4]` vs `[1, 0]`).
  - `store/storage.test.ts`: falhou em `scans of another limit and first-row reads compile nothing...` (`[1, 5]` vs `[1, 0]`).
- 2026-12-04: Diagnosticado o par SQLite: reproduzido isoladamente em `node:sqlite` (Node `v24.22.3` e `v26.13.1`, ambos com SQLite `3.54.1`) que `SELECT record FROM entries WHERE conversation_id = ? ORDER BY id DESC` recompila (`[1, 1, 1]`) mesmo com `LIMIT 5` literal ou sem `LIMIT` (e também com `iterate()`), confirmando a regressão `sqlite3_clear_bindings()`/`smimask` do SQLite `3.54.0`/`3.54.1` (fix SQLite `535a77cf`, Node.js `#66800`). Nenhum Node instalado localmente possui `setAuthorizer` fora do SQLite `3.54.1`.
- 2026-12-04: Corrigido `packages/durable/test/storage/runtime-boundary.test.ts`; Biome limpo (0 erros/avisos/infos); `runtime-boundary.test.ts` verde (4/4). Conferido que o grafo de `storage/jsonl/index.ts` percorre todos os 13 módulos esperados (e `index.ts` 115, `storage/sqlite/index.ts` 10, `env/index.ts` 3).
