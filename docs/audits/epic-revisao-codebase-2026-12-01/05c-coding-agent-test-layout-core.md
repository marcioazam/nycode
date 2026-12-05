# L05C: layout dos testes de src/core (packages/coding-agent/test/core/**)

Lane de mover e renomear, sem mudança de lógica. Lista: `~/.local/state/nycode-epic/briefs/coding-agent-test-layout-L05C.txt`
(292 arquivos). Subárvore: `packages/coding-agent/test/core/**`. Mapas: `layout-maps/L05C-<lote>.tsv`.
Plano: 233 arquivos vão para `test/core/**` (4 já estão no lugar) e 59 são de outra lane.

## Árvore alvo

Uma linha por diretório; todos sob `packages/coding-agent/test/core/`. Cada um espelha o diretório de mesmo nome em
`src/core/`, salvo os subdiretórios por comportamento indicados (criados porque o espelho passaria de 7 arquivos).

| Diretório | Responsabilidade |
| --- | --- |
| `core/` | testes dos módulos da raiz de `src/core` (`experimental.ts`, `footer-data-provider.ts`) e dos recursos atrás de flags `experimental.*` |
| `core/agent-session/` | `AgentSession` (`agent-session.ts`): ramificação, retry, estatísticas, prompts concorrentes, recursos de sessão atrás de flags |
| `core/agent-session/compaction/` | (comportamento) compactação conduzida pelo `AgentSession`: fila de auto-compactação, compactação manual/automática, eventos de extensão, ligação com precompute e anexos pós-compactação |
| `core/agent-session/runtime/` | (comportamento) `AgentSessionRuntime` (`agent-session-runtime.ts`): diagnósticos, eventos de ciclo de vida, endurecimento, serialização da troca |
| `core/agent-session/sdk/` | `createAgentSession` (`sdk.ts`): padrões de session manager, opção skills, opções de requisição atrás de flags, identidade de contexto do cache warmer, exportações públicas |
| `core/agent-session/sdk/models/` | (comportamento) modelos e provedores no `createAgentSession`: provedor dinâmico, modelo aposentado no resume, identidade do cliente, opções de stream |
| `core/agent-session/sdk/tools/` | (comportamento) ferramentas no `createAgentSession`: registro dinâmico, `defaultTools`, modo estrito das ferramentas embutidas |
| `core/agent-session/turn/` | `agent-session/turn/`: fallback de modelo, chamadas aninhadas, opções do loop, aliases de ferramenta |
| `core/audit-regressions/` | (comportamento) lotes de regressão de auditoria que atravessam várias áreas de `src/core` sem área dominante; a fase 2 os divide por área |
| `core/auth/` | `auth/`: AuthStorage, credenciais de runtime, `resolveConfigValue` |
| `core/background-sessions/` | `background-sessions/` (antes `test/core/bg-sessions`): ciclo de vida do daemon |
| `core/bug-report/` | `bug-report/`: bug report, crash log e a redação de segredos neles |
| `core/compaction/` | `compaction/`: cálculo de tokens e `shouldCompact`, sumarização de ramo, teto observado, microcompact + idle |
| `core/compaction/layered/` | `compaction/layered/`: arquivo, preservação e fold |
| `core/compaction/pruning/` | `compaction/pruning/`: microcompact |
| `core/compaction/summary/` | `compaction/summary/`: entrada da sumarização, checkpoint, reasoning, recuperação, resumo algorítmico |
| `core/compaction/triggers/` | `compaction/triggers/`: breaker, precompute, limiar, limite por sessão |
| `core/content-safety/` | `content-safety/`: scan e shrink |
| `core/context-index/` | `context-index/`: store, replace, journal |
| `core/cwd-switch/` | `cwd-switch/`: transição do /cd, transação do header, localizadores |
| `core/exec/` | `exec/`: `execCommand`, bash executor |
| `core/export-html/` | `export-html/`: exportação HTML |
| `core/extensions/` | `extensions/`: runner, descoberta, loader, evento de input, tiers |
| `core/extensions/isolation/` | `extensions/isolation/`: política gerenciada, isolamento por worker |
| `core/http/` | `http/`: dispatcher, CA bundle |
| `core/keybindings/` | `keybindings/` |
| `core/lifecycle/` | `lifecycle/`: supervisor, `local.env` |
| `core/models/` | `models/`: registry, resolver, store, modelos virtuais, tráfego de rede padrão, exemplo de models.json |
| `core/models/model-runtime/` | (comportamento) `ModelRuntime` (`model-runtime.ts`) |
| `core/permissions/` | `permissions/`: bypass, gate, regras salvas e declarativas, classificador automático, regressões de brecha |
| `core/permissions/guard/` | `permissions/guard/`: tabela de decisões, corpus adversarial, entradas patológicas, `py-path`, PowerShell, bypasses |
| `core/permissions/guard/bash/` | `permissions/guard/bash/`: rastreio de cd, fd, agrupamento, self-kill |
| `core/permissions/guard/hardening/` | (comportamento) regressões de endurecimento do guard (segredos, git, rm, interpretadores) |
| `core/permissions/guard/rules/` | `permissions/guard/rules/`: edit, git |
| `core/plugins/` | `plugins/`: instalador do marketplace |
| `core/prompt-cache/` | `prompt-cache/`: estatísticas e cache warmer |
| `core/prompts/` | `prompts/`: skills, system prompt, instruções embutidas, orçamento de contexto |
| `core/providers/` | `providers/`: provedores preferidos, matching |
| `core/providers/radius/` | `providers/radius/` |
| `core/resources/` | `resources/`: `source-info` |
| `core/resources/builtin-resources/` | `resources/builtin-resources.ts`: escopo embutido, precedência, comando /ralph-loop, raiz temporária do pacote (suporte) |
| `core/resources/builtin-resources/embedded-resources/` | (comportamento) conteúdo e empacotamento da árvore `resources/` embutida: referências, caminhos de script, `usage.mjs`, binário, `files` do package.json |
| `core/resources/package-manager/` | `resources/package-manager.ts` |
| `core/resources/resource-loader/` | `resources/resource-loader.ts` |
| `core/sandbox/` | `sandbox/` (antes `test/sandbox`) |
| `core/session/` | `session/`: cwd da sessão, totais de uso |
| `core/session/session-manager/` | `session/session-manager.ts`: reaping, parent cíclico, diretório legado, `modified`, context edits |
| `core/session/session-manager/persistence/` | (comportamento, antes `test/session-manager/persistence`) persistência |
| `core/session/session-manager/tree/` | (comportamento, antes `test/session-manager/tree`) árvore |
| `core/session/store/` | `session/store/`: conformidade, mirror batcher, integração com o SessionManager |
| `core/settings/` | `settings/`: diagnósticos, flags e env, chaves |
| `core/settings/settings-manager/` | `settings/settings-manager.ts` |
| `core/structured-read/` | `structured-read/` |
| `core/tools/` | `tools/`: suíte geral das ferramentas, path resolution, truncate, cap de resultado, contribuições ao system prompt, escrita atômica e spill |
| `core/tools/file-mutation/` | `tools/file-mutation/`: fila de mutação, escrita atômica + LSP |
| `core/tools/file-mutation/edit/` | (comportamento) a ferramenta edit (`edit.ts`, `edit-diff.ts`, `edit-line-prefix.ts`, `edit-miss-hint.ts`) |
| `core/tools/read/` | `tools/read/` |
| `core/tools/renderers/` | `tools/renderers/` |
| `core/tools/search/` | `tools/search/` |
| `core/tools/shell/` | `tools/shell/` |
| `core/trust/` | `trust/` |
| `core/web/` | `web/`: `ByteLruCache` |
| `core/worktree/` | `worktree/`: manager, `--from-pr` |

Decisões:
- `core/audit-regressions/`: seis arquivos de lote de auditoria (`zcode-track2`, `track2`, `track3`, `session-shutdown-run-hardening`, `shell-pid-proxy-sandbox`, `cli-bridge`) testam 3 a 7 áreas cada, sem área com maioria dos `describe`. Dividir é proibido nesta unidade; ficam juntos, com nomes que dizem o conteúdo, como entrada da fase 2.
- Arquivos de várias áreas com área dominante foram para ela (por exemplo `zcode-track3` para `agent-session`, `grep-find-notebook-todo` para `tools/search`, `redact-secrets` para `bug-report`).
- Testes do conteúdo de `packages/coding-agent/resources/` (antes `test/harness/core/resource-bin` e `resources`) ficam em `core/resources/builtin-resources/embedded-resources/`: o código que embute e resolve essa árvore é `src/core/resources/builtin-resources.ts`.
- `fixture.ts` vira `package-root-fixture.ts` ao lado da maioria de quem o usa (dois testes de `builtin-resources`, `prompts/builtin-instructions` e `resources-env`, este da L05D).

## Mapa de movimentos e renomeações

Completo, `old<TAB>new`, caminhos do repositório. `(fica)` = já está no lugar.

```tsv
packages/coding-agent/test/agent-session-branching.test.ts packages/coding-agent/test/core/agent-session/branching.test.ts
packages/coding-agent/test/agent-session-retry.test.ts packages/coding-agent/test/core/agent-session/retry.test.ts
packages/coding-agent/test/agent-session-stats.test.ts packages/coding-agent/test/core/agent-session/stats.test.ts
packages/coding-agent/test/agent-session-concurrent.test.ts packages/coding-agent/test/core/agent-session/concurrent-prompt-guard.test.ts
packages/coding-agent/test/agent-session-concurrent-idle-prompt.test.ts packages/coding-agent/test/core/agent-session/concurrent-idle-prompt.test.ts
packages/coding-agent/test/zcode-track3-loop-retry-aimd.test.ts packages/coding-agent/test/core/agent-session/empty-completion-retry-and-aimd.test.ts
packages/coding-agent/test/session-wiring/session-features.test.ts packages/coding-agent/test/core/agent-session/flagged-session-features.test.ts
packages/coding-agent/test/agent-session-auto-compaction-queue.test.ts packages/coding-agent/test/core/agent-session/compaction/auto-compaction-queue.test.ts
packages/coding-agent/test/agent-session-compaction.test.ts packages/coding-agent/test/core/agent-session/compaction/compaction.test.ts
packages/coding-agent/test/compaction-extensions.test.ts packages/coding-agent/test/core/agent-session/compaction/extension-events.test.ts
packages/coding-agent/test/session-wiring/compaction-wiring.test.ts packages/coding-agent/test/core/agent-session/compaction/compaction-wiring.test.ts
packages/coding-agent/test/agent-session-wave3-wiring.test.ts packages/coding-agent/test/core/agent-session/compaction/compaction-and-prompt-wiring.test.ts
packages/coding-agent/test/agent-session-runtime-diagnostics.test.ts packages/coding-agent/test/core/agent-session/runtime/diagnostics.test.ts
packages/coding-agent/test/agent-session-runtime-events.test.ts packages/coding-agent/test/core/agent-session/runtime/session-lifecycle-events.test.ts
packages/coding-agent/test/agent-session-runtime-hardening.test.ts packages/coding-agent/test/core/agent-session/runtime/hardening.test.ts
packages/coding-agent/test/agent-session-runtime-serialization.test.ts packages/coding-agent/test/core/agent-session/runtime/replacement-serialization.test.ts
packages/coding-agent/test/sdk-session-manager.test.ts packages/coding-agent/test/core/agent-session/sdk/session-manager-defaults.test.ts
packages/coding-agent/test/sdk-skills.test.ts packages/coding-agent/test/core/agent-session/sdk/skills-option.test.ts
packages/coding-agent/test/session-wiring/sdk-wiring.test.ts packages/coding-agent/test/core/agent-session/sdk/flagged-request-options.test.ts
packages/coding-agent/test/harness/core/cache-warm-identity.test.ts packages/coding-agent/test/core/agent-session/sdk/cache-warm-identity.test.ts
packages/coding-agent/test/core/sdk-builtins-export.test.ts packages/coding-agent/test/core/agent-session/sdk/public-exports.test.ts
packages/coding-agent/test/agent-session-dynamic-provider.test.ts packages/coding-agent/test/core/agent-session/sdk/models/dynamic-provider.test.ts
packages/coding-agent/test/resume-retired-model.test.ts packages/coding-agent/test/core/agent-session/sdk/models/resume-retired-model.test.ts
packages/coding-agent/test/sdk-client-identity.test.ts packages/coding-agent/test/core/agent-session/sdk/models/client-identity.test.ts
packages/coding-agent/test/sdk-stream-options.test.ts packages/coding-agent/test/core/agent-session/sdk/models/stream-options.test.ts
packages/coding-agent/test/agent-session-dynamic-tools.test.ts packages/coding-agent/test/core/agent-session/sdk/tools/dynamic-tools.test.ts
packages/coding-agent/test/default-tools-setting.test.ts packages/coding-agent/test/core/agent-session/sdk/tools/default-tools-setting.test.ts
packages/coding-agent/test/builtin-tool-strict-mode.test.ts packages/coding-agent/test/core/agent-session/sdk/tools/builtin-tool-strict-mode.test.ts
packages/coding-agent/test/model-fallback.test.ts packages/coding-agent/test/core/agent-session/turn/model-fallback.test.ts
packages/coding-agent/test/nested-tool-calls.test.ts packages/coding-agent/test/core/agent-session/turn/nested-tool-calls.test.ts
packages/coding-agent/test/session-wiring/loop-options.test.ts packages/coding-agent/test/core/agent-session/turn/loop-options.test.ts
packages/coding-agent/test/session-wiring/wiring-units.test.ts packages/coding-agent/test/core/agent-session/turn/tool-aliases-and-precompute-host.test.ts
packages/coding-agent/test/compaction.test.ts packages/coding-agent/test/core/compaction/compaction.test.ts
packages/coding-agent/test/branch-summarization.test.ts packages/coding-agent/test/core/compaction/branch-summarization.test.ts
packages/coding-agent/test/observed-context-ceiling.test.ts packages/coding-agent/test/core/compaction/observed-ceiling.test.ts
packages/coding-agent/test/compaction-microcompact-and-idle.test.ts packages/coding-agent/test/core/compaction/microcompact-and-idle.test.ts
packages/coding-agent/test/harness/context-history/context-history.test.ts packages/coding-agent/test/core/compaction/layered/context-history.test.ts
packages/coding-agent/test/harness/context-history/fold.test.ts packages/coding-agent/test/core/compaction/layered/fold.test.ts
packages/coding-agent/test/compaction-microcompact.test.ts packages/coding-agent/test/core/compaction/pruning/microcompact.test.ts
packages/coding-agent/test/core/compaction/algorithmic-summary.test.ts packages/coding-agent/test/core/compaction/summary/algorithmic-summary.test.ts
packages/coding-agent/test/compaction-nested-calls.test.ts packages/coding-agent/test/core/compaction/summary/nested-call-file-operations.test.ts
packages/coding-agent/test/compaction-serialization.test.ts packages/coding-agent/test/core/compaction/summary/summarization-input.test.ts
packages/coding-agent/test/compaction-summary-checkpoint.test.ts packages/coding-agent/test/core/compaction/summary/summary-checkpoint.test.ts
packages/coding-agent/test/compaction-summary-reasoning.test.ts packages/coding-agent/test/core/compaction/summary/summary-reasoning.test.ts
packages/coding-agent/test/compaction-summary-recovery.test.ts packages/coding-agent/test/core/compaction/summary/summary-recovery.test.ts
packages/coding-agent/test/compaction-auto-breaker.test.ts packages/coding-agent/test/core/compaction/triggers/auto-compact-breaker.test.ts
packages/coding-agent/test/compaction-precompute.test.ts packages/coding-agent/test/core/compaction/triggers/precompute.test.ts
packages/coding-agent/test/harness/core/compact-threshold.test.ts packages/coding-agent/test/core/compaction/triggers/threshold.test.ts
packages/coding-agent/test/harness/core/compaction/session-limit.test.ts packages/coding-agent/test/core/compaction/triggers/session-limit.test.ts
packages/coding-agent/test/session-cwd.test.ts packages/coding-agent/test/core/session/session-cwd.test.ts
packages/coding-agent/test/usage-totals.test.ts packages/coding-agent/test/core/session/usage-totals.test.ts
packages/coding-agent/test/core/session-memory-reaping.test.ts packages/coding-agent/test/core/session/session-manager/memory-reaping.test.ts
packages/coding-agent/test/session-cyclic-parent.test.ts packages/coding-agent/test/core/session/session-manager/cyclic-parent.test.ts
packages/coding-agent/test/session-dir-legacy.test.ts packages/coding-agent/test/core/session/session-manager/legacy-session-dir.test.ts
packages/coding-agent/test/session-info-modified-timestamp.test.ts packages/coding-agent/test/core/session/session-manager/session-info-modified.test.ts
packages/coding-agent/test/session-context-edit.test.ts packages/coding-agent/test/core/session/session-manager/context-edits.test.ts
packages/coding-agent/test/session-manager/persistence/custom-session-id.test.ts packages/coding-agent/test/core/session/session-manager/persistence/custom-session-id.test.ts
packages/coding-agent/test/session-manager/persistence/file-operations.test.ts packages/coding-agent/test/core/session/session-manager/persistence/file-operations.test.ts
packages/coding-agent/test/session-manager/persistence/load-entries.test.ts packages/coding-agent/test/core/session/session-manager/persistence/load-entries.test.ts
packages/coding-agent/test/session-manager/persistence/migration.test.ts packages/coding-agent/test/core/session/session-manager/persistence/migration.test.ts
packages/coding-agent/test/session-manager/persistence/save-entry.test.ts packages/coding-agent/test/core/session/session-manager/persistence/save-entry.test.ts
packages/coding-agent/test/session-manager/tree/build-context.test.ts packages/coding-agent/test/core/session/session-manager/tree/build-context.test.ts
packages/coding-agent/test/session-manager/tree/labels.test.ts packages/coding-agent/test/core/session/session-manager/tree/labels.test.ts
packages/coding-agent/test/session-manager/tree/tree-traversal.test.ts packages/coding-agent/test/core/session/session-manager/tree/tree-traversal.test.ts
packages/coding-agent/test/core/session-store-conformance.test.ts packages/coding-agent/test/core/session/store/conformance.test.ts
packages/coding-agent/test/core/transcript-mirror-batcher.test.ts packages/coding-agent/test/core/session/store/mirror-batcher.test.ts
packages/coding-agent/test/core/session-manager-store.test.ts packages/coding-agent/test/core/session/store/session-manager-integration.test.ts
packages/coding-agent/test/harness/permissions/bypass-command.test.ts packages/coding-agent/test/core/permissions/bypass-command.test.ts
packages/coding-agent/test/harness/permissions/gate.test.ts packages/coding-agent/test/core/permissions/gate.test.ts
packages/coding-agent/test/permissions/saved-rules.test.ts packages/coding-agent/test/core/permissions/saved.test.ts
packages/coding-agent/test/permissions/breach-regressions.test.ts packages/coding-agent/test/core/permissions/breach-regressions.test.ts
packages/coding-agent/test/permissions/declarative-rules.test.ts packages/coding-agent/test/core/permissions/declarative-rules.test.ts
packages/coding-agent/test/core/permissions/auto-classifier.test.ts packages/coding-agent/test/core/permissions/auto-classifier.test.ts (fica)
packages/coding-agent/test/harness/permissions/guard/decide-table.test.ts packages/coding-agent/test/core/permissions/guard/decide-table.test.ts
packages/coding-agent/test/harness/permissions/guard/adversarial-corpus.test.ts packages/coding-agent/test/core/permissions/guard/adversarial-corpus.test.ts
packages/coding-agent/test/harness/permissions/guard/guard-pathological.test.ts packages/coding-agent/test/core/permissions/guard/pathological-inputs.test.ts
packages/coding-agent/test/harness/permissions/guard/py-path.test.ts packages/coding-agent/test/core/permissions/guard/py-path.test.ts
packages/coding-agent/test/harness/permissions/powershell.test.ts packages/coding-agent/test/core/permissions/guard/powershell.test.ts
packages/coding-agent/test/harness/permissions/guard-bypasses.test.ts packages/coding-agent/test/core/permissions/guard/guard-bypasses.test.ts
packages/coding-agent/test/core/permissions/cd-tracking.test.ts packages/coding-agent/test/core/permissions/guard/bash/cd-tracking.test.ts
packages/coding-agent/test/core/permissions/fd-and-case.test.ts packages/coding-agent/test/core/permissions/guard/bash/fd-and-case.test.ts
packages/coding-agent/test/core/permissions/guard-round3.test.ts packages/coding-agent/test/core/permissions/guard/bash/grouping-substitution-and-glob.test.ts
packages/coding-agent/test/harness/permissions/guard/self-kill.test.ts packages/coding-agent/test/core/permissions/guard/bash/self-kill.test.ts
packages/coding-agent/test/harness/permissions/guard/edit.test.ts packages/coding-agent/test/core/permissions/guard/rules/edit.test.ts
packages/coding-agent/test/harness/permissions/guard/git.test.ts packages/coding-agent/test/core/permissions/guard/rules/git.test.ts
packages/coding-agent/test/harness/permissions/guard/hardening/bash-secrets.test.ts packages/coding-agent/test/core/permissions/guard/hardening/bash-secrets.test.ts
packages/coding-agent/test/harness/permissions/guard/hardening/download-exec-stdin.test.ts packages/coding-agent/test/core/permissions/guard/hardening/download-exec-stdin.test.ts
packages/coding-agent/test/harness/permissions/guard/hardening/git-hardening.test.ts packages/coding-agent/test/core/permissions/guard/hardening/git-hardening.test.ts
packages/coding-agent/test/harness/permissions/guard/hardening/grep-secrets.test.ts packages/coding-agent/test/core/permissions/guard/hardening/grep-secrets.test.ts
packages/coding-agent/test/harness/permissions/guard/hardening/interpreters-secrets-audit.test.ts packages/coding-agent/test/core/permissions/guard/hardening/interpreters-secrets-audit.test.ts
packages/coding-agent/test/harness/permissions/guard/hardening/read-agent-dir.test.ts packages/coding-agent/test/core/permissions/guard/hardening/read-agent-dir.test.ts
packages/coding-agent/test/harness/permissions/guard/hardening/rm-tilde.test.ts packages/coding-agent/test/core/permissions/guard/hardening/rm-tilde.test.ts
packages/coding-agent/test/sandbox/config.test.ts packages/coding-agent/test/core/sandbox/config.test.ts
packages/coding-agent/test/sandbox/credentials-proxy.test.ts packages/coding-agent/test/core/sandbox/credentials-proxy.test.ts
packages/coding-agent/test/sandbox/linux-bwrap.test.ts packages/coding-agent/test/core/sandbox/linux-bwrap.test.ts
packages/coding-agent/test/sandbox/macos-seatbelt.test.ts packages/coding-agent/test/core/sandbox/macos-seatbelt.test.ts
packages/coding-agent/test/tools.test.ts packages/coding-agent/test/core/tools/tools.test.ts
packages/coding-agent/test/path-utils.test.ts packages/coding-agent/test/core/tools/path-resolution.test.ts
packages/coding-agent/test/truncate-surrogates.test.ts packages/coding-agent/test/core/tools/truncate-surrogates.test.ts
packages/coding-agent/test/tool-result-cap.test.ts packages/coding-agent/test/core/tools/tool-result-cap.test.ts
packages/coding-agent/test/tool-system-prompt-contributions.test.ts packages/coding-agent/test/core/tools/system-prompt-contributions.test.ts
packages/coding-agent/test/atomic-write-and-spill.test.ts packages/coding-agent/test/core/tools/atomic-write-and-spill.test.ts
packages/coding-agent/test/file-mutation-queue.test.ts packages/coding-agent/test/core/tools/file-mutation/file-mutation-queue.test.ts
packages/coding-agent/test/file-mutation-queue-order.test.ts packages/coding-agent/test/core/tools/file-mutation/file-mutation-queue-order.test.ts
packages/coding-agent/test/core/tools/atomic-write-and-lsp.test.ts packages/coding-agent/test/core/tools/file-mutation/atomic-write-and-lsp.test.ts
packages/coding-agent/test/edit-atomic-and-read-state.test.ts packages/coding-agent/test/core/tools/file-mutation/edit/atomic-write-and-read-state.test.ts
packages/coding-agent/test/edit-diff-window.test.ts packages/coding-agent/test/core/tools/file-mutation/edit/edit-diff-window.test.ts
packages/coding-agent/test/edit-line-prefix.test.ts packages/coding-agent/test/core/tools/file-mutation/edit/edit-line-prefix.test.ts
packages/coding-agent/test/edit-miss-hint.test.ts packages/coding-agent/test/core/tools/file-mutation/edit/edit-miss-hint.test.ts
packages/coding-agent/test/edit-tool-diff-before-write.test.ts packages/coding-agent/test/core/tools/file-mutation/edit/diff-before-write.test.ts
packages/coding-agent/test/edit-tool-legacy-input.test.ts packages/coding-agent/test/core/tools/file-mutation/edit/legacy-input.test.ts
packages/coding-agent/test/file-read-state.test.ts packages/coding-agent/test/core/tools/read/file-read-state.test.ts
packages/coding-agent/test/read-long-line-quoting.test.ts packages/coding-agent/test/core/tools/read/long-line-quoting.test.ts
packages/coding-agent/test/read-pdf-and-binary.test.ts packages/coding-agent/test/core/tools/read/pdf-and-binary.test.ts
packages/coding-agent/test/read-streaming.test.ts packages/coding-agent/test/core/tools/read/streaming.test.ts
packages/coding-agent/test/read-utf16-note.test.ts packages/coding-agent/test/core/tools/read/utf16-note.test.ts
packages/coding-agent/test/edit-renderer-malformed-path.test.ts packages/coding-agent/test/core/tools/renderers/edit-malformed-path.test.ts
packages/coding-agent/test/edit-tool-no-full-redraw.test.ts packages/coding-agent/test/core/tools/renderers/edit-no-full-redraw.test.ts
packages/coding-agent/test/read-line-range-display.test.ts packages/coding-agent/test/core/tools/renderers/read-line-range-display.test.ts
packages/coding-agent/test/tools-renderers-find-sanitize.test.ts packages/coding-agent/test/core/tools/renderers/find-sanitize.test.ts
packages/coding-agent/test/find-abort-before-spawn.test.ts packages/coding-agent/test/core/tools/search/find-abort-before-spawn.test.ts
packages/coding-agent/test/grep-operations.test.ts packages/coding-agent/test/core/tools/search/grep-operations.test.ts
packages/coding-agent/test/search-timeout-eagain.test.ts packages/coding-agent/test/core/tools/search/timeout-and-eagain.test.ts
packages/coding-agent/test/harness/search/search-v2.test.ts packages/coding-agent/test/core/tools/search/search-v2.test.ts
packages/coding-agent/test/grep-find-notebook-todo.test.ts packages/coding-agent/test/core/tools/search/grep-find-notebook-todo.test.ts
packages/coding-agent/test/bash-exit-and-graceful.test.ts packages/coding-agent/test/core/tools/shell/bash-exit-and-graceful.test.ts
packages/coding-agent/test/bash-exit-semantics.test.ts packages/coding-agent/test/core/tools/shell/bash-exit-semantics.test.ts
packages/coding-agent/test/bash-minimizer.test.ts packages/coding-agent/test/core/tools/shell/bash-minimizer.test.ts
packages/coding-agent/test/harness/core/bash-timeout.test.ts packages/coding-agent/test/core/tools/shell/bash-timeout.test.ts
packages/coding-agent/test/output-spill-heap-guard.test.ts packages/coding-agent/test/core/tools/shell/output-spill-heap-guard.test.ts
packages/coding-agent/test/model-registry.test.ts packages/coding-agent/test/core/models/model-registry.test.ts
packages/coding-agent/test/model-resolver.test.ts packages/coding-agent/test/core/models/model-resolver.test.ts
packages/coding-agent/test/models-store.test.ts packages/coding-agent/test/core/models/models-store.test.ts
packages/coding-agent/test/virtual-models.test.ts packages/coding-agent/test/core/models/virtual-models.test.ts
packages/coding-agent/test/default-network-traffic.test.ts packages/coding-agent/test/core/models/default-network-traffic.test.ts
packages/coding-agent/test/harness/core/models-example.test.ts packages/coding-agent/test/core/models/models-example.test.ts
packages/coding-agent/test/model-runtime-auth-options.test.ts packages/coding-agent/test/core/models/model-runtime/auth-options.test.ts
packages/coding-agent/test/model-runtime-classifiers.test.ts packages/coding-agent/test/core/models/model-runtime/classifiers.test.ts
packages/coding-agent/test/model-runtime-cloudflare-compat.test.ts packages/coding-agent/test/core/models/model-runtime/cloudflare-compat.test.ts
packages/coding-agent/test/model-runtime-credential-sync.test.ts packages/coding-agent/test/core/models/model-runtime/credential-sync.test.ts
packages/coding-agent/test/model-runtime-images.test.ts packages/coding-agent/test/core/models/model-runtime/images.test.ts
packages/coding-agent/test/model-runtime-modify-models-compat.test.ts packages/coding-agent/test/core/models/model-runtime/extension-provider-lifecycle.test.ts
packages/coding-agent/test/model-runtime-offline.test.ts packages/coding-agent/test/core/models/model-runtime/offline.test.ts
packages/coding-agent/test/preferred-providers.test.ts packages/coding-agent/test/core/providers/preferred-providers.test.ts
packages/coding-agent/test/provider-matching.test.ts packages/coding-agent/test/core/providers/provider-matching.test.ts
packages/coding-agent/test/radius.test.ts packages/coding-agent/test/core/providers/radius/radius.test.ts
packages/coding-agent/test/auth-storage.test.ts packages/coding-agent/test/core/auth/auth-storage.test.ts
packages/coding-agent/test/runtime-credentials.test.ts packages/coding-agent/test/core/auth/runtime-credentials.test.ts
packages/coding-agent/test/resolve-config-value.test.ts packages/coding-agent/test/core/auth/resolve-config-value.test.ts
packages/coding-agent/test/config-value-command-limits.test.ts packages/coding-agent/test/core/auth/config-value-command-limits.test.ts
packages/coding-agent/test/source-info.test.ts packages/coding-agent/test/core/resources/source-info.test.ts
packages/coding-agent/test/package-manager.test.ts packages/coding-agent/test/core/resources/package-manager/package-manager.test.ts
packages/coding-agent/test/package-manager-ssh.test.ts packages/coding-agent/test/core/resources/package-manager/git-source-parsing.test.ts
packages/coding-agent/test/package-manager-symlink-cycle.test.ts packages/coding-agent/test/core/resources/package-manager/symlink-cycle.test.ts
packages/coding-agent/test/git-update.test.ts packages/coding-agent/test/core/resources/package-manager/git-update.test.ts
packages/coding-agent/test/harness/package-manager/staging-and-url-guard.test.ts packages/coding-agent/test/core/resources/package-manager/staging-and-url-guard.test.ts
packages/coding-agent/test/resource-loader.test.ts packages/coding-agent/test/core/resources/resource-loader/resource-loader.test.ts
packages/coding-agent/test/resource-loader-malformed-manifest.test.ts packages/coding-agent/test/core/resources/resource-loader/malformed-manifest.test.ts
packages/coding-agent/test/resource-loader-theme.test.ts packages/coding-agent/test/core/resources/resource-loader/theme-color-mode.test.ts
packages/coding-agent/test/context-dedupe-and-deadline.test.ts packages/coding-agent/test/core/resources/resource-loader/context-dedupe-and-deadline.test.ts
packages/coding-agent/test/harness/core/resources/builtin-resources.test.ts packages/coding-agent/test/core/resources/builtin-resources/builtin-resources.test.ts
packages/coding-agent/test/harness/core/resources/builtin-scopes.test.ts packages/coding-agent/test/core/resources/builtin-resources/builtin-scopes.test.ts
packages/coding-agent/test/harness/core/resources/fixture.ts packages/coding-agent/test/core/resources/builtin-resources/package-root-fixture.ts
packages/coding-agent/test/harness/commands/ralph-loop.test.ts packages/coding-agent/test/core/resources/builtin-resources/ralph-loop-command.test.ts
packages/coding-agent/test/harness/core/resources/references/embedded-references.test.ts packages/coding-agent/test/core/resources/builtin-resources/embedded-resources/embedded-references.test.ts
packages/coding-agent/test/harness/core/resource-bin/script-paths.test.ts packages/coding-agent/test/core/resources/builtin-resources/embedded-resources/script-paths.test.ts
packages/coding-agent/test/harness/core/resource-bin/usage-drift.test.ts packages/coding-agent/test/core/resources/builtin-resources/embedded-resources/usage-drift.test.ts
packages/coding-agent/test/harness/core/resources/binary-resources.test.ts packages/coding-agent/test/core/resources/builtin-resources/embedded-resources/binary-resources.test.ts
packages/coding-agent/test/harness/core/resources/package-files.test.ts packages/coding-agent/test/core/resources/builtin-resources/embedded-resources/package-files.test.ts
packages/coding-agent/test/skills.test.ts packages/coding-agent/test/core/prompts/skills.test.ts
packages/coding-agent/test/skills-scan-hardening.test.ts packages/coding-agent/test/core/prompts/skills-scan-hardening.test.ts
packages/coding-agent/test/system-prompt.test.ts packages/coding-agent/test/core/prompts/system-prompt.test.ts
packages/coding-agent/test/system-prompt-updates.test.ts packages/coding-agent/test/core/prompts/system-prompt-updates.test.ts
packages/coding-agent/test/context-budget.test.ts packages/coding-agent/test/core/prompts/context-budget.test.ts
packages/coding-agent/test/harness/core/resources/builtin-instructions.test.ts packages/coding-agent/test/core/prompts/builtin-instructions.test.ts
packages/coding-agent/test/settings-diagnostics.test.ts packages/coding-agent/test/core/settings/settings-diagnostics.test.ts
packages/coding-agent/test/harness/core/settings-env.test.ts packages/coding-agent/test/core/settings/settings-env.test.ts
packages/coding-agent/test/harness/core/settings-keys.test.ts packages/coding-agent/test/core/settings/settings-keys.test.ts
packages/coding-agent/test/settings-manager.test.ts packages/coding-agent/test/core/settings/settings-manager/settings-manager.test.ts
packages/coding-agent/test/settings-manager-bug.test.ts packages/coding-agent/test/core/settings/settings-manager/external-edit-preservation.test.ts
packages/coding-agent/test/settings-manager-compaction.test.ts packages/coding-agent/test/core/settings/settings-manager/compaction-settings.test.ts
packages/coding-agent/test/block-images.test.ts packages/coding-agent/test/core/settings/settings-manager/block-images.test.ts
packages/coding-agent/test/atomic-config-write.test.ts packages/coding-agent/test/core/settings/settings-manager/atomic-config-write.test.ts
packages/coding-agent/test/experimental.test.ts packages/coding-agent/test/core/experimental.test.ts
packages/coding-agent/test/experimental-features.test.ts packages/coding-agent/test/core/experimental-features.test.ts
packages/coding-agent/test/footer-data-provider.test.ts packages/coding-agent/test/core/footer-data-provider.test.ts
packages/coding-agent/test/exec.test.ts packages/coding-agent/test/core/exec/exec.test.ts
packages/coding-agent/test/exec-runtime-limit.test.ts packages/coding-agent/test/core/exec/exec-runtime-limit.test.ts
packages/coding-agent/test/exec-utf8-chunks.test.ts packages/coding-agent/test/core/exec/exec-utf8-chunks.test.ts
packages/coding-agent/test/bash-executor-truncation.test.ts packages/coding-agent/test/core/exec/bash-executor-truncation.test.ts
packages/coding-agent/test/bash-close-hang-windows.test.ts packages/coding-agent/test/core/exec/bash-close-hang-windows.test.ts
packages/coding-agent/test/extensions-runner.test.ts packages/coding-agent/test/core/extensions/runner.test.ts
packages/coding-agent/test/extensions-discovery.test.ts packages/coding-agent/test/core/extensions/discovery.test.ts
packages/coding-agent/test/extensions-input-event.test.ts packages/coding-agent/test/core/extensions/input-event.test.ts
packages/coding-agent/test/extension-loader-mcp-namespace.test.ts packages/coding-agent/test/core/extensions/loader-mcp-namespace.test.ts
packages/coding-agent/test/core/extensions/tiers-and-unregister.test.ts packages/coding-agent/test/core/extensions/tiers-and-unregister.test.ts (fica)
packages/coding-agent/test/core/extensions/managed-policy.test.ts packages/coding-agent/test/core/extensions/isolation/managed-policy.test.ts
packages/coding-agent/test/core/extensions/worker-isolation.test.ts packages/coding-agent/test/core/extensions/isolation/worker-isolation.test.ts
packages/coding-agent/test/cache-stats.test.ts packages/coding-agent/test/core/prompt-cache/cache-stats.test.ts
packages/coding-agent/test/cache-warmer.test.ts packages/coding-agent/test/core/prompt-cache/cache-warmer.test.ts
packages/coding-agent/test/export-html-ansi-links.test.ts packages/coding-agent/test/core/export-html/ansi-links.test.ts
packages/coding-agent/test/export-html-cjk.test.ts packages/coding-agent/test/core/export-html/cjk.test.ts
packages/coding-agent/test/export-html-deep-tree.test.ts packages/coding-agent/test/core/export-html/deep-tree.test.ts
packages/coding-agent/test/export-html-skill-block.test.ts packages/coding-agent/test/core/export-html/skill-block.test.ts
packages/coding-agent/test/export-html-system-messages.test.ts packages/coding-agent/test/core/export-html/system-messages.test.ts
packages/coding-agent/test/export-html-whitespace.test.ts packages/coding-agent/test/core/export-html/whitespace.test.ts
packages/coding-agent/test/export-html-xss.test.ts packages/coding-agent/test/core/export-html/xss.test.ts
packages/coding-agent/test/core/bg-sessions/lifecycle.test.ts packages/coding-agent/test/core/background-sessions/lifecycle.test.ts
packages/coding-agent/test/core/byte-lru-cache.test.ts packages/coding-agent/test/core/web/byte-lru-cache.test.ts
packages/coding-agent/test/core/plugins/marketplace-installer.test.ts packages/coding-agent/test/core/plugins/marketplace-installer.test.ts (fica)
packages/coding-agent/test/core/worktree/worktree.test.ts packages/coding-agent/test/core/worktree/worktree.test.ts (fica)
packages/coding-agent/test/cli/from-pr.test.ts packages/coding-agent/test/core/worktree/from-pr.test.ts
packages/coding-agent/test/crash-log.test.ts packages/coding-agent/test/core/bug-report/crash-log.test.ts
packages/coding-agent/test/bug-report.test.ts packages/coding-agent/test/core/bug-report/bug-report.test.ts
packages/coding-agent/test/redact-secrets.test.ts packages/coding-agent/test/core/bug-report/redact-secrets.test.ts
packages/coding-agent/test/http-dispatcher.test.ts packages/coding-agent/test/core/http/http-dispatcher.test.ts
packages/coding-agent/test/ssl-cert-file.test.ts packages/coding-agent/test/core/http/ssl-cert-file.test.ts
packages/coding-agent/test/keybindings.test.ts packages/coding-agent/test/core/keybindings/keybindings.test.ts
packages/coding-agent/test/structured-read.test.ts packages/coding-agent/test/core/structured-read/structured-read.test.ts
packages/coding-agent/test/trust-manager.test.ts packages/coding-agent/test/core/trust/trust-manager.test.ts
packages/coding-agent/test/project-trust-saved-decision.test.ts packages/coding-agent/test/core/trust/saved-decision.test.ts
packages/coding-agent/test/harness/core/cwd-switch/index.test.ts packages/coding-agent/test/core/cwd-switch/transition-and-finders.test.ts
packages/coding-agent/test/harness/core/cwd-switch/undo-after-append.test.ts packages/coding-agent/test/core/cwd-switch/undo-after-append.test.ts
packages/coding-agent/test/harness/core/lifecycle/supervisor.test.ts packages/coding-agent/test/core/lifecycle/supervisor.test.ts
packages/coding-agent/test/harness/core/local-env.test.ts packages/coding-agent/test/core/lifecycle/local-env.test.ts
packages/coding-agent/test/harness/content-safety/content-safety.test.ts packages/coding-agent/test/core/content-safety/content-safety.test.ts
packages/coding-agent/test/harness/context-index/context-index.test.ts packages/coding-agent/test/core/context-index/context-index.test.ts
packages/coding-agent/test/zcode-track2-security-io.test.ts packages/coding-agent/test/core/audit-regressions/security-and-io-hardening.test.ts
packages/coding-agent/test/track2-fallback-concurrency-auth.test.ts packages/coding-agent/test/core/audit-regressions/fallback-concurrency-and-auth-pool.test.ts
packages/coding-agent/test/track3-cli-mcp-runner-confirm.test.ts packages/coding-agent/test/core/audit-regressions/cli-flags-mcp-recovery-and-runner-confirm.test.ts
packages/coding-agent/test/session-shutdown-run-hardening.test.ts packages/coding-agent/test/core/audit-regressions/session-shutdown-and-run-hardening.test.ts
packages/coding-agent/test/shell-pid-proxy-sandbox.test.ts packages/coding-agent/test/core/audit-regressions/pid-fence-proxy-and-os-sandbox.test.ts
packages/coding-agent/test/harness/cli-bridge/cli-bridge.test.ts packages/coding-agent/test/core/audit-regressions/cli-bridge.test.ts
```

## Renomeações com motivo

| Antes | Depois | Motivo |
| --- | --- | --- |
| agent-session-branching.test.ts | branching.test.ts | prefixo `agent-session-` redundante com o diretório |
| agent-session-retry.test.ts | retry.test.ts | prefixo `agent-session-` redundante com o diretório |
| agent-session-stats.test.ts | stats.test.ts | prefixo `agent-session-` redundante com o diretório |
| agent-session-concurrent.test.ts | concurrent-prompt-guard.test.ts | testa a guarda de prompt concorrente (título do describe) |
| agent-session-concurrent-idle-prompt.test.ts | concurrent-idle-prompt.test.ts | prefixo `agent-session-` redundante com o diretório |
| zcode-track3-loop-retry-aimd.test.ts | empty-completion-retry-and-aimd.test.ts | `zcode-track3` é o lote da auditoria; testa retry de resposta vazia e concorrência AIMD |
| session-features.test.ts | flagged-session-features.test.ts | nome genérico; testa recursos de sessão atrás de flags (max-turns, nota de instruções, dica de edit) |
| agent-session-auto-compaction-queue.test.ts | auto-compaction-queue.test.ts | prefixo `agent-session-` redundante com o diretório |
| agent-session-compaction.test.ts | compaction.test.ts | prefixo `agent-session-` redundante com o diretório |
| compaction-extensions.test.ts | extension-events.test.ts | testa os eventos de extensão da compactação (before_compact/compact) |
| agent-session-wave3-wiring.test.ts | compaction-and-prompt-wiring.test.ts | `wave3` é a onda da auditoria, não o comportamento; o arquivo testa a ligação de compactação e prompt no AgentSession |
| agent-session-runtime-diagnostics.test.ts | diagnostics.test.ts | prefixo `agent-session-runtime-` redundante com o diretório |
| agent-session-runtime-events.test.ts | session-lifecycle-events.test.ts | testa os eventos de ciclo de vida da sessão (título do describe) |
| agent-session-runtime-hardening.test.ts | hardening.test.ts | prefixo `agent-session-runtime-` redundante com o diretório |
| agent-session-runtime-serialization.test.ts | replacement-serialization.test.ts | testa a serialização da troca de sessão (título do describe) |
| sdk-session-manager.test.ts | session-manager-defaults.test.ts | testa os padrões de session manager do createAgentSession |
| sdk-skills.test.ts | skills-option.test.ts | testa a opção skills do createAgentSession |
| sdk-wiring.test.ts | flagged-request-options.test.ts | nome genérico; testa opções de requisição atrás de flags no createAgentSession |
| sdk-builtins-export.test.ts | public-exports.test.ts | testa as exportações públicas do SDK |
| agent-session-dynamic-provider.test.ts | dynamic-provider.test.ts | prefixo `agent-session-` redundante com o diretório |
| sdk-client-identity.test.ts | client-identity.test.ts | prefixo `sdk-` redundante com o diretório |
| sdk-stream-options.test.ts | stream-options.test.ts | prefixo `sdk-` redundante com o diretório |
| agent-session-dynamic-tools.test.ts | dynamic-tools.test.ts | prefixo `agent-session-` redundante com o diretório |
| wiring-units.test.ts | tool-aliases-and-precompute-host.test.ts | `wiring-units` não diz o que testa; testa o mapa de aliases de ferramenta e o host do precompute |
| observed-context-ceiling.test.ts | observed-ceiling.test.ts | espelha o fonte (`compaction/observed-ceiling.ts`) |
| compaction-microcompact-and-idle.test.ts | microcompact-and-idle.test.ts | prefixo `compaction-` redundante com o diretório |
| compaction-microcompact.test.ts | microcompact.test.ts | prefixo `compaction-` redundante com o diretório |
| compaction-nested-calls.test.ts | nested-call-file-operations.test.ts | testa as operações de arquivo das chamadas aninhadas na entrada da sumarização |
| compaction-serialization.test.ts | summarization-input.test.ts | espelha o fonte (`compaction/summary/summarization-input.ts`, serializeConversation) |
| compaction-summary-checkpoint.test.ts | summary-checkpoint.test.ts | prefixo `compaction-` redundante com o diretório |
| compaction-summary-reasoning.test.ts | summary-reasoning.test.ts | prefixo `compaction-` redundante com o diretório |
| compaction-summary-recovery.test.ts | summary-recovery.test.ts | prefixo `compaction-` redundante com o diretório |
| compaction-auto-breaker.test.ts | auto-compact-breaker.test.ts | espelha o fonte (`compaction/triggers/auto-compact-breaker.ts`) |
| compaction-precompute.test.ts | precompute.test.ts | prefixo `compaction-` redundante com o diretório |
| compact-threshold.test.ts | threshold.test.ts | espelha o fonte (`compaction/triggers/threshold.ts`) |
| session-memory-reaping.test.ts | memory-reaping.test.ts | prefixo `session-` redundante com o diretório |
| session-cyclic-parent.test.ts | cyclic-parent.test.ts | prefixo `session-` redundante com o diretório |
| session-dir-legacy.test.ts | legacy-session-dir.test.ts | o diretório já diz `session`; testa o diretório de sessão legado |
| session-info-modified-timestamp.test.ts | session-info-modified.test.ts | o diretório já diz `session`; testa SessionInfo.modified |
| session-context-edit.test.ts | context-edits.test.ts | o diretório já diz `session`; testa as context edits |
| session-store-conformance.test.ts | conformance.test.ts | prefixo `session-store-` redundante com o diretório |
| transcript-mirror-batcher.test.ts | mirror-batcher.test.ts | prefixo `transcript-` redundante com o diretório |
| session-manager-store.test.ts | session-manager-integration.test.ts | testa a integração do SessionManager com o SessionStore |
| saved-rules.test.ts | saved.test.ts | espelha o fonte (`permissions/saved.ts`) |
| guard-pathological.test.ts | pathological-inputs.test.ts | o diretório já diz `guard`; o teste é de entradas patológicas |
| guard-round3.test.ts | grouping-substitution-and-glob.test.ts | `round3` é a rodada da auditoria; testa agrupamento, substituições e globs no guard de Bash |
| path-utils.test.ts | path-resolution.test.ts | espelha o fonte (`tools/path-resolution.ts`); `utils` é proibido |
| tool-system-prompt-contributions.test.ts | system-prompt-contributions.test.ts | o diretório já diz `tools` |
| edit-atomic-and-read-state.test.ts | atomic-write-and-read-state.test.ts | o diretório já diz `edit`; testa escrita atômica e estado de leitura |
| edit-tool-diff-before-write.test.ts | diff-before-write.test.ts | prefixo `edit-tool-` redundante com o diretório |
| edit-tool-legacy-input.test.ts | legacy-input.test.ts | prefixo `edit-tool-` redundante com o diretório |
| read-long-line-quoting.test.ts | long-line-quoting.test.ts | prefixo `read-` redundante com o diretório |
| read-pdf-and-binary.test.ts | pdf-and-binary.test.ts | prefixo `read-` redundante com o diretório |
| read-streaming.test.ts | streaming.test.ts | prefixo `read-` redundante com o diretório |
| read-utf16-note.test.ts | utf16-note.test.ts | prefixo `read-` redundante com o diretório |
| edit-renderer-malformed-path.test.ts | edit-malformed-path.test.ts | o diretório já diz `renderers` |
| edit-tool-no-full-redraw.test.ts | edit-no-full-redraw.test.ts | o diretório já diz `renderers`; `tool` redundante |
| tools-renderers-find-sanitize.test.ts | find-sanitize.test.ts | o diretório já diz `tools/renderers` |
| search-timeout-eagain.test.ts | timeout-and-eagain.test.ts | o diretório já diz `search`; testa timeout e EAGAIN |
| model-runtime-auth-options.test.ts | auth-options.test.ts | prefixo `model-runtime-` redundante com o diretório |
| model-runtime-classifiers.test.ts | classifiers.test.ts | prefixo `model-runtime-` redundante com o diretório |
| model-runtime-cloudflare-compat.test.ts | cloudflare-compat.test.ts | prefixo `model-runtime-` redundante com o diretório |
| model-runtime-credential-sync.test.ts | credential-sync.test.ts | prefixo `model-runtime-` redundante com o diretório |
| model-runtime-images.test.ts | images.test.ts | prefixo `model-runtime-` redundante com o diretório |
| model-runtime-modify-models-compat.test.ts | extension-provider-lifecycle.test.ts | testa o ciclo de vida de modelos de provedor de extensão (título do describe) |
| model-runtime-offline.test.ts | offline.test.ts | prefixo `model-runtime-` redundante com o diretório |
| package-manager-ssh.test.ts | git-source-parsing.test.ts | testa o parse de fontes git (ssh, protocolos, atalhos), não só ssh |
| package-manager-symlink-cycle.test.ts | symlink-cycle.test.ts | prefixo `package-manager-` redundante com o diretório |
| resource-loader-malformed-manifest.test.ts | malformed-manifest.test.ts | prefixo `resource-loader-` redundante com o diretório |
| resource-loader-theme.test.ts | theme-color-mode.test.ts | testa o modo de cor do tema no resource loader |
| fixture.ts | package-root-fixture.ts | `fixture` não diz o que fornece; fornece a raiz temporária do pacote (NYCODE_PACKAGE_DIR) |
| ralph-loop.test.ts | ralph-loop-command.test.ts | testa o comando /ralph-loop embutido |
| settings-manager-bug.test.ts | external-edit-preservation.test.ts | `bug` não diz o que testa; testa a preservação de edições externas do settings.json |
| settings-manager-compaction.test.ts | compaction-settings.test.ts | o diretório já diz `settings-manager`; testa as configurações de compactação |
| extensions-runner.test.ts | runner.test.ts | prefixo `extensions-` redundante com o diretório |
| extensions-discovery.test.ts | discovery.test.ts | prefixo `extensions-` redundante com o diretório |
| extensions-input-event.test.ts | input-event.test.ts | prefixo `extensions-` redundante com o diretório |
| extension-loader-mcp-namespace.test.ts | loader-mcp-namespace.test.ts | prefixo `extension-` redundante com o diretório |
| export-html-ansi-links.test.ts | ansi-links.test.ts | prefixo `export-html-` redundante com o diretório |
| export-html-cjk.test.ts | cjk.test.ts | prefixo `export-html-` redundante com o diretório |
| export-html-deep-tree.test.ts | deep-tree.test.ts | prefixo `export-html-` redundante com o diretório |
| export-html-skill-block.test.ts | skill-block.test.ts | prefixo `export-html-` redundante com o diretório |
| export-html-system-messages.test.ts | system-messages.test.ts | prefixo `export-html-` redundante com o diretório |
| export-html-whitespace.test.ts | whitespace.test.ts | prefixo `export-html-` redundante com o diretório |
| export-html-xss.test.ts | xss.test.ts | prefixo `export-html-` redundante com o diretório |
| project-trust-saved-decision.test.ts | saved-decision.test.ts | prefixo `project-trust-` redundante com o diretório |
| index.test.ts | transition-and-finders.test.ts | `index` não diz o que testa; testa a transição do /cd e os localizadores de sessão |
| zcode-track2-security-io.test.ts | security-and-io-hardening.test.ts | `zcode-track2` é o lote da auditoria; testa endurecimentos de segurança e E/S de várias áreas |
| track2-fallback-concurrency-auth.test.ts | fallback-concurrency-and-auth-pool.test.ts | `track2` é o lote da auditoria; testa fallback, concorrência por provedor e pool de contas |
| track3-cli-mcp-runner-confirm.test.ts | cli-flags-mcp-recovery-and-runner-confirm.test.ts | `track3` é o lote da auditoria; testa flags da CLI, recuperação MCP e confirmação do runner |
| session-shutdown-run-hardening.test.ts | session-shutdown-and-run-hardening.test.ts | nome mais legível do mesmo conteúdo |
| shell-pid-proxy-sandbox.test.ts | pid-fence-proxy-and-os-sandbox.test.ts | nome lista tópicos sem dizer o que testa; testa o fence de PID, a política de proxy e o sandbox do SO |

## Estrutura (antes e depois)

Antes (diretórios da lista): raiz de `test/` com 202 arquivos desta lista; `test/core/` com 6 arquivos diretos;
`test/harness/core/` 7, `test/harness/permissions/guard/` 7, `test/harness/permissions/guard/hardening/` 7.

Depois: `test/core/**` com 233 arquivos (232 testes e `package-root-fixture.ts`) em 63 diretórios, nenhum com mais de
7 arquivos de código diretos (o maior tem 7: `core/agent-session`, `core/export-html`, `core/models/model-runtime`,
`core/permissions/guard/hardening`). O comando de estrutura filtrado a `packages/coding-agent/test/core` imprime só as
seis linhas `over-800-lines` abaixo e nenhuma `over-7-code-files`. Diretórios esvaziados e removidos (pelo `git mv`):
`test/permissions`, `test/sandbox`, `test/session-manager`, `test/session-wiring`, `test/core/bg-sessions`,
`test/harness/permissions`, `test/harness/cli-bridge`, `test/harness/content-safety`, `test/harness/context-history`,
`test/harness/context-index`, `test/harness/package-manager`, `test/harness/search`, `test/harness/core/{compaction,cwd-switch,lifecycle,resource-bin,resources/references}`.
Continuam existindo só com arquivos de outra lane: `test/cli/`, `test/extensions/` (`ui-handoff.test.ts`),
`test/harness/core/appearance/`, `test/harness/core/resources/` (`resources-env.test.ts`), `test/harness/commands/`
(`update-binary.test.ts`).

Arquivos acima de 800 linhas (entrada da fase 2, nenhum dividido aqui): `tools.test.ts` 2031, `model-registry.test.ts`
2189, `model-resolver.test.ts` 882, `package-manager.test.ts` 3347, `resource-loader.test.ts` 1486,
`extensions-runner.test.ts` 1494 (os outros quatro da lista acima de 800 são de outra lane: `package-command-paths`,
`tree-selector`, `interactive-mode-status`, `rpc-prompt-response-semantics`).

## Testes

Antes (`vitest-file-results.py run`, 2026-12-02):

```text
~/.local/state/nycode-epic/test-layout/L05C-before.tsv: 292 files, tests passed 3821, failed 3, skipped 21
~/.local/state/nycode-epic/test-layout/L05C-before.tsv: files by status {'passed': 290, 'not-run': 1, 'failed': 1}
```

Depois (mesma lista, caminhos seguidos por `applied-moves.tsv`):

```text
~/.local/state/nycode-epic/test-layout/L05C-after.tsv: 292 files, tests passed 3821, failed 3, skipped 21
~/.local/state/nycode-epic/test-layout/L05C-after.tsv: files by status {'passed': 290, 'not-run': 1, 'failed': 1}
```

`vitest-file-results.py compare L05C-before.tsv L05C-after.tsv`:

```text
before: 292 files, tests passed 3821, failed 3, skipped 21
after: 292 files, tests passed 3821, failed 3, skipped 21
0 differences
```

Cada lote também passou por `compare` só dos seus arquivos (todos `0 differences`; ver Diário). Nenhum arquivo da lista
roda sob `node --test` (`*.test.mjs`/`*.test.cjs`).

Outras verificações finais: `node_modules/.bin/tsc --noEmit 2>&1 | grep '^packages/coding-agent/'` vazio;
`node scripts/check-ts-relative-imports.mjs` exit 0; `node_modules/.bin/biome check --write packages/coding-agent/test/core`
corrigiu 14 arquivos (quebra de linha de imports que ficaram mais longos) e a segunda passada não tem achados;
`check-path-fragments.py packages/coding-agent/test/core` imprime uma linha STALE, explicada abaixo.

`STALE packages/coding-agent/test/core/resources/package-manager/package-manager.test.ts:2514: extensions/subagent/agents.ts`:
é o caminho de um arquivo criado num pacote temporário do teste (`join(pkgDir, "extensions", "subagent", "agents.ts")`),
não um caminho do repositório; está certo como está.

## Partição proposta para a fase 2

Grupos disjuntos de `test/core/**` (linhas de teste; o fonte espelhado em `src/core/<mesmo nome>` vai junto):

| Grupo | Diretórios | Linhas de teste | Arquivos acima de 800 |
| --- | --- | --- | --- |
| 1 | `agent-session` | 8434 | nenhum |
| 2 | `resources`, `prompts` | 8481 | `package-manager.test.ts` 3347, `resource-loader.test.ts` 1486 |
| 3 | `tools` | 6860 | `tools.test.ts` 2031 |
| 4 | `models`, `auth`, `providers` | 6699 | `model-registry.test.ts` 2189, `model-resolver.test.ts` 882 |
| 5 | `permissions`, `sandbox` | 6549 | nenhum |
| 6 | `compaction`, `session` | 8266 | nenhum |
| 7 | `extensions`, `settings`, `audit-regressions` | 6940 | `runner.test.ts` 1494; os seis de `audit-regressions` devem ser divididos por área |
| 8 | raiz de `core`, `export-html`, `cwd-switch`, `prompt-cache`, `lifecycle`, `bug-report`, `exec`, `worktree`, `http`, `trust`, `plugins`, `background-sessions`, `content-safety`, `context-index`, `structured-read`, `keybindings`, `web` | 6818 | nenhum |

## Falhas que já existiam

| Arquivo | passed | failed | skipped | status |
| --- | --- | --- | --- | --- |
| packages/coding-agent/test/tool-renderer-examples.test.ts | 0 | 3 | 0 | failed (de outra lane; não movido) |
| packages/coding-agent/test/harness/core/resources/fixture.ts | 0 | 0 | 0 | not-run (arquivo de suporte, não é teste) |

## Testes instáveis

(nenhum até agora)

## Arquivos de outra lane

| Arquivo | Destino proposto | Por quê |
| --- | --- | --- |
| packages/coding-agent/test/auth-logout.test.ts | packages/coding-agent/test/cli/auth/auth-logout.test.ts (L05E) | testa código de src/cli |
| packages/coding-agent/test/cli-governance.test.ts | packages/coding-agent/test/cli/governance-commands.test.ts (L05E) | testa código de src/cli |
| packages/coding-agent/test/output-schema.test.ts | packages/coding-agent/test/cli/args/output-schema.test.ts (L05E) | testa código de src/cli |
| packages/coding-agent/test/session-id-readonly.test.ts | packages/coding-agent/test/main/session-id.test.ts (L05E) | testa src/main.ts |
| packages/coding-agent/test/main-startup-model-fallback.test.ts | packages/coding-agent/test/main/startup-model-fallback.test.ts (L05E) | testa src/main.ts |
| packages/coding-agent/test/package-command-paths.test.ts | packages/coding-agent/test/package-manager-cli/package-command-paths.test.ts (L05E) | testa src/package-manager-cli.ts |
| packages/coding-agent/test/harness/commands/update-binary.test.ts | packages/coding-agent/test/package-manager-cli/update-binary.test.ts (L05E) | testa src/package-manager-cli.ts |
| packages/coding-agent/test/safe-file-io.test.ts | packages/coding-agent/test/fs/safe-file-io.test.ts (L05E) | testa src/fs/safe-file-io.ts |
| packages/coding-agent/test/config-schemas.test.ts | packages/coding-agent/test/scripts/generate-schemas.test.ts (L05E) | a entrada é scripts/generate-schemas.ts (renderConfigSchemas) |
| packages/coding-agent/test/config-selector.test.ts | packages/coding-agent/test/modes/interactive/components/settings/config-selector.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/custom-editor-keybindings.test.ts | packages/coding-agent/test/modes/interactive/components/input-area/custom-editor-keybindings.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/custom-message.test.ts | packages/coding-agent/test/modes/interactive/components/messages/custom-message.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/extension-keybinding-hints.test.ts | packages/coding-agent/test/modes/interactive/components/extension-keybinding-hints.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/footer-width.test.ts | packages/coding-agent/test/modes/interactive/components/input-area/footer-width.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/mermaid.test.ts | packages/coding-agent/test/modes/interactive/components/markdown/mermaid.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/tool-execution-component.test.ts | packages/coding-agent/test/modes/interactive/components/tool-output/tool-execution.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/session-selector-path-delete.test.ts | packages/coding-agent/test/modes/interactive/components/session-selectors/session-selector-path-delete.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/session-selector-rename-error.test.ts | packages/coding-agent/test/modes/interactive/components/session-selectors/session-selector-rename-error.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/session-selector-rename.test.ts | packages/coding-agent/test/modes/interactive/components/session-selectors/session-selector-rename.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/session-selector-search.test.ts | packages/coding-agent/test/modes/interactive/components/session-selectors/session-selector-search.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/session-selector-selection.test.ts | packages/coding-agent/test/modes/interactive/components/session-selectors/session-selector-selection.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/tree-selector.test.ts | packages/coding-agent/test/modes/interactive/components/session-selectors/tree-selector.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/interactive-mode-bash-concurrency.test.ts | packages/coding-agent/test/modes/interactive/interactive-mode/bash-concurrency.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/interactive-mode-extension-changelog.test.ts | packages/coding-agent/test/modes/interactive/interactive-mode/extension-changelog.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/interactive-mode-import-command.test.ts | packages/coding-agent/test/modes/interactive/interactive-mode/import-command.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/interactive-mode-import-missing-cwd.test.ts | packages/coding-agent/test/modes/interactive/interactive-mode/import-missing-cwd.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/interactive-mode-resume-missing-cwd.test.ts | packages/coding-agent/test/modes/interactive/interactive-mode/resume-missing-cwd.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/interactive-mode-status.test.ts | packages/coding-agent/test/modes/interactive/interactive-mode/status.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/harness/core/appearance/header-no-color.test.ts | packages/coding-agent/test/modes/interactive/header-no-color.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/harness/core/appearance/nycode-themes.test.ts | packages/coding-agent/test/modes/interactive/theme/nycode-themes.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/program-status-reporter.test.ts | packages/coding-agent/test/modes/interactive/program-status-reporter.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/rpc-prompt-response-semantics.test.ts | packages/coding-agent/test/modes/rpc/rpc-prompt-response-semantics.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |
| packages/coding-agent/test/tool-renderer-examples.test.ts | packages/coding-agent/test/examples/extensions/tool-renderer-examples.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-custom-provider-anthropic-oauth.test.ts | packages/coding-agent/test/examples/extensions/custom-provider-anthropic/oauth.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-custom-provider-anthropic-usage.test.ts | packages/coding-agent/test/examples/extensions/custom-provider-anthropic/usage.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-games.test.ts | packages/coding-agent/test/examples/extensions/games.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-gondolin-cancel.test.ts | packages/coding-agent/test/examples/extensions/gondolin/cancel.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-gondolin.test.ts | packages/coding-agent/test/examples/extensions/gondolin/gondolin.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-misc-lows.test.ts | packages/coding-agent/test/examples/extensions/questionnaire-summarize-handoff.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-plan-mode.test.ts | packages/coding-agent/test/examples/extensions/agent-workflows/plan-mode.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/plan-mode-extension.test.ts | packages/coding-agent/test/examples/extensions/agent-workflows/plan-mode-extension.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/subagent-extension.test.ts | packages/coding-agent/test/examples/extensions/agent-workflows/subagent.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-preset.test.ts | packages/coding-agent/test/examples/extensions/commands/preset.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-ssh-quoting.test.ts | packages/coding-agent/test/examples/extensions/tools/ssh-quoting.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-todo-branching.test.ts | packages/coding-agent/test/examples/extensions/tools/todo-branching.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/examples-truncated-tool-exec.test.ts | packages/coding-agent/test/examples/extensions/tools/truncated-tool.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/compaction-extensions-example.test.ts | packages/coding-agent/test/examples/extensions/sessions/custom-compaction.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/trigger-compact-extension.test.ts | packages/coding-agent/test/examples/extensions/sessions/trigger-compact.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/git-merge-and-resolve-extension.test.ts | packages/coding-agent/test/examples/extensions/git/git-merge-and-resolve.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/input-transform-streaming-example.test.ts | packages/coding-agent/test/examples/extensions/input-and-events/input-transform-streaming.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/jev-router-example.test.ts | packages/coding-agent/test/examples/extensions/providers/jev-router.test.ts (L05E) | testa um exemplo de examples/extensions (o import principal é o exemplo) |
| packages/coding-agent/test/llama-ui.test.ts | packages/coding-agent/test/extensions/llama/ui.test.ts (L05D) | testa código de src/extensions (a extensão do caminho proposto) |
| packages/coding-agent/test/mcp-manager-view.test.ts | packages/coding-agent/test/extensions/mcp/ui.test.ts (L05D) | testa código de src/extensions (a extensão do caminho proposto) |
| packages/coding-agent/test/mcp-oauth-refresh.test.ts | packages/coding-agent/test/extensions/mcp/oauth/oauth-refresh.test.ts (L05D) | testa código de src/extensions (a extensão do caminho proposto) |
| packages/coding-agent/test/mcp-oauth-store.test.ts | packages/coding-agent/test/extensions/mcp/oauth/oauth-store.test.ts (L05D) | testa código de src/extensions (a extensão do caminho proposto) |
| packages/coding-agent/test/web-fetch-guards.test.ts | packages/coding-agent/test/extensions/web/web-fetch-guards.test.ts (L05D) | testa código de src/extensions (a extensão do caminho proposto) |
| packages/coding-agent/test/extensions/ui-handoff.test.ts | packages/coding-agent/test/extensions/ui/handoff.test.ts (L05D) | testa código de src/extensions (a extensão do caminho proposto) |
| packages/coding-agent/test/harness/core/resources/resources-env.test.ts | packages/coding-agent/test/extensions/claude-rules/resources-env.test.ts (L05D) | testa código de src/extensions (a extensão do caminho proposto) |
| packages/coding-agent/test/export-jsonl-share.test.ts | packages/coding-agent/test/modes/interactive/session-sharing/session-share.test.ts (L05E) | testa código de src/modes (componente, InteractiveMode ou RPC) |

## Ripples

MENTIONS por lote (linhas em arquivos versionados que ainda citam o caminho antigo completo; o orquestrador reescreve):

| Lote | MENTIONS | Caminho completo em listas (só contado) |
| --- | --- | --- |
| agent-session | 41 linhas em 16 arquivos | `scripts/fork/seams.txt:8` (cache-warm-identity), `.leak-allow:128` (sdk-client-identity) |
| compaction | 19 linhas em 10 arquivos | `scripts/fork/seams.txt:16` (compact-threshold), `scripts/fork/seams.txt:25` (session-limit); `.gitleaksignore:33` é a impressão digital de um commit antigo (`b304fb5…:caminho:regra:linha`) e não deve mudar |
| session | 16 linhas em 8 arquivos (todas em docs/audits) | nenhum |
| tools | 39 linhas em 18 arquivos | `scripts/fork/seams.txt:15` (bash-timeout) |
| models | 32 linhas em 9 arquivos | nenhum |
| resources | 49 linhas em 15 arquivos | `.leak-allow:120` (context-dedupe-and-deadline), `scripts/fork/seams.txt:13,14,20` (builtin-resources, builtin-instructions, package-files), `scripts/ci/lint/residuo/residuo-allow.txt:31` (builtin-instructions) |
| settings | 19 linhas em 9 arquivos | `scripts/fork/seams.txt:10,11` (settings-env, settings-keys) |
| misc | 77 linhas em 29 arquivos | `.leak-allow:69,121,123,130` (local-env, crash-log, cli-bridge, zcode-track2), `scripts/ci/lint/criterio2/criterio2-allow.txt:23` (cli-bridge), `scripts/ci/lint/residuo/residuo-allow.txt:27,72` (extensions-discovery), `scripts/fork/seams.txt:19,30,31` (local-env, cwd-switch/index, supervisor) |
| permissions | 27 linhas em 13 arquivos | `.leak-allow:68` (decide-table), `scripts/fork/seams.txt:18` (gate) |

Ripples (caminho curto, padrão ou nome; nenhuma ferramenta reescreve), `arquivo | texto antigo | texto novo | por quê`:

| Arquivo | Antigo | Novo | Por quê |
| --- | --- | --- | --- |
| docs/migration/nycode-core/03-mapa-de-migracao.md:103 | `test/harness/core/cache-warm-identity.test.ts` | `test/core/agent-session/sdk/cache-warm-identity.test.ts` | caminho curto (sem `packages/coding-agent/`) |
| docs/migration/nycode-core/03-mapa-de-migracao.md:107 | `test/harness/core/compact-threshold.test.ts` | `test/core/compaction/triggers/threshold.test.ts` | caminho curto |
| scripts/ci/stryker/vitest.stryker.config.ts:17 | `exclude: ["test/harness/permissions/guard/guard-pathological.test.ts"],` | `exclude: ["test/core/permissions/guard/pathological-inputs.test.ts"],` | caminho relativo ao pacote numa config fora do pacote |
| docs/migration/nycode-core/03-mapa-de-migracao.md:108 | `test/harness/permissions/bypass-command.test.ts` | `test/core/permissions/bypass-command.test.ts` | caminho curto |
| docs/migration/nycode-core/03-mapa-de-migracao.md:106 | `test/harness/core/bash-timeout.test.ts` | `test/core/tools/shell/bash-timeout.test.ts` | caminho curto |
| packages/coding-agent/resources/bin/usage.mjs:2 | `(test/harness/core/resource-bin/usage-drift.test.ts keeps it in sync)` | `(test/core/resources/builtin-resources/embedded-resources/usage-drift.test.ts keeps it in sync)` | comentário com caminho curto; o teste só compara o fim do arquivo (`endsWith`), mudar o cabeçalho é seguro |
| docs/migration/nycode-core/03-mapa-de-migracao.md:101 | `test/harness/core/settings-env.test.ts` | `test/core/settings/settings-env.test.ts` | caminho curto |
| docs/migration/nycode-core/12-checklist-mestre.md:134 | `test/harness/permissions/bypass-command.test.ts` | `test/core/permissions/bypass-command.test.ts` | caminho curto |
| packages/coding-agent/test/harness/claude-hooks/bridge/hook-rewrite-recheck.test.ts:96 (arquivo da L05D) | `(test/harness/permissions/guard-bypasses.test.ts,` | `(test/core/permissions/guard/guard-bypasses.test.ts,` | comentário com caminho curto num arquivo de outra lane |

## Achado: falsos positivos da ferramenta de mover

`apply-move-map.py` reescreve, dentro de um arquivo movido, todo literal relativo que resolve a um caminho existente a
partir do diretório antigo do arquivo, mesmo quando o literal é dado de teste e não caminho do repositório. Casos
achados e revertidos à mão neste trabalho (auditoria linha a linha `git show HEAD:<antigo>` contra o novo, só linhas
que não são import):

| Arquivo novo:linha | Literal original | Reescrito para | Efeito se ficasse |
| --- | --- | --- | --- |
| core/resources/resource-loader/resource-loader.test.ts:1314, 1398 | `"../.."` (conteúdo do `commondir` de um worktree falso) | `"../../../../.."` | 2 testes falham (`nested worktree dedup`) |
| core/resources/resource-loader/resource-loader.test.ts:1387 | `` `../..` `` (comentário) | `` `../../../../..` `` | comentário errado |
| core/resources/package-manager/package-manager.test.ts:748 | `changelogPath: "../CHANGELOG.md"` (manifesto de um pacote temporário) | `"../../../../CHANGELOG.md"` | o teste ainda passa, mas deixa de testar o caso `../` |
| core/tools/tools.test.ts:1229, 1329 | `"./"` em comentário | `"../../"` | comentário errado |

As outras lanes que movem arquivos com literais `".."`, `"../.."`, `"./"` ou `"../X"` como dado estão expostas ao mesmo
defeito; um teste verde não o revela (caso do `changelogPath`).

## Ripples para a L05E

Nenhum.

## O que não foi feito e por quê

- Os 59 arquivos de "Arquivos de outra lane" não foram movidos: o destino deles está fora de `test/core/**`.
- Nenhum arquivo foi dividido (proibido nesta unidade): os seis de `core/audit-regressions/` e os seis acima de 800
  linhas ficam para a fase 2.
- Ripples fora do pacote (seams, allow lists, docs com caminho curto, `vitest.stryker.config.ts`, `usage.mjs`) não foram
  aplicados: listados acima para o orquestrador.
- Nenhum ripple para a L05E: `vitest.config.ts` e os `scripts` do `package.json` não citam nenhum caminho antigo desta lista.

## Diário

- 2026-12-02 19:55: primeira execução. Contratos e brief lidos. Relatório criado.
- 2026-12-02 20:00: baseline gravado (`L05C-before.tsv`, 292 arquivos, 3821/3/21). Inventário e leitura de cabeçalhos,
  imports e títulos de `describe` dos 292 arquivos feitos. Árvore alvo e mapa completo escritos. Próximo: lotes na ordem
  agent-session, compaction, session, permissions, tools, models, resources, settings, misc.
- 2026-12-02 20:15: lote `agent-session` aplicado (32 movimentos, 175 literais reescritos). tsc limpo no pacote; Vitest dos 32: `0 differences` (184/0/16). Próximo: lote `compaction`.
- 2026-12-02 20:25: lote `compaction` aplicado (17 movimentos, 59 literais). Corrigido à mão: `core/compaction/compaction.test.ts:35` (`join(__dirname, "fixtures/...")` -> `"../../fixtures/..."`). tsc limpo; Vitest `0 differences` (176/0/2). Próximo: lote `session`.
- 2026-12-02 20:30: lote `session` aplicado (18 movimentos, 48 literais). tsc limpo; Vitest `0 differences` (180/0/0). Próximo: lote `permissions` (inclui sandbox).
- 2026-12-02 20:40: lote `permissions` aplicado (28 movimentos, 59 literais; inclui `test/sandbox`). tsc limpo; Vitest `0 differences` (925/0/1). Próximo: lote `tools`.
- 2026-12-02 20:50: lote `tools` aplicado (34 movimentos, 137 literais; a ferramenta reescreveu os `resolve(__dirname, "../src/...")` e `new URL("../src/...")`). tsc limpo; Vitest `0 differences` (400/0/0). Próximo: lote `models` (inclui auth e providers).
- 2026-12-02 20:55: lote `models` aplicado (20 movimentos, 49 literais; inclui auth e providers). `models-example` mantém a mesma profundidade, `new URL("../../../examples/...")` segue certo. tsc limpo; Vitest `0 differences` (295/0/0). Próximo: lote `resources` (inclui prompts).
- 2026-12-02 21:10: lote `resources` aplicado (25 movimentos, 65 literais; inclui prompts). Corrigido à mão: `core/prompts/skills.test.ts` (6 `resolve(__dirname, "fixtures/...")` -> `"../../fixtures/..."`). Achado e revertido: a ferramenta reescreveu literais de dado (ver "Achado: falsos positivos"); auditoria de todos os lotes já aplicados feita, 6 linhas revertidas. tsc limpo; Vitest `0 differences` (386/0/0) depois da reversão. Próximo: lote `settings`.
- 2026-12-02 21:20: lote `settings` aplicado (8 movimentos, 12 literais). tsc limpo; Vitest `0 differences` (286/0/0).
- 2026-12-02 21:35: lote `misc` aplicado (47 movimentos, 206 literais). Corrigido à mão: `core/http/ssl-cert-file.test.ts:9` (`join(import.meta.dirname, "fixtures", "tls")` -> `"../../fixtures", "tls"`). Auditoria de literais de dado: nenhum falso positivo novo. tsc limpo; Vitest `0 differences` (477/0/2). Todos os 9 lotes aplicados (229 movimentos; 4 arquivos já estavam no lugar). Próximo: remover diretórios vazios, estrutura, biome, check-ts-relative-imports, check-path-fragments, rodada final e compare.
- 2026-12-02 22:05: fim. Diretórios esvaziados já removidos pelo `git mv`. Estrutura sem `over-7-code-files` em `test/core`; `check-ts-relative-imports` ok; biome `--write` em `test/core` (14 arquivos, só quebra de linha de import) e limpo; `check-path-fragments` com 1 STALE explicado; tsc limpo; rodada final `L05C-after.tsv` e `compare`: `0 differences` (3821/3/21 antes e depois). Status: completo.
