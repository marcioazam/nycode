# Revisão EXT25: `extensions/claude-compat` e `extensions/fallback-chains`

Escopo: `packages/coding-agent/src/extensions/claude-compat/**`, `packages/coding-agent/test/extensions/claude-compat/**`, `packages/coding-agent/src/extensions/fallback-chains/**`, `packages/coding-agent/test/extensions/fallback-chains/**`.
Prefixo de achados: `U02-EXT25`.
Modo: OWNER RULE (2026-12-02) — apenas leitura, código, testes e formatação Biome; sem execução de testes, `tsc`, build, cobertura ou `structure.py`.

## Inventário

Total: 80 arquivos (79 originais lidos integralmente + 1 arquivo de teste criado), 13771 linhas.

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| `src/extensions/claude-compat/aliases.ts` | 111 | sim | U02-EXT25-004, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/agents/advisor.ts` | 210 | sim | U02-EXT25-015, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/agents/listing.ts` | 145 | sim | U02-EXT25-004, U02-EXT25-011, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/agents/loop.ts` | 155 | sim | U02-EXT25-006, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/index.ts` | 54 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/commands/session/adddir.ts` | 128 | sim | U02-EXT25-001, U02-EXT25-002, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/session/branch.ts` | 60 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/commands/session/copy.ts` | 126 | sim | U02-EXT25-005, U02-EXT25-008, U02-EXT25-015, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/session/heapdump.ts` | 65 | sim | U02-EXT25-010, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/session/insights.ts` | 118 | sim | U02-EXT25-015, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/settings/config.ts` | 205 | sim | U02-EXT25-005, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/settings/permissions.ts` | 174 | sim | U02-EXT25-005, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/settings/plugin.ts` | 87 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/commands/settings/sandbox.ts` | 148 | sim | U02-EXT25-005, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/settings/store.ts` | 260 | sim | U02-EXT25-004, U02-EXT25-012, U02-EXT25-016 |
| `src/extensions/claude-compat/commands/skills/doctor.ts` | 175 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/commands/skills/prompts.ts` | 48 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/directory/index.ts` | 111 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/directory/path.ts` | 142 | sim | U02-EXT25-001, U02-EXT25-002, U02-EXT25-016 |
| `src/extensions/claude-compat/fleet.ts` | 51 | sim | — |
| `src/extensions/claude-compat/index.ts` | 127 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/interface/color.ts` | 85 | sim | U02-EXT25-013, U02-EXT25-016 |
| `src/extensions/claude-compat/interface/controls.ts` | 35 | sim | U02-EXT25-005, U02-EXT25-016 |
| `src/extensions/claude-compat/interface/focus.ts` | 74 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/interface/index.ts` | 13 | sim | — |
| `src/extensions/claude-compat/interface/transcript-model.ts` | 124 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/interface/transcript-view.ts` | 141 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/interface/transcript.ts` | 78 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/keybindings.ts` | 33 | sim | — |
| `src/extensions/claude-compat/lifecycle/index.ts` | 12 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/lifecycle/jsonc.ts` | 176 | sim | U02-EXT25-007, U02-EXT25-016 |
| `src/extensions/claude-compat/lifecycle/restart.ts` | 163 | sim | U02-EXT25-010, U02-EXT25-014, U02-EXT25-016 |
| `src/extensions/claude-compat/lifecycle/targets.ts` | 202 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/lifecycle/terminal-setup.ts` | 201 | sim | U02-EXT25-010, U02-EXT25-016 |
| `src/extensions/claude-compat/lifecycle/toml.ts` | 32 | sim | U02-EXT25-014, U02-EXT25-016 |
| `src/extensions/claude-compat/lifecycle/watchdog.ts` | 80 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/matrix.ts` | 385 | sim | — |
| `src/extensions/claude-compat/permissions/controller.ts` | 226 | sim | U02-EXT25-014, U02-EXT25-016 |
| `src/extensions/claude-compat/permissions/modes.ts` | 59 | sim | U02-EXT25-004, U02-EXT25-014, U02-EXT25-016 |
| `src/extensions/claude-compat/permissions/plan-bridge.ts` | 25 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/permissions/slot.ts` | 52 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/permissions/wiring.ts` | 86 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/runbooks/usage.ts` | 376 | sim | U02-EXT25-004, U02-EXT25-016 |
| `src/extensions/claude-compat/shortcuts.ts` | 329 | sim | U02-EXT25-004, U02-EXT25-016 |
| `src/extensions/claude-compat/vim/engine.ts` | 720 | sim | U02-EXT25-003, U02-EXT25-016 |
| `src/extensions/claude-compat/vim/host.ts` | 216 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/vim/motions.ts` | 372 | sim | U02-EXT25-003, U02-EXT25-016 |
| `src/extensions/claude-compat/vim/ops.ts` | 131 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/vim/render.ts` | 120 | sim | U02-EXT25-016 |
| `src/extensions/claude-compat/vim/text.ts` | 170 | sim | U02-EXT25-016 |
| `src/extensions/fallback-chains/index.ts` | 202 | sim | U02-EXT25-009, U02-EXT25-016 |
| `test/extensions/claude-compat/aliases.test.ts` | 115 | sim | U02-EXT25-004, U02-EXT25-016 |
| `test/extensions/claude-compat/clear.test.ts` | 231 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/commands/agents.test.ts` | 539 | sim | U02-EXT25-006, U02-EXT25-011, U02-EXT25-016 |
| `test/extensions/claude-compat/commands/command-fixtures.ts` | 214 | sim | U02-EXT25-016, U02-EXT25-017 |
| `test/extensions/claude-compat/commands/session.test.ts` | 332 | sim | U02-EXT25-001, U02-EXT25-002, U02-EXT25-008, U02-EXT25-010, U02-EXT25-016 |
| `test/extensions/claude-compat/commands/settings.test.ts` | 541 | sim | U02-EXT25-012, U02-EXT25-016 |
| `test/extensions/claude-compat/commands/skills.test.ts` | 107 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/commands/wiring.test.ts` | 60 | sim | U02-EXT25-016, U02-EXT25-017 |
| `test/extensions/claude-compat/directory/cd.test.ts` | 126 | sim | U02-EXT25-016, U02-EXT25-017 |
| `test/extensions/claude-compat/directory/path.test.ts` | 126 | sim | U02-EXT25-001, U02-EXT25-016, U02-EXT25-017 |
| `test/extensions/claude-compat/fleet.test.ts` | 83 | sim | — |
| `test/extensions/claude-compat/interface/color.test.ts` | 121 | sim | U02-EXT25-013, U02-EXT25-016 |
| `test/extensions/claude-compat/interface/focus.test.ts` | 182 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/interface/transcript.test.ts` | 272 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/interface/tui-mode.test.ts` | 85 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/keybindings-fresh-install.test.ts` | 210 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/lifecycle/jsonc.test.ts` | 87 | sim | U02-EXT25-007, U02-EXT25-016 |
| `test/extensions/claude-compat/lifecycle/restart.test.ts` | 218 | sim | U02-EXT25-010, U02-EXT25-016, U02-EXT25-017 |
| `test/extensions/claude-compat/lifecycle/terminal-setup.test.ts` | 359 | sim | U02-EXT25-010, U02-EXT25-016, U02-EXT25-017 |
| `test/extensions/claude-compat/lifecycle/watchdog.test.ts` | 116 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/permissions/controller.test.ts` | 446 | sim | U02-EXT25-014, U02-EXT25-016 |
| `test/extensions/claude-compat/permissions/rules-command.test.ts` | 71 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/permissions/slot.test.ts` | 156 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/runbooks/usage.test.ts` | 279 | sim | U02-EXT25-004, U02-EXT25-016, U02-EXT25-017 |
| `test/extensions/claude-compat/vim/engine.test.ts` | 312 | sim | U02-EXT25-003, U02-EXT25-016 |
| `test/extensions/claude-compat/vim/host.test.ts` | 287 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/vim/render.test.ts` | 72 | sim | U02-EXT25-016 |
| `test/extensions/claude-compat/vim/vim-behavior-cases.ts` | 147 | sim | — |
| `test/extensions/fallback-chains/fallback-chains.test.ts` | 259 | novo | U02-EXT25-009, U02-EXT25-018 |

## Achados

| ID | Severidade | Arquivo:linha | Evidência | Correção | Status |
| --- | --- | --- | --- | --- | --- |
| `U02-EXT25-001` | alta | `src/extensions/claude-compat/directory/path.ts:10`, `src/extensions/claude-compat/commands/session/adddir.ts:12` | Diretório sensível apontado por symlink (ex.: `~/.aws -> /tmp/alvo`) escapava do bloqueio porque `SECRET_DIRS` só comparava o caminho literal `join(home, nome)` sem resolver o realpath do candidato. | Exportados `safeReal` e `findBlockedSecretDir` resolvendo `safeReal(candidate)` para cada diretório em `SECRET_DIRS` e reutilizados tanto em `/cd` quanto em `/add-dir`. | corrigido |
| `U02-EXT25-002` | alta | `src/extensions/claude-compat/commands/session/adddir.ts:17`, `src/extensions/claude-compat/directory/path.ts:124` | `~outro` expandia incorretamente para `${home}outro`; caracteres de controle (`CONTROL`) não eram rejeitados na entrada, no realpath nem nas entradas restauradas da sessão em `/add-dir`, e `completeDirs` podia listar entradas com caracteres de controle. | Corrigida expansão para exigir `~` ou `~/...`, adicionada validação `CONTROL` na entrada, no realpath e ao restaurar entradas da sessão em `/add-dir`, e filtradas entradas com `CONTROL` em `completeDirs`. | corrigido |
| `U02-EXT25-003` | alta | `src/extensions/claude-compat/vim/engine.ts:132`, `src/extensions/claude-compat/vim/motions.ts:243` | Produto de contagens operador × movimento (`9999d9999w`) executava até ~10^8 iterações sem aplicar `MAX_COUNT`; laços de `w`/`W`/`e`/`E`/`b`/`B` e `cw`/`cW` continuavam iterando após atingir o limite do buffer. | Aplicado `Math.min((n1 ?? 1) * (n2 ?? 1), MAX_COUNT)` em `parse` e saída antecipada quando o cursor para de avançar/recuar em `motions.ts` e `cw`/`cW` em `engine.ts`. | corrigido |
| `U02-EXT25-004` | média | `src/extensions/claude-compat/runbooks/usage.ts:217`, `src/extensions/claude-compat/commands/settings/store.ts:116`, `src/extensions/claude-compat/shortcuts.ts:320`, `src/extensions/claude-compat/permissions/modes.ts:22`, `src/extensions/claude-compat/commands/agents/listing.ts:62` | Buscas diretas por chave em objetos (`__proto__`, `constructor`, `prototype`, `toString`) podiam ler propriedades herdadas de `Object.prototype` ou corromper agregações em `usage.ts`. | Adicionados `Object.hasOwn` em todas as tabelas de busca e `PROTO_KEYS` em `usage.ts` (`safeKey` e `resolveLimits`). | corrigido |
| `U02-EXT25-005` | média | `src/extensions/claude-compat/commands/settings/config.ts`, `permissions.ts`, `sandbox.ts`, `commands/session/copy.ts` | Argumentos digitados pelo usuário eram ecoados crus nas notificações de UI, permitindo injeção de sequências de controle no terminal. | Estendido `echo(raw, max = 20)` em `interface/controls.ts` e aplicado `echo(..., 60)` em todos os ecos de argumentos nesses comandos. | corrigido |
| `U02-EXT25-006` | média | `src/extensions/claude-compat/commands/agents/loop.ts:60` | Timer ativo e estado de turno do `/loop` sobreviviam a trocas de sessão (`session_start`), vazando timers e disparando prompts na nova sessão. | Adicionado handler `session_start` chamando `resetSession()` para limpar timer, estado `st`, `turnStartedAt` e `lastTurnDurationMs`. | corrigido |
| `U02-EXT25-007` | média | `src/extensions/claude-compat/lifecycle/jsonc.ts:55` | Parser JSONC aceitava vírgulas consecutivas (`[1,,2]`) em arrays por não rastrear obrigatoriedade de valor após `,`. | Adicionado controle explícito de `expectValue` no parser de arrays em `jsonc.ts`, rejeitando vírgulas consecutivas. | corrigido |
| `U02-EXT25-008` | média | `src/extensions/claude-compat/commands/session/copy.ts:88` | Valor não reconhecido retornado por `ctx.ui.select` resultava em `labels.indexOf(pick) === -1`, levando a acesso indefinido em vez de cancelar. | Validado `idx < 0` e retorno seguro sem mutação nem erro. | corrigido |
| `U02-EXT25-009` | média | `src/extensions/fallback-chains/index.ts:178` | Chaves de cadeia em branco não eram ignoradas, cadeias vazias dependiam de `models[0]!` e falha em `registerVirtualModel` interrompia o registro das demais cadeias. | Ignoradas chaves vazias, validada cadeia vazia com erro explícito em `createFallbackVirtualModel` e envolvido `registerVirtualModel` em `try/catch` com aviso via `ctx.ui.notify`. | corrigido |
| `U02-EXT25-010` | média | `src/extensions/claude-compat/commands/session/heapdump.ts:36`, `lifecycle/restart.ts:136`, `lifecycle/terminal-setup.ts:193` | Arquivos temporários ou parciais (`.heapsnapshot`, `restart.<pid>.tmp`, `.restore`) permaneciam em disco quando `writeSnapshot`/`rename`/rollback falhavam. | Adicionada limpeza `rmSync(..., { force: true })` nos caminhos de erro de `heapdump.ts`, `restart.ts` e `terminal-setup.ts`. | corrigido |
| `U02-EXT25-011` | média | `src/extensions/claude-compat/commands/agents/listing.ts:30` | `readAgentDefs` falhava toda a listagem caso um único arquivo `.md` estivesse ilegível. | Envolvido `readFileSync` em `try/catch` para ignorar apenas o arquivo ilegível. | corrigido |
| `U02-EXT25-012` | média | `src/extensions/claude-compat/commands/settings/store.ts:141` | `withLock` aceitava resultado de `JSON.parse` sem validar objeto plano e `apply(h, value: any)` contornava checagem de tipos por chave. | Adicionado `parseGlobalObject` validando objeto plano em `withLock` e substituído `apply` por `keyDef<T>` + `Prepared` tipados sem `any` nem casts. | corrigido |
| `U02-EXT25-013` | média | `src/extensions/claude-compat/interface/color.ts:52` | `random()` retornando `NaN`, valor negativo ou `>= 1` gerava índice fora de `pool`. | Normalizado índice com clamp em `[0, pool.length - 1]` e fallback seguro. | corrigido |
| `U02-EXT25-014` | baixa | `src/extensions/claude-compat/permissions/modes.ts:12`, `controller.ts`, `lifecycle/restart.ts`, `lifecycle/toml.ts:21` | `ParsedMode` usava `"error" in parsed` em vez de união discriminada (`kind`); `assertOnlyAppended` fazia cast `as Obj` em entrada `unknown` sem validar objeto. | Convertido `ParsedMode` para união discriminada (`kind: "mode" \| "bypass" \| "error"`) com `switch` nos consumidores e adicionada guarda `if (!isObj(a) \|\| !isObj(b))` em `toml.ts`. | corrigido |
| `U02-EXT25-015` | baixa | `src/extensions/claude-compat/commands/session/copy.ts:41`, `insights.ts:1`, `commands/agents/advisor.ts:42` | Identificador em português `fechaCerca`; comentário de cabeçalho obsoleto mencionando `/focus` em `insights.ts`; `PARAMS as unknown as TSchema` em `advisor.ts`. | Renomeado `fechaCerca` -> `isClosingFence`, corrigido cabeçalho de `insights.ts` e substituído esquema manual por `Type.Object(...)` de `"typebox"`. | corrigido |
| `U02-EXT25-016` | média | Todos os arquivos `src/` e `test/` da EXT25 | Uso disseminado de `any`, `as never`, `!` (non-null assertions), `await import()` inline em teste, `Omit<RegisteredCommand, "name">` sem `"sourceInfo"`, e incompatibilidades com `--exactOptionalPropertyTypes` e `--noUncheckedIndexedAccess`. | Eliminados 100% de `any`, `as never`, `@ts-*`, `await import()` e `!` em todos os 80 arquivos; estreitadas interfaces `*RegisterAPI`/`*Context` estritamente compatíveis com `ExtensionAPI`; restam apenas 3 narrows validados em fronteira de confiança (`fleet.ts`, `controls.ts`, `store.ts`). | corrigido |
| `U02-EXT25-017` | baixa | `test/extensions/claude-compat/{directory/path,directory/cd,lifecycle/restart,lifecycle/terminal-setup,runbooks/usage,commands/command-fixtures,commands/wiring}.test.ts` | Diretórios temporários em `/tmp` não eram removidos após a suíte; `wiring.test.ts` não restaurava `NYCODE_CODING_AGENT_DIR` em `finally`. | Adicionado `afterAll` com `rmSync(..., { recursive: true, force: true })` em todas as fixtures temporárias e restauração em `finally` em `wiring.test.ts`. | corrigido |
| `U02-EXT25-018` | média | `test/extensions/fallback-chains/fallback-chains.test.ts` | Extensão `fallback-chains` não possuía nenhum teste automatizado. | Criada suíte cobrindo `parseModelSelector`, `createFallbackVirtualModel` (cooldown, fallback, auth, erro de cadeia vazia), registro resiliente em `session_start` e propriedade `fast-check`. | corrigido |

## TDD

Execução local vedada pela OWNER RULE (2026-12-02); abaixo estão as asserções esperadas antes (red) e depois (green) de cada correção comportamental:

- `U02-EXT25-001` (`test/extensions/claude-compat/directory/path.test.ts`, `test/extensions/claude-compat/commands/session.test.ts`): symlink `~/.aws -> tmpTarget` — antes retornava `ok: true`; depois retorna `ok: false` com erro de diretório sensível.
- `U02-EXT25-002` (`test/extensions/claude-compat/commands/session.test.ts`): `validateDir("~outro", cwd)` e entrada com `\x1b` — antes expandia para `${home}outro` e aceitava controle; depois recusa ambos.
- `U02-EXT25-003` (`test/extensions/claude-compat/vim/engine.test.ts`): `feed("9999d9999w")` — antes iterava ~10^8 vezes (> segundos); depois conclui em `< 500ms` e esvazia o buffer.
- `U02-EXT25-004` (`test/extensions/claude-compat/runbooks/usage.test.ts`, `aliases.test.ts`): chave `"constructor"`/`"__proto__"` — antes colidia com `Object.prototype` ou lançava erro inesperado; depois vira `"(invalid)"` / `RangeError("unknown limit")` / `null`.
- `U02-EXT25-006` (`test/extensions/claude-compat/commands/agents.test.ts`): `session_start` após `/loop 5m ...` — antes o timer permanecia agendado; depois `clearTimeout` é chamado e `/loop stop` informa nenhum loop ativo.
- `U02-EXT25-007` (`test/extensions/claude-compat/lifecycle/jsonc.test.ts`): `parseJsonc("[1,,2]")` e `rootArray("[1,,2]")` — antes retornava `[1, 2]`; depois lança erro de sintaxe.
- `U02-EXT25-008` (`test/extensions/claude-compat/commands/session.test.ts`): `select` retornando string fora de `labels` em `/copy-pick blocks` — antes falhava com índice `-1`; depois cancela sem copiar.
- `U02-EXT25-009` (`test/extensions/fallback-chains/fallback-chains.test.ts`): cadeia vazia / chave em branco / `registerVirtualModel` lançando erro na primeira cadeia — antes lançava `TypeError` ou abortava a segunda cadeia; depois lança erro explícito para cadeia vazia, ignora chave vazia e registra a segunda cadeia emitindo aviso.
- `U02-EXT25-010` (`test/extensions/claude-compat/commands/session.test.ts`, `lifecycle/restart.test.ts`): erro em `writeSnapshot` / `rename` — antes deixava `.heapsnapshot` ou `restart.<pid>.tmp` no disco; depois o diretório fica limpo.
- `U02-EXT25-011` (`test/extensions/claude-compat/commands/agents.test.ts`): arquivo `.md` sem permissão de leitura em `readAgentDefs` — antes lançava `EACCES`; depois ignora o ilegível e retorna os demais agentes.
- `U02-EXT25-013` (`test/extensions/claude-compat/interface/color.test.ts`): `random: () => Number.NaN` e `() => -5` — antes gerava `undefined` como cor escolhida; depois escolhe cor válida em `COLOR_NAMES`.

## Estrutura

- Antes: 79 arquivos, 11.993 linhas; 0 arquivos > 800 linhas (maior: `src/extensions/claude-compat/vim/engine.ts` com 694 linhas); 0 diretórios > 7 arquivos diretos (maiores: `src/extensions/claude-compat/interface` e `src/extensions/claude-compat/lifecycle`, ambos com 7).
- Depois: 80 arquivos, 13771 linhas; 0 arquivos > 800 linhas (maior: `src/extensions/claude-compat/vim/engine.ts` com 720 linhas); 0 diretórios > 7 arquivos diretos (maiores permanecem `src/extensions/claude-compat/interface` e `src/extensions/claude-compat/lifecycle` com 7 arquivos cada; novo diretório `test/extensions/fallback-chains` com 1 arquivo).

## Mapa de renomeações

| Símbolo anterior | Símbolo novo | Arquivo | Motivo |
| --- | --- | --- | --- |
| `fechaCerca` | `isClosingFence` | `src/extensions/claude-compat/commands/session/copy.ts` | Alinhar código e comentários de módulo ao inglês (AGENTS.md). |

## Tipagem estrita (ADR-0037)

- Contagem `tsc`: não medida (OWNER RULE). Verificação manual completa de variância/assignabilidade contra `ExtensionAPI`, `ExtensionContext`, `ExtensionCommandContext`, `ExtensionToolContext`, `RegisteredCommand` e `ToolDefinition`.
- Decisões por tipo/arquivo:
  - `src/extensions/claude-compat/aliases.ts`: `Resolved` variante `rewrite` ampliada para `notice?: string | undefined` — todos os leitores (`ui/editor.ts:298,308` e testes) tratam `undefined` como ausência de aviso.
  - `src/extensions/claude-compat/interface/transcript-view.ts`: campo interno `cache: ... | undefined` ampliado explicitamente — uso exclusivamente privado com leitura por `if (this.cache ...)`.
  - `src/extensions/claude-compat/runbooks/usage.ts`: `LimitOverrides` ampliado para `Partial<Record<keyof typeof LIMITS, number | undefined>>` — `resolveLimits` ignora entradas `undefined` (`if (v === undefined) continue`).
  - `src/extensions/claude-compat/vim/motions.ts`: `MotionCtx.find?: Find | undefined` ampliado — todos os leitores checam `if (!ctx.find)`.
  - `src/extensions/claude-compat/commands/agents/listing.ts` (`AgentDef.model`), `src/extensions/claude-compat/vim/engine.ts` (`Cmd.n`, `VisualInfo.arg`, `Last`), `src/extensions/fallback-chains/index.ts` (`FallbackChainConfig.cooldownMs`, `route` options) e `test/extensions/claude-compat/interface/tui-mode.test.ts` (`Controls.setTuiMode`): mantido `x?: T` sem `| undefined` usando spread condicional, pois consumidores podem serializar ou testar presença de chave.
  - Narrowing de fronteira de confiança (únicos 3 casts restantes em `src/`): `fleet.ts:15` (`globalThis[FLEET_CONTROL_KEY]` validado), `interface/controls.ts:24` (`apiVersion === 1` + 6 métodos validados), `commands/settings/store.ts:58` (`_storage` com checagem de `withLock`).
  - Biome check nos 80 arquivos: 0 erros, 0 warnings, 0 infos. `rg` confirma 0 `any`, 0 `as never`, 0 `@ts-*`, 0 `await import()`, 0 `!` (non-null assertions) em `src/` e `test/`.

## Testes

- Baseline (`progresso.md`): verificado na onda anterior pelo orquestrador; execução local vedada pela OWNER RULE.
- Novo arquivo de teste: `test/extensions/fallback-chains/fallback-chains.test.ts`.
- Testes de regressão TDD adicionados em: `directory/path.test.ts`, `commands/session.test.ts`, `commands/agents.test.ts`, `interface/color.test.ts`, `lifecycle/jsonc.test.ts`, `lifecycle/restart.test.ts`, `runbooks/usage.test.ts`, `vim/engine.test.ts`, `aliases.test.ts`, `fallback-chains/fallback-chains.test.ts`.
- Testes de propriedade `fast-check` adicionados (10 propriedades):
  1. `test/extensions/fallback-chains/fallback-chains.test.ts` — `parseModelSelector` (roundtrip e rejeição de entradas inválidas).
  2. `test/extensions/claude-compat/aliases.test.ts` — `resolveAlias` (invariantes de barra, argumentos e ausência de exceção).
  3. `test/extensions/claude-compat/directory/path.test.ts` — `parseArg(escapePath(name))` (roundtrip sem perda).
  4. `test/extensions/claude-compat/interface/transcript.test.ts` — `sanitize` (ausência de escapes ANSI/C0/C1 na saída).
  5. `test/extensions/claude-compat/lifecycle/jsonc.test.ts` — `appendToRootArray` + `undoEdits` (preservação exata do original).
  6. `test/extensions/claude-compat/runbooks/usage.test.ts` — `modelCategory` (totalidade sobre strings arbitrárias).
  7. `test/extensions/claude-compat/commands/agents.test.ts` — `parseInterval` (faixa e rejeição de entradas malformadas).
  8. `test/extensions/claude-compat/commands/session.test.ts` — `blocksOf` (ausência de exceção e preservação de código em fences).
  9. `test/extensions/claude-compat/commands/settings.test.ts` — `parseRemaps` (rejeição segura de entradas arbitrárias sem exceção).
  10. `test/extensions/claude-compat/vim/engine.test.ts` — `Buf` (`next`/`prev`/`clamp`/`lineStart`/`lineEnd`/`between` em strings arbitrárias).

## Achados herdados

| ID | Marca no plano | Veredito | Evidência |
| --- | --- | --- | --- |
| `s06-001` | `[FIXED 542be5641]` | corrigido de fato | `src/extensions/claude-compat/shortcuts.ts:85`, `keybindings.ts`, `index.ts:108`; coberto por `test/extensions/claude-compat/keybindings-fresh-install.test.ts:57-204`. |
| `S02R0-018` | `[FIXED 1a5feb4f5]` | corrigido de fato | `src/extensions/claude-compat/matrix.ts:110` (`doctor` marcado como `exact`); coberto por `test/extensions/claude-compat/clear.test.ts:206-213`. |
| `S02R3-10` | `[FIXED 1a5feb4f5]` | corrigido de fato | `src/extensions/claude-compat/lifecycle/targets.ts:141` (`analyze()` aplica última entrada efetiva); coberto por `test/extensions/claude-compat/lifecycle/terminal-setup.test.ts:338-359`. |
| `S02R4-3` | `[FIXED 1a5feb4f5]` | corrigido de fato | `src/extensions/claude-compat/vim/host.ts:84-90` (`\x7f` no cursor 0 é no-op); coberto por `test/extensions/claude-compat/vim/host.test.ts:270-280`. |

## Ripples fora do escopo

Nenhum ripple necessário fora da EXT25.
- Verificado que `resolveAlias` (`extensions/ui/editor.ts:298,308`) continua compatível com `notice?: string | undefined`.
- Verificado que `TranscriptView` segue a convenção dos modais irmãos (`plan-mode/modal.ts`, `sheet-dialogs/sheet.ts`, `subagent/fleet-ui/viewer.ts`, `notify/notifications-panel.ts`) usando `matchesKey` no `handleInput` local.

## O que não foi feito e por quê

- Execução de `vitest`, `tsc`, build, cobertura e `structure.py`: vedada pela OWNER RULE (2026-12-02) no contrato de lane; o orquestrador executará a verificação de onda após o handback.

## Diário

- 2026-12-04: Lidos brief `extensions-review.md`, partição EXT25 (79 arquivos, 11.993 linhas), `contrato-de-lane.md`, ADRs 0034..0039, modelo `01b-coding-agent-core-rest-a.md`, `progresso.md` e `plano-remediacao-2026-11-27.md` (4 achados herdados). Relatório inicial criado. Próximo: ler arquivos em grupos completos.
- 2026-12-04: Concluída leitura integral dos 79 arquivos da lane EXT25 e revalidação dos 4 achados herdados (todos corrigidos de fato). Próximo: aplicar correções e testes (TDD + fast-check + tipagem estrita ADR-0037) em lotes.
- 2026-12-04: Aplicados todos os lotes de correções (1..10) em `claude-compat` e `fallback-chains`, criados testes TDD e 10 testes de propriedade `fast-check` (incluindo nova suíte `test/extensions/fallback-chains/fallback-chains.test.ts`), auditadas todas as interfaces `*RegisterAPI` contra `ExtensionAPI` e `RegisteredCommand`, validados os 80 arquivos no Biome (0 erros/warnings/infos) e atualizado `packages/coding-agent/CHANGELOG.md`. Lane EXT25 concluída e pronta para handback.
