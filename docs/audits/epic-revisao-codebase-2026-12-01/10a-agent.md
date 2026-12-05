# Unidade 10A: `packages/agent` (lane L01)

Prefixo dos achados: `U10A`. Lane retomada: a execução anterior morreu no meio do refactor (limite de uso da conta)
sem escrever relatório. O estado abaixo foi reconstruído do disco.

## Diário

- 2026-12-01 (retomada, passo 0): estado reconstruído com `git status --porcelain packages/agent` e
  `git diff --stat HEAD -- packages/agent`. O que a execução anterior já tinha feito:
  - `src/agent-loop.ts` 1460 -> 376 linhas, dividido em `src/provider-request/` (`assistant-response-stream.ts`,
    `tool-declaration-changes.ts`, `replay-policy.ts` movido) e `src/tool-calls/` (`tool-call-batch.ts`,
    `tool-call-execution.ts`, `tool-call-ids.ts`, `repeated-tool-call-warning.ts`, `tool-not-found.ts` movido).
  - `git mv`: `src/stream-fn.ts -> src/default-stream-fn.ts`, `src/proxy.ts -> src/proxy/stream-proxy.ts`,
    `src/replay-policy.ts -> src/provider-request/replay-policy.ts`,
    `src/tool-not-found.ts -> src/tool-calls/tool-not-found.ts`.
  - Testes divididos em `test/agent/`, `test/agent-loop/`, `test/tool-calls/`, `test/proxy/`,
    `test/provider-request/`; `test/utils/` removido (`calculate.ts -> test/agent/calculate-tool.ts`;
    `get-current-time.ts` e `wait-for-tick.ts` apagados).
  - MEIO FEITO (quebrado): `src/index.ts` ainda aponta para os caminhos antigos; `types.ts` não exporta
    `AgentEventSink` que os módulos novos importam; `agent.ts` importa `./stream-fn.ts`. Resultado: `tsc` simples com
    27 erros em `packages/agent` e 5 em `packages/coding-agent`; 17 arquivos de teste falhando.
  - Próximo: consertar `index.ts`/imports (tsc simples limpo), testes verdes, provar que nenhum teste se perdeu, depois
    leitura integral, tipagem estrita, biome, achados herdados.
- 2026-12-01 (retomada, passo 1): `src/index.ts` reescrito apontando para os módulos novos com exportações nomeadas
  (mesmos símbolos públicos do HEAD, nenhum a mais); `AgentEventSink` passou a ser exportado por `src/types.ts`
  (continua público via `export *`); `agent.ts` importa `./default-stream-fn.ts`. `tsc --noEmit` simples: 0 erros em
  `packages/agent` e 0 em `packages/coding-agent` (antes 27 + 5). Testes: 17 arquivos passam, 2 falham (9 testes):
  `test/proxy/stream-proxy-malformed-input.test.ts` e `test/agent/agent-run-failure.test.ts`, ambos NOVOS, escritos
  pela execução anterior como vermelho de TDD para bugs ainda não corrigidos em `src/proxy/stream-proxy.ts` e
  `src/agent.ts` (os dois arquivos estão sem diferença de conteúdo em relação ao HEAD). Próximo: ler esses dois
  testes e as fontes, corrigir (verde), depois comparar `agent-loop.ts` do HEAD com a divisão.
- 2026-12-01 (retomada, passo 2): revisão da divisão de `agent-loop.ts` feita por comparação linha a linha com
  `git show HEAD:packages/agent/src/agent-loop.ts` (script de diferença de conjuntos de linhas) mais leitura integral
  dos 9 módulos novos. A divisão preserva o comportamento, com duas correções de bug já aplicadas pela execução
  anterior (U10A-001 e U10A-005, testes em `test/tool-calls/tool-batch-recovery.test.ts`, já verdes). O vermelho delas
  foi reproduzido agora contra as fontes do HEAD copiadas para `/tmp/u10a-red` (fora do repositório): 3 falhas, ver
  seção TDD. Nenhum teste perdido: os 115 títulos `it(...)` do HEAD existem todos (comparação de listas), as 7 tabelas
  `it.each` do HEAD existem, e as 717 linhas de asserção/tabela do HEAD estão presentes (20 delas só trocaram
  `x[i].y`/`x[i]!.y` por `x[i]?.y`, mesma força). Próximo: correções vermelhas pendentes do proxy (U10A-002, 003, 006
  e novas 007 a 009) e do `Agent` (U10A-004); depois tipagem estrita (57 erros agora), biome, herdados.
- 2026-12-01 (retomada, passo 3): U10A-002, 003, 004, 006 corrigidos e mais três achados novos do proxy (007 índice
  de conteúdo que pula bloco, 008 corpo de erro com `error` não textual, 009 corpo da resposta não cancelado em
  falha) com vermelho (12 falhas) e verde (17 passam em `test/proxy` + `test/agent/agent-run-failure.test.ts`).
  Novo `src/proxy/proxy-event-parser.ts` (tipo `ProxyAssistantMessageEvent` + `parseProxyEvent`), `stream-proxy.ts`
  sem `as`/`!`/`as any`. `tsc` simples limpo. Próximo: ler `types.ts`, exemplos e os testes restantes; tipagem
  estrita (`agent.ts` 24, `tool-not-found.ts` 4, exemplos 4, testes 20); biome; CHANGELOG; herdados.
- 2026-12-01 (retomada 2, passo 4): auditoria das correções de tipagem estrita feitas pela execução morta sem linha
  no diário (57 -> 0). `agent.ts`: propriedades opcionais passaram a `?: T | undefined` e `createLoopConfig` só
  espalha as opções definidas (sem `as`, `!`, `any`); `EMPTY_USAGE` compartilhado virou `createEmptyUsage()`
  (é a correção de U10A-004, teste `test/agent/agent-run-failure.test.ts`). `tool-calls/tool-not-found.ts`: `levenshtein` reescrito com linha anterior/atual sem índice que pode
  faltar; conferido à mão (a vazio, b vazio, caso geral). Exemplos: opcionais espalhados só quando definidos. Testes:
  as 53 asserções com `?.` conferidas; 50 falham se o elemento faltar; 3 passariam com `undefined`
  (`agent-state-and-events.test.ts:141`, `anomaly-guards-aliases-tool-choice.test.ts:428` e `:455`, iguais ao HEAD)
  e ganharam uma asserção de existência antes (U10A-011). Próximo: ler types.ts, exemplos, testes restantes.
- 2026-12-01 (retomada 2, passo 5): lidos por inteiro `src/types.ts`, `vitest.config.ts`, `examples/mcp-codemode/*`,
  `test/agent/{agent-test-fixtures,calculate-tool,agent-state-and-events,agent-queues-continuation-hooks}`. Sem
  defeito novo; `any` dos tipos públicos a justificar em comentário (passo 10 do contrato). Próximo: testes de
  `test/agent-loop`, `test/tool-calls`, `test/provider-request`, `test/proxy/stream-proxy.test.ts`, faux-provider.
- 2026-12-01 (retomada 2, passo 6): lidos por inteiro `test/agent/faux-provider-integration.test.ts` e os 7 arquivos
  de `test/agent-loop/`. Sem defeito novo (casts `as unknown as AgentMessage` justificados por comentário: papel
  customizado não mesclado). Próximo: `test/tool-calls/*`, `test/provider-request/replay-policy.test.ts`,
  `test/proxy/stream-proxy.test.ts`, README.
- 2026-12-01 (retomada 2, passo 7): lidos `test/tool-calls/*`, `test/provider-request/replay-policy.test.ts`,
  `test/proxy/stream-proxy.test.ts` e README (leitura integral concluída para todo o pacote). Correções: U10A-010
  (`createLoopConfig` passara a capturar `prepareNextTurn*` no início da execução; volta a ler a cada chamada, como no
  HEAD), U10A-011 (3 asserções que passariam com `undefined`), U10A-012 (README desatualizado), U10A-013 (`block!` em
  teste), U10A-014 (cast em `replay-policy.ts` trocado por `in` sobre dado persistido), U10A-015 (`any` sem
  justificativa: comentário de uma linha em cada uso; `AgentToolResult<any>` interno virou `<unknown>`). tsc simples
  e estrito limpos para packages/agent. Próximo: teste de U10A-010, README, biome, testes, cobertura, herdados.
- 2026-12-01 (retomada 2, passo 8): U10A-010 vermelho/verde registrado; README corrigido (U10A-012); cobertura:
  `stream-proxy.ts` 70% -> 99% e `default-stream-fn.ts` 75% -> 100% com o novo
  `test/proxy/stream-proxy-event-kinds.test.ts` e um teste de Agent sem `streamFn` nem padrão. 20 arquivos / 163 testes
  passam; biome, imports relativos, estrutura e tsc (simples e estrito) limpos. Próximo: herdados (passo 12),
  CHANGELOG, seções finais do relatório.

- 2026-12-01 (retomada 2, passo 9): testes de propriedade (`fast-check` resolvível) para `parseProxyEvent` e
  `ensureUniqueToolCallIds`; vermelho de U10A-001 a 009 reproduzido contra a cópia do HEAD; CHANGELOG (Fixed);
  relatório completo. 22 arquivos / 168 testes; biome, tsc simples e estrito, estrutura limpos. Lane concluída.
- 2026-12-02 (retomada 3, após o reboot da máquina): o trabalho acima está nos commits bf03e74c3 e ab68d66dd
  (`git status` limpo em `packages/agent`; o merge a2224150a não tocou o pacote). Ripples conferidos no disco:
  `structure-upstream.txt` já sem a linha (aplicado); `fast-check` ainda fora de `packages/agent/package.json`
  (pendente, fica com o orquestrador). Herdados: `grep` no plano continua sem linhas. Próximo: reverificar os itens
  DONE (testes, tsc simples e estrito, biome, imports relativos, estrutura) pelas regras de máquina novas.
- 2026-12-02 (retomada 3, verificação): sem edição de código nesta retomada. Testes do pacote: 22 arquivos / 168
  testes passando (saída 0). `tsc --noEmit` simples: saída 0, nenhuma linha. Estrito (passo 9): 0 linhas em
  `packages/agent` (os erros restantes são de outros caminhos). `biome check --write packages/agent`: "No fixes
  applied", saída 0. `check-ts-relative-imports`: saída 0. Estrutura: 0 achados para `packages/agent/`. `any` sem
  comentário, `@ts-ignore`/`@ts-expect-error`, TODO: nenhum. Lane concluída.

## Inventário

Leitura integral de todos os arquivos (as execuções anteriores leram as fontes de `src/` e os testes novos; esta leu
o restante). Linhas físicas ao fim da lane.

| Arquivo | Linhas | Lido | Achados |
|---|---|---|---|
| src/agent.ts | 635 | sim | U10A-004, U10A-010, U10A-015 |
| src/agent-loop.ts | 376 | sim | U10A-005 (divisão) |
| src/default-stream-fn.ts | 20 | sim | - |
| src/index.ts | 12 | sim | - |
| src/types.ts | 624 | sim | U10A-015 |
| src/provider-request/assistant-response-stream.ts | 71 | sim | - |
| src/provider-request/replay-policy.ts | 60 | sim | U10A-014 |
| src/provider-request/tool-declaration-changes.ts | 59 | sim | - |
| src/proxy/proxy-event-parser.ts | 166 | sim | U10A-003 (novo) |
| src/proxy/stream-proxy.ts | 367 | sim | U10A-002, 003, 006, 007, 008, 009, 015 |
| src/tool-calls/repeated-tool-call-warning.ts | 68 | sim | - |
| src/tool-calls/tool-call-batch.ts | 439 | sim | U10A-001, U10A-005 |
| src/tool-calls/tool-call-execution.ts | 258 | sim | U10A-015 |
| src/tool-calls/tool-call-ids.ts | 80 | sim | - (teste de propriedade novo) |
| src/tool-calls/tool-not-found.ts | 69 | sim | - (levenshtein reescrito para tipagem estrita) |
| examples/mcp-codemode/main.ts | 50 | sim | - |
| examples/mcp-codemode/tools.ts | 169 | sim | - (casts na fronteira MCP/codemode justificados abaixo) |
| test/agent/agent-state-and-events.test.ts | 585 | sim | U10A-011 |
| test/agent/agent-queues-continuation-hooks.test.ts | 642 | sim | teste de U10A-010 |
| test/agent/agent-run-failure.test.ts | 39 | sim | teste de U10A-004 |
| test/agent/agent-test-fixtures.ts | 76 | sim | - |
| test/agent/calculate-tool.ts | 43 | sim | - |
| test/agent/faux-provider-integration.test.ts | 416 | sim | - |
| test/agent-loop/anomaly-guards-aliases-tool-choice.test.ts | 507 | sim | U10A-011 |
| test/agent-loop/parallel-spans-and-batch-recovery.test.ts | 389 | sim | - |
| test/agent-loop/provider-context-and-tool-calls.test.ts | 559 | sim | - |
| test/agent-loop/scripted-loop-fixtures.ts | 134 | sim | - |
| test/agent-loop/termination-and-continuation.test.ts | 439 | sim | - |
| test/agent-loop/tool-execution-order.test.ts | 526 | sim | - |
| test/agent-loop/turn-hooks.test.ts | 629 | sim | - |
| test/provider-request/replay-policy.test.ts | 92 | sim | - |
| test/proxy/stream-proxy.test.ts | 172 | sim | U10A-013 |
| test/proxy/stream-proxy-malformed-input.test.ts | 150 | sim | testes de U10A-002/003/006-009 |
| test/proxy/stream-proxy-event-kinds.test.ts | 175 | sim (novo) | cobertura |
| test/proxy/proxy-event-parser.property.test.ts | 119 | sim (novo) | propriedade |
| test/tool-calls/agent-tool-typebox.test.ts | 65 | sim | - |
| test/tool-calls/parallel-tool-isolation.test.ts | 139 | sim | - |
| test/tool-calls/run-tool-call.test.ts | 108 | sim | - |
| test/tool-calls/tool-batch-recovery.test.ts | 114 | sim | testes de U10A-001/005 |
| test/tool-calls/tool-call-ids.property.test.ts | 58 | sim (novo) | propriedade |
| test/tool-calls/tool-concurrency.test.ts | 136 | sim | - |
| test/tool-calls/unique-tool-call-ids.test.ts | 123 | sim | - |
| vitest.config.ts | 27 | sim | - |
| README.md (doc) | 572 | sim | U10A-012 |
| CHANGELOG.md (doc) | - | seção Unreleased lida | entradas novas |

## Achados

A numeração de U10A-001 a 009 foi atribuída pela execução que morreu; o texto de cada um foi reconstruído dos
cabeçalhos dos testes e do vermelho reproduzido agora contra a cópia exata do HEAD em `/tmp/u10a-red`.

| Id | Sev. | Arquivo:linha (HEAD) | Evidência | Correção | Status |
|---|---|---|---|---|---|
| U10A-001 | high | agent-loop.ts (recuperação do lote) | listener que lança em `tool_execution_end` fazia o lote inteiro virar "aborted due to unexpected internal error", descartando resultados reais de chamadas que já rodaram (2 testes vermelhos em `tool-batch-recovery`) | `tool-call-batch.ts` mantém o resultado real e acrescenta o erro do listener; só as chamadas não executadas recebem erro | corrigido |
| U10A-002 | medium | proxy.ts:175 | `response.body!`: resposta 200 sem corpo dava `TypeError` em vez de erro explícito | `stream-proxy.ts` falha com "Proxy error: the response has no body" | corrigido |
| U10A-003 | high | proxy.ts:186 | `JSON.parse(data) as ProxyAssistantMessageEvent` sem validação: payload não objeto, `done` sem `usage`, motivo desconhecido, delta não textual, índice negativo, `toolcall_end` incompleto passavam e corrompiam a mensagem (6 casos vermelhos) | novo `proxy/proxy-event-parser.ts` (`parseProxyEvent`) valida cada campo e lança "Malformed proxy event ..." | corrigido |
| U10A-004 | medium | agent.ts:49,561 | `EMPTY_USAGE` compartilhado entre mensagens de falha: host que soma custos no lugar alterava a próxima mensagem (teste vermelho em `agent-run-failure`) | `createEmptyUsage()` por mensagem | corrigido |
| U10A-005 | medium | agent-loop.ts (`mixedBatchGrouping: false`) | com `toolExecution: "sequential"` e `mixedBatchGrouping: false` as chamadas rodavam em paralelo (pico 2; vermelho em `tool-batch-recovery`) | `tool-call-batch.ts:169` testa `toolExecution` antes do ramo legado | corrigido |
| U10A-006 | medium | proxy.ts (toolcall_end/delta) | evento de tool call para bloco de outro tipo era ignorado em silêncio (vermelho) | erro "Received toolcall_end for non-toolCall content" | corrigido |
| U10A-007 | medium | proxy.ts (índices) | `contentIndex` que pula bloco criava buraco no array de conteúdo (vermelho) | `openContentBlock` rejeita índice > comprimento | corrigido |
| U10A-008 | low | proxy.ts (corpo de erro) | `{ error: { code: 1 } }` virava "Proxy error: [object Object]" (vermelho) | só usa `error` textual; senão a linha de status | corrigido |
| U10A-009 | medium | proxy.ts (finally) | corpo da resposta não era cancelado numa falha no meio do stream: conexão presa (vermelho) | `reader?.cancel()` no `finally` | corrigido |
| U10A-010 | low | src/agent.ts:504 (introduzido pela execução morta) | a correção estrita passou a capturar `prepareNextTurn*` no início da execução; o HEAD lia a cada chamada. Teste novo vermelho com a versão capturada: `expected [ 'initial' ] to deeply equal [ 'installed' ]` | volta a ler `this.prepareNextTurn*` a cada chamada, sem cast | corrigido |
| U10A-011 | low | testes (3 asserções) | `expect(last?.errorMessage).toBeUndefined()` (anomaly…:428, :455) e `not.toHaveProperty` em `toolsAdded?.[0]` (agent-state…:141) passariam se o elemento faltasse | asserção de existência antes (`stopReason`, `toHaveLength(1)`); nenhuma asserção removida | corrigido |
| U10A-012 | low | README.md | dizia que uma ferramenta `sequential` torna o lote todo sequencial (falso desde as faixas paralelas; só com `mixedBatchGrouping: false`), omitia `system`, `isError: true`, `details` obrigatório e `systemPrompt` | texto corrigido | corrigido |
| U10A-013 | low | test/proxy/stream-proxy.test.ts:154 | `block!` (non-null sem prova) | guarda explícita que lança | corrigido |
| U10A-014 | low | src/provider-request/replay-policy.ts:32 | `details as Record<string, unknown>` | estreitamento com `in` sobre dado persistido sem forma declarada (permitido pelo AGENTS.md), sem cast | corrigido |
| U10A-015 | low | types.ts, agent.ts, tool-call-execution.ts, stream-proxy.ts | `any` sem justificativa | comentário de uma linha em cada uso público (`Model<any>`, `AgentTool<any>[]`, eventos); `AgentToolResult<any>` interno virou `AgentToolResult<unknown>` | corrigido |

Falsificados durante a revisão (não são defeito): casts de teste `as unknown as AgentMessage` (papel customizado não
mesclado, comentado), `Reflect.construct(...) as Agent` (simula chamador legado), casts de `args` em testes de hooks
(o tipo público é `unknown`); casts do exemplo `examples/mcp-codemode/tools.ts` (`params as Record<string, unknown>`:
os argumentos já foram validados contra o `inputSchema` objeto; `structuredContent as JsonValue`: veio de JSON;
`args as JsonObject`: `runToolCall` valida contra o schema; `as CodemodeJsonSchema`: o schema é um objeto JSON
Schema); `levenshtein` reescrito confere nos casos a vazio, b vazio e geral e é exercido por `suggestToolNames`.
Zero suspeitos restantes.

## TDD

- U10A-001, 003, 004, 005, 002, 006 a 009 (vermelho reproduzido agora contra a cópia exata do HEAD em
  `/tmp/u10a-red`, fora do repositório): `Test Files  3 failed (3)` / `Tests  15 failed | 2 passed (17)` (os 2 que
  passam no HEAD são casos de controle: tipo de evento desconhecido e `mixedBatchGrouping: true`). Verde no tree:
  `Test Files  3 passed (3)` / `Tests  17 passed (17)`.
- U10A-010: vermelho com a versão capturada `AssertionError: expected [ 'initial' ] to deeply equal [ 'installed' ]`
  (`Tests 1 failed | 25 skipped`); verde `Tests  26 passed (26)` no arquivo.

## Estrutura

Antes (HEAD): `src/agent-loop.ts` 1460 linhas (na lista `structure-upstream.txt`), `test/agent-loop.test.ts` 2357,
`test/agent.test.ts` 1229, `src/` com 8 arquivos diretos, `test/` com 12. Depois: 0 achados do script de
estrutura para `packages/agent`; maior arquivo `src/agent.ts` 635; nenhum diretório com mais de 7 arquivos de código.

## Mapa de renomeações

- `src/stream-fn.ts -> src/default-stream-fn.ts`
- `src/proxy.ts -> src/proxy/stream-proxy.ts` (+ novo `src/proxy/proxy-event-parser.ts`)
- `src/replay-policy.ts -> src/provider-request/replay-policy.ts` (+ novos `assistant-response-stream.ts`,
  `tool-declaration-changes.ts`)
- `src/tool-not-found.ts -> src/tool-calls/tool-not-found.ts` (+ novos `tool-call-batch.ts`,
  `tool-call-execution.ts`, `tool-call-ids.ts`, `repeated-tool-call-warning.ts`)
- `test/agent-loop.test.ts -> test/agent-loop/provider-context-and-tool-calls.test.ts` (+ `termination-and-continuation`,
  `tool-execution-order`, `turn-hooks`, `scripted-loop-fixtures.ts`)
- `test/agent-loop-hardening.test.ts -> test/agent-loop/anomaly-guards-aliases-tool-choice.test.ts`
- `test/agent-loop-concurrency.test.ts -> test/agent-loop/parallel-spans-and-batch-recovery.test.ts`
- `test/agent.test.ts -> test/agent/agent-state-and-events.test.ts` (+ `agent-queues-continuation-hooks.test.ts`,
  `agent-test-fixtures.ts`)
- `test/e2e.test.ts -> test/agent/faux-provider-integration.test.ts`
- `test/utils/calculate.ts -> test/agent/calculate-tool.ts`; `test/utils/get-current-time.ts` e `wait-for-tick.ts`
  apagados (sem uso)
- `test/replay-policy.test.ts -> test/provider-request/replay-policy.test.ts`
- `test/proxy.test.ts -> test/proxy/stream-proxy.test.ts`
- `test/agent-tool-typebox.test.ts`, `parallel-tool-isolation.test.ts`, `tool-concurrency.test.ts`,
  `unique-tool-call-ids.test.ts -> test/tool-calls/`
- `src/index.ts` mantém caminho e todos os nomes exportados no HEAD.

## Tipagem estrita

Contagem registrada pela execução morta: 57 erros (`agent.ts` 24, `tool-not-found.ts` 4, exemplos 4, testes 20).
Depois: 0 (comando do passo 9, filtrado para `packages/agent/`). Auditoria das correções: ver diário, passo 4.
`tsc` simples: 0 erros em `packages/agent`, `coding-agent`, `durable`, `env`, `evals`.

## Testes

- Antes: a linha de base do HEAD não foi registrada pela execução que morreu; o orquestrador mediu 19 arquivos / 146
  testes passando na retomada.
- Depois: 22 arquivos / 168 testes passando (comando do contrato, ambiente limpo); remedido em 2026-12-02 após o
  reboot, sobre os commits bf03e74c3/ab68d66dd: 22 arquivos / 168 testes passando.
- Cobertura de linhas (v8, suíte do pacote): agent-loop.ts 99.18, agent.ts 92.61, default-stream-fn.ts 100,
  provider-request/* 100, proxy/proxy-event-parser.ts 100, proxy/stream-proxy.ts 99.17,
  tool-calls/repeated-tool-call-warning.ts 96.66, tool-call-batch.ts 97.97, tool-call-execution.ts 95.52,
  tool-call-ids.ts 95.23, tool-not-found.ts 100. `index.ts` e `types.ts` só têm reexportações e tipos.

## Achados herdados

`grep -n 'packages/agent' docs/audits/plano-remediacao-2026-11-27.md`: nenhuma linha. Nenhum achado herdado para
esta unidade.

## Ripples fora do escopo

- **aplicado** (conferido em 2026-12-02: a linha não existe mais) | `scripts/ci/lint/structure-upstream.txt` |
  `packages/agent/src/agent-loop.ts` | (apagar a linha) | o arquivo tem 376 linhas; a lista "só encolhe: divida o
  arquivo, depois apague a linha".
- **pendente** (conferido em 2026-12-02: `fast-check` ausente do `package.json`; o orquestrador acrescenta em commit
  próprio) | `packages/agent/package.json` (fora dos caminhos próprios) | `"devDependencies": {` | acrescentar
  `"fast-check": "4.11.0",` (mesma versão fixa de `packages/coding-agent`) e atualizar `package-lock.json` com
  `npm install --package-lock-only --ignore-scripts` | os dois testes de propriedade novos importam `fast-check`,
  hoje resolvido só pelo hoisting da raiz.

Referências a caminhos antigos fora do pacote existem só em inventários de auditorias datadas
(`docs/audits/ohmypi-vs-nycode/`, `docs/audits/zcode-vs-nycode/`): registros históricos, não ripples.

## Candidatos a teste de propriedade

`fast-check` é resolvível do pacote; feitos: `test/proxy/proxy-event-parser.property.test.ts` (qualquer texto ou
payload falha só com "Malformed proxy event", tipo conhecido preservado, desconhecido pulado, eventos válidos voltam
como enviados) e `test/tool-calls/tool-call-ids.property.test.ts` (ids únicos, não vazios, fora dos turnos
anteriores, reescritos dentro de 40 caracteres; mensagem bem formada devolvida sem cópia). Restante candidato:
`suggestToolNames`/`levenshtein` (simetria, distância 0 só para iguais, desigualdade triangular), não exportado.

## O que não foi feito e por quê

- Linha de base de testes do HEAD não registrada (execução anterior morreu antes); o vermelho dos bugs foi reproduzido
  contra a cópia exata do HEAD em `/tmp/u10a-red`.
- Os dois ripples acima ficam para o orquestrador (arquivos fora dos caminhos próprios).
- Os `any` dos tipos públicos ficam, justificados: trocá-los mudaria a API do ponto de entrada consumida por
  `coding-agent`, `durable`, `env` e `evals`.
