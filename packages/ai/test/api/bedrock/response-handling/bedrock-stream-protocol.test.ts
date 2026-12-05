import { beforeEach, describe, expect, it, vi } from "vitest";

// U06-F2B: a Bedrock stream that breaks the Converse protocol must end in an explicit error event, never a crash
// or a silent guess, and the usage totals must count every token of the call.

const bedrockMock = vi.hoisted(() => ({ response: undefined as (() => unknown) | undefined }));

vi.mock("@aws-sdk/client-bedrock-runtime", () => {
	class BedrockRuntimeServiceException extends Error {}

	class BedrockRuntimeClient {
		middlewareStack = { add: () => undefined };

		async send(): Promise<unknown> {
			if (!bedrockMock.response) throw new Error("mock send");
			return bedrockMock.response();
		}
	}

	class ConverseStreamCommand {
		readonly input: unknown;

		constructor(input: unknown) {
			this.input = input;
		}
	}

	return {
		BedrockRuntimeClient,
		BedrockRuntimeServiceException,
		ConverseStreamCommand,
		StopReason: {
			END_TURN: "end_turn",
			STOP_SEQUENCE: "stop_sequence",
			MAX_TOKENS: "max_tokens",
			MODEL_CONTEXT_WINDOW_EXCEEDED: "model_context_window_exceeded",
			TOOL_USE: "tool_use",
		},
		CachePointType: { DEFAULT: "default" },
		CacheTTL: { ONE_HOUR: "ONE_HOUR" },
		ConversationRole: { ASSISTANT: "assistant", USER: "user" },
		ImageFormat: { JPEG: "jpeg", PNG: "png", GIF: "gif", WEBP: "webp" },
		ToolResultStatus: { ERROR: "error", SUCCESS: "success" },
	};
});

import { stream as streamBedrock } from "../../../../src/api/bedrock/bedrock-converse-stream.ts";
import { getModel, normalizeContext } from "../../../../src/compat.ts";

const model = getModel("amazon-bedrock", "us.anthropic.claude-opus-4-8");
const context = normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] });

function respondWith(events: unknown[]): void {
	bedrockMock.response = () => ({
		$metadata: { httpStatusCode: 200, requestId: "request-id" },
		stream: (async function* () {
			yield* events;
		})(),
	});
}

beforeEach(() => {
	bedrockMock.response = undefined;
});

describe("Bedrock stream protocol violations", () => {
	it("fails with an explicit error when a content block event has no contentBlockIndex", async () => {
		respondWith([
			{ messageStart: { role: "assistant" } },
			{ contentBlockDelta: { delta: { text: "hello" } } },
			{ messageStop: { stopReason: "end_turn" } },
		]);

		const message = await streamBedrock(model, context, { cacheRetention: "none" }).result();

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("missing contentBlockIndex");
	});

	it("fails with an explicit error when the response carries no event stream", async () => {
		bedrockMock.response = () => ({ $metadata: { httpStatusCode: 200, requestId: "request-id" } });

		const message = await streamBedrock(model, context, { cacheRetention: "none" }).result();

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe("Bedrock response has no event stream");
	});

	it("keeps the text already delivered when the stream fails after partial output", async () => {
		respondWith([
			{ messageStart: { role: "assistant" } },
			{ contentBlockDelta: { contentBlockIndex: 0, delta: { text: "partial" } } },
			{ internalServerException: new Error("upstream broke") },
		]);

		const message = await streamBedrock(model, context, { cacheRetention: "none" }).result();

		expect(message.stopReason).toBe("error");
		expect(message.content).toEqual([{ type: "text", text: "partial" }]);
	});
});

describe("Bedrock usage totals", () => {
	it("counts cache tokens in totalTokens when Bedrock omits the total", async () => {
		respondWith([
			{ messageStart: { role: "assistant" } },
			{ contentBlockDelta: { contentBlockIndex: 0, delta: { text: "ok" } } },
			{ messageStop: { stopReason: "end_turn" } },
			{
				metadata: {
					usage: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 100, cacheWriteInputTokens: 20 },
				},
			},
		]);

		const message = await streamBedrock(model, context, { cacheRetention: "none" }).result();

		expect(message.stopReason, message.errorMessage).toBe("stop");
		expect(message.usage).toMatchObject({ input: 10, output: 5, cacheRead: 100, cacheWrite: 20, totalTokens: 135 });
	});

	it("keeps the total Bedrock reports", async () => {
		respondWith([
			{ messageStart: { role: "assistant" } },
			{ messageStop: { stopReason: "end_turn" } },
			{ metadata: { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 999 } } },
		]);

		const message = await streamBedrock(model, context, { cacheRetention: "none" }).result();

		expect(message.usage.totalTokens).toBe(999);
		expect(message.usage).not.toHaveProperty("cacheWrite1h");
	});
});
