/**
 * Event flow of a session: agent events in, extension events and public listeners out, persistence of finalized
 * messages, queue updates, the settled event and the idle waiters.
 */

import type { AgentEvent, AgentMessage } from "@nycode/agent-core";
import { contentText } from "@nycode/ai";
import type { AssistantMessage } from "@nycode/ai/compat";
import type {
	MessageEndEvent,
	MessageStartEvent,
	MessageUpdateEvent,
	SessionCompactFailedEvent,
	ToolExecutionEndEvent,
	ToolExecutionStartEvent,
	ToolExecutionUpdateEvent,
	TurnStartEvent,
} from "../../extensions/index.ts";
import { timeRequest } from "../../lifecycle/timings.ts";
import { combineUsage } from "../../session/usage-totals.ts";
import type { AgentSessionEvent, AgentSessionEventListener } from "../agent-session-types.ts";
import type { SessionState } from "../state/session-state.ts";
import { isRecoverableRefusal } from "../turn/model-fallback.ts";

export class EventDispatch {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/** Emit an event to all listeners */
	emit(event: AgentSessionEvent): void {
		for (const l of this.#s.eventListeners) {
			l(event);
		}
	}

	emitQueueUpdate(): void {
		this.emit({
			type: "queue_update",
			steering: [...this.#s.steeringMessages],
			followUp: [...this.#s.followUpMessages],
		});
	}

	async emitSessionCompactFailed(event: Omit<SessionCompactFailedEvent, "type">): Promise<void> {
		if (this.#s.extensionRunner.hasHandlers("session_compact_failed")) {
			await this.#s.extensionRunner.emit({ type: "session_compact_failed", ...event });
		}
	}

	getIdleWaitPromise(): Promise<void> {
		if (!this.#s.idleWaitPromise) {
			this.#s.idleWaitPromise = new Promise((resolve) => {
				this.#s.resolveIdleWait = resolve;
			});
		}
		return this.#s.idleWaitPromise;
	}

	resolveIdleWaitIfIdle(): void {
		if (!this.#s.session.isIdle || !this.#s.resolveIdleWait) {
			return;
		}
		const resolve = this.#s.resolveIdleWait;
		this.#s.idleWaitPromise = undefined;
		this.#s.resolveIdleWait = undefined;
		resolve();
	}

	cancelIdleReapTimer(): void {
		if (this.#s.idleReapTimer !== undefined) {
			clearTimeout(this.#s.idleReapTimer);
			this.#s.idleReapTimer = undefined;
		}
	}

	scheduleIdleReapTimer(): void {
		this.cancelIdleReapTimer();
		const rawDelay = Number(process.env.NYCODE_IDLE_REAP_MS);
		const delayMs = Number.isFinite(rawDelay) && rawDelay > 0 ? rawDelay : 30_000;
		const timer = setTimeout(() => {
			this.#s.idleReapTimer = undefined;
			this.#s.sessionManager.evictColdPayloads();
		}, delayMs);
		timer.unref?.();
		this.#s.idleReapTimer = timer;
	}

	async emitAgentSettled(runToken: number): Promise<void> {
		if (this.#s.activeRunToken !== runToken) return;
		this.#s.cacheWarmer?.onAgentSettled();
		this.#s.activeRunToken = undefined;
		this.#s.isEmittingAgentSettled = true;
		try {
			const aborted = this.#s.agentRunAbortRequested;
			await this.#s.extensionRunner.emit({ type: "agent_settled", aborted });
			// nycode: K9 absolute-size compaction safety net, awaited here so `-p` does not exit mid-compaction
			await this.#s.economy.compactAtThreshold(aborted);
			this.emit({ type: "agent_settled", aborted });
			this.#s.idleCompaction.onAgentSettled();
			this.scheduleIdleReapTimer();
		} finally {
			this.#s.isEmittingAgentSettled = false;
		}

		const deferred = this.#s.deferredSettledActions.splice(0);
		if (deferred.length > 0) {
			try {
				for (const action of deferred) await action();
			} finally {
				this.resolveIdleWaitIfIdle();
			}
			return;
		}
		this.resolveIdleWaitIfIdle();
	}

	/** Internal handler for agent events - shared by subscribe and reconnect */
	handleAgentEvent = async (event: AgentEvent): Promise<void> => {
		if (event.type === "agent_start") {
			this.cancelIdleReapTimer();
			this.#s.idleCompaction.onUserActivity();
		}
		// An abort requested while the run was starting, e.g. during before_agent_start, stops it
		// here. agent_start is awaited before the first request.
		if (event.type === "agent_start" && this.#s.agentRunAbortRequested) this.#s.agent.abort();
		// Record the calls a tool made through ctx.executeTool() and their usage on its result message.
		if (this.#s.nestedToolCalls) {
			if (event.type === "message_start" && event.message.role === "toolResult") {
				const message = event.message;
				const summary = this.#s.nestedToolCalls.takeRecord(message.toolCallId);
				if (summary?.calls) message.nestedCalls = summary.calls;
				if (summary?.usage) {
					message.usage = message.usage ? combineUsage(message.usage, summary.usage) : summary.usage;
				}
			} else if (event.type === "agent_end") {
				this.#s.nestedToolCalls.clear();
			}
		}
		// When a user message starts, check if it's from either queue and remove it BEFORE emitting
		// This ensures the UI sees the updated queue state
		if (event.type === "message_start" && event.message.role === "user") {
			this.#s.overflowRecoveryAttempted = false;
			this.#s.imageOffloadAttempted = false;
			this.#s.emptyResponseRetries = 0;
			this.#s.toolLoopGuard.reset();
			this.#s.emptyCompletionRetried = false;
			this.#s.signedReasoningResetAttempted = false;
			const messageText = contentText(event.message.content, "");
			// Check steering queue first
			const steeringIndex = this.#s.steeringMessages.indexOf(messageText);
			if (steeringIndex !== -1) {
				this.#s.steeringMessages.splice(steeringIndex, 1);
				this.emitQueueUpdate();
			} else {
				// Check follow-up queue
				const followUpIndex = this.#s.followUpMessages.indexOf(messageText);
				if (followUpIndex !== -1) {
					this.#s.followUpMessages.splice(followUpIndex, 1);
					this.emitQueueUpdate();
				}
			}
			// Normalize queued images at delivery, before events and persistence see the message,
			// so they get the same resize as idle prompts with the current model's limits (#11738).
			if (this.#s.queuedMessagesWithImages.has(event.message)) {
				this.#s.queuedMessagesWithImages.delete(event.message);
				await this.#s.input.normalizeQueuedMessageImages(event.message);
			}
		}

		// Emit to extensions first, then notify public listeners.
		await this.#s.seams.emitExtensionEvent(event);
		this.emit(event.type === "agent_end" ? { ...event, willRetry: this.willRetryAfterAgentEnd(event) } : event);

		// Handle session persistence
		if (event.type === "message_end") {
			let entryId: string | undefined;
			// Check if this is a custom message from extensions
			if (event.message.role === "custom") {
				// Persist as CustomMessageEntry
				entryId = this.#s.sessionManager.appendCustomMessageEntry(
					event.message.customType,
					event.message.content,
					event.message.display,
					event.message.details,
				);
			} else if (
				event.message.role === "system" ||
				event.message.role === "user" ||
				event.message.role === "assistant" ||
				event.message.role === "toolResult"
			) {
				// Regular LLM message - persist as SessionMessageEntry
				entryId = this.#s.sessionManager.appendMessage(event.message);
			}
			if (entryId) this.#s.entryIdsByMessage.set(event.message, entryId);
			// Other message types (bashExecution, compactionSummary, branchSummary) are persisted elsewhere

			if (event.message.role === "assistant") {
				const assistantMsg = event.message as AssistantMessage;
				this.#s.lastAssistantMessage = assistantMsg;
				timeRequest(assistantMsg.usage);
				if (assistantMsg.stopReason !== "error" && assistantMsg.stopReason !== "length") {
					this.#s.overflowRecoveryAttempted = false;
				}
				// Graceful maxTurns wrap-up: when running as a turn-capped subagent (maxTurns >= 2)
				// and experimental MaxTurnsSummary is not active, arm wrap-up on the penultimate non-error
				// toolUse turn to strip tools and steer a final plain-text synthesis turn at turn_end.
				const maxTurnsRaw = this.#s.maxTurnsSummary ? Number.NaN : Number(process.env.NYCODE_SUBAGENT_MAX_TURNS);
				if (
					Number.isSafeInteger(maxTurnsRaw) &&
					maxTurnsRaw >= 2 &&
					assistantMsg.stopReason !== "error" &&
					assistantMsg.stopReason !== "aborted"
				) {
					this.#s.subagentAssistantTurns += 1;
					if (
						!this.#s.subagentWrapUpArmed &&
						this.#s.subagentAssistantTurns === maxTurnsRaw - 1 &&
						assistantMsg.stopReason === "toolUse"
					) {
						this.#s.subagentWrapUpPending = true;
					}
				}

				// Reset retry counter immediately on successful assistant response
				// This prevents accumulation across multiple LLM calls within a turn
				if (assistantMsg.stopReason !== "error" && this.#s.retryAttempt > 0) {
					this.emit({
						type: "auto_retry_end",
						success: true,
						attempt: this.#s.retryAttempt,
					});
					this.#s.retryAttempt = 0;
				}
			}
		}

		// nycode: K02 entries appended after the last request of a run (final assistant message) would otherwise
		// stay in the page cache until the next prompt or dispose(); fsync once per run.
		if (event.type === "agent_end") this.#s.sessionManager.flush();

		// A turn ends after its assistant message and every tool result has been appended,
		// so this is the first point in the run where a context-only custom message can be
		// inserted without landing between a tool call and its result. Flushing after the
		// extension and listener dispatch above also picks up messages that turn_end
		// handlers queued.
		if (event.type === "turn_end") {
			this.#s.input.flushPendingCustomMessages();
			if (this.#s.subagentWrapUpPending && !this.#s.subagentWrapUpArmed) {
				this.#s.subagentWrapUpPending = false;
				this.#s.subagentWrapUpArmed = true;
				this.#s.session.setActiveToolsByName([]);
				// Queue directly on the agent loop (no UserPromptSubmit / input hook dispatch)
				// after turn N-1's tool calls have completed so turn N runs tool-free.
				this.#s.agent.steer({
					role: "user",
					content: [
						{
							type: "text",
							text: "Final turn (maxTurns limit reached): do not call any tools. Summarize your completed work, key findings/paths, and any remaining gaps concisely in plain text.",
						},
					],
					timestamp: Date.now(),
				});
			}
		}
	};

	willRetryAfterAgentEnd(event: Extract<AgentEvent, { type: "agent_end" }>): boolean {
		if (this.#s.agentRunAbortRequested) return false;
		let lastAssistant: AssistantMessage | undefined;
		for (let i = event.messages.length - 1; i >= 0; i--) {
			const message = event.messages[i];
			if (message.role === "assistant") {
				lastAssistant = message as AssistantMessage;
				break;
			}
		}
		if (!lastAssistant) return false;
		const settings = this.#s.settingsManager.getRetrySettings();
		if (
			!this.#s.emptyCompletionRetried &&
			settings.enabled &&
			this.#s.recovery.isAnomalousEmptyCompletion(lastAssistant)
		) {
			return true;
		}
		if (!this.#s.signedReasoningResetAttempted && this.#s.recovery.isInvalidSignedReasoningError(lastAssistant)) {
			return true;
		}
		if (
			isRecoverableRefusal(lastAssistant) &&
			this.#s.recovery.decideModelFallback(lastAssistant).kind === "switch"
		) {
			return true;
		}
		if (
			settings.enabled &&
			this.#s.retryAttempt < settings.maxRetries &&
			this.#s.recovery.isRetryableError(lastAssistant)
		) {
			return true;
		}
		return this.#s.recovery.decideModelFallback(lastAssistant).kind === "switch";
	}

	replaceMessageInPlace(target: AgentMessage, replacement: AgentMessage): void {
		// Agent-core stores the finalized message object in its state before emitting message_end.
		// SessionManager persistence happens later in handleAgentEvent() with event.message.
		// Mutating this object in place keeps agent state, later turn/agent events, listeners,
		// and the eventual SessionManager.appendMessage(event.message) persistence in sync.
		if (target === replacement) {
			return;
		}

		const targetRecord = target as unknown as Record<string, unknown>;
		for (const key of Object.keys(targetRecord)) {
			delete targetRecord[key];
		}
		Object.assign(targetRecord, replacement);
	}

	/** Emit extension events based on agent events */
	async emitExtensionEvent(event: AgentEvent): Promise<void> {
		if (event.type === "agent_start") {
			this.#s.turnIndex = 0;
			await this.#s.extensionRunner.emit({ type: "agent_start" });
		} else if (event.type === "agent_end") {
			await this.#s.extensionRunner.emit({ type: "agent_end", messages: event.messages });
		} else if (event.type === "turn_start") {
			const extensionEvent: TurnStartEvent = {
				type: "turn_start",
				turnIndex: this.#s.turnIndex,
				timestamp: Date.now(),
			};
			await this.#s.extensionRunner.emit(extensionEvent);
		} else if (event.type === "turn_end") {
			if (event.message.role === "assistant" && !this.#s.boundaryDispatchedMessages.delete(event.message)) {
				await this.#s.boundaries.dispatchTurnEndBoundary(event.message, event.toolResults);
			}
			this.#s.turnIndex++;
		} else if (event.type === "message_start") {
			const extensionEvent: MessageStartEvent = {
				type: "message_start",
				message: event.message,
			};
			await this.#s.extensionRunner.emit(extensionEvent);
		} else if (event.type === "message_update") {
			const extensionEvent: MessageUpdateEvent = {
				type: "message_update",
				message: event.message,
				assistantMessageEvent: event.assistantMessageEvent,
			};
			await this.#s.extensionRunner.emit(extensionEvent);
		} else if (event.type === "message_end") {
			const extensionEvent: MessageEndEvent = {
				type: "message_end",
				message: event.message,
			};
			const replacement = await this.#s.extensionRunner.emitMessageEnd(extensionEvent);
			if (replacement) {
				// Untyped extension handlers can return messages with null/missing content;
				// normalize so it never enters agent state or session history.
				const normalized =
					(replacement.role === "user" ||
						replacement.role === "assistant" ||
						replacement.role === "toolResult" ||
						replacement.role === "custom") &&
					replacement.content == null
						? ({ ...replacement, content: [] } as AgentMessage)
						: replacement;
				this.replaceMessageInPlace(event.message, normalized);
			}
		} else if (event.type === "tool_execution_start") {
			const extensionEvent: ToolExecutionStartEvent = {
				type: "tool_execution_start",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
			};
			await this.#s.extensionRunner.emit(extensionEvent);
		} else if (event.type === "tool_execution_update") {
			const extensionEvent: ToolExecutionUpdateEvent = {
				type: "tool_execution_update",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
				partialResult: event.partialResult,
			};
			await this.#s.extensionRunner.emit(extensionEvent);
		} else if (event.type === "tool_execution_end") {
			const extensionEvent: ToolExecutionEndEvent = {
				type: "tool_execution_end",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				result: event.result,
				isError: event.isError,
				...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
			};
			await this.#s.extensionRunner.emit(extensionEvent);
		}
	}

	/**
	 * Subscribe to agent events.
	 * Session persistence is handled internally (saves messages on message_end).
	 * Multiple listeners can be added. Returns unsubscribe function for this listener.
	 */
	subscribe(listener: AgentSessionEventListener): () => void {
		this.#s.eventListeners.push(listener);

		// Return unsubscribe function for this specific listener
		return () => {
			const index = this.#s.eventListeners.indexOf(listener);
			if (index !== -1) {
				this.#s.eventListeners.splice(index, 1);
			}
		};
	}

	async waitForIdle(): Promise<void> {
		if (this.#s.session.isIdle) {
			return;
		}
		await this.getIdleWaitPromise();
	}
}
