import type { InlineExtension } from "../core/extensions/types.ts";
import bypassPermissionsExtension from "../core/permissions/bypass-command.ts";
import accountsExtension from "./accounts/index.ts";
import antigravityAcpExtension from "./antigravity-acp/index.ts";
import applyPatchExtension from "./apply-patch/index.ts";
import autoResumeExtension from "./auto-resume/index.ts";
import bashMainGuardExtension from "./bash-main-guard/index.ts";
import chatMarginExtension from "./chat-margin/index.ts";
import claudeCommandsExtension from "./claude-commands/index.ts";
import claudeCompatExtension from "./claude-compat/index.ts";
import claudeHooksExtension from "./claude-hooks/index.ts";
import claudeRulesExtension from "./claude-rules/index.ts";
import claudeSkillsExtension from "./claude-skills/index.ts";
import codeBlocksExtension from "./code-blocks/index.ts";
import codemodeExtension from "./codemode/index.ts";
import commandPaletteExtension from "./command-palette/index.ts";
import commitExtension from "./commit/index.ts";
import compactionControlsExtension from "./compaction-controls/index.ts";
import completionGateExtension from "./completion-gate/index.ts";
import contextFileImportsExtension from "./context-file-imports/index.ts";
import contextUsageExtension from "./context-usage/index.ts";
import crossSessionExtension from "./cross-session/index.ts";
import dapExtension from "./dap/index.ts";
import devCommandsExtension from "./dev-commands/index.ts";
import devinExtension from "./devin/index.ts";
import diagnosticsExtension from "./diagnostics/index.ts";
import docsPointerExtension from "./docs-pointer/index.ts";
import effortSandwichExtension from "./effort-sandwich/index.ts";
import envSettingsExtension from "./env-settings/index.ts";
import fallbackChainsExtension from "./fallback-chains/index.ts";
import footerExtension from "./footer/index.ts";
import gitCheckpointExtension from "./git-checkpoint/index.ts";
import goalExtension from "./goal/index.ts";
import gptBasePromptExtension from "./gpt-base-prompt/index.ts";
import hashlineEditExtension from "./hashline-edit/index.ts";
import headlessLeanExtension from "./headless-lean/index.ts";
import hookMessageViewExtension from "./hook-message-view/index.ts";
import imageOpenExtension from "./image-open/index.ts";
import initExtension from "./init/index.ts";
import llamaExtension from "./llama/index.ts";
import lspExtension from "./lsp/index.ts";
import mcpExtension from "./mcp/index.ts";
import memoryExtension from "./memory/index.ts";
import modelIdentityExtension from "./model-identity/index.ts";
import modelLockExtension from "./model-lock/index.ts";
import monitorExtension from "./monitor/index.ts";
import notebookEditExtension from "./notebook-edit/index.ts";
import notifyExtension from "./notify/index.ts";
import outputStylesExtension from "./output-styles/index.ts";
import planGateExtension from "./plan-gate/index.ts";
import planModeExtension from "./plan-mode/index.ts";
import ponytailExtension from "./ponytail/index.ts";
import prefixCache1hExtension from "./prefix-cache-1h/index.ts";
import processTreeExtension from "./process-tree/index.ts";
import questionExtension from "./question/index.ts";
import queuedMessagesExtension from "./queued-messages/index.ts";
import runExtension from "./run/index.ts";
import secretsObfuscatorExtension from "./secrets-obfuscator/index.ts";
import sessionTitleExtension from "./session-title/index.ts";
import settingsFlagsExtension from "./settings-flags/index.ts";
import sheetDialogsExtension from "./sheet-dialogs/index.ts";
import statusLineExtension from "./status-line/index.ts";
import stickyPromptExtension from "./sticky-prompt/index.ts";
import subagentExtension from "./subagent/index.ts";
import syntaxCheckExtension from "./syntax-check/index.ts";
import todoExtension from "./todo/index.ts";
import { registerTurnCheck } from "./todo/turn-check.ts";
import toolGuardsExtension from "./tool-guards/index.ts";
import toolSearchExtension from "./tool-search/index.ts";
import transcriptRenderingExtension from "./transcript-rendering/index.ts";
import uiExtension from "./ui/index.ts";
import ultrathinkKeywordExtension from "./ultrathink-keyword/index.ts";
import webExtension from "./web/index.ts";
import workflowsExtension from "./workflows/index.ts";
import worktreeToolsExtension from "./worktree-tools/index.ts";

export const builtInExtensions: InlineExtension[] = [
	{ name: "llama.cpp", factory: llamaExtension, builtin: true },
	{ name: "devin", factory: devinExtension, builtin: true },
	{ name: "antigravity-acp", factory: antigravityAcpExtension, builtin: true },
	// Replaceable: an extension that registers `codemode`, `tool_search`, or `/mcp` (such as a third-party
	// MCP extension) takes over instead of running alongside the built-in one.
	{ name: "codemode", factory: codemodeExtension, replaceable: true, builtin: true },
	{ name: "tool-search", factory: toolSearchExtension, replaceable: true, builtin: true },
	{ name: "mcp", factory: mcpExtension, replaceable: true, builtin: true },
	// nycode: K5 one registration line per embedded extension, alphabetical, below this marker
	// Embedded Nycode extensions, in Nycode's load order (claude-rules first, then by name).
	{ name: "claude-rules", factory: claudeRulesExtension, builtin: true },
	{ name: "accounts", factory: accountsExtension, builtin: true },
	{ name: "commands", factory: claudeCommandsExtension, builtin: true },
	{ name: "context-imports", factory: contextFileImportsExtension, builtin: true },
	{ name: "context-usage", factory: contextUsageExtension, builtin: true },
	{ name: "contexto", factory: compactionControlsExtension, builtin: true },
	{ name: "cross-session", factory: crossSessionExtension, builtin: true },
	{ name: "env-settings", factory: envSettingsExtension, builtin: true },
	{ name: "git-checkpoint", factory: gitCheckpointExtension, builtin: true },
	{ name: "goal", factory: goalExtension, builtin: true },
	{ name: "hooks", factory: claudeHooksExtension, builtin: true },
	{ name: "init", factory: initExtension, builtin: true },
	{ name: "memory", factory: memoryExtension, builtin: true },
	{ name: "monitor", factory: monitorExtension, builtin: true },
	{ name: "notebook-edit", factory: notebookEditExtension, builtin: true },
	{ name: "notify", factory: notifyExtension, builtin: true },
	{ name: "output-styles", factory: outputStylesExtension, builtin: true },
	{ name: "plan-mode", factory: planModeExtension, builtin: true },
	{ name: "processos", factory: processTreeExtension, builtin: true },
	{ name: "question", factory: questionExtension, builtin: true },
	{ name: "run", factory: runExtension, builtin: true },
	{ name: "session-title", factory: sessionTitleExtension, builtin: true },
	{ name: "settings-flags", factory: settingsFlagsExtension, builtin: true },
	{ name: "skills-compat", factory: claudeSkillsExtension, builtin: true },
	{ name: "status-line", factory: statusLineExtension, builtin: true },
	{ name: "subagent", factory: subagentExtension, builtin: true },
	{ name: "thinking", factory: ultrathinkKeywordExtension, builtin: true },
	{ name: "todo", factory: todoExtension, builtin: true },
	{ name: "web", factory: webExtension, builtin: true },
	{ name: "workflows", factory: workflowsExtension, builtin: true },
	{ name: "worktree-tools", factory: worktreeToolsExtension, builtin: true },
	// Embedded nycode-lsp: a settings package listed right after Nycode in pre-migration Nycode, so it loads before the pre-migration Nycode extensions.
	{ name: "lsp", factory: lspExtension, builtin: true },
	// Embedded ponytail (D-54): the settings package listed after nycode-lsp in pre-migration Nycode, on by default.
	{ name: "ponytail", factory: ponytailExtension, builtin: true },
	// Embedded pre-migration Nycode extensions, in pre-migration Nycode's load order (after Nycode, by source file name).
	{ name: "auto-resume", factory: autoResumeExtension, builtin: true },
	{ name: "bash-main-guard", factory: bashMainGuardExtension, builtin: true },
	// nycode: K11 the logic lives with the permission engine in core/permissions/, this line only registers it.
	{ name: "bypass-permissions", factory: bypassPermissionsExtension, builtin: true },
	{ name: "chat-margin", factory: chatMarginExtension, builtin: true },
	{ name: "claude-compat", factory: claudeCompatExtension, builtin: true },
	{ name: "comandos", factory: commandPaletteExtension, builtin: true },
	{ name: "code-blocks", factory: codeBlocksExtension, builtin: true },
	{ name: "commit", factory: commitExtension, builtin: true },
	{ name: "completion-gate", factory: completionGateExtension, builtin: true },
	{ name: "dap", factory: dapExtension, builtin: true },
	{ name: "dev-commands", factory: devCommandsExtension, builtin: true },
	{ name: "diagnostico", factory: diagnosticsExtension, builtin: true },
	{ name: "effort-sandwich", factory: effortSandwichExtension, builtin: true },
	{ name: "fallback-chains", factory: fallbackChainsExtension, builtin: true },
	{ name: "folha", factory: sheetDialogsExtension, builtin: true },
	{ name: "footer", factory: footerExtension, builtin: true },
	{ name: "headless-lean", factory: headlessLeanExtension, builtin: true },
	{ name: "hashline-edit", factory: hashlineEditExtension, builtin: true },
	{ name: "hook-msgs", factory: hookMessageViewExtension, builtin: true },
	{ name: "docs-pointer", factory: docsPointerExtension, builtin: true },
	{ name: "image-open", factory: imageOpenExtension, builtin: true },
	{ name: "plan-gate", factory: planGateExtension, builtin: true },
	// After completion-gate and plan-gate: the todo turn check yields to a gate block already drafted in the same settle.
	{ name: "todo-turn-check", factory: registerTurnCheck, builtin: true },
	{ name: "prefix-cache-1h", factory: prefixCache1hExtension, builtin: true },
	{ name: "secrets-obfuscator", factory: secretsObfuscatorExtension, builtin: true },
	{ name: "sticky-prompt", factory: stickyPromptExtension, builtin: true },
	{ name: "syntax-check", factory: syntaxCheckExtension, builtin: true },
	{ name: "tool-guards", factory: toolGuardsExtension, builtin: true },
	{ name: "travar-modelos", factory: modelLockExtension, builtin: true },
	{ name: "ui", factory: uiExtension, builtin: true },
	{ name: "ui-visual", factory: transcriptRenderingExtension, builtin: true },
	{ name: "up-dequeue", factory: queuedMessagesExtension, builtin: true },
	// OpenCode audit extensions, each a no-op until its `experimental.*` flag is on. Last, so they act on the final
	// tool set (apply-patch) and on the prompt options after an output style has set its own (model-prompt yields to it).
	{ name: "apply-patch", factory: applyPatchExtension, builtin: true },
	{ name: "model-identity", factory: modelIdentityExtension, builtin: true },
	{ name: "model-prompt", factory: gptBasePromptExtension, builtin: true },
];
