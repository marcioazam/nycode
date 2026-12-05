# L06B: layout dos testes de packages/ai

Lane de layout (fase 1, só movimentos e renomeações; nenhuma lógica, asserção, nome de teste ou divisão de arquivo).
Contrato: `contrato-de-layout.md`; brief `ai-test-layout.md`. Caminhos próprios: `packages/ai/test/**` (menos
`test/data/**`: 2 arquivos de dados que ficam). Lista: 227 arquivos de código, todos na raiz de `packages/ai/test`
(218 `*.test.ts` e 9 de apoio). Fonte espelhada: `06a-ai-src-layout.md`.

## Estado

COMPLETA (2026-12-03): 13 lotes aplicados (224 movimentos; 3 arquivos ficam onde estão), `compare` imprime
`0 differences`, tsc limpo para `packages/ai`, Biome e `check-ts-relative-imports` limpos, nenhum diretório de
`packages/ai/test` com mais de 7 arquivos de código, `check-path-fragments` sem STALE. Mapas por lote:
`layout-maps/L06B-<lote>.tsv`.

| Lote | Movimentos | Literais reescritos (arquivos) | Ajustes à mão |
| --- | --- | --- | --- |
| support | 9 | 70 (37) | 2 comentários de uso (`models-api-live-demo`, sonda do Codex) |
| utils | 24 | 67 (24) | nenhum |
| auth | 14 | 51 (14) | nenhum |
| catalog-scripts | 9 | 24 (9) | `new URL("..", import.meta.url)` dos 3 testes de geração |
| root-modules | 16 | 67 (16) | `..` de `models-entry` e `lazy-module-load`; `data` de `images` |
| api-common | 25 | 110 (25) | nenhum (`stream-idle-wiring` reescrito pela ferramenta) |
| api-anthropic | 23 | 76 (23) | nenhum |
| api-bedrock-mistral-nycode | 20 | 70 (20) | nenhum |
| api-google | 12 | 41 (12) | nenhum |
| api-openai | 31 | 95 (31) | `data` de `openai-responses-tool-result-images` |
| api-codex | 5 | 20 (5) | nenhum |
| providers | 22 | 90 (22) | nenhum |
| provider-conformance | 14 | 75 (14) | `data` de `stream` e `image-tool-result` |

Total: 224 movimentos, 856 literais reescritos pela ferramenta (contagem por lote, um arquivo pode entrar em mais
de um). Depois dos lotes: `biome check --write packages/ai/test` reformatou 21 arquivos (só linhas de `import`
que ficaram mais longas ou fora de ordem) e um comentário de uso de `bedrock-models.test.ts` (`npm test -- ./test/…`)
foi atualizado para o caminho novo.

## Regra aplicada

O teste de `src/<caminho>/<arquivo>.ts` mora em `test/<caminho>/` (o diretório espelha o da fonte, com o mesmo nome).
Quando `test/<caminho>/` passaria de 7 arquivos de código, os testes vão para um subdiretório nomeado pelo
comportamento (ou, quando a fonte é um arquivo só com muitos testes, pelo nome do módulo: `openai-completions/`,
`google-shared/`). Testes de `catalog/**` e `scripts/` espelham em `test/catalog/**` e `test/scripts/`. Nomes de
arquivo ficam, salvo os da seção "Renomeações".

Casos que o espelho direto não resolve, e a decisão:

- `src/providers/` é plano (96 arquivos, 06a): testes de provedor em `test/providers/<id do provedor>/` (id do nome do
  arquivo-fonte, família quando há vários: `cloudflare`, `xiaomi`, `qwen`, `openrouter`); testes do registro de todos os
  provedores em `test/providers/registry/`; `compat-schema` (arquivo de infraestrutura de `src/providers`) fica direto
  em `test/providers/`.
- Raiz de `src/` (22 arquivos, 06a): cada grupo ganhou um diretório nomeado pelo que os módulos são: `models/` (registro
  de modelos: `models.ts`, `models-store.ts`, `model-catalog.ts`), `entry-points/` (pontos de entrada públicos de
  `exports`: `index`, `models`, `compat`), `telemetry/` (`telemetry.ts`, opções de telemetria, redação de erro),
  `images/` (`images.ts`, `image-models.ts`). Ficam na raiz de `test/` (limite 7, hoje 3) os testes 1:1 de um módulo
  único da raiz de `src/`: `env-api-keys.test.ts` (`env-api-keys.ts`), `leak-heal-stream.test.ts`
  (`leak-heal-stream.ts`) e `message-types.test.ts` (`types.ts`). Sem diretório coringa.
- Família "mesmo comportamento contra vários provedores pelo `stream()`/`complete()` público" (a maioria é ao vivo e
  pula sem chave): `test/provider-conformance/` com subdiretórios `stream-lifecycle/`, `usage-and-limits/`,
  `message-replay/` (14 arquivos). Testes OFFLINE que cobram um contrato de todos os adaptadores (fetch, auth antes
  de gerar, estado de tool-call em erro, corpo de erro por camada, retenção de cache, watchdog de ociosidade) ficam em
  `test/api/adapter-contract/` (`src/api` é a casa comum dos adaptadores). A diferença: o primeiro grupo chama
  provedores reais, o segundo usa servidores falsos.
- Arquivos de apoio: ver "Arquivos de apoio".

## Árvore alvo

Contagem = arquivos de código diretos (nenhum diretório passa de 7; verificado por `plan.py` antes de mover). 79
diretórios, 227 arquivos. `test/data/` (2 arquivos de dados) fica.

```text
test/                                              3  env-api-keys, leak-heal-stream, message-types (módulos únicos da raiz de src)
test/api/                                          2  constrained-sampling, strict-tool-limits (src/api raiz)
test/api/simple-options/                           3  limites de max tokens, ajuste de saída, parâmetros de amostragem
test/api/transform-messages/                       4  normalização de mensagens entre modelos e provedores
test/api/adapter-contract/                         6  contrato offline de todos os adaptadores (fetch, auth, erro, cache, ociosidade)
test/api/anthropic/                                6  Anthropic Messages: auth, contexto, threads, SSE, smoke, temperatura
test/api/anthropic/cache/                          4  checkpoints, custo de escrita 1h, fallback, retenção longa
test/api/anthropic/thinking/                       5  assinatura vazia, adaptive, esforço no meio da conversa, binding, disable
test/api/anthropic/tools/                          6  eager input, strict, normalização de nome, imagens em tool result de erro
test/api/anthropic/federation/                     2  workload identity federation (fetch falso e SDK real)
test/api/azure/                                    3  Azure OpenAI Responses: base URL, replay de raciocínio, tool choice
test/api/bedrock/client-config/                    5  credenciais, proxy, SOCKS, endpoint, headers
test/api/bedrock/request-payload/                  5  conversão de mensagens, thinking, reasoning redigido, strict, custo de cache
test/api/bedrock/response-handling/                4  metadados de erro, stop reason, headers, estado do stream
test/api/classifiers/                              2  llama.cpp e decisões OpenAI
test/api/cloudflare/                               1  binding AI
test/api/google/                                   6  stop reason, partes assinadas, thinking, chave Vertex
test/api/google/google-shared/                     6  conversão compartilhada Gemini (tools, mensagens, retry, assinatura)
test/api/images/                                   1  geração de imagens (OpenRouter)
test/api/mistral/                                  4  transporte, stop reason, modo de raciocínio, schema de tool
test/api/nycode/                                   3  nycode Messages e injeção de falhas HTTP/SSE (servidor de falhas junto)
test/api/openai/                                   2  verbosity, xhigh
test/api/openai/openai-completions/                6  Completions: stop reason, evento do provedor, retry, vLLM
test/api/openai/openai-completions/reasoning/      3  reasoning_details, thinking como texto, orçamento
test/api/openai/openai-completions/tools/          3  tools vazias, tool_choice, imagens em tool result
test/api/openai/openai-completions/prompt-cache/   2  cache-control e prompt cache
test/api/openai/openai-responses/                  2  sign-in ChatGPT, compat de defaults
test/api/openai/openai-responses/message-conversion/ 5  conversão de entrada (tool result vazio, ids, mensagens, imagens)
test/api/openai/openai-responses/streaming/        4  evento terminal, partialJson, namespaces, limite de uso
test/api/openai/openai-responses/prompt-cache/     2  afinidade de cache e política da chave
test/api/openai/openai-responses/reasoning/        2  esforço no meio da conversa, replay de raciocínio
test/api/openai-codex/                             6  Codex Responses (SSE, WebSocket, turn state) + sonda manual
test/api/system-one/                               3  classificadores System One (Typesafe, Workers AI, imagens ao vivo)
test/auth/                                         1  resolução de auth
test/auth/oauth/                                   4  loader/adaptadores, validação de token e JWT, Codex, Radius
test/auth/oauth/authorization-code/                4  servidor de callback, Anthropic, ChatGPT, OpenRouter
test/auth/oauth/device-code/                       5  polling, GitHub Copilot, Kimi, Meta, xAI
test/catalog/                                      1  mapa de níveis de raciocínio por esforço
test/catalog/sources/                              7  fontes (models.dev, OpenRouter, Vercel) e geração do catálogo + preload falso
test/catalog/providers/openai/                     1  catálogo Azure
test/scripts/                                      1  hidratação e validação de dados de modelo
test/entry-points/                                 3  pontos de entrada públicos (carga preguiçosa, models, compat)
test/models/                                       7  registro de modelos (runtime, tipos, store, classificadores, imagens) + exemplo ao vivo
test/models/thinking-levels/                       2  níveis de thinking suportados por modelo
test/telemetry/                                    3  telemetria, opções por requisição, sanitização de erro
test/images/                                       2  API de imagens e corpo de erro
test/providers/                                    1  compat-schema
test/providers/registry/                           1  provedores embutidos (registro)
test/providers/{amazon-bedrock,azure,baseten,cloudflare,faux,fireworks,qwen,together,xai,zai}/  1 cada: modelos/transporte do provedor
test/providers/{github-copilot,opencode,openrouter,radius,xiaomi}/  2 cada
test/provider-conformance/stream-lifecycle/        5  stream, abort, vazio, responseId, thinking intercalado
test/provider-conformance/usage-and-limits/        3  tokens, totalTokens, overflow de contexto
test/provider-conformance/message-replay/          6  surrogates, imagens, tool calls sem resultado, ids, handoff, replay de raciocínio
test/utils/                                        4  identity, validation (2), guardas ReDoS multi-módulo
test/utils/transcript/                             3  transcript e mensagens de sistema
test/utils/errors/                                 2  corpo de erro, overflow
test/utils/http/                                   2  host, proxy HTTP do Node
test/utils/ids/                                    1  uuid
test/utils/json/                                   3  parse com reparo, JSON incremental
test/utils/oauth/                                  1  página HTML do callback
test/utils/retry/                                  3  retry, retry de provedor, orçamentos e resiliência de stream
test/utils/stream/                                 1  EventStream
test/utils/text/                                   1  contentText
test/utils/usage/                                  3  estimativa de contexto, tokens de imagem, custo OpenRouter
test/live-credentials/                             4  quem tem credencial para testes ao vivo (auth.json, Azure, Bedrock, Cloudflare)
test/gc-measurement/                               1  medição de alocação e coleta de lixo para guardas de custo/vazamento
```

(Os diretórios `test/providers/<id>/` somam 22 arquivos; a lista completa por arquivo está nos mapas.)

## Mapa de movimentos e renomeações

Mapas completos, legíveis por máquina (`old<TAB>new`, caminhos do repositório), um por lote, na ordem de aplicação:
`layout-maps/L06B-support.tsv` (9), `L06B-utils.tsv` (24), `L06B-auth.tsv` (14), `L06B-catalog-scripts.tsv` (9),
`L06B-root-modules.tsv` (16), `L06B-api-common.tsv` (25), `L06B-api-anthropic.tsv` (23),
`L06B-api-bedrock-mistral-nycode.tsv` (20), `L06B-api-google.tsv` (12), `L06B-api-openai.tsv` (31),
`L06B-api-codex.tsv` (5), `L06B-providers.tsv` (22), `L06B-provider-conformance.tsv` (14). Total 224.

### Renomeações (só estas; o resto mantém o nome)

| Antigo | Novo | Motivo |
| --- | --- | --- |
| `oauth.ts` | `live-credentials/auth-json.ts` | nome genérico: resolve chave de API de `~/.nycode/agent/auth.json` (com refresh OAuth) para testes ao vivo |
| `azure-utils.ts` | `live-credentials/azure-openai.ts` | `utils` é proibido; só diz se há credencial Azure OpenAI e o mapa de deployments |
| `bedrock-utils.ts` | `live-credentials/bedrock.ts` | idem (credencial AWS para Bedrock) |
| `cloudflare-utils.ts` | `live-credentials/cloudflare.ts` | idem (credenciais Workers AI e AI Gateway) |
| `memory-helpers.ts` | `gc-measurement/gc-measurement.ts` | `helpers` é proibido; mede bytes alocados e coleta de lixo |
| `catalog-generation-utils.ts` | `catalog/sources/upstream-catalog-mock.ts` | só escreve o preload que simula as fontes upstream do gerador |
| `scratch.ts` | `models/models-api-live-demo.ts` | `scratch` não diz o que é: exemplo ao vivo da API Models (e o comentário de uso cita o caminho novo) |
| `providers.test.ts` | `providers/registry/builtin-providers.test.ts` | `providers` é largo demais: testa o registro de provedores embutidos (`builtinModels`, `createProvider`) |
| `track2-resilience-and-budgets.test.ts` | `utils/retry/request-budgets-and-stream-resilience.test.ts` | `track2` é rótulo de auditoria; os 7 `describe` cobrem orçamento de requisição (prewarm, imagem, overflow) e resiliência de stream (Retry-After, idle, replay, leak heal) |
| `zen.test.ts` | `providers/opencode/opencode-zen-models-smoke.test.ts` | `zen` não diz o que testa: smoke ao vivo dos modelos OpenCode Zen |

## Arquivos de apoio

| Arquivo | Usuários | Destino e razão |
| --- | --- | --- |
| `oauth.ts` | 14 testes de provedores e da família, mais `packages/durable/test/e2e/{provider-session-cache,system-order-cache}-e2e.test.ts` | `live-credentials/auth-json.ts` (ripple: os 2 imports de durable são reescritos pela ferramenta) |
| `azure-utils.ts`, `bedrock-utils.ts`, `cloudflare-utils.ts` | família multi-provedor e 3 testes de provedor em diretórios diferentes | `live-credentials/` junto com `oauth.ts`: o mesmo papel (decidir se um teste ao vivo roda) |
| `memory-helpers.ts` | 6 testes em 6 diretórios | `gc-measurement/` (sem dono único) |
| `catalog-generation-utils.ts` | 3 testes `*-model-generation` | ao lado deles em `catalog/sources/` |
| `http-sse-fault-server.ts` | só `http-sse-fault-injection.test.ts` | ao lado dele em `api/nycode/`, nome mantido |
| `codex-websocket-cached-probe.ts` | nenhum teste | ACHADO (abaixo): `api/openai-codex/`, nome mantido |
| `scratch.ts` | nenhum teste | ACHADO (abaixo): `models/models-api-live-demo.ts` |

## Achados

- L06B-001 (baixa) `codex-websocket-cached-probe.ts`: não é teste e nenhum teste o importa. É uma sonda ao vivo do modo
  websocket-cached do OpenAI Codex Responses; roda um laço de tools direto contra a fonte do provedor, e importa
  `ModelRuntime` de `packages/coding-agent`. Inicia-se à mão: `node test/codex-websocket-cached-probe.ts [opções]`
  (texto de uso na linha 95; o caminho citado passa a `test/api/openai-codex/codex-websocket-cached-probe.ts`). Pertence
  a um diretório de sondas manuais fora de `test/` ou a `scripts/`; fica ao lado dos testes do Codex porque `scripts/` é
  da lane de fonte. Não apagado.
- L06B-002 (baixa) `scratch.ts`: não é teste. Exemplo manual de uso da API Models (`node test/scratch.ts`, exige
  `ANTHROPIC_API_KEY`). Vai para `test/models/models-api-live-demo.ts` e o comentário de uso é atualizado. Pertence a
  documentação/exemplos do pacote. Não apagado.
- L06B-003 (média, para a fase 2) testes que dirigem vários módulos e foram postos no módulo dominante:
  `request-budgets-and-stream-resilience` (7 módulos de `utils`/`api`), `redos-linear-guards` (5 módulos),
  `bounded-body-and-models-identity` (error-body, models-store, auth), `jwt-and-oauth-validation` (jwt e validação de
  token), `orphan-tool-result-and-retry-decision` (transform-messages e retry), `google-thinking-disable` (contém também
  um bloco Anthropic), `cache-retention` e `streaming-tool-arguments` (vários adaptadores). A fase 2 decide se divide.
- L06B-004 (informativo, para as outras lanes de movimento) a ferramenta `apply-move-map.py` reescreve especificadores de
  import e `new URL("<arquivo>", import.meta.url)` que resolvem para arquivo ou diretório existente, mas NÃO reescreve (a)
  `new URL("..", import.meta.url)` e `resolve(dirname(...), "..")` (o diretório pai do arquivo que se moveu) nem (b)
  `join(__dirname, "data", "x")` (caminho em segmentos). Nesta lane isso pegou 9 arquivos: os três `*-model-generation`
  (falharam: 8 testes, corrigidos), `models-entry`, `lazy-module-load`, `images`, `stream`, `image-tool-result` e
  `openai-responses-tool-result-images`. O `rg` de `import.meta|"\.\."|__dirname` antes de cada lote os achou todos.
- L06B-005 (informativo) `google-thinking-disable.test.ts` tem blocos "Anthropic thinking disable E2E" e "Google Vertex"
  no mesmo arquivo; `anthropic-thinking-disable.test.ts` tem o seu: possível duplicação para a fase 2 de F2-A/F2-E.

## Estrutura

Antes (`packages/ai/test`): `over-7-code-files` em `test` (227 arquivos de código diretos). Depois: 0 achados
`over-7-code-files` sob `packages/ai/test` (máximo 7, em `test/models` e `test/catalog/sources`; a raiz tem 3). Em
`packages/ai` sobram, da lane de fonte (06a, conflitos documentados lá), `src` (22) e `src/providers` (96). Comando:
`structure.py --project-root . --json | structure-summary.py - --list | grep ':packages/ai'`.

Arquivos de teste ainda acima de 800 linhas (entrada da fase 2; contagens atuais, depois do Biome):

| Arquivo (novo caminho) | Linhas |
| --- | --- |
| `test/api/openai-codex/openai-codex-stream.test.ts` | 3259 |
| `test/api/openai/openai-completions/tools/openai-completions-tool-choice.test.ts` | 1922 |
| `test/provider-conformance/stream-lifecycle/stream.test.ts` | 1694 |
| `test/models/models-runtime.test.ts` | 1303 |
| `test/provider-conformance/usage-and-limits/total-tokens.test.ts` | 906 |
| `test/provider-conformance/message-replay/unicode-surrogate.test.ts` | 865 |
| `test/utils/json/streaming-json.test.ts` | 852 |
| `test/provider-conformance/stream-lifecycle/empty.test.ts` | 848 |
| `test/providers/registry/builtin-providers.test.ts` | 826 |

São os 9 que o brief previa. `codex-turn-state-ws-tools-schema.test.ts` (790) fica abaixo do limite.

## Testes

Comando: `python3 ~/.local/state/nycode-epic/bin/vitest-file-results.py run packages/ai ~/.local/state/nycode-epic/briefs/ai-test-layout-L06B.txt ~/.local/state/nycode-epic/test-layout/L06B-<before|after>.tsv`.

Baseline (2026-12-03, antes de qualquer movimento):

```text
~/.local/state/nycode-epic/test-layout/L06B-before.tsv: 227 files, tests passed 2125, failed 0, skipped 880
~/.local/state/nycode-epic/test-layout/L06B-before.tsv: files by status {'passed': 218, 'not-run': 9}
```

Final (2026-12-03, depois de todos os lotes, Biome e ajustes):

```text
~/.local/state/nycode-epic/test-layout/L06B-after.tsv: 227 files, tests passed 2125, failed 0, skipped 880
~/.local/state/nycode-epic/test-layout/L06B-after.tsv: files by status {'passed': 218, 'not-run': 9}
```

`vitest-file-results.py compare L06B-before.tsv L06B-after.tsv`:

```text
before: 227 files, tests passed 2125, failed 0, skipped 880
before: files by status {'passed': 218, 'not-run': 9}
after: 227 files, tests passed 2125, failed 0, skipped 880
after: files by status {'passed': 218, 'not-run': 9}
0 differences
```

Cada lote também rodou seus arquivos movidos em `L06B-b-<lote>.tsv` (todos sem falha depois dos ajustes à mão).
Os 3 testes de geração de catálogo falharam no primeiro run do lote `catalog-scripts` (8 testes, o `..` do `new URL`),
foram corrigidos e rodaram verdes em `L06B-b-catalog-scripts2.tsv` (56 passam).

Limite da prova: 880 testes pulam por falta de chave (a maioria são os testes ao vivo). Os caminhos corrigidos à mão
que só ao vivo são lidos (`images`, `stream`, `image-tool-result`) não foram exercitados pela execução: a prova é a
leitura do código (`join(__dirname, "../data" ou "../../data", "red-circle.png")` aponta para `test/data/`).
Plain tsc: 0 linhas em `packages/ai` depois de cada lote e no final.

## Partição da fase 2: diretórios de teste de cada grupo de 06a

| Grupo de 06a | Diretórios de teste que passam a pertencer a ele |
| --- | --- |
| F2-A (`src/api/anthropic`) | `test/api/anthropic/**` (cache, thinking, tools, federation) |
| F2-B (`src/api/{bedrock,mistral,nycode}`) | `test/api/bedrock/**`, `test/api/mistral/`, `test/api/nycode/` |
| F2-C (`src/api/openai-codex`) | `test/api/openai-codex/` |
| F2-D (`src/api/openai`) | `test/api/openai/**` (openai-completions, openai-responses) |
| F2-E (`src/api` raiz e subdiretórios) | `test/api/` (raiz), `test/api/{simple-options,transform-messages,adapter-contract,azure,google,cloudflare,images,classifiers,system-one}/` |
| F2-F (`src/utils/**`) | `test/utils/**`, `test/gc-measurement/` |
| F2-G (`src/auth/**`) | `test/auth/**` (inclui `oauth/authorization-code` e `oauth/device-code`) |
| F2-H (`catalog/**`, `scripts/`) | `test/catalog/**`, `test/scripts/` |
| F2-I (`src` raiz, `src/compat`, `src/providers/**`, restantes) | raiz de `test/` (3), `test/{entry-points,models,telemetry,images}/`, `test/providers/**`, `test/provider-conformance/**`, `test/live-credentials/` |

## Ripples fora do escopo

Formato `path | texto antigo exato | texto novo exato | por quê`. A ferramenta de movimento imprimiu, por lote, as
menções a caminhos antigos que ainda estão escritas em arquivos rastreados (11, 50, 31, 10, 16, 27, 46, 22, 35, 72, 6, 28 e
33 linhas; contadas por lote, com repetição): todas em `docs/audits/**` (registro histórico de auditorias antigas:
`dsh-vs-nycode`, `ohmypi-vs-nycode` e relatórios de lanes), fora estas oito que não são históricas:

1. `.gitleaks.toml:32` | `'''packages/ai/test/http-sse-fault-injection\.test\.ts$''',` |
   `'''packages/ai/test/api/nycode/http-sse-fault-injection\.test\.ts$''',` | allowlist por expressão regular.
2. `.gitleaks.toml:49` | `'''packages/ai/test/sanitize-error\.test\.ts$''',` |
   `'''packages/ai/test/telemetry/sanitize-error\.test\.ts$''',` | idem.
3. `scripts/check-leaks.sh:20` | `'packages/ai/test/sanitize-error\.test\.ts$'` |
   `'packages/ai/test/telemetry/sanitize-error\.test\.ts$'` | exclusão do trufflehog por regex (mesmos arquivos do `.gitleaks.toml`).
4. `scripts/check-leaks.sh:21` | `'packages/ai/test/http-sse-fault-injection\.test\.ts$'` |
   `'packages/ai/test/api/nycode/http-sse-fault-injection\.test\.ts$'` | idem.
5. `.leak-allow:108` | caminho da entrada `packages/ai/test/identity.test.ts` |
   `packages/ai/test/utils/identity.test.ts` (a regex da entrada não muda) | entrada por caminho.
6. `bench/tests/classify/test_affects.py:29` | `"packages/ai/test/stream.test.ts",` |
   `"packages/ai/test/provider-conformance/stream-lifecycle/stream.test.ts",` | caminho usado como dado de entrada (caminho
   completo simples: o reescritor do orquestrador o cobre; listado por segurança).
7. `.nycode/skills/add-llm-provider.md` | a seção `## 5. Tests (`packages/ai/test/`)` inteira (linhas 41-46, as quatro
   linhas de lista) | o texto abaixo | a seção manda para `stream.test.ts` etc. na raiz e cita `bedrock-utils.ts`; agora declara
   a regra de colocação e os caminhos novos.
8. `packages/ai/README.md:1957-1976` (seção `#### 5. Tests (`test/`)`, a lista de 11 arquivos, a frase sobre
   `cross-provider-handoff.test.ts` e a frase sobre `bedrock-utils.ts`) | o texto equivalente abaixo | mesmo motivo (o README
   não é caminho meu; as linhas 1933-1944 do mesmo arquivo são o ripple 14 de 06a).

Texto novo do item 7 (`.nycode/skills/add-llm-provider.md`, seção 5):

```text
## 5. Tests (`packages/ai/test/`)

Placement rule: the test of `src/<path>/<file>.ts` lives in `test/<path>/`, in a subdirectory named for the behaviour when that directory would pass 7 code files. `src/providers/` is flat, so a provider's tests go in `test/providers/<provider id>/` (for example `test/providers/baseten/baseten-models.test.ts`); tests of `catalog/**` go under `test/catalog/**`; a new API adapter's tests go in `test/api/<group>/` next to its siblings. Credential detection for live tests lives in `test/live-credentials/`.

- Always add the provider to `test/provider-conformance/stream-lifecycle/stream.test.ts` with at least one representative model, even if it reuses an existing API impl such as `openai-completions`.
- Add the provider to the broader matrix where applicable, all under `test/provider-conformance/`: `stream-lifecycle/{abort,empty}.test.ts`, `usage-and-limits/{tokens,total-tokens,context-overflow}.test.ts`, `message-replay/{unicode-surrogate,tool-call-without-result,image-tool-result,cross-provider-handoff}.test.ts`.
- For `message-replay/cross-provider-handoff.test.ts`, add at least one provider/model pair. If the provider exposes multiple model families (e.g. GPT and Claude), add at least one pair per family.
- For non-standard auth, add a credential-detection module to `test/live-credentials/` (e.g. `bedrock.ts`) and import it from the live tests.
```

Texto novo do item 8 (`packages/ai/README.md`, depois do título `#### 5. Tests (`test/`)`):

```text
The test of `src/<path>/<file>.ts` lives in `test/<path>/`; a provider's tests go in `test/providers/<provider id>/` and the cross-provider matrix in `test/provider-conformance/`. Create or update test files to cover the new provider:

- `provider-conformance/stream-lifecycle/stream.test.ts` - Basic streaming and tool use
- `provider-conformance/usage-and-limits/tokens.test.ts` - Token usage reporting
- `provider-conformance/stream-lifecycle/abort.test.ts` - Request cancellation
- `provider-conformance/stream-lifecycle/empty.test.ts` - Empty message handling
- `provider-conformance/usage-and-limits/context-overflow.test.ts` - Context limit errors
- `provider-conformance/message-replay/unicode-surrogate.test.ts` - Unicode handling
- `provider-conformance/message-replay/tool-call-without-result.test.ts` - Orphaned tool calls
- `provider-conformance/message-replay/image-tool-result.test.ts` - Images in tool results
- `provider-conformance/usage-and-limits/total-tokens.test.ts` - Token counting accuracy
- `provider-conformance/message-replay/cross-provider-handoff.test.ts` - Cross-provider context replay
- `providers/registry/builtin-providers.test.ts` - Provider listing and auth resolution

For `cross-provider-handoff.test.ts`, add at least one provider/model pair. If the provider exposes multiple model families (for example GPT and Claude), add at least one pair per family.

For providers with non-standard auth (AWS, Google Vertex), add a credential-detection module to `test/live-credentials/` (like `bedrock.ts`).
```

Sem mudança necessária (verificados com `rg`): `.gitleaks.toml:70` e `docs/fork/2026-11-20-fork-do-pi.md:119`
(`test/data/json-test-suite.json` não se moveu), `packages/coding-agent/docs/custom-provider.md:225` (cita o
diretório `packages/ai/test`), `scripts/fork/seams.txt`, `docs/bench/coverage-map.json`, `bench/classify/affects.py`,
`vitest.base.ts`, `tsconfig.json`, `knip.json` (`project` já é `{src,test,catalog,scripts}/**/*.ts`, cobre a nova
profundidade). `packages/ai/vitest.config.ts` e `packages/ai/package.json` não foram tocados (nenhum cita caminho de
teste).

Aplicados pela ferramenta fora dos meus caminhos (não são ripples a fazer, são fato a conferir): os dois imports de
`packages/durable/test/e2e/{provider-session-cache,system-order-cache}-e2e.test.ts`, de
`../../../ai/test/oauth.ts` para `../../../ai/test/live-credentials/auth-json.ts` (2 arquivos de durable alterados).

Total de ripples a aplicar: 8 itens (9 linhas).

## Literais fora de posição de import

Comando (raiz do worktree, depois dos 13 lotes e do Biome):

```text
python3 ~/.local/state/nycode-epic/bin/audit-path-literal-rewrites.py --all --prefix packages/ai/test
0 CHANGED bare; 0 CHANGED anchored; 0 NEW bare; 6 NEW anchored
```

Os 13 lotes foram aplicados antes da correção da ferramenta, então nenhuma linha `REVIEW` foi impressa para eles; a
auditoria cobre esse buraco.

Restaurados: nenhum. Não há linha `CHANGED` (nem `bare` nem `anchored`): a ferramenta não reescreveu nenhum literal de dado
ou de verificação de caminho (`startsWith("../")` e semelhantes) em `packages/ai/test`.

Mantidos: as 6 linhas `NEW anchored` são literais que escrevi à mão (a ferramenta não os reescreve, achado L06B-004).
Todos têm âncora na localização do próprio arquivo (`__dirname` ou `import.meta.url`), são caminhos relativos ao arquivo
e nomeiam um caminho que existe (conferido com `/tmp/l06b/check-anchored.py`, resolvendo contra o diretório do arquivo):

| Arquivo:linha | Literal | Resolve para | Motivo |
| --- | --- | --- | --- |
| `images/images.test.ts:33` | `join(__dirname, "../data", "red-circle.png")` (antes `"data"`) | `packages/ai/test/data/red-circle.png` | imagem de teste; `data/` não se moveu |
| `provider-conformance/message-replay/image-tool-result.test.ts:38` e `:129` | `join(__dirname, "../../data", "red-circle.png")` | idem | idem |
| `provider-conformance/stream-lifecycle/stream.test.ts:230` | `join(__dirname, "../../data", "red-circle.png")` | idem | idem |
| `api/openai/openai-responses/message-conversion/openai-responses-tool-result-images.test.ts:106` | `join(__dirname, "../../../../data", "red-circle.png")` | idem | idem |
| `entry-points/lazy-module-load.test.ts:6` | `resolve(dirname(fileURLToPath(import.meta.url)), "../..")` (antes `".."`) | `packages/ai` | raiz do pacote, usada para achar `src/` |

Outros literais relativos fora de import que o `rg` achou em `packages/ai/test` e que a auditoria não lista (a linha
existia antes, ou é `new URL` que a ferramenta reescreveu ou eu ajustei): `catalog/sources/{fireworks,together,opencode}-model-generation.test.ts`
(`new URL("../../..", import.meta.url)` → `packages/ai`), `entry-points/models-entry.test.ts:5` (`"../.."` → `packages/ai`)
e os `new URL("../../src/...", import.meta.url)` de `models-entry`, `lazy-module-load` e `stream-idle-wiring`, `identity.test.ts:73`
(`"../../package.json"`) e `streaming-json.test.ts:519` (`"../../data/json-test-suite.json"`). Todos têm
âncora `import.meta.url`, são caminhos relativos ao arquivo, e os testes que os leem (não são ao vivo) passam em
`L06B-after.tsv` (`compare`: `0 differences`).

Limite: `data` de `images`, `stream`, `image-tool-result` e `openai-responses-tool-result-images` são lidos por testes que
pulam sem chave; a prova é a leitura do caminho (existe) e não a execução.

## Falhas que já existiam

Nenhuma: no baseline os 218 arquivos de teste passam (0 testes falham; 880 pulam por falta de chave) e os 9 de apoio
ficam `not-run`, como esperado. `lazy-module-load.test.ts`, que o brief esperava falhar por falta de `dist/` de
`@nycode/telemetry`, passou nesta árvore.

## Testes instáveis

Nenhum registrado ainda.

## O que não foi feito e por quê

- Nada da lista ficou por mover; nenhum arquivo foi dividido nem teve lógica, asserção ou nome de teste alterado.
- Ripples da seção acima: não aplicados por mim (fora dos meus caminhos); o orquestrador os aplica antes do checkpoint.
- Tipagem estrita (`--noUncheckedIndexedAccess` etc.) não rodei: o contrato de layout só pede o tsc simples.
- Não rodei `npm run check`, `./test.sh`, lint do repositório inteiro, cobertura nem testes ao vivo com chave (880
  testes pulam, antes e depois).
- `src/` raiz e `src/providers/` continuam planos (decisão aberta de 06a). Se o dono decidir mover os módulos da raiz
  de `src` (06a sugere `src/catalog/`, `src/auth/`, `src/stream/`), os diretórios `test/models`, `test/images`,
  `test/telemetry` e `test/entry-points` precisam ser reespelhados; se `src/providers` ganhar subdiretórios, `test/providers/<id>/`
  já é compatível com agrupamentos por id.
- A sonda do Codex e o exemplo `models-api-live-demo.ts` continuam sob `test/` (achados L06B-001 e L06B-002): decidir
  se vão para `scripts/` ou para a documentação do pacote é do dono dos dois.
- O Vitest de `packages/ai` foi usado sem alteração de configuração: nenhum teste depende de um caminho de teste no
  `vitest.config.ts`.

## Diário

- 2026-12-03: relatório criado (esqueleto). Leitura dos contratos e de 06a feita.
- 2026-12-03: inventário (imports e `describe` dos 227 arquivos) e árvore alvo desenhada: 79 diretórios, nenhum acima
  de 7 arquivos (validado por `/tmp/l06b/plan.py`), 224 movimentos em 13 lotes, mapas escritos em `layout-maps/`.
  Próximo: baseline `L06B-before.tsv` e, depois, lote `support`.
- 2026-12-03: baseline gravado em `~/.local/state/nycode-epic/test-layout/L06B-before.tsv` (2125 passam, 0 falham,
  880 pulam; 218 passed + 9 not-run). Próximo: lote `support` (dry-run, aplicar, tsc filtrado, testes dos arquivos).
- 2026-12-03: lote `support` aplicado (9 movimentos, 70 literais em 37 arquivos; imports de durable reescritos). tsc: 0 linhas
  em packages/ai. 11 MENTIONS, todas em `docs/audits/**` (registro histórico). Comentários de uso de `models-api-live-demo.ts` e
  da sonda do Codex atualizados para os caminhos novos. Próximo: lote `utils`.
- 2026-12-03: lote `utils` aplicado (24 movimentos, 67 literais em 24 arquivos, 50 MENTIONS: 1 fora de `docs/audits`, a linha 108 de `.leak-allow`, ripple). tsc 0 linhas; 24 arquivos movidos rodados: 547 passam, 0 falham (`L06B-b-utils.tsv`). Próximo: lote `auth`.
- 2026-12-03: lote `auth` aplicado (14 movimentos, 51 literais em 14 arquivos, 31 MENTIONS todas em docs/audits). tsc 0 linhas; 14 arquivos: 123 passam, 0 falham (`L06B-b-auth.tsv`). Próximo: lote `catalog-scripts`.
- 2026-12-03: lote `catalog-scripts` aplicado (9 movimentos, 24 literais em 9 arquivos, 10 MENTIONS em docs/audits). A ferramenta NÃO reescreve `new URL("..", import.meta.url)` (diretório pai, não um arquivo movido): 3 testes de geração falharam (8 testes) e foram corrigidos à mão para `"../../.."` (fireworks/together/opencode-model-generation). Depois: tsc 0 linhas; 9 arquivos: 56 passam, 0 falham (`L06B-b-catalog-scripts2.tsv`). Próximo: lote `root-modules` (corrigir `..` em lazy-module-load e models-entry no mesmo lote).
- 2026-12-03: lote `root-modules` aplicado (16 movimentos, 67 literais em 16 arquivos, 16 MENTIONS em docs/audits). Corrigidos à mão: `..` de `models-entry` e `lazy-module-load` (para `../..`) e `join(__dirname, "data", ...)` de `images.test.ts` (para `../data`; o teste é ao vivo e pula sem chave, então só a leitura do código o prova). tsc 0 linhas; 16 arquivos: 200 passam, 0 falham, 2 pulam (`L06B-b-root-modules.tsv`). Próximo: lote `api-common`.
- 2026-12-03: lote `api-common` aplicado (25 movimentos, 110 literais em 25 arquivos, 27 MENTIONS em docs/audits). `stream-idle-wiring` (lê `src/api/` por `new URL`) foi reescrito pela ferramenta para `../../../src/api/` e já usa a listagem recursiva. tsc 0 linhas; 25 arquivos: 204 passam, 0 falham, 12 pulam (`L06B-b-api-common.tsv`). Próximo: lote `api-anthropic`.
- 2026-12-03: lote `api-anthropic` aplicado (23 movimentos, 76 literais em 23 arquivos, 46 MENTIONS). tsc 0 linhas; 23 arquivos: 164 passam, 0 falham, 32 pulam (`L06B-b-api-anthropic.tsv`). Próximo: lote `api-bedrock-mistral-nycode`.
- 2026-12-03: lote `api-bedrock-mistral-nycode` aplicado (20 movimentos, 70 literais em 20 arquivos, 22 MENTIONS). tsc 0 linhas; 20 arquivos: 141 passam, 0 falham, 1 pula (`L06B-b-api-bedrock-mistral-nycode.tsv`). Próximo: lote `api-google`.
- 2026-12-03: lote `api-google` aplicado (12 movimentos, 41 literais em 12 arquivos, 35 MENTIONS). tsc 0 linhas; 12 arquivos: 96 passam, 0 falham, 8 pulam (`L06B-b-api-google.tsv`). Próximo: lote `api-openai` (corrigir `__dirname`/`data` de `openai-responses-tool-result-images`).
- 2026-12-03: lote `api-openai` aplicado (31 movimentos, 95 literais em 31 arquivos, 72 MENTIONS). Corrigido à mão: `join(__dirname, "data", ...)` de `openai-responses-tool-result-images` para `"../../../../data"` (teste offline: provado pela execução). tsc 0 linhas; 31 arquivos: 241 passam, 0 falham, 7 pulam (`L06B-b-api-openai.tsv`). Próximo: lotes `api-codex`, `providers`, `provider-conformance`.
- 2026-12-03: lote `api-codex` aplicado (5 movimentos, 20 literais em 5 arquivos, 6 MENTIONS). tsc 0 linhas; 5 arquivos: 63 passam, 0 falham, 1 pula (`L06B-b-api-codex.tsv`). Próximo: lote `providers`.
- 2026-12-03: lote `providers` aplicado (22 movimentos, 90 literais em 22 arquivos, 28 MENTIONS). tsc 0 linhas; 22 arquivos: 275 passam, 0 falham, 115 pulam (`L06B-b-providers.tsv`). Próximo: lote `provider-conformance` (corrigir `__dirname`/`data` de `stream` e `image-tool-result`).
- 2026-12-03: lote `provider-conformance` aplicado (14 movimentos, 75 literais em 14 arquivos, 33 MENTIONS). Corrigido à mão: `join(__dirname, "data", ...)` de `stream` e `image-tool-result` (3 ocorrências) para `"../../data"` (testes ao vivo, pulam sem chave: provado só por leitura). tsc 0 linhas; 14 arquivos: 2 passam, 0 falham, 702 pulam (`L06B-b-provider-conformance.tsv`). TODOS os 13 lotes aplicados (224 movimentos). Próximo: biome, check-ts-relative-imports, estrutura, check-path-fragments, execução `after`, `compare`, ripples e fechamento do relatório.
- 2026-12-03: fechamento. `biome check --write packages/ai/test` (21 arquivos reformatados, só imports) e `biome check` limpo (227 arquivos); `check-ts-relative-imports` passa (exit 0); structure: 0 `over-7-code-files` sob `packages/ai/test` (máximo 7); `check-path-fragments` 0 STALE depois de corrigir o comentário de `bedrock-models.test.ts`; tsc 0 linhas em `packages/ai`; execução `L06B-after.tsv`: 2125 passam, 0 falham, 880 pulam; `compare` com o baseline: `0 differences`. Ripples escritos (8 itens). Relatório completo. Fim da lane: status complete.
- 2026-12-03: auditoria de literais fora de posição de import (nota do orquestrador): `audit-path-literal-rewrites.py --all --prefix packages/ai/test` imprime `0 CHANGED bare; 0 CHANGED anchored; 0 NEW bare; 6 NEW anchored`; nada a restaurar; os 6 NEW anchored são meus ajustes à mão e todos resolvem para caminho existente. Seção "Literais fora de posição de import" adicionada. Status continua complete.
