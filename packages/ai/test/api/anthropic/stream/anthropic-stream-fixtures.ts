import type Anthropic from "@anthropic-ai/sdk";
import { getModel, normalizeContext } from "../../../../src/compat.ts";

export const model = getModel("anthropic", "claude-haiku-4-5");

export const context = normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] });

const encoder = new TextEncoder();

export interface SseEvent {
	event: string;
	data: unknown;
}

const USAGE = { input_tokens: 12, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

export const messageStart: SseEvent = {
	event: "message_start",
	data: { type: "message_start", message: { id: "msg_test", usage: USAGE } },
};

export const textBlock: SseEvent[] = [
	{
		event: "content_block_start",
		data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
	},
	{
		event: "content_block_delta",
		data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
	},
	{ event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
];

export function messageEnd(stopReason: string): SseEvent[] {
	return [
		{
			event: "message_delta",
			data: { type: "message_delta", delta: { stop_reason: stopReason }, usage: { ...USAGE, output_tokens: 5 } },
		},
		{ event: "message_stop", data: { type: "message_stop" } },
	];
}

export function fullReply(stopReason = "end_turn"): SseEvent[] {
	return [messageStart, ...textBlock, ...messageEnd(stopReason)];
}

/** SSE text for the events, with the given line terminator. */
export function encodeSse(events: SseEvent[], lineBreak = "\n"): string {
	return events
		.map(({ event, data }) => `event: ${event}${lineBreak}data: ${JSON.stringify(data)}${lineBreak}${lineBreak}`)
		.join("");
}

/** A body that delivers the chunks, then closes (or stays open, like a stalled connection). */
export function bodyFromChunks(
	chunks: string[],
	options: { stayOpen?: boolean; onCancel?: () => void } = {},
): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			if (!options.stayOpen) controller.close();
		},
		cancel() {
			options.onCancel?.();
		},
	});
}

export function sseResponse(body: ReadableStream<Uint8Array>): Response {
	return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A client whose request returns the response; it ignores the abort signal, like a custom `fetch` can. */
export function fakeClient(response: Response): Anthropic {
	return {
		beta: { messages: { create: () => ({ asResponse: async () => response }) } },
	} as unknown as Anthropic;
}
