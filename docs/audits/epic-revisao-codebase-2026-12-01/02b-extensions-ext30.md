# Relatorio de revisao — EXT30 (`extensions/mcp/**`, `extensions/monitor/**`)

Lane: `EXT30` | Prefixo: `U02-EXT30` | Worktree: `~/source/nycode-epic-codebase-review`

## Inventario

Todos os 47 arquivos originais da lane foram lidos na integra (45 arquivos de codigo + `conformance/README.md` + `conformance/baseline.json`). A divisao de `src/extensions/mcp/index.ts` criou 5 modulos em `src/extensions/mcp/session/` e 5 arquivos de testes de regressao/propriedade, totalizando 57 arquivos (55 de codigo + 2 de dados/doc). Nenhum arquivo de codigo excede 800 linhas e nenhum diretorio excede 7 arquivos diretos de codigo.

| Arquivo | Linhas (antes -> depois) | Lido | Achados |
| --- | ---: | --- | --- |
| `packages/coding-agent/src/extensions/mcp/cli/cli.lazy.ts` | 2 -> 2 | sim | - |
| `packages/coding-agent/src/extensions/mcp/cli/cli.ts` | 760 -> 782 | sim | U02-EXT30-010, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/cli/serve.ts` | 257 -> 265 | sim | U02-EXT30-010, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/config.ts` | 473 -> 470 | sim | U02-EXT30-005, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/features/elicitation.ts` | 154 -> 174 | sim | U02-EXT30-007, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/features/prompts.ts` | 165 -> 211 | sim | U02-EXT30-008, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/features/tasks.ts` | 301 -> 330 | sim | U02-EXT30-009, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/index.ts` | 1563 -> 430 | sim | U02-EXT30-012, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/log.ts` | 85 -> 95 | sim | U02-EXT30-004, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/oauth/oauth.ts` | 258 -> 260 | sim | U02-EXT30-005, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/policy.ts` | 174 -> 189 | sim | U02-EXT30-003 |
| `packages/coding-agent/src/extensions/mcp/resources.ts` | 350 -> 366 | sim | S02R1-3 (corrigido), U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/runtime/redact.ts` | 45 -> 45 | sim | - |
| `packages/coding-agent/src/extensions/mcp/runtime/runtime.lazy.ts` | 2 -> 2 | sim | - |
| `packages/coding-agent/src/extensions/mcp/runtime/runtime.ts` | 793 -> 786 | sim | U02-EXT30-011, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/runtime/session-errors.ts` | 54 -> 70 | sim | U02-EXT30-011, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/runtime/stateless.ts` | 74 -> 74 | sim | - |
| `packages/coding-agent/src/extensions/mcp/runtime/tool-canonical.ts` | 24 -> 24 | sim | - |
| `packages/coding-agent/src/extensions/mcp/runtime/tool-pins.ts` | 79 -> 79 | sim | - |
| `packages/coding-agent/src/extensions/mcp/session/commands.ts` | (novo) 236 | sim | U02-EXT30-012 |
| `packages/coding-agent/src/extensions/mcp/session/connections.ts` | (novo) 394 | sim | U02-EXT30-012 |
| `packages/coding-agent/src/extensions/mcp/session/manager-ui.ts` | (novo) 297 | sim | U02-EXT30-012 |
| `packages/coding-agent/src/extensions/mcp/session/state.ts` | (novo) 218 | sim | U02-EXT30-012 |
| `packages/coding-agent/src/extensions/mcp/session/tool-registry.ts` | (novo) 296 | sim | S02G3R1-001 (corrigido), U02-EXT30-012 |
| `packages/coding-agent/src/extensions/mcp/tools.ts` | 375 -> 373 | sim | U02-EXT30-006, U02-EXT30-013 |
| `packages/coding-agent/src/extensions/mcp/ui.ts` | 274 -> 274 | sim | S02R2-10 (corrigido) |
| `packages/coding-agent/src/extensions/monitor/events.ts` | 154 -> 160 | sim | U02-EXT30-001 |
| `packages/coding-agent/src/extensions/monitor/index.ts` | 214 -> 238 | sim | U02-EXT30-002, U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/always-load-meta.test.ts` | 83 -> 83 | sim | - |
| `packages/coding-agent/test/extensions/mcp/auto-codemode-env.test.ts` | 84 -> 84 | sim | - |
| `packages/coding-agent/test/extensions/mcp/cli/cli-hardening.test.ts` | (novo) 68 | sim | U02-EXT30-005, U02-EXT30-010 |
| `packages/coding-agent/test/extensions/mcp/cli/cli-subcommands.test.ts` | 149 -> 150 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/cli/mcp-command.test.ts` | 294 -> 294 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/conformance/README.md` | 47 -> 47 | sim | - |
| `packages/coding-agent/test/extensions/mcp/conformance/baseline.json` | 928 -> 928 | sim | - |
| `packages/coding-agent/test/extensions/mcp/conformance/client.ts` | 232 -> 229 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/conformance/run.ts` | 365 -> 369 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/mcp-extension/canonical-tool-ordering.test.ts` | 115 -> 115 | sim | - |
| `packages/coding-agent/test/extensions/mcp/mcp-extension/config-and-tools.test.ts` | 460 -> 466 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/mcp-extension/connections-and-resources.test.ts` | 687 -> 694 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/mcp-extension/core-hardening.test.ts` | (novo) 149 | sim | U02-EXT30-003..006 |
| `packages/coding-agent/test/extensions/mcp/mcp-extension/mcp-extension-test-support.ts` | 5 -> 5 | sim | - |
| `packages/coding-agent/test/extensions/mcp/mcp-extension/session-hardening.test.ts` | (novo) 155 | sim | U02-EXT30-012 |
| `packages/coding-agent/test/extensions/mcp/mcp-hardening.test.ts` | 302 -> 302 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/mcp-policy-and-strict.test.ts` | 272 -> 279 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/mcp-security-and-catalog.test.ts` | 552 -> 554 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/mcp-tools-channel.test.ts` | 236 -> 236 | sim | S02G3R1-001 (coberto) |
| `packages/coding-agent/test/extensions/mcp/oauth/oauth-refresh.test.ts` | 284 -> 284 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/oauth/oauth-store.test.ts` | 55 -> 55 | sim | - |
| `packages/coding-agent/test/extensions/mcp/runtime/features-hardening.test.ts` | (novo) 149 | sim | U02-EXT30-007..009 |
| `packages/coding-agent/test/extensions/mcp/runtime/mcp-secret-redaction.test.ts` | 141 -> 143 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/runtime/meta-and-retry.test.ts` | 381 -> 402 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/runtime/prompts-capability.test.ts` | 108 -> 111 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/runtime/runtime-hardening.test.ts` | (novo) 122 | sim | U02-EXT30-011 |
| `packages/coding-agent/test/extensions/mcp/runtime/tool-pinning.test.ts` | 132 -> 132 | sim | U02-EXT30-013 |
| `packages/coding-agent/test/extensions/mcp/ui/manager-view.test.ts` | 110 -> 110 | sim | S02R2-10 (coberto) |
| `packages/coding-agent/test/extensions/monitor/background.test.ts` | 286 -> 415 | sim | U02-EXT30-001, U02-EXT30-002, U02-EXT30-013 |

## Achados

Todos os 13 achados foram corrigidos (zero abertos ou suspeitos).

### U02-EXT30-001 — `eventGate` sem trava apos flood stop (`monitor/events.ts`)

- **Severidade**: media | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/monitor/events.ts:52-90`
- **Causa raiz**: `eventGate` nao registrava estado `stopped` apos chamar `o.stop(...)` por supressao prolongada, e chamava `now()` duas vezes dentro do fluxo `offer -> admit`. Novos eventos em rajada reacionavam `o.stop(...)` repetidas vezes e, apos recarga de tokens, `admit()` voltava a entregar eventos de um monitor ja parado.
- **Correcao**: Adicionada trava `let stopped = false` checada em `admit()` e `offer()` e acionada imediatamente antes de `o.stop(...)`; `refill(at)` recebe um unico `at = now()`.
- **Teste**: `test/extensions/monitor/background.test.ts` (regressao de stop unico + invariante de capacidade com `fast-check`).

### U02-EXT30-002 — Wedge de `finish()` com erro de stream de log e cast inseguro em `monitor/index.ts`

- **Severidade**: alta | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/monitor/index.ts:95-210`
- **Causa raiz**: Quando `createWriteStream(logPath)` falhava (diretorio sem permissao) ou sofria erro/destruicao, `log.end(close)` podia nao disparar o callback e deixar o `RunRecord` travado em `"running"`; alem disso, `error` e `close` concorrentes no processo filho podiam disparar `finish()` duas vezes. Havia tambem cast inseguro `(nycode.getSettings() as { shellPath?: string }).shellPath`.
- **Correcao**: Adicionadas travas `finishing` e `settled`, rastreamento `logFailed` em `log.on("error")` com guarda de escrita/limite `MAX_OUTPUT_BYTES`, caminho direto para finalizar se `logFailed || log.destroyed || log.writableEnded`, leitura tipada `nycode.getSettings().shellPath` e spreads condicionais para `exactOptionalPropertyTypes`.
- **Teste**: `test/extensions/monitor/background.test.ts` (regressao com diretorio de log somente leitura `0o500`).

### U02-EXT30-003 — ReDoS exponencial em glob de `serverUrl` (`mcp/policy.ts`)

- **Severidade**: alta (seguranca/DoS) | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/policy.ts:78-100`
- **Causa raiz**: `urlPatternMatches` compilava padroes com `*` para `new RegExp(...)` com grupos `.*`, sujeitando a avaliacao de politicas `allowedMcpServers`/`deniedMcpServers` a backtracking exponencial (ex.: `a*a*...*b` contra `aaa...c`).
- **Correcao**: Substituido por algoritmo iterativo linear de dois ponteiros (`p`, `u`, `starIdx`, `matchIdx`), sem `RegExp`.
- **Teste**: `test/extensions/mcp/mcp-extension/core-hardening.test.ts` (teste de latencia <100ms em padrao patologico + equivalencia via `fast-check` contra regex em entradas curtas).

### U02-EXT30-004 — Controles C1, linhas sem limite e seguimento de symlink em `mcp/log.ts`

- **Severidade**: alta (seguranca/disco) | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/log.ts:1-95`
- **Causa raiz**: `diskSafeText` removia apenas controles C0 (`\x00-\x1f`), permitindo sequencias C1 de 8 bits (`\u007F-\u009F` como OSC/DCS/APC); `formatMcpLogMessage` nao impunha teto por linha; `McpServerLog` escrevia/rotacionava sem verificar se `this.path` ou `${this.path}.1` eram symlinks e criava arquivos com umask padrao.
- **Correcao**: Expandido `CONTROL_RE` para incluir `\u007F-\u009F`, aplicado limite `MAX_ENTRY_CHARS = 64 * 1024`, adicionada recusa de symlink via `lstatSync` em `this.path` e `${this.path}.1`, e aplicadas permissoes `0o700` no diretorio e `0o600` nos arquivos de log.
- **Teste**: `test/extensions/mcp/mcp-extension/core-hardening.test.ts` (regressao de C1, truncamento de entrada >64 KB, recusa de symlink e propriedade `fast-check`).

### U02-EXT30-005 — Poluicao/colisao com `Object.prototype` em lookups de servidor (`mcp/config.ts`, `mcp/oauth/oauth.ts`)

- **Severidade**: media (seguranca/corretude) | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/config.ts:390-465`, `packages/coding-agent/src/extensions/mcp/oauth/oauth.ts:148-157`
- **Causa raiz**: `updateMcpServerConfig`, `addMcpServerConfig`, `removeMcpServerConfig` e `McpOAuthCredentialStore.remove` usavam lookup direto ou operador `in` em objetos simples, tratando chaves herdadas (`toString`, `constructor`) como servidores ou credenciais existentes.
- **Correcao**: Substituidos por `Object.hasOwn(...)` em todos os quatro pontos.
- **Teste**: `test/extensions/mcp/mcp-extension/core-hardening.test.ts` e `test/extensions/mcp/cli/cli-hardening.test.ts`.

### U02-EXT30-006 — Promessa sem catch, vazamento de erro bruto e timer nao limpo no auto-background (`mcp/tools.ts`)

- **Severidade**: alta | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/tools.ts:284-322`
- **Causa raiz**: Na corrida de auto-background, `clearTimeout(timer)` ficava fora de `finally` (vazava se `callPromise` rejeitasse antes do limite); a conclusao em background encadeava `.then(async () => ...)` sem `try/catch` envolvendo `convertMcpResult` (podendo gerar rejeicao nao tratada e deixar `RunRecord` em `"running"`), e erros rejeitados eram gravados sem `redactError` nem sanitizacao `diskSafeText`.
- **Correcao**: `clearTimeout(timer)` movido para `finally`; conclusao em background encapsulada em `void (async () => { try { ... } catch (err) { ... } })()` com redacao via `diskSafeText(errorMessage(err), redactError)` e chamada garantida a `reg.finish(rec, { exitCode: 1 })`.
- **Teste**: `test/extensions/mcp/mcp-extension/core-hardening.test.ts` (regressao com `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=10`, erro com segredo + escape ANSI e verificacao de `rec.state === "failed"` e `rec.tail`).

### U02-EXT30-007 — Injecao de escapes de terminal e coercao de vazio para `0` em `mcp/features/elicitation.ts`

- **Severidade**: alta (seguranca/corretude) | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/features/elicitation.ts:1-174`
- **Causa raiz**: Campos nao confiaveis enviados pelo servidor MCP (`serverName`, `params.message`, `title`, `description`, `key`, `default`, `url`/dominio e opcoes de `enum`) eram exibidos diretamente nos dialogos TUI sem sanitizacao de ANSI/C1; entradas vazias ou espacos em campos `number`/`integer` passavam por `Number("   ") === 0` e eram aceitas como `0` em vez de cancelar.
- **Correcao**: Todos os textos exibidos passam por `sanitizarTextoPlano` (preservando o valor exato original de opcoes `enum` via mapa `label -> valor`), e `raw.trim() === ""` em campos numericos retorna `{ action: "cancel" }`.
- **Teste**: `test/extensions/mcp/runtime/features-hardening.test.ts`.

### U02-EXT30-008 — Parser de argumentos com aspas, cast inseguro e notificacoes sem sanitizacao (`mcp/features/prompts.ts`)

- **Severidade**: media | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/features/prompts.ts:1-211`
- **Causa raiz**: `parsePromptCommandArgs` usava regex simples que falhava em `key="valor com espacos"` e aspas escapadas; `unregisterCommand` usava cast `as unknown as`; mensagens de `ctx.ui.notify` interpolavam nomes/erros sem sanitizacao de terminal.
- **Correcao**: Substituido por tokenizador por scanner de caracteres (`tokenizePromptArgs`) com suporte a aspas simples/duplas e escapes; chamada direta a `nycode.unregisterCommand(name)`; sanitizacao de todas as notificacoes com `sanitizarTextoPlano`.
- **Teste**: `test/extensions/mcp/runtime/features-hardening.test.ts` (casos de regressao + propriedade `fast-check` para `key="valor"`).

### U02-EXT30-009 — Persistencia de tasks sem validacao de status, sem protecao de symlink/atomicidade e wedge em status terminal (`mcp/features/tasks.ts`)

- **Severidade**: alta | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/features/tasks.ts:54-330`
- **Causa raiz**: `loadPersisted` confiava em `raw.status as McpTaskStatus` sem validar contra o conjunto de status validos; leitura e gravacao seguiam symlinks e usavam `writeFileSync` nao atomico; quando o servidor respondia `createToolTask` ja em status terminal (`completed`/`failed`/`cancelled`), o registro em `RunRegistry` permanecia `"running"` sem ser encerrado.
- **Correcao**: Adicionado predicado `isMcpTaskStatus`, verificacao `lstatSync(...).isSymbolicLink()` antes de ler e persistir, gravacao atomica com `atomicWriteFileSync(..., { mode: 0o600 })` e finalizacao imediata do `RunRecord` em `startTask` quando `isTerminalStatus(task.status)`.
- **Teste**: `test/extensions/mcp/runtime/features-hardening.test.ts`.

### U02-EXT30-010 — Interceptacao de `--help` apos `--`, vazamento de conexao em `list()` e duplo teardown em `serveMcpStdio` (`mcp/cli/cli.ts`, `mcp/cli/serve.ts`)

- **Severidade**: media | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/cli/cli.ts:237-266, 610-635`, `packages/coding-agent/src/extensions/mcp/cli/serve.ts:210-255`
- **Causa raiz**: `args.includes("--help") || args.includes("-h")` interceptava flags destinadas ao comando do servidor (ex.: `nycode mcp add srv -- cmd --help`); `list()` abria `McpServerConnection` sem bloco `try/finally` garantindo `close()`; `serveMcpStdio` registrava o mesmo callback `finish` em `end` e `close` sem idempotencia.
- **Correcao**: Criada `wantsHelp(command, rest)` respeitando `--` e argumentos posicionais de `add`; envolvido ciclo de `connection` em `try / finally { await connection.close(); }`; adicionado guarda `finished` + `input.off(...)` em `serveMcpStdio`.
- **Teste**: `test/extensions/mcp/cli/cli-hardening.test.ts`.

### U02-EXT30-011 — Vazamento de segredos em `refreshPrompts` e backoff de retry nao abortavel (`mcp/runtime/runtime.ts`)

- **Severidade**: alta (seguranca/ciclo de vida) | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/runtime/runtime.ts:435-460, 690-725`
- **Causa raiz**: O `catch` de `refreshPrompts` gravava `errorMessage(error)` cru em `this.error` sem `this.redactErrorText` e sem checar se o cliente ja estava obsoleto ou fechado; o retry transitorio em `withClient` usava `setTimeout` nao ligado a `this.shutdown.signal`, atrasando `close()`.
- **Correcao**: Adicionada guarda `if (this.closed || this.client !== client) return;` e redacao via `this.redactErrorText` em `refreshPrompts`; substituido `setTimeout` por `sleep(delay, undefined, { signal: this.shutdown.signal })` com checagem `if (this.closed) throw error`. Helpers `signInRequiredMessage` e `withoutMethodNotFound` movidos para `session-errors.ts` para manter `runtime.ts` em 786 linhas (<= 800).
- **Teste**: `test/extensions/mcp/runtime/runtime-hardening.test.ts` (regressao de redacao em `refreshPrompts`, abort imediato do retry em `close()` e propriedade `fast-check` em `collectMcpSecrets`/`redactMcpText`).

### U02-EXT30-012 — Divisao de `mcp/index.ts` (1563 -> 430 linhas) e hardening da orquestracao de sessao

- **Severidade**: alta (estrutura + ciclo de vida + seguranca) | **Status**: corrigido
- **Local**: `packages/coding-agent/src/extensions/mcp/index.ts` e `packages/coding-agent/src/extensions/mcp/session/{state,tool-registry,connections,manager-ui,commands}.ts`
- **Causa raiz**: `mcp/index.ts` violava severamente o limite de 800 linhas (1563 linhas); `tokensAtSignIn` nao era limpo em `session_shutdown`/`session_start` e `pending` nao era resetado; `registerTools` deixava entrada orfa em `toolOwners` se `!isValidMcpToolNameLength(qualifiedName)`; notificacoes em `ctx.ui.notify` interpolavam nomes de servidor, ferramentas e erros sem sanitizacao de escapes; `defaultLoadConfig` fazia cast inseguro sobre `Settings`.
- **Correcao**: Extraidos 5 modulos coesos em `src/extensions/mcp/session/` preservando integralmente todos os exports publicos de `src/extensions/mcp/index.ts`; limpeza explicita de `tokensAtSignIn` e `pending` em `session_shutdown`/`session_start`; remocao defensiva de entradas invalidas em `toolOwners`; sanitizacao via `sanitizarTextoPlano` em todas as notificacoes; remocao de cast em `defaultLoadConfig`.
- **Teste**: `test/extensions/mcp/mcp-extension/session-hardening.test.ts` (sanitizacao de problemas no startup, limpeza de rastreamento em `session_shutdown`, registro de ferramentas pela fachada dividida e propriedade `fast-check` de `renderServersSection <= MAX_SERVERS_SECTION_CHARS`).

### U02-EXT30-013 — Conformidade com tipagem estrita (ADR-0037) e desduplicacao

- **Severidade**: baixa/media (qualidade/ADR-0037) | **Status**: corrigido
- **Local**: Todos os arquivos modificados de `src/extensions/mcp/**`, `src/extensions/monitor/**`, `test/extensions/mcp/**` e `test/extensions/monitor/**`
- **Causa raiz**: Presenca de non-null assertions (`!`), casts `as never`, `await import()` inline em `background.test.ts`, helpers duplicados `isRecord`/`errorMessage` (ja existentes em `src/extensions/_shared/util/values.ts`), e violacoes de `exactOptionalPropertyTypes` e `noUncheckedIndexedAccess` em fontes e testes (alem de mocks de `ExtensionAPI` sem `unregisterCommand` em `meta-and-retry.test.ts` e `mcp-policy-and-strict.test.ts`).
- **Correcao**: Removidos 100% dos `!`, `as any`, `as never` e `await import()` (exceto loaders pre-existentes `cli.lazy.ts` e `runtime.lazy.ts`); consolidados `isRecord` e `errorMessage` no modulo compartilhado; aplicados spreads condicionais (`...(x !== undefined ? { x } : {})`) e acessos indexados seguros em todos os 55 arquivos de codigo da lane.

## TDD

Regra de execucao desta lane (OWNER RULE): execucao de testes, `tsc`, `npm run check`, `npm run build`, cobertura e `structure.py` e delegada ao orquestrador. Para cada bug corrigido, os testes de regressao e propriedade foram escritos contra a causa raiz antes/junto da correcao e auditados estaticamente contra as assinaturas reais dos modulos:

- `U02-EXT30-001` (`background.test.ts`): sem a trava `stopped`, `stops` teria comprimento > 1 e `gate.admit()` retornaria `true` apos recarga em `clock = 20_000`.
- `U02-EXT30-002` (`background.test.ts`): sem guarda de erro de stream, `sharedRegistry().get(id)?.state` ficaria preso em `"running"` e a mensagem `"ended: the command exited with code 0"` nao chegaria.
- `U02-EXT30-003` (`core-hardening.test.ts`): com `new RegExp`, `("a*".repeat(25) + "b")` contra `("a".repeat(80) + "c")` travaria por segundos (>100ms).
- `U02-EXT30-004` (`core-hardening.test.ts`): `diskSafeText` preservaria `\u009d`/`\u009c`, `formatMcpLogMessage` superaria 70 KB e `McpServerLog` sobrescreveria o destino do symlink `victim.txt`.
- `U02-EXT30-005` (`core-hardening.test.ts`, `cli-hardening.test.ts`): `removeMcpServerConfig(..., "toString")`, `addMcpServerConfig(..., "constructor", ...)` e `store.remove("toString", ...)` retornariam `true` falsamente.
- `U02-EXT30-006` (`core-hardening.test.ts`): sem `diskSafeText`/`redactError`, `rec.tail` conteria `SUPER_SECRET_TOKEN` e `\u001b[31m`.
- `U02-EXT30-007` (`features-hardening.test.ts`): prompts conteriam escapes OSC/CSI/C1 e entrada `"   "` retornaria `{ action: "accept", content: { count: 0 } }` em vez de `{ action: "cancel" }`.
- `U02-EXT30-008` (`features-hardening.test.ts`): `topic="hello world"` quebraria nos espacos internos.
- `U02-EXT30-009` (`features-hardening.test.ts`): symlink `sym-session.json` sobrescreveria `victim.json`, status `"bogus"` seria carregado e `mcp-task-t-done` permaneceria `"running"`.
- `U02-EXT30-010` (`cli-hardening.test.ts`): `mcp add srv1 -- mycmd --help` imprimiria ajuda da CLI em vez de gravar `{ command: "mycmd", args: ["--help"] }`.
- `U02-EXT30-011` (`runtime-hardening.test.ts`): `connection.error` exporia `Bearer_SuperSecretToken_987654321` em claro e `close()` esperaria o timer de retry (~500ms > 200ms).
- `U02-EXT30-012` (`session-hardening.test.ts`): notificacao de startup conteria escapes OSC/CSI/C1 e `turn_start` apos `session_shutdown` dispararia nova tentativa de conexao.

## Estrutura

- **Antes**: 1 violacao de tamanho (`packages/coding-agent/src/extensions/mcp/index.ts` com 1563 linhas > 800).
- **Depois**: 0 violacoes. Todos os 55 arquivos de codigo estao `<= 800` linhas (maiores: `runtime.ts` com 786, `cli.ts` com 782, `connections-and-resources.test.ts` com 694; `mcp/index.ts` reduzido para **430 linhas**) e todos os diretorios estao `<= 7` arquivos diretos:
  - `src/extensions/mcp/`: 7 (`config.ts`, `index.ts`, `log.ts`, `policy.ts`, `resources.ts`, `tools.ts`, `ui.ts`)
  - `src/extensions/mcp/session/`: 5 (`commands.ts`, `connections.ts`, `manager-ui.ts`, `state.ts`, `tool-registry.ts`)
  - `src/extensions/mcp/runtime/`: 7 (`redact.ts`, `runtime.lazy.ts`, `runtime.ts`, `session-errors.ts`, `stateless.ts`, `tool-canonical.ts`, `tool-pins.ts`)
  - `src/extensions/mcp/cli/`: 3 (`cli.lazy.ts`, `cli.ts`, `serve.ts`)
  - `src/extensions/mcp/features/`: 3 (`elicitation.ts`, `prompts.ts`, `tasks.ts`)
  - `src/extensions/mcp/oauth/`: 1 (`oauth.ts`)
  - `src/extensions/monitor/`: 2 (`events.ts`, `index.ts`)
  - `test/extensions/mcp/`: 6 diretos; `mcp-extension/`: 6; `runtime/`: 6; `cli/`: 3; `oauth/`: 2; `conformance/`: 2 (.ts); `ui/`: 1; `test/extensions/monitor/`: 1.

## Mapa de renomeacoes

Nenhum arquivo publico foi renomeado ou removido. `packages/coding-agent/src/extensions/mcp/index.ts` mantem 100% da superficie exportada (`default`, `createMcpExtension`, `McpExtensionOptions`, `McpTransportFactory`, `MCP_SERVERS_SECTION`, `MAX_SERVERS_SECTION_CHARS`, `McpServerListing`, `renderServersSection`), delegando internamente para `src/extensions/mcp/session/*.ts`. Nenhum caller externo precisou ser alterado.

## Tipagem estrita (ADR-0037)

Escolhas de design aplicadas de forma uniforme na lane:
- **`exactOptionalPropertyTypes`**: adotado spread condicional (`...(val !== undefined ? { prop: val } : {})`) em objetos de opcoes e retorno em vez de alargar interfaces publicas para `T | undefined`, mantendo a semantica de chaves omitidas fiel a JSON/wire e contratos de opcoes.
- **`noUncheckedIndexedAccess`**: substituido acesso por indice numerico (`arr[i]`) por iteracao de valores (`for (const x of arr)`), desestruturacao com guarda ou verificacao explicita (`const first = arr[0]; if (!first) ...`), e `flatMap` para grupos de regex em `conformance/run.ts`.
- **Sintaxe apagavel & higiene**: 0 ocorrencias de `!`, `as any`, `: any`, `as never`, `@ts-ignore`, `@ts-expect-error`, `enum`, `namespace`, ou imports relativos `.js` em todos os 55 arquivos. Unicos `import()` dinamicos sao os loaders pre-existentes e intencionais `cli.lazy.ts` e `runtime.lazy.ts`.

## Testes

- **Biome**: `biome check --write --config-path ~/source/nycode-epic-codebase-review/biome.json` executado sobre os 4 diretorios da lane — **55 arquivos checados, 0 erros, 0 avisos**.
- **Auditoria estatica**: contagem de linhas (`<= 800`), contagem por diretorio (`<= 7`), resolucao de todos os imports relativos `.ts` e verificacao de simbolos exportados nos arquivos novos/modificados — **0 pendencias**.
- **Vitest / `tsc` / `npm run check` / `structure.py`**: nao executados nesta lane por OWNER RULE; delegados ao orquestrador na integracao.

## Achados herdados

Todos os 3 achados herdados da lane foram revalidados no codigo atual e confirmados como **`corrigido de fato`**:

| ID herdado | Local original | Evidencia atual | Veredito |
| --- | --- | --- | --- |
| `S02R2-10` | `src/extensions/mcp/ui.ts:124` | `ui.ts` trata corretamente navegacao/estado da view do gerenciador; coberto por `test/extensions/mcp/ui/manager-view.test.ts:63-109`. | corrigido de fato |
| `S02G3R1-001` | `src/extensions/mcp/index.ts:386` (agora `session/tool-registry.ts`) | `serverAliases` e `publishToolAliases` publicam/removem aliases em `MCP_TOOLS_CHANNEL` em todas as transicoes (startup, servidor tardio, `list_changed`, remocao); coberto por `test/extensions/mcp/mcp-tools-channel.test.ts:71-236`. | corrigido de fato |
| `S02R1-3` | `src/extensions/mcp/resources.ts:169` | `resources.ts:170-175` preserva espacos significativos em `cursor` e `uri` sem `trim()` indevido; coberto por `test/extensions/mcp/mcp-extension/connections-and-resources.test.ts:644-687`. | corrigido de fato |

## Ripples fora do escopo

Nenhum. Todos os exports publicos de `src/extensions/mcp/**` e `src/extensions/monitor/**` permaneceram retrocompativeis; nenhuma dependencia ou arquivo fora dos diretorios da lane precisou ser editado (exceto `packages/coding-agent/CHANGELOG.md` e este relatorio).

## Candidatos a teste de propriedade

Todos os candidatos de alto valor identificados ja foram implementados com `fast-check`:
1. `urlPatternMatches` (`core-hardening.test.ts`): equivalencia entre matcher linear de `*` e regex ancorado em entradas curtas.
2. `diskSafeText` (`core-hardening.test.ts`): ausencia de caracteres de controle C0/C1 (`\x00-\x08`, `\x0b-\x1f`, `\x7f-\x9f`) para strings arbitrarias.
3. `capMcpToolName` (`core-hardening.test.ts`): comprimento `<= MAX_MCP_TOOL_NAME_LENGTH` e charset `[A-Za-z0-9_]*` sob colisoes arbitrarias.
4. `parsePromptCommandArgs` (`features-hardening.test.ts`): round-trip de `key="value"` com espacos e pontuacao.
5. `collectMcpSecrets` + `redactMcpText` (`runtime-hardening.test.ts`): todo segredo coletado de tamanho `>= 6` e removido de textos arbitrarios.
6. `renderServersSection` (`session-hardening.test.ts`): comprimento total sempre `<= MAX_SERVERS_SECTION_CHARS` para listas arbitrarias de servidores.
7. `deadlineMs`, `lineBatcher` e `eventGate` (`background.test.ts`): limites de prazo, teto de tamanho de evento em lote (`MAX_EVENT_CHARS + "\n...(truncated)".length`) e respeito a capacidade do gate.

## O que nao foi feito e por que

- Execucao de testes (`vitest`), compilacao/checagem de tipos (`tsc`, `npm run check`, `npm run build`), cobertura e `structure.py`: proibidos nesta lane pela OWNER RULE (responsabilidade do orquestrador).
- `git add` / `git commit`: proibidos pelo contrato de lane; alteracoes permanecem no worktree para consolidacao do orquestrador.

## Diario

- 2026-12-04: Leitura do brief, contrato de lane, ADR-0034..0039 e inventario inicial (47 arquivos).
- 2026-12-04: Leitura integral de todos os 47 arquivos da lane e revalidacao dos 3 achados herdados (`S02R2-10`, `S02G3R1-001`, `S02R1-3` — todos `corrigido de fato`).
- 2026-12-04: Lotes A–D aplicados (`monitor/`, `mcp/` core, `mcp/features/`, `mcp/oauth/`, `mcp/cli/`, `mcp/runtime/`) com novos testes de regressao e propriedade (`fast-check`).
- 2026-12-04: Lote E aplicado — divisao de `src/extensions/mcp/index.ts` (1563 -> 430 linhas) em 5 modulos sob `src/extensions/mcp/session/` + testes em `session-hardening.test.ts`.
- 2026-12-04: Lote F aplicado — revisao de todos os testes novos contra APIs reais (`Harness`, `RunRecord`, `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`, `[redacted]`, `\n...(truncated)`) e limpeza de tipagem estrita/ADR-0037 em 14 arquivos de teste existentes.
- 2026-12-04: `biome check --write` limpo nos 55 arquivos de codigo (0 erros/avisos), auditoria estatica de limites/imports/exports aprovada, `CHANGELOG.md` atualizado e relatorio finalizado.
