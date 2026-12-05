// Anthropic message threads: per-session continuation state and the thread request flow.

import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParamsStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import { registerSessionResourceCleanup } from "../../session-resources.ts";
import type { AssistantMessage } from "../../types/messages.ts";
import type { Model } from "../../types/model-types.ts";
import { appendAssistantMessageDiagnostic } from "../../utils/errors/diagnostics.ts";
import { shortHash } from "../../utils/ids/hash.ts";
import { transformMessages } from "../transform-messages.ts";
import { convertMessages, normalizeToolCallId } from "./anthropic-convert.ts";

/**
 * Message threads: the server keeps the conversation of a thread, so a request can continue
 * from the previous reply and send only the new messages. nycode still builds the full request;
 * `prepareThreadRequest()` compares it with the previous request of the session and sends
 * only the new part when nothing earlier changed.
 */
type ThreadParam = { type: "create" } | { type: "continue"; previous_message_id: string };

/** The pinned SDK types do not include the `thread` request field yet. */
export type ThreadedParams = MessageCreateParamsStreaming & { thread?: ThreadParam };

interface ThreadEntry {
	/** Number of messages in the last full request as sent plus the converted reply. */
	prefixCount: number;
	/** `hashThreadPrefix()` of the request's settings and those messages. */
	prefixHash: string;
	/** Id of the reply to continue from. */
	replyId: string;
}

/** Per session: where the next request can continue, or "off" after the endpoint rejected threads. */
const threadState = new Map<string, ThreadEntry | "off">();

const MAX_THREAD_STATE_ENTRIES = 10_000;

/** Rejections of a `continue` that a new thread fixes: expired, raced, or a fixed setting changed. */
const NEW_THREAD_ERRORS: ReadonlySet<string> = new Set([
	"thread_not_found",
	"thread_already_continued",
	"thread_continue_in_flight",
	"thread_fingerprint_mismatch",
]);

/**
 * Sets a session's thread state, keeping at most `MAX_THREAD_STATE_ENTRIES` sessions.
 *
 * State is normally freed by `cleanupSessionResources(sessionId)` when a session ends, as nycode's
 * coding agent does. The cap bounds memory for library users that never call it, for example a
 * server passing a new `sessionId` per conversation. Dropping the least recently updated session
 * is cheap: its thread has most likely expired on the server already (after a few minutes idle),
 * and otherwise its next request just starts a new thread.
 */
function setThreadState(sessionId: string, value: ThreadEntry | "off"): void {
	// Re-insert so Map order stays oldest-first for the cap.
	threadState.delete(sessionId);
	threadState.set(sessionId, value);
	if (threadState.size > MAX_THREAD_STATE_ENTRIES) {
		const oldest = threadState.keys().next().value;
		if (oldest !== undefined) threadState.delete(oldest);
	}
}

registerSessionResourceCleanup((sessionId) => {
	if (sessionId) threadState.delete(sessionId);
	else threadState.clear();
});

/**
 * Hash of everything a `continue` builds on: the settings that must stay the same within a thread
 * and the messages the server already holds.
 *
 * - Settings, as sent: the endpoint (a thread exists on one endpoint only), and the fixed request
 *   fields. A `continue` omits `system` and `tools` and the server keeps the thread's own, so only
 *   this check can notice a change to them, including their cache markers. The server rejects
 *   changes to the other fields with `thread_fingerprint_mismatch`; checking them here saves that
 *   rejected request. A fixed field missing here costs only that rejection, which also starts a
 *   new thread.
 * - Messages, normalized so messages that mean the same to the API hash the same.
 */
function hashThreadPrefix(
	model: Model<"anthropic-messages">,
	params: MessageCreateParamsStreaming,
	messages: readonly unknown[],
): string {
	const { system, tools, thinking, output_config, tool_choice, betas, fallbacks, context_management } = params;
	const settings = JSON.stringify([
		model.provider,
		model.baseUrl,
		params.model,
		system,
		tools,
		thinking,
		output_config,
		tool_choice,
		betas,
		fallbacks,
		context_management,
	]);
	const conversation = JSON.stringify(messages, (key, value: unknown) => {
		// Cache markers don't change what a message means, but they move: nycode puts one on the newest
		// message, so the message that had it in the last request has none in this one. Extensions
		// may add markers anywhere too.
		if (key === "cache_control") return undefined;
		// To attach that marker, the newest user message's string content is sent as one text block;
		// the next request sends the same message as a string: "hi" vs [{ type: "text", text: "hi" }].
		if (key === "content" && typeof value === "string") return [{ type: "text", text: value }];
		return value;
	});
	return shortHash(settings + conversation);
}

export interface PreparedThreadRequest {
	sessionId: string;
	body: ThreadedParams;
}

function createThreadRequest(sessionId: string, params: MessageCreateParamsStreaming): PreparedThreadRequest {
	return { sessionId, body: { ...params, thread: { type: "create" } } };
}

export function prepareThreadRequest(
	model: Model<"anthropic-messages">,
	sessionId: string,
	params: MessageCreateParamsStreaming,
): PreparedThreadRequest | undefined {
	const state = threadState.get(sessionId);
	if (state === "off") return undefined;
	if (
		state !== undefined &&
		params.messages.length > state.prefixCount &&
		hashThreadPrefix(model, params, params.messages.slice(0, state.prefixCount)) === state.prefixHash
	) {
		// Each reply can be continued once; deleting also keeps a concurrent request from trying.
		threadState.delete(sessionId);
		const { system: _system, tools: _tools, ...rest } = params;
		return {
			body: {
				...rest,
				messages: params.messages.slice(state.prefixCount),
				thread: { type: "continue", previous_message_id: state.replyId },
			},
			sessionId,
		};
	}
	return createThreadRequest(sessionId, params);
}

/** The `error_code` Anthropic puts in `error.details` of thread rejections. */
function getThreadErrorCode(error: InstanceType<typeof Anthropic.APIError>): string | undefined {
	const body = error.error as { error?: { details?: { error_code?: unknown } } } | undefined;
	const code = body?.error?.details?.error_code;
	return typeof code === "string" ? code : undefined;
}

/**
 * Sends a thread request. A rejection about the thread (never a started stream) is resent once in
 * full: as a new thread when the old one can't be continued, or without `thread` when the endpoint
 * can't use threads, which also turns threads off for the session. Other errors are passed on.
 * Returns the response and the thread request that produced it, if any.
 */
export async function sendThreadRequest(
	thread: PreparedThreadRequest,
	params: MessageCreateParamsStreaming,
	send: (body: ThreadedParams) => Promise<Response>,
	output: AssistantMessage,
	signal: AbortSignal | undefined,
): Promise<{ response: Response; thread: PreparedThreadRequest | undefined }> {
	try {
		return { response: await send(thread.body), thread };
	} catch (error) {
		if (signal?.aborted || !(error instanceof Anthropic.APIError)) throw error;
		const errorCode = getThreadErrorCode(error);
		const startNewThread = errorCode !== undefined && NEW_THREAD_ERRORS.has(errorCode);
		// The endpoint can't use threads: it can't thread this request, or it doesn't know the
		// `thread` field and rejects it without a code ("thread: Extra inputs are not permitted"),
		// e.g. with an `anthropic-beta` header that lacks the threads beta.
		const threadsUnsupported =
			errorCode === "thread_unsupported_request" ||
			(errorCode === undefined && error.status === 400 && error.message.includes("thread"));
		// Any other error (prompt too long, unknown model, strict tool limits, ...) is not about the
		// thread, and resending would only fail again.
		if (!startNewThread && !threadsUnsupported) throw error;
		// Recorded before the resend, so a failed resend keeps it.
		appendAssistantMessageDiagnostic(output, {
			type: "anthropic_thread_fallback",
			timestamp: Date.now(),
			error: { message: error.message },
			details: { reason: errorCode ?? String(error.status) },
		});
		if (startNewThread) {
			const created = createThreadRequest(thread.sessionId, params);
			return { response: await send(created.body), thread: created };
		}
		// With the threads beta, a request without `thread` is a normal request.
		const response = await send(params);
		setThreadState(thread.sessionId, "off");
		return { response, thread: undefined };
	}
}

/**
 * Records where the session's next request can continue: after `output`, the clean reply to the
 * thread request `thread`, whose full request was `params`.
 */
export function recordThreadReply(
	model: Model<"anthropic-messages">,
	thread: PreparedThreadRequest,
	params: MessageCreateParamsStreaming,
	output: AssistantMessage,
	isOAuth: boolean,
	allowEmptySignature: boolean,
): void {
	// `responseModel` is set only when a fallback model answered; the server does not store those
	// replies, so they cannot be continued.
	if (output.responseId === undefined || output.responseModel !== undefined) return;
	// Convert the reply like the next request will, keeping only the assistant message
	// (transformMessages adds placeholder results for trailing tool calls).
	const reply = convertMessages(
		transformMessages([output], model, normalizeToolCallId),
		isOAuth,
		undefined,
		allowEmptySignature,
	).messages.filter((message) => message.role === "assistant");
	const prefix = [...params.messages, ...reply];
	setThreadState(thread.sessionId, {
		prefixCount: prefix.length,
		prefixHash: hashThreadPrefix(model, params, prefix),
		replyId: output.responseId,
	});
}
