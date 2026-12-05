# Relatório de Correção de Testes — Lane TF-EXT-B (2026-12-04)

- **Worktree**: `~/source/nycode-epic-codebase-review` (`epic/codebase-review-2026-12-01`, base `1cc756fae`)
- **Status**: Concluído (todos os casos de `epic-triage.tsv` da lane + `H-043` e `H-044` de `erros-historico.md` corrigidos e verificados verdes)

## Escopo e Caminhos Próprios

- `packages/coding-agent/src/extensions/{codemode,mcp,monitor,subagent,ui}/**`
- `packages/coding-agent/test/extensions/{codemode,mcp,monitor,subagent,ui}/**`

## Inventário

| Arquivo | Caso | Causa | Correção | Teste vs Código |
| --- | --- | --- | --- | --- |
| `test/extensions/codemode/execute-hardening.test.ts` | `marks a models.classify call that resolves undefined as isError: true without TypeError` | No sandbox QuickJS worker (`@nycode/codemode`), os métodos globais `models.*` retornam `Promise`s; o teste novo da lane EXT30 chamou `models.getModelOfType("classifier", "mock", "clf")` sem `await`, passando o handle da `Promise` em vez do descritor `{ provider, id }` para `models.classify(...)`. | Adicionado `await` antes de `models.getModelOfType(...)` no script avaliado pelo sandbox (`execute-hardening.test.ts:108`), mantendo intacta a asserção sobre `isError: true` e `UndefinedClassificationResult`. | `test` |
| `test/extensions/mcp/mcp-extension/session-hardening.test.ts` | `sanitizes terminal escape sequences from server names and connection errors in UI notifications` | `ensureDiscoveryActive` emite primeiro a notificação informativa síncrona (`"MCP tools are only reachable..."`) antes do agendamento assíncrono (`setImmediate` + `reportProblems`); o teste novo da lane EXT30 aguardava `notifications.length > 0` e lia `notifications[0]`, capturando o aviso inicial em vez do relatório de problemas. Além disso, o formato real de `reportProblems` é `<nome>: failed: <erro>`. | Ajustado `vi.waitFor` para aguardar a notificação `"MCP servers need attention:"`, verificando `evil: failed: boom red`, `badconfig`, ausência de payloads OSC/CSI/C1 (`[\u001b\u0007\u009d\u009c]`) e ausência de `pwn`/`spoof`. | `test` |
| `test/extensions/monitor/background.test.ts` | `stops invoking flood-stopped callback and refuses subsequent admits once flood triggers` | Em `events.ts:64`, quando o balde de tokens reabastece até a capacidade cheia (`tokens === capacity`), `suppressedSince` é zerado porque a rajada cessou. O teste da lane EXT38 configurou `capacity: 1` com avanços de `1000 ms` (`refillPerSec: 1`), de modo que cada reabastecimento atingia `tokens === capacity` e reiniciava a janela de supressão antes de `suppressionLimitMs = 2_000`. | Ajustado o cenário para `capacity: 2` com consumos após `1_000 ms` e `2_500 ms` (mantendo `tokens = 1 < capacity` continuamente acima de `2_000 ms`), preservando todas as asserções sobre disparo único de `stop()` e recusa pós-flood em `offer()`/`admit()`. | `test` |
| `test/extensions/subagent/delegation-e2e.test.ts` | `fails the run when the child stops without calling structured_output` (timeout 60 s) | Dupla causa no código: (1) `getNycodeInvocation` (`subagent/core/run.ts`) invocava `node src/cli.ts` sem `--import .../experimental/source-resolver.ts`, fazendo o processo filho falhar no boot com `ERR_MODULE_NOT_FOUND` (`@nycode/ai/utils/sse`) quando `packages/ai/dist/` estava defasado em relação ao código-fonte; (2) `NON_RETRYABLE` (`subagent/respawn/index.ts`) não classificava erros de carga de módulo do Node como determinísticos, aplicando backoff de `20 s + 60 s` até estourar o timeout de `60 s`. | (1) `getNycodeInvocation` (`subagent/core/run.ts:90-93`) injeta `--import <pathToFileURL(source-resolver.ts).href>` quando `currentScript` é `.ts` e `experimental/source-resolver.ts` existe ao lado; (2) `NON_RETRYABLE` (`subagent/respawn/index.ts:34-35`) inclui `ERR_MODULE_NOT_FOUND`, `ERR_PACKAGE_PATH_NOT_EXPORTED` e `ERR_INVALID_MODULE_SPECIFIER`, coberto em `test/extensions/subagent/nesting/respawn.test.ts`. | `code` |
| `test/extensions/subagent/delegation-e2e.test.ts` | `forkContext hands the child the parent turns on the parent model` (timeout 60 s) | Mesma causa raiz acima: o filho `forkContext` falhava no boot sem `source-resolver.ts` e entrava em loop de respawn de `20 s + 60 s`. | Mesma correção em `subagent/core/run.ts` e `subagent/respawn/index.ts` (tempo total dos 2 casos caiu de `> 60 s` para `2.56 s` de execução de teste). | `code` |
| `test/extensions/ui/side-question/btw.test.ts` | `sanitizes terminal escape sequences in provider error messages before rendering` (`\u0007`) | O erro do provedor já era sanitizado por `sanitizeInline`, mas `BtwOverlay` renderiza um `Input` focado do `@nycode/tui` que emite internamente os marcadores APC de cursor falso `\x1b_nycode:fc\x07` e `\x1b_nycode:/fc\x07` (removidos pelo `TUI` apenas no flush final do terminal), acionando `not.toContain("\x07")` sobre o frame cru. | Verificada diretamente a linha `/btw falhou:` (contendo `boomend` e nenhum `\x1b]52`, `\x1b[2J` ou `\x07`) e removidos exclusivamente os marcadores internos exatos `\x1b_nycode:fc\x07`/`\x1b_nycode:/fc\x07` antes da asserção sobre o quadro completo. | `test` |
| `erros-historico.md` H-043 (`subagent/render/render.ts`, `subagent/transcript/{format,call,index}.ts`) | Sequências de controle de terminal (OSC 52, CSI, C0/C1/DEL, quebras forjadas) em nomes de agentes, modelos, argumentos de ferramentas e textos de erro | `render/render.ts` (`formatToolCall`, `formatUsageStats`, `buildCappedRunSummary`), `transcript/format.ts` (`taskTitle`, `previewLine`, `toolParts`, `toolLine`, `formatToolCall`), `transcript/call.ts` (`renderSubagentCall`) e `transcript/index.ts` (fallback de `renderSubagentResult`) interpolavam `model`, `agent`, `toolName`, argumentos (`path`, `command`, `pattern`, `JSON.stringify(args)`) e `result.content` sem sanitização antes de estilizar no TUI. | Aplicados `sanitizeInline` e `sanitizeMultiline` de `src/core/tools/renderers/format.ts` (conforme ripple de `01b-coding-agent-core-tools.md`) em todos os pontos de formatação/renderização, preservando o corte da primeira linha de comandos `bash` multi-linha antes do achatamento inline. | `code` + `test` (TDD) |
| `erros-historico.md` H-044 (`subagent/fleet/{background,types}.ts`, `subagent/core/modes.ts`, `subagent/registry/registry-text.ts`, `subagent/index.ts`) | `resumeBackgroundRun` reutilizava `run.spawn.args` e `run.spawn.env` integralmente, ignorando `model`/`effort` novos e política de roteamento vigente | (1) `subagent/index.ts` despachava `backgroundRegistryResult` antes de `setRoutingSession(...)` e não repassava `params` (`SpawnRequest`), agente descoberto, `availableModels` nem `skillRoots` para `resumeResultText` (nem inicializava `setRoutingSession` em `session_start` para retomadas via painel); (2) `BackgroundSpawn` não guardava `agentConfig`/`baseEnv`/`launcher`/`memorySection`/`skillRoots`/`availableModels` pré-roteamento e `resumeBackgroundRun` não reexecutava `resolveSpawn(...)` nem reconstruía `--model`/`--thinking`/`--no-skills` e env de roteamento. | `runBackgroundMode` persiste o contexto base em `BackgroundSpawn`; `subagent/index.ts` sincroniza `setRoutingSession` em `session_start` e antes de `params.resume` (respeitando aprovação de projeto para agentes `source === "project"`); `resumeBackgroundRun` aceita `options?: ResumeBackgroundOptions`, reexecuta `resolveSpawn`, atualiza `--model`/`--thinking`, `--system-prompt`, env de roteamento e `RunRecord` da fleet, e `resumeResultText` inclui a linha `route: ...`. | `code` + `test` (TDD) |

## Evidência TDD (Test-First: H-043 e H-044)

### H-043 — Sanitização de sequências de controle em `subagent/render` e `subagent/transcript`

- **RED** (`test/extensions/subagent/transcript/sanitize.test.ts` antes da implementação):
  - `FAIL test/extensions/subagent/transcript/sanitize.test.ts > H-043: render/render.ts strips terminal control sequences from model, tool names, args, and capped summaries`
  - `AssertionError: formatUsageStats: control byte in "1 turn ↑10 ↓5 $0.0100 claude\u001b]52;c;QQ==\u0007\u001b[2J-sonnet"` (`sanitize.test.ts:159`)
  - `FAIL test/extensions/subagent/transcript/sanitize.test.ts > H-043: transcript/{format,call,index}.ts strip terminal control sequences from call headers, tool previews, and fallback results`
  - `AssertionError: taskTitle/previewLine: control byte in "Inspect \u001b]52;c;QQ==\u0007\u001b[2Jthe repo"` (`sanitize.test.ts:191`)
- **GREEN** (após implementação):
  - `test/extensions/subagent/transcript/sanitize.test.ts`: `5 passed (5)` (`621ms`)
  - `test/extensions/subagent/transcript/render.test.ts`: `23 passed (23)` (`2.12s`)

### H-044 — Retomada em background respeita novo `model`/`effort` e política de roteamento vigente

- **RED** (antes da implementação):
  1. `test/extensions/subagent/routing/integration.test.ts`:
     - `FAIL test/extensions/subagent/routing/integration.test.ts > H-044: retomar execução em background aplica novo model e revalida a política de roteamento vigente mantendo a sessão`
     - `AssertionError: The input did not match the regular expression /Resumed background run[\s\S]*route: a\/opus · high \(orchestrator: as requested\)/. Input: 'Resumed background run bg-8f912141 with the follow-up task; a notification will arrive on completion.'` (`integration.test.ts:318`)
  2. `test/extensions/subagent/fleet/background-hardening.test.ts`:
     - `FAIL test/extensions/subagent/fleet/background-hardening.test.ts > updates --model, clears stale routing env, and records new runtime on direct resumeBackgroundRun (H-044)`
     - `AssertionError: expected 'anthropic3/old:low' to be 'anthropic/claude-opus-5-5:high'` (`background-hardening.test.ts:301`)
- **GREEN** (após implementação):
  - `test/extensions/subagent/routing/integration.test.ts`: `14 passed (14)` (`3.03s`)
  - `test/extensions/subagent/fleet/background-hardening.test.ts`: `5 passed (5)` (`2.75s`)
  - `test/extensions/subagent/fleet/fleet-spawn.test.ts`: `20 passed (20)` (`6.64s`)
  - `test/extensions/subagent/todo-sync/index.test.ts`: `2 passed (2)` (`2.71s`)

## Verificação Estática e de Testes Executada

- Execuções unitárias individuais via `clean-env.sh` + `vitest --run`:
  - `test/extensions/codemode/execute-hardening.test.ts`: `6 passed (6)`
  - `test/extensions/mcp/mcp-extension/session-hardening.test.ts`: `4 passed (4)`
  - `test/extensions/monitor/background.test.ts`: `16 passed (16)`
  - `test/extensions/ui/side-question/btw.test.ts`: `19 passed (19)`
  - `test/extensions/subagent/delegation-e2e.test.ts`: `2 passed (2)`
  - `test/extensions/subagent/nesting/respawn.test.ts`: `9 passed (9)`
  - `test/extensions/subagent/transcript/sanitize.test.ts`: `5 passed (5)`
  - `test/extensions/subagent/transcript/render.test.ts`: `23 passed (23)`
  - `test/extensions/subagent/routing/integration.test.ts`: `14 passed (14)`
  - `test/extensions/subagent/fleet/background-hardening.test.ts`: `5 passed (5)`
  - `test/extensions/subagent/fleet/fleet-spawn.test.ts`: `20 passed (20)`
  - `test/extensions/subagent/todo-sync/index.test.ts`: `2 passed (2)`
- Portões estáticos verificados:
  - `./node_modules/.bin/biome check --write` nos 19 arquivos tocados: 0 erros/avisos
  - Tetos de estrutura (`<= 800` linhas por arquivo e `<= 7` arquivos de código por diretório): todos respeitados (`modes.ts` 796, `run.ts` 797, `index.ts` 798, `background.ts` 771, `types.ts` 228)
  - `scripts/check-ts-relative-imports.mjs`, `scripts/check-empty-catch.mjs`, `scripts/check-entry-graphs.mjs`: aprovados
  - `scripts/ci/lint/boundaries/layer_boundaries.py`: `2457 files checked, 0 violation(s)`
  - `scripts/ci/lint/criterio2/criterio2.py`: `OK`
  - Varredura ADR-0037 nas linhas adicionadas (`any`, `as`, `!`, `import()`, `@ts-ignore`, `@ts-expect-error`, `.skip`, `.only`): 0 ocorrências

## Ripples

Nenhum ripple obrigatório fora dos caminhos próprios da lane.

- Observação informativa para o orquestrador: `packages/ai/dist/` no worktree estava anterior à extração de `@nycode/ai/utils/sse` em `packages/ai/src/utils/stream/sse.ts`; com o `--import .../experimental/source-resolver.ts` adicionado em `getNycodeInvocation`, filhos spawned a partir de `src/cli.ts` resolvem `@nycode/*` direto de `src/` sem depender de `dist/`, e o `npm run build` final do orquestrador atualizará `dist/` para consumidores empacotados.

## Não resolvido

Nenhum.

## Diário

- Leitura integral do contrato `test-fix-2026-12-04.md`, `AGENTS.md`, `contrato-de-lane.md`, `epic-triage.tsv`, `02b-extensions-ext30.md`, `02b-extensions-ext38.md`, `01b-coding-agent-core-tools.md` e entradas H-043/H-044 em `erros-historico.md` e `progresso.md`.
- Criação inicial deste relatório e reprodução individual das falhas dos 5 arquivos de `epic-triage.tsv`.
- Correção e verificação verde dos 4 casos de teste novos nunca rodados (`codemode/execute-hardening.test.ts`, `mcp/mcp-extension/session-hardening.test.ts`, `monitor/background.test.ts`, `ui/side-question/btw.test.ts`).
- Diagnóstico da causa dupla do timeout de 60 s em `subagent/delegation-e2e.test.ts` (`source-resolver.ts` ausente no spawn de `src/cli.ts` + códigos `ERR_MODULE_NOT_FOUND` fora de `NON_RETRYABLE`), correção em `subagent/core/run.ts` e `subagent/respawn/index.ts` e verificação verde em `delegation-e2e.test.ts` e `nesting/respawn.test.ts`.
- Execução TDD completa (RED -> GREEN) de H-043 em `subagent/render/render.ts` e `subagent/transcript/{format,call,index}.ts` com testes em `subagent/transcript/sanitize.test.ts`.
- Execução TDD completa (RED -> GREEN) de H-044 em `subagent/fleet/{types,background}.ts`, `subagent/core/modes.ts`, `subagent/registry/registry-text.ts` e `subagent/index.ts` com testes em `subagent/routing/integration.test.ts` e `subagent/fleet/background-hardening.test.ts`.
- Formatação Biome e validação de limites estruturais, imports relativos, `empty-catch`, `entry-graphs`, fronteiras de camadas e tipagem estrita ADR-0037.
