# Chord: divisões de arquivos de teste feitas pelo orquestrador

Arquivos de teste acima de 800 linhas divididos por mecanismo enquanto as lanes de chord estavam paradas pela cota
(2026-12-02 à noite). Cada lane da fase 2 (partição em `07e-chord-fase2-particao.md`) parte daqui: a divisão já está
feita, a revisão linha a linha dos testes continua sendo dela. As divisões de CH08 (`test/host/host.test.ts`) e CH10
(`object.test.ts`, `attempt.test.ts`) estão nos relatórios `07f-chord-ch08.md` e `07f-chord-ch10.md`.

## Ferramentas

No diretório de estado do épico (`bin/`), fora do repositório:

- `test-outline.sh FILE`: fim do bloco de imports e cada instrução de coluna 0 (para escolher os cortes).
- `unwrap-describe.py FILE LINE`: um `describe` de coluna 0 que só contém `describe`s internos vira um `describe` de
  coluna 0 por interno, todos com o título original; os nomes completos dos testes não mudam. Recusa se no nível 1
  houver gancho ou declaração, e confere que as linhas não vazias são exatamente as do original.
- `split-test-file.py CONFIG.json`: corta nas fronteiras de coluna 0 (`describe`, e chamadas de grupo configuradas como
  `forEachCodec`); faixas não contíguas podem ir para o mesmo arquivo, na ordem de origem; declarações usadas por mais
  de um arquivo e as fixtures antes do primeiro `describe` vão para um módulo de apoio com `export`; cada arquivo
  recebe só os imports que usa, com os specifiers relativos rebaseados. Recusa instrução de coluna 0 que não seja
  declaração ou grupo (`beforeEach`, `vi.mock`) e `let` compartilhado (não pode ser reatribuído por import).
- `split-test-finish.sh`: grava, formata, tira imports que só comentários citavam, e prova a divisão: multiconjunto
  das linhas de código de HEAD contra as partes, e os nomes de teste.

Nada roda (regra do dono); as suites rodam na verificação final.

## Divisões

### CH18 `test/remote/consumer/remote-object.test.ts` (2108 linhas) -> `remote-object/`

O último grupo (`references sharing one wire hold`, 1113 linhas) foi desembrulhado em 11 `describe`s com o mesmo
título antes do corte.

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `remote-object-test-support.ts` | 123 | `Counter`, `Shifting`/`shifting`, `Panel`, `WIDE`, `NARROW`, `bindPanel`, `setX`, `opened`, `taken` |
| `holds.test.ts` | 400 | hold pelo link pai, membros aposentados, snapshot, falhas transitórias, GC, `self.get` |
| `drops.test.ts` | 430 | re-holds depois de queda, get na queda, dependente ativando, GC na queda |
| `spans.test.ts` | 73 | spans do consumidor |
| `shared-hold-state.test.ts` | 599 | compartilhamento, mudanças de estado, `too_large`, membros vistos, diferenças aceitas |
| `shared-hold-events.test.ts` | 607 | eventos, cancelamento, admissão, custo, telemetria, GC |

Prova: 73 `it(` antes e depois, mesmos nomes; linhas de código: 0 faltando, 20 a mais (os 10 títulos e 10 fechamentos
dos `describe`s desembrulhados).

### CH09 `test/host/members/adapted.test.ts` (1644 linhas) -> `adapted/`

O comentário de abertura do original (o que são membros adaptados) passa a abrir o módulo de apoio.

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `adapted-test-support.ts` | 91 | `NotesV1`, `NotesV2`, `Items`, `Notes`, `serveV2` |
| `older-consumers.test.ts` | 228 | consumidor antigo: leituras, vida, mapeamento por instância e por membro |
| `reload-topology.test.ts` | 370 | reload: topologia do provedor, quadro coerente, remoção, membros com chave |
| `reload-versions.test.ts` | 364 | reload: chaves e fontes de versão antiga, recusa, rollback, leituras com tipo removido ou estacionado |
| `reload-last-values.test.ts` | 484 | reload: últimos valores de uma referência em remoção, recusa, release e reinício estacionado |
| `events.test.ts` | 141 | eventos de um consumidor antigo |

Prova: 44 `it(` antes e depois, mesmos nomes; linhas de código: 0 faltando, 1 a mais (o separador `//` depois do
comentário de abertura).

### CH03 `test/delta/tracker/tracker.test.ts` (1617 linhas) -> `tracker/`

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `tracker-test-support.ts` | 44 | `clone`, `replay`, `expectAliasFree`, `settle` |
| `lifecycle-and-competition.test.ts` | 426 | ciclo de vida da sobreposição transacional, mudanças concorrentes |
| `policy-view.test.ts` | 339 | visão de política |
| `placements.test.ts` | 248 | posicionamentos por valor |
| `piece-arrays.test.ts` | 414 | arrays de peças |
| `randomized-scaling-and-cloning.test.ts` | 176 | transações aleatórias, escala da emissão, segurança da clonagem |

Prova: 74 `it(` antes e depois, mesmos nomes; linhas de código idênticas (0 faltando, 0 a mais).

### CH12 `test/jobs/job.test.ts` (1499 linhas) -> `job/`

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `job-test-support.ts` | 98 | documentos, jobs, contratos, `declared`, `append`, `gated`, `jobReports` |
| `start.test.ts` | 327 | início, `self.job` |
| `run.test.ts` | 271 | execução |
| `finish-and-running.test.ts` | 298 | término, job rodando |
| `keep-alive-and-object-end.test.ts` | 305 | keep-alive, job no fim do objeto |
| `gc-and-spans.test.ts` | 228 | GC, spans de fase (com a asserção de tipo de `Outcome` de nível de módulo) |

Achado na divisão:

| id | severidade | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U07-CH12-T01 | baixa | test/jobs/job.test.ts:1393 | `void (null as unknown as Context);`: `type Context` só era importado para esta linha (`rg '\bContext\b'`: linhas 8 e 1393), um cast que mantém vivo um import morto (regra chord-v2: cast só para invariante que o TS não expressa) | linha e import removidos | corrigido (sem comportamento; checado na verificação final) |

Prova: 57 `it(` antes e depois, mesmos nomes; linhas de código: só faltam a linha do achado e duas linhas que o Biome
quebrou depois do `export` (`Log`, `Item`), e sobra o separador `//`.

### CH19 `test/remote/provider/provider.test.ts` (1605 linhas) -> `provider/`

A desestruturação de coluna 0 `const { add, fail, wait } = EDITOR.methods …` vai para o apoio como
`export const { add, fail, wait }`; cada parte importa só os nomes que usa.

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `provider-test-support.ts` | 87 | `hold`, `call`, `Kept`, `READER`, `add`/`fail`/`wait`, `notesServer`, `Halves`, `HALVES` |
| `holds-calls-and-races.test.ts` | 495 | holds e chamadas chegando, ids, uma mensagem por commit, corridas, tipos locais pelo link |
| `windows-and-origins.test.ts` | 481 | janela de chamadas, resposta depois do estado, origens, GC da janela, limite de chamadas |
| `limits-telemetry-and-old-work.test.ts` | 312 | limites por parte, telemetria, trabalho velho de outro host |
| `events.test.ts` | 310 | eventos no provedor |

Prova: 68 `it(` antes e depois, mesmos nomes; linhas de código idênticas.

### CH11 `test/host/admission/admission.test.ts` (1416 linhas) -> `admission/`

O original tinha efeito de módulo: `ChordObject.prototype.attempt` trocado por uma versão que anota o rótulo em
`started`. Ele vai para o módulo de apoio, que toda parte importa; o vitest dá a cada arquivo de teste sua instância
do módulo, então cada parte tem seu `started`. A única asserção sobre `started` (linha 651 do original) filtra
`test.share(kept)`, que só o próprio teste cria (`rg kept`: linhas 601-651): a divisão não muda o que ela vê. O método
original guardado (`attempt`) fica local ao apoio, sem `export`.

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `admission-test-support.ts` | 308 | contratos, facets, observadores, o patch de `attempt` |
| `decisions.test.ts` | 244 | negar e depois permitir, tabela de watch, o que uma negação remove |
| `lifecycle.test.ts` | 279 | objeto admitido falho, pedidos de uma admissão, presença, linger, `parked_long`, retry |
| `declarations-and-links.test.ts` | 263 | erros de declaração, admissão pelo link |
| `reload.test.ts` | 286 | reload da fonte de uma admissão e do tipo admitido |
| `queries-and-commits.test.ts` | 149 | admissão lendo consulta nomeada, commit em voo no corte |

Prova: 43 `it(` antes e depois, mesmos nomes; linhas de código: só as duas assinaturas que o Biome quebrou depois do
`export` (`accessFacet`, `served`) e o separador `//`.

### CH09 `test/host/routines/routines.test.ts` (1230 linhas) -> `routines/`

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `routines-test-support.ts` | 127 | documento, contratos, `store`, `bump`, `settled`, `reports`, fontes |
| `on.test.ts` | 788 | rotinas `on` (um único `describe` de 753 linhas; cabe no limite) |
| `on-live-end-and-spans.test.ts` | 355 | rotinas `onLive`, rotinas no fim, spans |

Prova: 43 `it(` antes e depois, mesmos nomes; linhas de código: só o separador `//`.

### CH18 `test/remote/consumer/consumer.test.ts` (1184 linhas) -> `consumer/`

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `consumer-test-support.ts` | 7 | `remoteObjects` |
| `references-and-protocol.test.ts` | 427 | referências pelo link, corridas, erros de protocolo, formato do hold, custo, GC, estado, `$bytes` |
| `windows-and-limits.test.ts` | 340 | janela de chamadas, limites por parte |
| `old-work.test.ts` | 154 | trabalho velho entre hosts |
| `events-and-cancellation.test.ts` | 305 | eventos, cancelamento das chamadas de uma referência num hold compartilhado |

Prova: 45 `it(` antes e depois, mesmos nomes; linhas de código idênticas.

### CH12 `test/jobs/persistence/persisted.test.ts` (1144 linhas) -> `persisted/`

O `let directory` e o `afterEach` que apaga o diretório temporário vão para o apoio: só `storeFile` (também no apoio)
e o gancho atribuem `directory`, que fica privado. O gancho registra no suíte do arquivo de teste que importa o apoio
(o vitest avalia os imports de um arquivo durante a coleta dele); a suíte da verificação final confirma.
Suspeito anotado para a lane CH12: `storeFile` chamado duas vezes num teste sobrescreve `directory` e o primeiro
diretório temporário não é apagado.

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `persisted-test-support.ts` | 184 | jobs, documentos, arquivo de store temporário e seu gancho, leitores |
| `records-and-restarts.test.ts` | 143 | registros, quedas e reinícios, trace |
| `versions.test.ts` | 132 | versões: estado incompatível, sem estado, resolvidas por reload |
| `seals-and-loading.test.ts` | 327 | selo na reserva, parada limpa e escritor de close, invocações depois do selo, carga |
| `finish-abort-and-pinning.test.ts` | 142 | falhas de término, abortos e corridas, pinning |
| `deferred-state-and-gc.test.ts` | 273 | estado adiado, GC |

Prova: 34 `it(` antes e depois, mesmos nomes; linhas de código: só o separador `//`.

### CH13 `test/node/app/app.test.ts` (1086 linhas) -> `app/`

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `app-test-support.ts` | 84 | `ada`, `Echo`, `MetaStore`, `META_PLUGIN`, `runStart` |
| `lifecycle-and-workers.test.ts` | 273 | início e fechamento, workers, mudanças aplicadas em sequência |
| `base-code.test.ts` | 466 | código base, bases construídas depois do listen |
| `installs-and-transfer.test.ts` | 293 | installs, export e import por endereço |

Prova: 28 `it(` antes e depois, mesmos nomes; linhas de código: só o separador `//`.

### CH08 `test/host/queries/named-query.test.ts` (861 linhas) -> `named-query/`

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `named-query-test-support.ts` | 163 | tabelas, contratos, `serveSessions`, `serveClub`, `publisher`, `hosted` |
| `joins-projection-and-staging.test.ts` | 275 | consulta nomeada com join, checagem do membro, projeção do mapeamento, staging |
| `reloads.test.ts` | 474 | conjunto de colunas nos reloads do publicador, bindings, reinício do provedor sob leitores |

Prova: 18 `it(` antes e depois, mesmos nomes; linhas de código: só a assinatura de `serveSessions` quebrada pelo
Biome e o separador `//`. Com isso a CH08 fica só com `src/host/host.ts` (2042) acima do limite.

Os comentários "while this file runs" dos observadores levados para módulos de apoio (`decisions`, `objects`,
`started`, `remoteObjects`, `attempted`) passam a dizer "the importing test file", o que eles são agora.

### CH19 `test/remote/provider/hold.test.ts` (2197 linhas) e `relay.test.ts` (1404) -> `hold/`, `relay/`

Cada um tinha um `vi.mock` de módulo inteiro com estado `vi.hoisted` (`encoders` em hold, `parses` em relay), lido
por um único teste. Antes do corte, `move-lines.py` levou o mock, o estado e o comentário para logo acima do grupo
desse teste (o vitest iça os dois, a posição no arquivo não muda nada); a parte que tem o teste fica com o mock, e as
outras não precisam dele (o mock só registra, e devolve o módulo original). O caminho dentro de `vi.mock("...")` foi
rebaseado um nível acima (`../../../../src/...`); sem isso o mock apontaria para `test/src/...`, que não existe, e as
sondas parariam de registrar sem erro.

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `hold/hold-test-support.ts` | 176 | documentos, contratos, ajudantes de fio, servidores |
| `hold/parts-failures-and-gc.test.ts` | 275 | partes de um hold, membros falhos, falhas transitórias, GC (com a sonda de encoders) |
| `hold/notices-and-reconnects.test.ts` | 253 | avisos de objeto falho, holds sem alvo ainda, consumidor reconectando |
| `hold/retirements-and-retries.test.ts` | 312 | membros aposentados, falhas com a janela cheia, orçamento de saltos |
| `hold/reloads.test.ts` | 601 | holds em um ou mais reloads, depois de falha viva, mapeamento que falha |
| `hold/calls-during-restarts.test.ts` | 687 | chamadas enquanto um reinício espera, chamadas em voo num unbind `loading` |
| `relay/relay-test-support.ts` | 160 | relays, abas, leitores do fio, ajudantes de notas posicionadas |
| `relay/calls-windows-and-drops.test.ts` | 743 | ids e origens, partes, janelas, respostas, quedas, releases, GC (com a sonda de parse) |
| `relay/buffers-codecs-and-limits.test.ts` | 238 | buffers recebidos, codecs mistos, limites e compressão |
| `relay/events-and-real-hosts.test.ts` | 337 | eventos pelo relay e entre hosts reais, chamadas na janela finita de um worker real |

Prova: hold 54 `it(` e relay 46 antes e depois, mesmos nomes; linhas de código: só o caminho rebaseado do `vi.mock`.

### Achado da revisão das divisões: caminho relativo em `new URL(..., import.meta.url)`

`runStart` (de `app.test.ts`, agora em `app/app-test-support.ts`) monta `new URL("../../../src/...", import.meta.url)`;
um nível abaixo isso apontava para `test/src/...`. Corrigido para `../../../../src/...`. O script de divisão agora
rebaseia caminhos relativos em `vi.mock`/`vi.doMock`/`vi.unmock`, `import(...)` e `new URL(..., import.meta.url)` quando
o alvo existe no repositório (as strings `import("./x.mjs")` de código gerado para apps temporários ficam como estão),
e recusa `import.meta.dirname`/`filename` e `__dirname`. Varredura dos 149 arquivos de teste novos por esses padrões:
nenhum outro caso.

### CH20 `test/store/store.test.ts` (1225 linhas) -> `store/`

Três testes repetiam as duas linhas que criam o diretório temporário e o caminho do arquivo (`directory = await
mkdtemp(...)`, `const path = join(directory, "store.sqlite")`). Viraram `storePath()`, ao lado do `afterEach` que apaga o
diretório; `directory` fica privado ao apoio. Mesmo suspeito anotado em `persisted`: `storePath()` chamado duas vezes
num teste deixaria o primeiro diretório sem apagar (para a lane CH20).

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `store-test-support.ts` | 64 | endereço, base, tabela, `memoryStore`, `recording`, `created`, escrita quebrada, `storePath` com limpeza |
| `lifecycle-and-commits.test.ts` | 429 | abertura, passo de commit, recusas e resultados desconhecidos, alocador de ids, um host por store, close, settled, onCommitted |
| `commit-series.test.ts` | 249 | série de commits |
| `group-commit.test.ts` | 525 | group commit |

Prova: 50 `it(` antes e depois, mesmos nomes; linhas de código: só a troca das três cópias por `storePath()`.

O script de divisão passou a recusar um segmento que não comece numa linha de coluna 0 que abre bloco (um número de
linha errado na configuração desta divisão foi pego assim). As divisões anteriores não têm esse erro: um corte no meio
de um bloco deixa chaves desbalanceadas, que o Biome acusa como erro de parse, e todas passaram limpas no Biome.

### Lote de 2026-12-03: watch, http, sync, workers, keyed-slot, plugins, record

Mesmas ferramentas e provas; testes e nomes iguais antes e depois em cada um. Diferenças de linhas de código: só
separadores `//`, assinaturas que o Biome quebrou depois do `export` e caminhos rebaseados.

| Original (linhas) | Diretório | `it(` | Partes (linhas) |
| --- | --- | ---: | --- |
| `watch.test.ts` (1118) | `watch/` | 46 | calls-ends-and-references 342; delivery-and-overflow 222; native-watch 181; retirement-and-failures 332; apoio 96 |
| `node/http/http.test.ts` (1046) | `http/` | 36 | answers-gc-and-spans 246; cancellation 291; apoio 36; routes-and-reloads 211; startup-and-principals 287 |
| `sync/sync.test.ts` (1020) | `sync/` | 30 | batches-history-and-sessions 520; bodies-memory-hosts-and-flush 331; apoio 244 |
| `node/workers/workers.test.ts` (986) | `workers/` | 42 | lifecycle 414; rollout-exit-and-fixes 484; apoio 107 |
| `documents/keyed/keyed-slot.test.ts` (863) | `keyed-slot/` | 28 | cold-loads-and-eviction 515; apoio 82; reads-keys-and-watches 283 |
| `node/plugins/plugins.test.ts` (861) | `plugins/` | 26 | installs-and-end-to-end 479; apoio 66; startup-reload-and-rollout 332 |
| `registries/record.test.ts` (818) | `record/` | 27 | contributions-and-reloads 491; apoio 37; table-and-compose 293 |

### CH17 `test/support/fixtures.ts` (1288 linhas) -> cinco módulos de apoio

Não é arquivo de teste: é o apoio de todos os testes do pacote. `split-module.py` (configuração por atribuição explícita
de cada nome a um módulo; recusa nome sem dono e ciclo de import entre os módulos novos) dividiu por domínio, e o
original virou barril temporário de reexportação que `repoint-barrel-imports.py` dissolveu nos 198 importadores; o
barril foi apagado. A primeira atribuição tinha um ciclo (`links` <-> `test-contracts`): os tipos de notas, que o próprio
comentário chama de "o tipo remoto dos testes de link", foram para `links.ts`; `failures` (leitor de erros reportados)
para `observation.ts`.

| Módulo | Linhas | Conteúdo |
| --- | ---: | --- |
| `observation.ts` | 175 | contadores, GC (`expectCollected`, `settledHeap`), quadros de watch, timers falsos, rejeições, esperas, `instancesOf`, `failures` |
| `stores.ts` | 208 | stores em memória, banco com falhas, tabelas, tabelas de arquivo |
| `hosts.ts` | 148 | hosts carregados, objetos reiniciáveis, principais e tipos de host dos testes |
| `links.ts` | 581 | hosts ligados, pares crus, codecs, índices de fio, relays, workers crus, os tipos de notas |
| `test-contracts.ts` | 216 | tipos de partida, ticker e mesa e as facets que os servem |

Prova: multiconjunto das linhas de código do original igual ao dos cinco módulos (0 faltando, 0 a mais); os 80
símbolos exportados continuam com os mesmos nomes; todos os specifiers `support/*.ts` resolvem; Biome limpo nos 203
arquivos tocados.

### CH03 `test/delta/benchmark/conversation-view-benchmark.worker.ts` (1147 linhas) -> `conversation-view/`

É um script (o worker de um benchmark): estado de módulo lido de `process.argv` e `let`s mutáveis, instruções no nível
do módulo e um relatório final. `split-module.py` no modo em que a fonte continua módulo (sem barril) levou para
`conversation-view-model.ts` só declarações que não leem estado do worker: tipos, constantes, construtores puros e
`planCommit`, que lia só `scenario` (constante do argv) e passou a recebê-lo como parâmetro `scenarioName` (mesma
chamada única, mesmo valor). O script recusa mover declaração que leve junto uma instrução executada antes dela (pegou
`samplePeak();` antes de `replayWatch`, que ficou no worker) e mantém no worker o que vem depois da última declaração
(o relatório `console.log(JSON.stringify(...))`: a primeira versão do script o perdia, e a comparação de linhas acusou
52 faltando antes de qualquer commit). Os três arquivos foram para `benchmark/conversation-view/` (o diretório passaria
de 7 arquivos), pelo `apply-move-map.py`, que reescreveu os `../` e a URL da raiz do repositório no executor.

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `conversation-view/conversation-view-benchmark.ts` | 337 | o executor (inalterado salvo a URL da raiz) |
| `conversation-view/conversation-view-benchmark.worker.ts` | 699 | o worker: argv, estado, fases, relatório |
| `conversation-view/conversation-view-model.ts` | 572 | tipos dos documentos e do transcript, cenários, construtores puros, `planCommit` |

Prova: linhas de código iguais às do original, salvo as três do parâmetro de `planCommit`; Biome limpo.
