// Mistral server-sent event reading: bounded buffering, shared SSE decoding and event parsing.

import { truncateErrorText } from "../../utils/errors/error-body.ts";
import { SseDecoder } from "../../utils/stream/sse.ts";
import { isMistralRecord, MAX_MISTRAL_ERROR_BODY_CHARS, type MistralCompletionEvent } from "./mistral-wire.ts";

const MISTRAL_STREAM_DONE = Symbol("mistral-stream-done");

/** A completion chunk is a few kilobytes; an event that grows past this is a broken or hostile stream. */
const MAX_MISTRAL_EVENT_CHARS = 16 * 1024 * 1024;

function oversizedEventError(): Error {
	return new Error(`Mistral stream event exceeded ${MAX_MISTRAL_EVENT_CHARS} characters`);
}

export async function* readMistralEvents(
	body: ReadableStream<Uint8Array>,
	signal: AbortSignal,
): AsyncGenerator<MistralCompletionEvent> {
	const reader = body.getReader();
	const sse = new SseDecoder({ maxEventChars: MAX_MISTRAL_EVENT_CHARS, createOversizedError: oversizedEventError });
	const onAbort = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", onAbort, { once: true });

	try {
		while (true) {
			if (signal.aborted) throw signal.reason;
			const { done, value } = await reader.read();
			if (signal.aborted) throw signal.reason;
			const events = done ? sse.end() : sse.push(value);

			for (const { data } of events) {
				const event = parseMistralEvent(data.trim());
				if (event === MISTRAL_STREAM_DONE) return;
				if (event) yield event;
			}

			if (done) break;
		}
	} finally {
		signal.removeEventListener("abort", onAbort);
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

function parseMistralEvent(data: string): MistralCompletionEvent | typeof MISTRAL_STREAM_DONE | undefined {
	if (!data) return undefined;
	if (data === "[DONE]") return MISTRAL_STREAM_DONE;

	const parsed: unknown = JSON.parse(data);
	if (!isMistralRecord(parsed) || !Array.isArray(parsed.choices)) {
		// Mistral reports a failure in the middle of a stream as `{"object":"error","message":...}`.
		if (isMistralRecord(parsed) && typeof parsed.message === "string") {
			throw new Error(`Mistral stream error: ${truncateErrorText(parsed.message, MAX_MISTRAL_ERROR_BODY_CHARS)}`);
		}
		throw new Error("Invalid Mistral streaming event");
	}
	// Wire input: the checks above are the whole validation; the rest is read defensively by the consumer.
	return { data: parsed as MistralCompletionEvent["data"] };
}
