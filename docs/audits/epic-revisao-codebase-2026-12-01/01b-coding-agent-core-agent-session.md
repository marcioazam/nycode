# 01b - coding-agent core, grupo agent-session (lane CORE-AS)

Prefixo dos achados: U01-AS. Caminhos: `packages/coding-agent/src/core/agent-session/**` e
`packages/coding-agent/test/core/agent-session/**` (`test/suite/agent-session/**` só leitura).
Regra do dono: só escrever código e testes; nada foi executado (tsc, vitest, cobertura e estrutura ficam com o orquestrador).
O único comando de verificação rodado foi `biome check --write` nos arquivos do lane: sem pendências.

## Resumo

- `agent-session.ts` tinha 6096 linhas e cerca de 130 campos `private _x` (enumeráveis em runtime). Agora tem 657 linhas
  e 3 propriedades próprias. Divisão por composição (ADR-0038) em 24 arquivos novos; maior arquivo de código do lane: 657 linhas;
  no máximo 6 arquivos de código por diretório.
- A superfície pública de `AgentSession` é a mesma (84 membros; lista abaixo, prova em teste novo).
- 4 defeitos achados e corrigidos (U01-AS-01 a 04), cada um com teste escrito antes do conserto. 2 achados não corrigidos (06, 07).
- Tipo-checagem, testes e estrutura **não foram executados** (regra do dono): ver "Riscos".

## Inventário (antes -> depois)

| Arquivo | Antes | Depois | Lido |
|---|---|---|---|
| `agent-session.ts` | 6096 | 657 (fachada) | inteiro |
| `agent-session-runtime.ts` | 540 | 555 | inteiro |
| `agent-session-services.ts` | 243 | 243 | inteiro |
| `sdk.ts` | 588 | 589 | inteiro |
| `hide-denied-tools.ts` | 12 | 12 | inteiro |
| `turn/{ephemeral-turn,model-fallback,nested-tool-calls,turn-guards}.ts` | 70/257/322/91 | iguais | inteiros |
| `agent-session-types.ts` (novo) | - | 210 | - |
| `state/{session-state 346, session-lifecycle 84}.ts` (novos) | - | 430 | - |
| `compaction/{context-economy 332, summarization 370, manual-compaction 237, auto-compaction 481}.ts` (novos) | - | 1420 | - |
| `events/{event-dispatch 392, boundaries 175, transcript-sync 100}.ts` (novos) | - | 667 | - |
| `tools/{tool-call-hooks 199, tool-registry 368}.ts` (novos) | - | 567 | - |
| `extensions/extension-host.ts` (novo) | - | 435 | - |
| `prompting/{prompt-loadout 140, agent-hooks 154, prompt-input 556, skill-block 41}.ts` (novos) | - | 891 | - |
| `run/{run-lifecycle 304, recovery 241}.ts` (novos) | - | 545 | - |
| `models/model-selection.ts` (novo) | - | 426 | - |
| `user-actions/{user-bash 129, tree-navigation 264, session-reporting 274}.ts` (novos) | - | 667 | - |
| `turn/signed-reasoning.ts` (novo) | - | 28 | - |
| `test/core/agent-session/**` | 36 testes, todos < 800 | 36 + 4 novos | consultados por seams; só 1 import mudou |

Arquivos de código por diretório (teto 7): `.` 6, `compaction` 4, `events` 3, `extensions` 1, `models` 1, `prompting` 4,
`run` 2, `state` 2, `tools` 2, `turn` 5, `user-actions` 3. Testes: raiz 7, `runtime` 6, `compaction` 6, `lifecycle` 2 (novo).

## Decomposição (ADR-0038, composição)

Problema: a classe tinha ~130 campos `private _x` e 170 métodos num só arquivo.
Exemplo: `session._compactionAbortController` era um campo da instância que qualquer cast alcançava.
Solução: `AgentSession` guarda um único campo `readonly #s: SessionState` (estado mutável interno, não exportado) e delega a
20 classes colaboradoras internas, uma por responsabilidade, construídas com o `SessionState`. Nada disso é novo na API pública.

- Chamadas a membros públicos vindas de dentro passam pelo objeto da sessão (`this.#s.session.compact()`), para que
  `vi.spyOn(session, "compact")` continue valendo.
- Seams que testes espionam ou substituem (`_runAutoCompaction`, `_checkCompaction`, `_emitExtensionEvent`; este último é
  substituído em `retry.test.ts`) passam por `s.seams`, fechamentos criados no construtor da fachada.
- 13 nomes privados que código de fora alcança por cast ficam como membros de protótipo (método fino ou get/set, `private`,
  com `biome-ignore noUnusedPrivateClassMembers`): `_checkCompaction`, `_compactBeforeNextAssistantResponse`, `_emitAgentSettled`,
  `_emitExtensionEvent`, `_emitQueueUpdate`, `_extensionRunner`, `_followUpMessages`, `_steeringMessages` (estes dois:
  `modes/interactive/send-now/queues.ts` faz splice), `_handleAgentEvent`, `_idleCompaction`, `_precompute`,
  `_rebuildSystemPrompt`, `_runAutoCompaction`. Não são propriedades próprias.
- A movimentação foi mecânica (scripts em `/tmp/as`, fora do repositório): cada membro foi inteiro para o destino e `this.x`
  foi reescrito por tabela. Um comentário de documentação (prompt forçado) estava em cima do método errado; agora está em
  `installAgentForcedPromptProjection`.
- Reexports mantidos na fachada com `// epic-integration`: `AgentSessionConfig`, `AgentSessionEvent`,
  `AgentSessionEventListener`, `ExtensionBindings`, `ModelCycleResult`, `ModelMutationOptions`, `PromptDisposition`,
  `PromptOptions`, `QueuedInputDisposition`, `SessionStats` (agora em `agent-session-types.ts`), `ParsedSkillBlock` e
  `parseSkillBlock` (agora em `prompting/skill-block.ts`). `markRuntimeStreamFunction` e `isInvalidSignedReasoningText`
  não tinham importador fora do lane: `sdk.ts` e um teste meu importam do novo caminho, sem reexport.

### Membros públicos de `AgentSession`, antes e depois (iguais)

Campos `readonly`: `agent`, `sessionManager`, `settingsManager`. Protótipo (82 nomes): `abort, abortBash, abortBranchSummary,
abortCompaction, abortRetry, autoCompactionEnabled, autoRetryEnabled, bindExtensions, cacheWarmingStatus, clearQueue, compact,
compactUpTo, completeSideQuestion, createReplacedSessionContext, cycleModel, cycleThinkingLevel, dispose, executeBash,
exportToHtml, exportToJsonl, extensionRunner, followUp, followUpMode, gateUserBashCall, getActiveToolNames, getAllTools,
getAvailableThinkingLevels, getCallableToolNames, getContextUsage, getContextUsageBreakdown, getFollowUpMessages,
getLastAssistantText, getSessionStats, getSteeringMessages, getToolDefinition, getUserMessagesForForking, hasExtensionHandlers,
hasPendingBashMessages, isBashRunning, isCompacting, isIdle, isRetrying, isStreaming, messages, model, modelRuntime,
navigateTree, pendingMessageCount, prompt, promptTemplates, recordBashResult, refreshContext, reload, resourceLoader,
retryAttempt, routedModel, scopedModels, sendCustomMessage, sendUserMessage, sessionFile, sessionId, sessionName,
setActiveToolsByName, setAutoCompactionEnabled, setAutoRetryEnabled, setCacheWarmingMode, setFollowUpMode, setModel,
setScopedModels, setSessionName, setSteeringMode, setThinkingLevel, state, steer, steeringMode, subscribe,
summarizeForBugReport, supportsThinking, systemPrompt, thinkingLevel, waitForIdle`.

Conferido por script contra a lista original (faltando 0, a mais 0). Prova em teste:
`test/core/agent-session/lifecycle/session-encapsulation.test.ts` (chaves próprias = as 3 públicas; nomes do protótipo =
lista pública mais os internos), no modelo de `packages/chord/test/host/object/encapsulation.test.ts`.

## Achados

| Id | Sev. | Onde | Achado | Estado |
|---|---|---|---|---|
| U01-AS-01 | média | `compaction/manual-compaction.ts` (antes `_runManualCompaction`) | Duas `compact()` sobrepostas: a segunda chama `abort()` e aborta a primeira; quando a primeira termina tarde (depois de `session_compact_failed`), o `finally` zerava o campo do controller incondicionalmente e apagava o da segunda. Efeito: `isCompacting` falso com a compactação rodando e `abortCompaction()` sem efeito. O caminho automático já comparava a identidade. | corrigido: controller local e `clearManualCompactionState(controller)` só limpa se o campo ainda for esse controller |
| U01-AS-02 | baixa | `user-actions/tree-navigation.ts` (`navigateTree`) | `this.model!` lido depois do `await` do hook `session_before_tree`: um hook que limpa o modelo dava TypeError em vez do erro de domínio. | corrigido: guarda `summaryModel` lança "No model available for summarization"; um `!` a menos |
| U01-AS-03 | média | `agent-session-runtime.ts` (switch, new, fork, import) | O `SessionManager` preparado para a troca (um alvo aberto já tem o lock de escrita) nunca era liberado quando `createRuntime` falhava depois do desmonte da sessão antiga. | corrigido: `createReplacement` privado envolve `createRuntime` nos 6 pontos e chama `sessionManager.dispose()` na falha |
| U01-AS-04 | média | `state/session-lifecycle.ts` e `extensions/extension-host.ts` | `void runtime.dispose()` e `void previousSandbox.dispose()`: `SandboxRuntime.dispose()` aguarda `proxy.close()`, que pode rejeitar; sem `.catch` vira `unhandledRejection` e o Node encerra o processo no teardown ou no `reload`. | corrigido: `.catch(() => {})` com comentário (best effort; o hook de saída do runtime remove os diretórios) |
| U01-AS-05 | baixa | `agent-session-types.ts` | Comentário de seção duplicado e documentação do prompt forçado no método errado. | corrigido (documentação) |
| U01-AS-06 | baixa | `extensions/extension-host.ts` `reload()` | `oldRunner.invalidate()` roda antes de `settingsManager.reload()` e `resourceLoader.reload()`. Se um lançar, a sessão fica com o runner antigo invalidado e sem substituto. | **não corrigido**: decisão em aberto (abaixo) |
| U01-AS-07 | baixa | `sdk.ts` `nycodeSameContextMessage(a: any, b: any)` | `any` onde o contrato proíbe; tipar exige tsc. | **não corrigido** (não verificável sem rodar o tsc) |

Falsificados:

- `void extensionRunner.emit(...)` em `setThinkingLevel` e `setSessionName`: `ExtensionRunner.emit` captura o erro de cada handler; não rejeita.
- `prompt()` não conferir o controller de compactação automática: ela roda dentro de uma execução ativa, logo `isStreaming` já bloqueia.
- `sdk.ts`, `agent-session-services.ts`, `hide-denied-tools.ts`, `turn/*`: lidos inteiros; nenhum defeito de cancelamento,
  ordem de eventos, persistência ou erro além do U01-AS-07. Observação sem teste: `NestedToolCallRunner.execute` aguarda a
  fila exclusiva sem olhar o `signal` do chamador (documentado no cabeçalho).

Decisão aberta de U01-AS-06 (duas leituras, cada uma muda os eventos `session_shutdown`/`session_start` de `reload`):
(a) reconstruir o runner com os recursos antigos se o `reload()` de settings ou de recursos falhar; (b) adiar o
`invalidate()` e o shutdown até os dois `reload()` terminarem.

### Achados herdados (`docs/audits/plano-remediacao-2026-11-27.md`)

Linha 360 (preflight do prompt fora de `isStreaming`): coberto por `concurrent-prompt-guard.test.ts`. `S01R0-002` (substituições
concorrentes) e `S01R0-003` (import falho deixa arquivo): cobertos por `runtime/hardening.test.ts`, que estendi com U01-AS-03.
A divisão não alterou esses comportamentos.

## TDD

Testes escritos antes do conserto. A execução (e o vermelho observado sem o conserto) fica com o orquestrador (regra do dono).

| Id | Teste | Falha esperada sem o conserto |
|---|---|---|
| U01-AS-01 | `test/core/agent-session/compaction/overlapping-manual-compaction.test.ts` "keeps the second compaction cancellable after the first one finishes late" | Depois que a primeira termina, `session.isCompacting` é `false` (esperado `true`) e `abortCompaction()` não cancela a segunda. |
| U01-AS-02 | `test/core/agent-session/runtime/branch-summary-model-cleared.test.ts` | Rejeita com `TypeError`, não com "No model available for summarization". |
| U01-AS-03 | `test/core/agent-session/runtime/hardening.test.ts` "disposes the replacement session manager when the runtime factory fails (U01-AS-03)" | `dispose` do gerenciador de sessão chamado 0 vezes (esperado 1). |
| U01-AS-04 | `test/core/agent-session/lifecycle/teardown-rejections.test.ts` (dois casos: `dispose()` e `reload()`) | `unhandledRejection` com "proxy close failed" recebido (lista não vazia). |
| encapsulamento | `test/core/agent-session/lifecycle/session-encapsulation.test.ts` | Caracterização da divisão: antes dela as chaves próprias eram ~130. |

Flags estritas (ADR-0037):

- `SessionState` (interno): campos opcionais `x?: T | undefined`, pois todo leitor trata `undefined` como ausente; funções entre
  parênteses: `(() => void) | undefined`.
- `AgentSessionConfig`, `ExtensionBindings`, `PromptOptions`, `ModelMutationOptions`, `ModelCycleResult`, `SessionStats`: movidos
  sem alterar a forma (`x?: T`), por serem contratos públicos.
- Nenhum `as`, `!`, `any` ou `@ts-ignore` novo; um `!` removido (U01-AS-02).

## Ripples (fora do lane; nada editado lá)

Importadores que ainda usam os reexports (passam ao novo caminho na integração e então os reexports caem):

| Importador | Símbolo | Novo caminho |
|---|---|---|
| `src/index.ts`, `src/core/index.ts` | tipos de `agent-session-types.ts`, `ParsedSkillBlock`, `parseSkillBlock` | `core/agent-session/agent-session-types.ts`, `core/agent-session/prompting/skill-block.ts` |
| `src/modes/interactive/mode-actions/chat.ts` | `parseSkillBlock` | `core/agent-session/prompting/skill-block.ts` |
| demais `src/modes/**`, `test/**` (`rg 'agent-session/agent-session\.ts'`) | tipos acima | `agent-session-types.ts` |

Fragmentos que nomeiam o arquivo antigo:

| Caminho | Atual | Novo | Motivo |
|---|---|---|---|
| `scripts/fork/seams.txt` K8 | `packages/coding-agent/src/core/agent-session/agent-session.ts` | `packages/coding-agent/src/core/agent-session/tools/tool-call-hooks.ts packages/coding-agent/src/core/agent-session/extensions/extension-host.ts` | marcadores `nycode: K8` |
| `scripts/fork/seams.txt` K9 | `packages/coding-agent/src/core/agent-session/agent-session.ts` | `packages/coding-agent/src/core/agent-session/events/event-dispatch.ts` | marcador `nycode: K9` |
| `scripts/fork/seams.txt` K11 | `packages/coding-agent/src/core/agent-session/agent-session.ts` | `packages/coding-agent/src/core/agent-session/tools/tool-call-hooks.ts` | marcador `nycode: K11` |
| `apps/p2/plugins/prompt/templates.ts:3` | `core/agent-session/agent-session.ts` (`_expandSkillCommand`, `parseSkillBlock`) | `core/agent-session/prompting/prompt-input.ts` e `prompting/skill-block.ts` | comentário |
| `scripts/ci/lint/structure-upstream.txt` | exceção do arquivo antigo, se existir (ver `01a`) | remover | o arquivo agora tem 657 linhas |

Linhas de CHANGELOG de `packages/coding-agent` (`## [Unreleased]`, `### Fixed`; ninguém é dono do arquivo nesta fase):

- Fixed a manual compaction that finished late clearing the abort controller of the compaction that replaced it, which made `isCompacting` false and `abortCompaction()` a no-op.
- Fixed a failed session replacement (`/new`, `/resume`, `/fork`, import) leaving the replacement session file locked.
- Fixed a sandbox that fails to close during session teardown or reload ending the process with an unhandled rejection.

## O que não foi feito

- Nada executado (tsc, vitest, cobertura, `structure.py`): regra do dono.
- U01-AS-06 e U01-AS-07 (acima).
- Os 13 membros de transição `_x` ficam na fachada até os testes e `send-now/queues.ts` terem caminho público.
- Reexports `// epic-integration` ficam até os importadores mudarem.

## Candidatos a teste de propriedade

- `getNextCycleIndex(index, length, dir)`: avançar `length` vezes volta ao início; resultado em `[0, length)` ou `undefined`.
- Guarda de laço de ferramentas (`turn/turn-guards.ts`): permutar a ordem das chaves dos argumentos não muda a identidade da chamada.
- `NestedCallRecorder` (`turn/nested-tool-calls.ts`): nunca excede os limites de chamadas e de bytes, para qualquer sequência.

## Riscos

1. Tipo-checagem não executada: possíveis resíduos de flags estritas em `SessionState` e de estreitamento de `this.#s.x`.
2. Teste que substitui um método privado fora dos 13 mantidos quebraria; a varredura `rg` em `packages`, `apps` e `scripts` não achou nenhum.
3. O teste de U01-AS-04 mocka `SandboxRuntime.prototype.dispose`; se o teardown passar a descartar de outro ponto, precisa de revisão.

## Diário

- 2026-12-03 contrato, brief e ADR-0037/0024 lidos; `agent-session.ts` lido inteiro (6096 linhas).
- 2026-12-03 seams privados usados de fora levantados por `rg` (13 nomes, lista acima).
- 2026-12-03 plano de composição escrito; scripts em `/tmp/as` geraram 20 colaboradores, `SessionState`, tipos, `skill-block`,
  `signed-reasoning` e a fachada.
- 2026-12-03 arquivos copiados ao repositório; `biome check --write` limpo; reexports sem uso removidos; `sdk.ts` e um teste ajustados.
- 2026-12-03 U01-AS-01 e 02 (teste, conserto); resto de `agent-session-runtime`, `services`, `sdk`, `turn/*` lido.
- 2026-12-03 U01-AS-03 e 04 (teste, conserto); teste de encapsulamento; relatório final.
