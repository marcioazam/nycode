import { describe, expect, it, vi } from "vitest";
import { type AnthropicOptions, stream as streamAnthropic } from "../../../src/api/anthropic/anthropic-messages.ts";
import type { Api, Model } from "../../../src/types/model-types.ts";
import type { ProviderResponse } from "../../../src/types/request-options.ts";
import type { TranscriptContext } from "../../../src/types/tools-and-context.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";

const model: Model<"anthropic-messages"> = {
	id: "claude-haiku-4-5",
	name: "Test Claude",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://anthropic.example",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200000,
	maxTokens: 100,
};

function createContext(): TranscriptContext {
	return normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] });
}

function rateLimitResponse(headers: Record<string, string>): Response {
	return Response.json(
		{
			type: "error",
			error: { type: "rate_limit_error", message: "Rate limit exceeded" },
			request_id: "req_test",
		},
		{ status: 429, headers },
	);
}

describe("Anthropic onResponse on HTTP errors", () => {
	it("invokes onResponse with status and rate-limit headers when retry-after exceeds maxRetryDelayMs", async () => {
		const resetEpoch = "1800000000";
		const fetch: NonNullable<AnthropicOptions["fetch"]> = async () =>
			rateLimitResponse({
				"retry-after": "3600",
				"anthropic-ratelimit-unified-5h-status": "rejected",
				"anthropic-ratelimit-unified-5h-reset": resetEpoch,
			});
		const onResponse = vi.fn<(response: ProviderResponse, targetModel: Model<Api>) => void>();

		const result = await streamAnthropic(model, createContext(), {
			apiKey: "test-key",
			fetch,
			onResponse,
		}).result();

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("Server requested 3600s retry delay");
		expect(result.errorMessage).toContain("429 rate_limit_error: Rate limit exceeded (request_id: req_test)");
		expect(result.errorMessage).not.toContain('{"type"');
		expect(onResponse).toHaveBeenCalledTimes(1);
		expect(onResponse).toHaveBeenCalledWith(
			{
				status: 429,
				headers: expect.objectContaining({
					"retry-after": "3600",
					"anthropic-ratelimit-unified-5h-status": "rejected",
					"anthropic-ratelimit-unified-5h-reset": resetEpoch,
				}),
			},
			model,
		);
	});

	it("invokes onResponse with status and rate-limit headers on 429 when maxRetries is 0", async () => {
		const resetEpoch = "1800000000";
		const fetch: NonNullable<AnthropicOptions["fetch"]> = async () =>
			rateLimitResponse({
				"retry-after": "1",
				"anthropic-ratelimit-unified-5h-status": "rejected",
				"anthropic-ratelimit-unified-5h-reset": resetEpoch,
			});
		const onResponse = vi.fn<(response: ProviderResponse, targetModel: Model<Api>) => void>();

		const result = await streamAnthropic(model, createContext(), {
			apiKey: "test-key",
			fetch,
			maxRetries: 0,
			onResponse,
		}).result();

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("429 rate_limit_error: Rate limit exceeded (request_id: req_test)");
		expect(result.errorMessage).not.toContain('{"type"');
		expect(onResponse).toHaveBeenCalledTimes(1);
		expect(onResponse).toHaveBeenCalledWith(
			{
				status: 429,
				headers: expect.objectContaining({
					"retry-after": "1",
					"anthropic-ratelimit-unified-5h-status": "rejected",
					"anthropic-ratelimit-unified-5h-reset": resetEpoch,
				}),
			},
			model,
		);
	});
});
