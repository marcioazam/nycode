/**
 * One agent run from claim to settle: starts the run (token, limits, before_agent_start), loops over post-run
 * handling and continuations, and aborts. Retry and fallback decisions live in `recovery.ts`.
 */

import type { AgentMessage } from "@nycode/agent-core";
import { readSupersedeEnabled } from "../../compaction/pruning/read-supersede-and-shake.ts";
import type { BeforeAgentStartTrigger } from "../../extensions/runner/dispatch/event-types.ts";
import { buildDynamicPromptSections } from "../../prompts/system-prompt.ts";
import { getTotalSessionUsage } from "../../session/usage-totals.ts";
import type { SessionState } from "../state/session-state.ts";
import { isRecoverableRefusal } from "../turn/model-fallback.ts";
import { EMPTY_RESPONSE_MAX_RETRIES, isEmptyAssistantResponse } from "../turn/turn-guards.ts";

export class RunLifecycle {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/**
	 * Start a run from a user or custom message. The session counts as busy from here on, so
	 * messages sent while before_agent_start handlers run are queued into this run instead of
	 * starting another, and an abort requested meanwhile aborts the run as soon as it exists.
	 * @param onStarted Called once the run's messages are prepared, before the first request.
	 */
	async startRun(trigger: BeforeAgentStartTrigger, onStarted?: () => void): Promise<void> {
		if (this.#s.activeRunToken !== undefined) {
			throw new Error(
				"Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
			);
		}
		this.#s.dispatch.cancelIdleReapTimer();
		this.#s.idleCompaction.onUserActivity();
		const initialBudgetError = this.checkBudgetLimit();
		if (initialBudgetError) {
			throw new Error(initialBudgetError);
		}
		const runToken = ++this.#s.nextRunToken;
		this.#s.activeRunToken = runToken;
		this.#s.agentRunAbortRequested = false;
		this.#s.runTurnsExecuted = 0;
		this.#s.runLimitExceeded = undefined;
		this.#s.fallbackUsedThisRun = false;
		this.#s.turnScopedFallbackRestore = undefined;
		let messages: AgentMessage[];
		try {
			messages = await this.prepareRun(trigger);
		} catch (error) {
			if (this.#s.activeRunToken === runToken) {
				this.#s.activeRunToken = undefined;
				this.#s.bash.flushPendingBashMessages();
				this.#s.input.flushPendingCustomMessages();
				this.#s.dispatch.resolveIdleWaitIfIdle();
			}
			throw error;
		}
		// Messages held while the run was starting go before its starting messages, as they would
		// have while idle. No run exists yet, so they cannot split a tool call from its result.
		this.#s.bash.flushPendingBashMessages();
		this.#s.input.flushPendingCustomMessages();
		onStarted?.();

		// Compaction before the prompt may have scheduled a retry; the new prompt replaces it.
		this.#s.failedResponse = undefined;
		this.#s.emptyCompletionRetried = false;
		this.#s.signedReasoningResetAttempted = false;
		this.#s.models.recordSelection();
		// The run records the loadout in the transcript; restored tools that did not register by now
		// are dropped, so a tool that never registers does not stay pending.
		this.#s.pendingToolNames.clear();
		if (readSupersedeEnabled()) this.#s.economy.supersedeRepeatedReads();
		try {
			await this.#s.agent.prompt(messages);
			while (!this.#s.agentRunAbortRequested && !this.#s.runLimitExceeded) {
				if (await this.handlePostAgentRun()) {
					if (this.#s.agentRunAbortRequested || this.#s.runLimitExceeded) break;
					await this.#s.agent.continue();
					continue;
				}
				if (
					this.#s.agentRunAbortRequested ||
					this.#s.runLimitExceeded ||
					!(await this.#s.boundaries.runBeforeSettleBoundary())
				)
					break;
				if (this.#s.agentRunAbortRequested || this.#s.runLimitExceeded) break;
				await this.#s.agent.continue();
			}
		} finally {
			if (this.#s.activeRunToken === runToken) {
				if (this.#s.turnScopedFallbackRestore) {
					const { model: primaryModel, thinkingLevel: primaryThinkingLevel } = this.#s.turnScopedFallbackRestore;
					this.#s.turnScopedFallbackRestore = undefined;
					this.#s.agent.state.model = primaryModel;
					this.#s.agent.state.thinkingLevel = primaryThinkingLevel;
				}
				this.#s.fallbackUsedThisRun = false;
				if (this.#s.agentRunAbortRequested) this.#s.recovery.finishCancelledRetry();
				this.#s.failedResponse = undefined;
				this.#s.runSystemPromptOptions = undefined;
				this.#s.bash.flushPendingBashMessages();
				this.#s.input.flushPendingCustomMessages();
				await this.#s.dispatch.emitAgentSettled(runToken);
			}
		}
		if (this.#s.runLimitExceeded) {
			const limitError = this.#s.runLimitExceeded;
			this.#s.runLimitExceeded = undefined;
			throw new Error(limitError);
		}
	}

	/**
	 * Prepare a run and return its starting messages: compact first when needed, emit
	 * before_agent_start, apply the run's prompt options and tool loadout, and build the starting
	 * message followed by pending nextTurn messages (consumed here) and handler messages, with a
	 * system patch first when the prompt changed.
	 */
	async prepareRun(trigger: BeforeAgentStartTrigger): Promise<AgentMessage[]> {
		// Apply stepped local microcompaction before checking full compaction.
		this.#s.economy.runLocalMicrocompaction();
		await this.#s.economy.foldOldTurns();

		// Check if we need to compact before sending (catches aborted responses).
		// The starting message is sent below, so do not call agent.continue() here.
		const lastAssistant = this.#s.transcript.findLastAssistantMessage();
		if (lastAssistant) {
			await this.#s.seams.checkCompaction(lastAssistant, false);
		}

		const selectedToolsBefore = this.#s.baseSystemPromptOptions.selectedTools;
		const result = await this.#s.extensionRunner.emitBeforeAgentStart(trigger, this.#s.baseSystemPromptOptions);
		// Handlers may edit event.systemPromptOptions.selectedTools or call setActiveTools(),
		// which updates the live loadout instead. An explicit edit wins; otherwise the live
		// loadout is authoritative, so a setActiveTools() call is not undone here.
		const handlerEditedTools =
			result.systemPromptOptions.selectedTools.length !== selectedToolsBefore.length ||
			result.systemPromptOptions.selectedTools.some((name, index) => name !== selectedToolsBefore[index]);
		if (!handlerEditedTools) result.systemPromptOptions.selectedTools = this.#s.session.getActiveToolNames();

		const messages: AgentMessage[] = [];
		if (trigger.messageType === "custom") {
			messages.push(trigger.message);
		} else {
			// Normalize images after before_agent_start so extension-driven model selection
			// determines the resize profile used for the request and history.
			const normalized = await this.#s.input.normalizePromptImages(trigger.images);
			let text =
				normalized.hints.length > 0 ? `${trigger.prompt}\n\n${normalized.hints.join("\n")}` : trigger.prompt;
			if (
				result.systemPromptOptions.excludeDynamicSections &&
				!this.#s.agent.state.messages.some((message) => message.role === "user")
			) {
				const dynamicPrefix = buildDynamicPromptSections(result.systemPromptOptions);
				if (dynamicPrefix) {
					text = `${dynamicPrefix}\n\n${text}`;
				}
			}
			messages.push({
				role: "user",
				content: [{ type: "text", text }, ...normalized.images],
				timestamp: Date.now(),
			});
		}
		// Inject any pending "nextTurn" messages as context alongside the starting message
		messages.push(...this.#s.pendingNextTurnMessages);
		this.#s.pendingNextTurnMessages = [];
		for (const msg of result.messages) {
			messages.push({
				role: "custom",
				customType: msg.customType,
				// Untyped extensions can pass null/missing content; normalize at ingestion.
				content: msg.content ?? [],
				display: msg.display,
				details: msg.details,
				timestamp: Date.now(),
			});
		}
		const updateMessage = this.#s.loadout.preparePromptAndToolLoadout(result.systemPromptOptions);
		this.#s.runSystemPromptOptions = result.systemPromptOptions;
		if (updateMessage) messages.unshift(updateMessage);
		return messages;
	}

	async handlePostAgentRun(): Promise<boolean> {
		const message = this.#s.lastAssistantMessage;
		this.#s.lastAssistantMessage = undefined;
		if (this.#s.agentRunAbortRequested) {
			this.#s.recovery.finishCancelledRetry();
			return false;
		}
		if (!message) return this.#s.agent.hasQueuedMessages();

		// Achado 13: retry at most once per user turn when a stream ends with stopReason="stop",
		// zero text/thinking/toolCall blocks, and zero output token usage.
		if (
			!this.#s.emptyCompletionRetried &&
			this.#s.settingsManager.getRetrySettings().enabled &&
			this.#s.recovery.isAnomalousEmptyCompletion(message)
		) {
			this.#s.emptyCompletionRetried = true;
			this.#s.transcript.omitRecoveryAttempt(message);
			this.#s.failedResponse = message;
			return !this.#s.agentRunAbortRequested;
		}

		// Achado 13: persist signedReasoningReset via ContextEditEntry when a provider rejects
		// encrypted/signed thinking blocks from a prior model/gateway, avoiding repeated 400s.
		if (!this.#s.signedReasoningResetAttempted && this.#s.recovery.isInvalidSignedReasoningError(message)) {
			this.#s.signedReasoningResetAttempted = true;
			if (this.#s.recovery.repairInvalidSignedReasoning(message)) {
				return !this.#s.agentRunAbortRequested;
			}
		}

		if (
			this.#s.experimental("emptyResponseRetry") &&
			isEmptyAssistantResponse(message) &&
			this.#s.emptyResponseRetries < EMPTY_RESPONSE_MAX_RETRIES
		) {
			// Drop the empty turn from the model's view and ask again; the counter resets on the next user message.
			this.#s.emptyResponseRetries++;
			this.#s.transcript.omitRecoveryAttempt(message);
			this.#s.failedResponse = message;
			return !this.#s.agentRunAbortRequested;
		}

		if (isRecoverableRefusal(message)) {
			const refusalDecision = this.#s.recovery.decideModelFallback(message);
			if (refusalDecision.kind === "switch") {
				return await this.#s.recovery.applyModelFallback(message, refusalDecision);
			}
		}

		if (this.#s.recovery.isRetryableError(message) && (await this.#s.recovery.prepareRetry(message))) {
			if (this.#s.agentRunAbortRequested) this.#s.recovery.finishCancelledRetry();
			this.#s.failedResponse = message;
			return !this.#s.agentRunAbortRequested;
		}
		if (this.#s.agentRunAbortRequested) {
			this.#s.recovery.finishCancelledRetry();
			return false;
		}

		if (message.stopReason === "error" && this.#s.retryAttempt > 0) {
			this.#s.dispatch.emit({
				type: "auto_retry_end",
				success: false,
				attempt: this.#s.retryAttempt,
				finalError: message.errorMessage,
			});
			this.#s.retryAttempt = 0;
		}

		const fallbackDecision = this.#s.recovery.decideModelFallback(message);
		if (fallbackDecision.kind === "switch") {
			return await this.#s.recovery.applyModelFallback(message, fallbackDecision);
		}

		if (await this.#s.seams.checkCompaction(message)) {
			return !this.#s.agentRunAbortRequested;
		}

		// The low-level loop drains both queues before agent_end. Messages queued by
		// agent_end handlers require a fresh run before pre-settlement handlers fire.
		return !this.#s.agentRunAbortRequested && this.#s.agent.hasQueuedMessages();
	}

	syncRemainingBudgetEnv(): void {
		if (this.#s.maxBudgetUsd === undefined) return;
		const spent = getTotalSessionUsage(this.#s.sessionManager.getEntries()).cost;
		process.env.NYCODE_MAX_BUDGET_USD = String(Math.max(0, this.#s.maxBudgetUsd - spent));
	}

	checkBudgetLimit(): string | undefined {
		if (this.#s.maxBudgetUsd === undefined) return undefined;
		const spent = getTotalSessionUsage(this.#s.sessionManager.getEntries()).cost;
		process.env.NYCODE_MAX_BUDGET_USD = String(Math.max(0, this.#s.maxBudgetUsd - spent));
		if (spent >= this.#s.maxBudgetUsd) {
			return `Budget limit reached: $${spent.toFixed(4)} / $${this.#s.maxBudgetUsd.toFixed(4)}`;
		}
		return undefined;
	}

	/**
	 * Abort current operation and wait for agent to become idle.
	 */
	async abort(): Promise<void> {
		if (this.#s.activeRunToken !== undefined) {
			this.#s.agentRunAbortRequested = true;
		}
		for (const controller of [...this.#s.promptPreflightAbortControllers]) {
			controller.abort();
		}
		this.#s.session.abortRetry();
		this.#s.session.abortCompaction();
		this.#s.session.abortBranchSummary();
		if (this.#s.isBeforeSettle) this.#s.abortDuringBeforeSettle = true;
		this.#s.agent.abort();
		await this.#s.session.waitForIdle();
	}
}
