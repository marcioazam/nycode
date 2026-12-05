/**
 * Hooks installed once on the Agent that tie a session to the loop: request projection (including virtual
 * model routing and compaction checks), turn finishing with budget and turn limits, and the next-turn refresh.
 */

import type { PrepareNextTurnContext } from "@nycode/agent-core";
import { effectiveContextWindow } from "../../compaction/observed-ceiling.ts";
import { isMicrocompactEnabled } from "../../compaction/pruning/microcompact.ts";
import {
	getVirtualModelState,
	isVirtualModel,
	VIRTUAL_MODEL_STATE_ENTRY,
	type VirtualModelStateData,
} from "../../models/virtual-models.ts";
import { normalizeBuildSystemPromptOptions } from "../../prompts/system-prompt.ts";
import { convertToLlm } from "../../session/messages.ts";

import type { SessionState } from "../state/session-state.ts";

export class AgentHooks {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	installAgentRequestProjection(): void {
		const previousPrepareRequest = this.#s.agent.prepareRequest;
		this.#s.agent.prepareRequest = async (request, signal) => {
			const failed = this.#s.failedResponse;
			this.#s.failedResponse = undefined;
			if (isMicrocompactEnabled()) this.#s.economy.microcompact(this.#s.agent.state.model);
			const prepare = async () => {
				const projection = this.#s.sessionManager.buildSessionProjection();
				const canonicalContext = {
					...request.context,
					messages: projection.messages,
					// Messages declare the provider-visible loadout; context.tools keeps executable implementations.
					tools: this.#s.agent.state.tools.slice(),
				};
				const previous = await previousPrepareRequest?.(
					{
						...request,
						context: canonicalContext,
						model: this.#s.agent.state.model,
						thinkingLevel: this.#s.agent.state.thinkingLevel,
					},
					signal,
				);
				return { previous, context: previous?.context ?? canonicalContext, projection };
			};
			let { previous, context, projection } = await prepare();
			const model = previous?.model ?? this.#s.agent.state.model;
			const thinkingLevel = previous?.thinkingLevel ?? this.#s.agent.state.thinkingLevel;
			if (!isVirtualModel(model)) {
				this.#s.sessionManager.flush();
				return { ...previous, context, model, thinkingLevel };
			}

			// The selection stays in agent state; only this request uses the routed model. A routing
			// failure rejects, which ends the run with an error response. Only messages the user wrote
			// start a turn; extension messages can follow them, e.g. from before_agent_start.
			const lastResponse = context.messages.findLastIndex((message) => message.role === "assistant");
			const userTurn = context.messages.slice(lastResponse + 1).some((message) => message.role === "user");
			const state = getVirtualModelState(this.#s.sessionManager.getBranch(), model.provider, model.id);
			const route = await this.#s.modelRuntime.resolveModel(model, convertToLlm(context.messages), {
				reason: failed ? "retry" : userTurn ? "user" : "continuation",
				thinkingLevel,
				signal,
				failed,
				state,
			});
			if (route.state !== undefined && route.state !== state) {
				const data: VirtualModelStateData = { provider: model.provider, modelId: model.id, state: route.state };
				const entry = this.#s.sessionManager.getEntry(
					this.#s.sessionManager.appendCustomEntry(VIRTUAL_MODEL_STATE_ENTRY, data),
				);
				if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
			}
			// The route stands: the router already decided this request. The state entry does not change
			// the projection.
			if (this.#s.economy.exceedsCompactionThreshold(route.model, projection)) {
				const settings = this.#s.settingsManager.getCompactionSettings(this.#s.session.model);
				const effectiveWindow = this.#s.economy.compactionWindow(
					effectiveContextWindow(this.#s.sessionManager.getBranch(), route.model),
					settings.reserveTokens,
				);
				await this.#s.auto.runThresholdCompactionGate(effectiveWindow, settings);
				({ previous, context } = await prepare());
			}
			this.#s.sessionManager.flush();
			return { ...previous, context, model: route.model, thinkingLevel: route.thinkingLevel };
		};
	}

	installAgentBoundaryHooks(): void {
		const previousFinishTurn = this.#s.agent.finishTurn;
		this.#s.agent.finishTurn = async (turn, signal) => {
			this.#s.boundaryDispatchedMessages.add(turn.message);
			this.#s.runTurnsExecuted++;
			const budgetError = this.#s.run.checkBudgetLimit();
			if (budgetError) {
				this.#s.runLimitExceeded = budgetError;
				await this.#s.boundaries.dispatchTurnEndBoundary(turn.message, turn.toolResults);
				return { action: "end" };
			}
			const extensionContinue = await this.#s.boundaries.dispatchTurnEndBoundary(turn.message, turn.toolResults);
			const previousDecision = await previousFinishTurn?.(turn, signal);
			if (previousDecision?.action === "end") return previousDecision;
			const wantsContinue =
				turn.toolResults.length > 0 ||
				extensionContinue ||
				previousDecision?.action === "continue" ||
				this.#s.agent.hasQueuedMessages();
			if (this.#s.maxTurns !== undefined && this.#s.runTurnsExecuted >= this.#s.maxTurns && wantsContinue) {
				this.#s.runLimitExceeded = `Maximum turns reached (${this.#s.maxTurns})`;
				return { action: "end" };
			}
			if (extensionContinue || previousDecision?.action === "continue") return { action: "continue" };
			return undefined;
		};
	}

	installAgentNextTurnRefresh(): void {
		const previousPrepareNextTurnWithContext =
			this.#s.agent.prepareNextTurnWithContext ??
			(this.#s.agent.prepareNextTurn
				? async (_turn: PrepareNextTurnContext, signal?: AbortSignal) =>
						await this.#s.agent.prepareNextTurn?.(signal)
				: undefined);
		this.#s.agent.prepareNextTurnWithContext = async (turn, signal) => {
			const context = await this.#s.economy.compactBeforeNextAssistantResponse(turn.context);
			const previousSnapshot = await previousPrepareNextTurnWithContext?.({ ...turn, context }, signal);
			const nextContext = previousSnapshot?.context ?? context;
			const runOptions = this.#s.runSystemPromptOptions ?? this.#s.baseSystemPromptOptions;
			const options = normalizeBuildSystemPromptOptions({
				...runOptions,
				selectedTools: this.#s.session.getActiveToolNames(),
				toolSnippets: { ...this.#s.baseSystemPromptOptions.toolSnippets, ...runOptions.toolSnippets },
				toolGuidelines: { ...this.#s.baseSystemPromptOptions.toolGuidelines, ...runOptions.toolGuidelines },
			});
			const updateMessage = this.#s.loadout.preparePromptAndToolLoadout(options, nextContext.messages);
			// Keep session.systemPrompt and ctx.getSystemPrompt() in step with what the provider sees.
			this.#s.runSystemPromptOptions = options;

			return {
				...previousSnapshot,
				context: {
					...nextContext,
					tools: this.#s.agent.state.tools.slice(),
				},
				messages: updateMessage
					? [...(previousSnapshot?.messages ?? []), updateMessage]
					: previousSnapshot?.messages,
				model: this.#s.agent.state.model,
				thinkingLevel: this.#s.agent.state.thinkingLevel,
			};
		};
	}
}
