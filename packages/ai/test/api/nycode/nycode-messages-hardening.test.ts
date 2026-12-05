import { describe, expect, it, vi } from "vitest";
import { stream } from "../../../src/api/nycode/nycode-messages.ts";
import type { Model } from "../../../src/types/model-types.ts";
import type { FetchFunction } from "../../../src/types/request-options.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";

// U06-F2B: a nycode-messages stream that misbehaves must end in an explicit error that keeps what already streamed,
// stay bounded in memory, and always release its connection.

const model: Model<"nycode-messages"> = {
	id: "auto",
	name: "Radius Auto",
	api: "nycode-messages",
	provider: "radius",
	baseUrl: "https://gateway.test/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
	contextWindow: 128000,
	maxTokens: 16384,
};
const context = normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] });
const usage = {
	input: 1,
	output: 1,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 2,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const encoder = new TextEncoder();
const MIB = 1024 * 1024;

function sse(events: unknown[]): string {
	return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

function respond(body: string): FetchFunction {
	return async () => new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** A body that sends `text`, then stays open until the consumer closes it, which it records. */
function openBody(text: string, state: { cancelled: boolean }): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(controller) {
			if (text) controller.enqueue(encoder.encode(text));
		},
		cancel() {
			state.cancelled = true;
		},
	});
}

function run(fetch: FetchFunction, extra: { env?: Record<string, string>; signal?: AbortSignal } = {}) {
	return stream(model, context, { apiKey: "key", fetch, ...extra }).result();
}

describe("nycode-messages malformed events", () => {
	it.each([
		["a JSON value that is not an object", "42", /Invalid nycode-messages event: expected an object/],
		["an event whose type is not a string", '{"type":1}', /the type is not a string/],
		["a done event without usage", '{"type":"done","reason":"stop"}', /done event: it has no usage/],
		["an error event without usage", '{"type":"error","reason":"error"}', /error event: it has no usage/],
	])("fails with an explicit error for %s", async (_name, data, expected) => {
		const message = await run(respond(`data: ${data}\n\n`));

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toMatch(expected);
	});

	it("fails when a delta targets a block of another kind", async () => {
		const message = await run(
			respond(
				sse([
					{ type: "text_start", contentIndex: 0 },
					{ type: "thinking_delta", contentIndex: 0, delta: "oops" },
					{ type: "done", reason: "stop", usage },
				]),
			),
		);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe("nycode-messages thinking_delta event does not match a thinking block");
	});

	it("still forwards an event type it does not know", async () => {
		const seen: string[] = [];
		const message = await stream(model, context, {
			apiKey: "key",
			fetch: respond(
				sse([
					{ type: "future_event", payload: 1 },
					{ type: "done", reason: "stop", usage },
				]),
			),
			onProviderStreamEvent: (event) => {
				seen.push((event as { type: string }).type);
			},
		}).result();

		expect(message.stopReason, message.errorMessage).toBe("stop");
		expect(seen).toEqual(["future_event", "done"]);
	});
});

describe("nycode-messages failures keep partial output", () => {
	it("keeps the content that streamed before the stream ended without a terminal event", async () => {
		const message = await run(
			respond(
				sse([
					{ type: "start" },
					{ type: "text_start", contentIndex: 0 },
					{ type: "text_delta", contentIndex: 0, delta: "partial" },
				]),
			),
		);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe("radius stream ended without a terminal event");
		expect(message.content).toEqual([{ type: "text", text: "partial" }]);
	});

	it("keeps the content and marks the message aborted when the caller aborts", async () => {
		const controller = new AbortController();
		const state = { cancelled: false };
		const body = sse([
			{ type: "text_start", contentIndex: 0 },
			{ type: "text_delta", contentIndex: 0, delta: "so far" },
		]);
		const result = run(async () => new Response(openBody(body, state)), { signal: controller.signal });
		setTimeout(() => controller.abort(), 20);
		const message = await result;

		expect(message.stopReason).toBe("aborted");
		expect(message.content).toEqual([{ type: "text", text: "so far" }]);
	});
});

describe("nycode-messages size bounds", () => {
	it("fails with an explicit error when one line never ends and grows past the bound", async () => {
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
			);

		const message = await run(fetch);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("exceeded");
	});

	it("fails with an explicit error when the data lines of one event grow past the bound", async () => {
		const line = `data: ${"x".repeat(MIB)}\n`;
		const fetch: FetchFunction = async () => new Response(line.repeat(17));

		const message = await run(fetch);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("exceeded");
	});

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

		const message = await run(fetch);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toMatch(/^500 Server Error: x+/);
		expect(pulled).toBeLessThan(64);
	});

	it("aborts while waiting for a stalled error body", async () => {
		const controller = new AbortController();
		const state = { cancelled: false };
		const result = run(async () => new Response(openBody("", state), { status: 502 }), { signal: controller.signal });
		setTimeout(() => controller.abort(), 10);
		const message = await result;

		expect(message.stopReason).toBe("aborted");
	});
});

describe("nycode-messages connection release", () => {
	it("closes the response body once the terminal event arrived", async () => {
		const state = { cancelled: false };
		const body = sse([{ type: "done", reason: "stop", usage }]);

		const message = await run(async () => new Response(openBody(body, state)));

		expect(message.stopReason, message.errorMessage).toBe("stop");
		await vi.waitFor(() => expect(state.cancelled).toBe(true));
	});

	it("closes the response body after an idle timeout", async () => {
		const state = { cancelled: false };

		const message = await run(async () => new Response(openBody("", state)), {
			env: { NYCODE_STREAM_IDLE_MS: "20" },
		});

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toMatch(/Stream timed out waiting for first event after 20ms/);
		await vi.waitFor(() => expect(state.cancelled).toBe(true));
	});

	it("aborts the request signal once the call ends", async () => {
		let requestSignal: AbortSignal | null | undefined;
		const message = await run(async (_url, init) => {
			requestSignal = init?.signal;
			return new Response(sse([{ type: "done", reason: "stop", usage }]));
		});

		expect(message.stopReason, message.errorMessage).toBe("stop");
		await vi.waitFor(() => expect(requestSignal?.aborted).toBe(true));
	});
});
