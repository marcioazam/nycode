# U06-F2E: revisão de packages/ai (src/api raiz e subdiretórios azure, google, cloudflare, images, classifiers, system-one; testes)

Lane F2-E da fase 2 de `packages/ai`. Caminhos próprios: `packages/ai/src/api/*.ts` (raiz) e
`packages/ai/src/api/{azure,google,cloudflare,images,classifiers,system-one}/**`; testes `packages/ai/test/api/*.test.ts`
(raiz) e `packages/ai/test/api/{simple-options,transform-messages,adapter-contract,azure,google,cloudflare,images,classifiers,system-one}/**`.
Prefixo: `U06-F2E`. OWNER RULE: nada foi executado (sem testes, tsc, build, estrutura).

## Inventário

Código-fonte (linhas depois das edições; todos lidos por inteiro).

| Arquivo | Linhas | Lido | Achados |
| --- | --- | --- | --- |
| src/api/constrained-sampling.ts | 429 | sim | 004 |
| src/api/github-copilot-headers.ts | 37 | sim |  |
| src/api/lazy.ts | 140 | sim |  |
| src/api/simple-options.ts | 148 | sim | 001, 002 |
| src/api/strict-tool-limits.ts | 51 | sim |  |
| src/api/transform-messages.ts | 344 | sim | 003 |
| src/api/azure/azure-openai-config.ts | 112 | sim | 005, 006 |
| src/api/azure/azure-openai-responses.lazy.ts | 4 | sim |  |
| src/api/azure/azure-openai-responses.ts | 299 | sim | 007 |
| src/api/classifiers/classifier-shared.ts | 138 | sim | 008 |
| src/api/classifiers/llama-cpp-classify.lazy.ts | 6 | sim |  |
| src/api/classifiers/llama-cpp-classify.ts | 469 | sim | 009, 010 |
| src/api/classifiers/openai-decisions.lazy.ts | 6 | sim |  |
| src/api/classifiers/openai-decisions.ts | 193 | sim | 011 |
| src/api/cloudflare/cloudflare-ai-binding.ts | 90 | sim |  |
| src/api/cloudflare/cloudflare.ts | 19 | sim |  |
| src/api/google/google-generative-ai.lazy.ts | 4 | sim |  |
| src/api/google/google-generative-ai.ts | 232 | sim | 016, 017, 018 |
| src/api/google/google-shared.ts | 600 | sim | 016, 017, 019 |
| src/api/google/google-stream.ts (novo) | 220 | sim | 018 |
| src/api/google/google-vertex.lazy.ts | 4 | sim |  |
| src/api/google/google-vertex.ts | 343 | sim | 018, 019 |
| src/api/images/openrouter-images.lazy.ts | 6 | sim |  |
| src/api/images/openrouter-images.ts | 195 | sim | 012, 013 |
| src/api/system-one/cloudflare-workers-ai-system-one.lazy.ts | 6 | sim |  |
| src/api/system-one/cloudflare-workers-ai-system-one.ts | 57 | sim | 015 |
| src/api/system-one/system-one-shared.ts | 246 | sim | 014 |
| src/api/system-one/typesafe-system-one.lazy.ts | 6 | sim |  |
| src/api/system-one/typesafe-system-one.ts | 34 | sim | 015 |

Testes: 37 arquivos (todos lidos; os de `adapter-contract/streaming-tool-arguments`, `google/*`, `system-one/*`,
`classifiers/*` e `images/*` por inteiro ou nos trechos que exercem código alterado), nenhum acima de 800 linhas
(maior: `adapter-contract/cache-retention.test.ts`, 631). Novo teste: `simple-options/thinking-budgets.test.ts` (69).

## Achados

Severidade | arquivo | evidência | correção | estado. Todos "corrigido" (provas na seção TDD; nada foi executado, OWNER RULE).

| Id | Sev. | Arquivo:linha (antes) | Evidência | Correção | Estado |
| --- | --- | --- | --- | --- | --- |
| U06-F2E-001 | medium | simple-options.ts `thinkingBudgetForLevel` | `customBudgets?.[level] ?? DEFAULT[level]!`: um nível presente com `undefined` (chamador JS) devolvia `undefined` como orçamento | `customBudgets?.[level] ?? DEFAULT_THINKING_BUDGETS[level]` com `DEFAULT_THINKING_BUDGETS: Required<ThinkingBudgets>`, sem `!` | corrigido |
| U06-F2E-002 | low | simple-options.ts `buildBaseOptions` | lista de chaves repetida à mão; `samplingParams`/`apiKey` entravam como `undefined` (viola ADR-0037) | rest-destructure que remove os campos só do simple; spreads condicionais | corrigido |
| U06-F2E-003 | low | transform-messages.ts | casts redundantes, `thoughtSignature` apagado com `delete`-por-atribuição, laços por índice sem guarda | desestruturação, `for...of`/`.entries()`, predicado de tipo `ToolCall` | corrigido |
| U06-F2E-004 | low | constrained-sampling.ts | `regexDefinition!`, retorno implícito de `normalizeStrictOptions`, opções `x?: T` recebendo `undefined` | helper `nonBlankGrammar`, tipo de retorno explícito, `StrictJsonSchemaOptions` alargado para `\| undefined` (leitores tratam undefined como ausente) | corrigido |
| U06-F2E-005 | high | azure-openai-config.ts | URL base com `user:senha@` era aceita e, se inválida, o texto cru (com a senha) ia na mensagem de erro; esquemas como `ftp:` passavam | `sanitizeErrorText(baseUrl, 200)` na mensagem; rejeita protocolo que não seja http(s) e credenciais embutidas | corrigido |
| U06-F2E-006 | low | azure-openai-config.ts | `/\/+$/` sobre texto de configuração (backtracking quadrático em `////…x`) e ramo morto `normalizedPath === "/"` | `stripTrailingSlashes` (linear, dono em `utils/text/text.ts`); ramo removido | corrigido |
| U06-F2E-007 | medium | azure-openai-responses.ts | `resolveDeploymentName` rodava fora do `try`: uma exceção virava rejeição não tratada em vez de evento `error`; `activeApiKey!`; `reasoningEffort` e `prompt_cache_key` entravam como `undefined` | movido para dentro do `try`; sem `!`; spreads condicionais; tipo `ReasoningEffort` como no irmão `openai-responses.ts` | corrigido |
| U06-F2E-008 | low | classifier-shared.ts | `httpError`/`timeoutError` com `as` e `options.timeoutMs!`; `signal` `undefined` no `fetch` | `Object.assign`, exportados; `signal ?? null`; sem `!` | corrigido |
| U06-F2E-009 | medium | llama-cpp-classify.ts | cópia própria de `HttpError`, `isRecord`, timeout e `/\/+$/`; `post` sem prazo total nem `signal ?? null` | reutiliza `classifier-shared.ts` e `stripTrailingSlashes`; `post` com `deadline`/`timeoutFailure()` | corrigido |
| U06-F2E-010 | high | llama-cpp-classify.ts `labelTokens` | consulta de rótulos compartilhada: a chamada B que entra numa consulta iniciada por A herdava o abort/timeout de A e falhava mesmo sem ter sido cancelada | B repete a consulta com a própria requisição, salvo se o próprio sinal abortou | corrigido |
| U06-F2E-011 | low | openai-decisions.ts | `/\/+$/` e checagem do 504 com cast que lançava em valor não objeto | `stripTrailingSlashes`; checagem sem cast | corrigido |
| U06-F2E-012 | medium | openrouter-images.ts `parseUsage` | custo recalculado à mão, sem preço escalonado (`calculateCost` já o faz) | usa `calculateCost` | corrigido |
| U06-F2E-013 | medium | openrouter-images.ts | resposta 200 sem `choices` dava "Cannot read properties of undefined"; destructure do data URL sem guarda | erro explícito "OpenRouter returned no choices for the image request"; guarda no destructure | corrigido |
| U06-F2E-014 | medium | system-one-shared.ts `ASSET_FORMATS` | objeto literal indexado por `mimeType` do chamador: `"constructor"`, `"toString"` achavam membros de `Object.prototype` e a requisição saía | `Map` | corrigido |
| U06-F2E-015 | low | typesafe-system-one.ts, cloudflare-workers-ai-system-one.ts | `/\/+$/` sobre URL de configuração | `stripTrailingSlashes` | corrigido |
| U06-F2E-016 | low | google-shared.ts `convertMessages` | ramo morto: pensamento de outro modelo virava texto puro, mas `transformMessages` já o descarta antes; `parameters as unknown` | ramo removido (comentário explica a invariante); cast removido; teste novo trava o comportamento | corrigido |
| U06-F2E-017 | low | google-generative-ai.ts, google-shared.ts | `match[1]` sem guarda, `responseId \|\|=`, `thinkingSignature: undefined`, `args` como `Record<string, any>`, `toolChoice`/`tools`/`apiKey` com `undefined`, cast `(error as { headers? })` | guardas explícitas, `JsonObject`, spreads condicionais, `Object.assign` | corrigido |
| U06-F2E-018 | medium | google-generative-ai.ts e google-vertex.ts | laço de stream de ~180 linhas idêntico nos dois adaptadores (regra de blocos assinados, ids de tool call, uso, motivo de parada); só o texto do erro diferia | `google/google-stream.ts` (`processGoogleStream`, move literal; rótulo do erro por parâmetro); adaptadores chamam-no | corrigido |
| U06-F2E-019 | high | google-vertex.ts `getGoogleBudget` | cópia sem o ramo `2.5-flash-lite`: `gemini-2.5-flash-lite` com reasoning `minimal` mandava `thinkingBudget: 128`, abaixo do mínimo 512 que o Google aceita (400) | `getGoogleBudget` único em `google-shared.ts` com tabela por família (ordem importa: flash-lite antes de flash); sem `!` | corrigido |
| U06-F2E-020 | low | adapter-contract/cache-retention.test.ts | 14 `: any`/`as any`; fixture com `constrainedSampling: { type: "json_schema" }` sem `strict` (escondida pelo `as any`) | tipos `AnthropicCachePayload`, `CompletionsToolsPayload`, helper `firstSystemCacheControl`; `normalizeContext(...)` no lugar do cast; fixture com `strict: "prefer"`; `.not.toBeNull()` virou `.toBeDefined()` | corrigido |
| U06-F2E-021 | low | adapter-contract/stream-idle-wiring.test.ts | o teste lê o código-fonte e exigia `withEnvStreamIdleTimeout(` em `google-generative-ai.ts` e `google-vertex.ts`; depois de 018 o laço está em `google-stream.ts` | lista passa a exigir `google/google-stream.ts` e checa que os dois adaptadores chamam `processGoogleStream(` | corrigido |

Falsificados (suspeitas investigadas e descartadas): em `lazy.ts`, `strict-tool-limits.ts`, `github-copilot-headers.ts`,
`cloudflare/*` e nos `*.lazy.ts` não há defeito (lidos por inteiro).

## TDD

Nada foi executado (OWNER RULE). Para cada defeito: teste escrito antes da correção e a falha esperada sem ela
(o orquestrador observa vermelho com a correção revertida e verde depois).

| Achado | Teste | Falha esperada sem a correção |
| --- | --- | --- |
| 001 | `simple-options/thinking-budgets.test.ts` "applies a custom budget and falls back to the default for a level set to undefined" | `thinkingBudgetForLevel("medium", custom)` devolve `undefined`; `toBe(DEFAULT_THINKING_BUDGETS.medium)` quebra |
| 002 | mesmo arquivo, "drops the simple-only fields and keeps absent keys absent" | guarda de regressão, provavelmente verde antes |
| 005 | `azure/azure-openai-base-url.test.ts` "does not echo URL credentials of an invalid base URL in the error" | `errorMessage` contém `top-secret-pass` |
| 005 | mesmo arquivo, "rejects a base URL that embeds credentials" | não lança; o cliente é construído |
| 005 | mesmo arquivo, "rejects a base URL that is not http or https" | não lança com `ftp://` |
| 010 | `classifiers/llama-cpp-classify.test.ts` "does not fail a call that shares label lookups with a call that was aborted" | a segunda chamada termina com `stopReason` "error" em vez de "stop" |
| 012 | `images/openrouter-images.test.ts` "prices the usage of the response from the model catalog" | guarda; verde antes se o preço não for escalonado |
| 013 | mesmo arquivo, "reports a 200 response without choices as an error" | mensagem "Cannot read properties of undefined", sem "no choices" |
| 014 | `system-one/typesafe-system-one.test.ts` "rejects a MIME type that names an Object.prototype member…" | o `fetch` é chamado e `stopReason` é "stop" |
| 016 | `google/google-shared/google-shared-signed-empty-blocks.test.ts` "does not send the readable thinking of a different model as text" | guarda da remoção do ramo morto; verde antes e depois (prova que era morto) |
| 019 | `google/google-thinking-level-map.test.ts` "uses the 512-token floor for Gemini 2.5 Flash-Lite minimal on Google Vertex" | `thinkingBudget` 128 em vez de 512 (a variante Google Generative AI já passava) |
| 019 | mesmo arquivo, "keeps the 128-token floor for Gemini 2.5 Flash minimal on $name" | guarda: flash continua em 128 |
| 018, 021 | `adapter-contract/stream-idle-wiring.test.ts` "wraps each adapter's stream loop" | com a lista antiga e sem a correção de teste, falha em `google-generative-ai.ts` (não contém mais `withEnvStreamIdleTimeout(`); os testes de stream do Google (`google-raw-stop-reason`, `google-signed-part-boundaries`, `google-stop-reason-continuation`) provam que o move é literal |

Testes novos: 17 casos em 15 definições `it` (5 em `thinking-budgets`, 3 azure, 1 llama, 2 images, 1 system-one,
2 `it.each` de 2 adaptadores em `thinking-level-map`, 1 em `google-shared-signed-empty-blocks`).

## Estrutura

Antes: 0 achados (nenhum arquivo acima de 800 linhas; todo diretório com no máximo 7 arquivos de código).
Depois (por contagem manual, scan não executado): 0. Novo arquivo `src/api/google/google-stream.ts` (220 linhas);
`src/api/google/` fica com 6 arquivos de código (`google-generative-ai`, `google-vertex`, `google-shared`,
`google-stream` e os dois `.lazy.ts`). Maior arquivo de código: `google-shared.ts` com 600 linhas; maior teste: 631.
Divisão de arquivo com importador externo: nenhuma (`google-stream.ts` só é importado pelos dois adaptadores).

## Mapa de renomeações

Nenhuma renomeação ou movimento de arquivo (a extração em `google-stream.ts` é edição própria, não movimento).

## Tipagem estrita

Antes: 124 erros nos meus caminhos (85 em `src`, 39 em `test`; base `/tmp/epic-strict.txt`, 2026-12-02 22:48).
Depois: 0 esperado, não medido (OWNER RULE). Dependência de um ripple: os erros de `ProviderRetryOptions`
(azure, classifier-shared, llama, openrouter-images, `retryGoogleRequest`) só somem com o ripple 1.

Escolha por tipo (ADR-0037):

| Tipo | Escolha | Motivo |
| --- | --- | --- |
| `StreamOptions`, `ProviderRequestOptions`, `GoogleOptions`, `GoogleVertexOptions`, `SimpleStreamOptions` (contrato público, `types.ts` fora do escopo) | `x?: T` mantido; spread condicional na chamada | espalhados sobre padrões e inspecionados por chave |
| `StrictJsonSchemaOptions` (meu) | alargado `\| undefined` | todo leitor trata `undefined` como ausente |
| `DEFAULT_THINKING_BUDGETS` | `Required<ThinkingBudgets>` | elimina o `!`; compatível com o tipo anterior |
| `ProviderRetryOptions` (`utils/retry`, de outro grupo) | ripple: alargar | todo leitor usa `??`/`=== undefined` |
| Acesso por índice | `for...of`/`.entries()`, `?.[0]`, ou lançamento explícito nos testes (`if (!request) throw`) | sem `!` nem `as` |
| Capturas de payload nos testes | `let x: T \| undefined;` sem inicializador | evita o estreitamento para `null` que levava ao `any` |

## Testes

Antes: não executado por mim; depois: não executado (OWNER RULE). Cobertura: não medida. Todo arquivo de código
tocado tem teste que o exerce; `google-stream.ts` é exercido por `google-raw-stop-reason`, `google-signed-part-boundaries`,
`google-stop-reason-continuation`, `adapter-contract/fetch-option` e `stream-idle-wiring`.

## Achados herdados

| Id | Marca no plano | Veredito | Evidência |
| --- | --- | --- | --- |
| S03R0-001 | FIXED `f3e3432f9` | corrigido de fato | `shouldStartNewGoogleTextBlock` usado em `google-stream.ts`; `test/api/google/google-signed-part-boundaries.test.ts` (4 casos, os dois adaptadores) |
| S03R0-007 | FIXED `49b11cf02` | corrigido de fato | `retryProviderRequest` + `networkError` em `llama-cpp-classify.ts`; teste "retries transient fetch network errors on completion requests" |

Os caminhos do plano (`packages/ai/src/api/google-vertex.ts`, `llama-cpp-classify.ts`) são anteriores à fase 1 de layout.

## Ripples fora do escopo

1. `packages/ai/src/utils/retry/provider-retry.ts` |  `maxRetries?: number;\n maxRetryDelayMs?: number;` e os demais campos opcionais de `ProviderRetryOptions` (`maxConnectionRetryDurationMs`, `signal`, `noRetryStatuses`, `onUnauthorized`, `onFallbackHttp`, `onRetry`) | os mesmos campos com `?: T \| undefined` | todo leitor trata `undefined` como ausente; os chamadores nos meus arquivos passam `options?.signal` etc.
2. `packages/ai/test/api/transform-messages/orphan-tool-result-and-retry-decision.test.ts` (meu, mas o segundo `describe` testa `utils/retry`, de outro grupo) | `describe("Typed RetryDecision, WebSocket 1009 fallback, content-filter guidance, and offline guards (Achado 22)"` | mover o bloco para `packages/ai/test/utils/retry/` (grupo dono) e deixar aqui só o `describe` de órfãos | duas responsabilidades num arquivo; não movi porque o destino não é meu
3. `packages/ai/CHANGELOG.md`: ver "Linhas de CHANGELOG".

## Linhas de CHANGELOG

`## [Unreleased]`:

- `### Fixed`
  - Fixed `thinkingBudgetForLevel` ignoring the default budget for a level set to `undefined`.
  - Fixed Azure OpenAI base URL validation: URL credentials and non-http(s) schemes are rejected and the invalid-URL error no longer echoes the URL.
  - Fixed Azure OpenAI Responses reporting a deployment-name failure as an unhandled rejection instead of an `error` event.
  - Fixed the llama.cpp classifier failing a call that joined a shared label lookup started by an aborted call.
  - Fixed System One image classification accepting a MIME type that names an `Object.prototype` member.
  - Fixed OpenRouter image generation crashing on a 200 response without `choices`.
  - Fixed Google Vertex sending a 128-token thinking budget for `gemini-2.5-flash-lite` at `minimal` (the model requires 512).
- `### Changed`
  - OpenRouter image usage cost now uses the model's tiered pricing.

## Docs a corrigir

Nenhum documento do pacote cita o que mudou. `docs/audits/plano-remediacao-2026-11-27.md` guarda os caminhos antigos como registro histórico.

## Candidatos a teste de propriedade

`fast-check` resolve a partir de `packages/ai` (hoist em `node_modules` da raiz), mas não está declarado em nenhum
`package.json` nem usado em `packages/ai`; não importei um pacote não declarado. Candidatos (o orquestrador declara a dependência):
`thinkingBudgetForLevel` (para qualquer mapa parcial de orçamentos o resultado é sempre um número e igual ao do mapa quando definido);
`transformMessages` (todo `toolResult` emitido tem `toolCall` anterior e ids únicos; nenhum pensamento de outro modelo sobrevive);
`foldUnsupportedKeywords`/`makeStrictJsonSchema` (determinismo e idempotência);
`appendGrammarToolInputJsonDelta`/`closeGrammarToolInputJson` (qualquer partição de um JSON válido reproduz o mesmo objeto);
`labelProbabilities` (soma 1 e valores em [0, 1]).

## O que não foi feito e por quê

- Nada foi executado (OWNER RULE): sem testes, tsc, cobertura, scan de estrutura. Vermelho/verde, contagem de erros estritos e cobertura ficam para o orquestrador.
- Não há validador de URL base comum ao pacote: só Azure (corrigido) e `nycode-messages` rejeitam credenciais embutidas; `baseUrl` de Google/Vertex não é validado. Seria uma regra nova e um dono novo; fica como recomendação.
- `lazy.ts`: um observador que lança causaria rejeição não tratada (baixa severidade, não provado).
- `labelTokenCache` (llama) cresce sem limite entre servidores e modelos (baixa).
- `makeJsonSchemaNodeStrict` recursivo sem limite de profundidade (baixa, não provado).
- Azure `onUnauthorized` ignora `recovered.baseUrl`; o irmão `openai-responses` o respeita. Decisão de projeto, não alterada.
- Duplicação residual: `createGrammarToolInputProperties` repete a regra de `inferGrammarInputProperty`; a composição de sinal e prazo se repete entre `post` (llama) e `postClassifierRequest` (`classifier-shared.ts`). Não unifiquei por risco sem execução.
- Leitura dos testes de `streaming-tool-arguments` (a partir da linha 140), `typesafe-system-one`, `cloudflare-workers-ai-system-one`, `openai-decisions` e `constrained-sampling` foi por trechos e por busca de padrões, não linha a linha.

## Diário

- Inventário feito; nenhum arquivo acima de 800 linhas; diretórios com no máximo 7 arquivos de código. Leitura começa.
- Base de tipagem estrita (não medida por mim, OWNER RULE): `/tmp/epic-strict.txt` (2026-12-02 22:48) tem 124 erros nos meus caminhos (85 em src, 39 em test); a lista por arquivo/linha guia as correções.
- Lidos e corrigidos: `simple-options.ts` (U06-F2E-001, 002), `transform-messages.ts` (U06-F2E-003), `constrained-sampling.ts` (U06-F2E-004), `lazy.ts`, `strict-tool-limits.ts`, `github-copilot-headers.ts` (sem achados). Próximo: classifiers, azure, cloudflare, images, system-one, google, depois testes.
- Lidos e corrigidos: `azure/*` (U06-F2E-005..007), `classifiers/classifier-shared.ts`, `llama-cpp-classify.ts` (U06-F2E-008..010), `openai-decisions.ts` (lido; só usa `/\/+$/`, a corrigir). Próximo: openai-decisions regexp, cloudflare, images, system-one, google, depois leitura dos testes e relatório completo.
- Lidos e corrigidos: `openai-decisions.ts` (U06-F2E-011), `cloudflare/*` (sem achados), `images/openrouter-images.ts` (U06-F2E-012, 013), `system-one/*` (U06-F2E-014, 015). Próximo: google (shared, generative-ai, vertex), depois leitura dos testes restantes e relatório final.
- 2026-12-03: google (shared, generative-ai, vertex, google-stream) e testes corrigidos (U06-F2E-016..021); testes restantes lidos; relatório completo. Falta só a passada final do biome.
