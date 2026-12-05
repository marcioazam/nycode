# Revisão fase 2 do Chord: célula CH08 (host)

Lane CH08 do épico de revisão. Caminhos próprios: `packages/chord/src/host/*`, `packages/chord/src/host/queries/**`,
`packages/chord/test/host/*`, `packages/chord/test/host/queries/**`. HEAD de partida: `0ed4c70f8`. Prefixo dos achados:
`U07-CH08`. Mapas de movimentação: `layout-maps/CH08-<lote>.tsv`.

## Inventário

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| packages/chord/src/host/README.md | 707 | sim | |
| packages/chord/src/host/facet.ts | 159 | sim | |
| packages/chord/src/host/host-data.ts | 295 | sim | |
| packages/chord/src/host/host.ts | 2042 → 791 | sim | U07-CH08-001 |
| packages/chord/src/host/host-types.ts | 413 (novo) | sim | |
| packages/chord/src/host/hosting/publication.ts | 240 (novo) | sim | |
| packages/chord/src/host/hosting/reload.ts | 431 (novo) | sim | |
| packages/chord/src/host/hosting/placement.ts | 356 (novo) | sim | |
| packages/chord/src/host/hosting/shared-remotes.ts | 101 (novo) | sim | |
| packages/chord/src/host/hosting/revoke.ts | 59 (novo) | sim | |
| packages/chord/src/host/index.ts | 46 | sim | |
| packages/chord/src/host/internal.ts | 23 | sim | |
| packages/chord/src/host/uuid.ts | 38 | sim | |
| packages/chord/src/host/queries/list.ts | 164 | sim | |
| packages/chord/src/host/queries/named-query.ts | 235 | sim | |
| packages/chord/src/host/queries/query-reader.ts | 223 | sim | |
| packages/chord/src/host/queries/read-declarations.ts | 206 | sim | |
| packages/chord/src/host/queries/tiling.ts | 318 | sim | |
| packages/chord/test/host/facet.test.ts | 99 | sim | |
| packages/chord/test/host/host-data.test.ts | 574 | sim | |
| packages/chord/test/host/host/*.test.ts (5 testes + `host-test-support.ts`, dividido pelo orquestrador) | 2123 | sim | |
| packages/chord/test/host/hosting/reload.test.ts | 70 (novo) | sim | U07-CH10-002 |
| packages/chord/test/host/queries/list.test.ts | 567 | sim | |
| packages/chord/test/host/queries/named-query/* (3 arquivos, dividido pelo orquestrador) | 906 | sim | |
| packages/chord/test/host/queries/query-reader.test.ts | 645 | sim | |
| packages/chord/test/host/queries/read-declarations.test.ts | 73 | sim | |
| packages/chord/test/host/queries/tiling.test.ts | 773 | sim | |

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U07-CH08-001 | média | src/host/host.ts:1258 (`#dataSite`) | Sem `#assertOpen()`: depois de `host.close` (que faz `store.detach()`), `deleteHostData`/`importHostData`/`exportHostData` ainda rodavam contra o store, que pode já servir outro host; a escrita passava sem o `HostDataGate` e sem a adoção pelos objetos vivos do outro host (dados vivos dele ficariam velhos). Teste vermelho: `deleteHostData` resolveu ("expected a rejection"). | `this.#assertOpen()` em `#dataSite` (as três operações recusam `released/closed`, como get/hold/root/reload); docs da interface `Host` atualizadas. Teste: host-data.test.ts "a closed host refuses every host data call…". | corrigido |
| U07-CH08-002 | baixa | src/host/host-data.ts:244 | `{ kind: "unchanged" } as ChangedDocument`: cast onde a anotação de retorno basta (regra chord-v2: cast só para invariante que o TS não expressa). | `.map((slot): SlotRead => …)`, sem cast. | corrigido |
| U07-CH10-002 | baixa | src/host/hosting/reload.ts `#startFate` (antes host.ts ~1033) | (achado da CH10, correção neste arquivo) Código de plugin rodado por um destino anterior de `#startFates` (listener de aborto de rotina em `old.stopRoutines()` na reinicialização) solta a última referência de um objeto de destino posterior: ele chega a `ChordObject.reload` já `ended`; `#restart` lê `state.attempt` de um estado terminado e `old.beginDrain()` lança `TypeError` depois do commit, deixando os destinos restantes sem iniciar e o reload rejeitado | `#startFate` devolve `{ object: label, kind: "ended" }` quando `object.state.kind === "ended"`. O formato já é o do ramo `end` (`StartedFate`), que `#report` trata; `startSuccessor` de um objeto terminado é no-op (`#seal` zera `#startSuccessor`) | corrigido |

## Suspeitos (todos falsificados)

- S1 `host.ts` `ending`: `Promise.all([previous, teardown])` rejeitado deixaria rejeição sem tratamento. Falsificado: o teardown é `#reported(...)` de `object.ts`, cujos passos (`attempt.close` devolve falhas como valor, `documents.settled` via `line.acquire`, `Store.settled` "never rejects") não rejeitam; defesa contra o próprio módulo é vedada pelas regras chord-v2.
- S2 `host.ts` `#storageFailed` dentro de um batch: falsificado; `Store.#fail` só roda depois de `await` na fila do store (store.ts 468-756, 948), nunca de forma síncrona dentro de `batch.commit`.
- S3 `host.ts` `routeLink` depois do `close` criaria intervalo de heartbeat órfão: falsificado; `Route` checa `host.closing` antes de `routeLink` (route.ts 210, 237, 270, 277).
- S4 `named-query.ts` `ownQueries({})` aceitaria um objeto vazio: falsificado; só `checkQueries` (members.ts 100) chama, e só para um membro que o contrato declara `queries`.
- S6 `host.ts` reload em corrida com `close` ficaria pendurado (`#report` esperando `attempt.checked`): falsificado; a sonda pendurava em `host.load` porque `Dep` com params vazios é objeto de vida do host e `load` espera a primeira abertura dele (barreira de início, por desenho). Com `Dep` parametrizado, o reload resolve e o close fecha. Outras sondas que passaram: intervalo de heartbeat limpo no close; `revoke` depois do close não lança; `#report` só vê abortos (`attempt.checked` nunca rejeita); em `untilUsable` e `registry()` o close aborta pelo listener de `#routing`. Sonda apagada.
- S5 `named-query.ts` `partnerReads` desconhecido só falharia no SQLite: falsificado; `joinedUse` (read-plan.ts 284-296) checa cada coluna de `partnerReads` contra o conjunto antes de montar o SQL, e o conjunto só existe depois do builder.

## Estrutura

`test/host/host.test.ts` (2067 linhas) dividido pelo orquestrador (2026-12-02 à noite, lane parada pela cota) com
`split-test-file.py` (configuração `/tmp/epic-split-host.json`) em `test/host/host/`, por mecanismo; faixas não
contíguas do original vão para o mesmo arquivo na ordem de origem:

| Arquivo | Linhas | `it(` | Conteúdo |
| --- | ---: | ---: | --- |
| `host/host-test-support.ts` | 27 | 0 | contratos `Info`, `Counter`, `Page`, `Svc`, `Core`, `noErrors`, `serveGated` |
| `host/load-and-startup.test.ts` | 483 | 16 | load, barreira de início, início entre hosts, load cujo setup lança |
| `host/get-and-close.test.ts` | 342 | 15 | get e seus prazos, close e sua ordem, getters, `host.registry` no close |
| `host/references.test.ts` | 510 | 25 | principais e destino de referências, checagens do provedor, aquisição, reconexão |
| `host/store-and-reload.test.ts` | 377 | 13 | store do host; reload: API, commit, leitores antigos, ordem entre hosts, aborto |
| `host/spans-and-bind.test.ts` | 412 | 15 | spans e seu principal; referências remotas dividindo um hold |

Prova sem rodar nada (regra do dono): 84 testes antes e depois, mesmos nomes; multiconjunto das linhas de código igual
(0 faltando, 0 a mais). `named-query.test.ts` também foi dividido pelo orquestrador (`queries/named-query/`).

## Diário

- 2026-12-02: relatório criado; contrato, brief, regras chord-v2 e linha CH08 da partição lidos. Próximo: baseline.
- 2026-12-02: baseline: 8 arquivos de teste, 208 testes, todos passam (15,5 s). tsc simples: 0 erros nos caminhos; tsc estrito: 0 erros nos caminhos. Estrutura: 3 linhas (`host.ts` 2042, `host.test.ts` 2067, `named-query.test.ts` 861). Nenhum teste dos caminhos inicia processo Node nem usa esbuild (rg `esbuild|child_process|spawn|fork(|execFile|dist/|Worker(`: vazio). Nenhuma chave de `exports` do package.json aponta para arquivo da célula (`src/index.ts` reexporta `./host/index.ts`).
- 2026-12-02: lidos em inteiro todos os fontes (host.ts, host-data.ts, facet.ts, index.ts, internal.ts, uuid.ts, queries/*, README.md). Suspeitos anotados em "Suspeitos em análise". Próximo: ler os testes.
- 2026-12-02: S6 (reload x close) falsificado por sonda; sonda `test/host/probe-ch08.test.ts` apagada.
- 2026-12-02: U07-CH08-001 corrigido test-first: vermelho `Error: expected a rejection` (deleteHostData depois do close resolveu); verde host-data.test.ts 19/19. U07-CH08-002 (cast) removido.
- 2026-12-03 (retomada): `host.ts` (2044) dividido por responsabilidade, sem rodar nada (regra do dono): `host-types.ts` (tipos públicos e interface `Host`, 413), `hosting/publication.ts` (conjunto servido: tipos, plugins, registries, publicação, espera do valor de um registry), `hosting/reload.ts` (um reload: staging, regra do fechamento, commit, destinos, relatório), `hosting/placement.ts` (objetos por identidade, endings, ligação das referências), `hosting/shared-remotes.ts` (um hold por chave de compartilhamento), `hosting/revoke.ts`. `host.ts` ficou com 791 linhas (casca: opções, links, ciclo de vida, API pública e delegações). `index.ts`/`internal.ts` repontados; `host.ts` reexporta `GetOptions`, `HostError`, `Position` para importadores de fora da célula (ripples). Falta: ler os testes da célula, relatório final.
- 2026-12-03 (continuação): U07-CH10-002 corrigido em `hosting/reload.ts` `#startFate` (devolve `{ object, kind: "ended" }` quando `object.state.kind === "ended"`; `StartedFate` e `#report` já aceitavam esse formato, `startSuccessor` de um objeto terminado é no-op porque `#seal` zera `#startSuccessor`). Teste novo `test/host/hosting/reload.test.ts` (nada rodado). Próximo: ler por inteiro os testes restantes da célula (host/host, queries) e fechar o relatório.
- 2026-12-03 (continuação): lidos por inteiro `test/host/host/{load-and-startup,get-and-close,references,spans-and-bind,store-and-reload}.test.ts` e `host-test-support.ts`: sem achados (nenhum `.only/.skip/any`, um `@ts-expect-error` com motivo). Próximo: `test/host/queries/**`.

## Estrutura: divisão de `host.ts` (2042 → 791)

Composição, não herança: os auxiliares (`RootScopes`, `Route`, `HostLink`, `ChordObject`) tomam o host como `AnyHost`,
que herdaria os membros públicos de uma classe derivada. Os membros novos de `ChordHost` são todos livres de `P`
(`destination`, `assertOpen`, `assertLoadCalled`, `closedError`, `forgetPresence`, `wake`, `startHostLifetime`); o
estado tipado por `P` fica só em `Publication<P>` e `HostReload<P>`, campos privados.

| Arquivo | Linhas | Responsabilidade |
| --- | ---: | --- |
| `host.ts` | 791 | raiz de composição, API pública, ciclo de vida, delegações (`#served`, `#placement`, `#reload`) |
| `host-types.ts` | 413 | tipos públicos e interface `Host` |
| `hosting/publication.ts` | 240 | tipos, plugins e registries publicados; publicação; espera do valor de um registry |
| `hosting/reload.ts` | 431 | um reload: staging, regra do fechamento, commit, destinos, relatório |
| `hosting/placement.ts` | 356 | objetos por identidade, endings, ligação das referências |
| `hosting/shared-remotes.ts` | 101 | um hold por chave de compartilhamento em cada path |
| `hosting/revoke.ts` | 59 | revogação (`pathHolders()` preguiçoso preserva a ordem original) |

`src/host/` tem 7 arquivos de código diretos (limite); `hosting/` tem 5. Nenhum arquivo da célula passa de 800 linhas.
`index.ts` exporta `createHost` de `host.ts` e os tipos de `host-types.ts` (superfície pública igual); `internal.ts`
exporta `AnyHost`, `ChordHost` de `host.ts` e `Serving` de `host-types.ts`. Original salvo em `/tmp/host.orig.ts`.
Nada foi compilado nem rodado (regra do dono): a divisão está **não verificada** por tsc e testes.

## TDD

| Achado | Teste | Vermelho esperado (sem a correção) | Verde |
| --- | --- | --- | --- |
| U07-CH08-001 | host-data.test.ts "a closed host refuses every host data call…" | `Error: expected a rejection` (deleteHostData depois do close resolvia) | 19/19 em host-data.test.ts (sessão de 2026-12-02, antes da divisão) |
| U07-CH10-002 | test/host/hosting/reload.test.ts "a fate on an object that ended while an earlier fate started › reports it ended and goes on with the reload" | `host.reload` rejeita com `TypeError: Cannot read properties of undefined (reading 'beginDrain')` (o `await host.reload(...)` do teste lança; sem a correção `#restart` lê `attempt` de um estado `ended`) | esperado: `report.objects` = `[restarted, ended]`, `starts` chega a 2, novo `get(Victim)` live (não rodado; orquestrador confirma verde e, com a correção revertida, o vermelho) |
| U07-CH08-002 | cast removido; coberto pelos testes existentes | n/a (refatoração) | n/a |

## Mapa de renomeações

Nenhuma: a divisão cria arquivos novos; nenhum arquivo existente mudou de caminho.

## Tipagem estrita

Não medida (regra do dono: sem tsc). Leitura: nenhum `!` novo, nenhum tipo opcional novo, nenhum `in` em união tipada.
Os quatro `as unknown as` de `host.ts` (`route` ×2, `activity`, `references`) já existiam, cada um com a invariante
comentada; mantidos.

## Testes

Não rodados (regra do dono). Todos os arquivos de teste da célula foram lidos por inteiro (`facet`, `host-data`, `host/*`, `queries/*`, `queries/named-query/*`, `hosting/reload`): sem `.only`, `.skip`, `as any`, `@ts-ignore` (um `@ts-expect-error` com motivo em get-and-close.test.ts:32), sem asserção fraca nem teste que afirme comportamento errado; sem achados novos. Uma linha em branco colocada entre dois `it` de joins-projection-and-staging.test.ts. Os 84 testes de host e os de queries cobrem a divisão de `host.ts` só indiretamente; o orquestrador deve rodá-los. Testes novos: 1 (`hosting/reload.test.ts`). Nenhum teste dos caminhos carrega `dist/`.

## Achados herdados (passo 12)

`grep 'packages/chord/src/host'` no plano de remediação de 2026-11-27: só `S04R2-1` (`route-admission.ts`), de outra
célula e já corrigido. Nenhuma linha para os arquivos desta célula.

## Ripples (fora dos caminhos próprios)

| caminho | antigo | novo | porquê |
| --- | --- | --- | --- |
| src/host/object/native.ts:8 | `import type { HostError } from "../host.ts"` | `from "../host-types.ts"` | `host.ts` só reexporta (comentário epic-integration) |
| src/host/object/attempt.ts:50 | idem `HostError` | idem | idem |
| src/host/routines/routines.ts:22 | `AnyHost, Position` de `../host.ts` | `Position` de `../host-types.ts` | idem |
| src/host/call-context/ctx.ts:16 | `AnyHost, GetOptions` de `../host.ts` | `GetOptions` de `../host-types.ts` | idem |
| packages/chord/docs/shared-holds/design.md:188 | "`host/host.ts` `bind`" | `host/hosting/placement.ts` | doc |

Imports de `AnyHost`/`ChordHost` de `host.ts` seguem válidos. Docs históricos (`docs/dependencies/book.md`,
`docs/slice-7b/book.md`, `docs/decisions.md`) citam `host.ts` como era; deixados.

## Linhas de CHANGELOG

Sugestão para CH01, `packages/chord/CHANGELOG.md` / Fixed: "Host data operations refuse a closed host." (já aplicada pelo orquestrador) e "A reload no longer throws when an object's fate starts after plugin code of an earlier fate released its last reference: it reports the object `ended`."

## Docs a corrigir

`packages/chord/docs/shared-holds/design.md:188` (ver Ripples).

## Candidatos a teste de propriedade

Nenhum.

## O que não foi feito

- Nada compilado nem rodado (tsc, vitest, estrutura): regra do dono.
- O teste de U07-CH10-002 depende de o `ctx.abortSignal` da rotina disparar o listener de forma síncrona dentro de `stopRoutines`; se disparar depois, o teste não reproduz a corrida (fica verde sem a correção) e deve ser reescrito pelo orquestrador ao observar o vermelho.
- Ripples acima ficam para a integração; até lá `host.ts` mantém o reexport.

## Integração pelo orquestrador (2026-12-03)

Os quatro importadores de `GetOptions`, `HostError` e `Position` foram apontados para `host-types.ts`
(`repoint-barrel-imports.py`) e o re-export temporário saiu de `host.ts` (o arquivo não é entrada pública do pacote).
`docs/shared-holds/design.md` aponta para `host/hosting/placement.ts`. A superfície pública de `src/index.ts` e
`src/host/index.ts` é a mesma de HEAD. Linha de CHANGELOG do chord aplicada.

## Fechamento da continuação (2026-12-03)

Achados da célula: U07-CH08-001 (média), -002 (baixa), U07-CH10-002 (baixa, corrigido aqui). Estrutura: `src/host/` 7 arquivos diretos, `hosting/` 5; `reload.ts` 434 linhas; nenhum teste da célula passa de 800 (maior: `references.test.ts` 504, `tiling.test.ts` 773). Tipagem estrita: não medida; o código novo não tem `!`, cast nem tipo opcional. Fragmentos de caminho: `rg` por `host.ts` nos caminhos da célula só acha imports válidos (`AnyHost`, `createHost`) e a referência `host.ts` de `host-types.ts:2`, correta. Nada rodado.
