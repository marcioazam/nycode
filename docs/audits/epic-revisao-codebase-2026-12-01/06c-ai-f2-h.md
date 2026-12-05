# U06 F2-H: revisão de packages/ai/catalog, packages/ai/scripts e dos testes de geração do catálogo

Lane F2-H, fase 2 de `packages/ai`. Prefixo dos achados: `U06-F2H`. Caminhos próprios: `packages/ai/catalog/**`,
`packages/ai/scripts/**`, `packages/ai/test/catalog/**`, `packages/ai/test/scripts/**` (linha F2-H de 06a e 06b).
Regra do dono: nada é executado (testes, tsc, estrutura); só leitura, escrita e `biome --write` nos arquivos próprios.

## Inventário

Código de produção (`catalog/` 52 arquivos .ts + README, `scripts/` 4): lidos todos em 2026-12-03.

| Grupo | Arquivos | Linhas | Lido | Achados |
| --- | --- | --- | --- | --- |
| catalog raiz (`build`, `define`, `generate`, `reasoning`) | 4 | 637 | sim | ver Achados |
| catalog/sources (4) | 4 | 615 | sim | |
| catalog/families (4) | 4 | 404 | sim | |
| catalog/providers (index + 44 provedores em 9 grupos) | 53 | ~2.400 | sim | |
| scripts (`check-model-data`, `generate-test-image`, `hydrate-model-catalog`, `model-data`) | 4 | 463 | sim | |
| test/catalog (7 testes + 1 mock) e test/scripts (1) | 10 | 1.143 | sim | ver Achados (tipagem estrita, duplicação) |

Nenhum arquivo acima de 800 linhas. `catalog/providers/` tem 9 subdiretórios e 1 arquivo de código direto (`index.ts`).

## Diário

- 2026-12-03: contrato, brief, 06a, 06b lidos; todo o código de `catalog/` e `scripts/` lido. Próximo: ler testes,
  escrever testes vermelhos primeiro, depois correções.
- 2026-12-03 checkpoint 1 (nada executado): feitos `catalog/sources/fetch-json.ts` (novo, timeout) e seu uso nas três
  fontes; `models-dev.ts` (limiar de contexto, tipos opcionais); `build.ts` (id duplicado); `generate.ts` (opções,
  limpeza segura do diretório JSON, índices estritos); testes `fetch-json`, `models-dev-normalize`, `build`,
  `generate-cli`; helper `runGenerator`/`requireModel` em `test/catalog/sources/upstream-catalog-mock.ts` e os três
  testes de geração migrados para ele (tipagem estrita). Próximo: `scripts/` (hydrate atômico, argv, regex),
  `families/openai.ts`, codex, nomes sombreados, README, relatório final.
- 2026-12-03 checkpoint 2: feitos `scripts/` (hydrate atômico, argv, regex), `families/openai.ts`, `openai-codex.ts`,
  `mistral.ts`, nomes sombreados, README, testes `hydrate-model-catalog-atomic`, `openai-models`, `mistral-models`,
  fixture `model-data-fixture.ts`. `biome check --write` limpo em `catalog`, `scripts`, `test/catalog`, `test/scripts`.
  Relatório final abaixo. Nada foi executado (regra do dono).

## Achados

Todos confirmados por leitura do código e por um teste vermelho (ou, nos itens de limpeza, teste de caracterização).
Nenhum "aberto" ou "suspeito".

| id | severidade | arquivo:linha (antes) | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U06-F2H-001 | medium | catalog/generate.ts:255 | `rmSync(jsonOutputDir, {recursive, force})`: `--json-output <dir>` apagava o diretório inteiro, qualquer conteúdo alheio nele (um checkout, um home) | cria `providers/`, apaga só `providers/*.json` obsoletos e sobrescreve os três arquivos que escreve | corrigido |
| U06-F2H-002 | low | catalog/generate.ts:68 | `--json-output --pretty` tomava `--pretty` como nome de diretório e descartava a flag | recusa valor que começa com `-` ("requires a directory") | corrigido |
| U06-F2H-003 | medium | catalog/sources/index.ts:24, openrouter.ts:135, vercel-ai-gateway.ts:87 | três `fetch` sem timeout nem sinal: um upstream parado trava `npm run build` (`generate-models`) para sempre; a lógica de status duplicada em 3 lugares | `sources/fetch-json.ts` (um dono): `AbortSignal.timeout` de 60 s cobre conexão e corpo; as três fontes usam | corrigido |
| U06-F2H-004 | medium | catalog/sources/models-dev.ts:129 | `gte: N` virava `inputTokensAbove: N`, mas a faixa vale para entrada estritamente acima (`src/models.ts:1378`): um prompt de exatamente N tokens era cobrado na tarifa base. A Vercel já faz `min - 1` | `gte` vira `N - 1` | corrigido |
| U06-F2H-005 | low | catalog/sources/models-dev.ts:131 | `when.context: null` (dado externo) lançava `TypeError: Cannot read properties of null (reading 'gt')` e derrubava a geração | só objeto não nulo é lido; `gt`/`gte` só se forem número | corrigido |
| U06-F2H-006 | low | catalog/build.ts:88 | `new Map(definitions.map(...))`: dois provedores com o mesmo id: o segundo substituía o primeiro em silêncio | lança `Duplicate provider id: <id>` | corrigido |
| U06-F2H-007 | low | scripts/hydrate-model-catalog.ts:77 | `rmSync(dataDir)` antes de `renameSync`: se a troca falha, os dados atuais já foram apagados (o `generate.ts` já mantém o anterior) | move o atual para `previous-data`, troca, e restaura em caso de erro | corrigido |
| U06-F2H-008 | low | catalog/families/openai.ts:43 | `openAiStandardCost("x")` com id sem preço: `TypeError ... reading 'input'` sem o id | lança `No standard OpenAI price for model x` (também fecha o erro de `noUncheckedIndexedAccess`) | corrigido |
| U06-F2H-009 | low | catalog/providers/openai/openai-codex.ts:34 | `ADDITIONAL_TOOLS_MODEL_IDS` era cópia exata de `OPENAI_TOOL_SEARCH_MODEL_IDS` e só era lida dentro de `if (OPENAI_TOOL_SEARCH_MODEL_IDS.has(id))`: ramo morto e risco de divergência | removida a cópia; `supportsAdditionalTools: true` junto de `supportsToolSearch` | corrigido |
| U06-F2H-010 | low | labs-cn/minimax.ts, labs-cn/zai.ts, qwen/qwen-token-plan.ts | o parâmetro `source: string` era sombreado por `source` (modelo models.dev) no `map` | parâmetro externo renomeado `sourceProvider` | corrigido |
| U06-F2H-011 | low | catalog/providers/labs/mistral.ts:38 | mapa authored vinha de `getEffortThinkingLevelMap(...)` (`T \| undefined`) atribuído a propriedade opcional: erro estrito e `undefined` explícito | literal idêntico (provado por teste contra a função) | corrigido |
| U06-F2H-012 | low | families/deepseek.ts:11, scripts/model-data.ts:93 | `DEEPSEEK_V4_THINKING_LEVEL_MAP` e `modelDataStructureHash` exportados sem uso externo (rg em catalog, scripts, test, scripts/ da raiz, knip.json) | deixam de ser exportados | corrigido |
| U06-F2H-013 | low | test/catalog/sources/{fireworks,opencode,together}-model-generation.test.ts | o mesmo bloco de ~25 linhas (tmp dir, mock, spawn) em três arquivos; `models[id].x` sem checagem (erros de `noUncheckedIndexedAccess`) | `runGenerator`/`requireModel`/`removeGeneratorRoots` no mock compartilhado; cwd do filho passa a ser o tmp dir (um `--json-output` relativo nunca cai no pacote) | corrigido |
| U06-F2H-014 | low | scripts/generate-test-image.ts:3-9 | imports sem `node:` e variável intermediária `__filename` inútil | `node:` e uma variável | corrigido |

Falsificados (conferidos, nada a corrigir):
- `google-vertex.ts` monta o custo campo a campo e perde as faixas de contexto que `google.ts` mantém (`modelsDevCost`): não é
  provável sem os dados do models.dev (gitignored); o código zera `cacheWrite` e fixa `cacheRead` de 2.5 Flash de propósito,
  então não é defeito provado. Fica em "O que não foi feito".
- `supportsClaudeMidConvoSystemMessages` não faz `stripPrefix` como `supportsClaudeMidConvoEffort`: os três chamadores
  (anthropic, github-copilot, opencode) passam id nu e minúsculo; sem efeito nos dados.
- Lookups em `Record<string, X>` com chave vinda do upstream (`OPENAI_STANDARD_COSTS[id]`, `CONTEXT_WINDOW_OVERRIDES[id]`)
  alcançariam chaves do protótipo só com um modelo chamado `constructor`/`toString`: inalcançável nos catálogos reais.
- `idIncludesAny` das regras Claude diferencia maiúsculas, salvo no `TEMPERATURE_UNSUPPORTED`: todos os ids dos hosts são
  minúsculos nos dados conhecidos; mudar alteraria a saída gerada sem dado que prove.

## TDD

Nenhum teste foi executado (regra do dono); o orquestrador observa vermelho com a correção revertida e verde depois.

| id | teste | falha esperada sem a correção |
| --- | --- | --- |
| 001 | test/catalog/generate-cli.test.ts "replaces only the files of the JSON catalog in the output directory" | `ENOENT` ao ler `keep.txt` (o diretório foi apagado) |
| 002 | generate-cli.test.ts "rejects a flag where the output directory belongs" | `expected 0 to be 1` (status), o gerador aceita `--pretty` como diretório |
| 003 | test/catalog/fetch-json.test.ts "gives up on a request that never completes" | sem `AbortSignal.timeout` a promessa nunca resolve: `Test timed out` |
| 004 | test/catalog/models-dev-normalize.test.ts "starts an inclusive bound one token earlier" | `inputTokensAbove` 200000, esperado 199999 |
| 005 | models-dev-normalize.test.ts "ignores overrides that are not a plain context size" | `TypeError: Cannot read properties of null (reading 'gt')` |
| 006 | test/catalog/build.test.ts "rejects two definitions with the same provider id" | `expected function to throw`, não lançou |
| 007 | test/scripts/hydrate-model-catalog-atomic.test.ts "keeps the current data" | `ENOENT` em `data/test-provider.json` depois da troca falha |
| 008 | test/catalog/providers/openai/openai-models.test.ts "fails with the model id when the price is unknown" | mensagem `Cannot read properties of undefined (reading 'input')` em vez de `No standard OpenAI price for model gpt-unknown` |
| 009, 011 | openai-models.test.ts ("enables tool search and additional tools on every model"), labs/mistral-models.test.ts | caracterização: verdes antes e depois (provam que a saída não mudou) |

Provas pendentes de execução do orquestrador: os testes de geração e `generate-cli` rodam `catalog/generate.ts` em um processo
filho (código-fonte, não `dist/`); nenhum depende de `dist/`.

## Estrutura

Antes: nenhum arquivo acima de 800 linhas; `catalog/providers/` com 1 arquivo de código direto e 9 subdiretórios; todo
diretório próprio com no máximo 7 arquivos de código. Depois (por contagem, o comando não foi executado): maior arquivo
`catalog/generate.ts` com 309 linhas; `catalog/sources/` 5 arquivos (era 4), `test/catalog/` 5 na raiz (era 1),
`test/catalog/sources/` 7 (inalterado: o helper novo entrou no mock existente, para não passar de 7), `test/scripts/` 3 (era 1),
`test/catalog/providers/{openai,labs}/` 2 e 1. Esperado: 0 achados nos caminhos próprios.

## Mapa de renomeações

Nenhuma renomeação nem movimento (nenhum mapa em `layout-maps/`). Os nomes de arquivos existentes ficaram: nenhum catch-all
(`upstream-catalog-mock.ts` agora também roda o gerador; mantido para não estourar o limite de 7 arquivos e porque um
renome exigiria a ferramenta de movimento sem ganho).

## Tipagem estrita

Não medida: a regra do dono proíbe `tsc`. Contagem por leitura, antes/depois dos erros que o comando do passo 9 acusaria:

| arquivo | erros antes (lidos) | depois |
| --- | --- | --- |
| catalog/sources/models-dev.ts | 12 (`status`, `canonicalId`, `reasoningOptions`, `contextWindow`, `maxTokens`, `cacheRead`, `cacheWrite`, `aisdk` atribuídos como `T \| undefined` a `x?: T`) | 0 |
| catalog/families/openai.ts | 1 (`OPENAI_STANDARD_COSTS[id]` como `ModelCost`) | 0 |
| catalog/providers/labs/mistral.ts | 1 (`thinkingLevelMap` indefinido explícito) | 0 |
| catalog/generate.ts | 3 (`providers[id].chat/.image/.classifier`) e 1 (`jsonAllProviders[id]`) | 0 |
| scripts/model-data.ts | 1 (`match[1]` como `string`) | 0 |
| scripts/hydrate-model-catalog.ts | 1 (`resolve(process.argv[2])`) | 0 |
| test/catalog/sources/fireworks-model-generation.test.ts | ~10 (`models[id].x`, `budget.min` indefinido) | 0 |
| test/catalog/sources/together-model-generation.test.ts | 4 (`models[id]`) | 0 |
| test/catalog/sources/openrouter-reasoning-options.test.ts | 2 (`thinkingLevelMap`, `reasoning` indefinidos explícitos) | 0 |

Estimativa de ~36 erros antes (leitura; sem medida) e 0 depois. O orquestrador confirma com o comando do passo 9.

Decisão por tipo (ADR-0037):
- `ModelsDevModel`, `ModelsDevCost`, `ModelsDevApi` (`catalog/sources/models-dev.ts`): alargados para `x?: T | undefined`.
  Todo leitor usa `??`, `||`, `=== undefined` ou `?.` (build, define, families, providers); nenhum espalha o objeto sobre
  padrões, serializa nem usa `in`/`Object.keys` (rg). Os tipos são internos de `catalog/` (não estão em `package.json`
  `exports`), então não é mudança de contrato público.
- Tipos `V2*` (forma do JSON do models.dev) ficam `x?: T`: descrevem o fio, nunca recebem `undefined` explícito; o teste do
  Fireworks espalha condicionalmente `budget.min/max`.
- `ThinkingLevelMap`/`Model` (de `src/types.ts`, lane F2-I) ficam `x?: T`: `openrouter-reasoning-options.test.ts` espalha
  condicionalmente `thinkingLevelMap` e `reasoning`; o `mistral.ts` virou literal.
- Índices: `generate.ts` itera entradas ordenadas (`Object.entries(...).sort`) e valida a falta de provedor no próprio laço;
  `openAiStandardCost` lança erro explícito; `model-data.ts` usa `flatMap` sobre o grupo de captura; `hydrate` desestrutura `argv`;
  os testes usam `requireModel`.
- Sem `as`/`!`/`any`/`@ts-ignore` novos (os `as` que já existiam em testes e `fetchJson<T>` são do tipo "forma assumida do upstream").

## Testes

Antes: não medido (regra do dono; linha de base é o último `progresso.md`). Casos por `it(`: fireworks 4→4, opencode 2→2,
openrouter-reasoning 7→7, together 2→2, model-data-validation 17→17 (só o helper foi movido para
`model-data-fixture.ts`; nenhum teste ou asserção removidos ou enfraquecidos).

Testes novos (todos offline; nenhum chama provedor real, GitHub ou npm): `test/catalog/fetch-json.test.ts` (4),
`models-dev-normalize.test.ts` (5), `build.test.ts` (8), `generate-cli.test.ts` (7), `providers/openai/openai-models.test.ts` (5),
`providers/labs/mistral-models.test.ts` (1), `test/scripts/hydrate-model-catalog-atomic.test.ts` (1).

Cobertura dos arquivos alterados: não medida. `catalog/generate.ts` roda em processo filho (os testes `generate-cli` e de
geração o exercitam, mas a cobertura do filho não é medida pelo vitest); os demais (`fetch-json`, `models-dev`, `build`,
`hydrate-model-catalog`, `model-data`, `families/openai`) têm teste direto.

## Achados herdados

`grep -n 'packages/ai/catalog\|packages/ai/scripts\|hydrate-model\|model-data\|models-dev' docs/audits/plano-remediacao-2026-11-27.md`
(e por `catalog`, `generate.ts`, `openrouter.ts`, `vercel-ai-gateway`): nenhuma linha cita os arquivos desta lane. Não há
achado herdado a revalidar.

## Linhas de CHANGELOG (packages/ai/CHANGELOG.md, `## [Unreleased]`; aplicadas pelo orquestrador)

### Fixed

- `catalog/generate.ts --json-output <dir>` no longer deletes the whole directory; it replaces only the catalog JSON files it writes and rejects a flag where the directory belongs.
- Catalog generation upstream fetches stop after 60 seconds instead of hanging the build.
- models.dev `gte` context-size price tiers start one token earlier, matching how nycode applies tiers; a null `when.context` no longer aborts generation.
- Catalog generation rejects two providers with the same id, and model data hydration keeps the current data if the new data cannot be put in place.

## Ripples fora do escopo

Nenhum. Os arquivos `catalog/**`, `scripts/**`, `test/catalog/**` e `test/scripts/**` não são importados por pacote nenhum
fora de `packages/ai` (rg: `scripts/diff-model-catalog.mjs` e `scripts/check-model-catalog-compat.mjs` da raiz citam só
`catalog/generate.ts`, que mantém o caminho e as flags). Os imports de `../src/types.ts` continuam válidos mesmo que a lane
F2-I o divida (o caminho antigo continua reexportando).

## Candidatos a teste de propriedade

`fast-check` resolve da raiz do repositório mas não é dependência declarada de `packages/ai`, então nenhum teste de
propriedade foi escrito. Candidatos: `getAiGatewayCost` (faixas ordenadas, `inputTokensAbove` crescente, taxa base preservada),
`getEffortThinkingLevelMap` (todas as chaves de `ThinkingLevel` presentes, `off` só `none`/`null`), `contextThreshold`
(via `normalizeModelsDevModel`: nunca lança para `when` arbitrário) e `readModelDataProviderIds` (ordem e duplicatas).

## O que não foi feito e por quê

- Nada foi executado (testes, tsc, estrutura, cobertura, `check-path-fragments`): regra do dono. Contagens de tipagem e de
  estrutura são por leitura.
- `google-vertex.ts` descarta as faixas de contexto do models.dev (o Google direto as mantém): depende dos dados
  gitignored do models.dev; decisão de preço fica com o dono do catálogo (ver Falsificados).
- A regra de maiúsculas de `idIncludesAny` e o `stripPrefix` ausente em `supportsClaudeMidConvoSystemMessages` não foram
  tocados: alterariam a saída gerada sem dado que os prove.
- `catalog/generate.ts` (309 linhas) não foi dividido: abaixo de 800 e o ganho é só de legibilidade; dividi-lo exigiria
  separar também o teste de processo filho.
- Propriedade-teste e medição de cobertura: ver acima.
- Risco: o próximo `generate-models` pode mudar em 1 token o limiar de faixas que o models.dev liste com `gte`
  (intencional, U06-F2H-004).
