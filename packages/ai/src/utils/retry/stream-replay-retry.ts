import type { AssistantMessage, AssistantMessageEvent } from "../../types/messages.ts";
import type { Api, Model } from "../../types/model-types.ts";
import { AssistantMessageEventStream } from "../stream/event-stream.ts";
import { isRetryableAssistantError } from "./retry.ts";

function isSubstantiveEvent(event: AssistantMessageEvent): boolean {
	switch (event.type) {
		case "text_delta":
			return event.delta.length > 0;
		case "thinking_delta":
			return event.delta.length > 0;
		case "toolcall_delta":
			return event.delta.length > 0;
		case "text_end":
			return event.content.length > 0;
		case "thinking_end":
			return event.content.length > 0;
		case "toolcall_end":
			return Object.keys(event.toolCall.arguments ?? {}).length > 0;
		default:
			return false;
	}
}

function hasVisibleAssistantOutput(message: AssistantMessage): boolean {
	return message.content.some((block) => {
		if (block.type === "text") return block.text.trim().length > 0;
		if (block.type === "thinking") return block.thinking.trim().length > 0 || Boolean(block.redacted);
		if (block.type === "toolCall") return true;
		return false;
	});
}

export interface ReplaySafeStreamRetryOptions {
	/**
	 * Identity stamped on the error message that ends the stream when `produceStream` fails or the stream stops without
	 * a final event. Optional (public API): without it the last streamed message's identity is used, else `"unknown"`.
	 */
	model?: Pick<Model<Api>, "api" | "provider" | "id"> | undefined;
	/** Max retries before any substantive output has been committed (default 2, capped at 2). */
	maxPreContentRetries?: number | undefined;
	/** Retry when the provider returns `stop` with 0 visible text/thinking/toolCalls (default true). */
	retryEmptyCompletion?: boolean | undefined;
	signal?: AbortSignal | undefined;
}

/** Same shape as the setup-failure message of `lazyStream`: the stream must end with a message, never hang. */
function createFailureMessage(
	options: ReplaySafeStreamRetryOptions,
	streamed: AssistantMessage | undefined,
	error: unknown,
): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: options.model?.api ?? streamed?.api ?? "unknown",
		provider: options.model?.provider ?? streamed?.provider ?? "unknown",
		model: options.model?.id ?? streamed?.model ?? "unknown",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: options.signal?.aborted ? "aborted" : "error",
		errorMessage: error instanceof Error ? error.message : String(error),
		timestamp: Date.now(),
	};
}

/**
 * Buffer non-substantive stream prelude events (`start`, empty `toolcall_start`/`thinking_start`)
 * until the first real content delta arrives. If a transient error or empty completion occurs
 * before committing, discard the buffered prelude and retry cleanly without duplicating UI events.
 * A throwing `produceStream` or a stream that ends without `done`/`error` ends the output stream with an error
 * message (a thrown error is retried like any other pre-content error when its text is retryable).
 */
export function withReplaySafeStreamRetry(
	produceStream: (attempt: number) => AssistantMessageEventStream,
	options: ReplaySafeStreamRetryOptions = {},
): AssistantMessageEventStream {
	const maxRetries = Math.min(2, Math.max(0, options.maxPreContentRetries ?? 2));
	const retryEmpty = options.retryEmptyCompletion ?? true;
	const out = new AssistantMessageEventStream();

	void (async () => {
		for (let attempt = 0; ; attempt++) {
			const buffered: AssistantMessageEvent[] = [];
			let committed = false;
			let finalMessage: AssistantMessage;
			let streamed: AssistantMessage | undefined;
			try {
				const upstream = produceStream(attempt);
				let terminalEvent: Extract<AssistantMessageEvent, { type: "done" | "error" }> | undefined;
				for await (const event of upstream) {
					if (event.type === "done" || event.type === "error") {
						terminalEvent = event;
						break;
					}
					streamed = event.partial;
					if (!committed && isSubstantiveEvent(event)) {
						committed = true;
						for (const queued of buffered) out.push(queued);
						buffered.length = 0;
					}
					if (committed) out.push(event);
					else buffered.push(event);
				}
				if (terminalEvent === undefined) throw new Error("Stream ended without a done or error event");
				finalMessage = terminalEvent.type === "done" ? terminalEvent.message : terminalEvent.error;
			} catch (error) {
				finalMessage = createFailureMessage(options, streamed, error);
			}

			const canRetry =
				!committed &&
				attempt < maxRetries &&
				!options.signal?.aborted &&
				((finalMessage.stopReason === "error" && isRetryableAssistantError(finalMessage)) ||
					(retryEmpty && finalMessage.stopReason === "stop" && !hasVisibleAssistantOutput(finalMessage)));

			if (canRetry) {
				continue;
			}

			if (!committed) {
				for (const queued of buffered) out.push(queued);
			}
			if (finalMessage.stopReason === "error" || finalMessage.stopReason === "aborted") {
				out.push({ type: "error", reason: finalMessage.stopReason, error: finalMessage });
			} else {
				out.push({
					type: "done",
					reason:
						finalMessage.stopReason === "toolUse"
							? "toolUse"
							: finalMessage.stopReason === "length"
								? "length"
								: "stop",
					message: finalMessage,
				});
			}
			return;
		}
	})();

	return out;
}
