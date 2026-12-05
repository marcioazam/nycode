/**
 * Model and thinking-level selection: set and cycle models, clamp thinking levels, record the live selection on
 * the branch, and ask side questions against the current session prefix.
 */

import type { ThinkingLevel } from "@nycode/agent-core";
import type { Context, ModelsSimpleStreamOptions, Tool } from "@nycode/ai";
import {
	type AssistantMessage,
	clampThinkingLevel,
	getSupportedThinkingLevels,
	type Model,
	modelsAreEqual,
	type UserMessage,
} from "@nycode/ai/compat";
import { formatNoModelSelectedMessage } from "../../auth/auth-guidance.ts";
import { estimateProjectedContextTokens } from "../../compaction/index.ts";
import { DEFAULT_THINKING_LEVEL, THINKING_LEVEL_OPTIONS } from "../../models/thinking-levels.ts";
import { getBranchSelection, isVirtualModel } from "../../models/virtual-models.ts";
import { getClientIdentity } from "../../providers/client-identity.ts";
import type { SessionEntry } from "../../session/session-manager.ts";
import type { ModelCycleResult, ModelMutationOptions } from "../agent-session-types.ts";

import type { SessionState } from "../state/session-state.ts";

/**
 * Index of the model to cycle to, or undefined when there is nothing to switch to.
 * When the current model is not in the list (currentIndex -1), forward picks the first
 * entry and backward the last, so a one-entry list still selects its only model.
 */
function getNextCycleIndex(
	currentIndex: number,
	length: number,
	direction: "forward" | "backward",
): number | undefined {
	if (length === 0) return undefined;
	if (currentIndex === -1) return direction === "forward" ? 0 : length - 1;
	if (length === 1) return undefined;
	return direction === "forward" ? (currentIndex + 1) % length : (currentIndex - 1 + length) % length;
}

export class ModelSelection {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	getThinkingLevelForModelSwitch(targetModel?: Model<any>, explicitLevel?: ThinkingLevel): ThinkingLevel {
		if (explicitLevel !== undefined) {
			return explicitLevel;
		}
		// Per-model default takes priority when switching to a model that has one
		if (targetModel) {
			const perModel = this.#s.settingsManager.getModelThinkingLevel(targetModel.provider, targetModel.id);
			if (perModel !== undefined) {
				return perModel;
			}
		}
		return (
			this.#s.settingsManager.getDefaultThinkingLevel() ?? this.#s.session.thinkingLevel ?? DEFAULT_THINKING_LEVEL
		);
	}

	clampThinkingLevel(level: ThinkingLevel, _availableLevels: ThinkingLevel[]): ThinkingLevel {
		return this.#s.session.model ? (clampThinkingLevel(this.#s.session.model, level) as ThinkingLevel) : "off";
	}

	async emitModelSelect(
		nextModel: Model<any>,
		previousModel: Model<any> | undefined,
		source: "set" | "cycle" | "restore",
	): Promise<void> {
		if (modelsAreEqual(previousModel, nextModel)) return;
		this.#s.consecutiveThrashCompactions = 0;
		await this.#s.extensionRunner.emit({
			type: "model_select",
			model: nextModel,
			previousModel,
			source,
		});
	}

	/**
	 * Set model directly.
	 * Validates that auth is configured and saves to the session transcript.
	 * Persists to global defaults only when options.persist is true.
	 * @throws Error if no auth is configured for the model
	 */
	async setModel(model: Model<any>, options: ModelMutationOptions = {}): Promise<void> {
		if (!(await this.#s.modelRuntime.checkAuth(model.provider))) {
			throw new Error(`No API key for ${model.provider}/${model.id}`);
		}

		const previousModel = this.#s.session.model;
		if (
			previousModel &&
			this.#s.session.autoCompactionEnabled &&
			model.contextWindow > 0 &&
			previousModel.contextWindow > 0 &&
			model.contextWindow < previousModel.contextWindow
		) {
			const targetSettings = this.#s.settingsManager.getCompactionSettings(model);
			const projection = this.#s.sessionManager.buildSessionProjection();
			const currentTokens = estimateProjectedContextTokens(projection, this.#s.sessionManager.getBranch()).tokens;
			if (currentTokens > model.contextWindow - targetSettings.reserveTokens) {
				try {
					await this.#s.session.compact();
				} catch {
					// If compaction cannot run (e.g. session too small or already compacted), continue switching models.
				}
			}
		}

		const thinkingLevel = this.getThinkingLevelForModelSwitch(model);
		this.#s.agent.state.model = model;
		// A model switch rebuilds the prompt cache the held summary was read from.
		this.#s.precompute.invalidate();
		this.#s.sessionManager.appendModelChange(model.provider, model.id);
		if (options.persist) {
			this.#s.settingsManager.setDefaultModelAndProvider(model.provider, model.id);
			this.addPersistedDefaultToNonEmptyScope(model);
		}

		// Apply thinking level for the new model.
		// Per-model thinking level overrides take priority over the global default.
		// Model persistence does not implicitly rewrite the global thinking default.
		this.#s.session.setThinkingLevel(thinkingLevel);

		await this.emitModelSelect(model, previousModel, "set");
	}

	addPersistedDefaultToNonEmptyScope(model: Model<any>): void {
		if (this.#s.scopedModels.length === 0) return;
		if (this.#s.scopedModels.some((scoped) => modelsAreEqual(scoped.model, model))) return;

		this.#s.scopedModels = [...this.#s.scopedModels, { model }];

		const enabledModels = this.#s.settingsManager.getEnabledModels();
		if (!enabledModels?.length) return;

		const modelReference = `${model.provider}/${model.id}`;
		if (enabledModels.some((pattern) => pattern.toLowerCase() === modelReference.toLowerCase())) return;
		this.#s.settingsManager.setEnabledModels([...enabledModels, modelReference]);
	}

	/**
	 * Cycle to next/previous model.
	 * Uses scoped models (from --models flag) if available, otherwise all available models.
	 * @param direction - "forward" (default) or "backward"
	 * @returns The new model info, or undefined if only one model available
	 */
	async cycleModel(
		direction: "forward" | "backward" = "forward",
		options: ModelMutationOptions = {},
	): Promise<ModelCycleResult | undefined> {
		if (this.#s.scopedModels.length > 0) {
			return this.cycleScopedModel(direction, options);
		}
		return this.cycleAvailableModel(direction, options);
	}

	async cycleScopedModel(
		direction: "forward" | "backward",
		options: ModelMutationOptions,
	): Promise<ModelCycleResult | undefined> {
		const availableIds = new Set(
			this.#s.modelRuntime.getAvailableSnapshot().map((model) => `${model.provider}\0${model.id}`),
		);
		const scopedModels = this.#s.scopedModels.filter((scoped) =>
			availableIds.has(`${scoped.model.provider}\0${scoped.model.id}`),
		);
		const currentModel = this.#s.session.model;
		const currentIndex = scopedModels.findIndex((sm) => modelsAreEqual(sm.model, currentModel));
		const nextIndex = getNextCycleIndex(currentIndex, scopedModels.length, direction);
		if (nextIndex === undefined) return undefined;
		const next = scopedModels[nextIndex];
		const thinkingLevel = this.getThinkingLevelForModelSwitch(next.model, next.thinkingLevel);

		// Apply model
		this.#s.agent.state.model = next.model;
		this.#s.sessionManager.appendModelChange(next.model.provider, next.model.id);
		if (options.persist) {
			this.#s.settingsManager.setDefaultModelAndProvider(next.model.provider, next.model.id);
			this.addPersistedDefaultToNonEmptyScope(next.model);
		}

		// Apply thinking level for the new model.
		// - Explicit scoped model thinking level overrides defaults
		// - Per-model thinking level overrides take priority over the global default
		// setThinkingLevel clamps to model capabilities.
		// Model persistence does not implicitly rewrite the global thinking default.
		this.#s.session.setThinkingLevel(thinkingLevel);

		await this.emitModelSelect(next.model, currentModel, "cycle");

		return { model: next.model, thinkingLevel: this.#s.session.thinkingLevel, isScoped: true };
	}

	async cycleAvailableModel(
		direction: "forward" | "backward",
		options: ModelMutationOptions,
	): Promise<ModelCycleResult | undefined> {
		const availableModels = this.#s.modelRuntime.getAvailableSnapshot();
		const currentModel = this.#s.session.model;
		const currentIndex = availableModels.findIndex((m) => modelsAreEqual(m, currentModel));
		const nextIndex = getNextCycleIndex(currentIndex, availableModels.length, direction);
		if (nextIndex === undefined) return undefined;
		const nextModel = availableModels[nextIndex];

		const thinkingLevel = this.getThinkingLevelForModelSwitch(nextModel);
		this.#s.agent.state.model = nextModel;
		this.#s.sessionManager.appendModelChange(nextModel.provider, nextModel.id);
		if (options.persist) {
			this.#s.settingsManager.setDefaultModelAndProvider(nextModel.provider, nextModel.id);
			this.addPersistedDefaultToNonEmptyScope(nextModel);
		}

		// Apply thinking level for the new model.
		// Model persistence does not implicitly rewrite the global thinking default.
		this.#s.session.setThinkingLevel(thinkingLevel);

		await this.emitModelSelect(nextModel, currentModel, "cycle");

		return { model: nextModel, thinkingLevel: this.#s.session.thinkingLevel, isScoped: false };
	}

	/**
	 * Set thinking level.
	 * Clamps to model capabilities based on available thinking levels.
	 * Saves the clamped level to the session transcript only if the level actually changes.
	 * Persists the requested level to global defaults only when options.persist is true.
	 */
	setThinkingLevel(level: ThinkingLevel, options: ModelMutationOptions = {}): void {
		const availableLevels = this.#s.session.getAvailableThinkingLevels();
		const effectiveLevel = availableLevels.includes(level) ? level : this.clampThinkingLevel(level, availableLevels);

		// Only persist if actually changing
		const previousLevel = this.#s.agent.state.thinkingLevel;
		const isChanging = effectiveLevel !== previousLevel;

		this.#s.agent.state.thinkingLevel = effectiveLevel;

		if (options.persist) {
			this.#s.settingsManager.setDefaultThinkingLevel(level);
		}

		if (isChanging) {
			this.#s.sessionManager.appendThinkingLevelChange(effectiveLevel);
			this.#s.dispatch.emit({ type: "thinking_level_changed", level: effectiveLevel });
			void this.#s.extensionRunner.emit({
				type: "thinking_level_select",
				level: effectiveLevel,
				previousLevel,
			});
		}
	}

	/**
	 * Cycle to next thinking level.
	 * @returns New level, or undefined if model doesn't support thinking
	 */
	cycleThinkingLevel(options: ModelMutationOptions = {}): ThinkingLevel | undefined {
		if (!this.#s.session.supportsThinking()) return undefined;

		const levels = this.#s.session.getAvailableThinkingLevels();
		const currentIndex = levels.indexOf(this.#s.session.thinkingLevel);
		const nextIndex = (currentIndex + 1) % levels.length;
		const nextLevel = levels[nextIndex];

		this.#s.session.setThinkingLevel(nextLevel, options);
		return nextLevel;
	}

	/**
	 * Get available thinking levels for current model.
	 * The provider will clamp to what the specific model supports internally.
	 */
	getAvailableThinkingLevels(): ThinkingLevel[] {
		if (!this.#s.session.model) return [...THINKING_LEVEL_OPTIONS];
		return getSupportedThinkingLevels(this.#s.session.model) as ThinkingLevel[];
	}

	/**
	 * Check if current model supports thinking/reasoning.
	 */
	supportsThinking(): boolean {
		return !!this.#s.session.model?.reasoning;
	}

	/**
	 * The model whose limits apply to `message`, or undefined when the message came from another
	 * model. Under a virtual selection, that is the physical model that produced it.
	 */
	modelForMessage(message: AssistantMessage): Model<any> | undefined {
		const model = this.#s.session.model;
		if (model && isVirtualModel(model)) return this.#s.modelRuntime.getPhysicalModel(message.provider, message.model);
		return model?.provider === message.provider && model.id === message.model ? model : undefined;
	}

	/** Record the live model and thinking level on the current branch, so a resume restores them. */
	recordSelection(): void {
		const branch = this.#s.sessionManager.getBranch();
		this.recordModelSelection(branch);
		this.recordThinkingLevel(branch);
	}

	/**
	 * Record the model on the current branch when the branch implies another one. Tree navigation
	 * can leave the latest `model_change` on another branch; responses cannot record a virtual
	 * selection because they name physical models. Responses do record a physical selection unless
	 * the branch holds a virtual one; checking a physical selection against responses would record
	 * it on every prompt while `prepareRequest` redirects to another model.
	 */
	recordModelSelection(branch: SessionEntry[]): void {
		const model = this.#s.session.model;
		if (!model) return;
		const getModel = (provider: string, modelId: string) => this.#s.modelRuntime.getModel(provider, modelId);
		const recorded = getBranchSelection(branch, getModel);
		if (!recorded || (recorded.provider === model.provider && recorded.modelId === model.id)) return;
		const recordedModel = getModel(recorded.provider, recorded.modelId);
		if (!isVirtualModel(model) && !(recordedModel && isVirtualModel(recordedModel))) return;
		this.#s.sessionManager.appendModelChange(model.provider, model.id);
	}

	/**
	 * Record the thinking level on the current branch when the branch implies another one (#11451).
	 * Tree navigation can leave the latest `thinking_level_change` on another branch. The recorded
	 * level is compared after clamping to the current model, so a level clamped on resume (e.g.
	 * `xhigh` running as `high`) is not recorded over the requested one.
	 */
	recordThinkingLevel(branch: SessionEntry[]): void {
		const recorded = branch.findLast((entry) => entry.type === "thinking_level_change");
		if (!recorded) return;
		const recordedLevel = recorded.thinkingLevel as ThinkingLevel;
		const availableLevels = this.#s.session.getAvailableThinkingLevels();
		const effective = availableLevels.includes(recordedLevel)
			? recordedLevel
			: this.clampThinkingLevel(recordedLevel, availableLevels);
		if (effective === this.#s.session.thinkingLevel) return;
		this.#s.sessionManager.appendThinkingLevelChange(this.#s.session.thinkingLevel);
	}

	/** The model whose limits apply to the conversation. */
	limitsModel(): Model<any> | undefined {
		return this.#s.session.routedModel?.model ?? this.#s.session.model;
	}

	/**
	 * Complete a cache-safe side question (e.g. `/btw`) against the current session prefix
	 * without mutating session history or server-side continuation threads.
	 */
	async completeSideQuestion(question: string, options?: { signal?: AbortSignal }): Promise<AssistantMessage> {
		const model = this.#s.session.model;
		if (!model) {
			throw new Error(formatNoModelSelectedMessage(this.#s.modelRuntime.getAvailableSnapshot().length > 0));
		}

		const projection = this.#s.sessionManager.buildSessionProjection();
		const transformed = this.#s.agent.transformContext
			? await this.#s.agent.transformContext(projection.messages, options?.signal)
			: projection.messages;
		const llmMessages = [...(await this.#s.agent.convertToLlm(transformed))];
		// If invoked while a tool call is in flight, drop any trailing unfulfilled toolCall turn
		// from this ephemeral copy so providers never reject a user message after an unpaired tool_use.
		while (llmMessages.length > 0) {
			const last = llmMessages[llmMessages.length - 1];
			if (last.role === "assistant" && last.content.some((block) => block.type === "toolCall")) {
				llmMessages.pop();
			} else {
				break;
			}
		}

		const sideQuestionMessage: UserMessage = {
			role: "user",
			content: [
				{
					type: "text",
					text: `<system-reminder>\nThis is a side question from the user (/btw). Answer briefly and directly based on the conversation above. Do NOT call any tools, do NOT modify files, and do NOT run commands.\n</system-reminder>\n\n${question}`,
				},
			],
			timestamp: Date.now(),
		};

		const hasLeadingSystem = llmMessages[0]?.role === "system";
		const activeTools: Tool[] = this.#s.agent.state.tools
			.filter((tool) => !this.#s.hiddenDeclarations.has(tool.name))
			.map((tool) => ({
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters,
			}));
		const context: Context = hasLeadingSystem
			? { messages: [...llmMessages, sideQuestionMessage] }
			: {
					systemPrompt: this.#s.session.systemPrompt,
					tools: activeTools,
					messages: [...llmMessages, sideQuestionMessage],
				};

		const reasoning = this.#s.session.thinkingLevel === "off" ? undefined : this.#s.session.thinkingLevel;
		// Never pass toolChoice: "none" when thinking is enabled (Anthropic rejects thinking + tool_choice=none).
		const requestOptions: ModelsSimpleStreamOptions = {
			signal: options?.signal,
			reasoning,
			thinkingBudgets: this.#s.settingsManager.getThinkingBudgets(),
			sessionId: this.#s.requestSessionId,
			disableContinuation: true,
			transport: this.#s.settingsManager.getTransport(),
			identity: getClientIdentity(),
		};

		const reply = await this.#s.modelRuntime.streamSimple(model, context, requestOptions).result();
		if (reply.usage) {
			const entry = this.#s.sessionManager.appendUsage(
				"btw",
				reply.provider || model.provider,
				reply.model || model.id,
				reply.usage,
			);
			this.#s.dispatch.emit({ type: "entry_appended", entry });
			this.#s.run.syncRemainingBudgetEnv();
		}
		return reply;
	}
}
