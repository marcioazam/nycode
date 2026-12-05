# Relatório da lane CH01 (`packages/chord`: arquivos soltos de `src/` e `test/`, raiz do pacote, `state/**`, `sync/**`, `output`, `schema`, `test/waiting/`)

Célula: `CH01`
Prefixo de achados: `U07-CH01`
Escopo mapeado à árvore atual: `src/{index,json,lists,output,small-set,telemetry,watch}.ts`, `src/state/**`, `src/sync/**` (incl. `directory-backed/**`; não há `src/output/` nem `src/schema/` — `output` é arquivo solto e `schema` existe só em `test/schema/**`), `test/{json,lists,package-boundary,small-set,telemetry}.test.ts`, `test/state/**`, `test/sync/**`, `test/output/**`, `test/schema/**`, `test/waiting/**`, raiz do pacote e `docs/*.md` (sem os livros HTML).

Notas de mapeamento: `test/sync/sync.test.ts` (1020) e `test/watch.test.ts` (1118), citados na partição, já não existem — divididos na fase 1 (`test/sync/sync/`, `test/state/**`). Nenhum arquivo de código da célula passa de 800 linhas (máx. 767 em `test/state/derive.test.ts`).

## Diário

- `2026-12-04`: lane nova (sem estado anterior). Lidos na íntegra todos os 26 arquivos-fonte da célula (`src/` soltos, `state/**`, `sync/**`), `package.json`, `tsconfig.build.json`, `vitest.config.ts`, `src/state/README.md` e os testes centrais (`state/**`, `json`, `lists`, `small-set`, `package-boundary`, `lines`, `node-files`, suporte de sync); os demais testes lidos em grande parte (ver Inventário). Deveres extras aplicados: 7 linhas de CHANGELOG, correção de `test/host/follow.test.ts` em decisions/slices, ripple de doc da CH19, 111 fragmentos de caminho reescritos em `docs/`. Testes de propriedade `fast-check` escritos em 3 arquivos. Verificações: tsc simples limpo (rc=0, 0 erros no repo), estrito limpo nos caminhos, vitest focado verde (236 testes).

## Inventário

| Arquivo | Linhas | Lido | Achados |
|---------|-------:|------|---------|
| `src/index.ts` | 52 | sim | nenhum |
| `src/json.ts` | 136+1 | sim | U07-CH01-001 |
| `src/lists.ts` | 23 | sim | nenhum |
| `src/output.ts` | 409 | sim | nenhum |
| `src/small-set.ts` | 126 | sim | nenhum |
| `src/telemetry.ts` | 687 | sim | nenhum |
| `src/watch.ts` | 492 | sim | nenhum |
| `src/state/*` (11 arquivos, incl. `sources/*`) | ~1260 | sim | nenhum |
| `src/sync/*` (8 arquivos, incl. `directory-backed/*`) | ~1760 | sim | nenhum |
| `test/state/**` (12 arquivos) | ~2900 | sim (derive em grande parte) | U07-CH01-001 (cabeçalhos) |
| `test/sync/**` (6 arquivos) | ~1560 | sim (sync/sync em parte) | nenhum |
| `test/output/**` | 511+propriedades | sim | U07-CH01-001 |
| `test/schema/**` | ~450+fixtures | sim em parte (declarations/owner/proofs não linha a linha) | nenhum |
| `test/waiting/**` | 65 | sim | nenhum |
| `test/{json,lists,small-set,package-boundary,telemetry}.test.ts` | ~830 | sim | U07-CH01-001 |
| raiz (`package.json`, `tsconfig.build.json`, `vitest.config.ts`) | 235 | sim | nenhum |
| `README.md` | 228 | sim | nenhum |
| `CHANGELOG.md` | 449+7 | sim (Unreleased) | linhas aplicadas |
| `docs/*.md` (~20 400 linhas: design, decisions, benchmarks, slices, slice-N, livros `.md`) | 20 400 | **não linha a linha** — revisão por scan de fragmentos obsoletos e leitura das seções citadas pelas outras lanes | U07-CH01-002, -003, -004 |

## Achados

| Id | Sev. | Onde | Achado | Estado |
|---|---|---|---|---|
| U07-CH01-001 | baixa | `src/json.ts:1` e 13 arquivos de teste da célula | Sem o comentário de primeira linha exigido pela regra chord-v2 | corrigido: cabeçalhos adicionados |
| U07-CH01-002 | baixa | `docs/decisions.md:4041`, `docs/slices.md:137` | Caminho obsoleto `test/host/follow.test.ts` (movido na fase 1) | corrigido: `test/host/object/follow/follow.test.ts` (o arquivo atual tem o describe "GC" e os casos "over a changing source" citados) |
| U07-CH01-003 | baixa | `docs/*.md` (113 fragmentos) | Fragmentos de caminho obsoletos das movimentações da fase 1/2 (`host/admission.ts`, `store/read-plan.ts`, `test/bench/*` etc.) | corrigido: 111 reescritas para os caminhos atuais (verificados em disco); `test/storage.bench.ts` mantido — é o bench do Durable, caminho citado de outro pacote; testes divididos na fase 2 sem arquivo único apontam para o diretório (`test/host/admission/admission/`, `test/host/object/object/`, `test/host/members/adapted/`, `test/host/queries/named-query/`, `test/node/plugins/plugins/`, `test/node/plugins/sources/watcher/`, `test/remote/provider/provider/`, `test/remote/consumer/remote-object/`) |
| U07-CH01-004 | baixa | `docs/slice-4a.md:181` | Regra de relay desatualizada pelo U07-CH19-002 (ack de mensagem esvaziada furava a ordem FIFO dos acks) | corrigido: texto do ripple da CH19 aplicado onde a frase de fato vive — `slice-4a.md`; em `design.md` a frase não existe (o ripple citava design.md por engano de localização) |

Revisado e não é defeito: `sanitizeOutput` contra sequências OSC/DCS não terminadas (o `ESC` solto ou de forma curta é removido por `INVALID_OUTPUT`/`ESCAPE_SEQUENCE` e o payload restante é texto inerte); recursão de `Batch.commit` com `#later` (cada nível termina quando nada mais adia); ciclo infinito de `remoteHistory`/`#chainEnd` com listagem malformada (`to <= after`) — o remoto é um adaptador e a regra chord-v2 proíbe código defensivo contra adaptadores; `pipe` de gzip com leitura interrompida (o cancel do lado de leitura erroa o escritor); `OutputBuffer`/`Progress`/`FlushScheduler` quanto a ciclo de vida e cancelamento; iteração reentrante de `SmallSet`/`Dependents` (coberta por 5 000 casos aleatórios contra `Set` em cada um).

## TDD

Nenhum bug de comportamento confirmado na célula, então nenhum par vermelho/verde. As correções foram de documentação, estilo (cabeçalhos) e cobertura de teste (propriedades). Os testes de propriedade novos passam de primeira na implementação atual — não há asserção que quebre sem correção porque não houve correção de código de produção.

## Estrutura

- Antes: 0 violações nos caminhos próprios (`structure.py` não imprime nada para eles); máx. 767 linhas; diretórios dentro do limite de 7 arquivos (`src/state/` tem 11 contando `index.ts`/`internal.ts`/`README`… — verificado: o scan não reporta, os subarquivos estão em `sources/`).
- Depois: 0 violações (inalterado; nenhuma divisão necessária).

## Mapa de renomeações

Nenhuma movimentação de arquivo pela lane.

## Tipagem estrita

- Antes: 1 erro nos caminhos próprios (`test/state/values/state-draft.test.ts:26` — `delete` de propriedade não opcional sob `exactOptionalPropertyTypes`).
- Depois: **0** (verificado com o comando do passo 9 filtrado aos caminhos). Escolha (ADR-0037): o teste queria uma propriedade opcional de fato; o literal ganhou o tipo explícito `{ optional?: string | undefined; values: number[] }` — sem cast, sem `!`. Nenhum tipo público alargado.
- tsc simples do repo inteiro: rc=0, 0 erros (verificado duas vezes, antes e depois da última edição).

## Testes

- Baseline "antes": sem run próprio; a célula não tinha números em progresso.md consultáveis no início. Nenhuma edição alterou comportamento de produção, então a baseline é a mesma árvore.
- Depois (vitest focado, `clean-env.sh`, a partir de `packages/chord`): **236 passed, 0 failed** nos arquivos da célula — segunda rodada: 19 arquivos, 220 passed (`test/state/**`, `test/sync/**`, `test/output/**`, `test/schema/schema-switch`, `test/package-boundary`, `test/telemetry`); primeira rodada: 6 arquivos, 52 passed, dos quais 16 testes adicionais em `json`/`lists`/`small-set` fora da segunda rodada.
- Testes de propriedade novos (`fast-check` 4.11.0 é devDependency do pacote, então escritos, não candidatos):
  - `test/sync/lines.test.ts`: round-trip `encodeLogLine`→`decodeLogLine` de envelopes arbitrários (writes opacos).
  - `test/output/output.test.ts`: `sanitizeOutput` sem ESC/controles residuais e idempotente; `boundOutput` conserva bytes e é fatia exata (prefixo/sufixo do input normalizado).
  - `test/json.test.ts`: round-trip `copyJson` de JSON arbitrário (igual, sem alias, strict) e concordância `isJsonValue`↔`copyJson` em valores arbitrários.
  - Ajuste da própria propriedade de log line: a primeira forma falhou num caso gerado (`-0` dos writes — `JSON.stringify(-0)` é `"0"`); a invariante correta é igualdade módulo a normalização do próprio JSON, e o teste compara contra `JSON.parse(JSON.stringify(commit))`. Não é defeito do codec: ele é JSON por construção; era defeito da propriedade. Verificado 3× verde depois do ajuste, mais as 8 linhas do arquivo.
- Cobertura por arquivo: não medida (sem `--coverage` nesta lane; medição final do orquestrador). Nenhum arquivo de produção alterado além de comentário — a cobertura existente é inalterada.
- Os testes que sobem processos/esbuild da célula: nenhum — todos rodam sem `dist/`.

## Achados herdados

| Id | Marca no plano | Veredito | Evidência |
|---|---|---|---|
| `S04R2-3` | [FIXED `9a0f2de87`] | corrigido de fato | `src/sync/directory-backed/filesystem.ts`: writes serializados por sessão (`#queued`/`#writing`), temp file por alvo dentro do diretório da sessão — não há writes sobrepostos de um alvo dentro da instância; o caso multi-processo é documentado como não suportado no cabeçalho da classe |
| `T04R15-1` | [FIXED `9a0f2de87`] | obsoleto | `test/state-diff.test.ts` não existe mais (a duplicata citada era do delta; os testes atuais de draft/fuzz vivem em `test/state/values/` e `test/delta/`) |

## Linhas de CHANGELOG

Aplicadas a `packages/chord/CHANGELOG.md` sob `## [Unreleased]` / `### Fixed` (seção lida antes; nenhuma duplicava o existente; as duas da CH08, a da CH20 e a segunda da CH19 já estavam aplicadas pelo orquestrador e não foram repetidas):

1. Relay ack de `bound`/`state` esvaziada em ordem FIFO (CH19, U07-CH19-002).
2. Bytes de ping/pong do heartbeat contados em `chord.link.bytes` (CH05).
3. Member check com factory que retorna nada reporta cada membro por nome (CH09).
4. `outdated` do cliente chamado com o connection loop parado antes (CH12).
5. `sameCause` compara `details` por valor (CH17).
6. Causa raiz de falha `waiting` pela cadeia de causas (CH17).

Verificação das já presentes: "Host data operations refuse a closed host", "A reload no longer throws… `ended`" (CH08), "Decoding a JSONL archive line… linear" (CH20), "A late result of an aborted call…" (CH19, segunda linha). CH03/CH10/CH13/CH18/CH21: nenhuma linha proposta. CH16: relatório ainda em andamento — linhas dele ficam para o orquestrador.

## Docs a corrigir

- `test/host/follow.test.ts` em `decisions.md`/`slices.md`: corrigido (U07-CH01-002).
- `docs/shared-holds/design.md:188` (ripple da CH08): já estava corrigido na árvore (`host/hosting/placement.ts`) — nada a fazer.
- `docs/slices.md` `#toldOfInstance` (CH11): já não existe o texto obsoleto; a linha atual cita `host/reference/reference/instance-followers.ts` — nada a fazer.
- `docs/design.md` (ripple da CH19): a frase não existe em design.md; o texto equivalente vivia em `slice-4a.md` e foi corrigido lá (U07-CH01-004).
- `src/store/README.md` citando `applier.ts` (nota da CH20): fora dos meus caminhos (`src/store/` é CH20/CH21) — repassada aqui só como registro; veredito da CH20 diz que não é da célula dela. Fica para o orquestrador decidir o dono.

## Ripples fora do escopo

Nenhum — todas as edições ficaram dentro dos caminhos próprios (incl. `docs/` e o CHANGELOG, que são da célula).

## Candidatos a teste de propriedade

Nenhum pendente: `fast-check` é resolvível no pacote e os testes foram escritos (ver Testes).

## O que não foi feito e por quê

- **`docs/*.md` não foi lido linha a linha** (~20 400 linhas: design.md 5 105, decisions.md 4 843, benchmarks.md 2 379, os livros `.md` de tutorial/dependencies/plugins/store etc.): orçamento da lane. A revisão de docs foi por scan mecânico de fragmentos obsoletos (113 encontrados, 111 corrigidos) e leitura das seções citadas pelas outras lanes. Drift de conteúdo conceitual dos livros não foi verificado.
- Parte dos testes de `test/sync/sync/` e `test/schema/` lida em grande parte mas não linha a linha completa (avaliação de qualidade: comportamentais, determinísticos, com casos de falha).
- Cobertura de linha não medida (sem `--coverage` na lane).
- A suíte completa do pacote (outras células) não foi rodada: fora do escopo e dependente de `npm run build` em parte.
