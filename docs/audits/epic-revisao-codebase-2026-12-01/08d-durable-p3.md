# U08-P3: packages/durable (model-requests, tool-search, test/harness/{model-requests,context}, test/tool-search)

Lane P3 da fase 2. Prefixo: U08-P3. OWNER RULE: nada roda; código e testes apenas.

## Inventário (linhas em 2026-12-03, depois da divisão)

"Lido" = lido inteiro. Os testes NÃO foram lidos inteiros (ver "O que não foi feito").

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| src/harness/model-requests/assign-json.ts | 71 | sim | nenhum (`!` limitados por laço, provados) |
| src/harness/model-requests/assistant-entries.ts | 33 | sim | nenhum |
| src/harness/model-requests/compaction.ts | 536 | sim | 002, 003 |
| src/harness/model-requests/generation.ts | 395 | sim | 001, 004 (divisão) |
| src/harness/model-requests/generation/{types,stream,hooks,failures,run,tool-round,answer}.ts | 122/132/117/187/40/218/248 | sim (geradas por script do original lido) | 001 |
| src/harness/model-requests/partial-changes.ts | 185 | sim | nenhum |
| src/harness/model-requests/prompt.ts | 158 | sim | `!` removido |
| src/tool-search/{index,ranking,tool-search}.ts | 7/181/105 | sim | `!` removidos em ranking |
| test/harness/model-requests/generation.test.ts | 798 | parcial | |
| test/harness/model-requests/compaction/* | 246..650 | parcial (suporte, settings, selection) | |
| test/harness/context/** | 47/73/359/578 | parcial (trechos) | erros estritos |
| test/tool-search/* | 154/236 | não | |
| test/harness/model-requests/stream-termination.test.ts (novo) | 76 | escrito por mim | |

## Diário

- 2026-12-03: relatório criado; contrato, brief, 08a e 08c lidos. Próximo: ler ADR-0037/0024 e os arquivos src.
- 2026-12-03: lidos todos os arquivos de src (generation, compaction, partial-changes, assistant-entries, assign-json, prompt, tool-search). Achado provado por leitura: `streamResponse` espera `events.result()` depois que o `for await` acabou; `lazyStream.forwardStream` (ai) chama `target.end(undefined)` quando a origem acaba sem `done`/`error`, e `result()` nunca resolve (hang). Próximo: ler os testes, escrever teste vermelho e corrigir; depois dividir generation.ts (1352 linhas).

- 2026-12-03 (2): corrigido em `generation.ts` (ainda não dividido): `streamResponse` não espera mais um `result()` que nunca resolve (U08-P3-001); teste novo `test/harness/model-requests/stream-termination.test.ts`; `!` de `tasks[index]`/`outcomes[index]` trocados por iteração; erros estritos de teste: `context-test-support.ts` (`hold.scan | undefined`), `reads-and-retention.test.ts` (`{ at }` condicional). Falta: `CompactionSettings` (ripple), dividir generation.ts, ler testes, outros achados.

- 2026-12-03 (3): `summaryMaxTokens` (reserve 0), `truncate` sem cortar par substituto, divisão de generation.ts em `generation/` (7 arquivos), `!` removidos em prompt/ranking. Biome limpo (35 arquivos). Nada executado (OWNER RULE).

## Achados

| ID | Arquivo | Achado | Ação |
| --- | --- | --- | --- |
| U08-P3-001 | generation.ts `streamResponse` (agora generation/stream.ts) | Se a stream acaba sem `done`/`error` (`lazyStream.forwardStream` do ai chama `target.end(undefined)`), `events.result()` nunca resolve e a submissão trava para sempre | Corrigido: `Promise.race([result(), undefined])`; sem final, devolve mensagem `stopReason: "error"`, texto "The model stream ended without a final event" (casa "ended without" do padrão de retry), conteúdo = último parcial |
| U08-P3-002 | compaction.ts | `reserveTokens: 0` (válido) enviava `maxTokens: 0` ao resumir | Corrigido: `summaryMaxTokens`; com reserva 0 usa o limite do modelo. Atalho documentado: reserva 0 e modelo sem limite continua 0 |
| U08-P3-003 | compaction.ts `truncate` | `slice(0, 2000)` podia deixar um substituto alto solto; provedores rejeitam | Corrigido |
| U08-P3-004 | generation.ts | 1352 linhas (> 800) e diretório model-requests com 6 arquivos | Dividido: generation.ts 395, `generation/` com 7 arquivos (máx. 248) |
| U08-P3-005 | generation.ts, prompt.ts, ranking.ts | `!` evitáveis (`tasks[i]`, `outcomes[i]`, `desired[i]`, `segments[len-1]`, `idf.get`) | Trocados por iteração, `?.`, `.at()`, `?? 0` |
| U08-P3-006 | testes de context | 2 erros de `exactOptionalPropertyTypes`: `hold.scan`, `{ at }` | Corrigidos nos testes |

Refutados, sem mudança: obsolescência do parcial após `toolcall_end` durante commit em voo (por desenho: commits finais e limitados, o próximo flush ou `classify` converge); `selectCut`/`isCandidate` mantêm a última mensagem do usuário e resultados de ferramenta; `estimateContext` com `lastIndexOf` (referências compartilhadas com as contribuições); `restore` de commit falho e flag `committed` consistentes.

## TDD

| Teste | Vermelho esperado sem a correção |
| --- | --- |
| `stream-termination.test.ts` "ends the attempt as an error answer that keeps what streamed" | timeout: a submissão nunca resolve |
| `stream-termination.test.ts` "retries it under the retry policy like a dropped connection" | timeout pelo mesmo motivo |
| `compaction/settings-and-migrations.test.ts` nova linha `reserveTokens: 0` → `maxTokens: 900` | recebe 0 em vez de 900 |
| `compaction/selection-and-manual.test.ts` "never cuts a tool result inside a surrogate pair" | `URIError: URI malformed` em `encodeURIComponent` |

Nenhum teste foi executado.

## Estrutura

Antes: generation.ts 1352 linhas (acima do limite); model-requests com 6 arquivos. Depois: generation.ts 395; `generation/` com 7 arquivos (types 122, stream 132, hooks 117, failures 187, run 40, tool-round 218, answer 248). `generation.test.ts` está em 798 linhas e o diretório de teste tem 7 arquivos: os testes novos foram para `stream-termination.test.ts`. Ciclo de runtime residual `generation.ts → generation/{answer,tool-round,failures}.ts → run.ts → generation.ts` dentro da SCC que já existia (compaction ↔ submissions ↔ generation).

## Tipagem estrita

src estava limpo no log antigo (`tsc-strict-3.txt`); sem tsserver nem tsc rodados agora. Imports dos arquivos divididos gerados por script e checados só por leitura. Resta o erro de `CompactionSettings` (ripple abaixo).

## Ripples

1. packages/ai/src/api/lazy.ts | em `forwardStream`, `target.end(result)` sem checar | adicionar antes `if (result === undefined) throw new Error("The provider stream ended without a final message");` | causa-raiz do hang; `completeSimple` (resumo) e `fetchDeferred` (poll) ainda travam com um `Models` que nunca resolve `result()`.
2. packages/durable/src/harness/types.ts | `CompactionSettings` | `{ [K in keyof CompactionPolicy]?: CompactionPolicy[K] | undefined } & { modelOverrides?: … }` (ADR-0037) | `compactionFields`/`compactionPolicy` tratam undefined como ausente; `settings-and-migrations.test.ts` (~l.190) usa `enabled: undefined`.
3. packages/durable/src/index.ts | import dos tipos `GenerationCheckpoint/Input/Result` de `./harness/model-requests/generation.ts` | importar de `./harness/model-requests/generation/types.ts` e remover o reexport | divisão.
4. packages/durable/src/harness/scheduling/**/submissions.ts (importador de `startRun`) e registry.ts | import de `generation.ts` | `startRun` de `generation/run.ts`; `GenerationTask` segue em `generation.ts` | idem, depois remover reexports marcados `epic-integration`.

Total: 4 ripples.

## Linhas de CHANGELOG (packages/durable, ### Fixed)

- Fixed a generation hanging forever when a model stream ends without a final event; it now ends the attempt as a retryable error.
- Fixed the summarization request sending `maxTokens: 0` when `reserveTokens` is 0.
- Fixed summarization cutting tool results inside a surrogate pair.

## Docs a corrigir

Nenhum verificado.

## O que não foi feito

- Testes não lidos inteiros: generation.test.ts (parcial), compaction (suporte/settings/selection), context (trechos); test/tool-search e demais testes de model-requests não lidos. Defeitos de teste ali podem restar.
- Achados herdados (`plano-remediacao-2026-11-27.md`) não conferidos.
- Candidatos a teste de propriedade: fast-check não verificado.
- Nada executado (tsc, vitest, estrutura): OWNER RULE.
