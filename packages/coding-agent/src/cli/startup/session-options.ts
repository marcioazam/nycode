// The agent session's options from the parsed flags, settings and the selected session.

import { modelsAreEqual } from "@nycode/ai";
import type { AgentSessionRuntimeDiagnostic } from "../../core/agent-session/agent-session-services.ts";
import type { CreateAgentSessionOptions } from "../../core/agent-session/sdk.ts";
import { resolveCliModel, type ScopedModel } from "../../core/models/model-resolver.ts";
import type { ModelRuntime } from "../../core/models/model-runtime.ts";
import type { SettingsManager } from "../../core/settings/settings-manager.ts";
import type { ForkSnapshotManifest } from "../../extensions/subagent/fork/fork-snapshot.ts";
import { isLocalPath, resolvePath } from "../../fs/paths.ts";
import { createStructuredOutputToolDefinition } from "../../modes/structured-output.ts";
import { type Args, isValidThinkingLevel } from "../args/args.ts";

export function buildSessionOptions(
	parsed: Args,
	scopedModels: ScopedModel[],
	hasExistingSession: boolean,
	modelRuntime: ModelRuntime,
	settingsManager: SettingsManager,
	forkSnapshot?: ForkSnapshotManifest,
	parsedJsonSchema?: Record<string, unknown>,
): {
	options: CreateAgentSessionOptions;
	cliThinkingFromModel: boolean;
	diagnostics: AgentSessionRuntimeDiagnostic[];
} {
	const options: CreateAgentSessionOptions = {};
	const diagnostics: AgentSessionRuntimeDiagnostic[] = [];
	let cliThinkingFromModel = false;

	// Model from CLI
	// - supports --provider <name> --model <pattern>
	// - supports --model <provider>/<pattern>
	if (parsed.provider && !parsed.model) {
		diagnostics.push({
			type: "error",
			message: `--provider requires --model (for example: --provider ${parsed.provider} --model <pattern>)`,
		});
	}
	if (parsed.model) {
		const resolved = resolveCliModel({
			cliProvider: parsed.provider,
			cliModel: parsed.model,
			cliThinking: parsed.thinking,
			inlineApiKey: Boolean(parsed.apiKey),
			modelRuntime,
		});
		if (resolved.warning) {
			diagnostics.push({ type: "warning", message: resolved.warning });
		}
		if (resolved.error) {
			diagnostics.push({ type: "error", message: resolved.error });
		}
		if (resolved.model) {
			options.model = resolved.model;
			// Allow "--model <pattern>:<thinking>" as a shorthand.
			// Explicit --thinking still takes precedence (applied later).
			if (!parsed.thinking && resolved.thinkingLevel) {
				options.thinkingLevel = resolved.thinkingLevel;
				cliThinkingFromModel = true;
			}
		}
	}

	if (!options.model && scopedModels.length > 0 && !hasExistingSession) {
		// Check if saved default is in scoped models - use it if so, otherwise first scoped model
		const savedProvider = settingsManager.getDefaultProvider();
		const savedModelId = settingsManager.getDefaultModel();
		const savedModel = savedProvider && savedModelId ? modelRuntime.getModel(savedProvider, savedModelId) : undefined;
		const savedInScope = savedModel ? scopedModels.find((sm) => modelsAreEqual(sm.model, savedModel)) : undefined;

		if (savedInScope) {
			options.model = savedInScope.model;
			// Use thinking level from scoped model config if explicitly set
			if (!parsed.thinking && savedInScope.thinkingLevel) {
				options.thinkingLevel = savedInScope.thinkingLevel;
			}
		} else {
			options.model = scopedModels[0].model;
			// Use thinking level from first scoped model if explicitly set
			if (!parsed.thinking && scopedModels[0].thinkingLevel) {
				options.thinkingLevel = scopedModels[0].thinkingLevel;
			}
		}
	}

	// Thinking level from CLI (takes precedence over scoped model thinking levels set above)
	if (parsed.thinking) {
		options.thinkingLevel = parsed.thinking;
	}

	if (forkSnapshot) {
		if (!options.model && forkSnapshot.modelProvider && forkSnapshot.modelId) {
			const forkModel = modelRuntime.getModel(forkSnapshot.modelProvider, forkSnapshot.modelId);
			if (forkModel) {
				options.model = forkModel;
			}
		}
		if (
			!parsed.thinking &&
			!options.thinkingLevel &&
			forkSnapshot.thinkingLevel &&
			isValidThinkingLevel(forkSnapshot.thinkingLevel)
		) {
			options.thinkingLevel = forkSnapshot.thinkingLevel;
		}
	}

	// Scoped models for Ctrl+P cycling
	// Keep thinking level undefined when not explicitly set in the model pattern.
	// Undefined means "inherit current session thinking level" during cycling.
	if (scopedModels.length > 0) {
		options.scopedModels = scopedModels.map((sm) => ({
			model: sm.model,
			thinkingLevel: sm.thinkingLevel,
		}));
	}

	// API key from CLI - set as a non-persistent runtime override
	// (handled by caller before createAgentSession)

	// Tools
	if (parsed.noTools) {
		options.noTools = "all";
	} else if (parsed.noBuiltinTools) {
		options.noTools = "builtin";
	}
	if (parsed.tools) {
		options.tools = [...parsed.tools];
	} else if (forkSnapshot && !parsed.noTools && !parsed.noBuiltinTools) {
		if (forkSnapshot.activeTools.length > 0) {
			options.tools = [...forkSnapshot.activeTools];
		} else {
			options.noTools = "all";
		}
	}
	if (parsedJsonSchema) {
		options.customTools = [...(options.customTools ?? []), createStructuredOutputToolDefinition(parsedJsonSchema)];
	}
	if (parsed.excludeTools) {
		options.excludeTools = [...parsed.excludeTools];
	}
	if (parsed.restricted && !parsed.tools) {
		const restrictedExcluded = [
			"bash",
			"powershell",
			"run",
			"task_stop",
			"monitor",
			"codemode",
			"web_fetch",
			"web_search",
		];
		options.excludeTools = [...new Set([...(options.excludeTools ?? []), ...restrictedExcluded])];
	}
	if (parsed.maxBudgetUsd !== undefined) {
		options.maxBudgetUsd = parsed.maxBudgetUsd;
	} else if (process.env.NYCODE_MAX_BUDGET_USD !== undefined) {
		const envBudget = Number(process.env.NYCODE_MAX_BUDGET_USD);
		if (Number.isFinite(envBudget) && envBudget >= 0) {
			options.maxBudgetUsd = envBudget;
		}
	}
	if (parsed.maxTurns !== undefined) {
		options.maxTurns = parsed.maxTurns;
	}
	if (parsed.fallbackModel) {
		options.fallbackModel = parsed.fallbackModel;
	}
	if (parsed.excludeDynamicSystemPromptSections) {
		options.excludeDynamicSystemPromptSections = true;
	}

	return { options, cliThinkingFromModel, diagnostics };
}

export function resolveCliPaths(cwd: string, paths: string[] | undefined): string[] | undefined {
	return paths?.map((value) => (isLocalPath(value) ? resolvePath(value, cwd) : value));
}
