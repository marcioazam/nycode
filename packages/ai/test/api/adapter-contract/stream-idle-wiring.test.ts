// NYCODE_STREAM_IDLE_MS watchdog in the Anthropic and OpenAI-completions adapters (audit finding 27).

import { readdirSync, readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { stream as streamAnthropic } from "../../../src/api/anthropic/anthropic-messages.ts";
import { stream as streamNycodeMessages } from "../../../src/api/nycode/nycode-messages.ts";
import { completeSimple, getModel, normalizeContext } from "../../../src/compat.ts";
import type { Model } from "../../../src/types/model-types.ts";
import { streamIdleTimeoutMsFromEnv, withEnvStreamIdleTimeout } from "../../../src/utils/stream/stream-idle.ts";

const stalled = vi.hoisted(() => ({ chunks: [] as unknown[] }));

vi.mock("openai", () => {
	class FakeOpenAI {
		chat = {
			completions: {
				create: () => {
					const stream = {
						async *[Symbol.asyncIterator]() {
							for (const chunk of stalled.chunks) yield chunk;
							await new Promise(() => {});
						},
					};
					const promise = Promise.resolve(stream) as Promise<typeof stream> & {
						withResponse: () => Promise<{ data: typeof stream; response: { status: number; headers: Headers } }>;
					};
					promise.withResponse = async () => ({
						data: stream,
						response: { status: 200, headers: new Headers() },
					});
					return promise;
				},
			},
		};
	}
	return { default: FakeOpenAI };
});

// An Anthropic SSE body that sends message_start and then never sends another byte.
function stalledAnthropicClient(): Anthropic {
	const start = `event: message_start\ndata: ${JSON.stringify({
		type: "message_start",
		message: { id: "msg_stall", usage: { input_tokens: 1, output_tokens: 0 } },
	})}\n\n`;
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(start));
		},
	});
	const response = new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
	return {
		beta: { messages: { create: () => ({ asResponse: async () => response }) } },
	} as unknown as Anthropic;
}

const openAIModel: Model<"openai-completions"> = {
	id: "local-model",
	name: "Local",
	api: "openai-completions",
	provider: "custom-local",
	baseUrl: "http://127.0.0.1:9/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 32_000,
	maxTokens: 1024,
};

describe("streamIdleTimeoutMsFromEnv", () => {
	it("is off unless NYCODE_STREAM_IDLE_MS is a positive integer", () => {
		expect(streamIdleTimeoutMsFromEnv({})).toBe(0);
		expect(streamIdleTimeoutMsFromEnv({ NYCODE_STREAM_IDLE_MS: "abc" })).toBe(0);
		expect(streamIdleTimeoutMsFromEnv({ NYCODE_STREAM_IDLE_MS: "-5" })).toBe(0);
		expect(streamIdleTimeoutMsFromEnv({ NYCODE_STREAM_IDLE_MS: "1500" })).toBe(1500);
	});

	it("returns the source itself when the watchdog is off", () => {
		const source = (async function* () {
			yield 1;
		})();
		expect(withEnvStreamIdleTimeout(source, {})).toBe(source);
	});
});

describe("adapter stream idle watchdog", () => {
	it("ends a stalled Anthropic stream with a retryable timeout error", async () => {
		const result = await streamAnthropic(
			getModel("anthropic", "claude-haiku-4-5"),
			normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] }),
			{ client: stalledAnthropicClient(), env: { NYCODE_STREAM_IDLE_MS: "50" } },
		).result();
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toMatch(/Stream idle timeout after 50ms/);
	});

	it("ends a stalled OpenAI-completions stream with a retryable timeout error", async () => {
		stalled.chunks = [{ id: "c1", model: "local-model", choices: [{ index: 0, delta: { content: "hi" } }] }];
		const result = await completeSimple(
			openAIModel,
			{ messages: [{ role: "user", content: "Hello", timestamp: 1 }] },
			{ apiKey: "k", maxRetries: 0, env: { NYCODE_STREAM_IDLE_MS: "50" } },
		);
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toMatch(/Stream idle timeout after 50ms/);
	});
});

// Achado 09 (A-08): every provider stream reader applies the same watchdog, not only Anthropic and OpenAI-completions.
describe("NYCODE_STREAM_IDLE_MS in every streaming adapter", () => {
	it("ends a stalled nycode-messages SSE body with the idle timeout", async () => {
		const body = new ReadableStream<Uint8Array>({ start() {} });
		const fetchStub = async () =>
			new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
		const model = {
			...openAIModel,
			api: "nycode-messages",
			provider: "nycode",
		} as unknown as Model<"nycode-messages">;
		const events = streamNycodeMessages(model, normalizeContext({ messages: [] }), {
			apiKey: "k",
			fetch: fetchStub as unknown as typeof fetch,
			env: { NYCODE_STREAM_IDLE_MS: "50" },
		});
		const result = await events.result();
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toMatch(/Stream timed out waiting for first event after 50ms/);
	});

	it("wraps each adapter's stream loop", () => {
		const dir = new URL("../../../src/api/", import.meta.url);
		const readers = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(
			(f) => f.endsWith(".ts") && !f.endsWith(".lazy.ts"),
		);
		const adapters = [
			"anthropic/anthropic-messages.ts",
			"openai/openai-completions.ts",
			"openai/openai-responses.ts",
			"azure/azure-openai-responses.ts",
			// Codex reads its SSE stream through this module.
			"openai-codex/response/sse-stream.ts",
			// Both Google adapters read their stream through this module.
			"google/google-stream.ts",
			"bedrock/bedrock-converse-stream.ts",
			"mistral/mistral-conversations.ts",
			"nycode/nycode-messages.ts",
		];
		for (const file of adapters) {
			expect(readers).toContain(file);
			expect(readFileSync(new URL(file, dir), "utf8"), file).toContain("withEnvStreamIdleTimeout(");
		}
		expect(readFileSync(new URL("openai-codex/openai-codex-responses.ts", dir), "utf8")).toContain("processStream(");
		for (const file of ["google/google-generative-ai.ts", "google/google-vertex.ts"]) {
			expect(readFileSync(new URL(file, dir), "utf8"), file).toContain("processGoogleStream(");
		}
	});
});
