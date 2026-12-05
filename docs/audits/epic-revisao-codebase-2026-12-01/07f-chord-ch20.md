# Lane CH20 (packages/chord: `store/*`, `store/archive/**`, `store/tables/**`, `store/owners/**`)

Prefixo dos achados: U07-CH20. Regra do dono ativa: só escrever código e testes; nada executado (nem testes, nem tsc, nem estrutura). Só `biome check --write` nos arquivos editados.

## Inventário (linhas no fim; tudo lido por inteiro)

| Arquivo | Linhas | Achados |
|---|---|---|
| src/store/store.ts | 791 (era 1024) | -001 estrutura |
| src/store/commit-step/commit-writes.ts, commit-announcer.ts (novos) | 254 / 38 | |
| src/store/{engine,step,schema,catalog,backend,index}.ts | 593/87/135/37/19/64 | nenhum |
| src/store/archive/{archive,export,host-data,import,import-migration,jsonl}.ts | 201/260/526/302/140/65 | -002 (jsonl) |
| src/store/tables/{table,table-handle,table-writes,table-history,table-changes,table-migration,table-evolve}.ts | 198/153/265/98/175/279/322 | -003 (table-history) |
| src/store/owners/{adapter,claims}.ts | 152/73 | lacuna de teste (adapter) |
| src/store/README.md | 102 | deriva (corrigida) |
| tests: test/store/{store,archive,tables,owners}/* | nenhum acima de 800; todos com cabeçalho | |

Contagem de diretórios de código: `store/` 7, `store/tables` 7, `store/archive` 6, `store/owners` 2, `store/commit-step` 2; `test/store/store` 4 testes + 1 suporte.

## Diário

- Relatório criado. Lido o contrato, o brief, ADR-0037/0024 e src/store/store.ts inteiro.
- Lidos: store/{engine,step,schema,catalog,backend,index}.ts, store.ts. Nada de defeito até aqui (store.ts: filas, grupos, série, replay conferidos por traço).
- Plano da divisão de store.ts (ADR-0038): `store/` já tem 7 arquivos de código (limite), então a divisão vai a um diretório novo `store/writing/`; ChordStore fica em store.ts com os campos `#` e delega as escritas de transação (grupo, série, passo único, `watchCalls`, `writeMeta`) a funções do módulo que recebem o estado como parâmetro. Importadores fora da lane de ChordStore/openStore/CommitFence/Store*: seguem em store.ts (nada se move deles).
- Lidos todos os fontes da lane (engine, step, schema, catalog, backend, index, store; archive/*; tables/*; owners/*). Achados de leitura: ver tabela de Achados (em construção). Próximo: testes da lane, depois a divisão de store.ts.
- Divisão de store.ts (U07-CH20-001) feita: 1024 -> 791 linhas. Novo diretório `src/store/commit-step/` (`store/` já tinha 7 arquivos de código): `commit-writes.ts` (classe `CommitWriter`: escritas de passo único, grupo e série dentro da transação, `watchCalls`, `writeMeta`; tipos `SeriesCommit`, `Written`, `GroupWritten`) e `commit-announcer.ts` (classe `CommitAnnouncer`: ouvintes de `onCommitted`). `ChordStore` guarda `#writer` e `#announcer` (campos `#`, composição, ADR-0038); `SeriesCommit` continua exportado por store.ts (src/index.ts o reexporta). Teste novo `test/store/store/encapsulation.test.ts`. biome aplicado.
- U07-CH20-002 (jsonl `decodeJsonl` quadrático) e U07-CH20-003 (doc duplicada em table-history.ts) corrigidos; teste novo em jsonl.test.ts. Próximo: testes de owners/adapter.ts, de verificações do editor de `evolveTable`, README, relatório final.
- Testes novos: `test/store/owners/adapter.test.ts` (OwnerTable e StoreOwnerTables não tinham teste no chord, só no durable). `table-evolve.test.ts` já cobre as falhas do Editor (chave, índice duplicado, add sem default, json para trás, ordem): nenhum caso acrescentado. README de `store/` atualizado. biome sem pendências nos 89 arquivos de `src/store` e `test/store`.

## Achados

| ID | Severidade | Onde | Descrição | Estado |
|---|---|---|---|---|
| U07-CH20-001 | estrutura | store.ts | 1024 linhas (>800) | dividido: 791 |
| U07-CH20-002 | média/baixa | archive/jsonl.ts `decodeJsonl` | quadrático numa linha longa em muitos chunks (`rest += ...` + `indexOf` reachatam a string a cada chunk); fronteira de confiança do import | corrigido (`pending: string[]`, um `join` por linha) |
| U07-CH20-003 | baixa | tables/table-history.ts | comentário de doc duplicado em `historyOf` | corrigido |
| (refutado) | | host-data / `tableOwner` | a leitura do arquivo não valida nome de tabela antes do commit | `checkTable` no `applyWrite` recusa atomicamente; nome válido tem o mesmo efeito de coordenação |
| (refutado) | | store.ts | filas, grupo, série, replay, close, take/export | traçados: transação liberada em todo caminho |

## TDD

- -002: teste "reads one very long line from many small chunks in linear time" (jsonl.test.ts), linha de 20 MiB em chunks de 1 KiB. Vermelho esperado sem a correção: estoura o timeout de 5 s do vitest. Não observado (regra do dono).
- -001: sem defeito; `test/store/store/encapsulation.test.ts` (2 `it`) guarda que a instância só tem `claims` e `reads` e que o protótipo mantém os 26 membros originais.
- -003: só comentário.
- Adapter: 10 `it` novos em adapter.test.ts (lacuna de cobertura, sem defeito).

## Estrutura

store.ts 1024 -> 791 por composição (ADR-0038). `store/` já tinha 7 arquivos, então o novo diretório `store/commit-step/`: `CommitWriter` (escritas de passo único, grupo e série) e `CommitAnnouncer` (onCommitted). `ChordStore` guarda `#writer` e `#announcer`; `SeriesCommit` continua exportado por store.ts. Nenhum importador externo muda.

## Mapa de renomeações

Nenhum (nenhum arquivo rastreado foi movido).

## Tipagem estrita

Não executada (regra do dono). Por leitura: nenhum `as`, `any` ou tipo opcional novo; os `!` existentes mantêm o porquê (`(await this.#commit(...))!` no grupo: commit agrupado sempre tem escritas). `Progress` ganhou `lastSeq: number` (obrigatório).

## Testes

Não executados. `it(` acrescentados: encapsulation +2, jsonl +1, adapter +10 (ajustar na contagem real do orquestrador). Nenhum teste da lane carrega `dist/` (rg: sem esbuild, spawn ou child_process).

## Achados herdados

- S04R0-001 (host-data `jsonValue`): corrigido antes; teste em host-data.test.ts:410.
- S04R2-S3-F: pertence a `reads/`, não à lane.
- S04R2-2: ainda presente (decisão do dono): `map()` em `src/contracts/schema/constructors.ts:143` usa `patternProperties: {"^.*$": value}`; chave com `\n`, `\r`, U+2028 ou U+2029 não casa e o valor passa sem validação (afeta `TABLE.columns`, `PUT.row`, `versions`, `key`). Mitigação: o applier revalida nomes de coluna com `COLUMN_NAME`.

## Ripples fora do escopo

1. `packages/chord/src/store/columns/columns.ts:115` | `COLUMN_NAME` aceita `__proto__` (e `Editor.add` faz `this.#schemas[name] = column`, que seta o protótipo) | sugerido `/^(?!__proto__$)[A-Za-z_][A-Za-z0-9_]*$/` | não provado por teste; lane dona de `columns/`.
2. Nota (sem edição): `quote()` em `src/store/expression/sql.ts` não escapa `"`; é seguro só porque toda fronteira valida nomes (`checkTable`, `checkName`, `COLUMN_NAME`, `INDEX_NAME`; `TableDefinition` e `Editor` na declaração).

## Candidatos a teste de propriedade

`fast-check` resolve na raiz do repositório mas não está em `package.json` do chord nem é usado em `test/`: não adicionado (dependência nova). Candidatos: round trip `decodeJsonl(encodeJsonl(x))` com cortes arbitrários de chunk; `migrateRows` idempotente quando as versões coincidem.

## O que não foi feito

- Nenhuma verificação rodou (tsc, vitest, estrutura): regra do dono.
- `readHostArchive` guarda o arquivo inteiro em memória, sem teto (design documentado, "um arquivo é um commit"); `decodeJsonl` sem comprimento máximo de linha. Decisão do dono.
- `OwnerTable.put` com `stamp` de coluna desconhecida e `declare` duplicado do mesmo claimant (CREATE INDEX duplo em `prepare`): invariantes do chamador, não alterados.

## Linhas de CHANGELOG (para CH01)

- Fixed: `decodeJsonl` (archive import) no longer takes quadratic time on a very long line spread over many chunks.

## Docs a corrigir (para CH01)

- `src/store/README.md` cita `applier.ts` entre os arquivos da camada (não existe em `store/`); fora do que alterei.
