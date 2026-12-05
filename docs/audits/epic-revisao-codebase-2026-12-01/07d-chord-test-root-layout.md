# L07D: layout de packages/chord/test (raiz, bench, examples, delta, registries, schema, sqlite, telemetry-ingest)

Lane de layout (fase 1, só mover e renomear). Contrato: `contrato-de-layout.md`. Mapas: `layout-maps/L07D-{a,b,c}-*.tsv`.

## Diário

- Início: leitura do contrato, AGENTS.md, regra do Chord v2; inventário; baseline de testes disparado (saída em /tmp/l07d-before.json; lista em /tmp/l07d-files-before.txt, 34 arquivos).
- Plano e mapas escritos (batches a, b, c). Nada movido ainda.

## Estrutura antes (over-7-code-files)

test=24, test/bench=20, test/examples=43, test/examples/61-tutorial/plugins/lists=8 (o `.css` conta como código).

## Árvore alvo

- `test/` (raiz): `json.test.ts`, `watch.test.ts`, `telemetry.test.ts` (espelham `src/json.ts`, `src/watch.ts`, `src/telemetry.ts`), `package-boundary.test.ts`, mais os três `state-*.test.ts` da L07C (até ela movê-los).
- `test/support/`: `fixtures.ts` (antigo `support.ts`: contadores de custo, checagem de GC, hosts, links, pares brutos, objetos de exemplo). Fase 2 divide por conceito.
- `test/delta/`: testes de `src/delta/*` (7 arquivos). `delta/tracker/` (tracker + retenção, com seu worker), `delta/benchmark/` (benchmarks e `traversal.bench.ts`).
- `test/output/`: testes de `src/output.ts`. `test/context/`: teste de `src/context`. `test/telemetry-sqlite/`: um teste por arquivo de `src/telemetry-sqlite` (+ baseline `.sql`).
- `test/sqlite/`, `test/registries/`, `test/schema/`, `test/telemetry-ingest/`: já dentro do limite, sem mudança (só `sqlite/helpers.ts` renomeado).
- `test/bench/{state,store,remote,node,sync}/`: benchmarks por área de `src` (rodam à mão, fora do CI).
- `test/examples/NN-MM-tema/`: os 43 arquivos soltos agrupados por faixa de número (o número e o nome de cada exemplo ficam). As pastas numeradas 35 a 62 e 76 ficam onde estão: são workspaces/aliases (`package.json` raiz, `tsconfig.json` paths, `package-lock.json`) e movê-las geraria ripples sem ganho (pasta não conta no limite).
- `61-tutorial/plugins/lists/styles/lists.css`: tira o `.css` da pasta de 8 itens (o book cita o arquivo: ripple).

## Mapa de movimentos e renomeações

Ver os TSV em `layout-maps/` (um `old<TAB>new` por linha, caminhos a partir da raiz do repositório): `L07D-a-root-tests.tsv` (28), `L07D-b-bench.tsv` (20), `L07D-c-examples.tsv` (44). Renomeações: `delta*.test.ts` perde o prefixo `delta-` ao entrar em `test/delta/` (`delta.test.ts` vira `index.test.ts`), `output-skip.test.ts` vira `output/skip.test.ts`, `telemetry-sqlite-*.test.ts` perde o prefixo (`telemetry-sqlite.test.ts` vira `index.test.ts`), `boundary.test.ts` vira `package-boundary.test.ts`, `support.ts` vira `support/fixtures.ts`, `sqlite/helpers.ts` vira `sqlite/fake-durable-object-storage.ts`, `bench/slice-14.ts` vira `bench/store/person-screens.ts` (nome por conteúdo, não por fatia), `delta-traversal.bench.ts` vira `delta/benchmark/traversal.bench.ts`.

## Ripples fora do escopo

(preenchido após cada batch)

## Estrutura depois, testes, partição da fase 2, o que não foi feito

(preenchido ao final)
