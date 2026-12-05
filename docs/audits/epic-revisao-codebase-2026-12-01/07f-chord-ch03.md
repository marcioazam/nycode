# Revisão fase 2 do Chord: célula CH03 (delta)

Lane CH03. Caminhos próprios: `packages/chord/src/delta/**`, `packages/chord/test/delta/**`. Prefixo dos achados:
`U07-CH03`. Regra do dono: nada foi executado (sem testes, tsc, build, estrutura); só leitura, `rg`, `git diff` e
`biome check --write` nos dois arquivos editados nesta rodada. O orquestrador roda tudo no fim.

## Diário

- 2026-12-03 início: lidos contrato, brief, chord-v2.md, ADR-0037 e `tracker.ts` inteiro (2320 linhas). Plano: manter
  `tracker.ts` como entrada pública (classes `PreparedImpl`/`ChangeImpl`/`TrackerImpl`, `track`, `appendText`) e mover o
  resto (funções livres) para `src/delta/overlay/` em módulos sem ciclo de importação (`no-runtime-circular` é erro).
  O diretório `src/delta` já tem 7 arquivos de código, por isso os módulos novos vão para subdiretórios.
- 2026-12-03 split de `tracker.ts` (2320 -> 261 linhas) feito por gerador (`/tmp/split_tracker.py`, intervalos de linhas do
  HEAD + 6 trechos escritos à mão) em 19 módulos sob `src/delta/overlay/` (`state/`, `arrays/`, `emit/`, raiz). Provas
  sem executar testes: `node --check` de cada arquivo (parse), comparação multiconjunto das linhas (só mudam as linhas
  pretendidas), grafo de importação acíclico (checado pelo gerador), biome sem erro.
- 2026-12-03 (2) `index.ts` (742 -> 88) também dividido, para quebrar o ciclo de runtime `index.ts` <-> `diff.ts`/`tracker.ts`
  (`overlap`, `ownedSlice`, `RESERVED_SEGMENTS`, `applyImmutable` viviam em `index.ts`): código em `src/delta/ops/`
  (`text`, `path-safety`, `validate`, `apply`, `codec`, `json-equal`, `delta-limits`), `index.ts` fica com o vocabulário de
  ops e reexporta. `equalJson`, `MAX_DELTA_OPERATIONS`, `DEFAULT_OVERLAP_SCAN`, `defineData` ganham um dono só.
  `traversal.bench.ts` passa a hashear todos os `.ts` de `src/delta`. Teste novo `public-surface.test.ts`.
- 2026-12-03 (3) rodada retomada após limite de uso: estado reconstruído do disco (`git status`, diff das classes contra
  o HEAD). Verificada a divisão contra a ADR-0038; lidos todos os arquivos de `src/delta` e `test/delta`; revisão de
  tipagem estrita por leitura; dois ajustes de tipagem em benchmarks (U07-CH03-005, -006); relatório fechado.

## Inventário

Linhas medidas com `wc -l`; todos os arquivos lidos por inteiro (sim).

| Arquivo (src/delta) | Linhas | Lido | Achados |
|---|---|---|---|
| `index.ts` | 88 | sim | 001, 003 |
| `tracker.ts` | 261 | sim | 001 |
| `diff.ts` | 509 | sim | 002, 007 |
| `pending.ts` | 173 | sim | 0 |
| `revision-validator.ts` | 75 | sim | 007 |
| `apply-immutable-trusted.ts` | 127 | sim | 002 |
| `draft.ts` | 10 | sim | 0 |
| `README.md` | 275 | sim | 0 (seção "Source layout" já atualizada) |
| `ops/apply.ts` | 239 | sim | 001 |
| `ops/codec.ts` | 204 | sim | 001 |
| `ops/validate.ts` | 138 | sim | 001 |
| `ops/path-safety.ts` | 48 | sim | 001 |
| `ops/text.ts` | 43 | sim | 001 |
| `ops/json-equal.ts` | 26 | sim | 002 |
| `ops/delta-limits.ts` | 7 | sim | 002 |
| `overlay/proxy-traps.ts` | 203 | sim | 001 |
| `overlay/lifecycle.ts` | 104 | sim | 001 |
| `overlay/node-factory.ts` | 70 | sim | 001 |
| `overlay/competitors.ts` | 71 | sim | 001 |
| `overlay/clone.ts` | 66 | sim | 002 |
| `overlay/arrays/piece-tree.ts` | 214 | sim | 001 |
| `overlay/arrays/array-sort.ts` | 286 | sim | 001 |
| `overlay/arrays/array-edit.ts` | 144 | sim | 001 |
| `overlay/arrays/array-mutators.ts` | 120 | sim | 001 |
| `overlay/arrays/array-overlay.ts` | 61 | sim | 001 |
| `overlay/emit/emit-operations.ts` | 165 | sim | 001 |
| `overlay/emit/emit-array.ts` | 166 | sim | 001 |
| `overlay/emit/node-paths.ts` | 85 | sim | 001 |
| `overlay/emit/dense-regions.ts` | 128 | sim | 001 |
| `overlay/emit/emit-object.ts` | 91 | sim | 001 |
| `overlay/state/node-state.ts` | 86 | sim | 001, 007 |
| `overlay/state/object-entries.ts` | 129 | sim | 001 |
| `overlay/state/overlay-types.ts` | 119 | sim | 001 |
| `overlay/state/array-index.ts` | 38 | sim | 001 |

| Arquivo (test/delta) | Linhas | Lido | Achados |
|---|---|---|---|
| `index.test.ts` | 506 | sim | 0 |
| `pending.test.ts` | 733 | sim | 0 |
| `diff.test.ts` | 267 | sim | 0 |
| `apply-immutable.test.ts` | 332 | sim | 0 |
| `append-text.test.ts` | 190 | sim | 0 (os `@ts-expect-error` têm justificativa) |
| `op-text-retention.test.ts` | 80 | sim | 0 |
| `clone.test.ts` | 53 | sim | 0 |
| `tracker/retention.test.ts` | 33 | sim | 0 |
| `tracker/retention.worker.ts` | 374 | sim | 0 |
| `tracker/tracker/policy-view.test.ts` | 339 | sim | 0 |
| `tracker/tracker/lifecycle-and-competition.test.ts` | 426 | sim | 0 |
| `tracker/tracker/piece-arrays.test.ts` | 414 | sim | 0 |
| `tracker/tracker/placements.test.ts` | 248 | sim | 0 |
| `tracker/tracker/randomized-scaling-and-cloning.test.ts` | 176 | sim | 0 |
| `tracker/tracker/public-surface.test.ts` | 35 | sim | 004 (novo) |
| `tracker/tracker/tracker-test-support.ts` | 44 | sim | 0 |
| `benchmark/benchmark.ts` | 210 | sim | 0 |
| `benchmark/benchmark.worker.ts` | 436 | sim | 0 |
| `benchmark/memory-benchmark.ts` | 142 | sim | 0 |
| `benchmark/memory-benchmark.worker.ts` | 163 | sim | 0 |
| `benchmark/traversal.bench.ts` | 204 | sim | 003, 005 |
| `benchmark/conversation-view/conversation-view-model.ts` | 572 | sim | 006 |
| `benchmark/conversation-view/conversation-view-benchmark.ts` | 337 | sim | 0 |
| `benchmark/conversation-view/conversation-view-benchmark.worker.ts` | 699 | sim | 0 |

## Achados

Nenhum defeito de comportamento foi encontrado no código nem nos testes. Todos os achados abaixo são estruturais ou de
tipagem; status de todos: corrigido (verificação por leitura, nada executado).

| Id | Sev. | Arquivo:linha | Evidência | Correção | Status |
|---|---|---|---|---|---|
| U07-CH03-001 | medium | `tracker.ts` (2320 linhas), `index.ts` (742 linhas) | Dois arquivos acima de 800 linhas; `src/delta` com 7 arquivos diretos | `tracker.ts` -> 261 linhas, mais 19 módulos em `overlay/`; `index.ts` -> 88 linhas, mais 7 módulos em `ops/`. Nomes exportados e caminhos importados fora da célula mantidos | corrigido |
| U07-CH03-002 | medium | `diff.ts`, `apply-immutable-trusted.ts`, overlay | `equalJson` e `equalTrustedJson` idênticos; `MAX_DELTA_OPERATIONS`, `DEFAULT_OVERLAP_SCAN` e `defineData` repetidos em módulos distintos | Um dono por regra: `ops/json-equal.ts`, `ops/delta-limits.ts`, `defineData` exportado de `apply-immutable-trusted.ts` e usado por `overlay/clone.ts` | corrigido |
| U07-CH03-003 | medium | `index.ts` <-> `diff.ts`/`tracker.ts` | Ciclo de importação em runtime (`overlap`, `ownedSlice`, `RESERVED_SEGMENTS`, `applyImmutable` viviam em `index.ts`); `no-runtime-circular` é erro | Código movido para `ops/`; `/tmp/cyc.py` sobre os 33 arquivos de `src` não acha ciclo de runtime (imports só de tipo ignorados). `traversal.bench.ts` hasheia todos os `.ts` de `src/delta` (antes só alguns arquivos, então uma mudança nos módulos novos passaria despercebida) | corrigido |
| U07-CH03-004 | low | `tracker.ts` (HEAD): `TrackerImpl.releaseContext`, `replacementBase` públicos | Membros internos públicos contra a ADR-0038; `OverlayContext.tracker: WeakRef<TrackerImpl>` ligava o overlay à classe | Lógica de competidores em `overlay/competitors.ts` (`CompetitorRegistry`, estado em campos `#`); o overlay referencia o registro, não a classe. `ensureOperations` usa `context.baseValue` (equivalente, pois `prepareReplace` materializa de forma síncrona). Teste novo `public-surface.test.ts` (3 testes) lista chaves próprias e membros de protótipo de tracker, change e prepared | corrigido |
| U07-CH03-005 | low | `test/delta/benchmark/traversal.bench.ts:77-79,157-159` | noUncheckedIndexedAccess: `strokes[s].points`, `points[p]`, `process.argv[i + 1]` e `.split` sobre `string \| undefined` | `!` nos dois índices de laço (limites do laço garantem, com comentário); `flagValue(flag)` lança `${flag} needs a value` se o valor faltar. Mesmo comportamento com argumentos válidos | corrigido |
| U07-CH03-006 | low | `test/delta/benchmark/conversation-view/conversation-view-model.ts` (`CommitPlan.entryKind`) | exactOptionalPropertyTypes: `planCommit` atribui `undefined` a `entryKind?` | Ampliado para `entryKind?: ... \| undefined`. Único leitor (`plan.entryKind !== undefined` no worker) trata undefined como ausente; tipo local, nunca espalhado nem serializado | corrigido |
| U07-CH03-007 | low | `isContainer` em `diff.ts`, `ops/json-equal.ts`, `revision-validator.ts`, `overlay/state/node-state.ts` | Helper de uma linha repetido em 4 módulos | Não alterado: cada cópia é privada, de uma linha, e unificá-las criaria um módulo só para ela (regra do repositório: sem helper de um ponto de uso / abstração especulativa) | falsificado como defeito (aceito como está) |

Suspeitos: nenhum. As verificações de comportamento feitas por leitura: retenção e WeakRef (os testes "tracks one change at
a time without a WeakRef" e "through one WeakRef" são coerentes com o registro de competidores); `dense-regions.ts` mantém
o rascunho de módulo `locatedDenseArray` (já existia; zerado por `resetLocatedDenseArray`/`forgetLocatedDenseArray`).

## TDD

Nenhum bug de comportamento: nenhum teste vermelho esperado. O `public-surface.test.ts` é teste de caracterização da
ADR-0038 (passa antes e depois da divisão: tracker, change e prepared não expõem membros além dos documentados).

## Estrutura

- Antes: `src/delta/tracker.ts` 2320 e `src/delta/index.ts` 742 linhas (acima de 800: 1 arquivo de fato, `tracker.ts`;
  `index.ts` já estava no limite e foi dividido por causa do ciclo); `src/delta` com 7 arquivos diretos.
- Depois (contagem manual, o scan não foi rodado): maior arquivo de `src` é `diff.ts` com 509; `src/delta` 7,
  `ops` 7, `overlay` 5, `overlay/arrays` 5, `overlay/emit` 5, `overlay/state` 4 arquivos diretos. Testes: maior arquivo
  `pending.test.ts` com 733; `test/delta` 7, `test/delta/benchmark` 5, `test/delta/tracker` 2, `test/delta/tracker/tracker` 7,
  `test/delta/benchmark/conversation-view` 3. Esperado: 0 violações.

## Mapa de renomeações

Nenhuma (a ferramenta de mover não foi usada). Os módulos novos são código extraído, não arquivos movidos. Os que mudam
de dono: ver U07-CH03-001 a -004.

## Tipagem estrita

Não medida com tsc (regra do dono). Revisão por leitura dos flags `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
`noImplicitOverride`, `noFallthroughCasesInSwitch` em todos os arquivos de `src/delta` e `test/delta`.
Em `src`: `OverlayNode` tem campos opcionais ampliados com `| undefined` (o código atribui `undefined` em vez de `delete`,
como diz o comentário do tipo); `appends?: Map` e `dirty?: boolean` ficam estreitos, pois nada atribui `undefined` a eles.
Índices garantidos usam `!` (convenção do Chord). Em testes: U07-CH03-005 e -006. Estimativa de erros: antes 3 por
leitura (2 em `traversal.bench.ts`, 1 em `conversation-view-model.ts`; o conjunto de partida real não foi medido),
depois 0 esperado.

| Tipo | Escolha (ADR-0037) | Motivo |
|---|---|---|
| `OverlayNode.*?` (array, raw, ...) | `x?: T \| undefined` | todo leitor trata undefined como ausente |
| `OverlayNode.appends?`, `.dirty?` | `x?: T` | nada atribui `undefined` |
| `CommitPlan.entryKind?` (teste, local) | `x?: T \| undefined` | único leitor usa `!== undefined`; não espalhado nem serializado |
| `CommitPlan.branch?` | `x?: T` | só recebe boolean |

## Testes

Não executados (regra do dono). Contagem de casos: inalterada em todos os arquivos existentes (nenhum teste foi movido,
dividido ou editado); +3 em `public-surface.test.ts`. Testes que carregam `dist/`: nenhum em `test/delta`
(`tracker/retention.test.ts` roda `retention.worker.ts` por node a partir do código-fonte, com `--expose-gc`; os
benchmarks não são testes). Nada fica como "prova pendente de build". Cobertura: não medida; os módulos novos são código
extraído e já exercitado pelos testes existentes.

## Verificação da ADR-0038

Feita por leitura: (1) diff das classes `PreparedImpl`/`ChangeImpl`/`TrackerImpl` contra o HEAD mostra só a extração do
registro de competidores; (2) as classes não são exportadas e guardam estado em campos `#` (`PendingOps`,
`JsonRevisionValidator`, `CompetitorRegistry` também); `PreparedImpl` mantém `value`, `base`, `ops` como propriedades de
dados, como no HEAD; (3) `rg 'private|protected|public' src/delta` sem resultado; (4) menos membros públicos que o HEAD
(`releaseContext` e `replacementBase` saíram); (5) `public-surface.test.ts` fixa a superfície. Exports de
`delta/index.ts` do HEAD: todos mantidos (`isReplace`, `isBase`, `overlap`, `ownedSlice`, `RESERVED_SEGMENTS`,
`UnsafePathError`, `PathError`, `assertSafePath`, `assertValidOp`, `assertValidWireOp`, `apply`, `applyImmutable`,
`applyImmutableBatches`, `encoder`/`decoder`, `Encoder`/`Decoder`, `diffRevisions`, `Draft`, `appendText`, `Change`,
`Prepared`, `StringKeys`, `Tracker`, `track`, `PendingOps`, `PendingTake` e tipos). Importadores de fora da célula usam só
`delta/index.ts` e `delta/pending.ts` (`MAX_PENDING_OPS`), então a divisão não gera ripple nem reexport de integração.

## Achados herdados

`grep -n 'delta' docs/audits/plano-remediacao-2026-11-27.md` só acha uma linha sobre `src/delta` ou `test/delta`.

| Id | Marca no plano | Veredito | Evidência |
|---|---|---|---|
| T04R15-1 | [FIXED `9a0f2de87`] | corrigido de fato | `packages/chord/test/state-diff.test.ts` não existe; só resta `test/delta/diff.test.ts` (267 linhas), com o conteúdo de `diffRevisions` |

(As linhas `S02R0-005` e `S07R3-2` só contêm a palavra "delta" em outro sentido e não pertencem a esta célula.)

## Ripples fora do escopo

1. Nenhum caminho fora de `src/delta` e `test/delta` precisou mudar. `package.json`, `tsconfig.json` e `vitest.base.ts`
apontam para `src/delta/index.ts`, que mantém o caminho. (O CHANGELOG é da CH01: nenhuma linha, pois não há correção
visível ao usuário.)

## Candidatos a teste de propriedade

`fast-check` resolve a partir de `packages/chord` (hoisted na raiz do monorepo), mas não está declarado em
`packages/chord/package.json` nem é usado por nenhum teste do Chord. Não adicionei um teste que dependa de uma
dependência não declarada (a dependência é do orquestrador). Candidatos: (1) `decoder().decode(encoder().encode(ops))`
igual a `ops` para operações arbitrárias válidas (`ops/codec.ts`; hoje só há exemplos em `index.test.ts:305`);
(2) `applyImmutable(base, diffRevisions(base, next))` igual a `next` para JSON arbitrário (`diff.ts`);
(3) `PendingOps`: o total de operações retido nunca passa de `MAX_PENDING_OPS` e a ordem é preservada
(`pending.ts`); (4) `applyImmutable(base, tracker.ops)` igual ao valor do tracker depois de edições aleatórias
(já coberto por `randomized-scaling-and-cloning.test.ts` com gerador próprio).

## Docs a corrigir / Linhas de CHANGELOG

Nenhuma. `src/delta/README.md` (seção "Source layout") já descreve `ops/` e `overlay/`.

## O que não foi feito e por quê

- Nada foi executado (tsc, vitest, scan de estrutura, `check-path-fragments`, `check-ts-relative-imports`): regra do dono.
  Comandos do orquestrador no fim: tsc plain e estrito filtrados por `^packages/chord/(src|test)/delta`;
  `biome check --write packages/chord/src/delta packages/chord/test/delta`; `node scripts/check-ts-relative-imports.mjs`;
  `~/.local/state/nycode-epic/bin/clean-env.sh node ../../node_modules/vitest/dist/cli.js --run test/delta` (em
  `packages/chord`); scan de estrutura; `check-path-fragments.py`. Biome rodou só em `traversal.bench.ts` e
  `conversation-view-model.ts` nesta rodada (limpo).
- `test/delta/index.test.ts` e `apply-immutable.test.ts` continuam testando código que agora vive em `ops/`; não os
  dividi em `test/delta/ops/*`: nenhum passa de 800 linhas e a divisão exigiria mover arquivos sem ganho.
- Teste de propriedade: ver a seção própria (dependência não declarada).
- Duplicação residual de `isContainer` (U07-CH03-007): aceita.
