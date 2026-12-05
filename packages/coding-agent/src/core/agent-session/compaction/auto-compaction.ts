/**
 * Automatic compaction after `agent_end` or before a prompt: decides between overflow recovery and the threshold
 * case, runs it, and owns the auto-compaction abort controller and the consecutive-failure circuit breaker.
 */

import { type AssistantMessage, isContextOverflow, isRecoverableLength, type Usage } from "@nycode/ai/compat";
import {
	type CompactionResult,
	type CompactionSettings,
	calculateContextTokens,
	estimateContextTokens,
	estimateProjectedContextTokens,
	planToolResultClearing,
	prepareCompaction,
	shouldCompact,
	shouldTripAutoCompactCircuitBreaker,
} from "../../compaction/index.ts";
import { effectiveContextWindow } from "../../compaction/observed-ceiling.ts";
import { shakeEnabled } from "../../compaction/pruning/read-supersede-and-shake.ts";
import { isAutoCompactBreakerEnabled } from "../../compaction/triggers/auto-compact-breaker.ts";
import type { SessionBeforeCompactResult } from "../../extensions/index.ts";
import {
	type CompactionEntry,
	type ContextEditEntry,
	getLatestCompactionEntry,
} from "../../session/session-manager.ts";
import type { SessionState } from "../state/session-state.ts";
import { planImageOffload } from "../turn/turn-guards.ts";
import { estimateMessagesTokens } from "./summarization.ts";

export class AutoCompaction {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/**
	 * Dispatch automatic compaction after `agent_end` or before prompt submission.
	 * Manual compaction does not call this method; it enters through `compact()`.
	 *
	 * Automatic cases:
	 * 1. Overflow with retry: a context-overflow error or recoverable length stop;
	 *    remove the failed assistant message, compact, and retry the turn once.
	 * 2. Overflow without retry: a successful response exceeded the configured
	 *    context window; compact but preserve the completed response.
	 * 3. Threshold without retry: valid or estimated context usage crossed the
	 *    configured threshold; compact without retrying the completed response.
	 *
	 * Each case calls `runAutoCompaction()`. After preparation and the
	 * `session_before_compact` hook, that method calls the lower-level `compact()`
	 * function imported from `../compaction/index.ts`, unless the hook cancels or
	 * supplies a custom result.
	 *
	 * @param assistantMessage The assistant message to check
	 * @param skipAbortedCheck If false, include aborted messages (for pre-prompt check). Default: true
	 * @returns Whether the post-run loop should call `agent.continue()` for overflow recovery or queued messages
	 */
	async checkCompaction(assistantMessage: AssistantMessage, skipAbortedCheck = true): Promise<boolean> {
		const settings = this.#s.settingsManager.getCompactionSettings(this.#s.session.model);
		if (!settings.enabled) return false;

		// Skip if message was aborted (user cancelled) - unless skipAbortedCheck is false
		if (skipAbortedCheck && assistantMessage.stopReason === "aborted") return false;

		// Skip overflow check if the message came from a different model.
		// This handles the case where user switched from a smaller-context model (e.g. opus)
		// to a larger-context model (e.g. codex) - the overflow error from the old model
		// shouldn't trigger compaction for the new model. Under a virtual selection, the
		// physical model that produced the message supplies the limits.
		const messageModel = this.#s.models.modelForMessage(assistantMessage);
		const sameModel = messageModel !== undefined;
		const contextWindow = (messageModel ?? this.#s.session.model)?.contextWindow ?? 0;

		// Skip compaction checks if this assistant message is older than the latest
		// compaction boundary. This prevents a stale pre-compaction usage/error
		// from retriggering compaction on the first prompt after compaction.
		const compactionEntry = getLatestCompactionEntry(this.#s.sessionManager.getBranch());
		const assistantIsFromBeforeCompaction =
			compactionEntry !== null && assistantMessage.timestamp <= new Date(compactionEntry.timestamp).getTime();
		if (assistantIsFromBeforeCompaction) {
			return false;
		}

		// Automatic cases 1 and 2: context overflow.
		// A length stop is recoverable when output ended below the model's original desired limit,
		// independent of the configured context size or any context-clamped provider request limit.
		const currentProjection = this.#s.sessionManager.buildSessionProjection();
		const assistantEntryId = this.#s.transcript.findPersistedMessageEntryId(assistantMessage);
		const assistantIsProjected =
			assistantEntryId === undefined ||
			currentProjection.entries.some(
				(entry) =>
					entry.sourceEntry.id === assistantEntryId &&
					entry.messages.some((message) => message.role === "assistant"),
			);
		const branch = this.#s.sessionManager.getBranch();
		const assistantIndex = assistantEntryId ? branch.findIndex((entry) => entry.id === assistantEntryId) : -1;
		const entriesAfterAssistant = assistantIndex >= 0 ? branch.slice(assistantIndex + 1) : [];
		const hasPostAssistantContextEdit = entriesAfterAssistant.some((entry) => entry.type === "context_edit");
		const latestAssistantEdit = entriesAfterAssistant
			.filter(
				(entry): entry is ContextEditEntry => entry.type === "context_edit" && entry.targetId === assistantEntryId,
			)
			.at(-1);
		const assistantRetainedForExplicitRecovery =
			assistantEntryId === undefined ||
			(!entriesAfterAssistant.some((entry) => entry.type === "compaction") &&
				latestAssistantEdit?.replacement !== null);
		const assistantUsageMatchesProjection = assistantIsProjected && !hasPostAssistantContextEdit;
		const explicitOverflow = assistantMessage.stopReason === "error" && isContextOverflow(assistantMessage);
		const contextOverflow =
			sameModel &&
			((explicitOverflow && assistantRetainedForExplicitRecovery) ||
				(assistantUsageMatchesProjection && isContextOverflow(assistantMessage, contextWindow)));
		if (explicitOverflow && assistantRetainedForExplicitRecovery && messageModel) {
			this.#s.economy.recordObservedCeiling(messageModel, currentProjection);
		}
		const recoverableLength =
			sameModel && assistantIsProjected && isRecoverableLength(assistantMessage, messageModel.maxTokens);
		if (contextOverflow || recoverableLength) {
			if (this.isAutoCompactCircuitBreakerTripped("overflow")) {
				return false;
			}
			const willRetry = assistantMessage.stopReason !== "stop";

			// Case 2: the response completed successfully. Compact, but do not retry because
			// agent.continue() cannot continue from a completed assistant response.
			if (!willRetry) {
				return await this.#s.seams.runAutoCompaction("overflow", false);
			}

			// experimental.imageOffloadOnOverflow: before compacting, drop the images of older turns once.
			if (contextOverflow && !this.#s.imageOffloadAttempted && this.#s.experimental("imageOffloadOnOverflow")) {
				const edits = planImageOffload(currentProjection);
				if (edits.length > 0) {
					this.#s.imageOffloadAttempted = true;
					this.#s.transcript.omitRecoveryAttempt(assistantMessage);
					for (const edit of edits) {
						const entry = this.#s.sessionManager.getEntry(
							this.#s.sessionManager.appendContextEdit(edit.targetId, { content: edit.content }),
						);
						if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
					}
					this.#s.transcript.refreshFinalizedContext();
					this.#s.failedResponse = assistantMessage;
					return true;
				}
			}

			if (this.#s.overflowRecoveryAttempted) {
				const errorMessage = contextOverflow
					? "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model."
					: "Truncated response recovery failed after one compact-and-retry attempt.";
				this.#s.dispatch.emit({
					type: "compaction_end",
					reason: "overflow",
					result: undefined,
					aborted: false,
					willRetry: false,
					errorMessage,
				});
				await this.#s.dispatch.emitSessionCompactFailed({
					reason: "overflow",
					errorMessage,
					aborted: false,
					willRetry: false,
					fromExtension: false,
				});
				return false;
			}

			// Persistently omit the selected final attempt before post-run recovery compaction.
			this.#s.overflowRecoveryAttempted = true;
			this.#s.transcript.omitRecoveryAttempt(assistantMessage);
			const retry = await this.#s.seams.runAutoCompaction("overflow", willRetry);
			if (retry) this.#s.failedResponse = assistantMessage;
			return retry;
		}

		// Case 3: threshold compaction without retry.
		// For error messages or all-zero usage messages, estimate from the last valid response.
		// This ensures sessions that hit persistent API errors (e.g. 529) or malformed zero-usage
		// responses can still compact and do not reset context accounting.
		let contextTokens: number;
		const projection = currentProjection;
		const hasContextEdits = projection.entries.some((entry) => entry.sourceEntry.type === "context_edit");
		const directContextTokens = assistantMessage.usage ? calculateContextTokens(assistantMessage.usage) : 0;
		if (hasContextEdits) {
			contextTokens = estimateProjectedContextTokens(projection, branch).tokens;
		} else if (assistantMessage.stopReason === "error" || directContextTokens === 0) {
			const messages = this.#s.agent.state.messages;
			const estimate = estimateContextTokens(messages);
			// Without provider usage, estimate.tokens is the pure message-size estimate.
			// Only usage-backed estimates need the stale pre-compaction check.
			if (estimate.lastUsageIndex !== null) {
				// Verify the usage source is post-compaction. Kept pre-compaction messages
				// have stale usage reflecting the old (larger) context and would falsely
				// trigger compaction right after one just finished.
				const usageMsg = messages[estimate.lastUsageIndex];
				if (
					compactionEntry &&
					usageMsg.role === "assistant" &&
					(usageMsg as AssistantMessage).timestamp <= new Date(compactionEntry.timestamp).getTime()
				) {
					return false;
				}
			}
			contextTokens = estimate.tokens;
		} else {
			contextTokens = directContextTokens;
		}
		// The first context measured after a compaction decides whether the limit is within reach.
		if (contextTokens <= this.#s.economy.compactionLimit()) this.#s.limitOutOfReach = false;
		else if (this.#s.limitReachPending) this.#s.limitOutOfReach = true;
		this.#s.limitReachPending = false;
		const observedWindow = messageModel ? effectiveContextWindow(branch, messageModel) : contextWindow;
		const effectiveWindow = this.#s.economy.compactionWindow(observedWindow, settings.reserveTokens);
		if (shouldCompact(contextTokens, effectiveWindow, settings)) {
			if (this.isAutoCompactCircuitBreakerTripped("threshold")) {
				return false;
			}
			return await this.runThresholdCompactionGate(effectiveWindow, settings);
		}
		this.#s.precompute.maybeStart(this.#s.precomputeHost);
		this.#s.consecutiveThrashCompactions = 0;
		return false;
	}

	/**
	 * Shared threshold-compaction gate used across post-run, mid-run, and virtual-model paths:
	 * enforces the 3-attempt thrashing breaker and runs deterministic Stage-1 tool-result clearing
	 * before falling back to LLM summarization.
	 */
	async runThresholdCompactionGate(contextWindow: number, settings: CompactionSettings): Promise<boolean> {
		if (this.isAutoCompactCircuitBreakerTripped("threshold")) {
			return false;
		}
		const thresholdTokens = Math.max(1, contextWindow - settings.reserveTokens);
		if (this.#s.consecutiveThrashCompactions >= 3) {
			const errorMessage =
				"Auto-compaction paused after 3 consecutive ineffective compactions. Run /compact <focus>, trim large tool output, or switch to a larger-context model.";
			this.#s.dispatch.emit({
				type: "compaction_end",
				reason: "threshold",
				result: undefined,
				aborted: false,
				willRetry: false,
				errorMessage,
			});
			await this.#s.dispatch.emitSessionCompactFailed({
				reason: "threshold",
				errorMessage,
				aborted: false,
				willRetry: false,
				fromExtension: false,
			});
			return false;
		}
		// Stage-1 deterministic pre-compaction tool-result clearing (fires only after threshold is crossed,
		// preserving 100% prompt-cache prefix on normal turns and avoiding LLM summarization when sufficient).
		// Defer to main's explicit opt-in shake/pruneToolResults strategies when enabled.
		if (
			process.env.NYCODE_COMPACT_CLEAR_TOOLS !== "0" &&
			!shakeEnabled() &&
			!this.#s.experimental("pruneToolResults")
		) {
			const branch = this.#s.sessionManager.getBranch();
			const clearPlan = planToolResultClearing(branch, settings, thresholdTokens);
			if (clearPlan.shouldApply) {
				this.#s.precompute.invalidate();
				for (const edit of clearPlan.edits) {
					const editId = this.#s.sessionManager.appendContextEdit(edit.targetId, edit.replacement);
					const entry = this.#s.sessionManager.getEntry(editId);
					if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
				}
				this.#s.transcript.refreshFinalizedContext();
				this.#s.consecutiveThrashCompactions = 0;
				return this.#s.agent.hasQueuedMessages();
			}
		}
		return contextWindow !== this.#s.session.model?.contextWindow
			? await this.#s.seams.runAutoCompaction("threshold", false, contextWindow)
			: await this.#s.seams.runAutoCompaction("threshold", false);
	}

	/**
	 * Execute threshold or overflow compaction. Manual compaction uses
	 * `AgentSession.compact()` instead. Both paths call the lower-level `compact()`
	 * function imported from `../compaction/index.ts` after preparation and extension
	 * interception.
	 *
	 * @param reason Automatic trigger selected by `checkCompaction()`
	 * @param willRetry Whether to continue the interrupted turn after overflow compaction
	 * @param contextWindowOverride Optional routed/effective context window for threshold accounting
	 * @returns Whether the post-run loop should call `agent.continue()`
	 */
	async runAutoCompaction(
		reason: "overflow" | "threshold",
		willRetry: boolean,
		contextWindowOverride?: number,
	): Promise<boolean> {
		if (this.isAutoCompactCircuitBreakerTripped(reason)) {
			return false;
		}
		const model = this.#s.session.model;
		const settings = this.#s.settingsManager.getCompactionSettings(model);
		let abortController: AbortController | undefined;
		let started = false;
		let fromExtension = false;
		let cancelledByExtension = false;
		// Finding 07: threshold compaction passes the breaker; overflow recovery has its own one-attempt guard.
		const breakerDecision =
			reason === "threshold" && isAutoCompactBreakerEnabled() ? this.#s.autoCompactBreaker.evaluate() : undefined;

		try {
			if (!model) {
				return false;
			}
			if (breakerDecision?.kind === "block") {
				if (this.#s.autoCompactBreaker.shouldReportBlock())
					await this.reportAutoCompactBlocked(breakerDecision.message);
				return false;
			}
			// Shake first: when spilling old large tool results is enough, no summary call is paid.
			if (
				reason === "threshold" &&
				shakeEnabled() &&
				(await this.#s.economy.shakeLargeToolResults(model, settings))
			) {
				return false;
			}

			// experimental.pruneToolResults: cut old large tool results first; skip the summary when that suffices.
			if (
				reason === "threshold" &&
				this.#s.experimental("pruneToolResults") &&
				this.#s.economy.pruneOldToolResults(model)
			) {
				return false;
			}

			const pathEntries = this.#s.sessionManager.getBranch();
			const preparation = prepareCompaction(pathEntries, settings);
			if (!preparation) {
				return false;
			}

			abortController = new AbortController();
			this.#s.autoCompactionAbortController = abortController;
			started = true;
			this.#s.dispatch.emit({ type: "compaction_start", reason });
			abortController.signal.throwIfAborted();

			let extensionCompaction: CompactionResult | undefined;
			let extensionInstructions: string | undefined;

			if (this.#s.extensionRunner.hasHandlers("session_before_compact")) {
				const extensionResult = (await this.#s.extensionRunner.emit({
					type: "session_before_compact",
					preparation,
					branchEntries: pathEntries,
					customInstructions: undefined,
					reason,
					willRetry,
					signal: abortController.signal,
				})) as SessionBeforeCompactResult | undefined;

				if (extensionResult?.cancel) {
					cancelledByExtension = true;
					throw new Error("Compaction cancelled");
				}

				if (extensionResult?.compaction) {
					extensionCompaction = extensionResult.compaction;
					fromExtension = true;
				}
				if (extensionResult?.customInstructions) {
					extensionInstructions = extensionResult.customInstructions;
				}
			}
			abortController.signal.throwIfAborted();

			let summary: string;
			let firstKeptEntryId: string;
			let tokensBefore: number;
			let usage: Usage | undefined;
			let details: unknown;

			if (extensionCompaction) {
				// Extension provided compaction content
				summary = extensionCompaction.summary;
				firstKeptEntryId = extensionCompaction.firstKeptEntryId;
				tokensBefore = extensionCompaction.tokensBefore;
				usage = extensionCompaction.usage;
				details = extensionCompaction.details;
			} else {
				// Shared default summary generator, also used by manual compaction. A still-valid background summary
				// replaces the request when no custom/extension/AGENTS compact instructions apply.
				const mergedInstructions = this.#s.summarizer.mergeCompactionInstructions(undefined, extensionInstructions);
				const compactResult =
					(reason === "threshold" && !mergedInstructions
						? this.#s.precompute.take(this.#s.precomputeHost)
						: undefined) ??
					(await this.#s.summarizer.runDefaultCompaction(
						preparation,
						model,
						mergedInstructions,
						abortController.signal,
						reason,
					));
				summary = compactResult.summary;
				firstKeptEntryId = compactResult.firstKeptEntryId;
				tokensBefore = compactResult.tokensBefore;
				usage = compactResult.usage;
				details = compactResult.details;
			}
			abortController.signal.throwIfAborted();

			const compactionEntryId = this.#s.sessionManager.appendCompaction(
				summary,
				firstKeptEntryId,
				tokensBefore,
				details,
				fromExtension,
				usage,
			);
			this.#s.precompute.invalidate();
			this.resetAutoCompactCircuitBreaker();
			this.#s.summarizer.appendPostCompactionAttachment(pathEntries);
			this.#s.transcript.refreshFinalizedContext();
			const estimatedTokensAfter = estimateMessagesTokens(this.#s.sessionManager.buildSessionProjection().messages);
			if (reason === "threshold") {
				const effectiveWindow =
					contextWindowOverride ?? this.#s.economy.compactionWindow(model.contextWindow, settings.reserveTokens);
				const thresholdTokens = Math.max(1, effectiveWindow - settings.reserveTokens);
				const reducedFraction = tokensBefore > 0 ? (tokensBefore - estimatedTokensAfter) / tokensBefore : 1;
				if (estimatedTokensAfter >= thresholdTokens || reducedFraction < 0.05) {
					this.#s.consecutiveThrashCompactions += 1;
				} else {
					this.#s.consecutiveThrashCompactions = 0;
				}
			}

			// Get the saved compaction entry for the extension event
			const savedCompactionEntry = this.#s.sessionManager.getEntry(compactionEntryId) as CompactionEntry | undefined;

			if (this.#s.extensionRunner && savedCompactionEntry) {
				await this.#s.extensionRunner.emit({
					type: "session_compact",
					compactionEntry: savedCompactionEntry,
					fromExtension,
					reason,
					willRetry,
				});
			}

			const result: CompactionResult = {
				summary,
				firstKeptEntryId,
				tokensBefore,
				estimatedTokensAfter,
				usage,
				details,
			};
			this.#s.dispatch.emit({ type: "compaction_end", reason, result, aborted: false, willRetry });
			if (breakerDecision?.kind === "allow") this.#s.autoCompactBreaker.recordSuccess(breakerDecision);
			// What compaction kept is already over the limit: stop before the next request compacts again.
			this.#s.limitOutOfReach = estimatedTokensAfter > this.#s.economy.compactionLimit();
			this.#s.limitReachPending = true;

			if (willRetry) return true;

			// Auto-compaction can complete while follow-up/steering/custom messages are waiting.
			// Continue once so queued messages are delivered.
			return this.#s.agent.hasQueuedMessages();
		} catch (error) {
			const message = error instanceof Error ? error.message : "compaction failed";
			const aborted = abortController?.signal.aborted === true || cancelledByExtension;
			if (started && !aborted) this.#s.autoCompactBreaker.recordFailure();
			if (started) {
				if (!aborted) {
					this.#s.consecutiveAutoCompactFailures++;
				}
				const errorMessage = aborted
					? undefined
					: reason === "overflow"
						? `Context overflow recovery failed: ${message}`
						: `Auto-compaction failed: ${message}`;
				this.#s.dispatch.emit({
					type: "compaction_end",
					reason,
					result: undefined,
					aborted,
					willRetry: false,
					errorMessage,
				});
				await this.#s.dispatch.emitSessionCompactFailed({
					reason,
					errorMessage,
					aborted,
					willRetry: false,
					fromExtension,
				});
			}
			return false;
		} finally {
			if (this.#s.autoCompactionAbortController === abortController) {
				this.#s.autoCompactionAbortController = undefined;
			}
			this.#s.dispatch.resolveIdleWaitIfIdle();
		}
	}

	/** Surface a blocked auto-compaction once, through the same events as a failed one. */
	async reportAutoCompactBlocked(errorMessage: string): Promise<void> {
		this.#s.dispatch.emit({
			type: "compaction_end",
			reason: "threshold",
			result: undefined,
			aborted: false,
			willRetry: false,
			errorMessage,
		});
		await this.#s.dispatch.emitSessionCompactFailed({
			reason: "threshold",
			errorMessage,
			aborted: false,
			willRetry: false,
			fromExtension: false,
		});
	}

	resetAutoCompactCircuitBreaker(): void {
		this.#s.consecutiveAutoCompactFailures = 0;
		this.#s.autoCompactCircuitBreakerWarned = false;
	}

	isAutoCompactCircuitBreakerTripped(reason: "overflow" | "threshold"): boolean {
		if (!shouldTripAutoCompactCircuitBreaker(this.#s.consecutiveAutoCompactFailures)) {
			return false;
		}
		if (!this.#s.autoCompactCircuitBreakerWarned) {
			this.#s.autoCompactCircuitBreakerWarned = true;
			const warningMessage =
				"Auto-compaction paused after 3 consecutive failures. Run /compact manually or start a /new session to reset.";
			this.#s.extensionUIContext?.notify(warningMessage, "warning");
			this.#s.dispatch.emit({
				type: "compaction_end",
				reason,
				result: undefined,
				aborted: false,
				willRetry: false,
				errorMessage: warningMessage,
			});
		}
		return true;
	}
}
