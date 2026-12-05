// U10A-002, U10A-003 and U10A-006 to U10A-009 (codebase review 2026-12-01): what `streamProxy` does with a
// response the proxy server got wrong. Every case must end the stream with an explicit error message.

import type { AssistantMessage, Model } from "@nycode/ai";
import { normalizeContext } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { streamProxy } from "../../src/index.ts";

const model: Model<"openai-responses"> = {
	id: "gpt-5.4",
	name: "GPT-5.4",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 400000,
	maxTokens: 128000,
};

const usage: AssistantMessage["usage"] = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function resultOf(response: Response): Promise<AssistantMessage> {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => response),
	);
	const stream = streamProxy(model, normalizeContext({ systemPrompt: "", messages: [] }), {
		authToken: "test-token",
		proxyUrl: "https://proxy.example.com",
	});
	for await (const _event of stream) {
		// drain
	}
	return stream.result();
}

function sse(payloads: unknown[]): Response {
	return new Response(payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join(""), { status: 200 });
}

describe("streamProxy with a malformed response", () => {
	it("reports a successful response without a body", async () => {
		const result = await resultOf(new Response(null, { status: 200 }));

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("Proxy error: the response has no body");
	});

	it.each([
		["a payload that is not an object", [{ type: "start" }, null]],
		["a done event without usage", [{ type: "start" }, { type: "done", reason: "stop" }]],
		["a done event with an unknown reason", [{ type: "start" }, { type: "done", reason: "tired", usage }]],
		[
			"a delta that is not a string",
			[
				{ type: "start" },
				{ type: "text_start", contentIndex: 0 },
				{ type: "text_delta", contentIndex: 0, delta: 5 },
			],
		],
		["a negative content index", [{ type: "start" }, { type: "text_start", contentIndex: -1 }]],
		[
			"a content index that skips a block",
			[{ type: "start" }, { type: "text_start", contentIndex: 2 }, { type: "done", reason: "stop", usage }],
		],
		[
			"a tool call end without a tool call",
			[
				{ type: "start" },
				{ type: "toolcall_start", contentIndex: 0, id: "call_1", toolName: "lookup" },
				{ type: "toolcall_end", contentIndex: 0, toolCall: { type: "toolCall", id: "call_1" } },
				{ type: "done", reason: "toolUse", usage },
			],
		],
	])("fails the response on %s", async (_name, payloads) => {
		const result = await resultOf(sse(payloads));

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("Malformed proxy event");
	});

	it("fails the response on a toolcall_end for a block that is not a tool call", async () => {
		const result = await resultOf(
			sse([
				{ type: "start" },
				{
					type: "toolcall_end",
					contentIndex: 0,
					toolCall: { type: "toolCall", id: "call_1", name: "lookup", arguments: {} },
				},
				{ type: "done", reason: "toolUse", usage },
			]),
		);

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("Received toolcall_end for non-toolCall content");
	});

	it("falls back to the HTTP status when the error body carries no error text", async () => {
		const result = await resultOf(
			new Response(JSON.stringify({ error: { code: 1 } }), { status: 502, statusText: "Bad Gateway" }),
		);

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("Proxy error: 502 Bad Gateway");
	});

	it("cancels the response body when the response fails mid-stream", async () => {
		let cancelled = false;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				// The server keeps the connection open after the bad event.
				controller.enqueue(new TextEncoder().encode("data: null\n\n"));
			},
			cancel() {
				cancelled = true;
			},
		});

		const result = await resultOf(new Response(body, { status: 200 }));

		expect(result.stopReason).toBe("error");
		expect(cancelled).toBe(true);
	});

	it("skips an event type it does not know, so a newer server keeps working", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		const result = await resultOf(
			sse([{ type: "start" }, { type: "heartbeat" }, { type: "done", reason: "stop", usage }]),
		);

		expect(result.stopReason).toBe("stop");
		expect(warn).toHaveBeenCalledTimes(1);
	});
});
