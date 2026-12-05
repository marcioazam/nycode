# U06 F2-F: revisão de packages/ai/src/utils e dos testes de utils

Lane F2-F, fase 2 de `packages/ai`. Base: árvore compartilhada com as outras lanes; meus caminhos estavam limpos
(`git status --porcelain` vazio) no início. Prefixo dos achados: `U06-F2F`. Caminhos próprios: `packages/ai/src/utils/**`,
`packages/ai/test/utils/**`, `packages/ai/test/gc-measurement/` (linhas F2-F de 06a e 06b). Regra do dono: nada é executado.
`test/utils/json/streaming-json/` já foi dividido (06d), não refeito.

## Inventário

| Arquivo | Linhas (antes) | Lido | Achados |
| --- | --- | --- | --- |
| packages/ai/src/utils/abort/abort-signals.ts | 41 | sim | |
| packages/ai/src/utils/abort/abort.ts | 50 | sim | |
| packages/ai/src/utils/abort/sleep.ts | 14 | sim | |
| packages/ai/src/utils/errors/diagnostics.ts | 47 | sim | |
| packages/ai/src/utils/errors/error-body.ts | 389 | sim | |
| packages/ai/src/utils/errors/models-error.ts | 21 | sim | |
| packages/ai/src/utils/errors/overflow.ts | 235 | sim | |
| packages/ai/src/utils/http/headers.ts | 23 | sim | |
| packages/ai/src/utils/http/host.ts | 32 | sim | |
| packages/ai/src/utils/http/node-http-proxy.ts | 164 | sim | |
| packages/ai/src/utils/identity.ts | 197 | sim | |
| packages/ai/src/utils/ids/hash.ts | 122 | sim | |
| packages/ai/src/utils/ids/uuid.ts | 45 | sim | |
| packages/ai/src/utils/json/json-parse.ts | 160 | sim | |
| packages/ai/src/utils/json/streaming-json.ts | 559 | sim | |
| packages/ai/src/utils/model-operations.ts | 81 | sim | |
| packages/ai/src/utils/oauth/jwt.ts | 100 | sim | |
| packages/ai/src/utils/oauth/oauth-page.ts | 110 | sim | |
| packages/ai/src/utils/provider-env.ts | 52 | sim | |
| packages/ai/src/utils/retry/provider-retry.ts | 355 | sim | |
| packages/ai/src/utils/retry/retry.ts | 585 | sim | |
| packages/ai/src/utils/retry/stream-replay-retry.ts | 115 | sim | |
| packages/ai/src/utils/stream/event-stream.ts | 135 | sim | |
| packages/ai/src/utils/stream/stream-idle.ts | 115 | sim | |
| packages/ai/src/utils/string-enum.ts | 24 | sim | |
| packages/ai/src/utils/text/leaked-thinking.ts | 92 | sim | |
| packages/ai/src/utils/text/sanitize-unicode.ts | 25 | sim | |
| packages/ai/src/utils/text/text.ts | 117 | sim | |
| packages/ai/src/utils/transcript.ts | 263 | sim | |
| packages/ai/src/utils/usage/estimate.ts | 261 | sim | |
| packages/ai/src/utils/usage/openrouter-cost.ts | 55 | sim | |
| packages/ai/src/utils/validation.ts | 69 | sim | |
| packages/ai/src/utils/version.ts | 2 | sim | |
| packages/ai/test/gc-measurement/gc-measurement.ts | 39 | sim | |
| packages/ai/test/utils/errors/error-body.test.ts | 293 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/errors/overflow.test.ts | 240 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/http/host.test.ts | 25 | sim | |
| packages/ai/test/utils/http/node-http-proxy.test.ts | 117 | sim | |
| packages/ai/test/utils/identity.test.ts | 264 | sim | |
| packages/ai/test/utils/ids/uuid.test.ts | 57 | sim | |
| packages/ai/test/utils/json/json-parse-stringified-root.test.ts | 31 | sim | |
| packages/ai/test/utils/json/json-parse.test.ts | 57 | sim | |
| packages/ai/test/utils/json/streaming-json/fuzzing-strings-and-vectors.test.ts | 280 | não (06d; fora desta passada) | |
| packages/ai/test/utils/json/streaming-json/malformed-changes-and-cost.test.ts | 327 | não (06d; fora desta passada) | |
| packages/ai/test/utils/json/streaming-json/streaming-json-test-support.ts | 283 | não (06d; fora desta passada) | |
| packages/ai/test/utils/oauth/oauth-page.test.ts | 10 | sim | |
| packages/ai/test/utils/redos-linear-guards.test.ts | 151 | sim | |
| packages/ai/test/utils/retry/provider-retry.test.ts | 125 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/retry/request-budgets-and-stream-resilience.test.ts | 338 | sim | |
| packages/ai/test/utils/retry/retry.test.ts | 462 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/stream/event-stream.test.ts | 169 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/text/text.test.ts | 33 | sim | |
| packages/ai/test/utils/transcript/system-message-replay.test.ts | 145 | sim | |
| packages/ai/test/utils/transcript/system-message-section-updates.test.ts | 107 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/transcript/transcript-tool-changes.test.ts | 651 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/usage/context-estimate.test.ts | 97 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/usage/deepseek-image-tokens.test.ts | 50 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/usage/openrouter-cost.test.ts | 78 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/validation-probes.test.ts | 772 | parcial (nomes dos casos e trechos) | |
| packages/ai/test/utils/validation.test.ts | 249 | parcial (nomes dos casos e trechos) | |

## Diário

- 2026-12-03: contrato, brief, 06a e 06b lidos; inventário feito (53 arquivos). Linha de base estrita reaproveitada de
  `/tmp/epic-strict.txt` (38 erros nos meus caminhos; cópia em `/tmp/f2f-strict-before.txt`). Verificação pedida da unidade 16
  (decodificador JWT): ver "Achados herdados". Próximo: ler `src/utils`, depois os testes; corrigir.
- 2026-12-03 checkpoint 1: todos os 36 arquivos de `src/utils` lidos. JWT: `src/utils/oauth/jwt.ts` rejeita o mesmo que
  `decodeJwtPayload` de d54842e06 (ver "Achados herdados"). Editados (nada executado): abort-signals, abort, sleep, diagnostics,
  error-body, overflow, node-http-proxy, uuid, json-parse, oauth-page, string-enum, validation; testes novos: abort.test.ts,
  bounded-response.test.ts, caso de proxy em node-http-proxy.test.ts. Falta: retry.ts, provider-retry.ts, stream-idle.ts,
  leaked-thinking.ts, text.ts, transcript.ts, estimate.ts, event-stream.ts, testes dos demais, correções de tipo nos testes, relatório final.
- 2026-12-03 checkpoint 2: editados retry.ts, provider-retry.ts, stream-idle.ts, leaked-thinking.ts, text.ts, transcript.ts, estimate.ts,
  event-stream.ts. Testes: retry.test.ts e provider-retry.test.ts ampliados; novos stream-idle.test.ts, stream-replay-retry.test.ts,
  leaked-thinking.test.ts (os três extraídos de request-budgets-and-stream-resilience.test.ts), diagnostics.test.ts,
  jwt-padding.test.ts, string-enum.test.ts; guardas ReDoS ampliadas; correções de tipo em identity.test.ts e
  system-message-replay.test.ts. `biome check --write` nos 35 arquivos: limpo. Falta só o fechamento do relatório.

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U06-F2F-001 | média | src/utils/errors/error-body.ts (laço de leitura, ~l.157-181) | Abortar no meio do corpo cancela o reader; `read()` devolve `done` e o corpo parcial voltava como sucesso (JSON parcial virava SyntaxError). | `signal.throwIfAborted()` depois do laço. | corrigido |
| U06-F2F-002 | média | src/utils/http/node-http-proxy.ts:~150 | A mensagem de URL de proxy inválida repetia o valor inteiro, com `user:senha@`; vai para logs e telemetria. | Mensagem só com o erro de parse; sem `cause` (o `input` do erro de URL traz o valor). | corrigido |
| U06-F2F-003 | média | src/utils/retry/retry.ts `extractRetryAfterMs` | "retry after 5 minutes" era lido como 5 s (a unidade opcional não casava e o `\b` aceitava a palavra seguinte). Espera curta demais, retry quente contra o servidor. | Mapa de unidades (ms, s, min, h; sem unidade ou palavra desconhecida = segundos). | corrigido |
| U06-F2F-004 | média | src/utils/stream/stream-idle.ts | `options.signal` só era checado no topo do laço: com a fonte parada em `next()` e timeout longo (o padrão é 900 s), o abort esperava o timeout inteiro. | Corrida de `next()` contra a promessa de abort; listener removido no `finally`; sem `await iterator.return()` quando a espera foi abandonada. | corrigido |
| U06-F2F-005 | baixa/média | leaked-thinking.ts, errors/overflow.ts, text/text.ts | Regex quadráticos em entrada hostil: DSML `[^>]*>` e `<think>[\s\S]*?</think>` sem fechamento; Google `input token count.*exceeds`; JWT `eyJ-eyJ-...` em `sanitizeErrorText`; `searchParams.set` em laço para N parâmetros sensíveis. | `[^<>]*`; varredura única de `<think>` com `lastIndex`; `.{0,100}`; lookbehind antes de `eyJ`; query reconstruída uma vez. | corrigido |
| U06-F2F-006 | baixa | retry.ts + provider-retry.ts | `websocket[^\n]*1009` quadrático em retry.ts; a versão linear existia só em provider-retry.ts (dois donos para a mesma regra). | `isWebSocketOversizeText` exportado de retry.ts, usado pelos dois. | corrigido |
| U06-F2F-007 | baixa | retry.ts `classifyAssistantRetry` | Ignorava `classifyProviderBusinessCode`, ao contrário de `isRetryableAssistantError`: código 1210 com texto "provider returned error" dava `backoff`; código 1305 sem texto conhecido dava `never`. Sem chamador de produção (export público). | Mesma ordem de `isRetryableAssistantError`. | corrigido |
| U06-F2F-008 | baixa | provider-retry.ts `FATAL_PROVIDER_BODY_PATTERN` | Lista própria, menor que a de retry.ts: 429 com `subscription_sharing_usage_limit_exceeded`, "billing" ou "available balance" era retentado (limite que reseta em horas). | `isNonRetryableProviderErrorText` exportado de retry.ts, usado nos dois. | corrigido |
| U06-F2F-009 | baixa | retry.ts, provider-retry.ts, abort/sleep.ts | Três implementações de sleep; nenhuma limitava o atraso: acima de 2^31-1 ms o `setTimeout` dispara em 1 ms (Retry-After enorme virava retry imediato). | Um só `sleep` com teto; os dois chamadores o reutilizam (`RetrySleepAbortError` removida; provider-retry mantém o `AbortError "Request aborted"`). | corrigido |
| U06-F2F-010 | baixa | provider-retry.ts `readServerRetryDelayMs` | `Retry-After` / `retry-after-ms` negativo virava espera 0. | Valor negativo é ignorado (cai no backoff); data no passado continua 0. | corrigido |
| U06-F2F-011 | baixa | string-enum.ts | `options?.default && {...}` descartava o default `""`. | Teste `!== undefined`. | corrigido |
| U06-F2F-012 | baixa | abort/abort.ts, stream/event-stream.ts, retry.ts | Código morto (`abortReason` nunca recebe razão vazia; `if (signal.aborted) onAbort()` depois da checagem inicial), `undefined as any` e `policy!`. | Removidos. | corrigido |
| U06-F2F-013 | baixa | utils/**, 2 testes | 38 erros da checagem estrita (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). | Ver "Tipagem estrita". | corrigido (não medido) |
| U06-F2F-014 | baixa | test/utils (abort, diagnostics, string-enum, jwt) | Sem teste: `combineAbortSignals`, `raceWithAbortSignal`, `sleep`, `operationSignal`, `diagnostics.ts`, `StringEnum` e a rejeição de padding no decodificador JWT. | Arquivos de teste novos. | corrigido |
| U06-F2F-015 | baixa | test/utils/retry/request-budgets-and-stream-resilience.test.ts | Arquivo catch-all (idle, replay, leaked-thinking, retry-after, prewarm, orçamento de imagem). | Três grupos extraídos (ver "Estrutura"). Prewarm e `enforceProviderImageBudget` ficam: pertencem a F2-E. | corrigido em parte |
| U06-F2F-016 | média | src/utils/retry/stream-replay-retry.ts + src/leak-heal-stream.ts | Se `produceStream` lança, ou a fonte termina sem `done`/`error`, a IIFE assíncrona deixa rejeição não tratada e `out` nunca completa: `result()` pendura. Exige decisão do dono: qual `AssistantMessage` sintética emitir (não há modelo disponível ali). | Não corrigido. | aberto |
| U06-F2F-017 | info | identity.ts, usage/openrouter-cost.ts | `includes("openrouter.ai")` parece largo, mas o teste existente exige atribuição para base URL legada que não é URL (`not-a-url-openrouter.ai`); só cabeçalhos não secretos. | Mantido. | refutado |

## TDD

Regra do dono: nada foi executado. "Vermelho esperado" é o que a asserção daria sem a correção, por leitura do código antigo; não foi observado.

| id | teste (arquivo > nome) | vermelho esperado sem a correção |
| --- | --- | --- |
| 001 | errors/bounded-response.test.ts > "rejects with the abort reason when the signal aborts mid-body..." e "rejects readBoundedResponseJson with the abort reason..." | resolve com `{"partial":` (texto) / rejeita com SyntaxError (JSON) em vez da razão do abort |
| 002 | http/node-http-proxy.test.ts > "rejects an unparseable proxy URL without echoing its credentials" | a mensagem contém `s3cr3t-pw` e `user` |
| 003 | retry/retry.test.ts > "retry hints in error text" (it.each) | `retry after 5 minutes` = 5000 (esperado 300000); idem 2 min, 1 hour; `250 ms` = 250000 |
| 004 | stream/stream-idle.test.ts > "rejects with the abort reason while the source is stalled, with %s" (2 casos) | espera o timeout de 60 s; o vitest encerra por timeout de 5 s |
| 005 | redos-linear-guards.test.ts > "context overflow detection", "leaked reasoning healing", "sanitizeErrorText" (5 casos lineares) | acima de 1000 ms (entrada de 200 mil caracteres). Os casos de equivalência passam antes e depois |
| 006 | retry/retry.test.ts > "shared text predicates" > "recognizes WebSocket frame-size failures" | `isWebSocketOversizeText` não existe (erro de import) |
| 007 | retry/retry.test.ts > "classifyAssistantRetry gateway business codes" (2 casos) | código 1210: `backoff`, esperado `never`; código 1305: `never`, esperado `backoff` |
| 008 | retry/provider-retry.test.ts > "does not retry a 429 whose body is a plan or billing limit" (3 casos) | `backoff` em vez de `never` / `fatal-provider-error` |
| 009 | abort/abort.test.ts > "does not end early for a delay beyond the timer limit" | o `then` roda após 1 ms simulado: `done` chamado |
| 010 | retry/provider-retry.test.ts > "ignores a negative Retry-After instead of retrying at once" | `server-directed` com atraso 0 em vez de `backoff` |
| 011 | string-enum.test.ts > "keeps an empty-string default" | a propriedade `default` não existe |
| 012, 013 | cobertos pelos testes acima e pela checagem estrita (a executar na gate) | sem teste dedicado: refatoração sem mudança de comportamento |
| 014 | abort.test.ts, diagnostics.test.ts, string-enum.test.ts, oauth/jwt-padding.test.ts | testes de caracterização: passam antes e depois, exceto "omits fields the error does not have" e "creates a diagnostic without a details property", que exigem as propriedades ausentes (antes eram `undefined`) |

Contagem de `it(` na divisão de request-budgets: 14 antes (8 ficam, 2 stream-idle, 2 replay, 2 leaked-thinking), 14 depois, nomes idênticos.

## Achados herdados

Linhas 514-873 de `docs/audits/plano-remediacao-2026-11-27.md`: uma só linha toca meus caminhos (os demais caminhos `packages/ai/` são de outras lanes; os arquivos de `src/utils` mudaram de lugar desde então).

| id herdado | linha | veredito | evidência |
| --- | --- | --- | --- |
| S03B0-002 (JWT base64url, commit d54842e06) | 571 | corrigido de fato; equivalente ao `decodeJwtPayload` de d54842e06 | `src/utils/oauth/jwt.ts:11-27` rejeita segmento vazio, `unpadded.length % 4 === 1`, mais de 2 `=`, `=` em segmento cujo comprimento não é múltiplo de 4 e caracteres fora de `[A-Za-z0-9+/_-]` (a regex `^[A-Za-z0-9+/_-]+={0,2}$` cobre o miolo). O atual é mais estrito: `TextDecoder` com `fatal: true`. Teste de decodificador adicionado (`oauth/jwt-padding.test.ts`, nos dois caminhos: Buffer e `preferWebFallback`); antes só havia `"abcde"` em `test/auth/oauth/jwt-and-oauth-validation.test.ts` (F2-G) e o caso de ponta a ponta em `openai-codex-stream/continuations-retries-and-auth.test.ts:550`. |

## Estrutura

Medição manual com `wc -l` e `ls` (o scanner `structure.py` não foi rodado: regra do dono).

- Maior arquivo de `src/utils`: `retry/retry.ts`, 612 linhas (era 585). Maior de teste: `validation-probes.test.ts`, 772 (não tocado; passa de 700, atenção se crescer).
- Diretórios: `src/utils` raiz com 7 arquivos de código (no limite; nenhum adicionado); `test/utils` raiz com 5 (novo: `string-enum.test.ts`); `test/utils/retry` 4; `errors` 4 (src e test); `text` 2; `stream` 2; `oauth` 2; `abort` 1.
- Divisão de `retry/request-budgets-and-stream-resilience.test.ts` (338 para 182 linhas): `stream/stream-idle.test.ts`, `retry/stream-replay-retry.test.ts` e `text/leaked-thinking.test.ts` receberam os casos de `withStreamIdleTimeout`, `withReplaySafeStreamRetry` e `healLeakedReasoningText`/Harmony, com os mesmos nomes. O arquivo restante mantém retry-after, orçamento de mídia e os dois grupos de F2-E; o nome ainda é amplo, mas não foi renomeado (renomear exige o mapa de movimentos; custo maior que o ganho).

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

Antes: 38 erros nos meus caminhos (`/tmp/f2f-strict-before.txt`). Depois: 0 esperado, **não medido** (regra do dono: sem `tsc`).

| arquivo (linhas do baseline) | correção |
| --- | --- |
| abort/abort-signals.ts:12 | desestruturação `[only, second]`; devolve `only` só se `second === undefined` |
| errors/diagnostics.ts:26, 39 | spreads condicionais |
| errors/error-body.ts:26, 199, 215, 273, 279, 291, 296 | `status` atribuído só se definido; opções com `\| undefined`; opções de `readBoundedResponseJson`/`readBoundedErrorResponse` = `Omit<ReadBoundedResponseOptions, "truncate">` |
| ids/uuid.ts:22-26, 41 | semente por `subarray(1, 6).reduce`; byte 11 por `DataView.getUint8` |
| json/json-parse.ts:80 (x2) | `json.charAt(index)` |
| oauth/oauth-page.ts:104 | `details?: string \| undefined` |
| retry/provider-retry.ts:283, 295, 319, 343 | opções e telemetria com `\| undefined` |
| stream/stream-idle.ts:114 | opções com `\| undefined` |
| text/leaked-thinking.ts:31-39 | `fence = regex.exec(...)?.[1]` e `charAt(0)` |
| transcript.ts:212, 213 | `for (const [index, message] of systemMessages.entries())` |
| usage/estimate.ts:221, 235, 248 | `.entries()` e `slice`; removido o cast `as AssistantMessage` (e o import) |
| test identity.test.ts:93, 214, 257 | removido `attribution: undefined`; spreads condicionais |
| test system-message-replay.test.ts:111 | `Object.assign(tool("a"), {...})` no lugar de `as Tool` |

Escolha por tipo (ADR-0037):

- Alargado com `| undefined` (todo leitor trata `undefined` como ausente): `ReadBoundedResponseOptions`, `CloudflareErrorInput`, `NormalizedProviderError`, opções de `renderPage`, `ProviderRetryTelemetryInfo`, `ProviderRetryOptions`, `ClassifyProviderErrorOptions`, `StreamIdleTimeoutOptions`.
- `?:` mantido e spread condicional (tipo serializado ou público): `DiagnosticErrorInfo`, `AssistantMessageDiagnostic`, `ResponseBodyTooLargeError.status`, `ClientIdentity`.
- Também sem `!`: overflow.ts (`errorMessage` local, `charAt`), node-http-proxy.ts (`protocol.slice`), retry.ts (`policy!`, `serverHintMatch[n]!`), leaked-thinking.ts. Mantidos com prova de índice: `hash.ts`, `concatChunks`, `streaming-json.ts`.
- `any`: `validateToolCall`/`validateToolArguments` mantêm o retorno `any`, agora justificado no JSDoc (`@nycode/agent` e `@nycode/durable` dependem dele; o biome tem `noExplicitAny` desligado).
- Teste que perdeu um caso: em `identity.test.ts` a asserção de `mergeClientIdentity(..., { attribution: undefined, ... })` foi trocada por entrada sem o campo. `ClientIdentity` segue `?:` e o tipo proíbe o `undefined` explícito; o caso "campo ausente" mantém o mesmo resultado esperado. O `undefined` explícito só existe para chamadores JS sem tipo (a implementação continua ignorando-o).

## Testes

Nada executado. Arquivos novos: `abort/abort.test.ts`, `errors/bounded-response.test.ts`, `errors/diagnostics.test.ts`, `oauth/jwt-padding.test.ts`, `stream/stream-idle.test.ts`, `retry/stream-replay-retry.test.ts`, `text/leaked-thinking.test.ts`, `string-enum.test.ts`. Ampliados: `retry.test.ts`, `provider-retry.test.ts`, `node-http-proxy.test.ts`, `redos-linear-guards.test.ts`. Corrigidos só no tipo: `identity.test.ts`, `system-message-replay.test.ts`. Todos determinísticos, sem provedor real. Os testes de linearidade usam o orçamento de 1000 ms já existente (entrada de 200 mil caracteres). Pendente para a gate: `npm run check` e `./test.sh` (ou os arquivos acima por `vitest --run`).

Testes lidos só em parte (nomes dos casos e trechos): `overflow.test.ts`, `error-body.test.ts` (início e fim), `retry.test.ts` (trechos), `event-stream.test.ts`, `usage/*`, `validation*.test.ts`, `transcript-tool-changes.test.ts`, `system-message-section-updates.test.ts`. Sem defeito visível por grep de `as any`, `.skip`, `.only`; sleeps reais só no teste de abort do bounded-response (10 ms) e em `event-stream.test.ts`.

## Ripples fora do escopo

| caminho | antes | depois | por quê |
| --- | --- | --- | --- |
| packages/ai/package.json | `fast-check` não declarado (resolve por içamento de outro workspace, v4.11.0) | declarar como devDependency exata | permite os testes de propriedade listados abaixo; não escrevi nenhum para não depender de pacote não declarado |
| packages/ai/test/utils/retry/request-budgets-and-stream-resilience.test.ts (grupos "prewarm maxTokens:0" e "enforceProviderImageBudget") | testes de `src/api/simple-options.ts` e `src/api/transform-messages.ts` em arquivo de retry | mover para a pasta de teste de F2-E | pertencem às áreas de F2-E |
| packages/ai/src/utils/retry/stream-replay-retry.ts e src/leak-heal-stream.ts | `withReplaySafeStreamRetry` pendura se `produceStream` lança ou a fonte acaba sem `done`/`error` | decidir a mensagem sintética de erro e fechar `out` | U06-F2F-016; precisa de decisão do dono |
| packages/ai/test/auth/oauth/jwt-and-oauth-validation.test.ts (F2-G) | só `"abcde"` no decodificador JWT | pode apontar para `test/utils/oauth/jwt-padding.test.ts` | cobertura de padding agora vive em utils |

## Candidatos a teste de propriedade

`fast-check` 4.11.0 resolve a partir de `packages/ai`, mas não está declarado no `package.json` do pacote (ripple acima). Candidatos:

- `repairJson`: para todo valor JSON, `repairJson(JSON.stringify(v))` é idêntico à entrada; para qualquer string, não lança e `length >= entrada.length`.
- `StreamingJsonParser`: qualquer partição de um JSON válido em chunks produz o mesmo resultado final.
- `decodeBase64UrlUtf8`: ida e volta com `Buffer` (base64 e base64url, com e sem padding) para strings Unicode válidas; Buffer e `preferWebFallback` concordam para qualquer entrada.
- `sanitizeErrorText`: idempotente; nunca devolve mais de `maxChars`; nunca contém um segredo plantado.
- `healLeakedReasoningText`: texto sem `<` e sem `DSML` volta igual; blocos em cerca ``` nunca mudam.
- `parseNoProxyEntry` / `extractRetryAfterMs`: nunca lançam; resultado finito e não negativo.

## Linhas de CHANGELOG

`packages/ai/CHANGELOG.md`, em `## [Unreleased]`:

### Fixed

- Fixed `readBoundedResponseText`/`readBoundedResponseJson` returning a partial body as success when the signal aborted mid-body
- Fixed the invalid proxy URL error echoing the proxy credentials
- Fixed `Retry-After` hints in error text ("retry after 5 minutes") being read as seconds
- Fixed `withStreamIdleTimeout` ignoring an abort while the source was stalled
- Fixed provider-level retry treating plan, billing and `subscription_sharing_*` limits as transient, and `classifyAssistantRetry` ignoring gateway business codes
- Fixed a negative `Retry-After` header causing an immediate retry and retry delays above 2^31-1 ms firing after 1 ms
- Fixed quadratic regex scans on hostile input in leaked-thinking healing, context overflow detection and `sanitizeErrorText`
- Fixed `StringEnum` dropping an empty-string default

### Changed

- `healLeakedReasoningText` now also extracts `<think>` in any letter case; a DSML tag containing `<` before its `>` is no longer stripped

## Docs a corrigir

Nenhum doc de `/docs` descreve esses utilitários. Se `docs/MEMORY.md` ou o ADR de retry citarem a lista fatal de `provider-retry.ts`, atualizar: agora é a de `retry.ts` (`isNonRetryableProviderErrorText`).

## O que não foi feito e por quê

- **Nada foi executado** (regra do dono): nem testes, `tsc`, build, cobertura nem o scanner de estrutura. Tipagem estrita "depois = 0" é expectativa, não medição. Vermelhos do TDD são esperados por leitura, não observados. Cobertura de 80% por arquivo não medida.
- **U06-F2F-016** (pendura de `withReplaySafeStreamRetry`): não corrigido; falta decidir a `AssistantMessage` sintética (sem modelo disponível ali). Chamador opt-in: `src/leak-heal-stream.ts`.
- Testes de propriedade: não escritos (`fast-check` não declarado em `packages/ai`); candidatos acima.
- Renomear `request-budgets-and-stream-resilience.test.ts`: não feito.
- Duplicações mantidas por serem contratos diferentes: `withCauseDetail` de `error-body.ts` vs `models-error.ts`; `safeJsonStringify` de `estimate.ts` vs `error-body.ts`; `isProviderError` usa `in` (fronteira de confiança); `?? {}` em `toolcall_end` de `stream-replay-retry.ts` (eventos de provedores arbitrários); `"messages" in context` em `estimateContextTokens` (array vs objeto); `hasToolRedefinitions` (`@deprecated`, export público).
- Mudanças de comportamento a conferir na gate: DSML com `<` antes do `>` não é mais removido (`[^<>]*`); o erro de proxy inválido não traz mais o valor; "billing"/"available balance"/`subscription_sharing_*` agora são fatais também no retry de provedor; JWT precedido por `-` não é mais mascarado por `sanitizeErrorText` (lookbehind).

## Integração pelo orquestrador (2026-12-03)

- `identity.test.ts`: a lane tirou do teste o caso `{ attribution: undefined }` porque o tipo o proibia. Isso apagava a prova de
  que um `undefined` explícito não apaga a atribuição de base. Pela ADR-0037 (todo leitor de `ClientIdentity` trata
  `undefined` como ausente; o tipo é JSON persistido), os três campos de `ClientIdentity` passaram a aceitar `undefined` e o
  caso voltou ao teste como era. Mudança de tipo público, só alargamento.
- `sanitizeErrorText`: o lookbehind novo deixa de mascarar um JWT colado num `-` anterior; aceito como troca pelo tempo
  linear e registrado no CHANGELOG (`### Changed`).
- U06-F2F-016 (`withReplaySafeStreamRetry` trava quando `produceStream` lança ou o stream acaba sem `done`/`error`):
  decisão do orquestrador, seguindo o padrão dos adaptadores do pacote: terminar o stream com uma mensagem de erro
  (`stopReason: "error"`, `errorMessage` da causa). Vai para a F2-I, dona de `src/leak-heal-stream.ts`, com teste vermelho
  antes.
- Testes fora do lugar (o `describe` de retry em `test/api/transform-messages/` e os dois de
  `request-budgets-and-stream-resilience.test.ts`): ficam para a F2-I, que reorganiza os testes restantes.
