# 06c: packages/ai, fase 2, grupo F2-C (`src/api/openai-codex` e `test/api/openai-codex`)

Lane F2-C do épico de revisão. Prefixo dos achados: `U06-F2C`. Regra do dono (2026-12-02): nada foi executado (sem
testes, tsc, build, cobertura nem varredura de estrutura); o orquestrador roda tudo no fim. Por isso a coluna
"status" dos achados diz o que o código faz agora, e a seção TDD diz o vermelho esperado sem a correção.

Caminhos próprios: `packages/ai/src/api/openai-codex/**` e `packages/ai/test/api/openai-codex/**`.
Já feito antes desta lane (não refeito): `openai-codex-stream.test.ts` dividido em `openai-codex-stream/`
(`06d-ai-divisoes-de-teste.md`); `openai-codex-responses.ts` já importa as peças Responses de `../openai/responses/`
(lane F2-D).

## Inventário

Fonte (depois da divisão; antes: um único arquivo `openai-codex-responses.ts` de 2498 linhas):

| Arquivo | Linhas | Lido | Responsabilidade |
| --- | --- | --- | --- |
| openai-codex-responses.ts | 497 | sim | entrada pública: `stream`, `streamSimple`, laço de transporte/retentativas e reexports |
| openai-codex-responses.lazy.ts | 4 | sim | carga preguiçosa (inalterado) |
| codex-types.ts | 71 | sim | tipos de opções, limites de taxa e corpo da requisição |
| codex-errors.ts | 162 | sim | classes de erro e classificadores |
| request/request-body.ts | 125 | sim | corpo da requisição |
| request/request-urls.ts | 20 | sim | URLs HTTP e WebSocket |
| request/request-auth-headers.ts | 83 | sim | cabeçalhos, conta e revisão de auth |
| request/request-compression.ts | 38 | sim | zstd do corpo SSE |
| request/retry-and-timeouts.ts | 96 | sim | retentativa, Retry-After, `sleep`, validação de timeout |
| response/response-header-values.ts | 50 | sim | leitura de cabeçalhos de objetos não confiáveis |
| response/rate-limits.ts | 86 | sim | cabeçalhos e eventos de limite de taxa |
| response/codex-events.ts | 154 | sim | eventos Codex para eventos Responses |
| response/sse-stream.ts | 134 | sim | parser SSE |
| response/service-tier.ts | 43 | sim | service tier e preço |
| websocket/websocket-connection.ts | 206 | sim | construtor WebSocket, proxy, conexão |
| websocket/websocket-errors.ts | 117 | sim | erros de eventos error/close |
| websocket/websocket-message-stream.ts | 157 | sim | decodificação e fila ordenada de mensagens |
| websocket/websocket-session-pool.ts | 321 | sim | pool por sessão, expiração, prewarm |
| websocket/websocket-continuation.ts | 60 | sim | requisição delta sobre a resposta anterior |
| websocket/websocket-stream.ts | 145 | sim | uma requisição sobre WebSocket |
| websocket/websocket-debug-stats.ts | 142 | sim | contadores e cooldown de fallback SSE |

Teste (lidos por trechos; só o arquivo novo é de minha autoria):

| Arquivo | Linhas (antes) | Lido |
| --- | --- | --- |
| test/api/openai-codex/codex-turn-state-ws-tools-schema.test.ts | 790 | parcial |
| test/api/openai-codex/codex-websocket-cached-probe.ts | 299 | parcial |
| test/api/openai-codex/openai-codex-cache-affinity-e2e.test.ts | 35 | parcial |
| test/api/openai-codex/openai-codex-sse-crlf.test.ts | 165 | parcial |
| test/api/openai-codex/openai-codex-websocket-proxy.test.ts | 135 | inteiro |
| test/api/openai-codex/openai-codex-stream/*.ts (6 arquivos) | 145 a 713 | parcial (suporte inteiro, um teste de WebSocket lido para o modelo de mock) |
| test/api/openai-codex/codex-hostile-input.test.ts | novo | escrito aqui |

## Achados

| id | gravidade | arquivo | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U06-F2C-001 | média | websocket/websocket-stream.ts | os callbacks do handshake (`onTurnStateHeaders`, `onResponse`, `notifyCodexRateLimitHeaders`) rodavam antes do `try`: se o callback do usuário lançava, `release` nunca rodava, a entrada do pool ficava `busy` e o socket aberto | callbacks movidos para dentro do `try`; o `finally` sempre libera | corrigido |
| U06-F2C-002 | baixa | response/response-header-values.ts | `toHeadersInstance` chamava `headers.set` sem proteção; valor não Latin-1 em evento hostil (`{"x-bad":"日本語"}`) lançava `TypeError` de ByteString e escondia a mensagem do erro Codex | cada `set` em try/catch que ignora o par inválido | corrigido |
| U06-F2C-003 | média | response/sse-stream.ts | evento SSE sem linha em branco final crescia o buffer sem limite | teto de 16 MiB para o evento pendente: `CodexProtocolError("... without a terminator")` | corrigido |
| U06-F2C-004 | baixa | request/retry-and-timeouts.ts | `setTimeout` acima de 2^31-1 dispara em 1 ms; `Retry-After: 4000000` com `maxRetryDelayMs: 0` não esperava | `sleep` limita o atraso a 2^31-1 | corrigido |
| U06-F2C-005 | média | websocket/websocket-message-stream.ts | mensagens Blob decodificam de forma assíncrona e independente: um quadro rápido (a conclusão) passava na frente dos anteriores e `close` podia ultrapassar uma conclusão em decodificação; o resultado perdia conteúdo | `message`, `error` e `close` encadeados em `inOrder`: ordem de disparo preservada | corrigido |
| U06-F2C-006 | baixa | websocket/websocket-connection.ts | `as any` na subclasse do Bun; `TODO` sem dono, issue e data; `delete wsHeaders["OpenAI-Beta"]` era código morto (`headersToRecord` põe as chaves em minúsculas); comentário de proxy desatualizado | `createEnvProxyWebSocket(Base, env)` tipado por `WebSocketInit`; `TODO(marcio, oven-sh/bun#15489, 2027-03-01)`; `delete` removido; comentários atualizados | corrigido |
| U06-F2C-007 | baixa | websocket/websocket-session-pool.ts | `closeOpenAICodexWebSocketSessions(sessionId)` fechava os sockets mas deixava os contadores de debug e o cooldown da sessão: crescimento sem limite | também chama `resetOpenAICodexWebSocketDebugStats(sessionId)` | corrigido |
| U06-F2C-008 | baixa | websocket/websocket-session-pool.ts | lógica de liberação duplicada em duas closures, mais remoção repetida | `removePoolEntry` e `releasePooledWebSocket` | corrigido |
| U06-F2C-009 | baixa | response/rate-limits.ts | blocos iguais para as janelas primária e secundária em `convertWsRateLimitEventToHeaders` | tabela `RATE_LIMIT_WINDOW_FIELDS` | corrigido |
| U06-F2C-010 | baixa | entrada e módulos | `activeApiKey!`, `match[1]!`, `queue.shift()!`; `catch {}` vazios sem comentário (baseline de 4) | sem asserção não nula; todo `catch` vazio tem comentário do porquê | corrigido |
| U06-F2C-011 | média | openai-codex-responses.ts (2498 linhas) | arquivo acima do limite de 800 linhas, com sete responsabilidades | dividido em 20 módulos (ver Estrutura) | corrigido |

Falsificados ou recusados (hipótese investigada, sem mudança de código):

- Sobrescrita de entrada expirada no prewarm sem fechar: o temporizador ocioso da entrada antiga a fecha em até 5 min
  e só remove se a entrada ainda for a mesma (identidade). Falsificado.
- `acquireWebSocket` sobrescrever uma entrada concorrente: ambas acabam fechadas por `release` ou pelo temporizador.
  Falsificado.
- Crescimento sem limite da fila `queue` do WebSocket: limitado pelo transporte (1009 acima do tamanho máximo). Recusado.
- `Retry-After-ms: ""` virar 0 e a leniência de `Number()`: só espera zero com cabeçalho vazio do próprio servidor.
  Recusado.
- Proxy inválido ou SOCKS4 ser ignorado (conecta direto): decisão mantida e registrada em comentário; a mensagem do
  resolvedor cita a URL do proxy (pode ter credenciais), por isso não é exposta. Risco abaixo.
- Unificar `sleep` e as constantes de retentativa com `utils/retry/provider-retry.ts` e `utils/abort/sleep.ts`: são de
  outra lane (ver Ripples).

## TDD

Nada foi executado. Testes em `test/api/openai-codex/codex-hostile-input.test.ts`; "vermelho esperado" é o que o
orquestrador deve observar com a correção revertida.

| Achado | Teste | Vermelho esperado sem a correção | Verde esperado |
| --- | --- | --- | --- |
| 001 | `closes the socket when the handshake onResponse callback throws` | `expect(sockets[0]?.closeCalls.length).toBeGreaterThan(0)`: recebe 0 (socket nunca fechado) | 1 chamada de `close` |
| 002 | `keeps the Codex error message when an error event carries a header value Headers rejects` | `expect(result.errorMessage).toContain("boom")`: a mensagem é a do `TypeError` de ByteString | contém `Codex error: boom` |
| 003 | `fails an SSE event that stays larger than the cap without a terminator, and stops reading` | `toContain("without a terminator")`: a mensagem é "Codex stream ended without a stop reason" (e 12 leituras) | erro de teto e menos de 12 leituras |
| 004 | `clamps a huge Retry-After to the largest timer delay` | `expect(longDelays[0]).toBeLessThanOrEqual(2 ** 31 - 1)`: recebe 4000000000 | 2147483647 |
| 005 | `delivers WebSocket frames in the order the socket fired them, whatever their decode time` | `expect(textOf(result)).toBe("Hello")`: recebe "" (a conclusão, decodificada primeiro, encerra o fluxo) | "Hello", `stopReason` "stop" |
| 007 | `drops the WebSocket debug stats when the session resources are cleaned up` | `expect(getOpenAICodexWebSocketDebugStats("s_cleanup")).toBeUndefined()`: o objeto de contadores continua | `undefined` |

Sem teste novo (sem comportamento observável a mais): 006 (tipagem, comentário, código morto), 008, 009 e 010 (cobertos
pelos testes existentes de WebSocket, limite de taxa e proxy), 011 (divisão; os testes existentes importam o caminho
inalterado da entrada).

## Estrutura

- Antes: `openai-codex-responses.ts` com 2498 linhas (acima do limite de 800).
- Depois (pelas contagens deste relatório; varredura não executada): maior arquivo 497 linhas; `openai-codex/` tem 4
  arquivos de código diretos (entrada, `.lazy`, `codex-types`, `codex-errors`), `request/` 5, `response/` 5,
  `websocket/` 7. Teste: `test/api/openai-codex/` tem 6 arquivos diretos (5 mais o novo), `openai-codex-stream/` 6;
  todos abaixo de 800 linhas.
- A entrada mantém caminho e nomes exportados (`package.json` `exports` e `.lazy` apontam para ela) e reexporta
  `CodexApiError`, `WebSocketCloseError`, os tipos públicos, `extractCodexRateLimitHeaders`, os contadores de debug,
  `closeOpenAICodexWebSocketSessions` e `prewarmOpenAICodexSession`. Sem comentário `epic-integration`: é export de
  pacote, o reexport é permanente.

## Mapa de renomeações

Divisão de arquivo, não renomeação. Mapa aplicado uma vez: `layout-maps/F2-C-01-split.tsv` (17 movimentos). Os 17
módulos nasceram como irmãos da entrada e a ferramenta os moveu para `request/`, `response/` e `websocket/`
(`openai-codex/request-body.ts -> openai-codex/request/request-body.ts`, e assim por diante; lista completa no TSV).
`codex-types.ts` e `codex-errors.ts` ficam na raiz. Nenhum arquivo existente foi renomeado.

## Tipagem estrita

Contagem antes e depois: não medida (sem `tsc`, regra do dono); o orquestrador roda o comando estrito. Revisão manual
feita: nenhum `any`, `as any`, `!`, `@ts-*`, `catch {}` sem comentário nem `TODO` sem dono nos caminhos próprios.
Escolha por tipo (ADR-0037):

| Tipo | Escolha | Motivo |
| --- | --- | --- |
| `CodexApiError`, `CodexProtocolError`, `WebSocketCloseError` (campos e opções) | `\| undefined` | leitores usam `?.`/`=== undefined`; objetos internos |
| retorno de `parseErrorResponseText`, `extractCodexEventError`, `extractWebSocketEventMetadata` | `\| undefined` | uso interno, só desestruturado |
| `eventHooks` de `mapCodexEvents` (3 callbacks) | `\| undefined` | chamador repassa opcionais; leitores usam `?.` |
| `CachedWebSocketConnection.idleTimer` e `.continuation`; `ConnectWebSocketResult.handshakeHeaders`; retorno de `acquireWebSocket` | `\| undefined` | limpos por atribuição, lidos como ausentes |
| `CodexRateLimitHeaders` (público) | `?: T`, spread condicional em `extractCodexRateLimitHeaders` | contrato público |
| `OpenAICodexWebSocketDebugStats` (público) | `?: T`; `delete stats.lastDeltaInputItems` / `lastPreviousResponseId` em vez de atribuir `undefined` | contrato público; os testes só leem essas chaves quando definidas |
| `RequestBody` (`prompt_cache_key`, `configurationUpdateEffort`) | spread condicional | o corpo é serializado |
| `OpenAICodexResponsesOptions` (público) | inalterado; spread condicional em `streamSimple` (`toolChoice`, `reasoningEffort`) e nos repasses de `serviceTier` | contrato público |
| chamadas a APIs de outras lanes (`readBoundedErrorResponse`, `fetch({signal})`, `processResponsesStream({serviceTier})`) | spread condicional local | independe de como a outra lane tipou |

## Testes

- Antes/depois: não executados (regra do dono). Contagem de `it(` (todas as formas) por arquivo:
  `openai-codex-stream/` websocket-transport 6, continuations-retries-and-auth 6, sse-streaming-and-aborts 8,
  websocket-lifetime-and-deltas 6, request-options 14 (soma 40); raiz: turn-state 6, sse-crlf 2, websocket-proxy 4.
  Novo: `codex-hostile-input.test.ts` com 6. Nenhum teste existente foi alterado nem removido.
- Cobertura: não medida. Os módulos novos de fonte são exercidos pelos testes existentes de SSE, WebSocket, proxy e
  limite de taxa; as ramificações novas (teto SSE, `inOrder`, try/catch de `headers.set`, clamp do `sleep`, liberação
  no `finally`, limpeza de sessão) pelos seis testes novos.
- O teste do proxy do Bun (`process.versions.bun` forjado) continua válido: `createEnvProxyWebSocket` é uma subclasse do
  `WebSocket` global, com `proxy` só para HTTP(S).

## Achados herdados

Linhas de `docs/audits/plano-remediacao-2026-11-27.md` que citam estes arquivos (`grep openai-codex`):

| id | marca no plano | veredito | evidência |
| --- | --- | --- | --- |
| S03B0-001 (linha 570) | [FIXED 4836b205a] | corrigido de fato | `SSE_EVENT_BOUNDARY` e `findSSEEventBoundary` (com o CR final tratado) em `response/sse-stream.ts`; testes em `openai-codex-sse-crlf.test.ts` (2) |
| S03B0-002 (linha 571) | [FIXED d54842e06 + working tree] | corrigido de fato | `extractAccountId` em `request/request-auth-headers.ts` delega a `extractOpenAICodexAccountId` (base64url em `utils/oauth/jwt.ts`); teste `extracts chatgpt-account-id from base64url JWT payloads` em `continuations-retries-and-auth.test.ts` e `jwt-and-oauth-validation.test.ts` |
| S03G3R0-F3, S03G3R0-F4, T03R3-1 | [FIXED] | fora desta lane | são de `src/auth/oauth/openai-codex.ts` e `test/openai-codex-oauth.test.ts` |

## Ripples fora do escopo

Formato: `caminho | texto antigo exato | texto novo exato | por quê`.

1. `scripts/check-empty-catch.baseline.json` |  `"packages/ai/src/api/openai-codex/openai-codex-responses.ts": 4,` | (linha removida) | todos os
   `catch` vazios do arquivo e dos módulos novos agora têm comentário; o contador é 0 e a entrada ficou obsoleta.
2. `packages/ai/src/utils/abort/sleep.ts` e `packages/ai/src/utils/retry/provider-retry.ts` (outras lanes) |
   `setTimeout(…, ms)` com `ms` vindo de `Retry-After` | `setTimeout(…, Math.min(ms, 2 ** 31 - 1))` | mesmo defeito do
   U06-F2C-004 pode existir lá (a verificar); duplicação de `sleep` e das constantes de retentativa a unificar.
3. `packages/ai/CHANGELOG.md` | `## [Unreleased]` / `### Fixed` | as linhas da próxima seção | a lane não toca o
   CHANGELOG nesta fase.

Total: 3 ripples. Nenhum importador de fora precisou mudar: `src/types.ts`, `src/legacy-api-aliases.ts`, `src/index.ts`,
`src/compat.ts`, `src/providers/openai-codex.ts` (via `.lazy`) e os testes de `adapter-contract`, `auth/oauth`,
`models/thinking-levels` e `openai/openai-responses` usam o caminho inalterado da entrada.

## Candidatos a teste de propriedade

`fast-check` resolve a partir de `packages/ai` só por hoisting (está no `node_modules` da raiz, sem declaração no
`package.json` do pacote nem da raiz); por isso não foi usado. A declaração é do orquestrador. Candidatos: `parseSSE`
(a separação em eventos não depende de onde os chunks cortam; CRLF, CR e LF equivalentes), `toHeadersInstance` (nunca
lança), `getRetryAfterDelayMs` (finito e não negativo, ou `undefined`) e `extractCodexRateLimitHeaders` (nunca lança).

## Linhas de CHANGELOG

Para `packages/ai/CHANGELOG.md`, `## [Unreleased]`, `### Fixed`:

- Fixed the Codex WebSocket handshake callbacks leaving a pooled socket open and busy when they throw.
- Fixed Codex SSE parsing growing its buffer without limit when an event never ends (16 MiB cap, protocol error).
- Fixed Codex error events with header values `Headers` rejects hiding the Codex error message.
- Fixed Codex WebSocket frames being delivered out of order when Blob frames decode at different speeds.
- Fixed a huge `Retry-After` on Codex requests not waiting (timer delay clamped to 2^31-1 ms).
- Fixed closing a session leaving its Codex WebSocket debug stats and SSE-fallback cooldown behind.

## Docs a corrigir

Nenhum conhecido. A varredura de fragmentos de caminho é do orquestrador.

## O que não foi feito e por quê

- Nenhum teste, `tsc`, lint completo, cobertura nem varredura de estrutura rodou (regra do dono); só
  `biome check --write` nos arquivos próprios (formatação).
- `stream()` continua uma closure de cerca de 370 linhas (laço de transporte, retentativa e recuperação 401 dividem
  estado mutável: `activeApiKey`, `turnState`, `startEmitted`). Dividir pediria um objeto de estado; o arquivo está em
  497 linhas, abaixo do limite.
- O caminho do Bun (subclasse com `proxy`) só é exercitado por teste que forja `process.versions.bun` e o `WebSocket`
  global; nenhum teste roda em Bun de verdade.
- Duplicação com `utils/retry` e `utils/abort/sleep.ts`: de outra lane (ripple 2).
- Os testes existentes foram lidos por trechos; nenhum foi modificado.

## Diário

- 2026-12-03: leitura integral de `openai-codex-responses.ts`; plano de divisão por responsabilidade em três
  subdiretórios (`request/`, `response/`, `websocket/`), entrada `openai-codex-responses.ts` mantém o caminho e os
  nomes exportados.
- 2026-12-03: divisão feita (split-module.py + apply-move-map.py, mapa `layout-maps/F2-C-01-split.tsv`): entrada e 17
  módulos em `request/`, `response/`, `websocket/`.
- 2026-12-03: correções nos módulos (001 a 010), TODO do Bun resolvido, `as any`/`!`/`catch {}` limpos, tipagem
  estrita revisada à mão (sem `tsc`); biome `--write` limpo.
- 2026-12-03: testes novos em `codex-hostile-input.test.ts` (6); relatório completo; herdados revalidados.

## Integração pelo orquestrador (2026-12-03)

Exportações públicas de `openai-codex-responses.ts` iguais às de HEAD. A entrada dele saiu de
`scripts/check-empty-catch.baseline.json`. Linhas de CHANGELOG aplicadas. O ripple do relógio em `utils/abort/sleep.ts` e
`utils/retry/provider-retry.ts` já foi feito pela F2-F (atrasos limitados a 2^31-1 ms).
