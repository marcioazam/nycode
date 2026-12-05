# Merge origin/main -> epic/codebase-review-2026-12-01 — Lane M3-ai

- Base: `ca986040f`
- Ours (epic): `a33b036f3`
- Theirs (origin/main): `ab160f5f3`
- Escopo: `packages/ai/` (`src`, `test`, `catalog`; exceto `CHANGELOG.md` e `package.json`)
- Status: completo (35/35 itens de `M3-ai.tsv` resolvidos + imports/auto-merges correlatos em `packages/ai/`)

## Inventário

| path | status | resolução | destino |
| --- | --- | --- | --- |
| `packages/ai/catalog/providers/labs-cn/ant-ling.ts` | UU | resolvido: reescrita `modelsDevModels(ctx, "bailing", ...)` da main com imports divididos do épico | `packages/ai/catalog/providers/labs-cn/ant-ling.ts` |
| `packages/ai/catalog/providers/labs/mistral.ts` | UU | resolvido: remoção de `addMissing` / fallback manual `mistral-medium-3.5` da main com caminhos do épico | `packages/ai/catalog/providers/labs/mistral.ts` |
| `packages/ai/src/api/anthropic-messages.ts` | DU | portado e apagado com `rm`: `SseDecoder` com limite DoS em transport, `void (async () =>` e `onErrorResponse` em messages, preservação de `$schema` em `legacyInputSchema` | `packages/ai/src/api/anthropic/anthropic-messages.ts`, `anthropic-transport.ts`, `anthropic-convert.ts` |
| `packages/ai/src/api/azure/azure-openai-responses.ts` | UU | resolvido: `prepareResponsesPrompt` da main mantido com `buildResponsesOutputSchemaFormat`, `orderResponsesRequestPayload`, `azure-openai-config.ts` e `ReasoningEffort` do épico | `packages/ai/src/api/azure/azure-openai-responses.ts` |
| `packages/ai/src/api/bedrock-converse-stream.ts` | DU | portado e apagado com `rm`: `void (async () =>`, `supportsReasoningReplay === false` e `reasoning_effort` plano para modelos não-Claude/não-GPT | `packages/ai/src/api/bedrock/bedrock-converse-stream.ts`, `bedrock-request-messages.ts`, `bedrock-model-features.ts` |
| `packages/ai/src/api/classifiers/classifier-shared.ts` | UU | resolvido: `postClassifierRequest` delega para `postJsonRequest` (preserva `onResponse` antes da leitura do corpo); reexporta `httpError`, `isRecord`, `timeoutError` para `llama-cpp-classify.ts` | `packages/ai/src/api/classifiers/classifier-shared.ts`, `packages/ai/src/api/json-request.ts` |
| `packages/ai/src/api/google-generative-ai.ts` | DU | portado e apagado com `rm`: `void (async () =>`, `retryGoogleRequest(..., model, options)` e `promptFeedback`/`receivedChunkCount` no stream compartilhado | `packages/ai/src/api/google/google-generative-ai.ts`, `packages/ai/src/api/google/google-stream.ts` |
| `packages/ai/src/api/google/google-shared.ts` | UU | resolvido: imports divididos + `Api`, `XHIGH`, `formatGooglePromptBlockError`, novos `FinishReason`, `retryGoogleRequest` com `onErrorResponse`; removida duplicação de `getGoogleBudget` gerada no auto-merge | `packages/ai/src/api/google/google-shared.ts` |
| `packages/ai/src/api/google/google-vertex.ts` | UU | resolvido: mantida chamada a `processGoogleStream` (com `promptFeedback` portado em `google-stream.ts`), removido import não usado `formatGooglePromptBlockError` | `packages/ai/src/api/google/google-vertex.ts`, `packages/ai/src/api/google/google-stream.ts` |
| `packages/ai/src/api/images/openrouter-images.ts` | UU | resolvido: reescrita `POST /api/v1/images` da main com imports divididos do épico; ajustados `openrouter-images-shared.ts` (`noUncheckedIndexedAccess` + `types/*.ts`) e `openrouter-chat-images.ts` (`types/*.ts`) | `packages/ai/src/api/images/openrouter-images.ts`, `openrouter-images-shared.ts`, `openrouter-chat-images.ts` |
| `packages/ai/src/api/lazy.ts` | UU | resolvido: mantidos guarda `result === undefined` do épico e medição `streamMs`/`firstTokenMs` sob `finishedStream` da main | `packages/ai/src/api/lazy.ts` |
| `packages/ai/src/api/mistral-conversations.ts` | DU | portado e apagado com `rm`: `void (async () =>`, `SseDecoder` com `MAX_MISTRAL_EVENT_CHARS` e limpeza de abort, remoção de `case "error"` em `mapChatStopReason` | `packages/ai/src/api/mistral/mistral-conversations.ts`, `mistral-sse.ts`, `mistral-stream-consume.ts` |
| `packages/ai/src/api/nycode/nycode-messages.ts` | UU | resolvido: `SseDecoder` com `MAX_SSE_CHARS` e `oversizedSseError`, cancelamento de reader por `AbortSignal`, validação `parseNycodeMessagesEvent` e skip de eventos `null` (`#12224`) | `packages/ai/src/api/nycode/nycode-messages.ts`, `packages/ai/src/utils/sse.ts` |
| `packages/ai/src/api/openai-codex-responses.ts` | DU | portado e apagado com `rm`: `void (async () =>`, `prepareResponsesPrompt(..., effortBaseline: "initial")`, `SseDecoder` com `MAX_SSE_PENDING_EVENT_CHARS` + `CodexProtocolError`, remoção de `max_output_tokens` em `requestBodyWithoutInput` | `packages/ai/src/api/openai-codex/openai-codex-responses.ts`, `request/request-body.ts`, `response/sse-stream.ts`, `websocket/websocket-continuation.ts` |
| `packages/ai/src/api/openai-completions.ts` | DU | portado e apagado com `rm`: `void (async () =>`, `applyStreamedReplayData`/`reasoning_opaque`, `onErrorResponse` via `buildRetryOptions`, OpenRouter `nativeFinishReason`, mapeamento legado `ant-ling` -> `deepseek`, delegação de `reasoning-details.ts` | `packages/ai/src/api/openai/openai-completions.ts`, `completions/{build-params,compat,convert-messages,reasoning-details}.ts`, `request/openai-request-options.ts`, `openai-completions-reasoning.ts` |
| `packages/ai/src/api/openai-responses-shared.ts` | DU | portado e apagado com `rm`: `prepareResponsesPrompt`, `renderResponsesTranscript`, `effortBaseline: "initial"`, `replayedCall` com `status: "completed"` e spread opcional seguro; reexportado na fachada | `packages/ai/src/api/openai/openai-responses-shared.ts`, `packages/ai/src/api/openai/responses/convert-messages.ts` |
| `packages/ai/src/api/openai/openai-responses.ts` | UU | resolvido: `prepareResponsesPrompt` + imports de `request-payload.ts`; corrigido erro de sintaxe de auto-merge em `buildRetryOptions(..., onErrorResponse)` | `packages/ai/src/api/openai/openai-responses.ts`, `request/openai-request-options.ts` |
| `packages/ai/src/api/system-one/system-one-shared.ts` | UU | resolvido: imports divididos do épico + imports `openrouter-cost.ts` da main | `packages/ai/src/api/system-one/system-one-shared.ts` |
| `packages/ai/src/auth/oauth/openai-codex.ts` | UU | resolvido: mantida remoção do `_randomBytes` morto do épico (main só adicionava `void` ao import dinâmico morto) | `packages/ai/src/auth/oauth/openai-codex.ts` |
| `packages/ai/src/models.ts` | UU | resolvido: restaurada fachada de 27 linhas do épico; portado delta de precificação `imageOutput` da main em `model-cost.ts` | `packages/ai/src/models.ts`, `packages/ai/src/model-runtime/model-cost.ts` |
| `packages/ai/src/providers/openrouter.ts` | UU | resolvido: mantidos imports em subdiretórios do épico + `openrouterChatImagesApi` da main | `packages/ai/src/providers/openrouter.ts` |
| `packages/ai/src/types.ts` | DU | portado e apagado com `rm`: deltas de `KnownImageApi`, `KnownClassifierApi`, `onResponse`, `ClassifierOptions.sessionId`, `ImagesOptions.{aspectRatio,size,sessionId}`, `Usage.{imageOutput,firstTokenMs,streamMs}`, `ClassifierResult.responseId`; repontados 7 arquivos `A` em `src/` e 13 testes | `packages/ai/src/types/{model-types,request-options,messages,images-and-classifiers}.ts` |
| `packages/ai/src/utils/retry/provider-retry.ts` | UU | resolvido: imports divididos do épico (`abort`, `sleep`, `error-text`) + `ProviderResponse` e `headersToRecord` da main | `packages/ai/src/utils/retry/provider-retry.ts` |
| `packages/ai/src/utils/retry/retry.ts` | UU | resolvido: combinada regex linear (`#535`) da main com captura de unidade `(?:\s*([a-z]+))?` + `retryAfterUnitMs` do épico | `packages/ai/src/utils/retry/retry.ts` |
| `packages/ai/test/api/google/google-thinking-level-map.test.ts` | UU | resolvido: mantidos casos `it.each(googleAdapters)` do épico e casos Vertex `xhigh` + `2.5-flash-lite` da main | `packages/ai/test/api/google/google-thinking-level-map.test.ts` |
| `packages/ai/test/api/images/openrouter-images.test.ts` | UU | resolvido: reescrita `POST /api/v1/images` da main com imports divididos de `src/types/*.ts` | `packages/ai/test/api/images/openrouter-images.test.ts` |
| `packages/ai/test/auth/oauth/authorization-code/oauth-callback-server.test.ts` | UU | resolvido: mantidos `connect` e `createConnection` de `"node:net"` | `packages/ai/test/auth/oauth/authorization-code/oauth-callback-server.test.ts` |
| `packages/ai/test/catalog/sources/together-model-generation.test.ts` | UU | resolvido: asserções atualizadas de Together da main usando `requireModel(models, id)` do épico | `packages/ai/test/catalog/sources/together-model-generation.test.ts` |
| `packages/ai/test/models-runtime.test.ts` | DU | portado e apagado com `rm`: teste de precificação `imageOutput` em `calculateCost` | `packages/ai/test/models/models-runtime/providers-and-catalogs.test.ts` |
| `packages/ai/test/openai-codex-stream.test.ts` | DU | portado e apagado com `rm`: testes `#12269`/`#12361` de baseline de `reasoning.effort` em SSE e WebSocket | `packages/ai/test/api/openai-codex/openai-codex-stream/{request-options,websocket-lifetime-and-deltas}.test.ts` |
| `packages/ai/test/openai-completions-tool-choice.test.ts` | DU | portado e apagado com `rm`: teste strict (`deepseek-v4-pro`) + Groq não-strict e testes Ant Ling (`Ling-3.1-flash`, `deepseek`, equivalência `ant-ling`, toggle thinking) | `packages/ai/test/api/openai/openai-completions/tools/tool-choice/{openai-completions-tool-choice-and-strict-mode,openai-completions-provider-request-fields}.test.ts` |
| `packages/ai/test/stream.test.ts` | DU | portado e apagado com `rm`: atualização de model IDs Cloudflare (`glm-5.3`), Mistral (`mistral-medium-latest`, `ministral-14b-latest`) e Ant Ling (`Ling-3.1-flash`) | `packages/ai/test/provider-conformance/stream-lifecycle/stream/{major-providers,open-model-hosts}.test.ts` |
| `packages/ai/test/total-tokens.test.ts` | DU | portado e apagado com `rm`: atualização de model IDs Anthropic (`claude-sonnet-4-6`), Cloudflare (`glm-5.3`), Mistral (`mistral-medium-latest`) e OpenRouter (`google/gemini-3.8-flash`) | `packages/ai/test/provider-conformance/usage-and-limits/total-tokens/{api-key-providers,plans-gateways-and-subscriptions}.test.ts` |
| `packages/ai/test/track2-resilience-and-budgets.test.ts` | DU | portado e apagado com `rm`: 5 asserções de `extractRetryAfterMs` + teste de tempo linear contra backtracking | `packages/ai/test/utils/retry/retry-after-and-media-overflow.test.ts` |
| `packages/ai/test/utils/retry/provider-retry.test.ts` | UU | resolvido: mantidos blocos do épico + bloco `#12376` (`provider request error responses`) da main; corrigido import `ProviderResponse` | `packages/ai/test/utils/retry/provider-retry.test.ts` |

## Decisões

1. **`packages/ai/src/utils/retry/retry.ts` (regex `Retry-After`)**: combinado o prefixo linear-time da main (`#535`: `(?:[:=]\s*|\s+(?:[:=]\s*)?)`) com a captura opcional de unidade do épico (`(?:\s*([a-z]+))?` + `retryAfterUnitMs`). Motivo: evita ReDoS (validado pelos novos testes em `retry-after-and-media-overflow.test.ts`) sem perder o suporte do épico a unidades além de segundos.
2. **`packages/ai/src/utils/sse.ts` e 4 adaptadores SSE (`nycode-messages`, `mistral-sse`, `anthropic-transport`, `openai-codex/response/sse-stream`)**: adicionado parâmetro opcional `SseDecoderOptions` (`maxEventChars`, `createOversizedError`) ao `SseDecoder` da main mantendo `new SseDecoder()` compatível. Motivo: adota o decodificador unificado da main sem regredir os limites anti-DoS (`MAX_SSE_CHARS` / `MAX_MISTRAL_EVENT_CHARS` / `MAX_SSE_EVENT_CHARS` / `MAX_SSE_PENDING_EVENT_CHARS`) e o cancelamento de `reader` por `AbortSignal` do épico.
3. **`packages/ai/src/api/nycode/nycode-messages.ts` (eventos `null`, `#12224`)**: mantida a validação de protocolo `parseNycodeMessagesEvent` do épico com guarda explícita `if (parsed === null) return undefined;` antes da validação. Motivo: preserva a semântica publicada da main (`#12224` ignora eventos `null`) sem abrir mão da validação estrutural do épico.
4. **`packages/ai/src/auth/oauth/openai-codex.ts` (`_randomBytes`)**: mantida a remoção do épico. Evidência: a main apenas acrescentava `void` para suprimir lint de um import dinâmico morto que o épico já havia removido.
5. **`packages/ai/src/api/classifiers/classifier-shared.ts` e `json-request.ts`**: consolidado `postClassifierRequest` sobre `postJsonRequest` (semântica da main de chamar `onResponse` antes de ler o corpo) e exportados `httpError`/`timeoutError` sem `as` casts e compatíveis com `exactOptionalPropertyTypes` (`ADR-0037`); `classifier-shared.ts` reexporta `httpError`, `isRecord` e `timeoutError` para manter `llama-cpp-classify.ts` intacto.
6. **`packages/ai/src/api/openai/completions/reasoning-details.ts` e `openai-completions-reasoning.ts`**: `reasoning-details.ts` reexporta os helpers puros de `../../openai-completions-reasoning.ts` (adicionado pela main e testado diretamente por `test/openai-completions-reasoning.test.ts`) e define `ChatCompletionAssistantMessageParamWithReasoning` com `reasoning_opaque?: string`; ajustado `fillMissingCommonReasoningDetailFields` para `exactOptionalPropertyTypes`.
7. **`packages/ai/src/api/google/google-shared.ts` (`getGoogleBudget` duplicado pelo auto-merge)**: removida a definição duplicada (erro `lint/suspicious/noRedeclare` detectado pelo Biome) e unificada a tabela compacta `GOOGLE_BUDGETS_BY_FAMILY` do épico (`Record<keyof ThinkingBudgets, number>`) com o clamping `resolvedLevel === "xhigh" ? "high" : resolvedLevel` da main.
8. **Correções de erros silenciosos de auto-merge em `packages/ai/`**:
   - `packages/ai/src/api/openai/openai-responses.ts`: corrigida sintaxe inválida no auto-merge (`onErrorResponse:` solto na chamada de `buildRetryOptions`) adicionando 3o parâmetro opcional `onErrorResponse` em `packages/ai/src/api/openai/request/openai-request-options.ts`.
   - `packages/ai/test/api/adapter-contract/fetch-option.test.ts`: corrigidos imports corrompidos pelo auto-merge (`as streamOpenAICodexResponses as generateOpenRouterChatImages` e módulos trocados entre `openrouter-chat-images.ts` e `openai-codex-responses.ts`).
   - Repontados 7 arquivos `A` em `packages/ai/src/` e 13 arquivos de teste em `packages/ai/test/` que ainda importavam caminhos removidos (`src/types.ts` e `src/api/*.ts` antigos), garantindo 0 `UNRESOLVED` e 0 `MISSING` em todo `packages/ai/`.

## Arquivos apagados com rm

Caminhos antigos de 14 linhas `DU` removidos com `rm` (para `git rm` pelo orquestrador):

- `packages/ai/src/api/anthropic-messages.ts`
- `packages/ai/src/api/bedrock-converse-stream.ts`
- `packages/ai/src/api/google-generative-ai.ts`
- `packages/ai/src/api/mistral-conversations.ts`
- `packages/ai/src/api/openai-codex-responses.ts`
- `packages/ai/src/api/openai-completions.ts`
- `packages/ai/src/api/openai-responses-shared.ts`
- `packages/ai/src/types.ts`
- `packages/ai/test/models-runtime.test.ts`
- `packages/ai/test/openai-codex-stream.test.ts`
- `packages/ai/test/openai-completions-tool-choice.test.ts`
- `packages/ai/test/stream.test.ts`
- `packages/ai/test/total-tokens.test.ts`
- `packages/ai/test/track2-resilience-and-budgets.test.ts`

## Ripples fora do escopo

| path | exact old text | exact new text | why |
| --- | --- | --- | --- |
| `packages/ai/src/models.generated.ts` | (arquivo gerado pelo catálogo; não editado à mão) | regenerar catálogo (`npm run generate-models` / gerador de `packages/ai/catalog/`) no ponto de drenagem | Conflitos resolvidos em `packages/ai/catalog/providers/labs-cn/ant-ling.ts` e `packages/ai/catalog/providers/labs/mistral.ts` alteram a geração do catálogo; regra da lane proíbe rodar o gerador ou editar `models.generated.ts` à mão |
| `bench/tests/classify/test_scope.py` | `"packages/ai/src/api/anthropic-messages.ts",` | `"packages/ai/src/api/anthropic/anthropic-messages.ts",` | Caminho antigo DU removido; atualizar se o teste de escopo do bench validar caminhos existentes |
| `packages/coding-agent/docs/message-types.md` | `[`packages/ai/src/types.ts`](https://github.com/marcioazam/Nycode/blob/main/packages/ai/src/types.ts)` | referenciar `packages/ai/src/types/` (ex.: `messages.ts`) | `packages/ai/src/types.ts` foi removido no épico |
| `packages/coding-agent/docs/session-format.md` | `[`packages/ai/src/types.ts`](https://github.com/marcioazam/Nycode/blob/main/packages/ai/src/types.ts)` | referenciar `packages/ai/src/types/` (ex.: `messages.ts`) | `packages/ai/src/types.ts` foi removido no épico |
| `packages/ai/src/api/` e `packages/ai/test/` (pós-merge, arquivos `A` da main) | 8 arquivos `A` novos da main na raiz de `packages/ai/src/api/` (total 15 arquivos) e novos testes `A` na raiz de `packages/ai/test/` (total 17 arquivos) | avaliar organização em subdiretórios após o merge se o lint estrutural exigir <=7 arquivos fora de `structure-upstream.txt` | Arquivos `A` da main não constavam em `M3-ai.tsv` e já têm importadores apontando para esses caminhos; não foram movidos para evitar quebrar outras lanes |

## Não resolvido

Nenhum.

## Diário

- 2026-12-04: Relatório inicial criado com inventário dos 35 arquivos (21 UU, 14 DU). Próximo: resolver grupo 1 (catalog + small UU files).
- 2026-12-04: Grupo 1 resolvido (6 arquivos: `ant-ling.ts`, `mistral.ts`, `lazy.ts`, `openrouter.ts`, `provider-retry.ts`, `retry.ts`) + `fix-merge-specifiers` e `check-named-imports` limpos.
- 2026-12-04: Grupo 2 resolvido (6 arquivos: `azure-openai-responses.ts`, `openai-responses.ts`, `openai-codex.ts`, `system-one-shared.ts`, `google-shared.ts`, `classifier-shared.ts`, mais ajuste de tipos/exports em `json-request.ts`). Falta apenas `prepareResponsesPrompt` em `convert-messages.ts` (Grupo 5). Próximo: Grupo 3 (`nycode-messages.ts`, `openrouter-images.ts`, `google-vertex.ts`).
- 2026-12-04: Grupo 3 resolvido (`nycode-messages.ts` + `sse.ts`, `openrouter-images.ts` + `openrouter-images-shared.ts` + `openrouter-chat-images.ts`, `google-vertex.ts` + `google-stream.ts` + DU `google-generative-ai.ts` portado e apagado com `rm`). Specifiers e named imports limpos. Próximo: Grupo 4 (`models.ts` e DU `types.ts`).
- 2026-12-04: Grupo 4 resolvido (`models.ts` restaurado como fachada + delta `imageOutput` portado em `model-runtime/model-cost.ts`; DU `types.ts` portado em `types/*.ts` e apagado com `rm`; 7 arquivos `A` em `src/` repontados de `../types.ts` para `../types/*.ts`). Próximo: Grupo 5 (6 DU restantes de `src/api/`).
- 2026-12-04: Grupo 5a/5b resolvido: DUs `openai-responses-shared.ts`, `mistral-conversations.ts`, `anthropic-messages.ts` e `bedrock-converse-stream.ts` portados para os módulos divididos do épico e apagados com `rm`. Próximo: Grupo 5c (DUs `openai-codex-responses.ts` e `openai-completions.ts`).
- 2026-12-04: Grupo 5c resolvido: DUs `openai-codex-responses.ts` e `openai-completions.ts` portados para os módulos divididos e apagados com `rm`; corrigido erro de sintaxe de auto-merge em `openai/openai-responses.ts` (`onErrorResponse` via `buildRetryOptions`) e adicionado `prepareResponsesPrompt` à fachada `openai/openai-responses-shared.ts`. Todos os arquivos de `src/` e `catalog/` concluídos. Próximo: Grupo 6 (5 testes UU).
- 2026-12-04: Grupo 6 resolvido (5 testes UU: `google-thinking-level-map.test.ts`, `openrouter-images.test.ts`, `oauth-callback-server.test.ts`, `together-model-generation.test.ts`, `provider-retry.test.ts`). Nenhum marcador de conflito restante em `packages/ai`. Próximo: Grupo 7 (6 testes DU).
- 2026-12-04: Grupo 7 resolvido (6 testes DU portados para 10 arquivos de destino divididos no épico e caminhos antigos apagados com `rm`). Repontados 13 arquivos de teste de `src/types.ts`/caminhos antigos para módulos do épico e corrigidos auto-merges quebrados em `test/api/adapter-contract/fetch-option.test.ts` e `src/api/google/google-shared.ts` (`getGoogleBudget` duplicado). Verificação final: 0 marcadores de conflito, 0 `UNRESOLVED`, 0 `MISSING`, 0 arquivos > 800 linhas (exceto `models.generated.ts`), Biome 195/195 limpos. Lane concluída.
