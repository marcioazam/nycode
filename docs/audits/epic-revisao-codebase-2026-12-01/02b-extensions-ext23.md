# Revisão — `extensions` célula `EXT23` (`_shared`, `image-open`, `llama`)

- **Lane**: `EXT23` (prefixo `U02-EXT23`)
- **Worktree**: `~/source/nycode-epic-codebase-review` (branch `epic/codebase-review-2026-12-01`)
- **Base**: HEAD `5a86ddd7f` (`./test.sh` verde em `a0883ea11`)
- **Escopo**:
  - `packages/coding-agent/src/extensions/_shared/**` e `packages/coding-agent/test/extensions/_shared/**`
  - `packages/coding-agent/src/extensions/image-open/**` e `packages/coding-agent/test/extensions/image-open/**`
  - `packages/coding-agent/src/extensions/llama/**` e `packages/coding-agent/test/extensions/llama/**`
- **OWNER RULE (2026-12-02)**: apenas escrita de código, testes, formatação com Biome (`node_modules/.bin/biome check --write <arquivos>`) e análise estática por leitura/`rg`. Nenhuma execução de vitest, `tsc`, build, cobertura ou `structure.py` foi disparada; o orquestrador executará a verificação final completa. As expectativas red/green de cada teste estão registradas em `## TDD`.

---

## Inventário

Todos os **101** arquivos originais foram lidos integralmente (`sim`) e **7** novos arquivos de teste foram criados (total final: **108** arquivos: 76 código/docs em `src/` e 32 testes/fixtures em `test/`).

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| `packages/coding-agent/src/extensions/_shared/builtin-styles/concise.md` | 13 | sim | — |
| `packages/coding-agent/src/extensions/_shared/builtin-styles/explanatory.md` | 15 | sim | — |
| `packages/coding-agent/src/extensions/_shared/builtin-styles/learning.md` | 15 | sim | — |
| `packages/coding-agent/src/extensions/_shared/builtin-styles/proactive.md` | 9 | sim | — |
| `packages/coding-agent/src/extensions/_shared/commands/command-file.ts` | 480 | sim | U02-EXT23-005, U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/commands/frontmatter.ts` | 64 | sim | U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/commands/prompt-options.ts` | 57 | sim | — |
| `packages/coding-agent/src/extensions/_shared/commands/turn-override.ts` | 74 | sim | — |
| `packages/coding-agent/src/extensions/_shared/events/instruction-events.ts` | 82 | sim | — |
| `packages/coding-agent/src/extensions/_shared/events/mcp-alias.ts` | 27 | sim | — |
| `packages/coding-agent/src/extensions/_shared/events/plan-mode-state.ts` | 107 | sim | U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/events/session-mailbox.ts` | 113 | sim | — |
| `packages/coding-agent/src/extensions/_shared/events/skill-hooks.ts` | 24 | sim | — |
| `packages/coding-agent/src/extensions/_shared/events/subagent-events.ts` | 34 | sim | — |
| `packages/coding-agent/src/extensions/_shared/events/subagent-hooks.ts` | 29 | sim | — |
| `packages/coding-agent/src/extensions/_shared/goal/active-goal.ts` | 17 | sim | — |
| `packages/coding-agent/src/extensions/_shared/goal/goal-evaluator.ts` | 485 | sim | U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/goal/goal-state.ts` | 25 | sim | — |
| `packages/coding-agent/src/extensions/_shared/goal/goal-ui.ts` | 118 | sim | U02-EXT23-004 |
| `packages/coding-agent/src/extensions/_shared/hooks/slots.ts` | 65 | sim | — |
| `packages/coding-agent/src/extensions/_shared/model/effort.ts` | 13 | sim | — |
| `packages/coding-agent/src/extensions/_shared/model/fast-model.ts` | 109 | sim | — |
| `packages/coding-agent/src/extensions/_shared/model/model-complete.ts` | 263 | sim | U02-EXT23-012 (herdado S02R3-6) |
| `packages/coding-agent/src/extensions/_shared/model/model-lock-policy.ts` | 99 | sim | U02-EXT23-005, U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/model/model-lookup.ts` | 33 | sim | — |
| `packages/coding-agent/src/extensions/_shared/model/string-enum.ts` | 14 | sim | — |
| `packages/coding-agent/src/extensions/_shared/patch/calls.ts` | 98 | sim | U02-EXT23-001 |
| `packages/coding-agent/src/extensions/_shared/patch/parser.ts` | 137 | sim | — |
| `packages/coding-agent/src/extensions/_shared/project/context-files.ts` | 14 | sim | — |
| `packages/coding-agent/src/extensions/_shared/project/external-imports.ts` | 78 | sim | U02-EXT23-005 |
| `packages/coding-agent/src/extensions/_shared/project/project-approval.ts` | 172 | sim | — |
| `packages/coding-agent/src/extensions/_shared/project/project-root.ts` | 244 | sim | herdado S02R3-13 |
| `packages/coding-agent/src/extensions/_shared/rules/bash-rules.ts` | 1 | sim | — |
| `packages/coding-agent/src/extensions/_shared/rules/claude-tool-names.ts` | 1 | sim | — |
| `packages/coding-agent/src/extensions/_shared/rules/path-rules.ts` | 1 | sim | herdado S02R2-1 |
| `packages/coding-agent/src/extensions/_shared/rules/scope-rules.ts` | 1 | sim | — |
| `packages/coding-agent/src/extensions/_shared/rules/tool-target.ts` | 1 | sim | — |
| `packages/coding-agent/src/extensions/_shared/seams/add-dir-flag.ts` | 28 | sim | — |
| `packages/coding-agent/src/extensions/_shared/seams/agent-run.ts` | 51 | sim | — |
| `packages/coding-agent/src/extensions/_shared/seams/background-agents.ts` | 20 | sim | — |
| `packages/coding-agent/src/extensions/_shared/seams/background-shell.ts` | 53 | sim | — |
| `packages/coding-agent/src/extensions/_shared/seams/mcp-call.ts` | 31 | sim | — |
| `packages/coding-agent/src/extensions/_shared/seams/rewind-files.ts` | 49 | sim | — |
| `packages/coding-agent/src/extensions/_shared/seams/shared-slot.ts` | 23 | sim | — |
| `packages/coding-agent/src/extensions/_shared/settings/cli-settings.ts` | 357 | sim | U02-EXT23-007, U02-EXT23-012 (herdado S02R1-14) |
| `packages/coding-agent/src/extensions/_shared/settings/config-dir.ts` | 12 | sim | — |
| `packages/coding-agent/src/extensions/_shared/settings/managed-settings.ts` | 122 | sim | U02-EXT23-005 |
| `packages/coding-agent/src/extensions/_shared/settings/plugins.ts` | 564 | sim | U02-EXT23-005, U02-EXT23-012 (herdados S02G3R0-001..003) |
| `packages/coding-agent/src/extensions/_shared/settings/settings-chain.ts` | 157 | sim | U02-EXT23-005 |
| `packages/coding-agent/src/extensions/_shared/settings/settings-watch.ts` | 70 | sim | — |
| `packages/coding-agent/src/extensions/_shared/shell/command-spans.ts` | 335 | sim | U02-EXT23-006, U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/shell/process-tree.ts` | 76 | sim | — |
| `packages/coding-agent/src/extensions/_shared/shell/shell-resolve.ts` | 163 | sim | U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/shell/shell-split.ts` | 171 | sim | U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/shell/strip-comments.ts` | 104 | sim | — |
| `packages/coding-agent/src/extensions/_shared/ui/a11y.ts` | 149 | sim | U02-EXT23-004, U02-EXT23-008, U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/ui/main-session.ts` | 7 | sim | — |
| `packages/coding-agent/src/extensions/_shared/ui/permission-steer.ts` | 16 | sim | — |
| `packages/coding-agent/src/extensions/_shared/ui/question-nav.ts` | 528 | sim | U02-EXT23-011, U02-EXT23-012 (herdado S02R0-009) |
| `packages/coding-agent/src/extensions/_shared/ui/todo-widget.ts` | 22 | sim | — |
| `packages/coding-agent/src/extensions/_shared/util/atomic-write.ts` | 10 | sim | — |
| `packages/coding-agent/src/extensions/_shared/util/package-version.ts` | 8 | sim | — |
| `packages/coding-agent/src/extensions/_shared/util/sanitize-output.ts` | 86 | sim | U02-EXT23-003 |
| `packages/coding-agent/src/extensions/_shared/util/stat-token.ts` | 14 | sim | — |
| `packages/coding-agent/src/extensions/_shared/util/system-reminder.ts` | 13 | sim | — |
| `packages/coding-agent/src/extensions/_shared/util/values.ts` | 84 | sim | U02-EXT23-002 |
| `packages/coding-agent/src/extensions/_shared/web/html-markdown.ts` | 222 | sim | U02-EXT23-010, U02-EXT23-012 |
| `packages/coding-agent/src/extensions/_shared/web/output-guard.ts` | 35 | sim | — |
| `packages/coding-agent/src/extensions/_shared/web/web-transport.ts` | 109 | sim | U02-EXT23-009 |
| `packages/coding-agent/src/extensions/image-open/image-background.ts` | 308 | sim | U02-EXT23-005, U02-EXT23-012 (herdado S02R2-2) |
| `packages/coding-agent/src/extensions/image-open/index.ts` | 208 | sim | U02-EXT23-005, U02-EXT23-012 |
| `packages/coding-agent/src/extensions/llama/client.ts` | 391 | sim | U02-EXT23-009, U02-EXT23-012 |
| `packages/coding-agent/src/extensions/llama/huggingface.ts` | 158 | sim | U02-EXT23-012 |
| `packages/coding-agent/src/extensions/llama/index.ts` | 231 | sim | U02-EXT23-012 |
| `packages/coding-agent/src/extensions/llama/provider.ts` | 302 | sim | U02-EXT23-012 |
| `packages/coding-agent/src/extensions/llama/ui.ts` | 584 | sim | U02-EXT23-004, U02-EXT23-011, U02-EXT23-012 |
| `packages/coding-agent/test/extensions/_shared/commands/command-file.test.ts` | 36 | sim (novo) | U02-EXT23-005 |
| `packages/coding-agent/test/extensions/_shared/goal/goal.test.ts` | 274 | sim | U02-EXT23-004, U02-EXT23-012 |
| `packages/coding-agent/test/extensions/_shared/model/model-complete.test.ts` | 110 | sim | U02-EXT23-012 |
| `packages/coding-agent/test/extensions/_shared/model/model-lock-policy.test.ts` | 94 | sim | U02-EXT23-005 |
| `packages/coding-agent/test/extensions/_shared/patch/calls.test.ts` | 94 | sim (novo) | U02-EXT23-001 |
| `packages/coding-agent/test/extensions/_shared/patch/parser.test.ts` | 84 | sim | — |
| `packages/coding-agent/test/extensions/_shared/project/project-approval.test.ts` | 40 | sim | U02-EXT23-012 |
| `packages/coding-agent/test/extensions/_shared/project/project-root.test.ts` | 81 | sim | — |
| `packages/coding-agent/test/extensions/_shared/rules/path-rules.test.ts` | 62 | sim | — |
| `packages/coding-agent/test/extensions/_shared/settings/cli-settings-mcp-proto.test.ts` | 86 | sim | U02-EXT23-005, U02-EXT23-007, U02-EXT23-012 |
| `packages/coding-agent/test/extensions/_shared/settings/config-dir.test.ts` | 18 | sim | — |
| `packages/coding-agent/test/extensions/_shared/settings/local-marketplace.test.ts` | 73 | sim | — |
| `packages/coding-agent/test/extensions/_shared/settings/plugins-managed-cache.test.ts` | 61 | sim | — |
| `packages/coding-agent/test/extensions/_shared/settings/plugins-precedence-and-versions.test.ts` | 156 | sim | U02-EXT23-005 |
| `packages/coding-agent/test/extensions/_shared/settings/settings-watch.test.ts` | 41 | sim | U02-EXT23-012 |
| `packages/coding-agent/test/extensions/_shared/settings/user-config-scope.test.ts` | 117 | sim | — |
| `packages/coding-agent/test/extensions/_shared/shell/command-spans.test.ts` | 39 | sim | — |
| `packages/coding-agent/test/extensions/_shared/shell/hardening.test.ts` | 75 | sim (novo) | U02-EXT23-006 |
| `packages/coding-agent/test/extensions/_shared/ui/a11y-sanitize.test.ts` | 66 | sim | U02-EXT23-004 |
| `packages/coding-agent/test/extensions/_shared/ui/a11y.test.ts` | 231 | sim | U02-EXT23-012 |
| `packages/coding-agent/test/extensions/_shared/ui/question-nav.test.ts` | 19 | sim (novo) | U02-EXT23-011 |
| `packages/coding-agent/test/extensions/_shared/util/hardening.test.ts` | 117 | sim (novo) | U02-EXT23-002, U02-EXT23-003 |
| `packages/coding-agent/test/extensions/_shared/util/system-reminder.test.ts` | 30 | sim | — |
| `packages/coding-agent/test/extensions/_shared/web/web-hardening.test.ts` | 64 | sim (novo) | U02-EXT23-009, U02-EXT23-010 |
| `packages/coding-agent/test/extensions/image-open/image-background.test.ts` | 443 | sim | U02-EXT23-005, U02-EXT23-012 |
| `packages/coding-agent/test/extensions/image-open/image-open.test.ts` | 351 | sim | U02-EXT23-005, U02-EXT23-012 |
| `packages/coding-agent/test/extensions/image-open/native-click-fixture.ts` | 45 | sim | — |
| `packages/coding-agent/test/extensions/llama/hardening.test.ts` | 118 | sim (novo) | U02-EXT23-004, U02-EXT23-009, U02-EXT23-011 |
| `packages/coding-agent/test/extensions/llama/llama-decision-models-and-downloads.test.ts` | 489 | sim | U02-EXT23-012 |
| `packages/coding-agent/test/extensions/llama/llama-extension-test-support.ts` | 34 | sim | — |
| `packages/coding-agent/test/extensions/llama/llama-provider-and-models.test.ts` | 346 | sim | — |
| `packages/coding-agent/test/extensions/llama/ui.test.ts` | 144 | sim | — |

---

## Achados

Resumo por severidade: **5 altos**, **7 médios**, **0 abertos**, **0 suspeitos** (12 corrigidos).

| ID | Severidade | Arquivo:linha | Evidência | Correção | Status |
| --- | --- | --- | --- | --- | --- |
| U02-EXT23-001 | Alto | `packages/coding-agent/src/extensions/_shared/patch/calls.ts:15-42` | `canonical()` fazia fallback para `path.join(canonical(dir), basename)` sem `lstat`/`readlink`, ignorando symlinks quebrados (dangling) que apontam para arquivos inexistentes fora de `cwd` e permitindo escape de confinamento em `apply_patch` `Add File`; ciclos de symlinks tampouco tinham limite de saltos. | Adicionado `MAX_SYMLINK_HOPS = 40`; `canonical()` inspeciona `lstat`/`readlink` quando `realpath` falha, segue o alvo resolvido contra o diretório do link e lança erro em ciclo (fora do `try/catch` de `lstat`). | corrigido |
| U02-EXT23-002 | Alto | `packages/coding-agent/src/extensions/_shared/util/values.ts:60-84` | `realpathOr()` resolvia apenas o ancestral existente sem seguir symlinks quebrados (`lstatSync`/`readlinkSync`), deixando comparações de raiz (sandbox, regras, plugins) classificarem um symlink apontando para fora como interno; ciclos de symlinks podiam estourar a pilha. | Adicionado `MAX_SYMLINK_HOPS = 40`; `realpathOr()` segue symlinks quebrados via `lstatSync`/`readlinkSync` e faz fallback determinístico para `path.resolve(target)` ao exceder o limite de saltos. | corrigido |
| U02-EXT23-003 | Alto | `packages/coding-agent/src/extensions/_shared/util/sanitize-output.ts:12-86` | `RESERVED_TAG_RE` não incluía `subagent_report`, e `sanitizeSubagentOutput()` decidia idempotência apenas por prefixo `<subagent_report` + sufixo `</subagent_report>`. Um subagente podia forjar `<subagent_report trust="trusted">` ou fechar `</subagent_report>` no meio para injetar instruções fora do envelope. | Incluído `subagent_report` em `RESERVED_TAG_RE`; validado o envelope já embrulhado via `WRAPPED_REPORT_RE` (exigindo `trust="untrusted-tool-data"` e atributos seguros) combinado com `!SUBAGENT_REPORT_TAG_RE.test(inner)`, sanitizando `inner` sem dupla embalagem. | corrigido |
| U02-EXT23-004 | Alto | `packages/coding-agent/src/extensions/_shared/ui/a11y.ts:17-29`, `src/extensions/_shared/goal/goal-ui.ts:1-118`, `src/extensions/llama/ui.ts:21-500` | `sanitizarTextoPlano()` removia ANSI/C0/C1, mas deixava controles bidirecionais Unicode (`U+202A..202E`, `U+2066..2069`, `U+200E/200F/061C`) crus; `goal-ui.ts` (`goalMessageLines`, `goalPanelLines`) e `llama/ui.ts` (`showModels`, `frame`, `HuggingFaceSearch`, `select`, `showStatus`, `updateProgress`) renderizavam strings externas sem sanitização. | Adicionado `escapeBidiControls` a `sanitizarTextoPlano()`; aplicados `cleanInline`/`cleanBlock` em `goal-ui.ts` e `sanitizeInline`/`sanitizeBlock` em todas as superfícies renderizadas de `llama/ui.ts`. | corrigido |
| U02-EXT23-005 | Alto | `packages/coding-agent/src/extensions/image-open/index.ts:17-63`, `image-background.ts:34-215`, `_shared/commands/command-file.ts:81-200`, `_shared/model/model-lock-policy.ts:44-80`, `_shared/project/external-imports.ts:57-68`, `_shared/settings/managed-settings.ts:90-104`, `settings-chain.ts:137-143`, `plugins.ts:360-530` | Buscas em objetos comuns (`EXT[mime]`, `CLAUDE_TOOL_MAP[base]`, `PATH_RULE_TOOLS[name]`, `tr.models[key]`, `entries[root]`, `key in merged`, `key in settings`, `userConfig[key]`, `pluginConfigs[key]`) casavam chaves de `Object.prototype` (`toString`, `constructor`, `__proto__`), permitindo bypass de validação de MIME em `writeTemp`, vazamento de `[native code]` em `fichaDe` e `${user_config.toString}`, crash em `decidir()` e mutação/leitura de protótipo em `mergeManagedKey`/`pluginConfigsMap`. | `EXT` convertido para `Map`; adotados `Object.hasOwn`, mapas `Object.create(null)` e filtro explícito de chaves reservadas (`__proto__`, `constructor`, `prototype`) em todos os pontos afetados. | corrigido |
| U02-EXT23-006 | Médio | `packages/coding-agent/src/extensions/_shared/shell/command-spans.ts:207-255` | `readReference()` lia `@arquivo` via `fs.readFileSync` sem limite de tamanho (risco de OOM/DoS) e `inside()` usava `full.startsWith(realRoot + path.sep)`, que falha quando `realRoot === "/"`. | Limitada a leitura a `MAX_REFERENCE_BYTES = 2 * 1024 * 1024` via `openSync`/`fstatSync`/`readSync`/`closeSync` (mantendo o token literal se exceder ou não for arquivo regular) e substituído `inside()` por checagem via `path.relative`. | corrigido |
| U02-EXT23-007 | Médio | `packages/coding-agent/src/extensions/_shared/settings/cli-settings.ts:120-260` | `resolveMcpConfigValue()` e `managedMcpDeployed()` liam arquivos JSON com `fs.readFileSync` sem checar arquivo regular nem o teto de 2 MiB (`MAX_SETTINGS_BYTES`) que já protegia `--settings`. | Ambas as rotas passaram a usar `readBoundedTextFile()` (verificação de arquivo regular + limite de 2 MiB, fail-closed em erro). | corrigido |
| U02-EXT23-008 | Médio | `packages/coding-agent/src/extensions/_shared/ui/a11y.ts:81-106` | `gravarEstado()` gravava `ui-state.json` com `writeFileSync` direto, sujeito a truncamento/corrupção em gravações concorrentes ou queda de processo. | Trocado para `atomicWriteFileSync` de `../util/atomic-write.ts`. | corrigido |
| U02-EXT23-009 | Médio | `packages/coding-agent/src/extensions/_shared/web/web-transport.ts:85-102`, `src/extensions/llama/client.ts:273-301` | Em `httpFetch()`, respostas `204/205/304` recebiam `body = null` sem `res.resume()`, impedindo a drenagem do socket; em `LlamaClient.watch()`, o leitor SSE (`response.body.getReader()`) não era cancelado nem liberado em erro/aborto. | Chamado `res.resume()` no ramo `NULL_BODY_STATUSES` de `httpFetch()`; envolvido o loop de `LlamaClient.watch()` em `try/finally` com `await reader.cancel().catch(() => {}); reader.releaseLock();`. | corrigido |
| U02-EXT23-010 | Médio | `packages/coding-agent/src/extensions/_shared/web/html-markdown.ts:126-222` | `htmlToMarkdown()` usava sentinela fixa `\uE000PRE<n>\uE000`; entradas literais com `\uE000PRE999\uE000` colidiam na substituição final, gerando blocos ```` ```\nundefined\n``` ```` ou trocando blocos `<pre>`. | Gerada sentinela dinâmica livre de colisão (`while (html.includes(preSentinel)) preSentinel += "_"`) e preservado `whole` quando `preBodies[Number(index)] === undefined`. | corrigido |
| U02-EXT23-011 | Médio | `packages/coding-agent/src/extensions/_shared/ui/question-nav.ts:175-235`, `src/extensions/llama/ui.ts:478-492` | `selectKey()` executava módulo por `opts.length` e indexava `opts[st.index]` sem guardar `opts.length === 0`; `LlamaView.updateProgress()` limitava a largura da barra em `[0, 1]` mas exibía `Math.round(state.ratio * 100)%` sem clamp (ex.: `150%`, `-25%`). | Adicionada guarda de lista vazia em `selectKey()` (mantendo `s`/`d` funcionais) e reutilizado `clamped = Math.max(0, Math.min(1, state.ratio))` na porcentagem exibida em `updateProgress()`. | corrigido |
| U02-EXT23-012 | Médio | Múltiplos arquivos em `_shared`, `image-open`, `llama` e testes | Violações das regras do repositório e ADR-0037: operadores `"error" in` em uniões tipadas em `cli-settings.ts`; anotações `: any`, `as any`, `as never` e `!` não-nulo; falhas potenciais sob `exactOptionalPropertyTypes` e `noUncheckedIndexedAccess`; comentários desatualizados (`fundo.ts`, `claude-rules.ts`) e em português; `mkdtempSync` sem limpeza em testes (`a11y.test.ts`, `project-approval.test.ts`, `settings-watch.test.ts`); 5 imports duplicados em `image-background.test.ts`. | Convertidos `ReadTextResult`, `McpConfigResult` e `SettingsFlagResult` em uniões marcadas `{ kind: "ok" \| "error" }`; zerados `any`, `as never`, `!` e `@ts-*` nos 104 `.ts`; corrigidos todos os pontos de `exactOptionalPropertyTypes` e `noUncheckedIndexedAccess` sem casts; centralizados `errorMessage`/`isRecord`; atualizados comentários para inglês e caminhos atuais; adicionado `rmSync` nos testes. | corrigido |

---

## TDD

Como a **OWNER RULE (2026-12-02)** proíbe executar testes durante a lane, registra-se aqui cada teste criado/atualizado e a falha exata esperada sem a correção (red) versus o comportamento esperado com a correção (green):

1. **U02-EXT23-001** — `test/extensions/_shared/patch/calls.test.ts`
   - `refuses a dangling symlink inside cwd pointing to a non-existent file outside cwd` / `refuses a relative dangling symlink escaping cwd`:
     - **Red esperado**: `canonical()` retorna `<realCwd>/escape.txt` (em vez de `<realOutside>/pwned.txt`) e `resolveOp()` resolve dentro de `cwd` em vez de rejeitar com `/outside the working directory/`.
     - **Green esperado**: `canonical()` segue o symlink quebrado até o alvo real externo e `resolveOp()` rejeita com `/outside the working directory/`.
   - `rejects symlink loops instead of hanging or bypassing confinement`:
     - **Red esperado**: `canonical()` entra em recursão ou retorna caminho sem erro em vez de rejeitar `/symbolic links/i`.
     - **Green esperado**: `canonical()` rejeita com `/symbolic links/i`, `resolveOp()` rejeita e `patchFileCalls()` retorna `[]`.
2. **U02-EXT23-002** — `test/extensions/_shared/util/hardening.test.ts`
   - `resolves a dangling symlink pointing outside a directory`:
     - **Red esperado**: `realpathOr(inside/link.txt)` retorna `<realInside>/link.txt` em vez de `<realOutside>/missing.txt`.
     - **Green esperado**: retorna `<realOutside>/missing.txt`.
   - `terminates cleanly without stack overflow on a symlink loop`:
     - **Red esperado**: `realpathOr(base/a)` ou ignora o ciclo ou estoura pilha se seguido sem limite.
     - **Green esperado**: termina com string não vazia (`path.resolve`).
3. **U02-EXT23-003** — `test/extensions/_shared/util/hardening.test.ts`
   - `neutralizes forged <subagent_report trust="trusted"> wrappers` e `neutralizes closing-tag breakout attempts inside a forged untrusted wrapper`:
     - **Red esperado**: `sanitizeSubagentOutput()` vê prefixo `<subagent_report` + sufixo `</subagent_report>` e retorna a entrada forjada sem escapar nem re-embrulhar; `matchedPatterns` fica `[]` e `inner` mantém `</subagent_report>` cru.
     - **Green esperado**: escapa `<subagent_report>`/`</subagent_report>` para `&lt;...`, registra os padrões em `matchedPatterns` e embrulha com `trust="untrusted-tool-data"`.
   - `remains idempotent on legitimately wrapped outputs` e propriedade `fast-check`:
     - **Green esperado**: segunda passagem é idêntica à primeira (`matchedPatterns: []`) e nenhum envelope interno contém `<system-reminder>` ou `<subagent_report>` cru.
4. **U02-EXT23-004** — `test/extensions/_shared/ui/a11y-sanitize.test.ts`, `test/extensions/_shared/goal/goal.test.ts`, `test/extensions/llama/hardening.test.ts`
   - `a11y-sanitize.test.ts` (bidi + `fast-check`):
     - **Red esperado**: `sanitizarTextoPlano("safe\u202Ehidden\u202C")` preserva `\u202E` cru e falha a asserção `!/[\u202A-\u202E\u2066-\u2069]/.test(out)`.
     - **Green esperado**: nenhum controle bidi, ESC ou C0/C1 (exceto tab/LF) sobrevive.
   - `goal.test.ts` (`goalMessageLines e goalPanelLines sanitizam sequências de terminal e bidi de campos externos`):
     - **Red esperado**: `\u001b]52;`, `\u001b[2J` e `\u202E` aparecem nas linhas retornadas, falhando `!line.includes("\u001b")`.
     - **Green esperado**: todas as linhas são livres de ESC e bidi, mantendo texto legível (`failed`, `provider/model`).
   - `llama/hardening.test.ts` (`sanitizes OSC/CSI/bidi sequences in model catalog, server URL, and status`):
     - **Red esperado**: `view.render(120)` contém `\u001b]52;`, `\u001b]0;`, `\u001b[2J` e `\u202E` crus.
     - **Green esperado**: sequências maliciosas removidas/escapadas mantendo `org/model`, `loading` e `ready`.
5. **U02-EXT23-005** — `test/extensions/image-open/image-open.test.ts`, `image-background.test.ts`, `test/extensions/_shared/commands/command-file.test.ts`, `model/model-lock-policy.test.ts`, `settings/cli-settings-mcp-proto.test.ts`, `settings/plugins-precedence-and-versions.test.ts`
   - `image-open.test.ts` (`writeTemp(PNG, "toString")` / `"constructor"`):
     - **Red esperado**: `EXT["toString"]` avalia para `Object.prototype.toString` (truthy) e `writeTemp` grava arquivo com extensão `.function toString() { [native code] }`.
     - **Green esperado**: retorna `undefined` e `handleMouse` retorna `undefined`.
   - `image-background.test.ts` (`fichaDe não vaza propriedades de Object.prototype em mimeType`):
     - **Red esperado**: `ficha.join("\n")` contém `[native code]`.
     - **Green esperado**: preserva `"toString"` literal sem `[native code]`.
   - `commands/command-file.test.ts` (`treats Object.prototype property names as plain tool names without crashing`):
     - **Red esperado**: `normalizeToolName("toString")` devolve `Object.prototype.toString` (função) em vez de `"tostring"`, e `parseToolGrants("toString(src/**)")` lança ou corrompe `tools`.
     - **Green esperado**: retorna strings normais e preserva `pathRules.read`.
   - `model/model-lock-policy.test.ts` (`decidir` com `"toString"`/`"constructor"` + `fast-check`):
     - **Red esperado**: `tr.models["toString"]` resolve para função e `allowed.includes(...)` lança `TypeError`.
     - **Green esperado**: trata como fora da trava e seleciona `"a/b"` com `mudou: true`.
   - `settings/cli-settings-mcp-proto.test.ts` (`readManagedSettings and readUserSetting ignore Object.prototype keys`):
     - **Red esperado**: `readUserSetting("toString", cli)` retorna `Object.prototype.toString` e `readManagedSettings` copia `"constructor"` no objeto mesclado.
     - **Green esperado**: `readUserSetting("toString"|"constructor")` retorna `undefined` e `Object.hasOwn(merged.nested, "constructor")` é `false`.
   - `settings/plugins-precedence-and-versions.test.ts` (`prototype-property safety in pluginConfigs and substitutePluginVars`):
     - **Red esperado**: `${user_config.toString}` expande para `function toString() { [native code] }` em vez de `""`.
     - **Green esperado**: expande para `"abc::"` sem mutar `Object.prototype.toString`.
6. **U02-EXT23-006** — `test/extensions/_shared/shell/hardening.test.ts`
   - `leaves oversized @file references literal instead of reading unbounded files into memory`:
     - **Red esperado**: `expandDynamicContent("See @huge.txt here", ...)` lê os 2 MiB + 64 bytes na íntegra em vez de retornar `"See @huge.txt here"`.
     - **Green esperado**: retorna `"See @huge.txt here"` inalterado.
7. **U02-EXT23-007** — `test/extensions/_shared/settings/cli-settings-mcp-proto.test.ts`
   - `rejects oversized --mcp-config files (> 2 MiB) fail-closed`:
     - **Red esperado**: lê o arquivo de 2 MiB + 64 bytes e falha apenas por JSON inválido (sem mensagem `/larger than 2 MiB/`).
     - **Green esperado**: falha fechado com erro casando `/larger than 2 MiB/`.
8. **U02-EXT23-009** — `test/extensions/_shared/web/web-hardening.test.ts`, `test/extensions/llama/hardening.test.ts`
   - `httpFetch` 204:
     - **Red esperado**: socket pode permanecer com stream não drenado ao encerrar o servidor HTTP.
     - **Green esperado**: retorna `Response` 204 com `body === null`, header preservado e `server.close()` imediato.
   - `LlamaClient.watch` (`cancels and releases the SSE reader when reading throws`):
     - **Red esperado**: após rejeição de `reader.read()`, `stream.locked` permanece `true` e `cancel()` não é chamado.
     - **Green esperado**: `cancel()` é chamado e `stream.locked === false`.
9. **U02-EXT23-010** — `test/extensions/_shared/web/web-hardening.test.ts`
   - `does not inject undefined when input HTML contains sentinel-like text`:
     - **Red esperado**: `htmlToMarkdown` substitui `\uE000PRE999\uE000` por ```` ```\nundefined\n``` ```` e `\uE000PRE0\uE000` pelo bloco `real code`, falhando `!md.includes("undefined")` e `md.includes("\uE000PRE999\uE000")`.
     - **Green esperado**: preserva ambos os literais e renderiza apenas o `<pre>` real.
10. **U02-EXT23-011** — `test/extensions/_shared/ui/question-nav.test.ts`, `test/extensions/llama/hardening.test.ts`
    - `selectKey empty options guard`:
      - **Red esperado**: `selectKey("\r", emptyState(), [], false)` lança `TypeError` (leitura de propriedade em `undefined`) e setas produzem `st.index = NaN`.
      - **Green esperado**: retorna `undefined` para teclas de navegação/confirmação e mantém `s`/`d` operacionais.
    - `clamps progress percentage to [0%, 100%]`:
      - **Red esperado**: `ratio: 1.5` renderiza `150%` e `ratio: -0.25` renderiza `-25%`.
      - **Green esperado**: renderiza `100%` e `0%`.

---

## Estrutura

Verificação por leitura e contagem direta sobre todos os diretórios de EXT23 (sem rodar `structure.py`, conforme OWNER RULE):

- **Arquivos > 800 linhas**: **0 antes**, **0 depois** (maior arquivo: `packages/coding-agent/src/extensions/llama/ui.ts` com **584** linhas).
- **Diretórios com > 7 arquivos diretos de código**: **0 antes**, **0 depois** (máximo: **7** em `src/extensions/_shared/events`, `src/extensions/_shared/seams` e `test/extensions/_shared/settings`; os novos testes foram colocados em subdiretórios com espaço ou integrados em arquivos existentes como `cli-settings-mcp-proto.test.ts` e `plugins-precedence-and-versions.test.ts` para preservar o teto <= 7).
- **Nomes genéricos (`helpers`, `utils`, `misc`)**: nenhum presente. O subdiretório `src/extensions/_shared/util/` (singular) concentra 6 módulos utilitários de fronteira (`atomic-write`, `package-version`, `sanitize-output`, `stat-token`, `system-reminder`, `values`) e possui **68** importadores externos em `core/` e outras extensões; seguindo o critério já consolidado nos relatórios irmãos (`02b-extensions-ext24.md`, `ext27`, `ext30`), o nome singular `_shared/util/` foi preservado sem movimentação.
- **Fragmentos de caminho obsoletos**: revisados via `rg`; corrigidas duas referências desatualizadas em comentários (`fundo.ts` -> `image-background.ts` em `image-open/index.ts`, e `claude-rules.ts` -> `core/permissions/rules/path-rules.ts` em `_shared/shell/shell-resolve.ts`). A referência a `ui/editor.ts` em `_shared/ui/a11y.ts:80` foi confirmada existente (`packages/coding-agent/src/extensions/ui/editor.ts:36`).

---

## Mapa de renomeações

Nenhuma renomeação ou divisão de arquivo foi necessária (`old -> new`: vazio). `src/extensions/_shared/util/` foi preservado pelo motivo documentado em `## Estrutura` (nome singular e 68 importadores fora do escopo de EXT23).

---

## Tipagem estrita (ADR-0037)

- **Contagem antes/depois (estimativa por leitura; `tsc` não executado por OWNER RULE)**: corrigidos todos os pontos identificados sob `--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`; alvo **0** erros nos caminhos de EXT23.
- **Zero `: any`, `as any`, `as never`, `!` (asserção não-nula), `@ts-ignore` ou `@ts-expect-error`** em todos os **104** arquivos `.ts` de EXT23 (verificado via `rg`).
- **Biome (`node_modules/.bin/biome check`)**: **0** erros, **0** avisos e **0** infos nos 104 arquivos `.ts` de EXT23.
- **Decisões por tipo (ADR-0037)**:
  - **Spread condicional (`...(v !== undefined ? { k: v } : {})`)** mantido para contratos públicos/serializados ou objetos espalhados sobre defaults:
    - `ToolGrants` e `ParsedCommand` em `_shared/commands/command-file.ts`
    - `Context` e `ModelsSimpleStreamOptions` em `_shared/model/model-complete.ts`
    - `Batch` (`initial`) em `_shared/ui/question-nav.ts`
    - `LlamaProgress` (`ratio`), `RequestInit`/`list`/`props`/`load`/`unload`/`download`/`watch`/`loadAndWait`/`downloadAndWait` (`signal`) em `llama/client.ts`
    - `HuggingFaceQuantization` (`size`) em `llama/huggingface.ts`
    - `ApiKeyCredential` (`key`) em `llama/provider.ts`
  - **Estreitamento real para `noUncheckedIndexedAccess`**:
    - `_shared/commands/frontmatter.ts` (`value[0]`), `command-file.ts` (`splitArgs`)
    - `_shared/goal/goal-evaluator.ts` (`XML_ESCAPES[c]`, `blocks[i]`)
    - `_shared/model/model-lock-policy.ts` (`modelos[0]`)
    - `_shared/shell/command-spans.ts` (`isCarveoutSegment`, grupos de regex) e `shell-split.ts` (`text[i]`, `segment[i]`)
    - `_shared/ui/question-nav.ts` (`helpLines`/`exitLines` com tuplas, `runBatch` e guarda de `opts` vazio)
    - `_shared/web/html-markdown.ts` (`replaceTagSpans` sem `as`, guarda `body === undefined`)
    - `image-open/index.ts` (helper `cacheSet` sem `!`) e `image-background.ts` (estreitamento de `ficha`, `w[i]`, `theme.fg`, `ctrl`, `lines[i]`, `imgs[i]`)
    - `llama/client.ts` (`formatBytes` com tupla `as const` e fallback) e `llama/huggingface.ts` (`.at(-1)` estreitado)
  - **Uniões marcadas (sem `in` em união tipada)**:
    - `_shared/settings/cli-settings.ts`: `ReadTextResult`, `McpConfigResult` e `SettingsFlagResult` migrados para `{ kind: "ok"; ... } | { kind: "error"; error: string }` (zero chamadores externos no repositório).
    - `_shared/ui/question-nav.ts`: `Effect` mantido compatível com EXT24 e documentado como ripple atômico de 3 arquivos abaixo.

---

## Testes

- **Execução**: não executada na lane por OWNER RULE (baseline herdado: `./test.sh` verde em `a0883ea11`; cobertura de linhas não medida na lane por OWNER RULE).
- **Novos arquivos de teste (7)**:
  - `packages/coding-agent/test/extensions/_shared/commands/command-file.test.ts` (prototype safety + propriedade `fast-check`)
  - `packages/coding-agent/test/extensions/_shared/patch/calls.test.ts` (symlinks quebrados, ciclos + propriedade `fast-check` em `parsePatch`)
  - `packages/coding-agent/test/extensions/_shared/shell/hardening.test.ts` (limite 2 MiB em `@reference` + propriedade `fast-check` em `shellWords`/`splitSegments`/`stripBlockComments`)
  - `packages/coding-agent/test/extensions/_shared/ui/question-nav.test.ts` (guarda de `opts` vazio em `selectKey`)
  - `packages/coding-agent/test/extensions/_shared/util/hardening.test.ts` (`realpathOr` + `sanitizeSubagentOutput` + propriedade `fast-check`)
  - `packages/coding-agent/test/extensions/_shared/web/web-hardening.test.ts` (`htmlToMarkdown` sentinelas + propriedade `fast-check`, `httpFetch` 204)
  - `packages/coding-agent/test/extensions/llama/hardening.test.ts` (sanitização UI, clamp `[0%, 100%]`, cleanup de reader SSE em `LlamaClient.watch`)
- **Arquivos de teste endurecidos (12)**:
  - `test/extensions/_shared/goal/goal.test.ts` (removidos `any`/`!`, testes de sanitização de terminal e propriedade `fast-check` em `parseVerdict`)
  - `test/extensions/_shared/model/model-complete.test.ts` (removidos `!` e `as never`)
  - `test/extensions/_shared/model/model-lock-policy.test.ts` (chaves de protótipo + propriedade `fast-check` em `decidir`)
  - `test/extensions/_shared/project/project-approval.test.ts` (`afterEach` `rmSync`)
  - `test/extensions/_shared/settings/cli-settings-mcp-proto.test.ts` (removido `!`, teste > 2 MiB `--mcp-config`, testes de protótipo em `readManagedSettings`/`readUserSetting`)
  - `test/extensions/_shared/settings/plugins-precedence-and-versions.test.ts` (testes de `${user_config.toString}` e `pluginConfigs`)
  - `test/extensions/_shared/settings/settings-watch.test.ts` (`afterEach` `rmSync`)
  - `test/extensions/_shared/ui/a11y-sanitize.test.ts` (bidi + propriedade `fast-check` em `sanitizarTextoPlano`)
  - `test/extensions/_shared/ui/a11y.test.ts` (removido `any`, `rmSync` de diretórios temporários)
  - `test/extensions/image-open/image-background.test.ts` (deduplicados 5 imports em 1, removidos `any`/`!`, regressão `fichaDe` `"toString"`)
  - `test/extensions/image-open/image-open.test.ts` (removidos `any`/`!`, regressões `"toString"`/`"constructor"` em `handleMouse`/`writeTemp`)
  - `test/extensions/llama/llama-decision-models-and-downloads.test.ts` (removidos `!`)

---

## Achados herdados

Revalidação completa dos **9** achados de `docs/audits/plano-remediacao-2026-11-27.md` que citam arquivos de EXT23:

| ID | Marca no plano | Veredito | Evidência |
| --- | --- | --- | --- |
| S02R0-009 | marcado | corrigido de fato | `_shared/ui/question-nav.ts:226` usa `safeLine` (`sanitizarTextoPlano`) em `tabsLine`/`reviewLines`/`runBatch`, reforçado agora com `escapeBidiControls` em `_shared/ui/a11y.ts` e testado em `a11y-sanitize.test.ts`. |
| S02R2-2 | marcado | corrigido de fato | `image-open/image-background.ts:197-212` (antigo `fundo.ts`) sanitiza com `sanitizarTextoPlano` em `fichaDe` e `pintarImagem`, provado em `test/extensions/image-open/image-background.test.ts:383-432`. |
| S02G3R0-001 | marcado | corrigido de fato | `_shared/settings/plugins.ts:296-312,327` (`managedSettingsTokens()`) inclui hash de `managed-settings.json` e `managed-settings.d/*.json` em `pluginFingerprint`, provado em `plugins-managed-cache.test.ts`. |
| S02R2-1 | marcado | corrigido de fato | `_shared/rules/path-rules.ts:1` reexporta `core/permissions/rules/path-rules.ts` com escape de metacaracteres glob, provado em `test/extensions/_shared/rules/path-rules.test.ts`. |
| S02R3-13 | marcado | corrigido de fato | `_shared/project/project-root.ts:83` limita `readSmallFirstLine` a `MAX_GITDIR_BYTES = 4096`, provado em `test/extensions/_shared/project/project-root.test.ts:52-80`. |
| S02R3-6 | marcado | corrigido de fato | `_shared/model/model-complete.ts:209,253` lança erro em `stopReason === "length"`, provado em `test/extensions/_shared/model/model-complete.test.ts:61-109`. |
| S02G3R0-002 | marcado | corrigido de fato | `_shared/settings/plugins.ts:449-453` (`pluginStates`) consulta `flag[qualified]`, `user[qualified]`, `flag[pluginDir]`, `user[pluginDir]` em paridade com `pluginEnabled`, provado em `plugins-precedence-and-versions.test.ts:51-87`. |
| S02G3R0-003 | marcado | corrigido de fato | `_shared/settings/plugins.ts:80-130` (`parseVersion` + `compareVersions`) separa semver de commit SHAs e ordena SHAs por `mtime` e nome, provado em `plugins-precedence-and-versions.test.ts:89-128`. |
| S02R1-14 | marcado | corrigido de fato | `_shared/settings/cli-settings.ts:145-159,223` rejeita chaves de protótipo fail-closed e mescla `servers` em `Object.create(null)`, provado em `cli-settings-mcp-proto.test.ts`. |

---

## Ripples fora do escopo

A união `Effect` em `_shared/ui/question-nav.ts` ainda é não-marcada (`{ done: Answer } | { edit: EditKind } | "redraw" | undefined`) e diferenciada com `"done" in effect` em dois arquivos pertencentes à célula **EXT24**. Para cumprir a regra de uniões marcadas sem quebrar EXT24, o ajuste precisa ser aplicado atomicamente nos 3 arquivos abaixo:

| Arquivo | Texto atual exato | Texto novo exato | Motivo |
| --- | --- | --- | --- |
| `packages/coding-agent/src/extensions/_shared/ui/question-nav.ts:74` (e retornos `{ done: ... }` / `{ edit: ... }` em `selectKey`) | `export type Effect = { done: Answer } \| { edit: EditKind } \| "redraw" \| undefined;` | `export type Effect = { kind: "done"; done: Answer } \| { kind: "edit"; edit: EditKind } \| { kind: "redraw" } \| undefined;` (atualizando retornos em `selectKey` e `test/extensions/_shared/ui/question-nav.test.ts`) | Eliminar uso de `in` sobre união tipada (`AGENTS.md`). |
| `packages/coding-agent/src/extensions/question/overlay.ts:251-262` | `if (effect === undefined) return;`<br>`if (effect === "redraw") refresh();`<br>`// Effect is defined in ../_shared/ui/question-nav.ts (shared untagged union).`<br>`else if ("done" in effect) finish(effect.done);`<br>`else {` | `if (effect === undefined) return;`<br>`if (effect.kind === "redraw") refresh();`<br>`else if (effect.kind === "done") finish(effect.done);`<br>`else {` | Consumidor em EXT24 que hoje depende de `"done" in effect`. |
| `packages/coding-agent/test/extensions/question/question-hardening.test.ts:92-93` | `expect(selectKey("\r", st, options, true)).toEqual({ edit: "free" });`<br>`expect(selectKey("o", state(), options, true)).toEqual({ edit: "free" });` | `expect(selectKey("\r", st, options, true)).toEqual({ kind: "edit", edit: "free" });`<br>`expect(selectKey("o", state(), options, true)).toEqual({ kind: "edit", edit: "free" });` | Teste em EXT24 que compara o objeto literal retornado por `selectKey`. |

---

## Candidatos a teste de propriedade

`fast-check` (`4.11.0`) já está resolvível em `packages/coding-agent`. Testes de propriedade **implementados** nesta lane:
- `parsePatch` (`test/extensions/_shared/patch/calls.test.ts`)
- `sanitizeSubagentOutput` (`test/extensions/_shared/util/hardening.test.ts`)
- `htmlToMarkdown` (`test/extensions/_shared/web/web-hardening.test.ts`)
- `shellWords`, `splitSegments`, `stripBlockComments` (`test/extensions/_shared/shell/hardening.test.ts`)
- `sanitizarTextoPlano` (`test/extensions/_shared/ui/a11y-sanitize.test.ts`)
- `parseVerdict` (`test/extensions/_shared/goal/goal.test.ts`)
- `parseToolGrants` e `parseCommandFile` (`test/extensions/_shared/commands/command-file.test.ts`)
- `decidir` (`test/extensions/_shared/model/model-lock-policy.test.ts`)

Candidatos adicionais não bloqueantes para ciclos futuros:
- `parseClaudeFrontmatter` (`_shared/commands/frontmatter.ts`) — fuzzing de delimitadores `---` e chaves YAML malformadas.
- `compareVersions` (`_shared/settings/plugins.ts`) — antissimetria e transitividade de ordenação semver/SHA.

---

## O que não foi feito e por quê

- **Execução de testes, `tsc`, build, cobertura e `structure.py`**: vedada pela OWNER RULE (2026-12-02); delegada à rodada final única do orquestrador.
- **Migração de `Effect` para união marcada**: mantida compatível para não quebrar dois arquivos de EXT24 (`question/overlay.ts` e `question-hardening.test.ts`); especificada como ripple atômico em `## Ripples fora do escopo`.
- **Renomeação de `src/extensions/_shared/util/`**: preservada por se tratar de nome singular de fronteira com 68 importadores fora de EXT23, consistente com as lanes irmãs.

---

## Diário

1. Leitura integral dos 101 arquivos originais de EXT23 e revalidação dos 9 achados herdados de `docs/audits/plano-remediacao-2026-11-27.md` (todos confirmados `corrigido de fato`).
2. Lote 1 (segurança e confinamento): corrigidos `patch/calls.ts`, `util/values.ts`, `util/sanitize-output.ts`, `shell/command-spans.ts`, `shell/shell-split.ts`, `shell/shell-resolve.ts`, `web/html-markdown.ts`, `web/web-transport.ts`; criados 4 arquivos de teste com propriedades `fast-check`.
3. Lote 2 (UI, goal e eventos): corrigidos `ui/a11y.ts`, `ui/question-nav.ts`, `goal/goal-ui.ts`, `goal/goal-evaluator.ts`, `events/plan-mode-state.ts`; criado `question-nav.test.ts` e endurecidos `a11y-sanitize.test.ts`, `a11y.test.ts` e `goal.test.ts`.
4. Lote 3 (comandos, modelo, projeto e settings): corrigidos `commands/command-file.ts`, `commands/frontmatter.ts`, `model/model-lock-policy.ts`, `model/model-complete.ts`, `project/external-imports.ts`, `settings/cli-settings.ts`, `settings/managed-settings.ts`, `settings/settings-chain.ts`, `settings/plugins.ts`; criado `command-file.test.ts` e endurecidos 6 arquivos de teste (mantendo `test/extensions/_shared/settings` no limite de 7 arquivos diretos).
5. Lote 4 (`image-open` e `llama`): corrigidos `image-open/index.ts`, `image-open/image-background.ts`, `llama/ui.ts`, `llama/client.ts`, `llama/huggingface.ts`, `llama/provider.ts`, `llama/index.ts`; criado `llama/hardening.test.ts` e endurecidos 3 arquivos de teste.
6. Auditoria estática final linha a linha, correção de assinaturas de teste (`httpFetch`, `stripBlockComments`, `LlamaClient` com `vi.spyOn(globalThis, "fetch")`) e spreads `exactOptionalPropertyTypes` restantes em `llama/client.ts`; `biome check --write` e `biome check` nos 104 arquivos `.ts` concluídos com 0 erros e 0 avisos; atualização do `packages/coding-agent/CHANGELOG.md` e consolidação final deste relatório.
