import { describe, expect, it } from "vitest";
import { streamSimple } from "../../../../src/compat.ts";
import type { AssistantMessage } from "../../../../src/types/messages.ts";
import type { Model } from "../../../../src/types/model-types.ts";
import type { Context } from "../../../../src/types/tools-and-context.ts";

interface AnthropicPayload {
	messages?: Array<{ role: string; content: Array<Record<string, unknown>> }>;
}

class PayloadCaptured extends Error {
	constructor() {
		super("payload captured");
		this.name = "PayloadCaptured";
	}
}

const model: Model<"anthropic-messages"> = {
	id: "claude-test",
	name: "Claude test",
	api: "anthropic-messages",
	provider: "anthropic-redacted-test",
	baseUrl: "http://127.0.0.1:9/anthropic",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200000,
	maxTokens: 1024,
};

function makeContext(redactedPayload: string | undefined): Context {
	const assistant: AssistantMessage = {
		role: "assistant",
		content: [
			{
				type: "thinking",
				thinking: "[Reasoning redacted]",
				redacted: true,
				...(redactedPayload === undefined ? {} : { thinkingSignature: redactedPayload }),
			},
			{ type: "text", text: "answer" },
		],
		provider: model.provider,
		api: model.api,
		model: model.id,
		timestamp: 1,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
	};
	return {
		messages: [
			{ role: "user", content: "first", timestamp: 1 },
			assistant,
			{ role: "user", content: "second", timestamp: 2 },
		],
	};
}

async function capturePayload(context: Context): Promise<AnthropicPayload> {
	let captured: AnthropicPayload | undefined;
	await streamSimple(model, context, {
		apiKey: "fake-key",
		onPayload: (payload) => {
			captured = payload as AnthropicPayload;
			throw new PayloadCaptured();
		},
	}).result();
	if (!captured) throw new Error("Expected payload capture before request");
	return captured;
}

describe("Anthropic redacted thinking replay", () => {
	it("sends the opaque payload back as redacted_thinking", async () => {
		const payload = await capturePayload(makeContext("opaque-payload"));
		const assistant = payload.messages?.find((message) => message.role === "assistant");
		expect(assistant?.content).toEqual([
			{ type: "redacted_thinking", data: "opaque-payload" },
			{ type: "text", text: "answer" },
		]);
	});

	// A redacted block without its payload cannot be replayed: Anthropic rejects `redacted_thinking` without `data`.
	it("drops a redacted block that has no payload instead of sending it without data", async () => {
		const payload = await capturePayload(makeContext(undefined));
		const assistant = payload.messages?.find((message) => message.role === "assistant");
		expect(assistant?.content).toEqual([{ type: "text", text: "answer" }]);
	});
});
