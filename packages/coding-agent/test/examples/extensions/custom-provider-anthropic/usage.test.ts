import { type Api, type Model, normalizeContext } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import registerCustomAnthropic from "../../../../examples/extensions/custom-provider-anthropic/index.ts";
import type { ExtensionAPI, ProviderConfig } from "../../../../src/core/extensions/types.ts";

function getProviderConfig(): ProviderConfig {
	let registered: ProviderConfig | undefined;
	const api = {
		registerProvider: (_name: string, config: ProviderConfig) => {
			registered = config;
		},
	} as unknown as ExtensionAPI;

	registerCustomAnthropic(api);
	if (!registered?.streamSimple || !registered.models?.[0]) {
		throw new Error("custom-anthropic did not register streamSimple and models");
	}
	return registered;
}

function makeSseResponse(events: Array<{ event: string; data: Record<string, unknown> }>): Response {
	const payload = events.map((entry) => `event: ${entry.event}\ndata: ${JSON.stringify(entry.data)}\n\n`).join("");
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(payload));
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function createTestModel(config: ProviderConfig): Model<Api> {
	const def = config.models![0]!;
	if (def.type === "image" || def.type === "classifier") {
		throw new Error(`expected chat model, got ${def.type}`);
	}
	return {
		id: def.id,
		name: def.name,
		api: config.api!,
		provider: "custom-anthropic",
		baseUrl: config.baseUrl!,
		reasoning: def.reasoning,
		input: def.input,
		cost: def.cost,
		contextWindow: def.contextWindow,
		maxTokens: def.maxTokens,
	};
}

describe("custom-provider-anthropic message_delta usage preservation (S02R0-005)", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("preserves input and cache usage from message_start when message_delta omits them", async () => {
		const fetchMock = vi.fn(async () =>
			makeSseResponse([
				{
					event: "message_start",
					data: {
						type: "message_start",
						message: {
							id: "msg_01",
							type: "message",
							role: "assistant",
							model: "claude-opus-4-5",
							content: [],
							stop_reason: null,
							stop_sequence: null,
							usage: {
								input_tokens: 100,
								output_tokens: 1,
								cache_read_input_tokens: 50,
								cache_creation_input_tokens: 25,
							},
						},
					},
				},
				{
					event: "content_block_start",
					data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
				},
				{
					event: "content_block_delta",
					data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
				},
				{
					event: "content_block_stop",
					data: { type: "content_block_stop", index: 0 },
				},
				{
					event: "message_delta",
					data: {
						type: "message_delta",
						delta: { stop_reason: "end_turn", stop_sequence: null },
						usage: {
							output_tokens: 40,
						},
					},
				},
				{
					event: "message_stop",
					data: { type: "message_stop" },
				},
			]),
		);
		vi.stubGlobal("fetch", fetchMock);

		const config = getProviderConfig();
		const model = createTestModel(config);
		const context = normalizeContext({
			messages: [{ role: "user", content: "Hi", timestamp: Date.now() }],
		});

		const eventStream = config.streamSimple!(model, context, { apiKey: "sk-ant-test" });
		const finalMessage = await eventStream.result();

		expect(finalMessage.stopReason).toBe("stop");
		expect(finalMessage.usage.input).toBe(100);
		expect(finalMessage.usage.cacheRead).toBe(50);
		expect(finalMessage.usage.cacheWrite).toBe(25);
		expect(finalMessage.usage.output).toBe(40);
		expect(finalMessage.usage.totalTokens).toBe(215);
		expect(finalMessage.usage.cost.input).toBeGreaterThan(0);
		expect(finalMessage.usage.cost.cacheRead).toBeGreaterThan(0);
		expect(finalMessage.usage.cost.cacheWrite).toBeGreaterThan(0);
		expect(finalMessage.usage.cost.output).toBeGreaterThan(0);
	});

	it("updates input and cache usage when message_delta explicitly provides non-null values", async () => {
		const fetchMock = vi.fn(async () =>
			makeSseResponse([
				{
					event: "message_start",
					data: {
						type: "message_start",
						message: {
							id: "msg_02",
							type: "message",
							role: "assistant",
							model: "claude-opus-4-5",
							content: [],
							stop_reason: null,
							stop_sequence: null,
							usage: {
								input_tokens: 100,
								output_tokens: 1,
								cache_read_input_tokens: 50,
								cache_creation_input_tokens: 25,
							},
						},
					},
				},
				{
					event: "message_delta",
					data: {
						type: "message_delta",
						delta: { stop_reason: "end_turn", stop_sequence: null },
						usage: {
							input_tokens: 120,
							output_tokens: 30,
							cache_read_input_tokens: 0,
							cache_creation_input_tokens: null,
						},
					},
				},
				{
					event: "message_stop",
					data: { type: "message_stop" },
				},
			]),
		);
		vi.stubGlobal("fetch", fetchMock);

		const config = getProviderConfig();
		const model = createTestModel(config);
		const context = normalizeContext({
			messages: [{ role: "user", content: "Hi", timestamp: Date.now() }],
		});

		const eventStream = config.streamSimple!(model, context, { apiKey: "sk-ant-test" });
		const finalMessage = await eventStream.result();

		expect(finalMessage.stopReason).toBe("stop");
		expect(finalMessage.usage.input).toBe(120);
		expect(finalMessage.usage.output).toBe(30);
		expect(finalMessage.usage.cacheRead).toBe(0);
		expect(finalMessage.usage.cacheWrite).toBe(25);
		expect(finalMessage.usage.totalTokens).toBe(175);
	});
});
