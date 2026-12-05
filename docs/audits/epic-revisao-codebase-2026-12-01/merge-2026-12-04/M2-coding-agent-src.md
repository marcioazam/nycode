# Relatório de Merge — Lane M2-coding-agent-src (2026-12-04)

Base: `ca986040f` · Ours (épico): `a33b036f3` · Theirs (`origin/main`): `ab160f5f3`

## Inventário

| path | status | resolução | destino |
| --- | --- | --- | --- |
| `packages/coding-agent/src/cli/args/args.ts` | UU | resolvido (texto de ajuda portado para `cli/args/help.ts`) | `packages/coding-agent/src/cli/args/help.ts` |
| `packages/coding-agent/src/config.ts` | UU | resolvido | — |
| `packages/coding-agent/src/core/agent-session.ts` | DU | portado para `core/agent-session/**` (16 módulos) e removido com `rm` | `packages/coding-agent/src/core/agent-session/**` |
| `packages/coding-agent/src/core/agent-session/sdk.ts` | UU | resolvido | — |
| `packages/coding-agent/src/core/auth/auth-storage.ts` | UU | resolvido | — |
| `packages/coding-agent/src/core/compaction/branch-summarization.ts` | UU | resolvido | — |
| `packages/coding-agent/src/core/compaction/compaction.ts` | UU | resolvido (delta portado para `estimation/message-tokens.ts` e `summary/llm-summary.ts`) | `core/compaction/{estimation/message-tokens,summary/llm-summary}.ts` |
| `packages/coding-agent/src/core/exec/bash-executor.ts` | UU | resolvido | — |
| `packages/coding-agent/src/core/extensions/loader.ts` | UU | resolvido (delta de `appendUsage` portado para `loading/extension-api.ts`) | `packages/coding-agent/src/core/extensions/loading/extension-api.ts` |
| `packages/coding-agent/src/core/extensions/runner.ts` | UU | resolvido (deltas portados para `runner/dispatch/{tool-events,lifecycle-events}.ts`) | `core/extensions/runner/dispatch/{tool-events,lifecycle-events}.ts` |
| `packages/coding-agent/src/core/extensions/types.ts` | UU | mantida fachada (ADR-0039); deltas portados para `types/**` e `UsageRecord` re-exportado | `packages/coding-agent/src/core/extensions/types/**` |
| `packages/coding-agent/src/core/keybindings.ts` | DU | portado para `core/keybindings/keybindings.ts` e removido com `rm` | `packages/coding-agent/src/core/keybindings/keybindings.ts` |
| `packages/coding-agent/src/core/package-manager.ts` | DU | portado para `core/resources/package-manager/**` e removido com `rm` | `packages/coding-agent/src/core/resources/package-manager/{npm-operations,command-runner,git-operations,resource-resolution}.ts` |
| `packages/coding-agent/src/core/prompts/skills.ts` | UU | resolvido | — |
| `packages/coding-agent/src/core/providers/client-identity.ts` | UU | resolvido | — |
| `packages/coding-agent/src/core/resource-loader.ts` | DU | portado para `core/resources/resource-loader/context-files.ts` e removido com `rm` | `packages/coding-agent/src/core/resources/resource-loader/context-files.ts` |
| `packages/coding-agent/src/core/session-manager.ts` | DU | portado para `core/session/**` (mantido `<= 800` linhas) e removido com `rm` | `packages/coding-agent/src/core/session/{session-manager,entries/entry-types,file/session-dirs,file/session-file-sync,file/session-open}.ts` |
| `packages/coding-agent/src/core/settings-manager.ts` | DU | portado para `core/settings/{settings-manager,store/settings-migration}.ts` e removido com `rm` | `packages/coding-agent/src/core/settings/settings-manager.ts` |
| `packages/coding-agent/src/core/settings/install-telemetry.ts` | UD | removido com `rm` (`main` removeu telemetria de instalação) | — |
| `packages/coding-agent/src/core/settings/settings-nycode-schema.ts` | UU | resolvido (`runWaitHandoff` portado para `schema/experimental-settings-schema.ts`) | `packages/coding-agent/src/core/settings/schema/experimental-settings-schema.ts` |
| `packages/coding-agent/src/core/tools/file-mutation/atomic-write.ts` | UD | removido com `rm` (duplicata morta consolidada em `src/fs/atomic-write.ts` no PR #517) | `packages/coding-agent/src/fs/atomic-write.ts` |
| `packages/coding-agent/src/core/tools/shell/bash.ts` | UU | resolvido | — |
| `packages/coding-agent/src/core/tools/shell/output-accumulator.ts` | UU | resolvido | — |
| `packages/coding-agent/src/extensions/mcp/runtime/runtime.ts` | UU | resolvido | — |
| `packages/coding-agent/src/extensions/status-line/index.ts` | UU | resolvido | — |
| `packages/coding-agent/src/git/git-url.ts` | UU | resolvido (comentários portados para `git/hardened-git.ts`) | `packages/coding-agent/src/git/hardened-git.ts` |
| `packages/coding-agent/src/index.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/interactive/avisos/causas.ts` | DU | portado para `notices/causes.ts` e removido com `rm` | `packages/coding-agent/src/modes/interactive/notices/causes.ts` |
| `packages/coding-agent/src/modes/interactive/components/config-selector.ts` | DU | portado para `components/settings/config-selector.ts` e removido com `rm` | `packages/coding-agent/src/modes/interactive/components/settings/config-selector.ts` |
| `packages/coding-agent/src/modes/interactive/components/easter-egg-3d.ts` | DU | portado para `components/easter-eggs/easter-egg-3d.ts` e removido com `rm` | `packages/coding-agent/src/modes/interactive/components/easter-eggs/easter-egg-3d.ts` |
| `packages/coding-agent/src/modes/interactive/components/session-selector.ts` | DU | portado para `session-selector.ts` e `session-list.ts`, removido com `rm` | `packages/coding-agent/src/modes/interactive/components/session-selectors/session-selector.ts` |
| `packages/coding-agent/src/modes/interactive/components/settings-selector.ts` | DU | portado para `settings-selector.ts` e `warning-settings-submenu.ts`, removido com `rm` | `packages/coding-agent/src/modes/interactive/components/settings/settings-selector.ts` |
| `packages/coding-agent/src/modes/interactive/components/startup-dialogs/first-time-setup.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/interactive/components/tree-selector.ts` | DU | portado para `tree-selector/tree-list.ts` e removido com `rm` | `packages/coding-agent/src/modes/interactive/components/session-selectors/tree-selector/tree-list.ts` |
| `packages/coding-agent/src/modes/interactive/external-editor.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/interactive/interactive-mode.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/interactive/mode-actions/chat.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/interactive/mode-actions/lifecycle.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/interactive/mode-actions/selectors.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/interactive/mode-actions/session-selectors.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/interactive/mode-ui/method-types.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/interactive/mode/helpers.ts` | DU | portado para `mode-ui/**` e removido com `rm` | `mode-ui/{crash/crash-diagnostics,command-text/resume-command,provider-auth/login-guidance,interactive-mode-options}.ts` |
| `packages/coding-agent/src/modes/print-mode.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/rpc/jsonl.ts` | UU | resolvido | — |
| `packages/coding-agent/src/modes/rpc/rpc-mode.ts` | UU | resolvido (`promptId` e `wait` portados para `server/{command-handler,extension-ui-bridge}.ts`) | `modes/rpc/server/{command-handler,extension-ui-bridge}.ts` |

## Decisões

- `modes/rpc/jsonl.ts`: mantida a proteção de linha máxima (`maxLineChars`/`onOverflow` + `pendingChunks`/`discarding`) do épico, que já varre apenas o texto novo (`indexOf("\n", start)`), satisfazendo também a invariante de varredura única da `main`.
- `core/tools/shell/output-accumulator.ts` e `bash.ts`: adotado `fullOutputFile` / `outputFileDetails` da `main` com espalhamento condicional (ADR-0037) para `exactOptionalPropertyTypes` e remoção do helper `toBashDetails` obsoleto.

- `modes/interactive/external-editor.ts`: mantida a forma da `main` (`let directory: string | undefined` dentro do `try/catch` com `; prompt unchanged`), que cobre o mesmo defeito de `mkdtempSync` corrigido pelo épico preservando a mensagem publicada da `main`.
- `modes/interactive/components/startup-dialogs/first-time-setup.ts`: adotada a remoção da etapa `theme` da `main` (removendo `selectedTheme` e import de `SYSTEM_THEME_NAME`), preservando acesso indexado seguro (`ANALYTICS_OPTIONS[this.analyticsIndex]?.value ?? false`).
- `core/tools/file-mutation/atomic-write.ts` (UD): épico apenas moveu `core/tools/atomic-write.ts` sem diff de conteúdo; `main` (`ed11a8f48`, PR #517) portou o fallback em diretório somente-leitura para `utils/atomic-write.ts` (já auto-mesclado em `src/fs/atomic-write.ts`) e removeu a duplicata morta. Mantido `src/fs/atomic-write.ts` como único dono e apagado `core/tools/file-mutation/atomic-write.ts`.
- `core/settings/install-telemetry.ts` (UD): épico apenas moveu `core/telemetry.ts` sem diff de conteúdo; `main` (`ab160f5f3`, PR #531) removeu o recurso de telemetria de instalação (`NYCODE_TELEMETRY` / `isInstallTelemetryEnabled`), sem nenhum chamador restante em `src/`. Removido com `rm`.

- `core/session/session-manager.ts`: criação tardia de diretório de sessão portada para `SessionFileSync.write`/`rewrite` usando `ensureSessionDir` (preservando o modo `0o700` do épico); extraídos `resolveCustomSessionDir` (`file/session-dirs.ts`), `findRecentSessionFile` (`file/session-open.ts`) e `SessionOpenFromStoreOptions` (`entries/entry-types.ts`) para manter `session-manager.ts` em 799 linhas (`<= 800`).
- `core/prompts/skills.ts`: cresceu de 696 para 818 linhas após incorporar a validação da `main`; extraídos `formatSkillsForPrompt` e seus auxiliares privados para `core/prompts/skills-prompt.ts` (172 linhas) com re-export em `skills.ts` (650 linhas), mantendo `<= 800` linhas/arquivo e 5 arquivos em `core/prompts/`.
- `core/agent-session.ts` (DU): portados os 8 blocos do delta da `main` (`requestFingerprints`, `SessionApprovals` + `annotations` com espalhamento condicional per ADR-0037, `subagentWrapUp` + `timeRequest`, `getClientIdentity()`, correção de corrida em `prompt()` #12186 + `expandSkillTokens`, compactação com `consecutiveThrashCompactions` / `mergeCompactionInstructions` / `runThresholdCompactionGate` / `planToolResultClearing` / `appendUsage({ ... })`, `fullOutputError` em `user-bash.ts`, `resolveTreeNavigationTarget` + `TreeNavigationTarget` em `user-actions/tree-navigation.ts` e re-export em `agent-session.ts`). Preservado o seam `seams.runAutoCompaction` com `contextWindowOverride?`.
- `core/compaction/compaction.ts`: preservada a decomposição do épico; portadas redação de segredos (`redactSecrets`), `excludeFromContext` em `estimation/message-tokens.ts` e instruções de resumo em `summary/llm-summary.ts`.
- `modes/rpc/rpc-mode.ts`: preservada a decomposição em `server/command-handler.ts` e `server/extension-ui-bridge.ts`; portados `PromptIdStore`, `RpcWaiters`, `wait` e validação de `promptId` com `onDialogOpen?` opcional em `createExtensionUiBridge` (sem quebrar testes existentes) e correção de `exactOptionalPropertyTypes` em `rpc-idempotency.ts`.
- `core/extensions/{loader,runner,types}.ts`: mantida a fachada `types.ts` (ADR-0039) e a decomposição de `loader`/`runner`; portados `UsageRecord` (em `types/runtime/actions.ts` e re-exportado na fachada `types.ts`), `appendUsage` sobrecarregado em `loading/extension-api.ts` sem `!`, `fullOutputError` em `runner/dispatch/tool-events.ts` e fusão de `customInstructions` em `runner/dispatch/lifecycle-events.ts`.

## Arquivos apagados com rm

- `packages/coding-agent/src/modes/interactive/mode/helpers.ts`
- `packages/coding-agent/src/core/settings/install-telemetry.ts`
- `packages/coding-agent/src/core/tools/file-mutation/atomic-write.ts`

- `packages/coding-agent/src/modes/interactive/avisos/causas.ts`
- `packages/coding-agent/src/modes/interactive/components/config-selector.ts`
- `packages/coding-agent/src/modes/interactive/components/easter-egg-3d.ts`
- `packages/coding-agent/src/modes/interactive/components/session-selector.ts`
- `packages/coding-agent/src/modes/interactive/components/settings-selector.ts`
- `packages/coding-agent/src/modes/interactive/components/tree-selector.ts`

- `packages/coding-agent/src/core/keybindings.ts`
- `packages/coding-agent/src/core/package-manager.ts`
- `packages/coding-agent/src/core/resource-loader.ts`
- `packages/coding-agent/src/core/session-manager.ts`
- `packages/coding-agent/src/core/settings-manager.ts`
- `packages/coding-agent/src/core/agent-session.ts`

## Ripples fora do escopo

| path | exact old text | exact new text | why |
| --- | --- | --- | --- |
| `packages/coding-agent/test/modes/interactive/mode-actions/chat-notices.test.ts` | `settingsManager: { getShowCacheMissNotices: () => true },` | `settingsManager: { getNotices: () => ({ cacheMisses: true, cacheWarming: true, compactionCosts: true, reasoningDrops: true }) },` | `SettingsManager.getShowCacheMissNotices()` foi substituído por `getNotices()` no delta de `main` portado para `core/settings/settings-manager.ts` e `mode-actions/chat.ts`. |
| `packages/coding-agent/test/modes/interactive/interactive-mode/status-and-notices/assistant-diagnostics.test.ts` | `settingsManager: { getShowCacheMissNotices: () => true },` | `settingsManager: { getNotices: () => ({ cacheMisses: true, cacheWarming: true, compactionCosts: true, reasoningDrops: true }) },` | `maybeShowThinkingDropNotice` agora consulta `settingsManager.getNotices().reasoningDrops` em vez de `getShowCacheMissNotices()`. |

## Não resolvido

(nenhum)

## Diário

- 2026-12-04 09:49 — Relatório inicial criado com 45 entradas do inventário; próximo: inspecionar deltas de main e resolver por grupos.
- 2026-12-04 09:53 — Grupo 1 concluído (14 UU pequenos + comentários em `git/hardened-git.ts`); specifiers, named-imports e biome limpos. Próximo: Grupo 2 (8 UU de modo interativo).
- 2026-12-04 09:56 — Grupo 2 (8 UU interativo + DU `mode/helpers.ts`) e Grupo 3 (2 UD: `install-telemetry.ts`, `file-mutation/atomic-write.ts`) concluídos. Próximo: Grupo 4 (3 UU médios: `args.ts`, `sdk.ts`, `settings-nycode-schema.ts`).
- 2026-12-04 10:00 — Grupo 4 (3 UU médios: `args.ts`, `sdk.ts`, `settings-nycode-schema.ts`) e Grupo 5 (6 DU interativo) concluídos. Próximo: Grupo 6 (6 DU core).
- 2026-12-04 10:06 — Grupo 6a (5 DU core: `keybindings`, `package-manager`, `resource-loader`, `session-manager`, `settings-manager`) concluído; `session-manager.ts` em 799 linhas. Próximo: Grupo 6b (DU `core/agent-session.ts`).
- 2026-12-04 10:16 — Grupo 6b (DU `core/agent-session.ts`) portado para 16 módulos de `core/agent-session/**` e removido com `rm`; specifiers, named-imports (`session-selectors.ts` incluído) e biome limpos. Próximo: Grupo 7 (5 UU grandes).
- 2026-12-04 10:22 — Grupo 7 (`compaction.ts`, `rpc-mode.ts`, `loader.ts`, `runner.ts`, `types.ts` fachada ADR-0039) concluído e verificado.
- 2026-12-04 10:25 — Extraído `core/prompts/skills-prompt.ts` para manter `core/prompts/skills.ts` em 650 linhas (`<= 800`). Verificação final em toda a faixa: 0 marcadores de conflito, 0 DU/UD restantes, 0 `UNRESOLVED` em `fix-merge-specifiers`, 0 `MISSING` em `check-named-imports`, biome limpo, 2 ripples registrados para M6. Faixa concluída.
