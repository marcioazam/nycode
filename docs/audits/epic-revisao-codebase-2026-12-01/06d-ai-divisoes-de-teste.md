# ai: divisões de arquivos de teste feitas pelo orquestrador

Arquivos de teste de `packages/ai` acima de 800 linhas, fora dos caminhos das lanes F2-A (`api/anthropic`), F2-D
(`api/openai`) e F2-G (`auth`), divididos por mecanismo em 2026-12-03 com as ferramentas e provas de
`07g-chord-divisoes-de-teste.md`. Nada roda (regra do dono); os testes de conformidade são e2e com provedores vivos e
pulam sem credenciais, como antes.

Preparos no original antes do corte:

- `stream.test.ts`: `__filename`/`__dirname` existiam só para achar `data/red-circle.png`; viraram
  `fileURLToPath(new URL("../../data/red-circle.png", import.meta.url))`, que a divisão rebaseia.
- `stream.test.ts`, `empty.test.ts`, `unicode-surrogate.test.ts`, `total-tokens.test.ts`: o alias
  `type StreamOptionsWithExtras = StreamOptions & Record<string, unknown>` estava entre dois `import`; foi para depois
  deles. O mesmo alias se repete em dez arquivos de `test/provider-conformance` e `test/api/openai` (achado para as lanes
  do `ai`: um dono só).
- `stream.test.ts` e `total-tokens.test.ts`: o `describe` externo, que só tinha `describe`s por provedor, foi
  desembrulhado (um `describe` com o mesmo título por provedor); `models-runtime.test.ts` foi cortado nas linhas 509 e
  921.

## Divisões

Mesmas ferramentas e provas; testes e nomes iguais antes e depois em cada um. Diferenças de linhas de código: só
separadores `//`, assinaturas que o Biome quebrou depois do `export` e caminhos rebaseados.

| Original (linhas) | Diretório | `it(` | Partes (linhas) |
| --- | --- | ---: | --- |
| `models/models-runtime.test.ts` (1303) | `models-runtime/` | 45 | auth-and-streaming 399; apoio 106; providers-and-catalogs 402; refresh-and-cancellation 422 |
| `provider-conformance/stream-lifecycle/stream.test.ts` (1694) | `stream/` | 189 | major-providers 431; open-model-hosts 684; apoio 348; subscription-and-cloud-providers 368 |
| `provider-conformance/usage-and-limits/total-tokens.test.ts` (906) | `total-tokens/` | 32 | api-key-providers 434; plans-gateways-and-subscriptions 459; apoio 95 |
| `provider-conformance/message-replay/unicode-surrogate.test.ts` (865) | `unicode-surrogate/` | 81 | providers 598; apoio 289 |
| `provider-conformance/stream-lifecycle/empty.test.ts` (848) | `empty/` | 108 | apoio 150; providers 721 |
| `providers/registry/builtin-providers.test.ts` (826) | `builtin-providers/` | 30 | apoio 22; builtin-providers 448; env-auth-create-and-faux 367 |
| `utils/json/streaming-json.test.ts` (852) | `streaming-json/` | 31 | fuzzing-strings-and-vectors 280; malformed-changes-and-cost 327; apoio 283 |

## F2-C (lane parada): openai-codex-stream

Mesmas ferramentas e provas; testes e nomes iguais antes e depois em cada um. Diferenças de linhas de código: só
separadores `//`, assinaturas que o Biome quebrou depois do `export` e caminhos rebaseados.

| Original (linhas) | Diretório | `it(` | Partes (linhas) |
| --- | --- | ---: | --- |
| `api/openai-codex/openai-codex-stream.test.ts` (3259) | `openai-codex-stream/` | 39 | continuations-retries-and-auth 566; apoio 145; request-options 713; sse-streaming-and-aborts 619; websocket-lifetime-and-deltas 700; websocket-transport 585 |
