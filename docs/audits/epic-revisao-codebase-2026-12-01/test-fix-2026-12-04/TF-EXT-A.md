# Relatório TF-EXT-A — Correção de testes pós-merge e L-011 (2026-12-04)

- **Lane**: `TF-EXT-A`
- **Worktree**: `~/source/nycode-epic-codebase-review` (`1cc756fae60b9dc4dfad9ec020de15538cbe00d0`)
- **Escopo**:
  - `packages/coding-agent/src/extensions/{antigravity-acp,claude-commands,claude-compat,question}/**`
  - `packages/coding-agent/test/extensions/{antigravity-acp,claude-commands,claude-compat,question}/**`
  - `packages/coding-agent/test/antigravity-acp/**`
  - Item `L-011` (`docs/audits/epic-revisao-codebase-2026-12-01/erros-historico-logs-locais.md`)

## Resumo executivo

- **Casos da triagem (`epic-triage.tsv`)**: **10 / 10 corrigidos** em 7 arquivos de teste (todos observados em RED antes da correção e em GREEN após a correção, um arquivo por vez).
- **Item `L-011`**: implementado via TDD em `acp/protocol/connection.ts` e `acp/process/process.ts`, com testes determinísticos em `test/antigravity-acp/acp/protocol/connection.test.ts` (observado RED com `Error: ACP connection closed` antes da mudança de código e GREEN 29/29 depois).
- **Ripples fora da lane**: nenhum.
- **Casos não resolvidos**: nenhum.

## Inventário

| file | case | cause | fix | test vs code |
| --- | --- | --- | --- | --- |
| `packages/coding-agent/test/extensions/antigravity-acp/policy-mcp-stream-hardening.test.ts` | `does not throw RangeError on out-of-range reset timestamps in quotaExhaustion and parseUsageQuota` | Teste de EXT24 (nunca executado) usou formato sintético `· Resets Jan 1, 9999 00:00 UTC` incompatível com a gramática real do `/usage` do `agy` (`(resets Jan 1, 9999, 00:00 UTC)`), resultando em `buckets` vazio; além disso, `Date.UTC(9999, 1, 99, 99, 99)` sofria rollover silencioso para maio em `usage-quota.ts` e `quota.ts`. | Alinhado o fixture de `/usage` ao formato wire real `(resets ...)`, adicionadas asserções para `resetTime` válido vs `undefined` e `quotaExhaustion` com data inválida, e validado o round-trip dos componentes UTC (`getUTCFullYear/Month/Date/Hours/Minutes`) em `usage-quota.ts` e `quota.ts`. | `test + code` |
| `packages/coding-agent/test/extensions/antigravity-acp/policy-mcp-stream-hardening.test.ts` | `writes OAuth capture file atomically and wraps malformed redirect/callback URLs` | Teste de EXT24 leu a env var legada `PI_ANTIGRAVITY_OAUTH_CAPTURE_FILE`, renomeada por ADR-0023 para `NYCODE_ANTIGRAVITY_ACP_OAUTH_CAPTURE_FILE` em `headless-oauth.ts`. | Atualizado o teste para ler `relay.env.NYCODE_ANTIGRAVITY_ACP_OAUTH_CAPTURE_FILE`. | `test` |
| `packages/coding-agent/test/extensions/antigravity-acp/process-protocol-setup-hardening.test.ts` | `cancels the underlying reader when boundedNdjsonStream readable is cancelled or errors` | `boundedNdjsonStream` exige intencionalmente `maxFrameBytes >= 1024` (coberto em `bounded-stream.test.ts`); o teste nunca executado de EXT24 passou `maxFrameBytes: 32` com frame de 256 bytes, disparando `RangeError` síncrono. | Ajustado o teste para `maxFrameBytes: 1024` com frame excedente de `2048` bytes, exercitando o caminho real de erro de protocolo e `reader.cancel()`. | `test` |
| `packages/coding-agent/test/extensions/antigravity-acp/process-protocol-setup-hardening.test.ts` | `strips ANSI escape sequences and C1 control characters in mapSessionUpdate` | Bug real em `acp/protocol/events.ts`: `ANSI_SEQUENCE` só casava sequências 7-bit iniciadas por `ESC` (`\u001b`), deixando o corpo `32m` de CSI 8-bit C1 (`\u009b32m`) após `CONTROL_CHARS` remover apenas `\u009b`. | Estendido `ANSI_SEQUENCE` em `acp/protocol/events.ts` para casar CSI C1 (`\u009b[0-?]*[ -/]*[@-~]`), strings C1 (`[\u0090\u0098\u009d\u009e\u009f]...`) e terminador `ST` C1 (`\u009c`). | `code` |
| `packages/coding-agent/test/extensions/antigravity-acp/runtime-hardening.test.ts` | `aborts verifyApiKey immediately when signal is already aborted and forwards signal to initialize` | O mock de `initialize` retornava `authMethods: []`; `verifyApiKey("AIza...")` exige que o servidor anuncie `gemini-api-key` (`authenticateForCredential` em `bindings.ts`), lançando erro de `auth` antes de concluir. | Anunciado `{ id: "gemini-api-key", name: "Gemini API key" }` no mock de `initialize` do teste. | `test` |
| `packages/coding-agent/test/extensions/claude-commands/hardening.test.ts` | `cancels the print-mode start poll timer when agent_settled wins and unblocks on session_shutdown` | Sob `vi.useFakeTimers()`, o teste aguardava apenas um `await Promise.resolve()` antes de emitir `agent_settled`, mas `runCommand` executa dois `await`s (`expandCommand` e `applyModelOverride`) antes de registrar em `settledWaiters` e armar o `setTimeout(..., 50)`, perdendo o evento e travando no fake timer. | Sincronizados os subcasos na chamada efetiva de `sendUserMessage` e adicionada asserção explícita `expect(vi.getTimerCount()).toBe(1)` antes de `agent_settled` e `0` após. | `test` |
| `packages/coding-agent/test/extensions/claude-compat/commands/settings.test.ts` | `realOpener: storage nativo com lock; gravações concorrentes de chaves distintas se fundem` | A refatoração ADR-0038 moveu o storage interno de `SettingsManager` para campo privado `#store` (`SettingsStore`); `realOpener` em `claude-compat/commands/settings/store.ts` lia `Reflect.get(sm, "storage")`, que passou a retornar `undefined` e falhar fechada em todas as chamadas. | Importado `FileSettingsStorage` e `SettingsStorage` de `../../../../core/settings/storage/settings-storage.ts` (conforme diretiva `epic-integration` em `settings-manager.ts`) e instanciado `SettingsManager.fromStorage(storage, { projectTrusted: false })` sem `Reflect.get` nem casts. | `code` |
| `packages/coding-agent/test/extensions/claude-compat/commands/settings.test.ts` | `realOpener: só settings global (projeto não é lido), getPackages global, corrompido recusado e intacto` | Mesma causa acima (`Reflect.get(sm, "storage") === undefined` após ADR-0038). | Mesma correção em `src/extensions/claude-compat/commands/settings/store.ts`; arquivo global corrompido permanece intacto em disco e retorna erro explícito via `drainErrors()`. | `code` |
| `packages/coding-agent/test/extensions/claude-compat/lifecycle/jsonc.test.ts` | `appendToRootArray/undoEdits propriedade: preserva exatamente o texto original e acrescenta o item` | No `fast-check` v4, `fc.record(...)` gera objetos `[Object: null prototype]` por padrão, enquanto `parseJsonc` (`JSON.parse`) produz objetos com `Object.prototype`, falhando em `assert.deepEqual` estrito. | Passado `{ noNullPrototype: true }` em `fc.record(...)` no teste de propriedade. | `test` |
| `packages/coding-agent/test/extensions/claude-compat/runbooks/usage.test.ts` | `chaves de Object.prototype em comandos, ferramentas e limites não poluem nem corrompem contadores` | `MCP = /^mcp__([A-Za-z0-9_-]{1,40}?)__/` usa quantificador lazy encerrado por `__`; em `"mcp____proto____t"`, captura `"__proto"` (chave comum segura, não `"__proto__"`), enquanto as chaves de `PROTO_KEYS` alcançáveis por `MCP` são `"constructor"` e `"prototype"`. | Incluídos `"mcp__constructor__t"` e `"mcp__prototype__t"` no teste (verificando `u.mcp["(invalid)"] === 2`) e validado também `u.mcp.__proto === 1` com `Object.getPrototypeOf(u.mcp) === Object.prototype` intacto (sem alterar `usage.ts`, preservando paridade com `resources/bin/usage.mjs`). | `test` |
| `packages/coding-agent/test/antigravity-acp/acp/protocol/connection.test.ts` (`L-011`) | `surfaces process_exit with status and redacted stderrTail when stdout closes before process exit` + preservação de `auth`/`protocol` | Quando o filho ACP encerra, o EOF de `stdout` chega ao `@agentclientprotocol/sdk` antes de `child.once("exit")` liquidar `processFailure`, fazendo `withDeadline`/`withProgressWatchdog` rejeitarem com `Error("ACP connection closed")` cru (sem status nem `stderrTail`, além de acionar retry indevido por `"connection.?closed"` em `@nycode/ai`); adicionalmente, `child.once("exit")` em `process.ts` podia resolver antes do flush final de `child.stderr`. | Em `acp/process/process.ts`, aguardado `end`/`close` de `child.stderr` (limitado a 50 ms) no `exit` antes de `finish` e incluído `signalCode === null` em `alive`. Em `acp/protocol/connection.ts`, adicionado `rethrowOperationError`: apenas para `Error("ACP connection closed")` cru quando `closePromise === undefined`, aguarda `Promise.race([this.processFailure, delay(250)])` antes de cair em `classifyError(error)`, preservando integralmente erros estruturados (`auth`, `protocol`, `quota`, `timeout`, `aborted`, `model`, `invalid_input`, `spawn`). | `code + test (TDD)` |

## Evidência TDD — Item `L-011`

1. **RED**: adicionados cenários `close-stdout-then-exit-initialize`, `close-stdout-then-exit`, `auth-error-then-exit` e `protocol-error-then-exit` em `test/antigravity-acp/fixtures/fake-agent.mjs` e casos em `test/antigravity-acp/acp/protocol/connection.test.ts`. Execução isolada falhou conforme esperado:
   - `AssertionError: expected Error: ACP connection closed to be an instance of AntigravityAcpError`.
2. **GREEN**: aplicados os ajustes em `src/extensions/antigravity-acp/acp/process/process.ts` e `src/extensions/antigravity-acp/acp/protocol/connection.ts`. Execução isolada passou `29 passed (29)`, confirmando `code: "process_exit"` com código de saída e `stderrTail` redigido em `initialize`, `session/new` e `session/prompt`, além da preservação de `code: "auth"` (`-32000`) e `code: "protocol"` (`-32603`) seguidos de `exit`.

## Ripples

Nenhum ripple para fora dos diretórios desta lane.

## Não resolvido

Nenhum caso pendente.

## Diário

- `codegraph sync ~/source/nycode` executado no início da sessão.
- Leitura integral do brief `test-fix-2026-12-04.md`, `contrato-de-lane.md`, `erros-historico-logs-locais.md` (`L-011`), `02b-extensions-ext24.md`, `02b-extensions-ext25.md` e de todos os arquivos-alvo de teste e produção.
- Execução individual em RED dos 7 arquivos de teste da triagem, confirmando as 10 falhas listadas em `epic-triage.tsv`.
- Escrita dos testes de `L-011` e execução em RED de `test/antigravity-acp/acp/protocol/connection.test.ts`.
- Aplicação das correções em 6 arquivos de produção e 8 arquivos de teste/fixture; `biome check --write` limpo (0 erros, 0 avisos).
- Execução individual em GREEN dos 8 arquivos de teste (`connection.test.ts`: 29/29; `policy-mcp-stream-hardening.test.ts`: 10/10; `process-protocol-setup-hardening.test.ts`: 6/6; `runtime-hardening.test.ts`: 5/5; `claude-commands/hardening.test.ts`: 7/7; `claude-compat/commands/settings.test.ts`: 15/15; `claude-compat/lifecycle/jsonc.test.ts`: 5/5; `claude-compat/runbooks/usage.test.ts`: 14/14).
