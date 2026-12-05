# Testes presos a modelos que saíram do catálogo (2026-12-01)

## Problema

O catálogo de modelos (`packages/ai/src/providers/data/`, fora do git) é regerado a cada `npm run build` a partir do models.dev. Entre 2026-12-01 00:12Z e 04:08Z o models.dev deixou de listar 15 pares provedor/modelo. Testes que chamavam `getModel`/`getBuiltinModel` com esses ids passaram a falhar no `npm run check` (TS2345: o id deixou de ser um literal válido) e em `scripts/session-reports/session-context-stats.test.mjs` (o modelo não resolve mais a janela de contexto). Isso quebra o build de `main` e de todo PR, porque o CI também roda `npm run build`.

Causa principal: a Anthropic aposentou `claude-sonnet-4-5` (e `claude-sonnet-4-5-20250929`) na API em 2026-11-30; pedidos a ele devolvem 404 `not_found_error`. Fonte: <https://platform.claude.com/docs/en/about-claude/model-deprecations> ("2026-09-30: Claude Sonnet 4.5 model", aposentadoria em 30 de novembro de 2026, substituto recomendado `claude-sonnet-5-5`).

Removidos do catálogo (comparação entre os snapshots de 00:12Z e 04:08Z):

| Provedor | Modelo | Uso nos testes |
| --- | --- | --- |
| anthropic | `claude-sonnet-4-5`, `claude-sonnet-4-5-20250929` | modelo genérico em ~60 pontos |
| google-vertex | `gemini-2.5-flash`, `gemini-2.5-flash-lite`, `gemini-2.5-pro` | E2E de thinking desligado no Vertex |
| groq | `qwen/qwen3.6-27b` | peculiaridade de `reasoning_effort` |
| zai-coding-cn | `glm-4.6v`, `glm-5.3-highspeed` | forma do catálogo do Coding Plan |
| huggingface, mistral, opencode, opencode-go | 7 ids | nenhum teste |

## Decisão

Fixar o modelo aposentado no catálogo seria errado: a API não o atende mais. Os testes passam a usar modelos ativos, escolhidos para preservar o que cada teste verifica:

- `claude-sonnet-4-5` vira `claude-haiku-4-5` (ativo). Tem a mesma forma que os testes usam: janela de 200 000 tokens, saída máxima de 64 000, sem `thinkingLevelMap`. Assim limites de compactação, janelas de contexto e níveis de thinking esperados continuam iguais. Os testes de `model-resolver.test.ts` e as fixtures de sessão que só usam o id como texto (sem consultar o catálogo) ficam como estão.
- Groq: o caso "maps Groq Qwen reasoning levels to default reasoning_effort" sai. Ele verificava a peculiaridade do `qwen/qwen3.6-27b` (todo nível vira `reasoning_effort: "default"`), aplicada só a esse id em `packages/ai/catalog/providers/open-model-hosts/groq.ts`. O sucessor `qwen/qwen3.8-27b` aceita `low`/`medium`/`high` diretamente, então não há outro modelo com essa peculiaridade. A regra do catálogo fica (inerte enquanto o Groq não listar o id); removê-la é decisão à parte. O caso irmão "keeps normal reasoning_effort for groq models without compat mapping" continua.
- Z.AI Coding Plan (China): o teste de forma do catálogo passa de `glm-4.6v` para `glm-5.3`, que ainda está no `zai-coding-cn` (mesmo `baseUrl`, `api` e `compat`; o único modelo com imagem saiu, então a checagem de `input: ["image"]` não tem mais alvo). O custo zero de `glm-5.3-highspeed` passa a ser verificado só no provedor `zai`, como já se fazia com `glm-5.2-highspeed`.
- Vertex: o caso E2E "disables thinking for Gemini 2.5" sai, porque o Vertex não lista mais nenhum Gemini 2.5. O caminho de thinking por orçamento do Gemini 2.5 continua coberto pelo mesmo caso no provedor `google`.
- Produto: o modelo padrão do provedor `opencode` (`defaultModelPerProvider` em `packages/coding-agent/src/core/models/model-resolver.ts`) era `kimi-k2.7-code`, que saiu do catálogo do OpenCode; quem usava o OpenCode sem escolher modelo ficava sem padrão válido. Passa a ser `kimi-k3.1-pro`, o mesmo do `opencode-go`. O teste "built-in chat providers have defaults in their generated catalogs" falhava antes da troca e passa depois.
- `scripts/browser-smoke/agent-treeshake-smoke-entry.ts` usa `claude-haiku-4-5` para não lançar "model not found".

Mesmo padrão do commit `ea9e09351` ("fix(ai): update tests for current model catalogs").

## Risco

`claude-haiku-4-5` aparece como ativo, "Not sooner than October 15, 2026" na mesma página; a Anthropic avisa pelo menos 60 dias antes de aposentar um modelo público, então a próxima troca será anunciada antes de quebrar o build.
