/**
 * Recovery after a failed assistant response: auto-retry with backoff, model fallback on overload or refusal,
 * repair of rejected signed reasoning and the empty-completion checks.
 */

import { retryDelayMs } from "@nycode/ai";
import {
	type AssistantMessage,
	isContextOverflow,
	isMediaPayloadRejected,
	isRetryableAssistantError,
} from "@nycode/ai/compat";
import { sleep } from "../../../async/sleep.ts";
import type { ModelFallbackEvent } from "../../extensions/index.ts";
import type { SessionState } from "../state/session-state.ts";
import {
	decideModelFallback,
	type FallbackDecision,
	isRecoverableRefusal,
	resolveFallbackPattern,
} from "../turn/model-fallback.ts";
import { isInvalidSignedReasoningText } from "../turn/signed-reasoning.ts";

export class Recovery {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	decideModelFallback(message: AssistantMessage): FallbackDecision {
		if (message.stopReason !== "error" || this.#s.fallbackUsedThisRun) return { kind: "none" };
		const currentModel = this.#s.session.model;
		if (!currentModel) return { kind: "none" };
		const fallbackSettings = this.#s.settingsManager.getNycodeSettings().fallback;
		const isRefusal = isRecoverableRefusal(message);
		if (!isRefusal && !fallbackSettings.onOverload) {
			return { kind: "none" };
		}
		const availableModels = this.#s.modelRuntime.getAvailableSnapshot();
		const configuredPattern = this.#s.fallbackModelPattern ?? fallbackSettings.model;
		const configuredFallback = configuredPattern
			? resolveFallbackPattern(configuredPattern, availableModels, currentModel.provider)
			: undefined;
		return decideModelFallback({
			currentModel,
			message,
			configuredFallback,
			refusalPolicy: fallbackSettings.onRefusal,
			refusalTargetPattern: fallbackSettings.refusalTarget,
			availableModels,
			alreadyFellBackThisTurn: this.#s.fallbackUsedThisRun,
			contextTokens: this.#s.session.getContextUsage()?.tokens ?? undefined,
		});
	}

	async applyModelFallback(
		message: AssistantMessage,
		decision: Extract<FallbackDecision, { kind: "switch" }>,
	): Promise<boolean> {
		const previousModel = this.#s.session.model;
		if (!previousModel || this.#s.agentRunAbortRequested) return false;
		if (!(await this.#s.modelRuntime.checkAuth(decision.target.provider))) {
			return false;
		}
		if (this.#s.agentRunAbortRequested) return false;

		this.#s.fallbackUsedThisRun = true;
		this.#s.transcript.omitRecoveryAttempt(message);
		this.#s.failedResponse = message;

		const previousThinkingLevel = this.#s.session.thinkingLevel;
		const nextThinkingLevel = this.#s.models.getThinkingLevelForModelSwitch(decision.target);
		this.#s.agent.state.model = decision.target;

		if (decision.scope === "turn") {
			this.#s.turnScopedFallbackRestore = {
				model: previousModel,
				thinkingLevel: previousThinkingLevel,
			};
			this.#s.agent.state.thinkingLevel = nextThinkingLevel;
		} else {
			this.#s.sessionManager.appendModelChange(decision.target.provider, decision.target.id);
			this.#s.session.setThinkingLevel(nextThinkingLevel);
			await this.#s.models.emitModelSelect(decision.target, previousModel, "set");
		}

		const fallbackEvent: ModelFallbackEvent = {
			type: "model_fallback",
			fromProvider: previousModel.provider,
			fromModel: previousModel.id,
			toProvider: decision.target.provider,
			toModel: decision.target.id,
			reason: decision.reason,
			scope: decision.scope,
			...(decision.refusalCategory !== undefined ? { refusalCategory: decision.refusalCategory } : {}),
		};
		await this.#s.extensionRunner.emit(fallbackEvent);
		this.#s.dispatch.emit(fallbackEvent);
		return !this.#s.agentRunAbortRequested;
	}

	/**
	 * Check if an error is retryable (overloaded, rate limit, server errors).
	 * Context overflow errors are NOT retryable (handled by compaction instead).
	 */
	isRetryableError(message: AssistantMessage): boolean {
		// Context overflow is handled by compaction, not retry.
		if (
			isContextOverflow(
				message,
				(this.#s.models.modelForMessage(message) ?? this.#s.session.model)?.contextWindow ?? 0,
			)
		)
			return false;
		// A media size/count rejection repeats on every retry of the same payload; compaction does not
		// help either (isContextOverflow excludes it), so the error goes straight to the user.
		if (isMediaPayloadRejected(message)) return false;
		return isRetryableAssistantError(message);
	}

	isAnomalousEmptyCompletion(message: AssistantMessage): boolean {
		if (message.stopReason !== "stop") return false;
		const usage = message.usage;
		if ((usage?.output ?? 0) > 0) return false;
		const retryNonZeroInputEmpty = process.env.NYCODE_EMPTY_COMPLETION_RETRY === "1";
		if (
			!retryNonZeroInputEmpty &&
			((usage?.input ?? 0) > 0 || (usage?.cacheRead ?? 0) > 0 || (usage?.totalTokens ?? 0) > 0)
		) {
			return false;
		}
		for (const block of message.content) {
			if (block.type === "toolCall") return false;
			if (block.type === "text" && block.text.trim().length > 0) return false;
			if (block.type === "thinking" && (block.redacted === true || block.thinking.trim().length > 0)) return false;
		}
		return true;
	}

	isInvalidSignedReasoningError(message: AssistantMessage): boolean {
		if (message.stopReason !== "error" || !message.errorMessage) return false;
		return isInvalidSignedReasoningText(message.errorMessage);
	}

	repairInvalidSignedReasoning(failedMessage: AssistantMessage): boolean {
		const failedEntryId = this.#s.transcript.findPersistedMessageEntryId(failedMessage);
		const projection = this.#s.sessionManager.buildSessionProjection();
		let repairedCount = 0;

		for (const item of projection.entries) {
			if (item.sourceEntry.id === failedEntryId) continue;
			if (item.messages.length !== 1) continue;
			const msg = item.messages[0];
			if (msg?.role !== "assistant") continue;
			const assistant = msg as AssistantMessage;
			const hasThinking = assistant.content.some((block) => block.type === "thinking");
			if (!hasThinking) continue;

			const filtered = assistant.content.filter((block) => block.type !== "thinking");
			const sanitized: AssistantMessage = {
				...assistant,
				content: filtered.length > 0 ? filtered : [{ type: "text", text: "(reasoning omitted)" }],
			};
			const editId = this.#s.sessionManager.appendContextEdit(item.sourceEntry.id, sanitized);
			const appended = this.#s.sessionManager.getEntry(editId);
			if (appended) this.#s.dispatch.emit({ type: "entry_appended", entry: appended });
			repairedCount++;
		}

		if (repairedCount === 0) return false;
		this.#s.transcript.omitRecoveryAttempt(failedMessage);
		this.#s.failedResponse = failedMessage;
		return true;
	}

	finishCancelledRetry(): void {
		if (this.#s.retryAttempt === 0) return;
		const attempt = this.#s.retryAttempt;
		this.#s.retryAttempt = 0;
		this.#s.dispatch.emit({
			type: "auto_retry_end",
			success: false,
			attempt,
			finalError: "Retry cancelled",
		});
	}

	/**
	 * Prepare a retryable error for continuation with exponential backoff.
	 * @returns true if the caller should continue the agent, false otherwise
	 */
	async prepareRetry(message: AssistantMessage): Promise<boolean> {
		const settings = this.#s.settingsManager.getRetrySettings();
		if (!settings.enabled) {
			return false;
		}

		this.#s.retryAttempt++;

		if (this.#s.retryAttempt > settings.maxRetries) {
			// Preserve the completed attempt count so post-run handling can emit the final failure.
			this.#s.retryAttempt--;
			return false;
		}

		const delayMs = retryDelayMs(settings, this.#s.retryAttempt);

		this.#s.dispatch.emit({
			type: "auto_retry_start",
			attempt: this.#s.retryAttempt,
			maxAttempts: settings.maxRetries,
			delayMs,
			errorMessage: message.errorMessage || "Unknown error",
		});

		// Keep the failed attempt in raw history while durably omitting it from model projection.
		this.#s.transcript.omitRecoveryAttempt(message);

		// Wait with exponential backoff (abortable)
		this.#s.retryAbortController = new AbortController();
		try {
			await sleep(delayMs, this.#s.retryAbortController.signal);
		} catch {
			// Aborted during sleep - emit end event so UI can clean up
			this.finishCancelledRetry();
			return false;
		} finally {
			this.#s.retryAbortController = undefined;
		}

		return true;
	}

	/**
	 * Cancel in-progress retry.
	 */
	abortRetry(): void {
		this.#s.retryAbortController?.abort();
	}
}
