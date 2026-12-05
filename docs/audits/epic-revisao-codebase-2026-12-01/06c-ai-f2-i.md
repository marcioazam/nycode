# 06c: packages/ai, lane F2-I (src raiz, src/compat, src/providers/**, testes restantes)

Prefixo dos achados: U06-F2I. OWNER RULE: nada foi executado (sem testes, tsc, build, estrutura).

## Inventário

Todos os arquivos de `src/*.ts`, `src/compat*`, `src/providers/*.ts` (exceto os 43 `*.models.ts` gerados e `data/`) foram lidos em inteiro; os arquivos pequenos de provedor (anthropic, azure, bedrock, vertex, github-copilot, opencode*, openai-codex, together, cloudflare*, radius*, openrouter*, images/register-builtins, all, schemas) um por um; os demais (`ant-ling`, `baseten`... 30 arquivos de 15 a 30 linhas, só `createProvider` com catálogo e `envApiKeyAuth`) por busca de padrões (`as`, `!`, `any`) e leitura por amostra de cinco. Testes próprios: busca de `as any`, `@ts-*`, `.only`, `.skip`; maior arquivo de teste 721 linhas (nenhum acima de 800).

Linhas depois da divisão: `src/models.ts` 26 (era 1437), `src/types.ts` 137 (era 1027), `src/model-runtime/{models-runtime 732, provider-contract 346, create-provider 227, request-auth 113, model-identity 40, thinking-levels 31, model-cost 24}`, `src/types/{request-options 334, messages 252, model-types 169, images-and-classifiers 87, tools-and-context 74, json 50, anthropic-context-management 42}`.

## Diário

- 2026-12-03 U06-F2F-016 (atribuída a esta lane): `withReplaySafeStreamRetry` corrigida em `src/utils/retry/stream-replay-retry.ts`; chamador `src/leak-heal-stream.ts` passa `model`; testes em `test/utils/retry/stream-replay-retry.test.ts` (3 casos novos). Próximo: mover testes mal localizados, dividir models.ts e types.ts.

- 2026-12-03 movimentos de teste feitos (tarefa 2): descrição "Typed RetryDecision..." (3 casos) foi para `test/utils/retry/retry-decisions.test.ts`; "prewarm maxTokens:0" (1 caso) para `test/api/simple-options/clamp-max-tokens.test.ts`; "enforceProviderImageBudget" (1 caso) para `test/api/transform-messages/provider-image-budget.test.ts`. Renomeados pela ferramenta (layout-maps/F2-I-01-test-names.tsv): ver "Mapa de renomeações". Próximo: dividir models.ts e types.ts.
- 2026-12-03 types.ts (1027) dividido em `src/types/` (7 módulos; `types.ts` virou barril de 137 linhas com os mesmos 118 nomes, conferidos por script contra `git show HEAD`). models.ts (1437) dividido em `src/model-runtime/` (7 módulos; `models.ts` virou barril de 26 linhas, caminho público `@nycode/ai/models` mantido). Próximo: ler os demais arquivos próprios (src raiz, compat, providers) e os testes; relatório de estrutura.
- 2026-12-03 lidos e corrigidos: src/{compat,cache-warming,cli,env-api-keys,images-api-registry,models-store,telemetry,index,legacy-api-aliases,model-catalog,bun-oauth,lazy-*,session-resources,image-models,images}.ts e compat/extension-oauth-types.ts; providers/faux.ts. Achados 002-006 abaixo. Próximo: providers/compat-schema.ts, model-schema.ts, all.ts, radius*, cloudflare*, openrouter*, demais; testes próprios.

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|---|---|---|---|---|---|
| U06-F2I-001 (= U06-F2F-016) | média | src/utils/retry/stream-replay-retry.ts | Se `produceStream` lança, ou a fonte termina sem `done`/`error`, a IIFE assíncrona deixava rejeição não tratada e `out` nunca completava (`result()` pendurava). | Tentativa dentro de try/catch; fim sem evento final vira `Error("Stream ended without a done or error event")`; a mensagem de erro segue `createSetupErrorMessage` de `src/api/lazy.ts` (stopReason `error`, ou `aborted` se o signal abortou, `errorMessage` da causa). Nova opção obrigatória `model` (api, provider, id) porque o wrapper não tem modelo. Erro lançado com texto retentável segue a regra de retry pré-conteúdo. | corrigido |
| U06-F2I-002 | média | src/providers/faux.ts `DEFAULT_USAGE` | Um único objeto `usage` era devolvido por todas as mensagens faux (`fauxAssistantMessage`, erro, adiado). `calculateCost` e a soma de uso mutam `usage` no lugar: uma mensagem alterava o uso de todas as seguintes. | `emptyUsage()` cria um objeto novo por mensagem. | corrigido |
| U06-F2I-003 | baixa | src/models-store.ts | Cópia completa de SHA-256 (95 linhas) idêntica a `sha256Hex` de `utils/ids/hash.ts` (duas donas da mesma regra); o comentário dizia que ficava local por causa do orçamento de 20 arquivos do entry `./models`. | Usa `sha256Hex`. Exige o ripple 1 (orçamento do entry). | corrigido |
| U06-F2I-004 | baixa | src/cli.ts `loadAuth`/`saveAuth` | `loadAuth` engolia erro de parse e devolvia `{}`: o login seguinte sobrescrevia `auth.json` corrompido e perdia as credenciais dos outros provedores. `saveAuth` escrevia no lugar (chmod + write), sem atomicidade. | Parse que falha propaga o erro; `saveAuth` grava em arquivo temporário 0600 e faz `rename`. Sem teste: `cli.ts` executa `main()` ao ser importado (não medido). | corrigido |
| U06-F2I-005 | baixa | src/cache-warming.ts `isCacheWarmingReplayable` | `model as Model<"anthropic-messages">` (cast) onde `hasApi` já estreita o tipo. | Usa `hasApi`. | corrigido |
| U06-F2I-006 | baixa | src/compat.ts, src/images-api-registry.ts | `sourceId?: string` recebia `string \| undefined` (erro de `exactOptionalPropertyTypes`). Tipo interno, lido só por `===`. | Alargado para `sourceId?: string \| undefined` (ADR-0037, regra de leitor). | corrigido |
| U06-F2I-007 | média | src/providers/radius-config.ts `loadRadiusGatewayConfig` | `fetch` ao gateway sem timeout: um gateway que aceita a conexão e não responde trava `refreshModels` (o signal do chamador é opcional). `openrouter.ts` já limita o mesmo tipo de chamada a 15 s. | `AbortSignal.timeout(15 s)` combinado com o signal do chamador por `AbortSignal.any`. | corrigido |
| U06-F2I-008 | baixa | src/providers/openrouter-api.ts `perMillion` | `parseFloat("1e999")` ou `"Infinity"` passa em `>= 0` e vira custo infinito vindo de resposta de rede. | `Number.isFinite` no teste; preço infinito usa o fallback. | corrigido |
| U06-F2I-009 | baixa | src/providers/{anthropic,amazon-bedrock,google-vertex}.ts | `env: credential.env` (tipo `ProviderEnv \| undefined`) em propriedade `env?: ProviderEnv` do contrato público `ApiKeyAuth` (erro de `exactOptionalPropertyTypes`). | Spread condicional `...(env === undefined ? {} : { env })`; tipo público não alargado (ADR-0037). | corrigido |
| U06-F2I-010 | baixa | src/model-runtime/thinking-levels.ts `clampThinkingLevel` | Acesso por índice `EXTENDED_THINKING_LEVELS[i]` (`noUncheckedIndexedAccess`). | `slice` + `find`, mesma ordem (acima, depois abaixo); comportamento coberto por `test/models/thinking-levels/*`. | corrigido |
| U06-F2I-011 | baixa | test/provider-conformance/message-replay/tool-call-id-normalization.test.ts | `(toolCall as any).id` e `toolCall!` em dois testes ao vivo. | Guarda `if (!toolCall) throw` e uso direto do tipo estreitado. Teste ao vivo: lido, não executado. | corrigido |
| U06-F2I-012 | baixa | src/providers/faux.ts, src/providers/faux (strict) | Acesso por índice em `message.content[index]` e `messages[index]!`; `inputLimits: undefined` explícito em `Model`. | `entries()`, `slice` e spread condicional. | corrigido |
| U06-F2I-013 | — | src/providers/images/register-builtins.ts:32 | `import()` inline (carregamento tardio do módulo de imagens do OpenRouter). Regra do AGENTS.md proíbe import inline, mas o par `*.lazy.ts` da pasta `api/` usa o mesmo mecanismo para manter o grafo do entry `.` pequeno. | Não alterado: decisão de dono (mover para `images/openrouter-images.lazy.ts` seguindo o padrão `*.lazy.ts`). | falsificado como defeito; registrado como desvio |

## TDD

| id | teste | falha esperada sem a correção |
|---|---|---|
| U06-F2I-001 | test/utils/retry/stream-replay-retry.test.ts > "ends with an error message when produceStream throws" | `stream.result()` nunca resolve (timeout do teste) e o erro vira rejeição não tratada |
| U06-F2I-001 | idem > "ends with an error message when the stream stops without a done or error event" | o laço de eventos termina, mas `await upstream.result()` pendura (timeout) |
| U06-F2I-002 | test/providers/faux/faux-provider.test.ts > "gives every message its own usage object" | `second.usage.input` é 5 e `cost.total` 9 (objeto compartilhado), esperado 0 |
| U06-F2I-007 | test/providers/radius/radius-config-timeout.test.ts > "gives up when the gateway does not answer within the request timeout" | `loadRadiusGatewayConfig` resolve (nenhum timeout no sinal passado ao `fetch`), esperado rejeição "timed out" |
| U06-F2I-008 | test/providers/openrouter/openrouter-api.test.ts > "treats an infinite price as the fallback instead of an infinite cost" | `input` e `output` são `Infinity`, esperado 0 |
| U06-F2I-001 | idem > "reports an aborted message when produceStream throws after the signal aborted" | timeout / rejeição não tratada |

## Mapa de renomeações

- packages/ai/test/api/transform-messages/orphan-tool-result-and-retry-decision.test.ts -> packages/ai/test/api/transform-messages/orphan-tool-result.test.ts (só resta o describe de órfãos)
- packages/ai/test/utils/retry/request-budgets-and-stream-resilience.test.ts -> packages/ai/test/utils/retry/retry-after-and-media-overflow.test.ts (restam overflow de mídia e retry-after)

Contagem de casos (`it(`) antes e depois: `retry/request-budgets-and-stream-resilience.test.ts` 7 -> `retry-after-and-media-overflow.test.ts` 5 + `clamp-max-tokens.test.ts` (7 -> 8, +1 prewarm) + `provider-image-budget.test.ts` 1 = 7 + 7 antes do alvo = total igual, nomes iguais. `orphan-tool-result-and-retry-decision.test.ts` 5 -> `orphan-tool-result.test.ts` 2 + `retry-decisions.test.ts` 3 = 5.

## Estrutura

Antes: `src/models.ts` 1437 e `src/types.ts` 1027 linhas (acima de 800). Depois: nenhum arquivo acima de 800 (maior: `model-runtime/models-runtime.ts` 732). Diretórios novos `src/types/` e `src/model-runtime/` com 7 arquivos cada (limite 7). Não medido por script (OWNER RULE).

Diretórios que NÃO chegam a 7 arquivos (decisão do dono, não forçado; 06a-ai-src-layout.md):
- `packages/ai/src/` (raiz): 22 arquivos de código (incluindo os dois barris). Todos são pontos de entrada públicos (`exports`) ou dependem de caminho público; mover exige mudar `package.json`.
- `packages/ai/src/providers/`: 56 arquivos de código sem contar os 43 `*.models.ts` gerados (que o gerador escreve nesse caminho e não podem ser movidos ou editados nesta fase). Opção (c): documentar a exceção; o caminho de zero código.

## Tipagem estrita

Não medida (OWNER RULE). Escolhas por tipo (ADR-0037): `sourceId?: string | undefined` alargado em `compat.ts` e `images-api-registry.ts` (tipos internos, leitores usam `===`); `ReplaySafeStreamRetryOptions` campos opcionais alargados (opções internas, lidas com `??`); `ApiKeyAuth` resolve `env?` (contrato público) NÃO alargado: spread condicional nos chamadores; `Model.inputLimits` (contrato) idem em `faux.ts`.

## Testes

Não executados (OWNER RULE). Novos: 3 em `stream-replay-retry.test.ts`, 1 em `faux-provider.test.ts`, 2 em `radius-config-timeout.test.ts`, 3 em `openrouter-api.test.ts`. Cobertura de arquivos alterados: não medida.

## Achados herdados

Ver `grep -n 'packages/ai/src/\(models\|types\|cli\|providers\)' docs/audits/plano-remediacao-2026-11-27.md`: não revalidei linha a linha por falta de execução; nada herdado conhecido além de U06-F2F-016 (corrigida como 001).

## Ripples fora do escopo

1. `scripts/check-entry-graphs.mjs` | `maxFiles: 20,` (entry `packages/ai` `./models`) | `maxFiles: 27,` (valor a confirmar pela execução do próprio script) | `models.ts` agora alcança `model-runtime/{models-runtime,create-provider,request-auth,model-identity,model-cost,thinking-levels}` e `utils/ids/hash.ts` (6 a 7 arquivos de valor a mais; `provider-contract.ts` e `types/*` só têm tipos).
2. 337 arquivos em `packages/ai/src` e `packages/ai/test` importam `types.ts` e 94 importam `models.ts`: continuam válidos pelos barris (comentário `epic-integration`). Quando o orquestrador reapontar importadores, `types.ts` e `models.ts` passam a ser removidos; `models.ts` é caminho público (`./models`) e fica.
3. `docs/audits/codex-vs-nycode/STATUS.md:36` cita `packages/ai/test/orphan-tool-result-and-retry-decision.test.ts` (já era caminho antigo): registro histórico, sem mudança.
4. Mudança de assinatura: `withReplaySafeStreamRetry(produceStream, options)` agora exige `options.model`. Único chamador no repositório: `src/leak-heal-stream.ts` (já atualizado). Pesquisar consumidores externos antes do release.

## Linhas de CHANGELOG (`packages/ai/CHANGELOG.md`, `## [Unreleased]`)

- Fixed: `withReplaySafeStreamRetry` ended with a hung stream when `produceStream` threw or the stream stopped without a final event; it now ends with an error message. Changed: it requires the request `model`.
- Fixed: `loadRadiusGatewayConfig` times out after 15 s instead of hanging on a silent gateway.
- Fixed: faux provider messages no longer share one mutable `usage` object.
- Fixed: `nycode-ai` CLI `loadAuth` no longer discards a corrupt `auth.json` silently, and `saveAuth` writes atomically with mode 0600.
- Fixed: OpenRouter infinite prices from the catalog response fall back to 0.

## Docs a corrigir

- `packages/ai/README.md` (se descrever `withReplaySafeStreamRetry`): acrescentar a opção `model`. Não verifiquei o texto.

## Candidatos a teste de propriedade

`fast-check` não verificado por resolução (sem execução). Candidatos: `clampThinkingLevel` (resultado sempre em `getSupportedThinkingLevels`), `openRouterCost` (custo sempre finito e não negativo), `normalizeRadiusGatewayUrl` (idempotente).

## O que não foi feito e por quê

- Nada foi executado (OWNER RULE): testes vermelhos/verdes, tsc plano e estrito, estrutura, cobertura e path-fragments ficam para o orquestrador.
- `cli.ts` (U06-F2I-004) sem teste: executa `main()` na importação.
- Diretórios `src/` e `src/providers/` acima de 7 arquivos: decisão do dono (ver Estrutura).
- Achados herdados do plano de 2026-11-27 não revalidados linha a linha.
- U06-F2I-013 (import inline) mantido como desvio documentado.
- Os 30 arquivos de provedor de 15 a 30 linhas foram lidos por padrão e amostra, não um a um.

## Integração pelo orquestrador (2026-12-03)

- `withReplaySafeStreamRetry` é export público (`.` e `./utils/stream-replay-retry`): a opção `model` obrigatória quebraria
  chamadores de fora. Ficou opcional; sem ela a mensagem de falha usa a identidade do último evento transmitido
  (`partial`), senão `"unknown"`. Dois testes novos cobrem os dois ramos. CHANGELOG ajustado (sem "requires").
- `models.ts`, `types.ts` e `index.ts`: superfície exportada igual à de HEAD (`export-surface.py`, seguindo `export *`).
- `scripts/check-entry-graphs.mjs` (`./models`, `maxFiles: 20`): a divisão aumenta o número de arquivos do grafo sem
  código novo nem dependência nova (o `forbid` continua igual). Decisão: subir `maxFiles` exatamente pelo número medido na
  verificação final, com o motivo no comentário; sem medição não se muda limite.
