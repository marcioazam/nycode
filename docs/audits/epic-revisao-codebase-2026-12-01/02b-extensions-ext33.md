# Auditoria de Extensões — Célula EXT33 (`subagent` core/routing/team/registry/transcript/env/checkpoint)

- **Unidade:** `U02-EXT33`
- **Escopo:** `packages/coding-agent/{src,test}/extensions/subagent/{core,routing,team,registry,transcript,env,checkpoint}/**`
- **Base:** `fe5e1035f` (checkpoint inicial em `5a86ddd7f`; `./test.sh` verde em `eecf17bb4`)
- **Status:** concluído (código e testes escritos; validação completa diferida conforme REGRA DO DONO 2026-12-02)

## 1. Diário

- `2026-12-04T20:09-03:00` — Checkpoint inicial criado com inventário dos 58 arquivos originais (12.182 linhas). Referências verificadas: `TF-EXT-B.md` (H-043), `erros-historico-logs-locais.md` (L-006), `ADR-0034..0039`, `plano-remediacao-2026-11-27.md`.
- `2026-12-04T20:14-03:00` — Grupo 1 (`env`, `checkpoint`, `transcript`: 15 arquivos) lido integralmente; revisado H-043 (`TF-EXT-B` completo e limpo em `transcript/{format,call,index}.ts` e `transcript/sanitize.test.ts`, não refeito); identificados achados `U02-EXT33-001` a `U02-EXT33-004`.
- `2026-12-04T20:19-03:00` — Grupo 2 (`registry`: 9 arquivos) lido integralmente; identificados achados `U02-EXT33-005` a `U02-EXT33-007` e `U02-EXT33-016` (tipagem estrita e `Number.isFinite`).
- `2026-12-04T20:32-03:00` — Grupo 3 (`routing`: 12 arquivos) e Grupo 4 (`team`: 11 arquivos) lidos integralmente; confirmado `L-006` em `routing/command.ts:70` (`U02-EXT33-008`), leitura ilimitada em `routing/policy.ts` (`U02-EXT33-009`), traversal em `team/store.ts` (`U02-EXT33-010`) e limpeza de temporário/timer em `team/{tasks,index}.ts` (`U02-EXT33-011`).
- `2026-12-04T20:48-03:00` — Grupo 5 (`core`: 11 arquivos) lido integralmente; planejado split estrutural de `core/run.ts` (797 linhas) e `core/modes.ts` (796 linhas) mantendo `<= 7` arquivos diretos em `core/`; identificados `U02-EXT33-012` a `U02-EXT33-016`.
- `2026-12-04T21:10-03:00` — Lotes 1 a 4 aplicados (`checkpoint`, `transcript`, `registry`, `routing` + L-006, `team`) com testes unitários e de propriedade (`fast-check`).
- `2026-12-04T21:52-03:00` — Lote 5 aplicado (`core/child.ts`, `core/concurrency.ts`, `core/run.ts`, `core/modes.ts`, extração de `core/runner/process.ts`, `core/modes/background.ts` e `core/modes/fork.ts`, mais testes em `project-agent-gate.test.ts` e `parallel-lane-isolation.test.ts`).
- `2026-12-04T21:56-03:00` — Formatado todo o conjunto de 35 arquivos alterados/criados com `biome check --write` (zero erros/avisos), feita auditoria estática de imports/exports, tipagem estrita, limites estruturais e testes; atualizados `packages/coding-agent/CHANGELOG.md` e este relatório.

## 2. Inventário

62 arquivos no escopo final (58 originais + 4 novos: `core/runner/process.ts`, `core/modes/background.ts`, `core/modes/fork.ts`, `test/extensions/subagent/checkpoint/runs-checkpoint.test.ts`), totalizando 12.854 linhas. Todos lidos integralmente.

| arquivo | linhas | lido | achados |
|---|---:|---|---|
| `packages/coding-agent/src/extensions/subagent/core/child.ts` | 427 | sim | U02-EXT33-006, U02-EXT33-013, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/core/concurrency.ts` | 383 | sim | U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/core/modes.ts` | 413 | sim | U02-EXT33-012, U02-EXT33-015, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/core/modes/background.ts` *(novo)* | 354 | sim | U02-EXT33-013, U02-EXT33-015, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/core/modes/fork.ts` *(novo)* | 97 | sim | U02-EXT33-015, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/core/params.ts` | 228 | sim | - |
| `packages/coding-agent/src/extensions/subagent/core/run.ts` | 652 | sim | U02-EXT33-013, U02-EXT33-014, U02-EXT33-015, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/core/runner/process.ts` *(novo)* | 207 | sim | U02-EXT33-013, U02-EXT33-014, U02-EXT33-015 |
| `packages/coding-agent/src/extensions/subagent/core/types.ts` | 41 | sim | - |
| `packages/coding-agent/src/extensions/subagent/core/worktree.ts` | 57 | sim | (contrato externo congelado; ver seção 10) |
| `packages/coding-agent/src/extensions/subagent/routing/apply.ts` | 158 | sim | U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/routing/capabilities.ts` | 165 | sim | - |
| `packages/coding-agent/src/extensions/subagent/routing/command.ts` | 105 | sim | U02-EXT33-008 (L-006) |
| `packages/coding-agent/src/extensions/subagent/routing/policy.ts` | 154 | sim | U02-EXT33-009, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/routing/route.ts` | 175 | sim | U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/routing/setup-ui.ts` | 482 | sim | U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/routing/text.ts` | 16 | sim | - |
| `packages/coding-agent/src/extensions/subagent/team/feed.ts` | 41 | sim | U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/team/index.ts` | 265 | sim | U02-EXT33-011, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/team/route.ts` | 90 | sim | U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/team/store.ts` | 70 | sim | U02-EXT33-010 |
| `packages/coding-agent/src/extensions/subagent/team/tasks.ts` | 435 | sim | U02-EXT33-011, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/team/types.ts` | 84 | sim | - |
| `packages/coding-agent/src/extensions/subagent/team/ui.ts` | 37 | sim | - |
| `packages/coding-agent/src/extensions/subagent/registry/agents.ts` | 717 | sim | U02-EXT33-005, U02-EXT33-006, U02-EXT33-007, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/registry/registry-text.ts` | 262 | sim | U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/transcript/call.ts` | 41 | sim | H-043 revisado (OK) |
| `packages/coding-agent/src/extensions/subagent/transcript/format.ts` | 187 | sim | U02-EXT33-002; H-043 revisado (OK) |
| `packages/coding-agent/src/extensions/subagent/transcript/index.ts` | 130 | sim | U02-EXT33-004, U02-EXT33-016; H-043 revisado (OK) |
| `packages/coding-agent/src/extensions/subagent/transcript/layout.ts` | 67 | sim | U02-EXT33-004, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/transcript/result.ts` | 248 | sim | U02-EXT33-003, U02-EXT33-016 |
| `packages/coding-agent/src/extensions/subagent/env/child-env.ts` | 67 | sim | - |
| `packages/coding-agent/src/extensions/subagent/checkpoint/active-runs.ts` | 24 | sim | - |
| `packages/coding-agent/src/extensions/subagent/checkpoint/runs-checkpoint.ts` | 33 | sim | U02-EXT33-001 |
| `packages/coding-agent/test/extensions/subagent/core/parallel-lane-isolation.test.ts` | 169 | sim | testes U02-EXT33-013, U02-EXT33-014, U02-EXT33-016 |
| `packages/coding-agent/test/extensions/subagent/core/partial-output.test.ts` | 282 | sim | - |
| `packages/coding-agent/test/extensions/subagent/core/prefix-stagger.test.ts` | 206 | sim | - |
| `packages/coding-agent/test/extensions/subagent/core/run-limits.test.ts` | 174 | sim | - |
| `packages/coding-agent/test/extensions/subagent/routing/integration.test.ts` | 530 | sim | teste U02-EXT33-008 (L-006), U02-EXT33-016 |
| `packages/coding-agent/test/extensions/subagent/routing/policy-persistence-and-inheritance.test.ts` | 147 | sim | - |
| `packages/coding-agent/test/extensions/subagent/routing/root-routing.test.ts` | 420 | sim | U02-EXT33-016 (zero `any`) |
| `packages/coding-agent/test/extensions/subagent/routing/route.test.ts` | 243 | sim | property test `parsePolicy` |
| `packages/coding-agent/test/extensions/subagent/routing/setup-ui.test.ts` | 186 | sim | U02-EXT33-016 |
| `packages/coding-agent/test/extensions/subagent/team/claim-race.test.ts` | 117 | sim | - |
| `packages/coding-agent/test/extensions/subagent/team/team-faults.test.ts` | 182 | sim | testes U02-EXT33-010 + property test `normalizeOwnedPath` |
| `packages/coding-agent/test/extensions/subagent/team/team.test.ts` | 642 | sim | - |
| `packages/coding-agent/test/extensions/subagent/team/worktree-team-hardening.test.ts` | 241 | sim | - |
| `packages/coding-agent/test/extensions/subagent/registry/agent-discovery-safety.test.ts` | 154 | sim | testes U02-EXT33-005, U02-EXT33-006, U02-EXT33-007 |
| `packages/coding-agent/test/extensions/subagent/registry/builtin-agents.test.ts` | 140 | sim | U02-EXT33-016 |
| `packages/coding-agent/test/extensions/subagent/registry/mcp-exact-tool-patterns.test.ts` | 75 | sim | - |
| `packages/coding-agent/test/extensions/subagent/registry/project-agent-gate.test.ts` | 111 | sim | teste U02-EXT33-012 |
| `packages/coding-agent/test/extensions/subagent/registry/registry-sanitize.test.ts` | 49 | sim | - |
| `packages/coding-agent/test/extensions/subagent/registry/roster-budget.test.ts` | 43 | sim | - |
| `packages/coding-agent/test/extensions/subagent/registry/security-hardening.test.ts` | 239 | sim | - |
| `packages/coding-agent/test/extensions/subagent/transcript/model-effort-render.test.ts` | 229 | sim | - |
| `packages/coding-agent/test/extensions/subagent/transcript/render.test.ts` | 593 | sim | - |
| `packages/coding-agent/test/extensions/subagent/transcript/sanitize.test.ts` | 301 | sim | testes U02-EXT33-002..004 + property test; H-043 revisado |
| `packages/coding-agent/test/extensions/subagent/transcript/shorten-path.test.ts` | 19 | sim | - |
| `packages/coding-agent/test/extensions/subagent/env/agent-permissions.test.ts` | 93 | sim | - |
| `packages/coding-agent/test/extensions/subagent/env/cache-affinity.test.ts` | 61 | sim | - |
| `packages/coding-agent/test/extensions/subagent/env/max-turns-summary.test.ts` | 220 | sim | - |
| `packages/coding-agent/test/extensions/subagent/checkpoint/runs-checkpoint.test.ts` *(novo)* | 76 | sim | testes U02-EXT33-001 + property test `buildRunsCheckpoint` |

## 3. Achados

Nenhum achado em estado `aberto` ou `suspeito`. H-043 (lane `TF-EXT-B`, `docs/audits/epic-revisao-codebase-2026-12-01/test-fix-2026-12-04/TF-EXT-B.md`) foi revisado em `transcript/{format,call,index}.ts` e `transcript/sanitize.test.ts` (linhas 153-233) e confirmado completo e limpo, sem retrabalho.

| ID | Sev. | Arquivo(s) | Problema | Solução | Status |
|---|---|---|---|---|---|
| `U02-EXT33-001` | Alta | `checkpoint/runs-checkpoint.ts` | `id`, `agent` e `task` eram interpolados sem sanitização no bloco `<subagents>...</subagents>` pós-compactação, permitindo injeção de novas linhas, sequências ANSI/OSC e fuga de delimitador (`</subagents>`). | Adicionado `sanitizeCheckpointField` (`sanitizeInline` + colapso de whitespace + escape `&lt;$1` para `<\/?subagents\b`). Criada suíte dedicada `test/.../checkpoint/runs-checkpoint.test.ts`. | `corrigido` |
| `U02-EXT33-002` | Média | `transcript/format.ts` | `readArg` aceitava `NaN`/`Infinity` em `offset`/`limit`; `toolParts` lançava exceção em `JSON.stringify` com ciclos; `resultStats` usava `Math.max(...stamps)` (risco de stack overflow e `NaN` em timestamps não finitos); comentário citava `../render.ts` obsoleto. | Guardas `Number.isFinite` em `readArg` e `resultStats` (loop linear sem spread/cast), `safeStringify` em `toolParts`, comentário atualizado para `../render/render.ts`. | `corrigido` |
| `U02-EXT33-003` | Média | `transcript/result.ts` | Sanitização de `toolCall.arguments` não protegia contra argumentos não-objeto, referências cíclicas ou cópia de `__proto__`, e usava casts `as` em `totalUsage`. | Adicionado `sanitizeArgs` com `WeakSet` contra ciclos e `Object.defineProperty`; acumulação explícita sem casts em `totalUsage`. | `corrigido` |
| `U02-EXT33-004` | Baixa | `transcript/index.ts`, `transcript/layout.ts` | Cast `as SubagentDetails \| undefined` quebrava em `details` malformados; `Wrapped.render` com `cap <= 0` indexava `lines[-1]`; `PLAIN` usava cast desnecessário. | Type guard de fronteira `isTranscriptDetails`, retorno imediato `if (this.cap <= 0) return []` com guarda em `lines[this.cap - 1]`, `const PLAIN: T = ...`. | `corrigido` |
| `U02-EXT33-005` | Alta | `registry/agents.ts` | `parsePermissionsField` ignorava silenciosamente chaves desconhecidas sob `permissions:` (ex.: erro de digitação `allowed:` em vez de `allow:`/`deny:`), carregando o agente em modo fail-open sem restrições. | Chaves fora do conjunto permitido rejeitam o agente fail-closed com aviso sanitizado. | `corrigido` |
| `U02-EXT33-006` | Alta | `registry/agents.ts`, `core/child.ts` | `readConfined` (skills pré-carregadas) e `agentMemoryPromptSection` (`MEMORY.md`) faziam `fs.readFileSync` sem `O_NONBLOCK`, verificação `isFile()` nem limite de bytes (diferente de `readAgentMarkdown`). | Extraído `readBoundedRegularFile(realPath, maxBytes)` (`O_NONBLOCK`, `fstatSync().isFile()`, teto `MAX_AGENT_FILE_BYTES`) e reutilizado em `readAgentMarkdown`, `readConfined` e `agentMemoryPromptSection`. | `corrigido` |
| `U02-EXT33-007` | Alta | `registry/agents.ts` | `withPreloadedSkills` não escapava atributos XML (`name`) nem neutralizava `</skill>` no corpo; `warnOnce` emitia valores/caminhos brutos de frontmatter no terminal; `bodyAfterFrontmatter` falhava em CRLF ou delimitador ausente (`-1`); `disallowedTools: null` era silencioso. | Adicionados `escapeXmlAttr`, `SKILL_TAG_RE`, `sanitizeInline` em `warnOnce`, tratamento CRLF/`-1` em `bodyAfterFrontmatter` e aviso explícito para `disallowedTools: null`. | `corrigido` |
| `U02-EXT33-008` *(L-006)* | Média | `routing/command.ts` | `/subagents-setup project` em projeto não confiável notificava no nível `"error"` em vez de `"warning"` (L-006), e falhas de I/O em `savePolicy` escapavam sem tratamento. | Nível ajustado para `"warning"` e `savePolicy` envolvido em `try/catch` com `errorMessage`. | `corrigido` |
| `U02-EXT33-009` | Média | `routing/policy.ts` | `loadPolicy` lia o arquivo sem `O_NONBLOCK`, verificação `isFile()` nem teto de tamanho; `warnOnce` não sanitizava caminhos/erros; `errno` usava casts diretos. | Leitura limitada a `MAX_POLICY_BYTES` (256 KiB) em arquivo regular com `O_NONBLOCK`, `sanitizeInline` em `warnOnce`, helpers `errnoCode` e `isRecord`. | `corrigido` |
| `U02-EXT33-010` | Alta | `team/store.ts` | `selfOf` e `spendSend` aceitavam `NYCODE_FLEET_RUN_ID` / `selfId` sem validar `validRunId`, permitindo traversal (`../`) fora de `team/` na leitura/escrita de contadores `sends.<id>`. | Validação com `validRunId(id)` em `selfOf` e `selfId !== LEAD_ID && !validRunId(selfId)` em `spendSend`. | `corrigido` |
| `U02-EXT33-011` | Baixa | `team/tasks.ts`, `team/index.ts` | `updateTask` deixava arquivo `.tmp` órfão quando `renameSync` falhava; `stopTeamTimer` atribuía `undefined` em vez de `delete s.timer`. | Limpeza `try/finally` do temporário em `updateTask` e `delete s.timer` em `stopTeamTimer`. | `corrigido` |
| `U02-EXT33-012` | Alta | `core/modes.ts` | `checkProjectAgentGate` exibia nomes e diretórios de agentes vindos do repositório sem remover escapes de terminal ou quebras de linha no modal de confirmação e na recusa headless. | Sanitização de `names` e `dirs`/`projectAgentsDir` com `sanitizeInline(...).replace(/\s+/g, " ").trim()`. | `corrigido` |
| `U02-EXT33-013` | Média | `core/runner/process.ts`, `core/child.ts`, `core/modes/background.ts`, `core/run.ts` | `writePromptToTempFile` e `prepareTaskArg` vazavam diretórios temporários quando `writeFile`/`writeFileSync` falhava (`ENOSPC`); `writePromptToTempFile` não forçava modo `0o700`; `runBackgroundMode` não limpava `watch`/temp/worktree em exceção antes do spawn; `killTimer` não chamava `.unref()`. | `chmod(0o700)` + limpeza no `catch` em `writePromptToTempFile` e `prepareTaskArg`; `try/catch` com flag `started` em `runBackgroundMode`; `killTimer.unref()` em `core/run.ts`. | `corrigido` |
| `U02-EXT33-014` | Média | `core/runner/process.ts`, `core/run.ts` | `parseEventLine` lançava `TypeError` em linhas JSON válidas contendo `null` ou primitivos (`raw.message`), e `processLine` não validava `isRecord(event.message)` antes de ler/enfileirar. | Guardas `isRecord(raw)` em `parseEventLine` e `isRecord(event.message)` em `processLine`. | `corrigido` |
| `U02-EXT33-015` | Baixa | `core/run.ts`, `core/modes.ts`, `core/runner/process.ts`, `core/modes/{background,fork}.ts` | `core/run.ts` (797 linhas) e `core/modes.ts` (796 linhas) estavam no limite de 800 linhas, continham comentários em português e `backgroundTarget` discriminava união interna via `"content" in target`. | Extraídos `core/runner/process.ts`, `core/modes/background.ts` e `core/modes/fork.ts` com re-exports marcados `// epic-integration:`; `BackgroundTarget` convertido em união discriminada (`kind`); comentários traduzidos para inglês. | `corrigido` |
| `U02-EXT33-016` | Baixa | `core/`, `registry/`, `routing/`, `team/`, `transcript/` e testes | Asserções `!` não-nulas, `any` explícito em `root-routing.test.ts`, casts evitáveis, falta de `Number.isFinite` em `registry-text.ts` e propriedades opcionais com `undefined` explícito incompatíveis com `exactOptionalPropertyTypes` e `noUncheckedIndexedAccess` (ADR-0037). | Removidas 20+ asserções `!`, substituído `any` em `root-routing.test.ts` por tipos estruturais, aplicados spreads condicionais/`delete` e guarda `Number.isFinite(contextWindowTokens)`. | `corrigido` |

## 4. TDD

Conforme a REGRA DO DONO (2026-12-02), nenhum comando de teste foi executado nesta lane; cada correção recebeu teste de regressão determinístico escrito junto ao código (executável pela lane de validação final):

- `U02-EXT33-001` — `test/extensions/subagent/checkpoint/runs-checkpoint.test.ts`: `"strips control sequences, collapses newlines, and neutralizes </subagents> breakout in id, agent, and task"` + property test `"property: never breaks out of the <subagents> envelope or leaks control characters"` (sem a correção, falha com `\x1b`/`</subagents>` crus no output).
- `U02-EXT33-002`, `U02-EXT33-003`, `U02-EXT33-004` — `test/extensions/subagent/transcript/sanitize.test.ts`: `"transcript/format.ts: readArg ignores non-finite numbers, toolParts handles cyclic args, resultStats handles non-finite timestamps"`, `"transcript/result.ts & layout.ts: handles cyclic/non-object tool args, malformed details, and non-positive Wrapped cap"` + property test `"property: taskTitle, previewLine, and toolLine never leak terminal control sequences"` (sem as correções, `readArg` gera `NaN`, `toolParts`/`renderSingle` lançam `TypeError` em ciclo, `malformed` lança erro, `Wrapped` com `cap=0` retorna linha espúria).
- `U02-EXT33-005`, `U02-EXT33-006`, `U02-EXT33-007` — `test/extensions/subagent/registry/agent-discovery-safety.test.ts`: `"rejects agents with unknown keys under permissions: instead of silently dropping them fail-open"`, `"skips oversized skill files and escapes XML attribute/closing tags in withPreloadedSkills"`, `"sanitizes terminal escape sequences in discovery warnings"`.
- `U02-EXT33-008` (`L-006`) — `test/extensions/subagent/routing/integration.test.ts`: asserção `assert.equal(h.noteLevels.at(-1), "warning", ...)` no teste de projeto não confiável (sem a correção, recebia `"error"`).
- `U02-EXT33-009` — `test/extensions/subagent/routing/route.test.ts`: property test `"property: parsePolicy never throws, rejects prototype keys, and normalizes efforts in ladder order"`.
- `U02-EXT33-010` — `test/extensions/subagent/team/team-faults.test.ts`: `"selfOf and spendSend reject traversal/malformed sender ids without writing outside team/"` + property test `"property: normalizeOwnedPath never throws, strips backslashes, and strips non-root trailing slashes"`.
- `U02-EXT33-012` — `test/extensions/subagent/registry/project-agent-gate.test.ts`: `"strips terminal escape sequences from repo-controlled project agent names and paths in confirmation prompt"`.
- `U02-EXT33-013`, `U02-EXT33-014`, `U02-EXT33-016` — `test/extensions/subagent/core/parallel-lane-isolation.test.ts`: `"cleans up temp directories when writePromptToTempFile or prepareTaskArg fails to write"` e `"parseEventLine ignores JSON null/primitives and mapWithConcurrencyLimit preserves undefined items"`.

## 5. Estrutura

Nenhuma violação estrutural (`<= 800` linhas/arquivo e `<= 7` arquivos diretos de código por diretório).

### Splits realizados

| arquivo | antes | depois | extração |
|---|---:|---:|---|
| `src/extensions/subagent/core/run.ts` | 797 | 652 | `src/extensions/subagent/core/runner/process.ts` (207 linhas) |
| `src/extensions/subagent/core/modes.ts` | 796 | 413 | `src/extensions/subagent/core/modes/background.ts` (354 linhas), `src/extensions/subagent/core/modes/fork.ts` (97 linhas) |

### Contagem de arquivos diretos por diretório

- `src/extensions/subagent/core`: **7** (`core/modes`: **2**, `core/runner`: **1**)
- `src/extensions/subagent/routing`: **7**
- `src/extensions/subagent/team`: **7**
- `src/extensions/subagent/registry`: **2**
- `src/extensions/subagent/transcript`: **5**
- `src/extensions/subagent/env`: **1**
- `src/extensions/subagent/checkpoint`: **2**
- `test/extensions/subagent/{core,routing,team,registry,transcript,env,checkpoint}`: **4, 5, 4, 7, 4, 3, 1**
- Maior arquivo da célula: `src/extensions/subagent/registry/agents.ts` (**717** linhas).

## 6. Mapa de Renomeações e Extrações

- `src/extensions/subagent/core/run.ts` -> extraiu `MAX_LINE_BUFFER_CHARS`, `STDERR_CAP_CHARS`, `writePromptToTempFile`, `getNycodeInvocation`, `utf8Chunks`, `spawnChild`, `ParsedEventLine`, `parseEventLine`, `removeTmpPrompt`, `accumulateAssistantMessage`, `reportSubagentUsage` para `src/extensions/subagent/core/runner/process.ts`. Re-exporta os símbolos usados externamente com marcação `// epic-integration:`.
- `src/extensions/subagent/core/modes.ts` -> extraiu `BackgroundContext`, `runBackgroundMode`, `wantsBackground` para `src/extensions/subagent/core/modes/background.ts` e `validateForkParams`, `runForkMode` para `src/extensions/subagent/core/modes/fork.ts`. Re-exporta ambos com marcação `// epic-integration:`.
- `src/extensions/subagent/registry/agents.ts` -> exportou `readBoundedRegularFile` para reuso por `core/child.ts` (`agentMemoryPromptSection`).

## 7. Tipagem Estrita (ADR-0037)

- **`noUncheckedIndexedAccess`**: eliminadas todas as asserções `!` em `src/` (permanece apenas `let resolveGate!: () => void` em `core/concurrency.ts:31`, atribuição definida por construtor de `Promise`); indexação segura em `core/concurrency.ts` (`entries[nextIndex++]`), `routing/route.ts`, `routing/setup-ui.ts`, `team/feed.ts`, `team/route.ts`, `transcript/index.ts`, `transcript/layout.ts` e testes (`builtin-agents.test.ts`, `integration.test.ts`).
- **`exactOptionalPropertyTypes`**: substituídas atribuições diretas de propriedades possivelmente `undefined` por spreads condicionais (`...(x !== undefined ? { x } : {})`) e `delete` em `core/child.ts`, `core/run.ts`, `core/modes.ts`, `core/modes/{background,fork}.ts`, `registry/agents.ts`, `routing/apply.ts`, `team/{tasks,index}.ts`, `transcript/index.ts`, `test/.../routing/setup-ui.test.ts`.
- **Zero `any` injustificado**: eliminados todos os `any` em `test/.../routing/root-routing.test.ts`. O único `any` remanescente na célula está em `test/.../team/team.test.ts:27` com justificativa explícita (casos de entrada malformada lendo campos arbitrários de união).
- **Zero `@ts-*`, zero imports relativos `.js`, zero `import()` inline**.
- **`noImplicitOverride` / `noFallthroughCasesInSwitch`**: nenhuma classe derivada sem `override` nem `switch` com fallthrough implícito no escopo.

## 8. Testes e Cobertura

- **Baseline do épico:** `./test.sh` verde no commit `eecf17bb4`.
- **Execução nesta lane:** não executada (`vitest`, `tsc`, `npm run check`, `npm run build`, cobertura e `structure.py` proibidos pela REGRA DO DONO 2026-12-02).
- **Verificação estática executada (permitida):**
  - `biome check --write` nos 35 arquivos modificados/criados: **0 erros, 0 avisos, 0 infos**.
  - Auditoria estática de resolução de imports relativos e símbolos exportados nos 35 arquivos: **0 arquivos ausentes, 0 símbolos ausentes**.
  - Contagem de linhas (`<= 800`) e arquivos diretos por diretório (`<= 7`) nos 62 arquivos: **0 violações**.

## 9. Achados Herdados (`plano-remediacao-2026-11-27.md`)

Todos os 8 achados herdados pertencentes ao escopo EXT33 foram verificados no código atual:

| ID | Arquivo | Estado verificado |
|---|---|---|
| `S02R3-11` | `registry/registry-text.ts` | Corrigido (`sanitizarTextoPlano` + `registry-sanitize.test.ts`). |
| `S02R3-9` | `transcript/result.ts` | Corrigido (`sanitizarTextoPlano` + `transcript/sanitize.test.ts`), reforçado em `U02-EXT33-003`. |
| `S02G3R1-001` | `core/child.ts` | Corrigido (`MCP_TOOLS_CHANNEL` emitido pelo registry e assinado em `subagent/index.ts:309`). |
| `S02R4-1` | `team/tasks.ts` | Corrigido (`acquireClaimLock` + `team/claim-race.test.ts`). |
| `S02G2R1-001` | `core/modes.ts` | Corrigido (isolamento `try/catch` por lane + `core/parallel-lane-isolation.test.ts`). |
| `S02G3R1-002` | `registry/agents.ts` | Corrigido (`expandMcpToolPatterns` + `registry/mcp-exact-tool-patterns.test.ts`). |
| `S02G3R1-003` | `registry/agents.ts` | Corrigido (`readAgentMarkdown` + `agent-discovery-safety.test.ts`), estendido a skills e `MEMORY.md` em `U02-EXT33-006`. |
| `T01R17-8` | `test/.../project-agent-gate.test.ts` | Corrigido (casos de recusa headless e modal presentes nas linhas 66-90). |

## 10. Ripples Fora do Escopo

Total: **3** itens (nenhum quebra compilação ou comportamento atual; re-exports preservam compatibilidade com lanes paralelas):

1. **Re-export shims de integração (`// epic-integration:`):** `core/run.ts` re-exporta helpers de `core/runner/process.ts` (usados por `subagent/fleet/background.ts` e testes externos) e `core/modes.ts` re-exporta `core/modes/{background,fork}.ts` (usados por `subagent/index.ts` e testes externos). Podem ser apontados diretamente aos novos módulos na fase de integração do épico.
2. **Contrato de retorno de `createAgentWorktree` (`core/worktree.ts`):** retorna `AgentWorktree | { error: string }` e é verificado via `"error" in res` por 6 arquivos de teste fora de EXT33 (`test/core/worktree/worktree.test.ts`, `test/git/internal-git-hardening.test.ts`, etc.). Mantido intacto com comentário explicativo; migração futura para união discriminada (`kind`) requer atualizar esses chamadores.
3. **Contrato de retorno de `spawnChild` (`core/runner/process.ts`):** retorna `{ proc } | { error: Error }` e é verificado via `"error" in spawned` por `src/extensions/subagent/fleet/background.ts` (fora de EXT33). Mantido intacto com comentário explicativo; migração futura para união discriminada (`kind`) requer atualizar `fleet/background.ts`.

## 11. Candidatos a Teste de Propriedade

Quatro propriedades com `fast-check` foram implementadas diretamente nesta célula:

- `buildRunsCheckpoint` (`test/extensions/subagent/checkpoint/runs-checkpoint.test.ts`): invariantes de envelope `<subagents>...</subagents>`, ausência de controles C0/C1 e neutralização de `</?subagents>`.
- `taskTitle` / `previewLine` / `toolLine` (`test/extensions/subagent/transcript/sanitize.test.ts`): invariante de ausência de controles de terminal para entradas arbitrárias.
- `parsePolicy` (`test/extensions/subagent/routing/route.test.ts`): invariante de nunca lançar em `fc.jsonValue()`, rejeitar chaves de protótipo e ordenar esforços estritamente na escada `effortRank`.
- `normalizeOwnedPath` (`test/extensions/subagent/team/team-faults.test.ts`): invariante de nunca lançar, remover barras invertidas e remover barras finais fora da raiz.

## 12. O Que Não Foi Feito e Por Quê

- **Execução de testes, `tsc`, `npm run check`, build e cobertura:** omitidos por cumprimento estrito da REGRA DO DONO (2026-12-02); ficam para a lane dedicada de validação final do épico.
- **Migração de `createAgentWorktree` e `spawnChild` para união discriminada (`kind`):** evitada porque ambos têm chamadores/testes fora dos caminhos de EXT33 (ver seção 10).
- **Tradução das strings de UI em `routing/setup-ui.ts`:** mantidas em português por serem texto exibido ao usuário e cobertas por asserções em `setup-ui.test.ts` (não são comentários/identificadores).
