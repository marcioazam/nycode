/**
 * nycode-messages API implementation.
 *
 * Streams Nycode's own message protocol directly to a backend: the request is a
 * single POST of `{ model, context, options }` to `<baseUrl>/messages`, the
 * response is an SSE stream of serialized assistant-message events plus a
 * terminal `done`/`error` event. This is the wire protocol spoken by the
 * Radius gateway, but any backend implementing it can be used, e.g. via a
 * models.json custom provider with `"api": "nycode-messages"`.
 */

import type { CacheRetention, ThinkingLevel } from "../../providers/models/model-schema.ts";
import type { JsonObject, JsonValue } from "../../types/json.ts";
import type { AssistantMessage, AssistantMessageEvent, ToolCall } from "../../types/messages.ts";
import type { Model } from "../../types/model-types.ts";
import type { ProviderEnv, SimpleStreamOptions, StreamFunction, StreamOptions } from "../../types/request-options.ts";
import type { TranscriptContext } from "../../types/tools-and-context.ts";
import { appendAssistantMessageDiagnostic, createAssistantMessageDiagnostic } from "../../utils/errors/diagnostics.ts";
import { readBoundedResponseText } from "../../utils/errors/error-body.ts";
import { headersToRecord, providerHeadersToRecord } from "../../utils/http/headers.ts";
import { getIdentityHeaders } from "../../utils/identity.ts";
import { ToolCallArgumentsStream } from "../../utils/json/streaming-json.ts";
import { getProviderEnvValue } from "../../utils/provider-env.ts";
import { AssistantMessageEventStream } from "../../utils/stream/event-stream.ts";
import { SseDecoder } from "../../utils/stream/sse.ts";
import { withEnvStreamIdleTimeout } from "../../utils/stream/stream-idle.ts";
import { ownedSlice } from "../../utils/text/text.ts";

export interface NycodeMessagesOptions extends StreamOptions {
	reasoning?: ThinkingLevel;
	toolChoice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
	/** Ask the backend for debug metadata (e.g. routing response headers). */
	debug?: boolean;
}

type NycodeMessagesUsage = AssistantMessage["usage"];
type NycodeMessagesStopReason = AssistantMessage["stopReason"];

/** Impact summary of a server-side message rewrite (e.g. a gateway policy). */
export type NycodeMessagesRewriteImpact = {
	policyId: string;
	policyVersion: number;
	changed: boolean;
	tokenCountChange: number;
	messageCountChange: number;
	systemPromptChanged: boolean;
};

/** Serialized assistant-message event as sent by a nycode-messages backend. */
export type NycodeMessagesEvent =
	| { type: "start" }
	| { type: "text_start"; contentIndex: number }
	| { type: "text_delta"; contentIndex: number; delta: string }
	| { type: "text_end"; contentIndex: number; content: string; contentSignature?: string }
	| { type: "thinking_start"; contentIndex: number }
	| { type: "thinking_delta"; contentIndex: number; delta: string }
	| {
			type: "thinking_end";
			contentIndex: number;
			content: string;
			contentSignature?: string;
			redacted?: boolean;
	  }
	| { type: "toolcall_start"; contentIndex: number; id: string; toolName: string }
	| { type: "toolcall_delta"; contentIndex: number; delta: string }
	| { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall }
	| {
			type: "done";
			reason: Extract<NycodeMessagesStopReason, "stop" | "length" | "toolUse">;
			usage: NycodeMessagesUsage;
			responseId?: string;
			responseModel?: string;
			providerThinkingLevel?: string;
			rewrite?: NycodeMessagesRewriteImpact;
	  }
	| {
			type: "error";
			reason: Extract<NycodeMessagesStopReason, "aborted" | "error">;
			usage: NycodeMessagesUsage;
			errorMessage?: string;
			responseId?: string;
			responseModel?: string;
			providerThinkingLevel?: string;
			rewrite?: NycodeMessagesRewriteImpact;
	  };

type NycodeMessagesErrorBody = {
	error?: {
		message?: unknown;
		code?: unknown;
		details?: unknown;
		[key: string]: unknown;
	};
};

export class NycodeMessagesResponseError extends Error {
	/** Absent and `undefined` mean the same: the backend sent no code. */
	code?: string | undefined;
	readonly diagnosticDetails: JsonObject;

	constructor(message: string, code: string | undefined, diagnosticDetails: JsonObject) {
		super(message);
		this.name = "NycodeMessagesResponseError";
		this.code = code;
		this.diagnosticDetails = diagnosticDetails;
	}
}

function parseNycodeMessagesErrorBody(body: string): NycodeMessagesErrorBody | undefined {
	try {
		const parsed = JSON.parse(body) as NycodeMessagesErrorBody | null;
		const error = parsed?.error;
		return parsed && typeof error === "object" && error !== null && !Array.isArray(error) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function truncateDiagnosticString(value: string): string {
	const maxLength = 8192;
	return value.length > maxLength ? `${ownedSlice(value, 0, maxLength)}…` : value;
}

function formatNycodeMessagesResponseError(
	response: Response,
	body: string,
	errorBody: NycodeMessagesErrorBody | undefined,
): string {
	const message = typeof errorBody?.error?.message === "string" ? errorBody.error.message : undefined;
	const code = typeof errorBody?.error?.code === "string" ? errorBody.error.code : undefined;
	const suffix = message ?? body;
	const codeSuffix = code ? ` (${code})` : "";
	return `${response.status} ${response.statusText}: ${suffix}${codeSuffix}`;
}

function createNycodeMessagesResponseError(
	model: Model<"nycode-messages">,
	url: URL,
	response: Response,
	body: string,
): NycodeMessagesResponseError {
	const errorBody = parseNycodeMessagesErrorBody(body);
	const code = typeof errorBody?.error?.code === "string" ? errorBody.error.code : undefined;
	return new NycodeMessagesResponseError(formatNycodeMessagesResponseError(response, body, errorBody), code, {
		version: 1,
		provider: model.provider,
		model: model.id,
		url: url.toString(),
		status: response.status,
		statusText: response.statusText,
		...(errorBody?.error === undefined ? {} : { error: errorBody.error as JsonValue }),
		...(errorBody ? {} : { body: truncateDiagnosticString(body) }),
		timestampMs: Date.now(),
	});
}

function createEmptyUsage(): NycodeMessagesUsage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function appendRewriteDiagnostic(message: AssistantMessage, rewrite: NycodeMessagesRewriteImpact | undefined): void {
	if (!rewrite) {
		return;
	}
	appendAssistantMessageDiagnostic(message, {
		type: "nycode_messages_rewrite",
		timestamp: Date.now(),
		details: { ...rewrite },
	});
}

function createEventConverter(model: Model<"nycode-messages">) {
	const partial: AssistantMessage = {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: createEmptyUsage(),
		stopReason: "pending",
		timestamp: Date.now(),
	};
	const toolArguments = new Map<number, ToolCallArgumentsStream>();
	const blockMismatch = (event: NycodeMessagesEvent, expected: string) =>
		new Error(`nycode-messages ${event.type} event does not match a ${expected} block`);

	const convert = (event: NycodeMessagesEvent): AssistantMessageEvent => {
		// Wire input: `in` is the only way to tell a content event from an unknown event type the backend may add.
		if ("contentIndex" in event) {
			// The index comes from the wire and keys the content array: `__proto__` would reach Array.prototype, and a huge
			// index would make a sparse array of billions of holes. A start adds the next block; other events need one.
			const index: unknown = event.contentIndex;
			const limit = event.type.endsWith("_start") ? partial.content.length : partial.content.length - 1;
			if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > limit) {
				throw new Error(`Invalid contentIndex ${JSON.stringify(index)} in nycode-messages ${event.type} event`);
			}
		}
		switch (event.type) {
			case "done":
				Object.assign(partial, {
					stopReason: event.reason,
					usage: event.usage,
					responseId: event.responseId,
				});
				if (event.responseModel !== undefined) {
					partial.responseModel = event.responseModel;
				}
				if (event.providerThinkingLevel !== undefined) {
					partial.providerThinkingLevel = event.providerThinkingLevel;
				}
				appendRewriteDiagnostic(partial, event.rewrite);
				return { type: "done", reason: event.reason, message: partial };
			case "error":
				Object.assign(partial, {
					stopReason: event.reason,
					usage: event.usage,
					errorMessage: event.errorMessage,
					responseId: event.responseId,
				});
				if (event.responseModel !== undefined) {
					partial.responseModel = event.responseModel;
				}
				if (event.providerThinkingLevel !== undefined) {
					partial.providerThinkingLevel = event.providerThinkingLevel;
				}
				appendRewriteDiagnostic(partial, event.rewrite);
				return { type: "error", reason: event.reason, error: partial };
			case "start":
				break;
			case "text_start":
				partial.content[event.contentIndex] = { type: "text", text: "" };
				break;
			case "text_delta": {
				const block = partial.content[event.contentIndex];
				if (block?.type !== "text") throw blockMismatch(event, "text");
				block.text += event.delta;
				break;
			}
			case "text_end": {
				const block = partial.content[event.contentIndex];
				if (block?.type !== "text") throw blockMismatch(event, "text");
				block.text = event.content;
				if (event.contentSignature !== undefined) block.textSignature = event.contentSignature;
				break;
			}
			case "thinking_start":
				partial.content[event.contentIndex] = { type: "thinking", thinking: "" };
				break;
			case "thinking_delta": {
				const block = partial.content[event.contentIndex];
				if (block?.type !== "thinking") throw blockMismatch(event, "thinking");
				block.thinking += event.delta;
				break;
			}
			case "thinking_end": {
				const block = partial.content[event.contentIndex];
				if (block?.type !== "thinking") throw blockMismatch(event, "thinking");
				block.thinking = event.content;
				if (event.contentSignature !== undefined) block.thinkingSignature = event.contentSignature;
				if (event.redacted !== undefined) block.redacted = event.redacted;
				break;
			}
			case "toolcall_start":
				partial.content[event.contentIndex] = {
					type: "toolCall",
					id: event.id,
					name: event.toolName,
					arguments: {},
				};
				toolArguments.set(event.contentIndex, new ToolCallArgumentsStream());
				break;
			case "toolcall_delta": {
				const block = partial.content[event.contentIndex];
				if (block?.type !== "toolCall") throw blockMismatch(event, "toolCall");
				const args = toolArguments.get(event.contentIndex);
				if (args !== undefined) block.arguments = args.append(event.delta);
				break;
			}
			case "toolcall_end": {
				const block = partial.content[event.contentIndex];
				if (block?.type !== "toolCall") throw blockMismatch(event, "toolCall");
				Object.assign(block, event.toolCall);
				toolArguments.delete(event.contentIndex);
				return { type: "toolcall_end", contentIndex: event.contentIndex, toolCall: block, partial };
			}
		}

		// An event type this client does not know is forwarded as it came, so a newer backend keeps working.
		return { ...event, partial } as AssistantMessageEvent;
	};

	return { partial, convert };
}

/** An SSE line or event larger than this is a broken or hostile stream: a normal event is a few kilobytes. */
const MAX_SSE_CHARS = 16 * 1024 * 1024;

function oversizedSseError(): Error {
	return new Error(`nycode-messages SSE event exceeded ${MAX_SSE_CHARS} characters`);
}

function parseNycodeMessagesEvent(data: string): NycodeMessagesEvent | undefined {
	const parsed: unknown = JSON.parse(data);
	if (parsed === null) {
		return undefined;
	}
	if (typeof parsed !== "object" || Array.isArray(parsed) || !("type" in parsed)) {
		throw new Error("Invalid nycode-messages event: expected an object with a type");
	}
	if (typeof parsed.type !== "string") {
		throw new Error("Invalid nycode-messages event: the type is not a string");
	}
	if (
		(parsed.type === "done" || parsed.type === "error") &&
		!("usage" in parsed && typeof parsed.usage === "object" && parsed.usage !== null)
	) {
		throw new Error(`Invalid nycode-messages ${parsed.type} event: it has no usage`);
	}
	// Wire input: the fields of each type are checked when the converter applies the event, and a type this client
	// does not know is forwarded as it came.
	return parsed as NycodeMessagesEvent;
}

async function* readNycodeMessagesEvents(
	stream: ReadableStream<Uint8Array>,
	signal: AbortSignal,
): AsyncGenerator<NycodeMessagesEvent> {
	const reader = stream.getReader();
	const sse = new SseDecoder({ maxEventChars: MAX_SSE_CHARS, createOversizedError: oversizedSseError });
	const onAbort = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", onAbort, { once: true });

	try {
		while (true) {
			const { done, value } = await reader.read();
			const events = done ? sse.end() : sse.push(value);

			for (const { data } of events) {
				const text = data.trim();
				const event = text && text !== "[DONE]" ? parseNycodeMessagesEvent(text) : undefined;
				if (event) {
					yield event;
				}
			}

			if (done) {
				break;
			}
		}
	} finally {
		signal.removeEventListener("abort", onAbort);
		// A consumer that stops early (terminal event, error, timeout) must not leave the connection streaming.
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

/** Ends `partial` as failed: the content and usage that streamed before the failure stay on the message. */
function createErrorEvent(partial: AssistantMessage, error: unknown, aborted: boolean): AssistantMessageEvent {
	const reason = aborted ? "aborted" : "error";
	partial.stopReason = reason;
	partial.errorMessage = error instanceof Error ? error.message : String(error);

	if (!aborted && error instanceof NycodeMessagesResponseError) {
		appendAssistantMessageDiagnostic(
			partial,
			createAssistantMessageDiagnostic("nycode_messages_response_failure", error, error.diagnosticDetails),
		);
	}

	return { type: "error", reason, error: partial };
}

function resolveCacheRetention(cacheRetention?: CacheRetention, env?: ProviderEnv): CacheRetention | undefined {
	if (cacheRetention) {
		return cacheRetention;
	}
	// Backend defaults apply when unset; only the legacy env opt-in is mapped.
	return getProviderEnvValue("NYCODE_CACHE_RETENTION", env) === "long" ? "long" : undefined;
}

export const stream: StreamFunction<"nycode-messages", NycodeMessagesOptions> = (
	model: Model<"nycode-messages">,
	context: TranscriptContext,
	options?: NycodeMessagesOptions,
): AssistantMessageEventStream => {
	const eventStream = new AssistantMessageEventStream();
	const { partial, convert: convertEvent } = createEventConverter(model);
	// Aborted when the call ends, so a terminal event, a failure or an idle timeout also closes the connection.
	const connection = new AbortController();
	const requestSignal =
		options?.signal === undefined ? connection.signal : AbortSignal.any([options.signal, connection.signal]);

	void (async () => {
		try {
			const apiKey = options?.apiKey;
			if (!apiKey) {
				throw new Error(`No API key provided for provider "${model.provider}"`);
			}

			const base = new URL(model.baseUrl);
			if (base.username || base.password) {
				throw new Error(`Provider "${model.provider}" baseUrl must not embed URL credentials`);
			}
			const url = new URL(`${model.baseUrl.replace(/\/+$/u, "")}/messages`);
			if (options?.debug) {
				url.searchParams.set("debug", "1");
			}

			let payload: unknown = {
				model: model.id,
				context,
				options: {
					temperature: options?.temperature,
					maxTokens: options?.maxTokens,
					reasoning: options?.reasoning,
					cacheRetention: resolveCacheRetention(options?.cacheRetention, options?.env),
					sessionId: options?.sessionId,
					toolChoice: options?.toolChoice,
				},
			};
			const nextPayload = await options?.onPayload?.(payload, model);
			if (nextPayload !== undefined) {
				payload = nextPayload;
			}

			const response = await (options?.fetch ?? globalThis.fetch)(url, {
				method: "POST",
				headers: providerHeadersToRecord(
					getIdentityHeaders(model, options?.identity),
					{
						authorization: `Bearer ${apiKey}`,
						accept: "text/event-stream",
						"content-type": "application/json",
					},
					options?.headers,
				),
				body: JSON.stringify(payload),
				redirect: "error",
				signal: requestSignal,
			});

			await options?.onResponse?.({ status: response.status, headers: headersToRecord(response.headers) }, model);

			if (!response.ok) {
				// Bounded and abortable: a hostile or stalled error body must not hold the call open.
				const body = await readBoundedResponseText(response, { signal: requestSignal, truncate: true });
				throw createNycodeMessagesResponseError(model, url, response, body);
			}
			if (!response.body) {
				throw new Error(`${model.provider} response has no body`);
			}

			for await (const nycodeEvent of withEnvStreamIdleTimeout(
				readNycodeMessagesEvents(response.body, requestSignal),
				options?.env,
				options?.signal,
			)) {
				await options?.onProviderStreamEvent?.(nycodeEvent, model);
				const event = convertEvent(nycodeEvent);
				eventStream.push(event);
				if (event.type === "done" || event.type === "error") {
					return;
				}
			}

			throw new Error(`${model.provider} stream ended without a terminal event`);
		} catch (error) {
			eventStream.push(createErrorEvent(partial, error, options?.signal?.aborted ?? false));
		} finally {
			connection.abort();
		}
	})();

	return eventStream;
};

export const streamSimple: StreamFunction<"nycode-messages", SimpleStreamOptions> = (
	model: Model<"nycode-messages">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream => {
	// `SimpleStreamOptions` already fits `NycodeMessagesOptions`; a caller's `debug` rides along at runtime.
	return stream(model, context, options);
};
