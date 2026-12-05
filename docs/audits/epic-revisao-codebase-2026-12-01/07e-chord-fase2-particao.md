# packages/chord: fechamento da fase 1 e partição da fase 2

Escrito pelo orquestrador em 2026-12-02, depois do checkpoint 3 (`ab68d66dd`).

## Fechamento da fase 1 (layout)

As quatro lanes de layout do `chord` (`07a` host e store, `07b` node, `07c` domínio, `07d` testes e raiz) morreram na
queda da máquina de 2026-12-02 12:30. O que cada uma deixou:

| Lane | Relatório | Estado no disco |
|------|-----------|-----------------|
| L07A | `07a-chord-host-store-layout.md` | mapas `L07A-host.tsv` e `L07A-store.tsv` escritos e não aplicados; aplicados pelo orquestrador no checkpoint 3 |
| L07B | `07b-chord-node-layout.md` | `L07B-app`, `-http`, `-plugins` aplicados pela lane; `-reload` e `-surfaces-workers` aplicados pelo orquestrador |
| L07C | `07c-chord-domain-layout.md` | 10 mapas `L07C-*` aplicados pela lane (checkpoint 2) |
| L07D | `07d-chord-test-root-layout.md` | 3 mapas `L07D-*` aplicados pela lane (checkpoint 2) |

Verificação: depois de aplicar os mapas, `npm run check` saiu 0 (dentro de `scripts/harness/repo/pre-commit.sh`, antes
de `ab68d66dd`). Estrutura medida em 2026-12-02 (`structure.py`): nenhum diretório do `chord` com mais de 7 arquivos
de código; 41 arquivos acima de 800 linhas, que a fase 2 divide. Os relatórios `07a` a `07d` ficam como registro do
plano e dos mapas; as seções que as lanes não chegaram a escrever (testes finais, ripples) são cobertas aqui e nos
relatórios da fase 2.

Não verificado na fase 1: a suíte completa do `chord`. Ela precisa de `npm run build` (os testes que sobem processos
Node ou empacotam com esbuild carregam os pacotes do workspace de `dist/`), e nenhuma lane faz build. O orquestrador
faz o build num momento sem lanes; até lá, cada lane da fase 2 registra quais testes do seu caminho não rodam sem ele.

Ripples de caminho (docs, listas e configs que citam arquivos movidos) não vêm dos relatórios: o orquestrador
reescreve as menções a partir dos renames do git (`rewrite-path-mentions.py`).

## Partição da fase 2

Gerada por `~/.local/state/nycode-epic/bin/partition.py packages/chord --max 10000` e ajustada à mão em três pontos
(`delta` inteiro numa célula; `tui` junto de `node/tui`; os exemplos 35 a 58 e 76, de plugins, HTTP e workers, junto
de `node/workers`). Cada caminho lógico `X` vale para `packages/chord/src/X` e `packages/chord/test/X` (os testes
espelham a fonte); `X/**` é o diretório inteiro, `X/*` só os arquivos diretamente nele. 176 420 linhas, 886 arquivos,
19 células.

| Célula | Caminhos lógicos | Linhas | Arquivos acima de 800 linhas |
|--------|------------------|-------:|------------------------------|
| CH01 | arquivos soltos de `src/` e `test/`, arquivos da raiz do pacote (`package.json`, `README.md`, `CHANGELOG.md`, `docs/`, `tsconfig.build.json`, `vitest.config.ts`), `state/**`, `sync/**`, `output/**`, `schema/**` | 9 841 | `test/sync/sync.test.ts` 1020, `test/watch.test.ts` 1118 |
| CH02 | `bench/**`, `contracts/**`, `web/**` | 9 859 | nenhum |
| CH03 | `delta/**` | 10 790 | `src/delta/tracker.ts` 2319, `test/delta/benchmark/conversation-view-benchmark.worker.ts` 1147, `test/delta/tracker/tracker.test.ts` 1617 |
| CH05 | `documents/**`, `link/**` | 9 779 | `test/documents/keyed/keyed-slot.test.ts` 863 |
| CH07 | `examples/` 01-07, 08-14, 15-21, 22-28, 29-34, 36, 43, 53, 56, 59, 60, 61, 62, 63-68, 69-72 | 9 984 | nenhum |
| CH08 | `host/*`, `host/queries/**` | 9 395 | `src/host/host.ts` 2042, `test/host/host.test.ts` 2067, `test/host/queries/named-query.test.ts` 861 |
| CH09 | `host/members/**`, `host/routines/**`, `host/reload/**`, `host/routing/**` | 8 680 | `test/host/members/adapted.test.ts` 1644, `test/host/routines/routines.test.ts` 1230 |
| CH10 | `host/object/**`, `host/status/**` | 9 930 | `src/host/object/attempt.ts` 1853, `src/host/object/object.ts` 1687, `test/host/object/attempt.test.ts` 1123, `test/host/object/object.test.ts` 2421 |
| CH11 | `host/reference/**`, `host/admission/**`, `host/call-context/**` | 9 377 | `src/host/reference/reference.ts` 1230, `test/host/admission/admission.test.ts` 1416 |
| CH12 | `jobs/**`, `surfaces/**`, `react/**` | 9 899 | `src/jobs/runs/records.ts` 947, `test/jobs/job.test.ts` 1499, `test/jobs/persistence/persisted.test.ts` 1144 |
| CH13 | `node/*`, `node/app/**`, `node/surfaces/**`, `node/react/**` | 9 873 | `src/node/app/app.ts` 982, `test/node/app/app.test.ts` 1086 |
| CH14 | `node/http/**`, `node/tui/**`, `tui/**` | 10 230 | `test/node/http/http.test.ts` 1046 |
| CH15 | `node/plugins/**`, `node/fixtures/**` | 9 309 | `test/node/plugins/plugins.test.ts` 861 |
| CH16 | `node/workers/**`, `node/reload/**`, `node/web/**`, `examples/` 35, 37 a 42, 44 a 52, 54, 55, 57, 58, 76 | 8 767 | `src/node/workers/workers.ts` 1000, `test/node/workers/workers.test.ts` 986 |
| CH17 | `registries/**`, `sqlite/**`, `data/**`, `telemetry-sqlite/**`, `telemetry-ingest/**`, `context/**`, `support/**` | 9 576 | `test/registries/record.test.ts` 818, `test/support/fixtures.ts` 1288 |
| CH18 | `remote/consumer/**` | 4 846 | `test/remote/consumer/consumer.test.ts` 1184, `test/remote/consumer/remote-object.test.ts` 2108 |
| CH19 | `remote/*`, `remote/provider/**` | 8 685 | `src/remote/provider/provider.ts` 849, `test/remote/provider/hold.test.ts` 2197, `test/remote/provider/provider.test.ts` 1605, `test/remote/provider/relay.test.ts` 1404 |
| CH20 | `store/*`, `store/archive/**`, `store/tables/**`, `store/owners/**` | 9 786 | `src/store/store.ts` 1024, `test/store/store.test.ts` 1225 |
| CH21 | `store/reads/**`, `store/expression/**`, `store/commits/**`, `store/columns/**`, `store/queries/**` | 7 814 | nenhum |

Regras de fronteira (iguais às do `tui`): nenhuma lane edita arquivo de outra; módulo dividido que tem importador
fora da célula mantém o caminho antigo reexportando, com o comentário `// epic-integration:`; os arquivos que o
`exports` do `package.json` aponta (27 chaves) não mudam de caminho nem de símbolos exportados; linhas de CHANGELOG e
correções de `docs/` vão no relatório de cada lane e a CH01 (dona da raiz do pacote) ou o orquestrador aplicam.
`test/support/fixtures.ts` (CH17) é usado pelos testes de todas as células: a API exportada não muda nesta fase.
Atualização de 2026-12-03 (orquestrador, sem lane do chord viva): o arquivo (1288 linhas) virou cinco módulos em
`test/support/` (`observation.ts`, `stores.ts`, `hosts.ts`, `links.ts`, `test-contracts.ts`), os mesmos 80 símbolos
com os mesmos nomes e assinaturas; os 198 importadores apontam para o módulo de cada símbolo. A regra continua para
os símbolos: nenhuma lane muda nome ou assinatura deles nesta fase.

Relatórios: `07f-chord-<célula em minúsculas>.md` (por exemplo `07f-chord-ch08.md`), prefixo dos achados `U07-CH08`.
