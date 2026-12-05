# U06-F2B: revisão de packages/ai (src/api/bedrock, mistral, nycode e testes)

Lane F2-B da fase 2 de `packages/ai`. Caminhos próprios: `packages/ai/src/api/{bedrock,mistral,nycode}/**` e
`packages/ai/test/api/{bedrock,mistral,nycode}/**`. Prefixo dos achados: `U06-F2B`.

Regra do dono: nada foi executado (sem testes, tsc, build, cobertura nem varredura de estrutura). Só leitura, `rg`,
`wc`/`ls` e `biome check --write` nos arquivos próprios. Por isso a coluna "status" dos achados diz o que o código faz
agora, e a seção TDD diz o vermelho esperado sem a correção, sem tê-lo observado.

## Inventário

Fonte (depois da divisão):

| Arquivo | Linhas | Lido | Responsabilidade |
| --- | --- | --- | --- |
| `src/api/bedrock/bedrock-converse-stream.ts` (antes 1491) | 506 | sim | `stream`, `streamSimple`, tratamento dos eventos do stream, `mapStopReason` |
| `src/api/bedrock/bedrock-options.ts` | novo | sim | tipos públicos `BedrockOptions`, `BedrockThinkingDisplay` |
| `src/api/bedrock/bedrock-client-config.ts` | 283 | sim | `buildBedrockClientConfig`: região, perfil, proxy, endpoint, middleware de cabeçalhos |
| `src/api/bedrock/bedrock-errors.ts` | novo | sim | erros e metadados de erro do SDK |
| `src/api/bedrock/bedrock-model-features.ts` | 253 | sim | recursos por modelo (thinking, cache, strict) |
| `src/api/bedrock/bedrock-request-messages.ts` | 402 | sim | conversão de mensagens, ferramentas e blocos de cache |
| `src/api/bedrock/bedrock-converse-stream.lazy.ts` | 43 | sim | carga preguiçosa (inalterado) |
| `src/api/mistral/mistral-conversations.ts` (antes 933) | ~209 | sim | `stream`, `streamSimple`, requisição, `MistralHttpError`, reexporta `MistralOptions` |
| `src/api/mistral/mistral-wire.ts` | ~201 | sim | tipos, cabeçalhos, mapeamento camelCase para snake_case |
| `src/api/mistral/mistral-sse.ts` | ~95 | sim | leitor SSE, busca de fronteira, `parseMistralEvent` |
| `src/api/mistral/mistral-stream-consume.ts` | ~203 | sim | `consumeChatStream`, `mapChatStopReason` |
| `src/api/mistral/mistral-messages.ts` | ~226 | sim | `buildChatPayload`, conversão de mensagens, id de tool call |
| `src/api/mistral/mistral-conversations.lazy.ts` | 4 | sim | inalterado |
| `src/api/nycode/nycode-messages.ts` (antes 519) | 575 | sim | adaptador inteiro; não precisou dividir |
| `src/api/nycode/nycode-messages.lazy.ts` | 4 | sim | inalterado |
| `test/api/bedrock/**` (15 arquivos) | maior 547 | sim | tipagem estrita + 2 arquivos/casos novos |
| `test/api/mistral/**` (5 arquivos) | maior 542 | sim | 1 arquivo novo |
| `test/api/nycode/**` (4 arquivos + servidor de falhas) | maior 410 | sim | 1 arquivo novo |

## Diário

- 2026-12-03: contrato, brief e 06a/06b lidos; inventário criado.
- 2026-12-03 (2): lidos por inteiro os 3 arquivos-fonte e os testes `nycode/*` e `mistral-http-transport`. Plano: editar
  no lugar (correções + tipagem estrita), depois dividir com `split-module.py` (fonte mantida como módulo, sem barril:
  os importadores de fora usam `stream`, `streamSimple`, `BedrockOptions`, `MistralOptions`, `NycodeMessages*`).
- 2026-12-03 (3): Bedrock concluído (6 módulos + lazy; testes com tipagem estrita; VC5 e `bedrock-stream-protocol`).
- 2026-12-03 (4): Mistral concluído (5 módulos + lazy): controlador de conexão, teto SSE, corpo de erro limitado,
  tool calls paralelas, mensagem de erro do stream. `mistral-stream-hardening.test.ts` (10 testes).
- 2026-12-03 (5): nycode concluído: controlador de conexão, leitor SSE linear com teto, validação de evento, conversor
  que mantém o parcial no erro. `nycode-messages-hardening.test.ts` (11 casos, 14 execuções). Os `catch {}` de
  `mistral-sse.ts` viraram `.catch(() => {})`. Biome limpo em 39 arquivos. Estrutura conferida por `wc`/`ls`.

## Achados

| id | gravidade | arquivo | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U06-F2B-001 | média | mistral/mistral-conversations.ts | O corpo de erro era lido com `response.text()` sem limite nem sinal: corpo enorme ou parado segurava a chamada. | Leitura por `readBoundedErrorResponse(response, { signal })`. | corrigido |
| U06-F2B-002 | alta | mistral/mistral-sse.ts | O buffer SSE crescia sem teto e a busca da fronteira recomeçava do zero a cada chunk (O(n²)); evento sem fim esgotava memória. | Teto de 16 MiB (`Mistral stream event exceeded N characters`); a nova busca recua só 3 caracteres. | corrigido |
| U06-F2B-003 | média | mistral/mistral-conversations.ts | Timeout de inatividade ou falha não cancelavam o leitor do corpo: a conexão ficava aberta (`withStreamIdleTimeout` não espera `iterator.return()`). | `AbortController` da chamada, abortado no `finally`; o leitor escuta o sinal e cancela. | corrigido |
| U06-F2B-004 | média | mistral/mistral-stream-consume.ts | Tool calls paralelas que dividem o mesmo `index` eram fundidas numa só. | Chunk com id procura por id; chunk sem id continua a última chamada do índice. | corrigido (muda o caso do id tardio, ver riscos) |
| U06-F2B-005 | baixa | mistral/mistral-sse.ts | Evento `{"object":"error","message":...}` no meio do stream virava `Invalid Mistral streaming event`, sem a causa. | `Mistral stream error: <mensagem>`; outro evento inválido mantém a mensagem antiga. | corrigido |
| U06-F2B-006 | baixa | mistral/mistral-stream-consume.ts | Escolha sem `delta` (só `finish_reason`) lançava `TypeError`. | `delta?` no tipo e `continue` quando ausente. | corrigido |
| U06-F2B-007 | baixa | mistral/* | Casts de tool call, ramos duplicados de texto e thinking, `safeJsonStringify` duplicado, `catch {}` vazios, `mapToolChoice` com retorno `undefined` morto. | `OpenToolCall` guarda o bloco; `appendDelta`; import de `error-body.ts`; `.catch(() => {})`; `NonNullable`. | corrigido |
| U06-F2B-008 | média | nycode/nycode-messages.ts | Sem teto de linha/evento SSE; `consumeSseLine` reescaneava o buffer inteiro por linha. | `MAX_SSE_CHARS` = 16 MiB na linha e nos dados do evento; varredura linear com `from`. | corrigido |
| U06-F2B-009 | média | nycode/nycode-messages.ts | `done` e `error` sem `usage` passavam (usage `undefined`); evento que não era objeto lançava `TypeError` obscuro. | `parseNycodeMessagesEvent` exige objeto com `type` string e `usage` em `done`/`error`; tipo desconhecido segue encaminhado. | corrigido |
| U06-F2B-010 | média | nycode/nycode-messages.ts | Delta/end contra bloco de outro tipo era aceito em silêncio (casts e `!`). | O conversor checa o tipo do bloco e lança `nycode-messages <type> event does not match a <kind> block`. | corrigido |
| U06-F2B-011 | média | nycode/nycode-messages.ts | A mensagem de erro/abortada saía com `content: []`: o que já havia chegado se perdia. | `createErrorEvent(partial, ...)` reaproveita o parcial. | corrigido |
| U06-F2B-012 | média | nycode/nycode-messages.ts | Corpo de erro lido com `response.text()` sem limite; o leitor SSE só fazia `releaseLock`, sem cancelar o corpo. | `readBoundedResponseText(..., { truncate: true })`; `reader.cancel()` no `finally`; `AbortController` da chamada. | corrigido |
| U06-F2B-013 | baixa | nycode/nycode-messages.ts | `streamSimple` remontava as opções com `undefined` explícitos. | Repassa `options` direto a `stream`. | corrigido |
| U06-F2B-014 | média | bedrock/bedrock-converse-stream.ts | `contentBlockIndex` ausente e corpo sem `stream` eram tratados com `!` (TypeError). | Erros explícitos: `Bedrock stream event is missing contentBlockIndex` e `Bedrock response has no event stream`. | corrigido |
| U06-F2B-015 | baixa | bedrock/bedrock-converse-stream.ts | `totalTokens` de fallback ignorava os tokens de cache. | Soma input + output + cacheRead + cacheWrite; o total informado pelo provedor continua valendo. | corrigido |
| U06-F2B-016 | baixa | bedrock/bedrock-converse-stream.ts | `cacheWrite1h` era definido mesmo sem `cacheDetails`. | Só quando `cacheDetails` existe. | corrigido |
| U06-F2B-017 | média | bedrock/bedrock-client-config.ts | O middleware de cabeçalhos do chamador comparava nomes com diferença de caixa: `Content-Type` do chamador deixava dois cabeçalhos ao lado de `content-type` do SDK. | Substituição sem diferenciar caixa. | corrigido |
| U06-F2B-018 | baixa | bedrock/bedrock-request-messages.ts | A fusão de tool results consecutivos usava índices e `!`. | Auxiliar `takeToolResults`. | corrigido |
| U06-F2B-019 | baixa | bedrock/* | Arquivo de 1491 linhas misturava cliente, erros, recursos de modelo, mensagens e stream. | Dividido em 6 módulos. | corrigido |

## TDD

Escritos junto da correção; nada foi executado (regra do dono). A coluna "vermelho esperado" diz o que o código antigo
faria.

| Teste | Achado | Vermelho esperado sem a correção |
| --- | --- | --- |
| `bedrock-stream-protocol`: contentBlockIndex ausente | 014 | `!` deixava passar `undefined`; a mensagem `missing contentBlockIndex` não existia |
| `bedrock-stream-protocol`: sem event stream | 014 | `TypeError` ao iterar `undefined` em vez de `Bedrock response has no event stream` |
| `bedrock-stream-protocol`: conteúdo parcial mantido no erro | 014 | guarda de regressão da divisão |
| `bedrock-stream-protocol`: `totalTokens` 135 com cache | 015 | 15 |
| `bedrock-stream-protocol`: total informado preservado | 015 | guarda de regressão |
| `bedrock-custom-headers` VC5 | 017 | os dois cabeçalhos (`Content-Type` e `content-type`) ficavam no pedido |
| `mistral-stream-hardening`: evento maior que o teto | 002 | erro de parse JSON ou esgotamento de memória, sem a palavra "exceeded" |
| `mistral-stream-hardening`: corpo de erro limitado | 001 | os 64 chunks eram lidos (`pulled` = 64) |
| `mistral-stream-hardening`: corpo de erro parado e abortado | 001 | pendurava até o timeout do teste; stopReason não era `aborted` |
| `mistral-stream-hardening`: mensagem de erro do stream | 005 | `Invalid Mistral streaming event` |
| `mistral-stream-hardening`: evento inválido | 005 | guarda: mensagem antiga mantida |
| `mistral-stream-hardening`: escolha sem delta | 006 | `TypeError` |
| `mistral-stream-hardening`: tool calls paralelas com mesmo índice | 004 | uma só chamada com argumentos misturados |
| `mistral-stream-hardening`: continuação sem id | 004 | guarda: comportamento mantido |
| `mistral-stream-hardening`: corpo fechado após timeout de inatividade | 003 | `cancelled` nunca virava `true` |
| `mistral-stream-hardening`: sinal abortado no fim | 003 | `requestSignal.aborted` continuava `false` |
| `nycode-messages-hardening` (4 casos `it.each`) | 009 | `done`/`error` sem usage: usage `undefined`; não objeto: `TypeError` de `in` |
| `nycode-messages-hardening`: bloco de outro tipo | 010 | sem erro |
| `nycode-messages-hardening`: tipo desconhecido encaminhado | 009 | guarda |
| `nycode-messages-hardening`: conteúdo parcial mantido; abortado mantém conteúdo | 011 | `content` igual a `[]` |
| `nycode-messages-hardening`: teto da linha e dos dados do evento | 008 | sem erro `exceeded` (memória cresce até o fim do corpo) |
| `nycode-messages-hardening`: corpo de erro limitado e parado | 012 | 64 chunks lidos; pendurava até o timeout |
| `nycode-messages-hardening`: fecha o corpo após evento terminal e após timeout; sinal abortado no fim | 012 | só havia `releaseLock`; `cancelled` e `aborted` ficavam `false` |

## Estrutura

Antes: `bedrock-converse-stream.ts` 1491 linhas e `mistral-conversations.ts` 933 (limite 800). Depois, por `wc`/`ls`
(o script de estrutura não foi rodado):

- Maior arquivo de fonte: `nycode-messages.ts` com 575; maior de teste: `bedrock-convert-messages.test.ts` com 547.
- Arquivos de código diretos por diretório: `src/api/bedrock` 7, `src/api/mistral` 6, `src/api/nycode` 2,
  `test/api/mistral` 5, `test/api/nycode` 4, `test/api/bedrock/{client-config,request-payload,response-handling}` 5 cada.
- `src/api/bedrock` está no limite (7): qualquer arquivo novo ali exige nova divisão.

## Mapa de renomeações

Nenhum arquivo foi movido nem renomeado; os módulos novos nasceram de `bedrock-converse-stream.ts` e
`mistral-conversations.ts`. Os nomes públicos de import externo (`stream`, `streamSimple`, tipos de opções) ficam nos
arquivos principais. Renomeação interna: o parâmetro `stream` de `consumeChatStream` passou a `mistralStream`.

## Tipagem estrita

Nada foi compilado: o resultado é o melhor esforço por leitura. Regra da ADR-0037: alargar para `x?: T | undefined`
só quando todo leitor trata `undefined` como ausente; senão manter `x?: T` e espalhar de forma condicional.

| Tipo | Escolha |
| --- | --- |
| `BedrockOptions`, `MistralOptions`, `NycodeMessagesOptions` | forma pública mantida; as chamadas internas espalham condicionalmente (`profile`, `signal`, `toolChoice`, `promptMode`, `reasoningEffort`) |
| `NycodeMessagesResponseError.code` | alargado para `string \| undefined`; o único leitor (`diagnostics.ts`) lê como `unknown` |
| `OpenBlock.redactedChunks` (Bedrock, interno) | alargado: o leitor trata ausente e `undefined` igual |
| Mistral `delta` | `delta?` no tipo do fio (ausente é caso real) |
| Testes | `!` e `any` removidos; guardas explícitas (`requests[0]`, endereço TCP, `requireCustomHeadersRegistration`); `server` local em `nycode-messages.test.ts` |

Mantidos com comentário (fronteira de fio, sem prova por compilação): `Record<string, any>` em
`bedrock-model-features.ts`; `parsed as ...` e `usage as {...}` em Mistral; `parsed as NycodeMessagesEvent` e
`{ ...event, partial } as AssistantMessageEvent` em nycode (tipo desconhecido é encaminhado); o cast do esforço de
raciocínio de Mistral (o mapa do catálogo contém os valores aceitos).

## Testes

Nenhum arquivo de teste foi dividido nem removido (`split-ripples.sh` não tem o que listar).

| Arquivo | Antes | Depois |
| --- | --- | --- |
| `bedrock-custom-headers.test.ts` | 6 | 7 (VC5 novo) |
| `bedrock-stream-protocol.test.ts` | - | 5 (novo) |
| `mistral-stream-hardening.test.ts` | - | 10 (novo) |
| `nycode-messages-hardening.test.ts` | - | 11 casos, 14 execuções (novo) |
| demais testes dos 3 diretórios | inalterados em quantidade | só tipagem estrita |

Os testes existentes que fixam comportamento (`Mistral API error (403): <body>`, `Mistral response headers timed out
after 5ms`, `Invalid contentIndex`, `<provider> stream ended without a terminal event`, `redirect: "error"`) ficam como
estão e o código preserva as mensagens. `stream-idle-wiring.test.ts` exige o literal `withEnvStreamIdleTimeout(` nos
arquivos principais; continua lá.

## Achados herdados

| ID | Marca no plano | Veredito | Evidência |
| --- | --- | --- | --- |
| S03R0-006 | FIXED 49b11cf02 | corrigido de fato | "parses multi-line SSE data fields and ignores comments and other fields" e "parses CR-only line endings and CRLF split across chunk boundaries" em `nycode-messages.test.ts`; o novo `consumeSseLine` mantém o comportamento |
| T03R5-1 | FIXED 49b11cf02 | corrigido de fato | "dispatches models with api nycode-messages through the compat registry" cobre o despacho ponta a ponta |

## Ripples fora do escopo

| Caminho | Texto antigo | Texto novo | Por quê |
| --- | --- | --- | --- |
| `scripts/check-empty-catch.baseline.json` | `"packages/ai/src/api/mistral/mistral-conversations.ts": 2,` | remover a linha | os dois `catch {}` vazios saíram na divisão de Mistral; a entrada ficou velha (conferir com `check-empty-catch.mjs`) |

## Linhas de CHANGELOG

Para `packages/ai/CHANGELOG.md`, em `## [Unreleased]`:

- `### Fixed`: Mistral and nycode-messages streams now cap a single SSE event at 16 MiB, read error bodies with a bound and an abort signal, and release the connection after a terminal event, a failure or an idle timeout.
- `### Fixed`: Mistral streams keep parallel tool calls that share an index apart when each carries its own id.
- `### Fixed`: Mistral in-stream error events report the provider message; a choice without a delta no longer throws.
- `### Fixed`: nycode-messages rejects `done`/`error` events without usage and delta events that target a block of another kind, and keeps the content that already streamed when the call fails or is aborted.
- `### Fixed`: Bedrock `totalTokens` fallback includes cache tokens; caller headers replace SDK headers regardless of case; a missing `contentBlockIndex` or event stream is an explicit error.

## Docs a corrigir

- `docs/ADR.md:354` (ADR-0036) diz que o import de `@smithy/types` está em `packages/ai/src/api/bedrock/bedrock-converse-stream.ts`; agora ele está em `bedrock-client-config.ts` e `bedrock-request-messages.ts`. A decisão não muda; só o caminho citado.
- `packages/ai/README.md:1935` usa `bedrock/bedrock-converse-stream.ts` como caminho de exemplo; continua válido.

## Candidatos a teste de propriedade

- Leitores SSE de `mistral-sse.ts` e de `nycode-messages.ts`: invariância à partição em chunks (qualquer corte do mesmo
  corpo dá os mesmos eventos), incluindo CR/LF/CRLF e cortes dentro de um caractere UTF-8. A disponibilidade do
  `fast-check` não foi verificada.
- `ToolCallArgumentsStream` em Mistral: a concatenação de qualquer partição dos argumentos dá o mesmo objeto.

## O que não foi feito e por quê

- Nenhum teste, tsc, build, cobertura nem varredura de estrutura foi executado (regra do dono). A tipagem estrita, o
  vermelho dos testes novos e a cobertura de 80% por arquivo estão sem medição.
- `apps/p2/test/p2/worker-base.test.ts` exige `api/bedrock/bedrock-converse-stream.ts` em exatamente um chunk
  preguiçoso. Os irmãos novos de Bedrock só são importados pelo arquivo principal, então deve continuar valendo; não foi
  rodado.
- Mudança de comportamento em Mistral: um chunk de tool call que chega primeiro sem id e depois com id no mesmo índice
  agora vira uma segunda chamada (antes, fundia por índice). Julgado raro.
- Corpo de erro de Mistral agora passa por `readBoundedErrorResponse` (HTML do Cloudflare colapsa; texto cortado em
  4000 caracteres); o de nycode usa `readBoundedResponseText` com `truncate: true`, sem corte de texto.
- O erro terminal de nycode mantém a mensagem parcial (o mesmo objeto já emitido como `partial`).

## Integração pelo orquestrador (2026-12-03)

Exportações públicas de `bedrock-converse-stream.ts`, `mistral-conversations.ts` e `nycode-messages.ts` iguais às de
HEAD (comparadas nome a nome). A entrada de `mistral-conversations.ts` saiu de `scripts/check-empty-catch.baseline.json`
(nenhum `catch` vazio sem comentário restou). `docs/ADR.md:354` fica como está: a ADR-0036 é um registro datado e o caminho
que ela cita era o daquele dia. Linhas de CHANGELOG aplicadas.
