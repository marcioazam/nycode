# Relatório da lane CH17 (`packages/chord`: `registries`, `sqlite`, `data`, `telemetry-sqlite`, `telemetry-ingest`, `context`, `support`)

Célula: `CH17`
Prefixo de achados: `U07-CH17`
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): `registries/**`, `sqlite/**`, `data/**`, `telemetry-sqlite/**`, `telemetry-ingest/**`, `context/**`, `support/**`

## Diário

- `2026-12-04`: Início. Sem relatório prévio, árvore limpa nos caminhos próprios. Inventário: 69 arquivos de código, ~9,5 mil linhas; nenhum acima de 800 linhas (`test/support/fixtures.ts` e `test/registries/record.test.ts` já divididos pelo orquestrador). Lidos na íntegra todos os 34 arquivos de `src` e os 35 de `test` dos caminhos próprios, mais os dois READMEs (`data`, `registries`).
- `2026-12-04`: Confirmados `U07-CH17-001` (sameCause por serialização) e `U07-CH17-002` (root de waitingFor parseado do texto) por trace de código; testes red escritos antes das correções. Falsificadas as suspeitas: `incremental_vacuum` dentro de transação (reprodução com `node:sqlite` em `/tmp`: freelist 24 → 0 dentro de BEGIN/COMMIT), `for-in` herdado em `sameJson` (valores são plain data por convenção: protótipo sem enumeráveis), sync-throw em `sender()` (chord-v2: sem código defensivo contra módulos próprios; o método de um hold live sempre devolve promise), `workerHost()!` em `facet.ts` (a factory roda para qualquer principal admitido, mas a admissão só concede `ingest` a worker: invariante decidido, documentado no comentário).
- `2026-12-04`: Correções aplicadas, biome limpo. tsc plano e strict rodados (a lane tinha checks explícitos no brief): strict tinha 19 erros nos caminhos próprios, zerados (16 em `test/support` por `exactOptionalPropertyTypes`, 1 em `args.ts`, 1 em `telemetry-sqlite/index.ts`, 1 em `migrations.test.ts`). Testes focados verdes. Adicionado teste de propriedade fast-check do round-trip de ChordError (fast-check resolvível no pacote).

## Inventário

Todos os arquivos lidos (sim em todas as linhas). Arquivos sem achados omitidos da coluna.

| Arquivo | Linhas | Lido | Achados |
|---------|-------:|------|---------|
| `src/data/args.ts` | 165 | sim | strict (1 erro), `!` sem why |
| `src/data/errors/chord-error.ts` | 183 | sim | candidato a property test (feito) |
| `src/data/errors/failure.ts` | 104→126 | sim | `U07-CH17-001`, `U07-CH17-002` |
| `src/data/params.ts` | 43 | sim | nenhum |
| `src/data/plain-json.ts` | 31 | sim | suspeita for-in falsificada |
| `src/data/principal.ts` | 187 | sim | `!` sem why |
| `src/data/validator.ts` | 52 | sim | nenhum |
| `src/data/{index,internal}.ts` | 15+16 | sim | nenhum |
| `src/registries/record.ts` | 352 | sim | `!` sem why |
| `src/registries/value.ts` | 254 | sim | `!` sem why |
| `src/registries/{registry,contribution,entries,index,internal}.ts` | 372 | sim | nenhum |
| `src/sqlite/node.ts` | 427 | sim | nenhum |
| `src/sqlite/{cloudflare,database,migrations,schema,index}.ts` | 300 | sim | nenhum |
| `src/telemetry-ingest/recorder.ts` | 348 | sim | nenhum |
| `src/telemetry-ingest/facet.ts` | 139 | sim | `!` sem why |
| `src/telemetry-ingest/{batch,sender,index}.ts` | 256 | sim | nenhum |
| `src/telemetry-sqlite/index.ts` | 280 | sim | strict (1 erro) |
| `src/telemetry-sqlite/{node,schema,store}.ts` | 290 | sim | `!` sem why (schema.ts) |
| `src/context/{index,abort-origin}.ts` | 187 | sim | nenhum |
| `test/` (35 arquivos: data, context, registries, sqlite, telemetry-ingest, telemetry-sqlite, support) | ~5 500 | sim | `U07-CH17-003` (comentário obsoleto em helpers.test.ts); strict (17 erros em support/migrations) |

## Achados

| id | severity | file:line | evidence | fix | status |
|----|----------|-----------|----------|-----|--------|
| `U07-CH17-001` | low | `src/data/errors/failure.ts:95` | `sameCause` comparava `details` por `JSON.stringify`: `{a:1,b:2}` ≠ `{b:2,a:1}` embora sejam o mesmo valor JSON — o próprio `plain-json.ts` do pacote proíbe comparar por serialização; um wake por valor podia não reconhecer a mesma causa | `sameJson(left.details, right.details)` (helper já existente no pacote); comportamento para `undefined`/missing muda apenas para valores fora do contrato (`details` é `JsonValue`) | corrigido |
| `U07-CH17-002` | low | `src/data/errors/failure.ts:72-80` | `rootMessage` parseava o texto `"waiting for <label>: <root>"` pelo primeiro `": "` — um label com `": "` dentro (params de objeto são strings arbitrárias, ex. `app.a(x: y)`) truncava o root errado e quebrava a convergência de ponto fixo de anéis de waiting (teste do próprio pacote exige convergência em 1 round) | root achado andando a cadeia de `cause` (sempre presente em processo); fallback de strip de um nível só para erros que cruzaram link e perderam a causa | corrigido |
| `U07-CH17-003` | low | `test/sqlite/helpers.test.ts:2` | comentário citava `helpers.ts`, arquivo inexistente — o testado é `fake-durable-object-storage.ts` (deriva de rename) | comentário corrigido | corrigido |

## Suspeitas falsificadas

1. `PRAGMA incremental_vacuum` dentro da transação de flush (`telemetry-sqlite/index.ts:169`): reprodução direta com `node:sqlite` (`/tmp/ivtest.mjs`) mostrou freelist 24 → 0 dentro de `BEGIN`/`COMMIT` — funciona; não é no-op.
2. `for-in` em `sameJson` iterando chaves herdadas: os valores são plain data por convenção (protótipo `Object.prototype`/`null`, sem enumeráveis herdados); fora do contrato não é bug.
3. Sync-throw em `sender()` (`telemetry-ingest/sender.ts`) vazando capacidade do recorder: o método de um hold live é sempre async; chord-v2 proíbe código defensivo contra módulos próprios.
4. `workerHost(principal)!` em `facet.ts:67`: a factory roda para qualquer admitido, mas `ingest` só é concedido a quem `workerHost` nomeia — invariante decidido, documentado em comentário.

## TDD

Sem execução de red pela lane em separado (OWNER RULE/brief: red é observado pelo orquestrador com o fix revertido); o verde foi observado:

- `U07-CH17-001` — teste `compares details by value: key order is none (U07-CH17-001)` em `test/data/errors/failure.test.ts`. Red esperado sem o fix: primeiro `expect(sameCause(left, right)).toBe(true)` falha (JSON.stringify difere pela ordem das chaves). Verde observado: `test/data/errors/failure.test.ts (11 tests) passed`.
- `U07-CH17-002` — teste `finds the root through the cause chain when a label holds the separator (U07-CH17-002)`. Red esperado sem o fix: `outer.error.message` vem `"waiting for app.b: y): root cause"` em vez de `"waiting for app.b: root cause"`. Verde observado no mesmo run.
- `U07-CH17-003` — correção de comentário, sem teste.

## Estrutura

- Antes: 0 violações — maior arquivo 753 linhas (`test/registries/record/contributions-and-reloads.test.ts`); diretórios dentro de 7 arquivos diretos (`src/data` e `src/registries` exatamente 7).
- Depois: 0 violações — nenhum arquivo passou de 800 linhas com os acréscimos (maiores permanecem os mesmos); nenhum arquivo criado ou movido.

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

`node_modules/.bin/tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`, filtrado aos caminhos próprios:

- Antes: **19 erros** (15 em `test/support/links.ts`, 1 em `test/support/hosts.ts`, 1 em `test/sqlite/migrations.test.ts`, 1 em `src/data/args.ts`, 1 em `src/telemetry-sqlite/index.ts`).
- Depois: **0 erros**. tsc plano (`-p tsconfig.json`) também filtra limpo.

Escolhas por tipo (ADR-0037): `CheckedArgs.result` alargado para `| undefined` (único leitor compara com `undefined`, `host/object/attempt/members.ts:100`); campos privados `#writing`/`#closing` de `Store` alargados (classe interna); `RawPeer` options alargados (tipo interno de teste, leitores tratam undefined como ausente); `HostOptions`/`LinkOptions`/contrato de `resolve` (tipos públicos de outras lanes) **não** alargados — spreads condicionais nos pontos de chamada; `Resolved` mantido estreito (é atribuído ao contrato do host) com spreads condicionais na construção; `failed[0]!` com comentário (lista constante de duas entradas).

## Testes

- Baseline: sem run próprio antes das edições (OWNER RULE); os testes nunca foram editados para passar — apenas adicionados.
- Depois: `test/data test/context test/registries test/sqlite test/telemetry-ingest test/telemetry-sqlite`: **26 arquivos, 276 passed + 2 skipped (278)** — os 2 skipped são os guards de ambiente `COUNTS_COMPILES` (node:sqlite sem `setAuthorizer`/SQLite que re-prepara), skipped por design. Nenhum teste dos caminhos próprios depende de `dist/` neste run.
- Cobertura: não medida (o orquestrador mede na verificação final); os arquivos alterados têm testes comportamentais novos ou existentes cobrindo as linhas mudadas.
- `test/support/links.ts` e `hosts.ts` são importados por testes de outras células: nenhum símbolo exportado mudou de nome ou assinatura — só construções internas de objetos (spreads condicionais) e o alargamento dos options internos de `RawPeer`. Nenhum importador precisa repoint.

## Achados herdados

`grep` de `docs/audits/plano-remediacao-2026-11-27.md` pelos caminhos próprios (incluindo nomes pré-split): **nenhum achado herdado** nestes caminhos (o único próximo, `S04R4-1`, é de `src/web/page.ts`, fora da célula).

## Linhas de CHANGELOG (para CH01/orquestrador aplicar em `packages/chord/CHANGELOG.md`, `### Fixed`)

- `sameCause` compara error `details` by value instead of serialization: key order no longer makes the same cause look different.
- A `waiting` failure's root cause is found through the cause chain, so blocker labels containing `": "` no longer corrupt it.

## Docs a corrigir

Nenhuma (READMEs de `data` e `registries` conferidos sem drift).

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

`fast-check` é resolvível no pacote. Feito nesta lane: round-trip do envelope wire de `ChordError` (`toJSON` → JSON → `chordErrorFromJson`) em `test/data/errors/chord-error.test.ts`. `sameJson` já tem um teste de propriedade manual com gerador seeded (20 000 pares contra canonicalJson).

## O que não foi feito e por quê

- Cobertura de linha dos arquivos alterados não medida (o orquestrador roda na verificação final).
- Testes de outras células que importam `test/support/links.ts`/`hosts.ts` não foram rodados pela lane (pertencem a outras células; nenhuma API exportada mudou — risco residual baixo, a verificação final do orquestrador cobre).
- Red dos dois TDDs não observado em separado por run próprio (a asserção que quebra sem o fix está registrada em TDD acima).
