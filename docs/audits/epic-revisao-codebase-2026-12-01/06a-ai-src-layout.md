# L06A: layout de packages/ai (src, catalog, scripts)

Lane de layout (fase 1, só movimentos). Contrato: `contrato-de-layout.md`. Caminhos próprios:
`packages/ai/src/**`, `packages/ai/catalog/**`, `packages/ai/scripts/**` e as chaves `exports`/`files` de
`packages/ai/package.json`.

## Inventário (antes)

| Diretório | Arquivos de código diretos | Linhas | Achado |
| --- | --- | --- | --- |
| catalog | 5 | 692 | ok |
| catalog/families | 5 | 441 | ok |
| catalog/providers | 43 | 2156 | over-7 |
| catalog/sources | 4 | 615 | ok |
| scripts | 4 | 463 | ok |
| src | 22 | 4579 | over-7 |
| src/api | 45 | 15759 | over-7 |
| src/auth | 5 | 804 | ok |
| src/auth/oauth | 15 | 3303 | over-7 |
| src/compat | 1 | 49 | ok |
| src/providers | 96 | 3963 | over-7 |
| src/providers/images | 1 | 57 | ok |
| src/utils | 33 | 4652 | over-7 |

## Superfície pública (passo 1)

Chaves de `exports` (não mudam): `.`, `./models`, `./session-resources`, `./compat`, `./oauth`,
`./bedrock-provider`, `./bun-oauth`, `./lazy-bedrock-provider`, `./lazy-oauth` (arquivos fixos em `src/`),
e três padrões: `./providers/*` -> `dist/providers/*.js`, `./api/*` -> `dist/api/*.js`,
`./utils/*` -> `dist/utils/*.js`. `bin`: `nycode-ai` -> `dist/cli.js`. `sideEffects` cita `dist/compat.js`,
`dist/images.js`, `dist/providers/images/register-builtins.js` (chave que não é minha: esses arquivos ficam).

Arquivos expostos hoje por padrão: todo `.ts` direto de `src/providers` (95, mais
`providers/images/register-builtins`), de `src/api` (45) e de `src/utils` (33). O README do pacote documenta
`@nycode/ai/providers/<provider>`, `@nycode/ai/api/<api-id>` e `@nycode/ai/api/<id>.lazy` como API pública.

Subpaths importados de fato (rg em packages, apps, scripts, bench): `compat` (105), `models` (87),
`providers/faux|all|openai|anthropic|radius-config|radius|model-schema|compat-schema|openrouter|amazon-bedrock|google`,
`oauth`, `lazy-oauth`, `lazy-bedrock-provider`, `bedrock-provider`, `bun-oauth`, `session-resources`,
`api/anthropic-messages`, `api/{anthropic-messages,openai-responses,openai-completions,google-generative-ai,llama-cpp-classify,typesafe-system-one,bedrock-converse-stream}.lazy`,
`utils/{transcript,estimate,retry,model-operations,validation,uuid,streaming-json,overflow,oauth-page,identity}`.

Espelhos fora do pacote que resolvem os mesmos subpaths: `tsconfig.json` (`@nycode/ai/*` -> `src/*.ts`,
`src/providers/*.ts`), `vitest.base.ts` (regex `utils/`, `api/`, `providers/` -> `src/<dir>/$1.ts`),
`apps/p2/tsconfig.json`, `packages/coding-agent/examples/tsconfig.json`,
`packages/coding-agent/tsconfig.build.json` e `packages/agent/tsconfig.build.json` (`@nycode/ai/*` ->
`dist/*.d.ts`, `dist/providers/*.d.ts`).

## Decisão de layout (passo 2)

- `src/api` e `src/utils`: todo arquivo é público por caminho (`./api/*`, `./utils/*`). Os arquivos movidos para
  subdiretórios ganham, cada um, uma entrada explícita em `exports` com a mesma chave de hoje
  (`"./utils/sleep": { "types": "./dist/utils/abort/sleep.d.ts", "import": "./dist/utils/abort/sleep.js" }`). Chaves
  explícitas vencem o padrão no Node e no TypeScript, então `@nycode/ai/utils/sleep` resolve para o mesmo módulo.
  Nenhuma chave sai ou muda de nome; os padrões ficam (eles passam a expor também `utils/abort/sleep`, superfície
  nova e inofensiva). Padrões por prefixo ou sufixo (`./api/*.lazy`) foram descartados: um `*` não casa string
  vazia (`./api/cloudflare*` não resolve `api/cloudflare`) e nenhum agrupamento coeso cabe em um sufixo comum.
  Como todo arquivo dos novos subdiretórios é exportado, o espelho em `tsconfig.json`/`apps/p2/tsconfig.json`/
  `examples/tsconfig.json` pode ser uma chave por diretório público com fallbacks (TypeScript tenta cada
  substituição em ordem) e o de `vitest.base.ts` um alias por subdiretório com a lista de nomes: os ripples abaixo
  trazem o texto exato.
- `src/auth/oauth`: nada é público por caminho (as chaves `./oauth`, `./lazy-oauth`, `./bun-oauth` apontam para
  arquivos de `src/`); agrupado pelo tipo de concessão OAuth. `load.ts` resolve os fluxos por literal relativo ao
  próprio URL: o literal muda junto (a ferramenta reescreve), a profundidade do próprio `load.ts` não muda.
- `catalog/providers`: são definições escritas à mão (código com `models`/`compat`/`finalize`), descobertas por
  import estático em `catalog/providers/index.ts` (o gerador não lê o diretório). Agrupar só muda especificadores
  de import; prova de entrada idêntica do gerador abaixo (o gerador em si busca catálogos na rede: não roda aqui).
- `src/providers`: CONFLITO, sem movimentos (ver "O que não foi feito").
- `src` (raiz): CONFLITO; 13 arquivos fixos (ver "O que não foi feito").

## Árvore alvo

```text
packages/ai/src/api/                  infraestrutura comum às APIs: lazy, simple-options, transform-messages,
                                      constrained-sampling, strict-tool-limits, github-copilot-headers
packages/ai/src/api/anthropic/        Anthropic Messages (implementação + wrapper lazy)
packages/ai/src/api/bedrock/          Bedrock Converse Stream (implementação + wrapper lazy com import variável)
packages/ai/src/api/google/           Gemini e Vertex (implementações, wrappers lazy, conversão compartilhada)
packages/ai/src/api/mistral/          Mistral Conversations
packages/ai/src/api/nycode/           nycode Messages
packages/ai/src/api/openai/           OpenAI Completions e Responses, conversão Responses, prompt cache, verbosity
packages/ai/src/api/openai-codex/     OpenAI Codex Responses
packages/ai/src/api/azure/            Azure OpenAI Responses e sua configuração
packages/ai/src/api/classifiers/      classificadores (llama.cpp, OpenAI decisions) e o HTTP comum a eles
packages/ai/src/api/system-one/       classificadores System One (Typesafe, Workers AI) e o protocolo comum
packages/ai/src/api/images/           geração de imagens (OpenRouter)
packages/ai/src/api/cloudflare/       endpoints Cloudflare e transporte pelo binding AI
packages/ai/src/utils/                utilitários públicos sem grupo: identity, version, model-operations,
                                      provider-env, string-enum, transcript, validation
packages/ai/src/utils/abort/          sinais de abort combinados, operação com abort, sleep abortável
packages/ai/src/utils/json/           parse JSON com reparo e parser JSON incremental
packages/ai/src/utils/retry/          política de retry, classificação de erro de provedor, retry de stream
packages/ai/src/utils/stream/         EventStream e timeout de ociosidade de stream
packages/ai/src/utils/http/           headers, host de baseUrl, proxy HTTP do Node
packages/ai/src/utils/errors/         diagnóstico, corpo de erro limitado, ModelsError, overflow de contexto
packages/ai/src/utils/text/           texto de mensagens, sanitização unicode, cura de raciocínio vazado
packages/ai/src/utils/oauth/          JWT e páginas HTML do callback OAuth
packages/ai/src/utils/usage/          estimativa de tokens e custo reportado pelo OpenRouter
packages/ai/src/utils/ids/            hash e uuidv7
packages/ai/src/auth/oauth/           loader dos fluxos, validação de token, URL confiável, fluxos com as duas
                                      concessões (openai-codex, radius)
packages/ai/src/auth/oauth/authorization-code/  servidor de callback, PKCE e fluxos authorization code
packages/ai/src/auth/oauth/device-code/         polling device code e fluxos device code
packages/ai/catalog/providers/        registro (`index.ts`)
packages/ai/catalog/providers/labs/            laboratórios com API própria (Anthropic, Google, Meta, Mistral, Typesafe, xAI)
packages/ai/catalog/providers/labs-cn/         laboratórios chineses de um ou dois endpoints (Ant Ling, DeepSeek, MiniMax, Z.ai)
packages/ai/catalog/providers/openai/          OpenAI, OpenAI Codex e Azure (deriva da OpenAI)
packages/ai/catalog/providers/clouds/          plataformas de nuvem (Bedrock, Vertex, Workers AI)
packages/ai/catalog/providers/gateways/        roteadores e agregadores (OpenRouter, Vercel, AI Gateway, OpenCode, Copilot)
packages/ai/catalog/providers/open-model-hosts/ hosts de modelos abertos (Baseten, Cerebras, Fireworks, Groq, HF, NVIDIA, Together)
packages/ai/catalog/providers/moonshot/        Moonshot e Kimi Coding
packages/ai/catalog/providers/qwen/            planos Qwen Token Plan
packages/ai/catalog/providers/xiaomi/          Xiaomi e planos Token Plan
```

## Mapa de movimentos e renomeações

Nenhuma renomeação de arquivo; só movimentos. Mapas completos, legíveis por máquina (`old<TAB>new`):
`layout-maps/L06A-oauth.tsv` (10), `layout-maps/L06A-catalog.tsv` (42), `layout-maps/L06A-utils.tsv` (26),
`layout-maps/L06A-api.tsv` (39).

## Testes (baseline)

Arquivos (os mesmos antes e depois): `stream-idle-wiring`, `lazy-module-load`, `oauth-auth`,
`github-copilot-oauth`, `retry`, `streaming-json`, `openai-codex-stream`, `google-shared-retry`,
`together-model-generation`, `fireworks-model-generation` (`packages/ai/test/<nome>.test.ts`).
Antes: 9 arquivos passam, 1 falha; 266 testes passam, 5 falham. As 5 falhas são todas de
`lazy-module-load.test.ts`, ambientais e pré-existentes: o probe roda `src/index.ts` no Node e não acha
`node_modules/@nycode/telemetry/dist/index.js` (o worktree não tem build). `tsc --noEmit` limpo (0 linhas);
`check-ts-relative-imports` e `check-entry-graphs` passam.

## Diário

- 2026-12-01: relatório criado; inventário feito (achados: catalog/providers=43, src=22, src/api=45,
  src/auth/oauth=15, src/providers=96, src/utils=33). Próximo: ler exports, cabeçalhos e montar a árvore alvo.
- 2026-12-02: run retomado (o anterior morreu sem mover nada: `git status` limpo em packages/ai). Superfície
  pública levantada (acima). Próximo: decisões de layout por diretório, baseline, mapa.
- 2026-12-02: baseline registrado (tsc 0 linhas; checks de imports e entry graphs passam; 10 testes: 266/5, as 5
  falhas ambientais em `lazy-module-load`).
- 2026-12-02: lote `L06A-oauth` aplicado (10 movimentos, 74 literais em 24 arquivos; `load.ts` reescrito pela
  ferramenta). tsc 0 linhas. Ripple: `apps/p2/test/p2/worker-base.test.ts:42`.
- 2026-12-02: lote `L06A-catalog` aplicado (42 movimentos, 142 literais em 44 arquivos). Prova: hash SHA-256 da
  serialização de `PROVIDERS` (ids, ordem, valores e fonte das funções) igual antes e depois
  (`5e9864bc…2eb5`, 42 provedores; script `/tmp/l06a/dump-providers.mjs`, texto na seção do catálogo). tsc 0
  linhas. `catalog/README.md` atualizado. Próximo: lote utils com `exports` explícitos.
- 2026-12-02: lote `L06A-utils` aplicado (26 movimentos, 226 literais em 101 arquivos) e 26 chaves explícitas
  `./utils/<nome>` em `exports`. Lote `L06A-api` aplicado (39 movimentos, 502 literais em 186 arquivos) e 39 chaves
  `./api/<nome>`. tsc: `packages/ai` limpo; 13 erros TS2307 em coding-agent/durable (`@nycode/ai/utils|api/...`)
  que o ripple de `tsconfig.json` resolve: provado com tsconfig temporário que estende o raiz com o ripple (0 linhas
  no repositório inteiro). `check-entry-graphs` passa, e passa também com o ripple que cobre as chaves explícitas
  (33 utils checados). 10 testes: 265/6; a falha nova é `stream-idle-wiring` (lê `src/api/` plano), ripple
  verificado à parte. Próximo: biome, estrutura, raiz de `src`, relatório final.

## Prova da superfície pública

`/tmp/l06a/verify-surface.mjs` resolve, contra o `exports` atual (chave explícita primeiro, depois o padrão de
prefixo mais longo, como o Node), o subpath de cada arquivo que os padrões expunham em `HEAD`
(`src/{api,utils,providers}/*.ts`): 173 checados, 173 caem no arquivo movido (ou no mesmo, se não moveu), com
`types` = `import` trocando `.js` por `.d.ts`. Entrada fora da lista: `./api/does-not-exist` cai no padrão e não
tem fonte, como antes. `exports` passou de 12 para 77 chaves; nenhuma chave saiu ou mudou; `files` e `bin` intactos.

## Catálogo: prova de entrada idêntica do gerador

`catalog/generate.ts` só lê `PROVIDERS` de `catalog/providers/index.ts` (imports estáticos, nenhuma descoberta por
diretório); a saída depende só desses objetos e da ordem. `/tmp/l06a/dump-providers.mjs` serializa `PROVIDERS`
(ids, ordem, valores e `toString()` de cada função) e tira SHA-256: antes e depois
`5e9864bc1cbf305644cc4122b571b1c6f5a1c2985de72fdc2ed463883f4a2eb5` (42 provedores, 42875 bytes). O próprio
`npm run generate-models` não rodou: busca models.dev, OpenRouter, Vercel e NVIDIA pela rede.
`src/models.generated.ts`, os `src/providers/*.models.ts` e `src/providers/data/` não mudaram (`git diff` vazio).

## Estrutura

Antes (packages/ai, sem test/): `over-7-code-files` em `src` (22), `src/api` (45), `src/auth/oauth` (15),
`src/providers` (96), `src/utils` (33), `catalog/providers` (43).
Depois: `src` (22) e `src/providers` (96), os dois conflitos abaixo. `test` (225) é da lane de testes.

Arquivos acima de 800 linhas (entrada da fase 2): `src/models.ts` (1437), `src/types.ts` (1027),
`src/api/anthropic/anthropic-messages.ts` (2301), `src/api/bedrock/bedrock-converse-stream.ts` (1478),
`src/api/mistral/mistral-conversations.ts` (933), `src/api/openai/openai-completions.ts` (1806),
`src/api/openai/openai-responses-shared.ts` (977), `src/api/openai-codex/openai-codex-responses.ts` (2491).
Os +4 a +9 linhas vêm do Biome quebrando imports que ficaram mais longos.

## Testes (final)

Mesmos 10 arquivos: 8 passam, 2 falham; 265 passam, 6 falham. 5 são as falhas ambientais de
`lazy-module-load` (iguais ao baseline). A nova: `stream-idle-wiring.test.ts > wraps each adapter's stream loop`
lê `src/api/` sem recursão e procura os adaptadores pelo nome plano; o ripple 7 corrige, e a lógica dele foi
rodada à parte contra a árvore nova (10 adaptadores achados, todos com `withEnvStreamIdleTimeout(`).
tsc: `packages/ai` limpo; com o ripple 1 aplicado num tsconfig temporário, o repositório inteiro dá 0 linhas.
`check-ts-relative-imports` passa; `check-entry-graphs` passa (e passa com o ripple 6, cobrindo as 33 chaves de
utils). `biome check` limpo em `src`, `catalog`, `scripts` e `package.json`.

## Ripples fora do escopo

Formato `path | texto antigo exato | texto novo exato | por quê`. Os blocos longos estão em arquivos gerados pelos
scripts citados; o texto vai abaixo na íntegra.

1. `tsconfig.json` |    `"@nycode/ai/*": ["./packages/ai/src/*.ts", "./packages/ai/src/providers/*.ts"],` |
   as duas linhas abaixo seguidas da linha antiga sem mudança | espelha as chaves explícitas de `exports`
   (sem isso, 13 TS2307 em coding-agent e durable). TypeScript tenta as substituições em ordem; todo arquivo dos
   subdiretórios é exportado, então o espelho é exato.

```text
   "@nycode/ai/utils/*": ["./packages/ai/src/utils/*.ts", "./packages/ai/src/utils/abort/*.ts", "./packages/ai/src/utils/errors/*.ts", "./packages/ai/src/utils/http/*.ts", "./packages/ai/src/utils/ids/*.ts", "./packages/ai/src/utils/json/*.ts", "./packages/ai/src/utils/oauth/*.ts", "./packages/ai/src/utils/retry/*.ts", "./packages/ai/src/utils/stream/*.ts", "./packages/ai/src/utils/text/*.ts", "./packages/ai/src/utils/usage/*.ts"],
   "@nycode/ai/api/*": ["./packages/ai/src/api/*.ts", "./packages/ai/src/api/anthropic/*.ts", "./packages/ai/src/api/azure/*.ts", "./packages/ai/src/api/bedrock/*.ts", "./packages/ai/src/api/classifiers/*.ts", "./packages/ai/src/api/cloudflare/*.ts", "./packages/ai/src/api/google/*.ts", "./packages/ai/src/api/images/*.ts", "./packages/ai/src/api/mistral/*.ts", "./packages/ai/src/api/nycode/*.ts", "./packages/ai/src/api/openai/*.ts", "./packages/ai/src/api/openai-codex/*.ts", "./packages/ai/src/api/system-one/*.ts"],
```

1. `apps/p2/tsconfig.json` |    `"@nycode/ai/*": ["../../packages/ai/src/*.ts", "../../packages/ai/src/providers/*.ts"],` |
   as duas linhas abaixo antes da antiga | mesmo motivo (p2 importa `api/anthropic-messages.lazy`,
   `utils/estimate` etc.).

```text
   "@nycode/ai/utils/*": ["../../packages/ai/src/utils/*.ts", "../../packages/ai/src/utils/abort/*.ts", "../../packages/ai/src/utils/errors/*.ts", "../../packages/ai/src/utils/http/*.ts", "../../packages/ai/src/utils/ids/*.ts", "../../packages/ai/src/utils/json/*.ts", "../../packages/ai/src/utils/oauth/*.ts", "../../packages/ai/src/utils/retry/*.ts", "../../packages/ai/src/utils/stream/*.ts", "../../packages/ai/src/utils/text/*.ts", "../../packages/ai/src/utils/usage/*.ts"],
   "@nycode/ai/api/*": ["../../packages/ai/src/api/*.ts", "../../packages/ai/src/api/anthropic/*.ts", "../../packages/ai/src/api/azure/*.ts", "../../packages/ai/src/api/bedrock/*.ts", "../../packages/ai/src/api/classifiers/*.ts", "../../packages/ai/src/api/cloudflare/*.ts", "../../packages/ai/src/api/google/*.ts", "../../packages/ai/src/api/images/*.ts", "../../packages/ai/src/api/mistral/*.ts", "../../packages/ai/src/api/nycode/*.ts", "../../packages/ai/src/api/openai/*.ts", "../../packages/ai/src/api/openai-codex/*.ts", "../../packages/ai/src/api/system-one/*.ts"],
```

1. `packages/coding-agent/examples/tsconfig.json` | bloco `"@nycode/ai/*": [` (linhas 145-148) | as duas chaves
   abaixo antes dele (o arquivo usa arrays expandidos: o Biome formata) | mesmo motivo.

```text
   "@nycode/ai/utils/*": ["../../../packages/ai/src/utils/*.ts", "../../../packages/ai/src/utils/abort/*.ts", "../../../packages/ai/src/utils/errors/*.ts", "../../../packages/ai/src/utils/http/*.ts", "../../../packages/ai/src/utils/ids/*.ts", "../../../packages/ai/src/utils/json/*.ts", "../../../packages/ai/src/utils/oauth/*.ts", "../../../packages/ai/src/utils/retry/*.ts", "../../../packages/ai/src/utils/stream/*.ts", "../../../packages/ai/src/utils/text/*.ts", "../../../packages/ai/src/utils/usage/*.ts"],
   "@nycode/ai/api/*": ["../../../packages/ai/src/api/*.ts", "../../../packages/ai/src/api/anthropic/*.ts", "../../../packages/ai/src/api/azure/*.ts", "../../../packages/ai/src/api/bedrock/*.ts", "../../../packages/ai/src/api/classifiers/*.ts", "../../../packages/ai/src/api/cloudflare/*.ts", "../../../packages/ai/src/api/google/*.ts", "../../../packages/ai/src/api/images/*.ts", "../../../packages/ai/src/api/mistral/*.ts", "../../../packages/ai/src/api/nycode/*.ts", "../../../packages/ai/src/api/openai/*.ts", "../../../packages/ai/src/api/openai-codex/*.ts", "../../../packages/ai/src/api/system-one/*.ts"],
```

1. `packages/coding-agent/tsconfig.build.json` |    `"@nycode/ai/*": ["../ai/dist/*.d.ts", "../ai/dist/providers/*.d.ts"],` |
   as duas linhas abaixo antes da antiga | o build do coding-agent importa `api/anthropic-messages`,
   `api/llama-cpp-classify.lazy`, `api/typesafe-system-one.lazy`, `utils/retry`, `utils/oauth-page`.
   `packages/agent/tsconfig.build.json:7` tem a mesma chave mas nenhum import movido: opcional, por simetria.

```text
   "@nycode/ai/utils/*": ["../ai/dist/utils/*.d.ts", "../ai/dist/utils/abort/*.d.ts", "../ai/dist/utils/errors/*.d.ts", "../ai/dist/utils/http/*.d.ts", "../ai/dist/utils/ids/*.d.ts", "../ai/dist/utils/json/*.d.ts", "../ai/dist/utils/oauth/*.d.ts", "../ai/dist/utils/retry/*.d.ts", "../ai/dist/utils/stream/*.d.ts", "../ai/dist/utils/text/*.d.ts", "../ai/dist/utils/usage/*.d.ts"],
   "@nycode/ai/api/*": ["../ai/dist/api/*.d.ts", "../ai/dist/api/anthropic/*.d.ts", "../ai/dist/api/azure/*.d.ts", "../ai/dist/api/bedrock/*.d.ts", "../ai/dist/api/classifiers/*.d.ts", "../ai/dist/api/cloudflare/*.d.ts", "../ai/dist/api/google/*.d.ts", "../ai/dist/api/images/*.d.ts", "../ai/dist/api/mistral/*.d.ts", "../ai/dist/api/nycode/*.d.ts", "../ai/dist/api/openai/*.d.ts", "../ai/dist/api/openai-codex/*.d.ts", "../ai/dist/api/system-one/*.d.ts"],
```

1. `vitest.base.ts` | antes de    `{\n    find: /^@nycode\/ai\/utils\/(.+)$/,` (linha 106) | as 22 linhas abaixo |
   espelho dos aliases de teste (o alias genérico mapearia `utils/retry` para `src/utils/retry.ts`, que não existe).

```text
   { find: /^@nycode\/ai\/utils\/(abort|abort-signals|sleep)$/, replacement: `${workspaceSourcePaths.aiUtils}/abort/$1.ts` },
   { find: /^@nycode\/ai\/utils\/(diagnostics|error-body|models-error|overflow)$/, replacement: `${workspaceSourcePaths.aiUtils}/errors/$1.ts` },
   { find: /^@nycode\/ai\/utils\/(headers|host|node-http-proxy)$/, replacement: `${workspaceSourcePaths.aiUtils}/http/$1.ts` },
   { find: /^@nycode\/ai\/utils\/(hash|uuid)$/, replacement: `${workspaceSourcePaths.aiUtils}/ids/$1.ts` },
   { find: /^@nycode\/ai\/utils\/(json-parse|streaming-json)$/, replacement: `${workspaceSourcePaths.aiUtils}/json/$1.ts` },
   { find: /^@nycode\/ai\/utils\/(jwt|oauth-page)$/, replacement: `${workspaceSourcePaths.aiUtils}/oauth/$1.ts` },
   { find: /^@nycode\/ai\/utils\/(provider-retry|retry|stream-replay-retry)$/, replacement: `${workspaceSourcePaths.aiUtils}/retry/$1.ts` },
   { find: /^@nycode\/ai\/utils\/(event-stream|stream-idle)$/, replacement: `${workspaceSourcePaths.aiUtils}/stream/$1.ts` },
   { find: /^@nycode\/ai\/utils\/(leaked-thinking|sanitize-unicode|text)$/, replacement: `${workspaceSourcePaths.aiUtils}/text/$1.ts` },
   { find: /^@nycode\/ai\/utils\/(estimate|openrouter-cost)$/, replacement: `${workspaceSourcePaths.aiUtils}/usage/$1.ts` },
   { find: /^@nycode\/ai\/api\/(anthropic-messages|anthropic-messages\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/anthropic/$1.ts` },
   { find: /^@nycode\/ai\/api\/(azure-openai-config|azure-openai-responses|azure-openai-responses\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/azure/$1.ts` },
   { find: /^@nycode\/ai\/api\/(bedrock-converse-stream|bedrock-converse-stream\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/bedrock/$1.ts` },
   { find: /^@nycode\/ai\/api\/(classifier-shared|llama-cpp-classify|llama-cpp-classify\.lazy|openai-decisions|openai-decisions\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/classifiers/$1.ts` },
   { find: /^@nycode\/ai\/api\/(cloudflare|cloudflare-ai-binding)$/, replacement: `${workspaceSourcePaths.aiApi}/cloudflare/$1.ts` },
   { find: /^@nycode\/ai\/api\/(google-generative-ai|google-generative-ai\.lazy|google-shared|google-vertex|google-vertex\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/google/$1.ts` },
   { find: /^@nycode\/ai\/api\/(openrouter-images|openrouter-images\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/images/$1.ts` },
   { find: /^@nycode\/ai\/api\/(mistral-conversations|mistral-conversations\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/mistral/$1.ts` },
   { find: /^@nycode\/ai\/api\/(nycode-messages|nycode-messages\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/nycode/$1.ts` },
   { find: /^@nycode\/ai\/api\/(openai-completions|openai-completions\.lazy|openai-prompt-cache|openai-responses|openai-responses-shared|openai-responses\.lazy|openai-verbosity)$/, replacement: `${workspaceSourcePaths.aiApi}/openai/$1.ts` },
   { find: /^@nycode\/ai\/api\/(openai-codex-responses|openai-codex-responses\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/openai-codex/$1.ts` },
   { find: /^@nycode\/ai\/api\/(cloudflare-workers-ai-system-one|cloudflare-workers-ai-system-one\.lazy|system-one-shared|typesafe-system-one|typesafe-system-one\.lazy)$/, replacement: `${workspaceSourcePaths.aiApi}/system-one/$1.ts` },
```

1. `scripts/check-entry-graphs.mjs` | ver diff | sem ele o gate continua verde mas enfraquece em silêncio:
   (a) `resolveSpec` tenta `src/<tail>.ts` e trata `@nycode/ai/utils/retry` como externo, então o grafo de
   `packages/durable` "." deixa de contar os utils movidos; (b) `expand` do budget `./utils/*` só lista arquivos
   diretos de `src/utils`, então as 26 chaves explícitas ficam sem budget. O diff faz `resolveSpec` consultar a chave
   explícita de `exports` e `expand` incluir as chaves explícitas sob o prefixo do padrão. Verificado numa cópia em
   `/tmp/l06a/check-entry-graphs.mjs`: passa, 33 chaves de utils checadas. Também a linha 82 (comentário):
   `utils/streaming-json.ts (and its json-parse.ts)` -> `utils/json/streaming-json.ts (and its json-parse.ts)`.

```diff
18c18
< const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
---
> const ROOT = "<raiz da worktree>";
110a111,119
> const manifests = new Map();
> /** The `exports` map of the workspace package whose source root is `src`. */
> function exportsOf(src) {
>  if (!manifests.has(src)) {
>   manifests.set(src, JSON.parse(readFileSync(resolve(ROOT, dirname(src), "package.json"), "utf8")).exports ?? {});
>  }
>  return manifests.get(src);
> }
> 
123a133,137
>   // An explicit `exports` key wins over the source tree layout, as it does in Node.
>   const declared = exportsOf(src)[`./${tail}`];
>   const target = typeof declared === "string" ? declared : declared?.import;
>   const explicit = target === undefined ? undefined : sourceFor(dirname(src), target);
>   if (explicit) return explicit;
154c168
< function expand(pkgDir, entry, target) {
---
> function expand(pkgDir, entry, target, manifest) {
157,163c171,184
<  if (!existsSync(dir)) return [];
<  return readdirSync(dir)
<   .filter((name) => name.endsWith(".ts"))
<   .map((name) => {
<    const stem = name.slice(0, -".ts".length);
<    return [entry.replaceAll("*", stem), target.replaceAll("*", stem)];
<   });
---
>  const listed = existsSync(dir)
>   ? readdirSync(dir)
>     .filter((name) => name.endsWith(".ts") && !manifest.exports[entry.replaceAll("*", name.slice(0, -".ts".length))])
>     .map((name) => {
>      const stem = name.slice(0, -".ts".length);
>      return [entry.replaceAll("*", stem), target.replaceAll("*", stem)];
>     })
>   : [];
>  // Explicit keys under the wildcard's prefix (files moved below it) carry the same budget.
>  const prefix = entry.slice(0, entry.indexOf("*"));
>  const explicit = Object.entries(manifest.exports)
>   .filter(([key]) => !key.includes("*") && key.startsWith(prefix))
>   .map(([key, value]) => [key, typeof value === "string" ? value : value.import]);
>  return [...listed, ...explicit];
177c198
<   for (const [name, distPath] of expand(pkgDir, entry, target)) {
---
>   for (const [name, distPath] of expand(pkgDir, entry, target, manifest)) {
```

1. `packages/ai/test/stream-idle-wiring.test.ts` (linhas 131-144) | `readdirSync(dir).filter(` e os nomes
   `"anthropic-messages.ts"`, `"openai-completions.ts"`, `"openai-responses.ts"`, `"azure-openai-responses.ts"`,
   `"openai-codex-responses.ts"`, `"google-generative-ai.ts"`, `"google-vertex.ts"`, `"bedrock-converse-stream.ts"`,
   `"mistral-conversations.ts"`, `"nycode-messages.ts"` | `readdirSync(dir, { recursive: true }).filter(` e
   `"anthropic/anthropic-messages.ts"`, `"openai/openai-completions.ts"`, `"openai/openai-responses.ts"`,
   `"azure/azure-openai-responses.ts"`, `"openai-codex/openai-codex-responses.ts"`, `"google/google-generative-ai.ts"`,
   `"google/google-vertex.ts"`, `"bedrock/bedrock-converse-stream.ts"`, `"mistral/mistral-conversations.ts"`,
   `"nycode/nycode-messages.ts"` | o teste lê o diretório plano (falha hoje).
2. `apps/p2/test/p2/worker-base.test.ts:42` | `"auth/oauth/anthropic.ts", "api/bedrock-converse-stream.ts"` |
   `"auth/oauth/authorization-code/anthropic.ts", "api/bedrock/bedrock-converse-stream.ts"` | caminhos de fonte
   procurados nos chunks do bundle (`radius.ts` não mudou).
3. `apps/p2/test/p2/worker-oauth.test.ts:26` | `join(ai, "api/bedrock-converse-stream.lazy.ts")` |
   `join(ai, "api/bedrock/bedrock-converse-stream.lazy.ts")` | caminho montado por `join`, a ferramenta não reescreve.
4. `scripts/build-coding-agent-bundle.mjs:170` | `"packages/ai/dist/api/bedrock-converse-stream.lazy.js"` |
    `"packages/ai/dist/api/bedrock/bedrock-converse-stream.lazy.js"` | saída do bundle procurada pelo caminho
    (`dist/auth/oauth/load.js` da linha 171 não mudou).
5. `scripts/check-empty-catch.baseline.json:2-3` | `"packages/ai/src/api/mistral-conversations.ts"`,
    `"packages/ai/src/api/openai-codex-responses.ts"` | `"packages/ai/src/api/mistral/mistral-conversations.ts"`,
    `"packages/ai/src/api/openai-codex/openai-codex-responses.ts"` | baseline por caminho.
6. `scripts/ci/lint/structure-upstream.txt:5-10` | `packages/ai/src/api/anthropic-messages.ts`,
    `.../bedrock-converse-stream.ts`, `.../mistral-conversations.ts`, `.../openai-codex-responses.ts`,
    `.../openai-completions.ts`, `.../openai-responses-shared.ts` | `packages/ai/src/api/anthropic/anthropic-messages.ts`,
    `packages/ai/src/api/bedrock/bedrock-converse-stream.ts`, `packages/ai/src/api/mistral/mistral-conversations.ts`,
    `packages/ai/src/api/openai-codex/openai-codex-responses.ts`, `packages/ai/src/api/openai/openai-completions.ts`,
    `packages/ai/src/api/openai/openai-responses-shared.ts` | lista de upstream acima de 800 linhas, por caminho.
7. `.nycode/skills/add-llm-provider.md` | linha 19 `- \`src/api/<api-id>.ts\` exports exactly`; linha 22
    `\`src/api/<api-id>.lazy.ts\``; linha 24`The \`./api/*\` subpath export in \`package.json\` already covers the new module.`;
    linha 26`(\`packages/ai/catalog/providers/<id>.ts\`)` | `src/api/<group>/<api-id>.ts`;`src/api/<group>/<api-id>.lazy.ts`;
    `A file under \`src/api/<group>/\` needs explicit \`./api/<api-id>\` and \`./api/<api-id>.lazy\` keys in \`package.json\` \`exports\` and the name in the group's alias in \`vitest.base.ts\`; a new group also needs its entry in the \`@nycode/ai/api/*\` paths of \`tsconfig.json\`, \`apps/p2/tsconfig.json\`, \`packages/coding-agent/examples/tsconfig.json\` and \`packages/coding-agent/tsconfig.build.json\`.`;
    `(\`packages/ai/catalog/providers/<group>/<id>.ts\`)` | o roteiro de novo provedor mudou.
8. `packages/ai/README.md` | linha 1933 `#### 2. API Implementation (\`src/api/<api-id>.ts\`, only for a new API)`;
    linha 1942`\`src/api/<api-id>.lazy.ts\``; linha 1944`(\`catalog/providers/<id>.ts\`)` | `src/api/<group>/<api-id>.ts`;
    `src/api/<group>/<api-id>.lazy.ts`;`(\`catalog/providers/<group>/<id>.ts\`)` | mesmo motivo (README não é caminho meu).
9. `packages/coding-agent/examples/extensions/custom-provider-anthropic/index.ts:168` |
    `packages/ai/src/api/anthropic-messages.ts` | `packages/ai/src/api/anthropic/anthropic-messages.ts` | comentário.
10. `docs/catalogo-modelos-aposentados-2026-12-01.md:24` | `packages/ai/catalog/providers/groq.ts` |
    `packages/ai/catalog/providers/open-model-hosts/groq.ts` | menção de caminho.
11. Opcionais (notas de pesquisa datadas, registro histórico): `docs/research/2026-12-02-observabilidade-sota.md`
    (30, 148: `ai/src/utils/provider-retry.ts` -> `ai/src/utils/retry/provider-retry.ts`,
    `ai/src/api/anthropic-messages.ts` -> `ai/src/api/anthropic/anthropic-messages.ts`),
    `docs/harness/devin-provider-2026-11-26.md:77` (`packages/ai/src/utils/retry.ts` -> `packages/ai/src/utils/retry/retry.ts`).
    `docs/audits/**` antigos citam caminhos velhos: são registro histórico, não ripple.

Sem impacto: `.gitleaks.toml` e `scripts/check-leaks.sh` (só caminhos de teste e `providers/data/`),
`scripts/check-browser-smoke.mjs` (compat, models.generated, providers/all, providers/data),
`scripts/sync-versions.js` (`src/utils/version.ts` ficou), `sideEffects` (os três arquivos ficaram).

## Partição proposta para a fase 2

Linhas aproximadas (fonte + testes de `packages/ai/test` pelo prefixo do nome; a lane de testes ainda vai
espelhar a árvore).

| Grupo | Diretórios | Linhas | Acima de 800 |
| --- | --- | --- | --- |
| F2-A | `src/api/anthropic` + testes `anthropic-*` | ~7.700 | anthropic-messages.ts |
| F2-B | `src/api/bedrock`, `src/api/mistral`, `src/api/nycode` + testes | ~6.900 | bedrock-converse-stream.ts, mistral-conversations.ts |
| F2-C | `src/api/openai-codex` + testes `openai-codex-*` | ~6.600 | openai-codex-responses.ts, test/openai-codex-stream.test.ts |
| F2-D | `src/api/openai` + testes `openai-completions-*`, `openai-responses-*` | ~10.800 | openai-completions.ts, openai-responses-shared.ts, test/openai-completions-tool-choice.test.ts |
| F2-E | `src/api` (raiz), `src/api/{azure,google,cloudflare,images,classifiers,system-one}` + testes | ~9.500 | nenhum |
| F2-F | `src/utils/**` + testes de utils | ~9.600 | test/streaming-json.test.ts |
| F2-G | `src/auth/**` + testes de oauth e auth | ~8.600 | nenhum |
| F2-H | `catalog/**`, `scripts/` + testes de geração de catálogo | ~7.400 | nenhum |
| F2-I | `src` (raiz), `src/compat`, `src/providers/**` + testes restantes | >10.000 | models.ts, types.ts e vários testes; depende dos conflitos abaixo |

## O que não foi feito e por quê

**`src/providers` (96 arquivos, `incomplete`).** 43 são os embrulhos gerados `<id>.models.ts`, que não podem sair
do lugar: `src/models.generated.ts` (proibido editar) importa `./providers/<id>.models.ts`, e
`scripts/model-data.ts` exige os shards em `src/providers` (regex e `readdirSync`). Mesmo movendo os 53 escritos à
mão, o diretório fica com 43. Opções:
- (a) Exclusão estrutural dos `src/providers/*.models.ts` como gerados (cabeçalho "auto-generated by
  catalog/generate.ts"; o validador `check:model-data` prova o par aggregator/shards). Custo: mudar
  `structure.py`/a regra do gate; depois, agrupar os 53 escritos à mão com ~50 chaves explícitas
  `./providers/<id>` mais espelhos (mesmo padrão de api/utils).
- (b) Mudar o gerador para escrever os shards em `src/providers/models/<id>.models.ts`, com a chave de padrão
  `"./providers/*.models": "./dist/providers/models/*.models.js"` (sufixo: preserva `providers/<id>.models` sem
  chave por arquivo), atualizar `scripts/model-data.ts` e regenerar. Custo: a regeneração precisa de rede (e
  costuma trazer metadados novos do upstream); o diff de `models.generated.ts` vira só de caminhos se rodar
  logo após um generate limpo. Depois, ainda os 53 escritos à mão (como em a).
- (c) Aceitar `src/providers` como exceção documentada (um arquivo por provedor é o contrato público
  `@nycode/ai/providers/<id>`). Custo: zero código; o limite de 7 deixa de valer ali.

**`src` raiz (22 arquivos, `incomplete`).** 13 estão presos: 9 alvos de chaves explícitas de `exports`
(`index`, `models`, `session-resources`, `compat`, `oauth`, `bedrock-provider`, `bun-oauth`,
`lazy-bedrock-provider`, `lazy-oauth`), `cli.ts` (`bin`), `models.generated.ts` (gerado), `model-catalog.ts`
(importado por `../model-catalog.ts` dos 43 shards gerados) e `images.ts` (`sideEffects`). Mover os 9 irmãos
livres (`cache-warming`, `env-api-keys`, `image-models`, `images-api-registry`, `leak-heal-stream`,
`legacy-api-aliases`, `models-store`, `telemetry`, `types`) leva a 13, ainda acima de 7, e move `types.ts`, citado
por docs e pela skill de provedor. Parei aqui. Opções: (a) exceção para arquivos de entrada da raiz e então mover
os 9 irmãos (grupos sugeridos: `src/catalog/` para image-models, images-api-registry, models-store,
legacy-api-aliases; `src/auth/` para env-api-keys; `src/stream/` para cache-warming e leak-heal-stream; types e
telemetry ficam); (b) permitir retargeting das chaves explícitas para subdiretórios (contrário ao
`contrato-de-layout.md`, que fixa o caminho dos alvos de `exports`).

**Não rodado:** `npm run generate-models` (rede), a suíte inteira de `packages/ai` (fora do brief), testes de
apps/p2 e de coding-agent afetados pelos ripples.

## Diário (continuação)

- 2026-12-02: Biome aplicado nos caminhos próprios (38 arquivos: imports reordenados/quebrados, gerados
  intocados). Estrutura: sobram `src` (22) e `src/providers` (96), conflitos documentados. Prova da superfície
  (173/173). Relatório final escrito. Fim da lane.
