# 06c: packages/ai, fase 2, grupo F2-D (`src/api/openai` e `test/api/openai`)

Lane F2-D do épico de revisão. Prefixo dos achados: `U06-F2D`. Base: HEAD `65618908a`, árvore limpa nos caminhos
próprios (`git status --porcelain` vazio no início).

Caminhos próprios: `packages/ai/src/api/openai/**` e `packages/ai/test/api/openai/**`.

## Inventário

| Arquivo | Linhas (antes) | Lido | Achados |
| --- | --- | --- | --- |
| src/api/openai/openai-completions.lazy.ts | 4 | sim |  |
| src/api/openai/openai-completions.ts | 1806 | sim | U06-F2D-003, 004, 006, 007; 47 erros estritos |
| src/api/openai/openai-prompt-cache.ts | 8 | sim |  |
| src/api/openai/openai-responses-shared.ts | 977 | sim | U06-F2D-002, 005; 11 erros estritos |
| src/api/openai/openai-responses.lazy.ts | 4 | sim |  |
| src/api/openai/openai-responses.ts | 505 | sim | U06-F2D-001, 006; 7 erros estritos |
| src/api/openai/openai-verbosity.ts | 23 | sim |  |
| test/api/openai/openai-verbosity.test.ts | 143 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/xhigh.test.ts | 70 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/openai-completions-non-null-assistant-content.test.ts | 119 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/openai-completions-provider-stream-event.test.ts | 155 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/openai-completions-raw-stop-reason.test.ts | 80 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/openai-completions-response-model.test.ts | 140 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/openai-completions-retry.test.ts | 140 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/openai-completions-vllm-priority.test.ts | 93 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/prompt-cache/openai-completions-cache-control-format.test.ts | 231 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/prompt-cache/openai-completions-prompt-cache.test.ts | 364 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/reasoning/openai-completions-reasoning-details.test.ts | 279 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/reasoning/openai-completions-thinking-as-text.test.ts | 238 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/reasoning/openai-completions-thinking-token-budget.test.ts | 202 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/tools/openai-completions-empty-tools.test.ts | 312 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-completions/tools/openai-completions-tool-choice.test.ts | 1922 | sim |  |
| test/api/openai/openai-completions/tools/openai-completions-tool-result-images.test.ts | 197 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/openai-responses-chatgpt-sign-in.test.ts | 77 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/openai-responses-compat.test.ts | 620 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/message-conversion/openai-responses-empty-tool-result.test.ts | 63 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/message-conversion/openai-responses-foreign-toolcall-id.test.ts | 66 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/message-conversion/openai-responses-input-transformations.test.ts | 172 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/message-conversion/openai-responses-message-id.test.ts | 48 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/message-conversion/openai-responses-tool-result-images.test.ts | 276 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/prompt-cache/openai-responses-cache-affinity-e2e.test.ts | 31 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/prompt-cache/openai-responses-prompt-cache.test.ts | 72 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/reasoning/openai-responses-mid-convo-effort.test.ts | 207 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/reasoning/openai-responses-reasoning-replay-e2e.test.ts | 477 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/streaming/openai-responses-namespace.test.ts | 246 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/streaming/openai-responses-partial-json-cleanup.test.ts | 132 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |
| test/api/openai/openai-responses/streaming/openai-responses-terminal-event.test.ts | 449 | sim |  |
| test/api/openai/openai-responses/streaming/openai-responses-usage-limit.test.ts | 68 | parcial (trechos dos erros estritos e varredura de `as any`, `!`, `.only`) |  |

Acima de 800 linhas (medido): `openai-completions.ts` (1806), `openai-responses-shared.ts` (977),
`tools/openai-completions-tool-choice.test.ts` (1922).

## Achados

| id | sev | local | evidência | correção | estado |
|---|---|---|---|---|---|
| U06-F2D-001 | média | `openai-responses.ts` `detectSessionAffinityFormat` | `baseUrl.includes("openrouter.ai")` casa um caminho de proxy (`https://proxy.example.com/openrouter.ai/v1`) e manda `x-session-id` em vez de `session-id`; `utils/http/host.ts` diz que substring da URL não é host | `baseUrlHostIs(model.baseUrl, "openrouter.ai")` | corrigido, teste novo |
| U06-F2D-002 | média | `openai-responses-shared.ts` `processResponsesStream` | `totalTokens: usage.total_tokens \|\| 0`: provedor que omite `total_tokens` reporta total 0 com input/output positivos | fallback `input_tokens + output_tokens` | corrigido, teste novo |
| U06-F2D-003 | baixa | `openai-completions.ts` | ramo morto `if (output.stopReason === "aborted") throw` (nada o define antes; o `signal.aborted` já lança acima) | removido | corrigido |
| U06-F2D-004 | baixa | `openai-completions.ts` | JSDoc de `hasToolHistory` ficou sobre `hasHeader` | `hasHeader` saiu do arquivo; JSDoc volta a `hasToolHistory` | corrigido |
| U06-F2D-005 | baixa | `openai-responses-shared.ts` | `` `Error Code ...` \|\| "Unknown error" ``: template string nunca é falsa | `\|\|` removido | corrigido |
| U06-F2D-006 | baixa | completions e responses | `hasHeader`, `getClientApiKey`, `resolveCacheRetention` e o objeto de opções de retry duplicados nos dois arquivos | módulo único `request/openai-request-options.ts` | corrigido |
| U06-F2D-007 | baixa | `openai-completions.ts` | `hasContent` com ternário de dois ramos idênticos; `as any` sem justificativa (`params`, `choice.usage`, `error.error.metadata`); duas asserções `!` em `toolCallStates.get` | `Object.assign`, tipos locais, `getToolCallState` que lança | corrigido |
| U06-F2D-008 | baixa | 10 testes de `packages/ai/test` | `type StreamOptionsWithExtras = StreamOptions & Record<string, unknown>` repetido (06d) | só a cópia do meu escopo (ver Tipagem estrita); as demais ficam como achado | parcial |

Observações não corrigidas (decisão de projeto): `JSON.parse(thinkingSignature)` na conversão de mensagens Responses lança
com assinatura malformada; completions devolve `stop` com tool calls quando o provedor envia `finish_reason: "stop"`
(só o caminho Responses converte para `toolUse`).

## TDD

Nada foi executado (OWNER RULE); o vermelho abaixo é o esperado, derivado do código anterior à correção.

| achado | teste | arquivo | asserção que fica vermelha antes da correção |
|---|---|---|---|
| U06-F2D-001 | `does not treat a proxy path that mentions openrouter.ai as an OpenRouter endpoint` | `test/api/openai/openai-responses/openai-responses-compat.test.ts` | `expect(captured.sessionId).toBe("session-proxy")` recebe `null`; `xSessionId` recebe `"session-proxy"` |
| U06-F2D-002 | `sums input and output tokens when the terminal usage omits total_tokens` | `test/api/openai/openai-responses/streaming/openai-responses-terminal-event.test.ts` | `expect(output.usage.totalTokens).toBe(27)` recebe `0` |

## Estrutura

Linhas depois (contagem por `wc -l`; scanner de estrutura não executado, OWNER RULE).

| arquivo | antes | depois |
| --- | --- | --- |
| `src/api/openai/openai-completions.ts` | 1806 | 549 |
| `src/api/openai/completions/{options,compat,reasoning-details,cache-control,convert-messages,chunk-parsing,build-params}.ts` | novo | 15, 185, 128, 138, 423, 87, 311 |
| `src/api/openai/openai-responses-shared.ts` | 977 | 10 (barrel temporário) |
| `src/api/openai/responses/{convert-messages,request-payload,process-stream}.ts` | novo | 366, 139, 498 |
| `src/api/openai/openai-responses.ts` | 505 | 479 |
| `src/api/openai/request/openai-request-options.ts` | novo | 46 |
| `test/.../tools/openai-completions-tool-choice.test.ts` | 1922 | removido |
| `test/.../tools/tool-choice/*.test.ts` (6) + `tool-choice-support.ts` | novo | 288, 344, 601, 336, 473, 231 + 14 |

Diretórios: `src/api/openai` 7 arquivos de código (os 7 alvos de `package.json#exports`, caminhos e símbolos mantidos);
`completions/` 7; `responses/` 3; `request/` 1; `test/.../tools/tool-choice/` 7. Nenhum arquivo passa de 800 linhas.

Divisão do teste (`split-test-file.py`): `it(` antes 47, depois 47 (soma por parte 9+13+7+6+4+8); nomes de teste idênticos
segundo `split-test-finish.sh` ("test names: same (47)"). O `beforeEach` do describe único subiu ao nível do módulo, ao lado do
`vi.mock` repetido em cada parte (mesma ação por teste, sem mudança de escopo de mock); a única diferença de código além do
rearranjo é `reasoning` virar spread condicional em `captureSimpleParams` (ver Tipagem estrita).

Pontos de atenção da divisão de fontes: `split-module.py` gera especificadores como se os módulos novos fossem irmãos do
original; como estão em subdiretório, os especificadores relativos foram reescritos à mão e conferidos com `[ -e ]` (todos
resolvem). O tipo multilinha `ResolvedOpenAICompletionsCompat` (`> & {` na coluna 0) confunde o parser do tool; foi indentado
temporariamente antes de dividir e o biome reformatou depois. `openai-completions.ts` fica como módulo (não barrel) e re-exporta
`convertMessages`, `ConvertCompletionsMessagesOptions` e `OpenAICompletionsOptions` (símbolos públicos do alvo de exports).

## Mapa de renomeações

Nenhum arquivo foi renomeado. Movimentos de símbolos (o caminho antigo continua re-exportando, com o comentário
`epic-integration`):

| símbolo | de | para |
| --- | --- | --- |
| `convertMessages` | `openai-completions.ts` | `completions/convert-messages.ts` |
| `OpenAICompletionsOptions`, `ConvertCompletionsMessagesOptions` | `openai-completions.ts` | `completions/options.ts` |
| `convertResponsesMessages` | `openai-responses-shared.ts` | `responses/convert-messages.ts` |
| `processResponsesStream`, `OpenAIResponsesStreamOptions` | `openai-responses-shared.ts` | `responses/process-stream.ts` |
| `convertResponsesTools`, `getResponsesToolSupport`, `buildResponsesOutputSchemaFormat`, `orderResponsesRequestPayload`, `ConvertResponsesToolsOptions` | `openai-responses-shared.ts` | `responses/request-payload.ts` |
| `ConvertResponsesMessagesOptions` | `openai-responses-shared.ts` | `responses/convert-messages.ts` |
| teste `openai-completions-tool-choice.test.ts` | `tools/` | `tools/tool-choice/` (6 partes + suporte) |

Importadores dentro do meu escopo foram repontados para os módulos novos (`openai-responses.ts` e 9 testes).

## Tipagem estrita

Escolha por tipo (ADR-0037): nenhuma opção ou tipo de `src/types.ts`, `utils/retry` ou `simple-options.ts` foi alargado
(fora do escopo); onde um leitor distingue ausente de `undefined`, o valor entra por spread condicional.

| tipo / ponto | escolha | motivo |
| --- | --- | --- |
| `ProviderRetryOptions` (`utils/retry`, outro lane) | spread condicional em `buildRetryOptions` | tipo fora do escopo |
| `OpenAICompletionsOptions.toolChoice/reasoningEffort/thinkingBudgets`, `OpenAIResponsesOptions.toolChoice/reasoningEffort` | spread condicional em `streamSimple` | o payload só carrega a chave quando existe |
| `prompt_cache_key`, `prompt_cache_retention`, `prompt_cache_options` (SDK `openai`) | spread condicional na literal (ordem das chaves mantida) | tipo do SDK sem `\| undefined` |
| `ConvertResponsesMessagesOptions.configurationUpdateEffort` | spread condicional na chamada | o leitor testa `!== undefined` mas o tipo é `?: string` |
| `ResponseOutputMessage.phase`, `function_call.id`, `custom_tool_call.id` | spread condicional | tipo do SDK |
| `output.rawStopReason` | atribuição só quando definido | `AssistantMessage.rawStopReason?: string` |
| `reasoning.effort` do Responses | tipo local `ReasoningEffort = NonNullable<...>`, cast de string do mapa de níveis mantido | o cast já existia; só deixa de incluir `undefined` |
| `fillMissingCommonReasoningDetailFields`, `appendOpenAIReasoningDetail` | atribuições condicionais (ver nota) | mesmo motivo |
| `params as any` (9 pontos) | `Object.assign(params, {...})` | campos extras do provedor que o SDK não tipa |
| `toolCallStates.get(block)!` (2) | `getToolCallState` que lança | sem `!` |
| `transformedMessages[i]` / `nonEmptyThinkingBlocks[0]` / cache-control | `entries()`, desestruturação + teste de `undefined` | `noUncheckedIndexedAccess` |
| testes | `?.` nos acessos por índice, spreads condicionais nas opções, `compat` sem as chaves `undefined`, `ProviderStreamOptions` no lugar do alias | |

Nota de semântica: `fillMissingCommonReasoningDetailFields` não troca mais `id: null` por `undefined` nem sobrescreve
`format: ""` com `undefined` (antes `??=`/`||=` atribuíam `undefined` quando a origem não tinha o campo).

Contagem (baseline `tsc-strict-3.txt`, nomes antigos): `openai-completions` 47, `openai-responses-shared` 11,
`openai-responses` 7, testes ~80. Depois: **não medido** (nada foi executado); corrigi cada erro listado do baseline que
consegui mapear e conferi o resto por leitura. Não mapeado: `test/openai-reasoning-replay-e2e.test.ts:64` (linha do baseline
não existe no arquivo atual; a mensagem vem truncada) e os erros do `openai-codex-*`, de outros lanes.

Cópia local de `StreamOptionsWithExtras` (`StreamOptions & Record<string, unknown>`, igual a `ProviderStreamOptions` de
`src/types.ts`): removida de `openai-responses-tool-result-images.test.ts`, que passa a usar `ProviderStreamOptions`.
As outras nove cópias (`provider-conformance/**`, `adapter-contract/**`) ficam para quem for dono desses arquivos.

## Testes

Nada foi executado (OWNER RULE do orquestrador): nem vitest, nem tsc, nem cobertura, nem scanner de estrutura.
`biome check --write` rodou nos arquivos editados e ficou limpo; `scripts/check-ts-relative-imports.mjs` rodou uma vez sem saída.
O orquestrador deve rodar: os 2 testes TDD novos (devem passar com a correção e falhar sem ela), as 6 partes de `tool-choice/`,
os testes de `test/api/openai/**`, `test/utils/identity.test.ts`, `test/api/azure/azure-openai-responses-reasoning-replay.test.ts`,
`test/utils/transcript/system-message-section-updates.test.ts`, `test/api/constrained-sampling.test.ts`, tsc plain e estrito.

## Achados herdados

| id | local | revalidação |
| --- | --- | --- |
| `T03R5-2` (retry: 2 no e2e de reasoning replay) | `test/openai-responses-reasoning-replay-e2e.test.ts:19` | já corrigido: o arquivo atual não contém `retry` |
| `S03B0-001`, `S03B0-002` | `openai-codex-responses.ts` | outro lane (`api/openai-codex`) |

## Ripples fora do escopo

Importadores de símbolos que moveram (o caminho antigo re-exporta; cada linha abaixo deixa de depender do re-export quando aplicada,
depois o re-export sai de `openai-completions.ts` / `openai-responses-shared.ts`):

| path | texto antigo | texto novo | motivo |
| --- | --- | --- | --- |
| `packages/ai/src/types.ts:9` | `import type { OpenAICompletionsOptions } from "./api/openai/openai-completions.ts";` | `import type { OpenAICompletionsOptions } from "./api/openai/completions/options.ts";` | símbolo movido |
| `packages/ai/src/legacy-api-aliases.ts:12` | `import type { OpenAICompletionsOptions } from "./api/openai/openai-completions.ts";` | `import type { OpenAICompletionsOptions } from "./api/openai/completions/options.ts";` | símbolo movido |
| `packages/ai/src/index.ts:59` | `export type { OpenAICompletionsOptions } from "./api/openai/openai-completions.ts";` | `export type { OpenAICompletionsOptions } from "./api/openai/completions/options.ts";` | símbolo movido |
| `packages/ai/test/utils/identity.test.ts:~6` | `convertMessages` importado de `.../openai/openai-completions.ts` | importar de `.../openai/completions/convert-messages.ts` | símbolo movido |
| `packages/ai/src/api/azure/azure-openai-responses.ts:~28` | imports de `../openai/openai-responses-shared.ts` | `../openai/responses/{convert-messages,process-stream,request-payload}.ts` conforme o símbolo | símbolo movido |
| `packages/ai/src/api/openai-codex/openai-codex-responses.ts:~58` | imports de `../openai/openai-responses-shared.ts` | idem | símbolo movido |
| `packages/ai/test/api/azure/azure-openai-responses-reasoning-replay.test.ts:3`, `test/utils/transcript/system-message-section-updates.test.ts:2`, `test/api/constrained-sampling.test.ts:~14`, `test/api/adapter-contract/streaming-tool-arguments.test.ts:7` | imports de `openai-responses-shared.ts` | idem | símbolo movido |

`repoint-barrel-imports.py <barrel> --apply` faz essas reescritas de uma vez (não apliquei: escreve fora do meu escopo).
Total: 9 arquivos fora do escopo.

## Linhas de CHANGELOG

`packages/ai/CHANGELOG.md`, `## [Unreleased]`, `### Fixed`:
- Fixed OpenAI Responses session affinity treating any base URL that merely contains `openrouter.ai` in its path as OpenRouter; only the host counts now.
- Fixed OpenAI Responses usage reporting a total of 0 tokens when the provider omits `total_tokens`; the total is now input plus output tokens.

## Docs a corrigir

- Nenhum documento de `/docs` cita os caminhos internos novos. Qualquer referência a `openai-responses-shared.ts` como dono de
  `convertResponsesMessages` ou `processResponsesStream` passa a `src/api/openai/responses/` quando o re-export sair
  (não encontrei referência fora de `docs/audits`).

## Candidatos a teste de propriedade

- `splitResponsesToolCallId`: para qualquer `id`, `callId` é o trecho antes do primeiro `|` e `itemId` o seguinte ou `""`.
- `convertMessages` (completions): a saída nunca tem duas mensagens `tool` consecutivas separadas de seus `toolResult` de origem; a ordem das mensagens `tool` segue a de entrada.
- `parseChunkUsage`: `input + cacheRead + cacheWrite` é `prompt_tokens` quando `prompt_tokens` cobre o cache, e `input` nunca é negativo.

## O que não foi feito e por quê

- Nada foi executado (OWNER RULE): tipagem estrita, testes, cobertura e estrutura continuam **não verificados**; as duas correções com teste novo não foram vistas em vermelho.
- Não li por inteiro `openai-responses-compat.test.ts`, os demais testes de `streaming/` e `message-conversion/`, `openai-verbosity.test.ts`, `xhigh.test.ts` e os testes de completions menores; só trechos (erros estritos e varredura de padrões). Defeitos de lógica nesses arquivos podem ter passado.
- Observações não corrigidas por serem decisão de projeto: `JSON.parse(thinkingSignature)` na conversão Responses lança com assinatura malformada; completions devolve `stop` com tool calls quando o provedor manda `finish_reason: "stop"` (só Responses converte para `toolUse`).
- Cobertura de 80% por arquivo: `request/openai-request-options.ts` e `splitResponsesToolCallId` só passam por testes indiretos; sem medição.
- Ripples dos importadores (tabela acima) pendentes para o orquestrador; os `epic-integration` nos dois re-exports marcam o que sai depois.
- As outras nove cópias de `StreamOptionsWithExtras` não foram tocadas (fora do escopo).

## Diário

- 2026-12-02: lane iniciada. Lidos o contrato, o brief e as seções de 06a/06b; partição confirmada (F2-D =
  `src/api/openai` + `test/api/openai/**`). Inventário criado. Próximo: baseline (testes dos diretórios, tsc simples
  e estrito, estrutura), depois leitura de `src/api/openai`.
- 2026-12-03 (lane retomada, OWNER RULE: nada é executado): lidos por inteiro `openai-completions.ts`,
  `openai-responses.ts`, `openai-responses-shared.ts`, os dois `.lazy.ts`, `openai-prompt-cache.ts`, `openai-verbosity.ts`.
  Baseline estrito de `~/.local/state/nycode-epic/tsc-strict-3.txt` (caminhos antigos, mesmas linhas):
  completions 47, responses-shared 11, responses 7 erros; testes (nomes antigos) ~80. Os 7 arquivos de `src/api/openai`
  são alvos de `package.json#exports`: mantêm o caminho; os módulos novos vão para subdiretórios (limite de 7 por pasta).
  Plano: (1) corrigir achados e erros estritos nos originais; (2) dividir com `split-module.py`
  (`completions/` e `responses/`); (3) dividir o teste de 1922 linhas; (4) erros estritos dos testes; (5) relatório.
- 2026-12-03 (checkpoint 1): `request/openai-request-options.ts` criado; `openai-completions.ts`, `openai-responses.ts` e
  `openai-responses-shared.ts` com os achados 001-007 e os erros estritos corrigidos (spreads condicionais, `Object.assign`
  no lugar de `as any`, `splitResponsesToolCallId`, `getToolCallState`). Dois testes TDD adicionados. Falta: biome,
  divisão dos fontes e do teste `tool-choice`, erros estritos dos demais testes, relatório final.
- 2026-12-03 (checkpoint 2): divisão dos fontes feita com `split-module.py` (os módulos novos ficam em subdiretório, então os
  especificadores relativos gerados foram corrigidos à mão e conferidos com `[ -e ]`). `openai-completions.ts` 1777 -> 546 linhas
  (+ `completions/{options,compat,reasoning-details,cache-control,convert-messages,chunk-parsing,build-params}.ts`);
  `openai-responses-shared.ts` 987 -> barrel de 10 linhas (+ `responses/{convert-messages,request-payload,process-stream}.ts`).
  Importadores do meu escopo repontados para os módulos novos. Falta: divisão do teste `tool-choice`, erros estritos dos testes.
- 2026-12-03 (checkpoint 3): `openai-completions-tool-choice.test.ts` (1922 linhas, 47 `it(`) dividido em 6 partes + suporte
  em `tools/tool-choice/` (47 `it(` antes e depois; nomes de teste iguais conforme `split-test-finish.sh`; original removido com `rm`).
  O `beforeEach` do describe subiu para o nível do módulo (junto do `vi.mock`, repetido em cada parte); `captureSimpleParams`/
  `CapturedParams` foram para a parte `provider-request-fields` e `firstInstructionRole` para `instruction-role-and-reasoning-replay`.
  Erros estritos desse arquivo corrigidos (`reasoning` com spread condicional, `?.type` nos `toolCall`). Falta: erros estritos
  dos demais testes de `test/api/openai`, o alias `StreamOptionsWithExtras`, o relatório final.
- 2026-12-03 (checkpoint 4, fim): erros estritos dos testes de `test/api/openai` corrigidos; cópia local de
  `StreamOptionsWithExtras` removida; relatório completo. Pendente: execução de tudo pelo orquestrador.

## Integração pelo orquestrador (2026-12-03)

- Os re-exports marcados "epic-integration" em `openai-completions.ts` e `openai-responses-shared.ts` não são temporários:
  os dois arquivos são entradas públicas do pacote (`package.json` exporta `./api/openai-completions` e
  `./api/openai-responses-shared`). Os 9 importadores internos foram apontados para os módulos novos
  (`repoint-barrel-imports.py`), os re-exports ficaram, e o comentário de cada um diz que é entrada pública. A superfície
  exportada dos dois arquivos (e de `anthropic-messages.ts`, da F2-A) é a mesma de HEAD (comparada nome a nome).
- A mudança de semântica de `fillMissingCommonReasoningDetailFields` (nota acima) foi desfeita: os detalhes são
  reenviados como JSON (`parseOpenAIReasoningDetails` lê de volta a assinatura), e com `??=`/`||=` um campo vazio com
  origem sem valor virava `undefined` e saía do JSON; a versão da lane mandaria `"id": null`, `"format": ""` e
  `"signature": ""`. Agora o campo é apagado nesse caso (`delete`), o que dá o mesmo JSON de antes sem alargar tipo
  (ADR-0037: objeto serializado fica exato). Vale também para `signature` em `appendOpenAIReasoningDetail`.
