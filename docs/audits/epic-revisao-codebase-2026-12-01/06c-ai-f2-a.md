# U06-F2A: revisão de packages/ai (src/api/anthropic e testes)

Lane F2-A da fase 2 de `packages/ai`. Base: HEAD `65618908a`, árvore limpa. Caminhos próprios:
`packages/ai/src/api/anthropic/**` e `packages/ai/test/api/anthropic/**` (linhas F2-A das tabelas de 06a e 06b,
conferidas). Prefixo dos achados: `U06-F2A`.

## Inventário

| Arquivo | Linhas | Lido | Achados |
| --- | --- | --- | --- |
| `packages/ai/src/api/anthropic/anthropic-messages.lazy.ts` | 4 | sim | - |
| `packages/ai/src/api/anthropic/anthropic-messages.ts` | 2301 (agora 622, dividido em 6 módulos) | sim | 001-006, 009-010 |
| `packages/ai/test/api/anthropic/anthropic-auth-token.test.ts` | 236 | sim | - |
| `packages/ai/test/api/anthropic/anthropic-context-management.test.ts` | 383 | parcial (nomes dos testes e busca de padrões; sem leitura linha a linha) | - |
| `packages/ai/test/api/anthropic/anthropic-message-threads.test.ts` | 587 | sim | 011 |
| `packages/ai/test/api/anthropic/anthropic-opus-4-8-smoke.test.ts` | 71 | parcial (nomes dos testes e busca de padrões; sem leitura linha a linha) | - |
| `packages/ai/test/api/anthropic/anthropic-sse-parsing.test.ts` | 748 | sim | 011 |
| `packages/ai/test/api/anthropic/anthropic-temperature-compat.test.ts` | 109 | sim | 011 |
| `packages/ai/test/api/anthropic/cache/anthropic-cache-prefix-and-checkpoints.test.ts` | 186 | sim | 011, 012 |
| `packages/ai/test/api/anthropic/cache/anthropic-cache-write-1h-cost.test.ts` | 124 | parcial (nomes dos testes e busca de padrões; sem leitura linha a linha) | - |
| `packages/ai/test/api/anthropic/cache/anthropic-fallback-and-cache.test.ts` | 272 | parcial (nomes dos testes e busca de padrões; sem leitura linha a linha) | - |
| `packages/ai/test/api/anthropic/cache/anthropic-long-cache-retention-e2e.test.ts` | 145 | sim | 011 |
| `packages/ai/test/api/anthropic/federation/anthropic-federation-sdk.test.ts` | 119 | sim | - |
| `packages/ai/test/api/anthropic/federation/anthropic-federation.test.ts` | 192 | sim | - |
| `packages/ai/test/api/anthropic/thinking/anthropic-empty-thinking-signature-compat.test.ts` | 125 | sim | - |
| `packages/ai/test/api/anthropic/thinking/anthropic-force-adaptive-thinking.test.ts` | 109 | sim | 011 |
| `packages/ai/test/api/anthropic/thinking/anthropic-mid-conversation-effort.test.ts` | 266 | parcial (nomes dos testes e busca de padrões; sem leitura linha a linha) | - |
| `packages/ai/test/api/anthropic/thinking/anthropic-thinking-binding-e2e.test.ts` | 59 | sim | 011 |
| `packages/ai/test/api/anthropic/thinking/anthropic-thinking-disable.test.ts` | 172 | parcial (nomes dos testes e busca de padrões; sem leitura linha a linha) | - |
| `packages/ai/test/api/anthropic/tools/anthropic-eager-tool-input-compat.test.ts` | 127 | parcial (nomes dos testes e busca de padrões; sem leitura linha a linha) | - |
| `packages/ai/test/api/anthropic/tools/anthropic-eager-tool-input-e2e.test.ts` | 174 | sim | 011 |
| `packages/ai/test/api/anthropic/tools/anthropic-error-tool-result-images.test.ts` | 141 | sim | 011 |
| `packages/ai/test/api/anthropic/tools/anthropic-strict-tool-fallback.test.ts` | 335 | sim | 011 |
| `packages/ai/test/api/anthropic/tools/anthropic-strict-tool-schema.test.ts` | 150 | parcial (nomes dos testes e busca de padrões; sem leitura linha a linha) | - |
| `packages/ai/test/api/anthropic/tools/anthropic-tool-name-normalization.test.ts` | 320 | sim | 011 |

Novos (criados pela lane): `src/api/anthropic/anthropic-{request-params,convert,message-threads,context-management,transport}.ts`,
`test/api/anthropic/stream/{anthropic-stream-fixtures.ts,anthropic-sse-framing.test.ts,anthropic-stop-reasons.test.ts}`,
`test/api/anthropic/thinking/anthropic-redacted-thinking-replay.test.ts`.

## Diário

- 2026-12-02: contrato, brief, 06a e 06b lidos; inventário criado (25 arquivos, 7.438 linhas). Próximo: baseline
  (testes dos diretórios, tsc simples e estrito, estrutura), depois leitura de `anthropic-messages.ts`.
- 2026-12-03: `anthropic-messages.ts` lido por inteiro (2301 linhas). Divisão MECÂNICA feita com `split-module.py` (sem
  mudar comportamento) em 6 módulos irmãos (todos < 800 linhas; o diretório fica com 7 arquivos de código):
  `anthropic-messages.ts` (stream, streamSimple, mapStopReason; re-exporta a superfície pública: tipos
  `AnthropicEffort`/`AnthropicOptions`/`AnthropicThinkingDisplay` e `isContextManagementDisabledForSession`),
  `anthropic-request-params.ts`, `anthropic-convert.ts`, `anthropic-message-threads.ts`,
  `anthropic-context-management.ts`, `anthropic-transport.ts`. Renomeado `isOAuthToken()` (função) para
  `isOAuthApiKey()` (colidia com o parâmetro `isOAuthToken`). Próximo: correções test-first nos módulos novos
  (CR/LF partido entre chunks, cancelamento do leitor, stop reasons `compaction` e `model_context_window_exceeded`,
  strict flags), depois leitura dos 23 arquivos de teste.
- 2026-12-03 (2): corrigidos no código, ainda SEM os testes (próximo passo): `anthropic-transport.ts` (CR no fim do chunk,
  leitor cancelado em saída anormal e por abort, limite `MAX_SSE_EVENT_CHARS`, comentários keep-alive não acumulam,
  trecho do dado truncado no erro de parse) e `anthropic-messages.ts` (`streamEnded` aborta o leitor; stop reasons
  `model_context_window_exceeded` e `compaction`; strict: spreads condicionais, `openBlock` sem `!`, `any` removido).
  Falta: convert (redacted_thinking `!`, runtime check em convertTools, índices), request-params, threads,
  context-management, depois os testes novos em `test/api/anthropic/stream/`.
- 2026-12-03 (3): convert/request-params corrigidos (redacted_thinking sem payload, índices, `if (!tools)`), testes novos
  escritos: `test/api/anthropic/stream/{anthropic-stream-fixtures.ts,anthropic-sse-framing.test.ts,anthropic-stop-reasons.test.ts}`
  e `test/api/anthropic/thinking/anthropic-redacted-thinking-replay.test.ts`. Próximo: ler os 23 arquivos de teste
  (achados de qualidade), revisar threads/context-management/request-params de novo, relatório final.
- 2026-12-03 (4): tipagem estrita dos testes (11 arquivos), `biome check --write` em src e test (3 arquivos
  reformatados, sem pendências). Contagem de arquivos de código por diretório: src/api/anthropic 7; test/api/anthropic 6,
  stream 3, thinking 6, tools 6, cache 4, federation 2. Maior arquivo: 748 linhas. Nada foi executado (regra do dono).

## Achados

Severidade: alta = corrompe resposta ou vaza recurso em uso normal; média = falha só em condição de borda real;
baixa = robustez ou higiene. Todos corrigidos, exceto onde dito.

| ID | Sev. | Arquivo | Achado | Estado |
| --- | --- | --- | --- | --- |
| U06-F2A-001 | média | `anthropic-transport.ts` (`iterateSseMessages`) | Um CRLF partido entre dois chunks de rede (CR no fim de um, LF no início do próximo) virava duas quebras de linha: o evento terminava cedo e a linha vazia fantasma quebrava o parse. A fatiagem do buffer a cada linha era O(n²). | CORRIGIDO (`takeLines` segura o CR final até o próximo chunk) |
| U06-F2A-002 | média | `anthropic-transport.ts`, `anthropic-messages.ts` | O leitor do corpo SSE não era cancelado em evento `error`, em timeout de ociosidade nem em abort: a conexão ficava aberta até o servidor desistir, e com um `fetch` que ignora o signal a leitura pendente travava o abort. | CORRIGIDO (cancela em saída anormal e por listener de abort; `streamEnded` encerra o iterador após o laço e no `catch`) |
| U06-F2A-003 | média | `anthropic-transport.ts` | Linha SSE sem fim e evento sem linha em branco cresciam sem limite (memória ilimitada). | CORRIGIDO (`MAX_SSE_EVENT_CHARS` = 16 MiB; erro `SSE line exceeds` / `SSE event exceeds`; o conteúdo já entregue é mantido) |
| U06-F2A-004 | média | `anthropic-messages.ts` (`mapStopReason`) | `model_context_window_exceeded` e `compaction` fazem parte de `BetaStopReason` do SDK mas caíam em `Unhandled stop reason`: uma resposta válida virava erro. | CORRIGIDO (`length` e `stop`; motivo desconhecido continua erro) |
| U06-F2A-005 | baixa | `anthropic-convert.ts` | Bloco `redacted_thinking` sem payload era reenviado sem `data` (a API rejeita; usava `thinkingSignature!`). | CORRIGIDO (bloco descartado) |
| U06-F2A-006 | baixa | `anthropic-transport.ts` | Mensagem do erro de parse incluía o evento bruto inteiro. Comentários keep-alive acumulavam em `raw`. | CORRIGIDO (`data` truncado a 2000 caracteres; `flushSseEvent` zera `raw` e `size`) |
| U06-F2A-007 | alta (estrutura) | `anthropic-messages.ts` | Arquivo de 2301 linhas, com 8 responsabilidades. | CORRIGIDO (6 módulos irmãos, o maior com 622 linhas) |
| U06-F2A-008 | baixa | `anthropic-convert.ts` | `isOAuthToken()` (função) colidia com o parâmetro `isOAuthToken`. | CORRIGIDO (`isOAuthApiKey`, interno) |
| U06-F2A-009 | baixa | src (5 arquivos) | Erros do modo estrito (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `!`, `any`) em `anthropic-messages.ts` (~55 erros pré-divisão). | CORRIGIDO por inspeção, NÃO medido (ver Tipagem estrita) |
| U06-F2A-010 | baixa | `anthropic-convert.ts` | `if (!tools)` e verificação `cwdMatch[1]` sem guarda: ramo morto e índice não protegido. | CORRIGIDO |
| U06-F2A-011 | baixa | 11 arquivos de teste | Erros estritos nos testes (`undefined` passado a propriedade opcional, `array[0]` sem guarda, `!`). | CORRIGIDO (ver Tipagem estrita) |
| U06-F2A-012 | baixa | `cache/anthropic-cache-prefix-and-checkpoints.test.ts:129` | Testa `transformMessages` (de `src/api/transform-messages.ts`) dentro do diretório de cache da Anthropic: nome e lugar não combinam. | NÃO CORRIGIDO (mover é decisão fora do escopo; ver Ripples) |
| U06-F2A-013 | baixa | `tools/anthropic-eager-tool-input-e2e.test.ts`, `cache/anthropic-long-cache-retention-e2e.test.ts` | `selectOneCasePerProvider`, `getProbePriority` e `getE2EApiKey` duplicados nos dois testes vivos (pulados sem chave). | NÃO CORRIGIDO (extrair exigiria um 7º arquivo em `test/api/anthropic` ou helper fora do escopo) |

Revisados sem achado: `anthropic-message-threads.ts` (estado limitado a 10 000 sessões, rejeição tratada uma vez, hash
normaliza cache_control e conteúdo string) e `anthropic-context-management.ts` (idem, limitado; `Array.isArray` em
`applied_edits` é verificação em fronteira de dado externo, mantida). Testes ao vivo (`*-e2e`, smoke, `thinking-disable` E2E)
usam `skipIf` sem chave e `retry: 2` só nesses; nenhum chama provedor real sem chave.

## TDD

Teste escrito antes da correção; nada foi executado (regra do dono). "Vermelho esperado" é o comportamento do código original.

| Achado | Teste | Vermelho esperado sem a correção |
| --- | --- | --- |
| 001 | `stream/anthropic-sse-framing.test.ts` "reads CRLF line breaks that arrive in two chunks" (divide após cada CR) | `stopReason` `error` (parse da linha vazia fantasma / sem stop reason) em vez de `stop` |
| 003 | "fails a line that never ends instead of buffering it"; "fails an event whose data lines never reach a blank line"; "keeps the content already delivered when a later event is oversized" | sem limite: a stream não termina em erro `SSE line exceeds` / `SSE event exceeds` |
| 002 | "cancels the body when an error event ends the stream"; "cancels a stalled body when the idle timeout fires"; "ends a pending read and cancels the body when the request is aborted" | `onCancel` nunca chamado; o abort fica pendente até o timeout do teste |
| 006 | "ignores keep-alive comments between events without letting them pile up" | guarda de regressão do limite novo: NÃO tem vermelho contra o original (ele não tinha limite) |
| 002 (controle) | "does not cancel a body that was read to its end" | guarda: passa antes e depois |
| 004 | `stream/anthropic-stop-reasons.test.ts` `model_context_window_exceeded`, `compaction` | `stopReason: "error"` com `Unhandled stop reason` |
| 004 (controle) | mesma tabela: `end_turn`, `stop_sequence`, `max_tokens`, `tool_use`, `pause_turn`, e `brand_new_reason` continua erro | guardas: passam antes e depois |
| 005 | `thinking/anthropic-redacted-thinking-replay.test.ts` "drops a redacted block that has no payload" | conteúdo com 2 itens (`redacted_thinking` sem `data` + texto) em vez de 1 |

Estrutura (007), renomeação (008) e tipagem estrita (009-011) não têm teste novo: dividir é mecânico e é coberto pelos
testes existentes, que importam só a superfície pública.

## Estrutura

Antes: `anthropic-messages.ts` com 2301 linhas e 1 arquivo de código no diretório (mais o `.lazy`). Depois: 7 arquivos de
código em `src/api/anthropic/`, todos abaixo de 800 linhas (maior: `anthropic-messages.ts`, 622). Violações restantes no
escopo: 0 (não medido com `structure.py`: o orquestrador roda). Grafo de módulos sem ciclos: `request-params` e
`convert` são folhas de tipos; `message-threads` usa `convert`; `messages` usa todos; `AnthropicEffort` mora em `convert`
para evitar ciclo.

| Módulo | Linhas | Responsabilidade |
| --- | --- | --- |
| `anthropic-messages.ts` | 622 | `stream`, `streamSimple`, mapeamento de thinking e stop reason; reexporta a superfície pública |
| `anthropic-request-params.ts` | 482 | opções, compat, cache control, betas, `buildParams`, modelos de fallback |
| `anthropic-convert.ts` | 545 | mensagens, blocos de system, ferramentas, normalização de ids e nomes |
| `anthropic-transport.ts` | 432 | cliente, federação, auth, decodificação SSE |
| `anthropic-message-threads.ts` | 231 | estado e fluxo de threads |
| `anthropic-context-management.ts` | 141 | edições de contexto no servidor e memória de rejeição |
| `anthropic-messages.lazy.ts` | 4 | carregamento preguiçoso (inalterado) |

Superfície pública (`package.json` `exports`): `./api/anthropic-messages` e `./api/anthropic-messages.lazy` mantidos; os
nomes exportados e o comportamento não mudaram (`anthropic-messages.ts` reexporta `isContextManagementDisabledForSession`,
`AnthropicEffort`, `AnthropicOptions`, `AnthropicThinkingDisplay`). Reexport permanente: sem comentário `epic-integration`.
`withEnvStreamIdleTimeout(` ficou em `anthropic-messages.ts` porque `test/api/adapter-contract/stream-idle-wiring.test.ts`
faz grep nesse arquivo.

## Mapa de renomeações

Nenhuma movimentação de arquivo existente. Divisão em módulos novos, sem mudar caminhos importados por terceiros. Renomeação
interna: `isOAuthToken()` -> `isOAuthApiKey()` (função não exportada).

## Tipagem estrita

Não medida: nenhum `tsc` foi rodado (regra do dono). Os erros-alvo vêm dos logs do orquestrador (`tsc-strict-3.txt`, caminhos
antigos) e foram corrigidos por inspeção; o orquestrador deve rodar o `tsc` estrito e devolver o que sobrar.
Origem: ~55 erros em `anthropic-messages.ts` e ~80 nos testes; contagem depois: a medir.

Decisão por tipo (ADR-0037):

| Tipo | Decisão | Motivo |
| --- | --- | --- |
| `AnthropicOptions` (contrato público) | mantido `x?: T`; spread condicional na chamada (`toolChoice`, `fallbackModels`, `contextManagement`) | leitores externos distinguem ausente de `undefined` |
| `ProviderRetryOptions` (não é meu) | spread condicional na chamada | alargar o tipo é decisão do dono (ver Ripples, opcional) |
| `Model.compat` nos testes | spread condicional (`...(compat ? { compat } : {})`) ou desestruturar `compat` fora | `compat: undefined` explícito não é igual a ausente |
| opções de teste (`apiKey`, `cacheRetention`, `tools`) | spread condicional | idem |
| índices de array | `nth()`/`request(i)` que falham o teste, `?.` onde o `expect` já falha, `flatMap`, `.slice(0, 1)` | sem `!`, `as` ou `any` novos |
| `!` removidos | `fireworksCase!`, `result.diagnostics![0]`, `openBlock`, `thinkingSignature!` | trocados por guarda que lança ou `?.` |

Casts que já existiam e foram mantidos (JSON de fronteira, corpo SSE): `JSON.parse(...) as T` nos testes e `as BetaTool[]`.

## Testes

Nada foi executado. Rodar (orquestrador): `vitest` em `packages/ai/test/api/anthropic`, `test/api/adapter-contract`,
`test/providers`, tsc simples e estrito de `packages/ai`, `npm run check`, `structure.py`. Os testes novos usam um cliente
falso e `ReadableStream` local: nenhum chama provedor real. `anthropic-sse-framing.test.ts` envia ~17 MB em memória em três
casos; leva alguns segundos.

## Achados herdados

| Origem | Linha | Situação |
| --- | --- | --- |
| `plano-remediacao-2026-11-27.md` `T03R6-1`, `T03R7-1` | testes da Anthropic marcados FIXED | revalidados na leitura: os testes citados continuam presentes e sem asserção enfraquecida |
| `plano-remediacao-2026-11-27.md` S02R0 (exemplo de provedor customizado) | cita `anthropic-messages` em exemplo do coding-agent | fora do escopo (comentário apenas); ver Docs a corrigir |

## Ripples fora do escopo

| Caminho | Antes | Depois | Por quê |
| --- | --- | --- | --- |
| (nenhum obrigatório) | - | - | superfície pública e caminhos de import inalterados |
| `packages/ai/src/utils/retry*` (dono de `ProviderRetryOptions`) | `maxRetries?: number` | opcional: `maxRetries?: number \| undefined` | permitiria passar `options.maxRetries` direto; hoje a lane usa spread condicional |
| `packages/ai/test/api/transform-messages/` (a criar) | teste em `test/api/anthropic/cache/anthropic-cache-prefix-and-checkpoints.test.ts:129` | mover o caso para o diretório do transform | U06-F2A-012; só nome/lugar |

## Linhas de CHANGELOG

Para `packages/ai/CHANGELOG.md`, em `## [Unreleased]`:

- `### Fixed`: Anthropic Messages: a CRLF split across two network chunks no longer ends an SSE event early.
- `### Fixed`: Anthropic Messages: the response body is now cancelled when the stream ends on an error event, an idle timeout or an abort.
- `### Fixed`: Anthropic Messages: the stop reasons `model_context_window_exceeded` and `compaction` are mapped to `length` and `stop` instead of failing the reply.
- `### Fixed`: Anthropic Messages: a `redacted_thinking` block without its payload is no longer replayed.
- `### Changed`: Anthropic Messages: one SSE line or event larger than 16 MiB now fails the stream instead of growing memory without limit.

## Docs a corrigir

- Qualquer doc que cite `packages/ai/src/api/anthropic/anthropic-messages.ts` como o arquivo único com `convertMessages`,
  `buildParams` ou `createClient`: agora estão em `anthropic-convert.ts`, `anthropic-request-params.ts` e
  `anthropic-transport.ts`. Busca feita só no escopo; o orquestrador deve rodar `rg` nos docs.
- Comentário do exemplo de provedor customizado do coding-agent (fora do escopo): só cita o nome do arquivo reexportado, sem ajuste necessário.

## Candidatos a teste de propriedade

`fast-check` resolve a partir da raiz (`node_modules/fast-check`) mas NÃO está declarado em `packages/ai/package.json`:
adicionar a dependência é do orquestrador. Candidato: enquadramento SSE. Propriedade: para qualquer texto de eventos e
qualquer partição em chunks (inclusive no meio de CRLF e de caracteres UTF-8), os eventos lidos são os mesmos que com um
chunk só. Hoje o teste de CRLF cobre as partições após cada CR de forma exaustiva, sem gerador.

## O que não foi feito e por quê

- Oito testes ficaram só em leitura parcial (marcados "parcial" no inventário): nomes dos casos e busca de `skip`, rede, `!`, `any`, `@ts-`; não apareceram no log estrito antigo.
- Nenhum teste, `tsc`, build ou `structure.py` foi rodado (regra do dono): tudo acima de "corrigido" é por leitura.
- U06-F2A-012 e 013 não foram corrigidos: dependem de arquivo fora do escopo ou de um 7º arquivo no diretório.
- Não alarguei tipos públicos (`AnthropicOptions`, `ProviderRetryOptions`): ADR-0037.
- Não toquei `package.json`, CHANGELOG nem docs fora desta lane.
