import { describe, expect, it, vi } from "vitest";
import { stream as streamMistral } from "../../../src/api/mistral/mistral-conversations.ts";
import { getModel, normalizeContext } from "../../../src/compat.ts";
import type { FetchFunction } from "../../../src/types/request-options.ts";

// U06-F2B: a Mistral stream or error body that misbehaves must end in an explicit error, bounded in memory, and the
// call must always release its connection.

const model = getModel("mistral", "mistral-large-latest");
const context = normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] });
const encoder = new TextEncoder();
const MIB = 1024 * 1024;

function sse(events: unknown[]): Response {
	const body = `${events.map((event) => `data: ${JSON.stringify(event)}`).join("\n\n")}\n\ndata: [DONE]\n\n`;
	return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function toolCallsEvent(toolCalls: unknown[], finishReason: string | null = null) {
	return { id: "r", choices: [{ index: 0, finish_reason: finishReason, delta: { tool_calls: toolCalls } }] };
}

const STOP = { id: "r", choices: [{ index: 0, finish_reason: "stop", delta: {} }] };

/** A body that never produces data and records when the consumer closes it. */
function stalledBody(state: { cancelled: boolean }): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start() {},
		cancel() {
			state.cancelled = true;
		},
	});
}

describe("Mistral SSE size bound", () => {
	it("fails with an explicit error when an event never ends and grows past the bound", async () => {
		const chunk = new Uint8Array(MIB).fill(120);
		let sent = 0;
		const fetch: FetchFunction = async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(encoder.encode("data: "));
					},
					pull(controller) {
						if (sent >= 17) {
							controller.close();
							return;
						}
						sent += 1;
						controller.enqueue(chunk);
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			);

		const message = await streamMistral(model, context, { apiKey: "test", fetch }).result();

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("exceeded");
	});
});

describe("Mistral error bodies", () => {
	it("reads only a bounded part of a huge error body", async () => {
		let pulled = 0;
		const fetch: FetchFunction = async () =>
			new Response(
				new ReadableStream({
					pull(controller) {
						pulled += 1;
						if (pulled > 64) {
							controller.close();
							return;
						}
						controller.enqueue(new Uint8Array(64 * 1024).fill(120));
					},
				}),
				{ status: 500, statusText: "Server Error" },
			);

		const message = await streamMistral(model, context, { apiKey: "test", fetch }).result();

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toMatch(/^Mistral API error \(500\): x+/);
		expect(pulled).toBeLessThan(64);
	});

	it("aborts while waiting for a stalled error body", async () => {
		const state = { cancelled: false };
		const controller = new AbortController();
		const fetch: FetchFunction = async () => new Response(stalledBody(state), { status: 502 });

		const result = streamMistral(model, context, { apiKey: "test", fetch, signal: controller.signal }).result();
		setTimeout(() => controller.abort(), 10);
		const message = await result;

		expect(message.stopReason).toBe("aborted");
	});
});

describe("Mistral in-stream failures", () => {
	it("surfaces the provider message of an error event", async () => {
		const fetch: FetchFunction = async () =>
			sse([{ object: "error", message: "Rate limit exceeded", type: "rate_limit", code: 429 }]);

		const message = await streamMistral(model, context, { apiKey: "test", fetch }).result();

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe("Mistral stream error: Rate limit exceeded");
	});

	it("still rejects an event that is neither a chunk nor an error", async () => {
		const fetch: FetchFunction = async () => sse([{ unexpected: true }]);

		const message = await streamMistral(model, context, { apiKey: "test", fetch }).result();

		expect(message.errorMessage).toBe("Invalid Mistral streaming event");
	});

	it("accepts a choice that carries a finish reason but no delta", async () => {
		const fetch: FetchFunction = async () => sse([{ id: "r", choices: [{ index: 0, finish_reason: "stop" }] }]);

		const message = await streamMistral(model, context, { apiKey: "test", fetch }).result();

		expect(message.stopReason, message.errorMessage).toBe("stop");
	});
});

describe("Mistral parallel tool calls", () => {
	it("keeps tool calls that share an index apart when each has its own id", async () => {
		const fetch: FetchFunction = async () =>
			sse([
				toolCallsEvent([
					{ id: "callAAAAA", index: 0, function: { name: "read", arguments: '{"path":"a"}' } },
					{ id: "callBBBBB", index: 0, function: { name: "write", arguments: '{"path":"b"}' } },
				]),
				toolCallsEvent([], "tool_calls"),
			]);

		const message = await streamMistral(model, context, { apiKey: "test", fetch }).result();

		expect(message.stopReason, message.errorMessage).toBe("toolUse");
		expect(message.content).toEqual([
			{ type: "toolCall", id: "callAAAAA", name: "read", arguments: { path: "a" } },
			{ type: "toolCall", id: "callBBBBB", name: "write", arguments: { path: "b" } },
		]);
	});

	it("keeps merging a chunk without an id into the latest call of its index", async () => {
		const fetch: FetchFunction = async () =>
			sse([
				toolCallsEvent([
					{ id: "callAAAAA", index: 0, function: { name: "read", arguments: '{"path":' } },
					{ id: "callBBBBB", index: 1, function: { name: "write", arguments: '{"path":"b"}' } },
				]),
				toolCallsEvent([{ index: 0, function: { name: "", arguments: '"a"}' } }], "tool_calls"),
			]);

		const message = await streamMistral(model, context, { apiKey: "test", fetch }).result();

		expect(message.content).toEqual([
			{ type: "toolCall", id: "callAAAAA", name: "read", arguments: { path: "a" } },
			{ type: "toolCall", id: "callBBBBB", name: "write", arguments: { path: "b" } },
		]);
	});
});

describe("Mistral connection release", () => {
	it("closes the response body after an idle timeout", async () => {
		const state = { cancelled: false };
		const fetch: FetchFunction = async () => new Response(stalledBody(state), { status: 200 });

		const message = await streamMistral(model, context, {
			apiKey: "test",
			fetch,
			env: { NYCODE_STREAM_IDLE_MS: "20" },
		}).result();

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toMatch(/Stream timed out waiting for first event after 20ms/);
		await vi.waitFor(() => expect(state.cancelled).toBe(true));
	});

	it("aborts the request signal once the call ends", async () => {
		let requestSignal: AbortSignal | null | undefined;
		const fetch: FetchFunction = async (_url, init) => {
			requestSignal = init?.signal;
			return sse([STOP]);
		};

		const message = await streamMistral(model, context, { apiKey: "test", fetch }).result();

		expect(message.stopReason, message.errorMessage).toBe("stop");
		await vi.waitFor(() => expect(requestSignal?.aborted).toBe(true));
	});
});
