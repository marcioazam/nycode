# Relatório da lane CH02 (`packages/chord`: `bench/**`, `contracts/**`, `web/**`)

Célula: `CH02`
Prefixo de achados: `U07-CH02`
Caminhos próprios (árvore atual): `packages/chord/test/bench/**` (não há `src/bench` — os benchmarks vivem só em
test), `packages/chord/src/contracts/**`, `packages/chord/test/contracts/**`, `packages/chord/src/web/**` (não há
`test/web` — os testes de browser do web vivem em `test/node/web`, de outra lane).

## Diário

- `2026-12-04`: Início. Inventário: 68 arquivos, ~17 200 linhas. Ripple R1 de `07f-chord-ch09.md` verificado: o único
  leitor de runtime da declaração (`readTick`, `declare.ts:254`) trata `undefined` como ausente (retorna `NO_NAMES`,
  byte a byte idêntico a chave ausente); os leitores de tipo (`GivenBy`, `GivesKnown`) já tratam `undefined`
  explicitamente, e `evolve.test.ts` declara `addTick("a2", { gives: undefined })` como forma prevista. Caso 1 do
  ADR-0037 confirmado; `gives` alargado para `readonly G[] | undefined` (caminho próprio desta lane — aqui não é
  ripple). Lidos na íntegra todos os 27 arquivos de `src/contracts` e os 8 de `src/web`, todos os 16 arquivos de
  `test/contracts` e a maioria dos de `test/bench` (ver "O que não foi feito").
- `2026-12-04`: Corrigidos a diretiva triple-slash quebrada de `web/page.ts` e a desserialização não validada de
  `serverBase`. tsc simples: exit 0, zero erros. tsc estrito: 27 erros nos caminhos próprios (16 em `evolve.ts`
  type-level, 8 TS2379 nos benches, 3 em `contract.test.ts`) — todos corrigidos; re-run: zero nos caminhos próprios,
  total do repositório 2574 → 2547 (exatamente −27: nenhum erro novo em outros caminhos). Os 5 erros estritos de
  `test/host/members/members.test.ts` (U07-CH09-004) desapareceram — R1 confirmado. Suíte `test/contracts`: 15
  arquivos, 301 testes, todos verdes; `test/host/members/members.test.ts`: 12/12 verde. Biome limpo nos 77 arquivos.
  Estrutura: zero violações. Fragmentos de caminho: 2 corrigidos, zero restantes. Imports relativos: limpo.

## Inventário

Todos os arquivos próprios foram lidos (fonte na íntegra; benches conforme a nota em "O que não foi feito"):

| Arquivo | Linhas | Lido | Achados |
|---------|-------:|------|---------|
| `src/contracts/cached/cache-forms.ts` | 115 | sim | nenhum |
| `src/contracts/cached/cached.ts` | 234 | sim | nenhum |
| `src/contracts/contract/contract.ts` | 598 | sim | fragmento STALE (corrigido) |
| `src/contracts/contract/declare.ts` | 544 | sim | R1 aplicado |
| `src/contracts/host-kind.ts` | 166 | sim | nenhum |
| `src/contracts/index.ts` | 94 | sim | nenhum |
| `src/contracts/internal.ts` | 53 | sim | nenhum |
| `src/contracts/message.ts` | 58 | sim | nenhum |
| `src/contracts/names.ts` | 14 | sim | nenhum |
| `src/contracts/ordered.ts` | 194 | sim | nenhum |
| `src/contracts/params.ts` | 97 | sim | nenhum |
| `src/contracts/schema/constructors.ts` | 300 | sim | herdado `S04R2-2` (decisão do dono) |
| `src/contracts/schema/fingerprint.ts` | 136 | sim | nenhum |
| `src/contracts/schema/snapshot.ts` | 194 | sim | nenhum |
| `src/contracts/ticks/images.ts` | 68 | sim | nenhum |
| `src/contracts/ticks/ticks.ts` | 138 | sim | nenhum |
| `src/contracts/versions/accepts.ts` | 303 | sim | nenhum |
| `src/contracts/versions/evolve.ts` | 635 | sim | erros estritos (corrigidos via `history.ts`) |
| `src/contracts/versions/history.ts` | 78 | sim | alargamento EOPT |
| `src/contracts/README.md` | 152 | sim | nenhum |
| `src/web/environment.ts` | 37 | sim | nenhum |
| `src/web/index.ts` | 7 | sim | nenhum |
| `src/web/language.ts` | 35 | sim | nenhum |
| `src/web/page.ts` | 163 | sim | `U07-CH02-001`, `U07-CH02-002` |
| `src/web/scripts.ts` | 66 | sim | nenhum |
| `src/web/styles.ts` | 234 | sim | nenhum |
| `src/web/themes.ts` | 38 | sim | nenhum |
| `src/web/README.md` | 53 | sim | nenhum |
| `test/contracts/**` (16 arquivos) | 2 872 | sim | 3 erros estritos em `contract.test.ts` (corrigidos) |
| `test/bench/**` (27 arquivos) | 8 639 | sim* | 8 erros estritos TS2379 (corrigidos) |

\* fonte e testes de contracts lidos na íntegra linha a linha; benches lidos com atenção à estrutura e varredura
completa de red flags — ver "O que não foi feito".

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|----|-----------|---------------|-----------|----------|--------|
| `U07-CH02-001` | low | `src/web/page.ts:1` | A diretiva `/// <reference lib="dom" />` estava quebrada como `// / <reference lib="dom" />` (com espaço e colada ao comentário do arquivo). O `lib` do repositório é ES2024 sem DOM; o arquivo compilava só porque os irmãos (`styles.ts` etc.) puxam DOM para o programa inteiro — a dependência declarada do próprio arquivo era ausente. | Diretiva própria na linha 1, como nos irmãos. | corrigido |
| `U07-CH02-002` | low | `src/web/page.ts:159` | `(await response.json()) as string`: cast sem validação numa fronteira de fio (resposta HTTP). Um corpo não-string (proxy, servidor quebrado) faria `serverBase` retornar não-string, que comparado ao hash da base diverge sempre — `outdated: () => location.reload()` viraria loop de reload. | `typeof base === "string" ? base : undefined`, comentário do porquê. | corrigido |
| `U07-CH02-003` | medium (tipagem estrita) | `src/contracts/versions/evolve.ts` (16 erros TS2344) | Sob `exactOptionalPropertyTypes`, `Put`/`Drop`/`PutEvent`/`PutKeyed` etc. não satisfaziam `MembersShape`: `V["keyed"]` etc. incluem `undefined` no acesso indexado a propriedade opcional, e a propriedade opcional do alvo não admitia `undefined` explícito. Todo leitor de `MembersShape` já trata undefined como ausente — cada uso é `NonNullable<V["keyed"]>` etc. (verificado por `rg` em accepts.ts, evolve.ts, contract.ts): caso 1 do ADR-0037. | Alargadas as 5 propriedades opcionais de `MembersShape` (`keyed`, `events`, `queries`, `ordered`, `cached`) para `\| undefined` em `history.ts` (só tipo, zero efeito de runtime). | corrigido |
| `U07-CH02-004` | low (tipagem estrita) | `test/bench/remote/{compression,events,links,telemetry}.ts`, `test/bench/store/{jobs,store}.ts` (8 erros TS2379) | Variáveis `X \| undefined` passadas a propriedades opcionais de `HostOptions` (tipo de outra lane: não alargar aqui). ADR-0037, segundo caso: espalhar condicionalmente na chamada. | `...(x === undefined ? {} : { x })` em cada chamada. | corrigido |
| `U07-CH02-005` | low (tipagem estrita) | `test/contracts/contract/contract.test.ts:149,414,418` | TS2412 (`held.contract = undefined` em propriedade opcional) e 2× TS18048 (`table` possivelmente undefined após desestruturação de Set). | `{ contract?: object \| undefined }`; `[...tables][0]!` com o porquê (tamanho 1 assertado na linha acima — invariante decidido, `!` permitido pelo chord-v2). | corrigido |
| `U07-CH02-006` | low | `src/contracts/contract/contract.ts:396`, `test/bench/heap/list-heap.ts:2` | Fragmentos de caminho obsoletos: `host/admission.ts` (virou diretório; `grantedSet` está em `host/admission/admission.ts:654`) e `test/bench/slice-14.ts` (arquivo inexistente; seu sucessor é o bench de aceitação do slice 14, `test/bench/store/person-screens.ts`). | Referências atualizadas. | corrigido |

Suspeitos investigados e falsificados:

1. **`addressOfKey` com inteiro enorme** (`host-kind.ts:112`): `Number(part)` perderia precisão numa chave adulterada.
   Falsificado como defeito prático: a chave é produzida por `joinKey` a partir de inteiros seguros (verificado em
   `keyOfAddress`, que exige `Number.isSafeInteger`); uma chave adulterada simplesmente não representa endereço válido
   e os params são rechecados onde o endereço é roteado (`checkAddress`, invalid/host_address — coberto por
   `host-kind.test.ts`).
2. **`byEq(null)`** (`cache-forms.ts:74`): `typeof null === "object"` trata `null` como objeto de opções. Falsificado
   como defeito prático: os tipos não admitem `null`, e o resultado é validado a jusante (`checkForm` recusa zero
   colunas em `cachedFacts`); junk in, erro na fronteira de declaração a jusante.
3. **`Object.prototype` em snapshots**: `sortedCopy`/`Object.fromEntries` criam propriedades próprias seguras
   (`Object.fromEntries` não passa pelo setter de `__proto__`); `ownEntries` lê só chaves próprias. Sem caminho de
   poluição.
4. **Cache `grantedMembers`**: tem teste GC completo com `FinalizationRegistry` stubado (`contract.test.ts`, "granted
   members of combinations nothing grants any more") — verde.

## TDD

Nenhum bug de runtime novo nos caminhos próprios exigiu ciclo red-green: `U07-CH02-001` é type-level (verificado pelo
tsc), `U07-CH02-002` é um caminho defensivo numa função sem harness de teste no escopo (os testes de browser do web
são de `test/node/web`, outra lane; a correção é de uma linha e conservadora — `undefined` é o valor de "não sei",
idêntico ao offline). As correções de tipagem estrita são verificadas pelo próprio `tsc` estrito (antes: 27 erros nos
caminhos; depois: 0).

## Estrutura

- Antes: 0 violações nos caminhos próprios (máx. 635 linhas em `evolve.ts`, máx. 791 em `test/bench/store/cache.ts`;
  diretórios dentro do limite de 7 arquivos diretos).
- Depois: 0 violações (`structure.py` + `structure-summary.py` filtrados aos caminhos próprios imprimem nada).

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

- Antes: 27 erros nos caminhos próprios sob `--noUncheckedIndexedAccess --exactOptionalPropertyTypes
  --noImplicitOverride --noFallthroughCasesInSwitch` (16 `evolve.ts`, 8 benches, 3 `contract.test.ts`); mais os 5 de
  `test/host/members/members.test.ts` dependentes do ripple R1.
- Depois: **0** nos caminhos próprios e **0** em `members.test.ts` (R1 confirmado). Total do repositório: 2574 →
  2547 (−27 exatos: nenhum erro novo fora dos caminhos — a lane ignora os erros em curso de outras lanes).
- Escolhas por tipo (ADR-0037): `TickDeclaration.gives` alargado (caso 1: único leitor de runtime trata undefined
  como ausente); `MembersShape.{keyed,events,queries,ordered,cached}` alargados (caso 1: 100% dos leitores embrulham
  em `NonNullable`); `HostOptions` **não** alargado (outra lane) — spread condicional nas chamadas.
- tsc simples (sem flags): exit 0, zero erros no repositório inteiro.

## Testes

- `test/contracts` (orquestrador roda a mesma suíte): **15 arquivos, 301 testes, todos verdes** (1,9 s).
- `test/host/members/members.test.ts` (confirmação do R1): **12/12 verdes**.
- Benches: type-check apenas (são scripts manuais, não `.test.ts`) — cobertos pelo tsc simples e estrito acima.
- Cobertura: as mudanças em `src/contracts` são exclusivamente type-level (`declare.ts`, `history.ts` — zero diff de
  runtime); `src/web/page.ts` é exercida só em browser (`test/node/web`, outra lane). "not measured" para `page.ts`
  por falta de harness no escopo; as demais não alteram bytecode.
- Baseline "before": a suíte não foi rodada antes das edições (regra do dono — o baseline são os números de
  `progresso.md`); nenhum teste foi adicionado ou removido, nenhuma asserção enfraquecida.

## Achados herdados

| id | marca no plano | veredito | evidência |
|----|---------------|----------|-----------|
| `S04R2-2` | ADIADO | ainda presente, decisão do dono pendente | `map()` em `constructors.ts:142` segue com `patternProperties: { "^.*$": ... }` (não casa terminadores de linha). `progresso.md` lista S04R2-2 como decisão pendente do dono (toda correção muda fingerprints); não é da lane. |
| `S04G3R0T-001` | FIXED `9a0f2de87` | corrigido de fato | `#requireLocal` em `evolve.ts:605` recusa keyed em remote; teste "refuses keyed, addKeyed and removeKeyed on a remote contract at runtime (S04G3R0T-001)" em `evolve.test.ts`, verde na suíte. |
| `S04R4-1` | FIXED `9a0f2de87` | corrigido de fato | `page.ts:116-128`: `stopTelemetry()` antes de `client.stop(context)`; `sendEvery` devolve stop idempotente que limpa intervalo, listener e sender. |
| `T04R17-2` | FIXED `9a0f2de87` | corrigido de fato | `test/bench/remote/events.ts` mede heap **alocado** por step (cabeçalho e corpo), não crescimento líquido. |

## Ripples fora do escopo

1. `packages/chord/CHANGELOG.md` — seguindo o precedente da CH09 (arquivo único disputado por todas as lanes do
   chord), texto proposto para `## [Unreleased]` / `### Fixed`:
   `A page reading the server's base bundle hash validates it is a string before comparing; a malformed answer reads as unreachable instead of risking a reload loop. Contracts' type-level declarations accept the optional sections explicitly undefined under exactOptionalPropertyTypes.`

## Candidatos a teste de propriedade

`fast-check` não resolve a partir de `packages/chord` (dependência a adicionar pelo orquestrador). Candidatos:

1. `joinKey`/`splitKey`/`addressOfKey` (`params.ts`, `host-kind.ts`): round-trip de listas de partes arbitrárias
   (injetividade: duas listas distintas nunca produzem uma chave).
2. `snapshotSchema` normal form (`schema/snapshot.ts`): idempotência e independência da ordem das chaves para
   esquemas arbitrários do vocabulário.
3. `whereNormal`/`formNormal` (`cache-forms.ts`): mesma normalização para entradas permutadas.

## O que não foi feito e por quê

- **Leitura linha a linha exaustiva de ~6 dos 27 arquivos de bench** (`store/person-screens.ts` 730,
  `surfaces/surfaces.ts` 461, `sync/sync-worker.ts` 451, caudas de `queries/query-facade.ts`, `state/derives.ts`,
  `remote/{shared-holds,telemetry,links,relay}.ts`): o orçamento da lane foi consumido pela revisão profunda da fonte
  (5 000 linhas, onde está o risco) e dos testes de contracts. Esses arquivos são harnesses de benchmark manuais
  (fora de CI, type-check apenas), todos do mesmo molde verificado nos ~20 lidos na íntegra; todos passaram pela
  varredura de red flags (`any`, casts injustificados, catch vazios, `eval`, processos, TODOs — nada encontrado) e
  pelos cabeçalhos/estrutura. Risco residual: baixo (código de medição, sem superfície de produção).
- Nenhum teste novo adicionado: as correções são type-level ou defensivas de uma linha; nenhum comportamento de
  runtime dos caminhos próprios mudou.
