/**
 * Proxy stream function for apps that route LLM calls through a server.
 * The server manages auth and proxies requests to LLM providers.
 */

import {
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	type Model,
	type SimpleStreamOptions,
	ToolCallArgumentsStream,
	type TranscriptContext,
} from "@nycode/ai";
import { isWireRecord, type ProxyAssistantMessageEvent, parseProxyEvent } from "./proxy-event-parser.ts";

/** The stream options a proxy server receives. Everything else (API key, callbacks, signal) stays on the client. */
const PROXY_REQUEST_OPTION_NAMES = [
	"temperature",
	"samplingParams",
	"maxTokens",
	"reasoning",
	"cacheRetention",
	"sessionId",
	"disableContinuation",
	"headers",
	"metadata",
	"transport",
	"thinkingBudgets",
	"maxRetryDelayMs",
] as const;

type ProxySerializableStreamOptions = Pick<SimpleStreamOptions, (typeof PROXY_REQUEST_OPTION_NAMES)[number]>;

export interface ProxyStreamOptions extends ProxySerializableStreamOptions {
	/** Local abort signal for the proxy request */
	signal?: AbortSignal;
	/** Auth token for the proxy server */
	authToken: string;
	/** Proxy server URL (e.g., "https://genai.example.com") */
	proxyUrl: string;
}

/**
 * Stream function that proxies through a server instead of calling LLM providers directly.
 * The server strips the partial field from delta events to reduce bandwidth.
 * We reconstruct the partial message client-side.
 *
 * Use this as the `streamFn` option when creating an Agent that needs to go through a proxy.
 *
 * @example
 * ```typescript
 * const agent = new Agent({
 *   streamFn: (model, context, options) =>
 *     streamProxy(model, context, {
 *       ...options,
 *       authToken: await getAuthToken(),
 *       proxyUrl: "https://genai.example.com",
 *     }),
 * });
 * ```
 */
export function streamProxy(
	// `any`: the proxy forwards a model of whichever API (public signature).
	model: Model<any>,
	context: TranscriptContext,
	options: ProxyStreamOptions,
): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();

	void (async () => {
		// Initialize the partial message that we'll build up from events
		const partial: AssistantMessage = {
			role: "assistant",
			stopReason: "pending",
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
			timestamp: Date.now(),
		};

		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

		const abortHandler = () => {
			if (reader) {
				// The abort is already the outcome of the request; a failed cancel adds nothing to it.
				reader.cancel("Request aborted by user").catch(() => {});
			}
		};

		if (options.signal) {
			options.signal.addEventListener("abort", abortHandler);
		}

		try {
			const response = await fetch(`${options.proxyUrl}/api/stream`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${options.authToken}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					model,
					context,
					// JSON drops the options that are not set.
					options: Object.fromEntries(PROXY_REQUEST_OPTION_NAMES.map((name) => [name, options[name]])),
				}),
				signal: options.signal ?? null,
			});

			if (!response.ok) {
				let errorMessage = `Proxy error: ${response.status} ${response.statusText}`;
				try {
					const errorData: unknown = await response.json();
					if (isWireRecord(errorData) && typeof errorData.error === "string" && errorData.error) {
						errorMessage = `Proxy error: ${errorData.error}`;
					}
				} catch {
					// The body is not JSON: the status line is the error.
				}
				throw new Error(errorMessage);
			}

			if (!response.body) throw new Error("Proxy error: the response has no body");
			reader = response.body.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			let sawTerminalEvent = false;
			// Argument streams of open tool calls by content index, kept off the content blocks.
			const toolArguments = new Map<number, ToolCallArgumentsStream>();

			const processLine = (line: string): void => {
				if (!line.startsWith("data: ")) return;
				const data = line.slice(6).trim();
				if (!data) return;
				const proxyEvent = parseProxyEvent(data);
				if (!proxyEvent) {
					console.warn("Skipped a proxy event of an unknown type");
					return;
				}
				const event = processProxyEvent(proxyEvent, partial, toolArguments);
				if (event.type === "done" || event.type === "error") sawTerminalEvent = true;
				stream.push(event);
			};

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;

				if (options.signal?.aborted) {
					throw new Error("Request aborted by user");
				}

				// Split only the new text, so a long line arriving in many chunks is not rescanned per chunk.
				const lines = decoder.decode(value, { stream: true }).split("\n");
				lines[0] = buffer + lines[0];
				buffer = lines.pop() || "";

				for (const line of lines) {
					processLine(line);
				}
			}

			if (options.signal?.aborted) {
				throw new Error("Request aborted by user");
			}

			// The final event may not be newline-terminated; flush the decoder and
			// process whatever is left in the buffer.
			buffer += decoder.decode();
			if (buffer) {
				processLine(buffer);
			}

			if (!sawTerminalEvent) {
				// A clean EOF without a done/error event means the server dropped the
				// response mid-stream. Surface it as an error instead of leaving
				// consumers waiting on a result that never arrives.
				partial.stopReason = "error";
				partial.errorMessage = "Connection closed by proxy server before the response completed";
				stream.push({
					type: "error",
					reason: "error",
					error: partial,
				});
			}

			stream.end();
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			const reason = options.signal?.aborted ? "aborted" : "error";
			partial.stopReason = reason;
			partial.errorMessage = errorMessage;
			stream.push({
				type: "error",
				reason,
				error: partial,
			});
			stream.end();
		} finally {
			if (options.signal) {
				options.signal.removeEventListener("abort", abortHandler);
			}
			// Frees the connection on every way out; after a clean end there is nothing left to cancel.
			reader?.cancel().catch(() => {});
		}
	})();

	return stream;
}

/** Put a new content block at `contentIndex`, which must replace a block or follow the last one. */
function openContentBlock(
	partial: AssistantMessage,
	contentIndex: number,
	block: AssistantMessage["content"][number],
): void {
	if (contentIndex > partial.content.length) {
		throw new Error(`Malformed proxy event: content index ${contentIndex} skips a block`);
	}
	partial.content[contentIndex] = block;
}

/**
 * Process a proxy event and update the partial message.
 */
function processProxyEvent(
	proxyEvent: ProxyAssistantMessageEvent,
	partial: AssistantMessage,
	toolArguments: Map<number, ToolCallArgumentsStream>,
): AssistantMessageEvent {
	switch (proxyEvent.type) {
		case "start":
			return { type: "start", partial };

		case "text_start":
			openContentBlock(partial, proxyEvent.contentIndex, { type: "text", text: "" });
			return { type: "text_start", contentIndex: proxyEvent.contentIndex, partial };

		case "text_delta": {
			const content = partial.content[proxyEvent.contentIndex];
			if (content?.type === "text") {
				content.text += proxyEvent.delta;
				return {
					type: "text_delta",
					contentIndex: proxyEvent.contentIndex,
					delta: proxyEvent.delta,
					partial,
				};
			}
			throw new Error("Received text_delta for non-text content");
		}

		case "text_end": {
			const content = partial.content[proxyEvent.contentIndex];
			if (content?.type === "text") {
				if (proxyEvent.contentSignature !== undefined) content.textSignature = proxyEvent.contentSignature;
				return {
					type: "text_end",
					contentIndex: proxyEvent.contentIndex,
					content: content.text,
					partial,
				};
			}
			throw new Error("Received text_end for non-text content");
		}

		case "thinking_start":
			openContentBlock(partial, proxyEvent.contentIndex, { type: "thinking", thinking: "" });
			return { type: "thinking_start", contentIndex: proxyEvent.contentIndex, partial };

		case "thinking_delta": {
			const content = partial.content[proxyEvent.contentIndex];
			if (content?.type === "thinking") {
				content.thinking += proxyEvent.delta;
				return {
					type: "thinking_delta",
					contentIndex: proxyEvent.contentIndex,
					delta: proxyEvent.delta,
					partial,
				};
			}
			throw new Error("Received thinking_delta for non-thinking content");
		}

		case "thinking_end": {
			const content = partial.content[proxyEvent.contentIndex];
			if (content?.type === "thinking") {
				if (proxyEvent.contentSignature !== undefined) content.thinkingSignature = proxyEvent.contentSignature;
				return {
					type: "thinking_end",
					contentIndex: proxyEvent.contentIndex,
					content: content.thinking,
					partial,
				};
			}
			throw new Error("Received thinking_end for non-thinking content");
		}

		case "toolcall_start":
			openContentBlock(partial, proxyEvent.contentIndex, {
				type: "toolCall",
				id: proxyEvent.id,
				name: proxyEvent.toolName,
				arguments: {},
			});
			toolArguments.set(proxyEvent.contentIndex, new ToolCallArgumentsStream());
			return { type: "toolcall_start", contentIndex: proxyEvent.contentIndex, partial };

		case "toolcall_delta": {
			const content = partial.content[proxyEvent.contentIndex];
			const args = toolArguments.get(proxyEvent.contentIndex);
			if (content?.type === "toolCall" && args !== undefined) {
				// A new block object, so reactive consumers see the change.
				partial.content[proxyEvent.contentIndex] = { ...content, arguments: args.append(proxyEvent.delta) };
				return {
					type: "toolcall_delta",
					contentIndex: proxyEvent.contentIndex,
					delta: proxyEvent.delta,
					partial,
				};
			}
			throw new Error("Received toolcall_delta for non-toolCall content");
		}

		case "toolcall_end": {
			const content = partial.content[proxyEvent.contentIndex];
			if (content?.type === "toolCall") {
				Object.assign(content, proxyEvent.toolCall);
				toolArguments.delete(proxyEvent.contentIndex);
				return {
					type: "toolcall_end",
					contentIndex: proxyEvent.contentIndex,
					toolCall: content,
					partial,
				};
			}
			throw new Error("Received toolcall_end for non-toolCall content");
		}

		case "done":
			partial.stopReason = proxyEvent.reason;
			partial.usage = proxyEvent.usage;
			if (proxyEvent.providerThinkingLevel !== undefined) {
				partial.providerThinkingLevel = proxyEvent.providerThinkingLevel;
			}
			return { type: "done", reason: proxyEvent.reason, message: partial };

		case "error":
			partial.stopReason = proxyEvent.reason;
			if (proxyEvent.errorMessage !== undefined) partial.errorMessage = proxyEvent.errorMessage;
			partial.usage = proxyEvent.usage;
			if (proxyEvent.providerThinkingLevel !== undefined) {
				partial.providerThinkingLevel = proxyEvent.providerThinkingLevel;
			}
			return { type: "error", reason: proxyEvent.reason, error: partial };
	}
}
