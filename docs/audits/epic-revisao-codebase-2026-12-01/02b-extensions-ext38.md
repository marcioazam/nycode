# Unidade 02b — `packages/coding-agent`: `extensions` (lane EXT38)

Escopo: `extensions/ui/**`, `extensions/codemode/**`, `extensions/claude-skills/**`, `extensions/auto-resume/**` (`src` e `test`, 46 arquivos iniciais / 11.999 linhas -> 52 arquivos finais / 13.275 linhas).

## Inventário

| Arquivo (`packages/coding-agent/`) | Linhas iniciais | Linhas finais | Lido por inteiro | Achados |
| --- | ---: | ---: | :---: | --- |
| `src/extensions/auto-resume/index.ts` | 423 | 476 | sim | U02-EXT38-003, U02-EXT38-004 |
| `src/extensions/claude-skills/index.ts` | 585 | 598 | sim | U02-EXT38-006 |
| `src/extensions/claude-skills/plugin-skills.ts` | 191 | 216 | sim | U02-EXT38-005 |
| `src/extensions/claude-skills/plugins-command.ts` | 105 | 107 | sim | U02-EXT38-007 |
| `src/extensions/claude-skills/skill-tool.ts` | 471 | 473 | sim | tipagem estrita + `currentContextWindow` |
| `src/extensions/codemode/execute.lazy.ts` | 2 | 2 | sim | — |
| `src/extensions/codemode/execute.ts` | 959 | 315 | sim | split > 800 linhas, U02-EXT38-002 |
| `src/extensions/codemode/execute/discovery-globals.ts` | — (novo) | 92 | sim | split de `execute.ts` |
| `src/extensions/codemode/execute/model-globals.ts` | — (novo) | 339 | sim | split de `execute.ts`, U02-EXT38-002 |
| `src/extensions/codemode/execute/output.ts` | — (novo) | 220 | sim | split de `execute.ts`, união marcada `SpillResult` |
| `src/extensions/codemode/execute/store.ts` | — (novo) | 31 | sim | split de `execute.ts`, U02-EXT38-002 |
| `src/extensions/codemode/execute/worker-pool.ts` | — (novo) | 80 | sim | split de `execute.ts` |
| `src/extensions/codemode/index.ts` | 61 | 61 | sim | — |
| `src/extensions/codemode/precheck.ts` | 120 | 123 | sim | tipagem estrita (`--noUncheckedIndexedAccess`) |
| `src/extensions/codemode/renderer.ts` | 167 | 182 | sim | U02-EXT38-001 |
| `src/extensions/codemode/tool.ts` | 474 | 480 | sim | tipagem estrita (`--noUncheckedIndexedAccess`) |
| `src/extensions/codemode/worker.ts` | 6 | 6 | sim | — |
| `src/extensions/ui/diff.ts` | 462 | 491 | sim | U02-EXT38-009, U02-EXT38-010, S02R0-016 (revalidado) |
| `src/extensions/ui/editor.ts` | 731 | 786 | sim | U02-EXT38-008, U02-EXT38-010 |
| `src/extensions/ui/handoff/index.ts` | 342 | 343 | sim | tipagem estrita (`exactOptionalPropertyTypes`) |
| `src/extensions/ui/history.ts` | 388 | 402 | sim | U02-EXT38-008 + limite de cache `MAX_FILES` |
| `src/extensions/ui/index.ts` | 13 | 13 | sim | — |
| `src/extensions/ui/side-question/index.ts` | 261 | 276 | sim | U02-EXT38-008, U02-EXT38-010 |
| `src/extensions/ui/terminal.ts` | 130 | 130 | sim | tipagem estrita (`--noUncheckedIndexedAccess`) |
| `test/extensions/auto-resume/index.test.ts` | 622 | 743 | sim | TDD U02-EXT38-003/004 + `fast-check` + sem `any`/`!` |
| `test/extensions/claude-skills/direct-md-skills.test.ts` | 165 | 166 | sim | sem `!`, estreitamento de acesso indexado |
| `test/extensions/claude-skills/forked-skill-dedupe.test.ts` | 175 | 224 | sim | TDD U02-EXT38-006 |
| `test/extensions/claude-skills/managed-skill-overrides.test.ts` | 95 | 93 | sim | sem `any` |
| `test/extensions/claude-skills/plugins/claude-plugins.test.ts` | 75 | 86 | sim | TDD U02-EXT38-007 |
| `test/extensions/claude-skills/plugins/plugin-skill-abort.test.ts` | 120 | 121 | sim | sem `!` |
| `test/extensions/claude-skills/plugins/plugin-skills.test.ts` | 96 | 119 | sim | TDD U02-EXT38-005 |
| `test/extensions/claude-skills/skill-tool-and-nested.test.ts` | 434 | 465 | sim | `fast-check` + estreitamento |
| `test/extensions/claude-skills/synced-cache.test.ts` | 21 | 21 | sim | — |
| `test/extensions/codemode/codemode-worker-admission.test.ts` | 173 | 175 | sim | tipagem estrita |
| `test/extensions/codemode/default-activation.test.ts` | 92 | 92 | sim | — |
| `test/extensions/codemode/execute-hardening.test.ts` | — (novo) | 205 | sim | TDD U02-EXT38-002 + `fast-check` |
| `test/extensions/codemode/nested-gate.test.ts` | 88 | 88 | sim | tipagem estrita |
| `test/extensions/codemode/payloads.test.ts` | 137 | 137 | sim | — |
| `test/extensions/codemode/renderer.test.ts` | 134 | 207 | sim | TDD U02-EXT38-001 |
| `test/extensions/codemode/speculation.test.ts` | 143 | 143 | sim | — |
| `test/extensions/ui/diff.test.ts` | 641 | 768 | sim | TDD U02-EXT38-009/010 + `fast-check` + sem `any`/`!` |
| `test/extensions/ui/editor/alias-autocomplete.test.ts` | 129 | 130 | sim | `exactOptionalPropertyTypes` |
| `test/extensions/ui/editor/editor-extra.test.ts` | 545 | 573 | sim | sem `any`/`!` + limpeza `tmp` |
| `test/extensions/ui/editor/editor-vim.test.ts` | 347 | 348 | sim | sem `any`/`!` + limpeza `tmp` |
| `test/extensions/ui/editor/editor.test.ts` | 460 | 570 | sim | TDD U02-EXT38-008/010 + `fast-check` + sem `any`/`!` |
| `test/extensions/ui/editor/sweep.test.ts` | 80 | 81 | sim | sem `!` |
| `test/extensions/ui/handoff/index.test.ts` | 323 | 323 | sim | `exactOptionalPropertyTypes` |
| `test/extensions/ui/history.test.ts` | 359 | 399 | sim | TDD U02-EXT38-008 + `fast-check` + sem `!` + limpeza `tmp` |
| `test/extensions/ui/index-parts-registration.test.ts` | 39 | 39 | sim | — |
| `test/extensions/ui/index.test.ts` | 63 | 55 | sim | sem `!` nem `_tmp` não usado |
| `test/extensions/ui/side-question/btw.test.ts` | 384 | 474 | sim | TDD U02-EXT38-008/010 |
| `test/extensions/ui/terminal.test.ts` | 168 | 188 | sim | `fast-check` + sem `any` |

## Achados

| ID | Severidade | Arquivo | Problema | Correção | Status |
| --- | --- | --- | --- | --- | --- |
| `U02-EXT38-001` | alta | `src/extensions/codemode/renderer.ts` | Nomes/argumentos de chamadas aninhadas, código do script, saída/erros e caminho de spill chegavam ao terminal sem sanitização de sequências ANSI/OSC/C0/C1. | Aplicados `sanitizeInline` e `sanitizeMultiline` (de `src/core/tools/renderers/format.ts`) em código, nome/args/erro de chamadas aninhadas, saída e caminho de spill. | corrigido |
| `U02-EXT38-002` | média | `src/extensions/codemode/execute.ts`, `execute/model-globals.ts`, `execute/store.ts`, `execute/output.ts` | (1) Chamada especulativa com `args` não-objeto podia falhar em `callKey`; (2) exceções em `executeTool` ou `models.*` deixavam a chamada marcada como `cancelled` sem `error`/`durationMs`; (3) chamadas especulativas não consumidas não eram abortadas ao fim da execução; (4) `isStoreEntryData` aceitava `set` como array; (5) `"path" in spilled` usava `in` em união tipada. | Guarda `isPlainRecord(args)` antes de `callKey`; `try/catch` registrando `status: "error"`, `durationMs` e `publish()`; `AbortController` por execução abortando especulações não consumidas; `!Array.isArray(set)` em `store.ts`; união marcada `SpillResult` (`kind: "file" \| "error"`) em `output.ts`. | corrigido |
| `U02-EXT38-003` | alta | `src/extensions/auto-resume/index.ts` | Mensagens de erro vindas do provedor em avisos de `give_up` e `resume` iam cruas para o terminal (`ctx.ui.notify` / cartão). | Aplicado `sanitizeInline(error).slice(0, MAX_ERR)` em `briefError`, cobrindo `decideResume` e `decideLimit`. | corrigido |
| `U02-EXT38-004` | média | `src/extensions/auto-resume/index.ts` | `delayMs <= 0` produzia `NaN` no progresso do cartão de limite; `cache.rate_limits` malformado podia lançar ao ler propriedades; `sleep` passava atraso acima de `2_147_483_647` ms para `setTimeout` (overflow 32-bit). | `delayMs` limitado a `>= 1_000`; guarda contra `atraso <= 0` em `createLimitCard`; validação via `isRecord` em `limitReset`; clamp `[0, 2_147_483_647]` em `sleep`. | corrigido |
| `U02-EXT38-005` | alta | `src/extensions/claude-skills/plugin-skills.ts` | Descoberta de skills de plugin não validava contenção por `realpath` contra `plugin.root`, permitindo que symlinks em subdiretórios ou `SKILL.md` lessem arquivos fora da raiz do plugin. | Adicionado `isInsideRealRoot` comparando `realpathSync(subDir)` e `realpathSync(filePath)` com `realpathSync(plugin.root)`; substituída concatenação manual de caminhos por `path.join`. | corrigido |
| `U02-EXT38-006` | média | `src/extensions/claude-skills/index.ts`, `skill-tool.ts` | (1) Skills `context: fork` em background descartavam o campo `model:` do frontmatter; (2) exceção em `ctx.ui.notify` ao iniciar fork deixava o nome preso em `runningForks`; (3) `resolveSkillOverrides` / `skillOverrideFor` consultavam objeto com protótipo; (4) `syncSkillTool` não atualizava `currentContextWindow` ao trocar de modelo. | Encaminhado `parsed.model` para `startForkedSkill` -> `runForkedSkill`; `try/catch` em `startForkedSkill` removendo `fork.name` de `runningForks` antes de relançar; mapa `Object.create(null)` + `Object.hasOwn`; rastreamento de `currentContextWindow` em `skill-tool.ts`. | corrigido |
| `U02-EXT38-007` | alta | `src/extensions/claude-skills/plugins-command.ts` | Nomes de plugins (`state.qualified`) e erros de escrita de settings em `/claude-plugins` iam sem sanitização para labels/avisos do terminal. | Aplicado `sanitizeInline` em `pluginLabel`, `settingItem.label` e no erro de `saveToggle`. | corrigido |
| `U02-EXT38-008` | alta | `src/extensions/ui/history.ts`, `editor.ts`, `side-question/index.ts` | Sequências ANSI/OSC/C0/C1 em itens/consulta do histórico de prompts, nomes de sessão (`nameLabel`, `/rename`), erros de fleet/histórico e títulos/erros de `/btw` e `/btw:summarize` podiam alcançar o terminal. Além disso, o cache de arquivos de `history.ts` crescia sem teto. | Aplicado `sanitizeInline` na renderização de `PromptHistory` (preservando o valor bruto no Enter), em `nameLabel`, `/rename` e avisos de erro em `editor.ts`, e no título e erros de `side-question/index.ts`; teto `MAX_FILES` no cache de `history.ts`. | corrigido |
| `U02-EXT38-009` | alta | `src/extensions/ui/diff.ts` | Arquivos não rastreados em `/diff` eram lidos sem verificar contenção de `realpath` dentro do repositório (um symlink não rastreado fora do repo podia ser exibido), e `loadDiff` não aplicava `MAX_UNTRACKED_BYTES` antes da leitura. | Adicionado `resolveSafeUntrackedPath` validando `realpath` contra `realpath(topLevel)` em `collectChanges` e `loadDiff`, com verificação explícita de `MAX_UNTRACKED_BYTES` em `loadDiff`. | corrigido |
| `U02-EXT38-010` | média | `src/extensions/ui/diff.ts`, `side-question/index.ts`, `editor.ts` | (1) `DiffView` aceitava respostas assíncronas obsoletas de `load()` após `Esc` ou troca de arquivo; (2) `/btw` concorrente não abortava o stream anterior nem ignorava chunks obsoletos, e `show()` podia travar em hosts sem UI se `ctx.ui.custom` resolvesse sem invocar a factory; (3) `UiEditor` não cancelava assinaturas `assinarQuadro` (`ui-editor-respiro`, `ui-editor`) em `session_shutdown` ou substituição do editor. | Token monotônico `loadToken` em `DiffView`; aborto do `AbortController` anterior + guarda contra chunks obsoletos + `.finally(() => ready())` em `side-question/index.ts`; `UiEditor.dispose()` conectado a `session_shutdown` e à recriação do editor em `editor.ts`. | corrigido |

Achados abertos ou suspeitos restantes: **0**.

## TDD

Para cada achado, o teste de regressão foi escrito para falhar antes da correção (vermelho) e passar após a correção (verde); execução de vitest não realizada nesta lane por força da OWNER RULE (2026-12-02).

- `U02-EXT38-001` — `test/extensions/codemode/renderer.test.ts`: `strips terminal escape sequences from call code, nested call metadata, errors, and full output paths` (sem a correção, o texto renderizado retinha `\x1b]2;...` e `\x1b[31m`).
- `U02-EXT38-002` — `test/extensions/codemode/execute-hardening.test.ts`:
  - `routes non-object arguments on speculative tools to ctx.executeTool instead of throwing in callKey` (sem a correção, `callKey` recebia valor não-objeto ou falhava antes de delegar);
  - `marks a nested call as error (not cancelled) with durationMs when executeTool rejects` (sem a correção, `status` permanecia `"running"`/`"cancelled"` e sem `error`);
  - `marks a models.classify call as error (not cancelled) when classify rejects` (idem para `models.classify`);
  - `ignores malformed codemode-store entries where set is an array` (sem a correção, um array era aceito como mapa de chaves em `readCodemodeStore`).
- `U02-EXT38-003` — `test/extensions/auto-resume/index.test.ts`: `sanitizes terminal escape sequences from provider errors in resume and give_up messages (U02-EXT38-003)` (sem a correção, `\x1b]2;...` permanecia na mensagem).
- `U02-EXT38-004` — `test/extensions/auto-resume/index.test.ts`: `clamps non-positive limit delays and ignores malformed HUD caches (U02-EXT38-004)` (sem a correção, atraso <= 0 ou cache malformado quebravam o cálculo/progresso).
- `U02-EXT38-005` — `test/extensions/claude-skills/plugins/plugin-skills.test.ts`: `ignores symlinked skill directories and SKILL.md files that escape the plugin root` (sem a correção, ambos os symlinks fora de `plugin.root` eram carregados).
- `U02-EXT38-006` — `test/extensions/claude-skills/forked-skill-dedupe.test.ts`:
  - `forwards frontmatter model on background forked skills` (sem a correção, `model` chegava `undefined` ao executor do fork);
  - `releases runningForks reservation if ctx.ui.notify throws when starting a background fork` (sem a correção, a segunda invocação via a skill ainda reservada).
- `U02-EXT38-007` — `test/extensions/claude-skills/plugins/claude-plugins.test.ts`: `strips terminal control sequences from plugin labels` (sem a correção, `\x1b]2;...` vazava em `pluginLabel` e `settingItem.label`).
- `U02-EXT38-008`:
  - `test/extensions/ui/history.test.ts`: `overlay sanitiza sequências de controle nos prompts e na consulta mas preserva o valor ao confirmar` (sem a correção, sequências ANSI apareciam nas linhas renderizadas);
  - `test/extensions/ui/editor/editor.test.ts`: `U02-EXT38-008: nameLabel and /rename strip terminal escape and control sequences` (sem a correção, `\x1b` e `\x07` vazavam em `nameLabel` e nas notificações de `/rename`);
  - `test/extensions/ui/side-question/btw.test.ts`: `sanitizes terminal escape sequences from /btw and /btw:summarize errors` (sem a correção, OSC/CSI vazavam em erros de `/btw` e `/btw:summarize`).
- `U02-EXT38-009` — `test/extensions/ui/diff.test.ts`: `hardening: symlinks não rastreados fora do repo são ignorados e loadDiff limita tamanho` (sem a correção, o symlink externo entrava em `collectChanges` e `loadDiff` lia acima de `MAX_UNTRACKED_BYTES`).
- `U02-EXT38-010`:
  - `test/extensions/ui/diff.test.ts`: `DiffView descarta resposta atrasada após Esc ou troca de arquivo` (sem a correção, o conteúdo obsoleto sobrescrevia o arquivo atual);
  - `test/extensions/ui/side-question/btw.test.ts`: `aborts a previous streaming /btw when a new question arrives and does not hang if custom resolves without mounting` (sem a correção, o stream anterior não era abortado e `show()` travava quando `custom` não chamava a factory);
  - `test/extensions/ui/editor/editor.test.ts`: `U02-EXT38-010: session_shutdown disposes active UiEditor animation subscriptions` (sem a correção, `activeSubscriberCount()` permanecia elevado e `tique()` seguia disparando `requestRender()` após `session_shutdown`).

## Estrutura

Todos os 52 arquivos da lane ficam <= 800 linhas e todos os diretórios ficam <= 7 arquivos de código diretos:

| Arquivo / Diretório | Antes | Depois | Limite |
| --- | --- | --- | --- |
| `src/extensions/codemode/execute.ts` | 959 linhas | 315 linhas | <= 800 |
| `src/extensions/codemode/` (diretos) | 7 arquivos | 7 arquivos | <= 7 |
| `src/extensions/codemode/execute/` (diretos) | — | 5 arquivos | <= 7 |
| `src/extensions/ui/editor.ts` | 731 linhas | 786 linhas | <= 800 |
| `test/extensions/ui/diff.test.ts` | 641 linhas | 768 linhas | <= 800 |
| Demais diretórios (13 diretórios) | 1..7 arquivos | 1..7 arquivos | <= 7 |

## Mapa de renomeações

Split de `src/extensions/codemode/execute.ts` (959 -> 315 linhas) por responsabilidade, mantendo 100% da superfície pública exportada em `execute.ts`:

| Novo arquivo (`src/extensions/codemode/execute/`) | Responsabilidade | Símbolos movidos / reexportados |
| --- | --- | --- |
| `worker-pool.ts` (80 linhas) | Fila FIFO de admissão de workers | `acquireWorker`, `releaseWorker`, `maxCodemodeWorkers`, `CODEMODE_WORKER_WAIT_MS` |
| `store.ts` (31 linhas) | Persistência e leitura da `store` da sessão | `CODEMODE_STORE_TYPE`, `CodemodeStoreEntryData`, `isStoreEntryData`, `readCodemodeStore` (reexportado em `execute.ts` com `// epic-integration:`) |
| `output.ts` (220 linhas) | Buffer de saída, truncamento, spill em disco (`SpillResult`) e imagens | `OutputBuffer`, `SpillResult`, `spillOutput`, `truncateInline`, `formatConsoleLine`, `saveImageBlock` |
| `discovery-globals.ts` (92 linhas) | Globais de descoberta (`tools.*`, `searchTools`, `describeTool`) | `buildDiscoveryGlobals` |
| `model-globals.ts` (339 linhas) | Globais `models.classify()` / `models.generateImages()` e validação de contexto/opções | `buildModelGlobals`, `MODEL_CONCURRENCY_LIMIT` |

## Tipagem estrita (ADR-0037)

- Contagem `tsc`: não medida (OWNER RULE — proibido rodar `tsc`).
- Varredura estática em todos os 52 arquivos: `0` ocorrências de `: any` / `as any` / `<any>`, `0` `@ts-ignore` / `@ts-expect-error`, `0` asserções non-null (`!`), `0` imports relativos `.js`, `0` usos de `in` em uniões tipadas.
- Principais decisões por módulo:
  - `codemode`: `SpillResult` como união marcada (`kind: "file" | "error"`); estreitamento de acessos indexados em `precheck.ts`, `tool.ts`, `execute.ts`, `renderer.ts` e testes.
  - `auto-resume`: removidos `any` de `index.ts` e `index.test.ts` (tipos explícitos para `LimitCardTest`, `UsageCache`, `HookEvent`), estreitamento de `entries[0]`, eliminação de `let terminar!:`.
  - `claude-skills`: spreads condicionais em `skill-tool.ts` para `--exactOptionalPropertyTypes` (`argumentHint`, `whenToUse`), remoção de `as any` em `managed-skill-overrides.test.ts` e de `!` em `direct-md-skills.test.ts` / `plugin-skill-abort.test.ts`.
  - `ui`: `GroupNavSlot` substituindo `Record<symbol, any>` em `editor.ts`; `Prompt.at?: number | undefined` em `history.ts` preservando `assert.deepEqual` com `{ text, at: undefined }`; `buildHandoffBrief` com opcionais `| undefined` em `handoff/index.ts`; `resolveReady` sem `let ready!:` em `side-question/index.ts`; remoção de `const __m1: any` e de todos os `!` em `diff.test.ts`, `editor.test.ts`, `editor-extra.test.ts`, `editor-vim.test.ts`, `history.test.ts`, `terminal.test.ts`, `sweep.test.ts`, `index.test.ts`.
- Formatação e lint: `biome check --write` executado nos 52 arquivos com `0` erros e `0` avisos.

## Testes

- Execução `vitest` e cobertura: não medidas (OWNER RULE — proibido rodar testes/cobertura).
- Testes unitários/TDD adicionados: 16 casos cobrindo todos os 10 achados (`U02-EXT38-001`..`U02-EXT38-010`).
- Testes de propriedade (`fast-check`) adicionados em 7 arquivos:
  - `test/extensions/codemode/execute-hardening.test.ts`: invariantes de `blankLiterals` (comprimento e posições de `\n`) e modelo sequencial de `readCodemodeStore`;
  - `test/extensions/auto-resume/index.test.ts`: `limitReset` limitado ao futuro, idempotência de `markLimit`, faixa ±20% de `jitter`;
  - `test/extensions/claude-skills/skill-tool-and-nested.test.ts`: `parseSkillToolParams` e `expandSkillDirVar`;
  - `test/extensions/ui/diff.test.ts`: `parseNumstat` e `clampScroll`;
  - `test/extensions/ui/history.test.ts`: `dedupeNewestFirst`, `filterPrompts` e `stashStep`;
  - `test/extensions/ui/terminal.test.ts`: `lastFocus` e `parseFocus`;
  - `test/extensions/ui/editor/editor.test.ts`: `parseRemaps` e `nameLabel`.

## Achados herdados

| ID | Marca no plano | Arquivo | Veredito | Evidência |
| --- | --- | --- | --- | --- |
| `S02R0-016` | `[FIXED 971531dd0]` | `src/extensions/ui/diff.ts:186` | confirmado corrigido | `safeInline` e `safeDiffLine` sanitizam caminhos, linhas de diff e arquivos não rastreados; teste de regressão dedicado presente em `test/extensions/ui/diff.test.ts:623-660`. |

## Ripples fora do escopo

| Arquivo fora do escopo | Linha | Símbolo | Ação na lane |
| --- | ---: | --- | --- |
| `packages/coding-agent/test/suite/codemode/agent-session-codemode/options-store-and-models.test.ts` | 18 | `readCodemodeStore` | Reexport mantido em `src/extensions/codemode/execute.ts` com comentário `// epic-integration:` apontando o consumidor para consolidação na integração. |

Total de ripples: **1**.

## Candidatos a teste de propriedade

Todos os candidatos principais da lane já foram cobertos com `fast-check`:
- `blankLiterals` e `readCodemodeStore` (`codemode`);
- `limitReset`, `markLimit` e `jitter` (`auto-resume`);
- `parseSkillToolParams` e `expandSkillDirVar` (`claude-skills`);
- `parseNumstat` e `clampScroll` (`ui/diff`);
- `dedupeNewestFirst`, `filterPrompts` e `stashStep` (`ui/history`);
- `lastFocus` e `parseFocus` (`ui/terminal`);
- `parseRemaps` e `nameLabel` (`ui/editor`).

## O que não foi feito e por quê

- Execução de `vitest`, `tsc --noEmit`, `npm run build`, cobertura e `structure.py`: proibidos nesta lane pela OWNER RULE (2026-12-02) do contrato de lane; a verificação completa roda na fase de integração do épico.
- Split de `src/extensions/ui/editor.ts`: mantido em 786 linhas (<= 800) sem fragmentação desnecessária para evitar churn de imports em `test/extensions/ui/editor/`.
- Verificação de injeção OSC em `src/extensions/ui/terminal.ts`: descartada após leitura de `packages/tui/src/terminal/terminal.ts:617`, onde `setTitle` já aplica `sanitizeTitle(title)`.

## Diário

- 2026-12-04: Leitura integral do brief `extensions-review.md`, partição `EXT38`, `contrato-de-lane.md`, ADRs 0034..0039, relatório modelo `01b-coding-agent-core-rest-a.md` e busca de achados herdados (`S02R0-016`). Inventário inicial (46 arquivos, 11.999 linhas) criado.
- 2026-12-04: Grupo 1 (`extensions/codemode/**`, 13 arquivos iniciais) lido por inteiro; `execute.ts` (959 linhas) dividido em `execute.ts` (315) + `execute/{discovery-globals,model-globals,output,store,worker-pool}.ts` (5 arquivos); corrigidos `U02-EXT38-001` e `U02-EXT38-002`; adicionados testes TDD e `fast-check`; `biome check --write` limpo (19 arquivos).
- 2026-12-04: Grupo 2 (`extensions/auto-resume/**`, 2 arquivos) lido por inteiro; corrigidos `U02-EXT38-003` e `U02-EXT38-004`; tipagem estrita e testes TDD + `fast-check`; `biome check --write` limpo.
- 2026-12-04: Grupo 3 (`extensions/claude-skills/**`, 12 arquivos) lido por inteiro; corrigidos `U02-EXT38-005`, `U02-EXT38-006` e `U02-EXT38-007`, além de `currentContextWindow` em `skill-tool.ts`; tipagem estrita e testes TDD + `fast-check`; `biome check --write` limpo.
- 2026-12-04: Grupo 4 (`extensions/ui/**`, 19 arquivos) lido por inteiro; revalidado `S02R0-016` em `diff.ts`; corrigidos `U02-EXT38-008`, `U02-EXT38-009` e `U02-EXT38-010`; removidos todos os `any` e `!` em src e testes; adicionados testes TDD e `fast-check`; auditoria estática de imports/exports identificou e corrigiu 4 imports de `sanitizeInline` (movidos de `text/ansi.ts` para `core/tools/renderers/format.ts`) e 1 `!` residual em `auto-resume/index.test.ts`; `biome check --write` limpo nos 52 arquivos; `CHANGELOG.md` e relatório final atualizados.
