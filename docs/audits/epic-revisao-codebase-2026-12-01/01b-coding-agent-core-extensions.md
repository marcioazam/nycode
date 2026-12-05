# U01-EXT: revisão de `packages/coding-agent/src/core/extensions` e `test/core/extensions`

Lane CORE-EXT (fase 2 do core, grupo extensions). Contratos: `contrato-de-lane.md` (OWNER RULE: só escrever código e
testes, nada é executado), ADR-0037, ADR-0038. Prefixo dos achados: U01-EXT. `P` = `packages/coding-agent`.

Status: completo no código e nos testes escritos; **nada foi executado** (OWNER RULE): sem tsc, vitest, build,
cobertura nem scan de estrutura. Só biome (`check --write`) nos arquivos próprios e contagens com `wc`/`ls`.

## Inventário (depois)

Todos os arquivos de `P/src/core/extensions/**` e `P/test/core/extensions/**` foram lidos por inteiro, exceto os testes
`discovery.test.ts`, `tiers-and-unregister`, `context-errors-and-renderers`, `trust-shortcuts-and-collection`,
`chaining-providers-and-events` e `managed-policy`, dos quais li só os trechos que tocam as correções (não editei
asserções neles; ver "Não feito").

| arquivo (src, relativo a `P/src/core/extensions`) | linhas |
|---|---|
| index.ts, managed-timers.ts, wrapper.ts, nycode-ai-extension-view.ts, module-loading/* | 231, 61, 29, 28, 3+3+34 |
| loader.ts (era 1078) | 557 |
| loading/extension-api.ts, loading/discovery.ts (novos) | 434, 97 |
| runner.ts (era 1701) | 576 |
| runner/state.ts, context-factory.ts, no-op-ui.ts, ui-prompt-tracker.ts, registry-queries.ts, provider-bindings.ts (novos) | 116, 176, 37, 64, 139, 75 |
| runner/dispatch/handlers.ts, event-types.ts, lifecycle-events.ts, request-events.ts, resource-and-input-events.ts, tool-events.ts (novos) | 30, 96, 211, 194, 93, 159 |
| isolation/policy.ts, tiers.ts, worker-bootstrap.ts, worker-host.ts, worker-messages.ts (novo) | 124, 242, 249, 410, 115 |
| types.ts (era 2473, agora barril) | 216 |
| types/*.ts e types/events\|runtime/*.ts (16 módulos novos) | de 42 a 453 |

Maior arquivo: `types/api.ts` com 453 linhas. Nenhum arquivo passa de 800 linhas e nenhum diretório passa de 7 arquivos de
código diretos (conferido com `wc -l` e `ls`, não com `structure.py`).

## Estrutura antes e depois

- Antes: `src/core/extensions` com 7 arquivos diretos; `types.ts` 2473, `runner.ts` 1701, `loader.ts` 1078 linhas.
- Depois: os mesmos 7 arquivos diretos (nenhum novo na raiz), subpastas `types/` (7 arquivos), `types/events/` (5),
  `types/runtime/` (4), `runner/` (6), `runner/dispatch/` (6), `loading/` (2). `types.ts` virou barril (compatibilidade;
  915 importadores, ver Ripples). ADR-0038: a classe `ExtensionRunner` continua única e exportada; o estado novo está em
  `#` campos (`#s`, `#host`, `#prompts`, `#cacheBust`, `#errorListeners`...) e `RunnerState`; colaboradores são
  funções que recebem o estado ou um `DispatchHost`; sem membros públicos, `protected` ou enumeráveis novos.
  `private extensions` ficou como propriedade comum porque `extension-changelog.test.ts:209` chama
  `ExtensionRunner.prototype.getMarkdownTransformers.call({ extensions })`.
- `ManagedTimers`: `private timeouts/intervals` viraram `#` campos (nenhum teste os lê).

### Mapa de renomeação

`layout-maps/CORE-EXT-1.tsv` (16 movimentos, aplicado por `apply-move-map.py`): `types-*.ts` gerados pelo
`split-module.py` para `types/**`. `runner/**`, `loading/**` e `isolation/worker-messages.ts` são arquivos novos
escritos à mão (a lógica foi movida quase literalmente de `runner.ts` e `loader.ts`; não houve renomeação de arquivo).

## Achados

| id | sev. | onde | achado | correção |
|---|---|---|---|---|
| U01-EXT-001 | média | `loading/extension-api.ts` (`registerCommand`/`registerShortcut`/`registerFlag`, antes `loader.ts:368,392,413`) | `...options` vinha depois dos campos do host: uma extensão JS que passa `name`, `sourceInfo`, `shortcut` ou `extensionPath` em `options` forjava a origem do comando/atalho/flag | campos do host depois de `...options` |
| U01-EXT-002 | baixa | idem (`registerTool`/`Command`/`Shortcut`/`Flag`) | o disposer devolvido removia pelo nome: um disposer velho apagava um registro novo de mesmo nome | disposer compara a identidade do registro antes de remover |
| U01-EXT-003 | baixa | `runner.ts` `disposeIsolatedExtensions` (antes `:756`) | `Promise.allSettled` descartava a falha de `disposeWorker`: worker que não termina ficava invisível | cada falha vira `emitError({event:"dispose_worker"})`; os demais workers seguem |
| U01-EXT-004 | média | `runner.ts` `createContext` (antes `:926`) | `getModel`/`getScopedModels` eram capturados na criação: contexto criado antes de `bindCore` ficava com `model` `undefined` para sempre | `runner/context-factory.ts` lê `s.getModel()`/`s.getScopedModels()` a cada acesso |
| U01-EXT-005 | baixa | `loading/discovery.ts` (antes `loader.ts:971`) | `catch { return [] }` em `readdirSync` engolia o erro: diretório ilegível carregava zero extensões sem aviso | vira `warnings` de `discoverAndLoadExtensions` |
| U01-EXT-006 | média | `isolation/worker-host.ts` (antes `:424`) | mensagem do worker (código de terceiros) só passava por `typeof === "object"` e um cast: `parameters: "x"` registrava uma ferramenta inválida | `isolation/worker-messages.ts` `parseWorkerMessage` valida cada `kind`; inválida é ignorada e reportada (`isolated_extension_message`) |

Achados herdados: `S01B1-004` (validação de namespace MCP pendente na mesma factory, `loader.ts:474`) já estava
corrigido (`f5cdf8387`): conferi o código (`listEffectiveMcpServers`) e o teste `loader-mcp-namespace.test.ts`; nada a
fazer. Era a única linha herdada para estes arquivos.

Também mudou de comportamento sem ser achado: `emitToolCall` lê `NYCODE_GUARD_FAIL_OPEN` uma vez por chamada (antes duas
leituras no mesmo laço); resultado idêntico.

## TDD (teste escrito junto da correção; nada foi executado)

Os testes foram escritos junto do código, não antes, e não vi o vermelho: a coluna dá a asserção que falha sem a correção
(derivada do código antigo). A etapa vermelha/verde fica para o gate do orquestrador.

| id | teste | vermelho esperado sem a correção |
|---|---|---|
| EXT-001 | `loader-registration-hardening.test.ts` > "keeps the host name and sourceInfo..." (e as duas irmãs de atalho e flag) | `command.name` é `"spoofed"` (e `sourceInfo` não é `ext.sourceInfo`) |
| EXT-002 | mesmo arquivo, bloco "stale registration disposers" (4 testes) | `ext.tools.get("t")` é `undefined`: o disposer velho apagou o registro `"second"` |
| EXT-003 | `runner/runner-lifecycle.test.ts` > "reports an isolated worker that fails to terminate..." | `errors` vazio (falha engolida) |
| EXT-004 | mesmo arquivo > "gives a context created before bindCore..." | `ctx.model` continua `undefined` depois de `bindCore` |
| EXT-005 | `discovery-warnings.test.ts` > "warns when an extensions directory cannot be read..." | `result.warnings` vazio (0 em vez de 1) |
| EXT-006 | `isolation/worker-isolation.test.ts` > "ignores a malformed registration from the worker and reports it" | `ext.tools.has("bad")` é `true` e `reports` vazio |
| EXT-006 | `isolation/worker-messages.test.ts` (15 formas aceitas, 18 rejeitadas) | módulo inexistente |

Testes extras: "makes every context getter throw once the runner is invalidated" (guarda a invariante de contexto velho
da nova `context-factory.ts`) e "stays silent for a missing extensions directory".

## Tipagem estrita (ADR-0037)

Contagem de erros: não medida (OWNER RULE: sem tsc). Escolhas por tipo, aplicadas por leitura:

| tipo / lugar | escolha | motivo |
|---|---|---|
| `ExtensionLoadMetadata.onOpCall`, `DiscoverExtensionsOptions.{policy,sandboxThirdParty,onOpCall}`, `LoadIsolatedExtensionOptions.onOpCall` | `?: T \| undefined` | tipos internos do loader; todo leitor trata `undefined` como ausente |
| `WorkerToHostRpc` (campos opcionais) | `?: T \| undefined` | o worker serializa `undefined` explícito (structured clone); o parser aceita as duas formas |
| `UIPromptTracker.#active.title` | `?: string \| undefined` | campo interno |
| `InputEvent` (`images`, `streamingBehavior`), `InputEventResult.images` | `?: T` e spread condicional | tipo público; extensões podem checar com `in` |
| `ToolResultEventResult` (`structuredContent`, `usage`) | `?: T` e spread condicional | tipo público |
| `ExtensionError.stack` | `?: string`; `toExtensionError` e o `reportError` de `events.on` fazem spread condicional | tipo público, objeto serializado |
| `ExtensionFlag` / `RegisteredCommand` / `ToolDefinition.exposure` montados no worker-host | spread condicional | objetos expostos à API pública |
| `createExtension` (`baseDir` de `createSyntheticSourceInfo`) | spread condicional | a função é de outro dono |
| `tiers.ts` (`entries[index]`, `entries[jumpIndex]`) | checagem de `undefined` e `findIndex` | `noUncheckedIndexedAccess` |
| `runner.resolveToolRenderers` (`resolvers[index]`) | checagem de `undefined` | idem |
| `options.onOpCall!` no worker-host | variável local | sem `!` |

Nenhum `as`/`!` foi usado para calar erro. `any` explícito: removido dos testes (`worker-isolation`, `input-event`,
`chaining-providers-and-events`); os `any` públicos de `types/**` e `runner/state.ts` (`Model<any>`, `TState = any`,
`args`/`result` dos eventos de ferramenta) ganharam comentário de uma linha com a justificativa (`biome` tem
`noExplicitAny` desligado, então nenhum `biome-ignore`).

## Testes

Não executados (OWNER RULE). Escritos/alterados:

- Novos: `loader-registration-hardening.test.ts`, `runner/runner-lifecycle.test.ts`, `discovery-warnings.test.ts`,
  `isolation/worker-messages.test.ts`.
- Alterados: `isolation/worker-isolation.test.ts` (+1 teste; fontes TS sem `any`), `input-event.test.ts` (sonda tipada),
  `runner/chaining-providers-and-events.test.ts` (sem `as any`).
- Cobertura nova: os módulos `runner/dispatch/*` e `runner/*` são exercidos pelos testes de runner existentes
  (emit*, contexto, atalhos, comandos, prompts de UI); a medição em diff fica para `run-static.sh` no gate.
- Candidatos a teste de propriedade: nenhum (não verifiquei se `fast-check` está disponível).

## CHANGELOG

`P/CHANGELOG.md`, `## [Unreleased]` > `### Fixed`: seis linhas (U01-EXT-001 a 006).

## Ripples fora do escopo

| caminho | antes | depois | motivo |
|---|---|---|---|
| todos os importadores de `core/extensions/types.ts` (915) | importam de `types.ts` | rodar `repoint-barrel-imports.py packages/coding-agent/src/core/extensions/types.ts` | `types.ts` é barril com o comentário `epic-integration`; depois o barril sai |
| `P/src/modes/acp/acp-permissions.ts` | `noOpUIContext` de `core/extensions/runner.ts` | `core/extensions/runner/no-op-ui.ts` | `runner.ts` re-exporta com `epic-integration` |
| `P/src/core/agent-session/prompting/prompt-input.ts`, `.../run/run-lifecycle.ts` | `BeforeAgentStartTrigger` de `runner.ts` | `runner/dispatch/event-types.ts` | idem |
| `P/src/core/resources/source-info.ts` (`createSyntheticSourceInfo`) | grava `baseDir: options.baseDir` mesmo `undefined` | spread condicional | erro de `exactOptionalPropertyTypes` fora das minhas pastas |
| `P/src/core/agent-session/tools/gate.ts` | lê `NYCODE_GUARD_FAIL_OPEN` por conta própria (`failOpen`) | ler de um dono único com `tool-events.ts` | regra duplicada |

`loader.ts` mantém `createExtensionRuntime` (12 importadores em testes e `resource-loader.ts`), por isso não houve
re-export novo nele; `loadExtension*`, `discoverAndLoadExtensions` e os `export` públicos seguem no mesmo caminho.

## Não feito, e por quê (riscos)

- Handlers de eventos que não são `tool_call` não têm watchdog: um handler pendurado trava a cadeia. O
  `dispatchTieredToolCall` não tem timeout nem `emitError` (`budgetMs` não é imposto); ele rejeita e `beforeToolCall`
  relança, então falha fechado. Mudar isso é decisão de produto.
- `discoverAndLoadExtensions` carrega extensões do projeto sem checar confiança. É API pública do SDK sem uso em
  produção (o caminho real é `resource-loader` + trust).
- `parseMarketplaceMatcher` descarta matchers malformados sem aviso; `ManagedTimers` com callback que lança derruba o
  processo; `getCommandDiagnostics` é sempre vazio; `emitProjectTrustEvent` dá mensagem pobre quando o handler devolve
  `undefined`; um listener de erro que lança quebra os laços de `emit` (comentado em `invalidate`); evento não
  clonável em RPC de worker deixa um timer vivo por até 15 s.
- Candidatos a remoção (AGENTS.md manda perguntar antes): `createPrependPolicyGuard`, `canJumpTier`,
  `collectTieredHandlers` e o re-export `EXTENSION_TIERS` de `isolation/tiers.ts` não têm uso fora do arquivo.
- Testes que só li em trecho (`discovery.test.ts`, `tiers-and-unregister`, `context-errors-and-renderers`,
  `trust-shortcuts-and-collection`, `chaining-providers-and-events`, `managed-policy`): não encontrei `any` nem
  relação com as correções além dos citados; não revisei cada asserção.
- Tipagem e testes não rodaram: se `tsc` (flags estritas) ou vitest acusarem algo nos arquivos novos, o primeiro suspeito
  são os estreitamentos de `switch (m.kind)` em `worker-messages.ts` e as atribuições `runtime.registerProvider = ...`
  em `runner/provider-bindings.ts`.

## Diário

- Início: relatório criado; contratos lidos. Próximo: ler types.ts, loader.ts, runner.ts e planejar a divisão.
- types.ts (2473 linhas, lido por inteiro) dividido com `split-module.py` (config em /tmp/coreext/split-types.json, mapa
  `layout-maps/CORE-EXT-1.tsv`) em 16 módulos de `types/` (`types/` 7 arquivos, `types/events/` 5, `types/runtime/` 4).
  `types.ts` ficou barril de 216 linhas (re-exporta os mesmos 188 nomes + 11 re-exports de tipos de outros módulos que
  o original fazia: ExecOptions, ExecResult, BuildSystemPromptOptions, NormalizedBuildSystemPromptOptions,
  AgentToolResult, AgentToolUpdateCallback, ToolExecutionMode, AppKeybinding, KeybindingsManager,
  CacheWarmingDecisionEvent, CacheWarmingDecisionEventResult). Falta: conferir lista de nomes antes/depois, comentário
  para os `any` públicos, ler loader.ts e runner.ts.
- 2026-12-03: types.ts verificado: os 188 nomes declarados (mais os 11 re-exports) saem do barril `types.ts`; nomes antes = nomes
  depois (comm vazio). Lidos por inteiro: types.ts, loader.ts, runner.ts, isolation/*.ts, managed-timers, wrapper, views.
  Plano: runner.ts -> `runner/` (estado, contextos, vinculos de provider, rastreador de prompts de UI, atalhos/comandos) +
  `runner/dispatch/` (emit* por funcao sobre um DispatchHost); loader.ts -> `loading/` (createExtensionAPI, descoberta).
  Correcoes planejadas (teste primeiro): EXT-001 campos do host sobrescritos por options (loader), EXT-002 disposer
  antigo remove registro novo, EXT-003 falha de disposeWorker engolida (runner), EXT-004 createContext congela getModel,
  EXT-005 readdir de diretorio de extensoes engolido, EXT-006 mensagens do worker isolado sem validacao.
- 2026-12-03: runner/ criados: state, no-op-ui, context-factory, ui-prompt-tracker, registry-queries, provider-bindings; runner/dispatch/: handlers, event-types, lifecycle-events, request-events, resource-and-input-events, tool-events. Falta reescrever runner.ts como fachada.
- 2026-12-03: runner.ts reescrito como fachada de 572 linhas (estado em RunnerState + campos #; dispatch por funcoes). Corrige EXT-003 (disposeIsolatedExtensions reporta falha) e EXT-004 (contexto le getModel/getScopedModels ao vivo) no codigo; testes ainda por escrever. Proximo: loader.ts.
- 2026-12-03: loader.ts dividido: loading/extension-api.ts (434), loading/discovery.ts (97); loader.ts 557 linhas. Codigo de EXT-001 (campos do host por ultimo), EXT-002 (disposers por identidade), EXT-005 (readdir vira aviso) aplicado; testes por escrever.
- 2026-12-03: testes novos: loader-registration-hardening (EXT-001/002), runner/runner-lifecycle (EXT-003/004), discovery-warnings (EXT-005). worker-messages (EXT-006) em curso; any removidos de worker-isolation, input-event, chaining.
- 2026-12-03: fim: testes escritos, CHANGELOG, comentarios de any, relatorio completo. Nada executado (OWNER RULE).
