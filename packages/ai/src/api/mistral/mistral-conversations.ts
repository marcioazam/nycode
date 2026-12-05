import { clampThinkingLevel } from "../../models/models.ts";
import type { AssistantMessage } from "../../types/messages.ts";
import type { Model } from "../../types/model-types.ts";
import type { SimpleStreamOptions, StreamFunction } from "../../types/request-options.ts";
import type { TranscriptContext } from "../../types/tools-and-context.ts";
import { readBoundedErrorResponse, safeJsonStringify, truncateErrorText } from "../../utils/errors/error-body.ts";
import { headersToRecord } from "../../utils/http/headers.ts";
import { AssistantMessageEventStream } from "../../utils/stream/event-stream.ts";
import { withEnvStreamIdleTimeout } from "../../utils/stream/stream-idle.ts";
import { resolveTranscript } from "../../utils/transcript.ts";
import { buildBaseOptions } from "../simple-options.ts";
import { transformMessages } from "../transform-messages.ts";
import { buildChatPayload, createMistralToolCallIdNormalizer } from "./mistral-messages.ts";
import { readMistralEvents } from "./mistral-sse.ts";
import { consumeChatStream } from "./mistral-stream-consume.ts";
import {
	buildMistralHeaders,
	MAX_MISTRAL_ERROR_BODY_CHARS,
	type MistralChatPayload,
	type MistralCompletionEvent,
	type MistralOptions,
	type MistralReasoningEffort,
	toMistralWirePayload,
} from "./mistral-wire.ts";

export type { MistralOptions } from "./mistral-wire.ts";

/**
 * Stream responses from the native Mistral Chat Completions endpoint.
 */
export const stream: StreamFunction<"mistral-conversations", MistralOptions> = (
	model: Model<"mistral-conversations">,
	context: TranscriptContext,
	options?: MistralOptions,
): AssistantMessageEventStream => {
	const stream = new AssistantMessageEventStream();
	const normalizedContext = resolveTranscript(context, model.compat?.supportsMidConvoSystemMessages);

	void (async () => {
		const output = createOutput(model);
		// Aborted when the call ends, so an idle timeout or a failure also closes the connection and the body reader.
		const connection = new AbortController();
		const requestSignal =
			options?.signal === undefined ? connection.signal : AbortSignal.any([options.signal, connection.signal]);

		try {
			const apiKey = options?.apiKey;
			if (!apiKey) {
				throw new Error(`No API key for provider: ${model.provider}`);
			}

			const normalizeMistralToolCallId = createMistralToolCallIdNormalizer();
			const transformedMessages = transformMessages(normalizedContext.messages, model, (id) =>
				normalizeMistralToolCallId(id),
			);

			let payload = buildChatPayload(model, normalizedContext, transformedMessages, options);
			const nextPayload = await options?.onPayload?.(payload, model);
			if (nextPayload !== undefined) {
				payload = nextPayload as MistralChatPayload;
			}
			const mistralStream = await requestMistralStream(model, payload, apiKey, requestSignal, options);
			stream.push({ type: "start", partial: output });
			await consumeChatStream(
				model,
				output,
				stream,
				withEnvStreamIdleTimeout(mistralStream, options?.env, options?.signal),
				options?.onProviderStreamEvent,
			);

			if (options?.signal?.aborted) {
				throw new Error("Request was aborted");
			}

			if (output.stopReason === "pending") {
				throw new Error("Mistral stream ended without a finish reason");
			}
			if (output.stopReason === "aborted" || output.stopReason === "error") {
				throw new Error(output.errorMessage || "An unknown error occurred");
			}

			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (error) {
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = formatMistralError(error);
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		} finally {
			connection.abort();
		}
	})();

	return stream;
};

/**
 * Maps provider-agnostic `SimpleStreamOptions` to Mistral options.
 */
export const streamSimple: StreamFunction<"mistral-conversations", SimpleStreamOptions> = (
	model: Model<"mistral-conversations">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream => {
	const apiKey = options?.apiKey;
	if (!apiKey) {
		throw new Error(`No API key for provider: ${model.provider}`);
	}

	const base = {
		...buildBaseOptions(model, context, options, apiKey),
		...(options?.toolChoice === undefined ? {} : { toolChoice: options.toolChoice }),
	} satisfies MistralOptions;
	const clampedReasoning = options?.reasoning ? clampThinkingLevel(model, options.reasoning) : undefined;
	const reasoning = clampedReasoning === "off" ? undefined : clampedReasoning;
	// Models with a thinking level map use `reasoning_effort`; other reasoning models use `prompt_mode`.
	const effortMap = model.reasoning ? model.thinkingLevelMap : undefined;
	// The catalog's level map holds exactly the `reasoning_effort` values Mistral accepts.
	const reasoningEffort = (
		effortMap ? (reasoning ? (effortMap[reasoning] ?? "high") : (effortMap.off ?? undefined)) : undefined
	) as MistralReasoningEffort | undefined;
	const promptMode: MistralOptions["promptMode"] =
		model.reasoning && !effortMap && reasoning ? "reasoning" : undefined;

	return stream(model, context, {
		...base,
		...(promptMode === undefined ? {} : { promptMode }),
		...(reasoningEffort === undefined ? {} : { reasoningEffort }),
	} satisfies MistralOptions);
};

function createOutput(model: Model<"mistral-conversations">): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

function formatMistralError(error: unknown): string {
	if (error instanceof Error) {
		const httpError = error as Error & { statusCode?: unknown; body?: unknown };
		const statusCode = typeof httpError.statusCode === "number" ? httpError.statusCode : undefined;
		const bodyText = typeof httpError.body === "string" ? httpError.body.trim() : undefined;
		if (statusCode !== undefined && bodyText) {
			return `Mistral API error (${statusCode}): ${truncateErrorText(bodyText, MAX_MISTRAL_ERROR_BODY_CHARS)}`;
		}
		if (statusCode !== undefined) return `Mistral API error (${statusCode}): ${error.message}`;
		return error.message;
	}
	return safeJsonStringify(error);
}

async function requestMistralStream(
	model: Model<"mistral-conversations">,
	payload: MistralChatPayload,
	apiKey: string,
	signal: AbortSignal,
	options?: MistralOptions,
): Promise<AsyncIterable<MistralCompletionEvent>> {
	const baseUrl = new URL(model.baseUrl);
	baseUrl.pathname = `${baseUrl.pathname.replace(/\/+$/u, "")}/`;
	const url = new URL("v1/chat/completions", baseUrl);
	const headers = buildMistralHeaders(model, apiKey, options);
	// The timeout covers only the wait for response headers. Long streams (e.g. extended thinking)
	// must not be cut off by a fixed deadline; body stalls are left to the HTTP client idle timeout.
	const timeoutMs = options?.timeoutMs ?? 60_000;
	const headerTimeoutSignal = AbortSignal.timeout(timeoutMs);
	let response: Response;
	try {
		response = await (options?.fetch ?? globalThis.fetch)(url, {
			method: "POST",
			headers,
			body: JSON.stringify(toMistralWirePayload(payload)),
			signal: AbortSignal.any([signal, headerTimeoutSignal]),
		});
	} catch (error) {
		if (headerTimeoutSignal.aborted && !signal.aborted) {
			throw new Error(`Mistral response headers timed out after ${timeoutMs}ms`);
		}
		throw error;
	}

	await options?.onResponse?.({ status: response.status, headers: headersToRecord(response.headers) }, model);

	if (!response.ok) {
		// Bounded and abortable: a hostile or stalled error body must not hold the call open.
		const body = await readBoundedErrorResponse(response, { signal });
		throw new MistralHttpError(response.status, body, response.statusText);
	}
	if (!response.body) {
		throw new Error("Mistral response has no body");
	}

	return readMistralEvents(response.body, signal);
}

class MistralHttpError extends Error {
	statusCode: number;
	body: string;

	constructor(statusCode: number, body: string, statusText: string) {
		super(statusText || `Request failed with status ${statusCode}`);
		this.name = "MistralHttpError";
		this.statusCode = statusCode;
		this.body = body;
	}
}
