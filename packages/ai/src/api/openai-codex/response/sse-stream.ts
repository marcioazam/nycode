// Codex HTTP SSE stream decoding and Responses stream normalization.

import type { AssistantMessage } from "../../../types/messages.ts";
import type { Model } from "../../../types/model-types.ts";
import { formatThrownValue } from "../../../utils/errors/diagnostics.ts";
import type { AssistantMessageEventStream } from "../../../utils/stream/event-stream.ts";
import { SseDecoder } from "../../../utils/stream/sse.ts";
import { withEnvStreamIdleTimeout } from "../../../utils/stream/stream-idle.ts";
import { processResponsesStream } from "../../openai/responses/process-stream.ts";
import { CodexProtocolError } from "../codex-errors.ts";
import type { OpenAICodexResponsesOptions } from "../codex-types.ts";
import { mapCodexEvents } from "./codex-events.ts";
import { applyServiceTierPricing, resolveCodexServiceTier } from "./service-tier.ts";

export async function processStream(
	response: Response,
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
	model: Model<"openai-codex-responses">,
	grammarToolInputProperties: ReadonlyMap<string, string>,
	options?: OpenAICodexResponsesOptions,
): Promise<void> {
	await processResponsesStream(
		mapCodexEvents(
			withEnvStreamIdleTimeout(parseSSE(response, options?.signal), options?.env, options?.signal),
			output,
			model,
			options?.onProviderStreamEvent,
		),
		output,
		stream,
		model,
		{
			...(options?.serviceTier === undefined ? {} : { serviceTier: options.serviceTier }),
			grammarToolInputProperties,
			resolveServiceTier: resolveCodexServiceTier,
			applyServiceTierPricing: (usage, serviceTier) => applyServiceTierPricing(usage, serviceTier, model),
		},
	);
}

// Bound on the text of one event still waiting for its blank-line terminator: a server that never ends an event must not
// grow the buffer without limit.
const MAX_SSE_PENDING_EVENT_CHARS = 16 * 1024 * 1024;

async function* parseSSE(response: Response, signal?: AbortSignal): AsyncGenerator<Record<string, unknown>> {
	if (!response.body) return;

	const reader = response.body.getReader();
	const sse = new SseDecoder({
		maxEventChars: MAX_SSE_PENDING_EVENT_CHARS,
		createOversizedError: () =>
			new CodexProtocolError(
				`Codex SSE event larger than ${MAX_SSE_PENDING_EVENT_CHARS} characters without a terminator`,
			),
	});
	const onAbort = () => {
		void reader.cancel().catch(() => {});
	};
	signal?.addEventListener("abort", onAbort, { once: true });

	try {
		while (true) {
			if (signal?.aborted) {
				throw new Error("Request was aborted");
			}
			const { done, value } = await reader.read();
			if (signal?.aborted) {
				throw new Error("Request was aborted");
			}
			const events = done ? sse.end() : sse.push(value);

			for (const event of events) {
				const data = event.data.trim();
				if (data && data !== "[DONE]") {
					try {
						yield JSON.parse(data) as Record<string, unknown>;
					} catch (cause) {
						throw new CodexProtocolError(`Invalid Codex SSE JSON: ${formatThrownValue(cause)}`, {
							cause,
							payload: data,
						});
					}
				}
			}

			if (done) {
				break;
			}
		}
	} finally {
		signal?.removeEventListener("abort", onAbort);
		try {
			await reader.cancel();
		} catch {
			// The stream already errored or closed: there is nothing left to cancel.
		}
		try {
			reader.releaseLock();
		} catch {
			// Nothing to release when the reader no longer holds the lock.
		}
	}
}
