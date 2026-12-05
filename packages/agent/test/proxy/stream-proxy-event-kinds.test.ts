// Every proxy event kind `streamProxy` turns into an assistant message, and the failures it reports for them.

import type { AssistantMessage, Model } from "@nycode/ai";
import { normalizeContext } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ProxyStreamOptions, streamProxy } from "../../src/index.ts";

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
	input: 1,
	output: 2,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 3,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

afterEach(() => {
	vi.unstubAllGlobals();
});

function sse(payloads: unknown[]): Response {
	return new Response(payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join(""), { status: 200 });
}

async function run(
	response: Response,
	options: Partial<ProxyStreamOptions> = {},
): Promise<{ types: string[]; result: AssistantMessage }> {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => response),
	);
	const stream = streamProxy(model, normalizeContext({ systemPrompt: "", messages: [] }), {
		authToken: "test-token",
		proxyUrl: "https://proxy.example.com",
		...options,
	});
	const types: string[] = [];
	for await (const event of stream) types.push(event.type);
	return { types, result: await stream.result() };
}

describe("streamProxy event kinds", () => {
	it("builds text and thinking blocks with their signatures", async () => {
		const { types, result } = await run(
			sse([
				{ type: "start" },
				{ type: "thinking_start", contentIndex: 0 },
				{ type: "thinking_delta", contentIndex: 0, delta: "step" },
				{ type: "thinking_end", contentIndex: 0, contentSignature: "sig-thinking" },
				{ type: "text_start", contentIndex: 1 },
				{ type: "text_delta", contentIndex: 1, delta: "answer" },
				{ type: "text_end", contentIndex: 1, contentSignature: "sig-text" },
				{ type: "done", reason: "stop", usage },
			]),
		);

		expect(types).toEqual([
			"start",
			"thinking_start",
			"thinking_delta",
			"thinking_end",
			"text_start",
			"text_delta",
			"text_end",
			"done",
		]);
		expect(result.stopReason).toBe("stop");
		expect(result.usage).toEqual(usage);
		expect(result.content).toEqual([
			{ type: "thinking", thinking: "step", thinkingSignature: "sig-thinking" },
			{ type: "text", text: "answer", textSignature: "sig-text" },
		]);
	});

	it("ends with the error event the server sends", async () => {
		const { types, result } = await run(
			sse([
				{ type: "start" },
				{ type: "error", reason: "error", errorMessage: "upstream failed", usage, providerThinkingLevel: "high" },
			]),
		);

		expect(types).toEqual(["start", "error"]);
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("upstream failed");
		expect(result.providerThinkingLevel).toBe("high");
	});

	it("reports the error text of a failed response", async () => {
		const { result } = await run(new Response(JSON.stringify({ error: "quota exceeded" }), { status: 429 }));

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("Proxy error: quota exceeded");
	});

	it("reports the status line when a failed response is not JSON", async () => {
		const { result } = await run(new Response("<html>", { status: 503, statusText: "Service Unavailable" }));

		expect(result.errorMessage).toBe("Proxy error: 503 Service Unavailable");
	});

	it.each([
		["text_delta", { type: "thinking_start", contentIndex: 0 }, "Received text_delta for non-text content"],
		["text_end", { type: "thinking_start", contentIndex: 0 }, "Received text_end for non-text content"],
		["thinking_delta", { type: "text_start", contentIndex: 0 }, "Received thinking_delta for non-thinking content"],
		["thinking_end", { type: "text_start", contentIndex: 0 }, "Received thinking_end for non-thinking content"],
		["toolcall_delta", { type: "text_start", contentIndex: 0 }, "Received toolcall_delta for non-toolCall content"],
	])("fails a %s for a block of another kind", async (type, opening, message) => {
		const event = type.endsWith("_delta") ? { type, contentIndex: 0, delta: "x" } : { type, contentIndex: 0 };
		const { result } = await run(sse([{ type: "start" }, opening, event]));

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe(message);
	});

	it.each([
		["text that is not JSON", "data: {not json\n\n", "Malformed proxy event: the payload is not JSON"],
		[
			"a payload without a type",
			`data: ${JSON.stringify({ contentIndex: 0 })}\n\n`,
			"Malformed proxy event: the payload is not an object with a type",
		],
		[
			"a signature that is not a string",
			`data: ${JSON.stringify({ type: "text_end", contentIndex: 0, contentSignature: 1 })}\n\n`,
			'Malformed proxy event "text_end": contentSignature must be a string when present',
		],
		[
			"a tool call start without an id",
			`data: ${JSON.stringify({ type: "toolcall_start", contentIndex: 0, toolName: "lookup" })}\n\n`,
			'Malformed proxy event "toolcall_start": id must be a string',
		],
		[
			"an error event with an unknown reason",
			`data: ${JSON.stringify({ type: "error", reason: "tired", usage })}\n\n`,
			'Malformed proxy event "error": reason must be aborted or error',
		],
	])("fails the response on %s", async (_name, body, message) => {
		const { result } = await run(new Response(body, { status: 200 }));

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe(message);
	});

	it("ends as aborted when the caller aborts mid-stream", async () => {
		const controller = new AbortController();
		const body = new ReadableStream<Uint8Array>({
			start(stream) {
				// The server sends the start event, then keeps the connection open.
				stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "start" })}\n\n`));
				setTimeout(() => controller.abort(), 10);
			},
		});

		const { types, result } = await run(new Response(body, { status: 200 }), { signal: controller.signal });

		expect(types).toEqual(["start", "error"]);
		expect(result.stopReason).toBe("aborted");
		expect(result.errorMessage).toBe("Request aborted by user");
	});
});
