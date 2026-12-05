# L04B: layout de packages/coding-agent/examples (fase 1)

## Diário

- 2026-12-01: relatório criado. Inventário feito (104 arquivos de código; extensions=70, sdk=14 diretos). Baseline `tsc --noEmit -p packages/coding-agent/examples/tsconfig.json`: saída vazia (0 erros). Mapas gerados em `layout-maps/L04B-{sdk,extensions-files,extensions-dirs}.tsv` (gerados por script a partir de `git ls-files`). Próximo: baseline dos testes que carregam exemplos, dry-run e aplicação dos lotes.

## Árvore alvo

Decisão: `with-deps/`, `custom-provider-anthropic/` e `gondolin/` ficam na raiz de `extensions/`: são workspaces npm (`package.json` raiz `workspaces`, `package-lock.json`, `knip.json`, `node_modules/` por symlink); movê-los criaria ripples em lockfile e quebraria symlinks sem ganho para o limite de 7 (diretórios não contam). Também ficam `rpc-client.ts` e `rpc-extension-ui.ts` na raiz de `examples/` (2 arquivos de código, abaixo do limite).

sdk/ (números dos arquivos mantidos = ordem de leitura)
- `01-session-inputs/`: 01-07, o que se passa a uma sessão (modelo, prompt, skills, tools, extensions, context files)
- `02-services-and-runtime/`: 08-14, templates, credenciais, settings, sessões, controle total, runtime, codemode/MCP

extensions/
- `tools/`: ferramentas próprias e substituição de ferramentas nativas
- `rendering/`: renderização de ferramentas, mensagens e entradas de sessão
- `dialogs/`: perguntas e confirmações ao usuário via `ctx.ui`
- `safety-gates/`: eventos que bloqueiam ou confirmam ações
- `git/`: integração com git
- `input-and-events/`: transformação de entrada, mensagens do usuário e barramento de eventos
- `editor-and-chrome/`: editor, autocomplete, rodapé e cabeçalho
- `status-and-indicators/`: status, indicadores de trabalho, widgets e título
- `terminal-integration/`: notificações, tema do sistema, shell interativo, spawn do bash
- `overlays/`: overlays (+ `doom-overlay/`)
- `games/`: jogos com UI própria
- `commands/`: comandos e atalhos
- `sessions/`: nome, bookmarks, handoff, resumo e compactação
- `prompts-and-resources/`: system prompt e recursos dinâmicos (+ `dynamic-resources/`)
- `providers/`: provedores e modelos virtuais (+ `custom-provider-gitlab-duo/`)
- `agent-workflows/`: `plan-mode/`, `subagent/`
- raiz: `custom-provider-anthropic/`, `gondolin/`, `with-deps/` (workspaces)

## Mapa de movimentos e renomeações (old<TAB>new; nenhuma renomeação de arquivo)

```text
sdk/01-minimal.ts sdk/01-session-inputs/01-minimal.ts
sdk/02-custom-model.ts sdk/01-session-inputs/02-custom-model.ts
sdk/03-custom-prompt.ts sdk/01-session-inputs/03-custom-prompt.ts
sdk/04-skills.ts sdk/01-session-inputs/04-skills.ts
sdk/05-tools.ts sdk/01-session-inputs/05-tools.ts
sdk/06-extensions.ts sdk/01-session-inputs/06-extensions.ts
sdk/07-context-files.ts sdk/01-session-inputs/07-context-files.ts
sdk/08-prompt-templates.ts sdk/02-services-and-runtime/08-prompt-templates.ts
sdk/09-api-keys-and-oauth.ts sdk/02-services-and-runtime/09-api-keys-and-oauth.ts
sdk/10-settings.ts sdk/02-services-and-runtime/10-settings.ts
sdk/11-sessions.ts sdk/02-services-and-runtime/11-sessions.ts
sdk/12-full-control.ts sdk/02-services-and-runtime/12-full-control.ts
sdk/13-session-runtime.ts sdk/02-services-and-runtime/13-session-runtime.ts
sdk/14-codemode-mcp.ts sdk/02-services-and-runtime/14-codemode-mcp.ts
extensions/auto-commit-on-exit.ts extensions/git/auto-commit-on-exit.ts
extensions/bash-spawn-hook.ts extensions/terminal-integration/bash-spawn-hook.ts
extensions/bookmark.ts extensions/sessions/bookmark.ts
extensions/border-status-editor.ts extensions/editor-and-chrome/border-status-editor.ts
extensions/built-in-tool-renderer.ts extensions/rendering/built-in-tool-renderer.ts
extensions/claude-rules.ts extensions/prompts-and-resources/claude-rules.ts
extensions/commands.ts extensions/commands/commands.ts
extensions/confirm-destructive.ts extensions/safety-gates/confirm-destructive.ts
extensions/custom-compaction.ts extensions/sessions/custom-compaction.ts
extensions/custom-footer.ts extensions/editor-and-chrome/custom-footer.ts
extensions/custom-header.ts extensions/editor-and-chrome/custom-header.ts
extensions/debug-provider.ts extensions/providers/debug-provider.ts
extensions/dirty-repo-guard.ts extensions/safety-gates/dirty-repo-guard.ts
extensions/dynamic-tools.ts extensions/tools/dynamic-tools.ts
extensions/entry-renderer.ts extensions/rendering/entry-renderer.ts
extensions/event-bus.ts extensions/input-and-events/event-bus.ts
extensions/file-trigger.ts extensions/input-and-events/file-trigger.ts
extensions/git-checkpoint.ts extensions/git/git-checkpoint.ts
extensions/git-merge-and-resolve.ts extensions/git/git-merge-and-resolve.ts
extensions/github-issue-autocomplete.ts extensions/editor-and-chrome/github-issue-autocomplete.ts
extensions/handoff.ts extensions/sessions/handoff.ts
extensions/hello.ts extensions/tools/hello.ts
extensions/hidden-thinking-label.ts extensions/status-and-indicators/hidden-thinking-label.ts
extensions/inline-bash.ts extensions/input-and-events/inline-bash.ts
extensions/input-transform-streaming.ts extensions/input-and-events/input-transform-streaming.ts
extensions/input-transform.ts extensions/input-and-events/input-transform.ts
extensions/interactive-shell.ts extensions/terminal-integration/interactive-shell.ts
extensions/jev-router.ts extensions/providers/jev-router.ts
extensions/mac-system-theme.ts extensions/terminal-integration/mac-system-theme.ts
extensions/message-renderer.ts extensions/rendering/message-renderer.ts
extensions/minimal-mode.ts extensions/rendering/minimal-mode.ts
extensions/modal-editor.ts extensions/editor-and-chrome/modal-editor.ts
extensions/model-status.ts extensions/status-and-indicators/model-status.ts
extensions/notify.ts extensions/terminal-integration/notify.ts
extensions/overlay-qa-tests.ts extensions/overlays/overlay-qa-tests.ts
extensions/overlay-test.ts extensions/overlays/overlay-test.ts
extensions/permission-gate.ts extensions/safety-gates/permission-gate.ts
extensions/pirate.ts extensions/prompts-and-resources/pirate.ts
extensions/preset.ts extensions/commands/preset.ts
extensions/project-trust.ts extensions/safety-gates/project-trust.ts
extensions/prompt-customizer.ts extensions/prompts-and-resources/prompt-customizer.ts
extensions/protected-paths.ts extensions/safety-gates/protected-paths.ts
extensions/provider-payload.ts extensions/providers/provider-payload.ts
extensions/qna.ts extensions/dialogs/qna.ts
extensions/question.ts extensions/dialogs/question.ts
extensions/questionnaire.ts extensions/dialogs/questionnaire.ts
extensions/rainbow-editor.ts extensions/editor-and-chrome/rainbow-editor.ts
extensions/reload-runtime.ts extensions/commands/reload-runtime.ts
extensions/rpc-demo.ts extensions/dialogs/rpc-demo.ts
extensions/send-user-message.ts extensions/input-and-events/send-user-message.ts
extensions/session-name.ts extensions/sessions/session-name.ts
extensions/shutdown-command.ts extensions/commands/shutdown-command.ts
extensions/snake.ts extensions/games/snake.ts
extensions/space-invaders.ts extensions/games/space-invaders.ts
extensions/ssh.ts extensions/tools/ssh.ts
extensions/status-line.ts extensions/status-and-indicators/status-line.ts
extensions/structured-output.ts extensions/tools/structured-output.ts
extensions/summarize.ts extensions/sessions/summarize.ts
extensions/system-prompt-header.ts extensions/prompts-and-resources/system-prompt-header.ts
extensions/tic-tac-toe.ts extensions/games/tic-tac-toe.ts
extensions/timed-confirm.ts extensions/dialogs/timed-confirm.ts
extensions/titlebar-spinner.ts extensions/status-and-indicators/titlebar-spinner.ts
extensions/todo.ts extensions/tools/todo.ts
extensions/tool-override.ts extensions/tools/tool-override.ts
extensions/tools.ts extensions/commands/tools.ts
extensions/trigger-compact.ts extensions/sessions/trigger-compact.ts
extensions/truncated-tool.ts extensions/tools/truncated-tool.ts
extensions/widget-placement.ts extensions/status-and-indicators/widget-placement.ts
extensions/working-indicator.ts extensions/status-and-indicators/working-indicator.ts
extensions/working-message-test.ts extensions/status-and-indicators/working-message-test.ts
extensions/custom-provider-gitlab-duo/.gitignore extensions/providers/custom-provider-gitlab-duo/.gitignore
extensions/custom-provider-gitlab-duo/index.ts extensions/providers/custom-provider-gitlab-duo/index.ts
extensions/custom-provider-gitlab-duo/package.json extensions/providers/custom-provider-gitlab-duo/package.json
extensions/custom-provider-gitlab-duo/test.ts extensions/providers/custom-provider-gitlab-duo/test.ts
extensions/doom-overlay/.gitignore extensions/overlays/doom-overlay/.gitignore
extensions/doom-overlay/README.md extensions/overlays/doom-overlay/README.md
extensions/doom-overlay/doom-component.ts extensions/overlays/doom-overlay/doom-component.ts
extensions/doom-overlay/doom-engine.ts extensions/overlays/doom-overlay/doom-engine.ts
extensions/doom-overlay/doom-keys.ts extensions/overlays/doom-overlay/doom-keys.ts
extensions/doom-overlay/doom/build.sh extensions/overlays/doom-overlay/doom/build.sh
extensions/doom-overlay/doom/build/doom.js extensions/overlays/doom-overlay/doom/build/doom.js
extensions/doom-overlay/doom/build/doom.wasm extensions/overlays/doom-overlay/doom/build/doom.wasm
extensions/doom-overlay/doom/doomgeneric_pi.c extensions/overlays/doom-overlay/doom/doomgeneric_pi.c
extensions/doom-overlay/index.ts extensions/overlays/doom-overlay/index.ts
extensions/doom-overlay/wad-finder.ts extensions/overlays/doom-overlay/wad-finder.ts
extensions/dynamic-resources/SKILL.md extensions/prompts-and-resources/dynamic-resources/SKILL.md
extensions/dynamic-resources/dynamic.json extensions/prompts-and-resources/dynamic-resources/dynamic.json
extensions/dynamic-resources/dynamic.md extensions/prompts-and-resources/dynamic-resources/dynamic.md
extensions/dynamic-resources/index.ts extensions/prompts-and-resources/dynamic-resources/index.ts
extensions/plan-mode/README.md extensions/agent-workflows/plan-mode/README.md
extensions/plan-mode/index.ts extensions/agent-workflows/plan-mode/index.ts
extensions/plan-mode/utils.ts extensions/agent-workflows/plan-mode/utils.ts
extensions/subagent/README.md extensions/agent-workflows/subagent/README.md
extensions/subagent/agents.ts extensions/agent-workflows/subagent/agents.ts
extensions/subagent/agents/planner.md extensions/agent-workflows/subagent/agents/planner.md
extensions/subagent/agents/reviewer.md extensions/agent-workflows/subagent/agents/reviewer.md
extensions/subagent/agents/scout.md extensions/agent-workflows/subagent/agents/scout.md
extensions/subagent/agents/worker.md extensions/agent-workflows/subagent/agents/worker.md
extensions/subagent/index.ts extensions/agent-workflows/subagent/index.ts
extensions/subagent/prompts/implement-and-review.md extensions/agent-workflows/subagent/prompts/implement-and-review.md
extensions/subagent/prompts/implement.md extensions/agent-workflows/subagent/prompts/implement.md
extensions/subagent/prompts/scout-and-plan.md extensions/agent-workflows/subagent/prompts/scout-and-plan.md
```
