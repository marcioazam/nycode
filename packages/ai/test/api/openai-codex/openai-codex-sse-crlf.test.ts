import { describe, expect, it } from "vitest";
import { stream as streamOpenAICodexResponses } from "../../../src/api/openai-codex/openai-codex-responses.ts";
import type { Model } from "../../../src/types/model-types.ts";
import type { Context } from "../../../src/types/tools-and-context.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";

function mockToken(accountId = "acc_test"): string {
	const payload = Buffer.from(
		JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } }),
		"utf8",
	).toString("base64url");
	return `aaa.${payload}.bbb`;
}

const model: Model<"openai-codex-responses"> = {
	id: "gpt-5.4",
	name: "gpt-5.4",
	api: "openai-codex-responses",
	provider: "openai-codex",
	baseUrl: "https://chatgpt.com/backend-api",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 400000,
	maxTokens: 128000,
};

const rawContext: Context = {
	messages: [{ role: "user", content: "hi", timestamp: 0 }],
};
const context = normalizeContext(rawContext);

function sseFrames(lineEnding: string): string[] {
	return [
		`data: ${JSON.stringify({
			type: "response.output_item.added",
			item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] },
		})}${lineEnding}${lineEnding}`,
		`data: ${JSON.stringify({ type: "response.content_part.added", part: { type: "output_text", text: "" } })}${lineEnding}${lineEnding}`,
		`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "Hello" })}${lineEnding}${lineEnding}`,
		`data: ${JSON.stringify({
			type: "response.output_item.done",
			item: {
				type: "message",
				id: "msg_1",
				role: "assistant",
				status: "completed",
				content: [{ type: "output_text", text: "Hello" }],
			},
		})}${lineEnding}${lineEnding}`,
		`data: ${JSON.stringify({
			type: "response.completed",
			response: {
				status: "completed",
				usage: {
					input_tokens: 5,
					output_tokens: 3,
					total_tokens: 8,
					input_tokens_details: { cached_tokens: 0 },
				},
			},
		})}${lineEnding}${lineEnding}`,
		`data: [DONE]${lineEnding}${lineEnding}`,
	];
}

describe("openai-codex SSE CRLF framing", () => {
	it("streams CRLF-delimited events incrementally before EOF and completes with [DONE]", async () => {
		const encoder = new TextEncoder();
		const frames = sseFrames("\r\n");
		let releaseTail: (() => void) | undefined;
		const tailGate = new Promise<void>((resolve) => {
			releaseTail = resolve;
		});
		let eofSent = false;
		let deltaArrivedBeforeEof = false;

		const body = new ReadableStream<Uint8Array>({
			async start(controller) {
				// Emit added + content_part + text delta before pausing, so we can assert arrival before EOF.
				controller.enqueue(encoder.encode(frames[0]! + frames[1]! + frames[2]!));
				const fallbackTimer = setTimeout(() => releaseTail?.(), 200);
				await tailGate;
				clearTimeout(fallbackTimer);
				controller.enqueue(encoder.encode(frames[3]! + frames[4]! + frames[5]!));
				eofSent = true;
				controller.close();
			},
		});

		const eventStream = streamOpenAICodexResponses(model, context, {
			apiKey: mockToken(),
			transport: "sse",
			fetch: async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
		});

		const receivedDeltas: string[] = [];
		for await (const event of eventStream) {
			if (event.type === "text_delta") {
				if (!eofSent) deltaArrivedBeforeEof = true;
				receivedDeltas.push(event.delta);
				releaseTail?.();
			}
		}

		const result = await eventStream.result();
		expect(deltaArrivedBeforeEof).toBe(true);
		expect(receivedDeltas).toEqual(["Hello"]);
		expect(result.stopReason).toBe("stop");
		expect(result.content).toMatchObject([{ type: "text", text: "Hello" }]);
	});

	it("handles CRLF blank-line boundaries split across chunks and multi-line data fields", async () => {
		const encoder = new TextEncoder();
		const fullPayload = [
			`data: ${JSON.stringify({
				type: "response.output_item.added",
				item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] },
			})}`,
			`data: ${JSON.stringify({ type: "response.content_part.added", part: { type: "output_text", text: "" } })}`,
			`data: {"type":"response.output_text.delta",\r\ndata: "delta":"Split"}`,
			`data: ${JSON.stringify({
				type: "response.output_item.done",
				item: {
					type: "message",
					id: "msg_1",
					role: "assistant",
					status: "completed",
					content: [{ type: "output_text", text: "Split" }],
				},
			})}`,
			`data: ${JSON.stringify({
				type: "response.completed",
				response: {
					status: "completed",
					usage: {
						input_tokens: 1,
						output_tokens: 1,
						total_tokens: 2,
						input_tokens_details: { cached_tokens: 0 },
					},
				},
			})}`,
		].join("\r\n\r\n");

		// Feed 3 bytes at a time so `\r\n\r\n` boundaries are split across chunks, with no trailing delimiter at EOF.
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				for (let i = 0; i < fullPayload.length; i += 3) {
					controller.enqueue(encoder.encode(fullPayload.slice(i, i + 3)));
				}
				controller.close();
			},
		});

		const eventStream = streamOpenAICodexResponses(model, context, {
			apiKey: mockToken(),
			transport: "sse",
			fetch: async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
		});

		const result = await eventStream.result();
		expect(result.stopReason).toBe("stop");
		expect(result.content).toMatchObject([{ type: "text", text: "Split" }]);
	});
});
