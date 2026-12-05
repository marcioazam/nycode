import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage } from "../../../src/types/messages.ts";
import { classifyProviderError, retryProviderRequest } from "../../../src/utils/retry/provider-retry.ts";
import {
	CONTENT_FILTER_GUIDANCE,
	classifyAssistantRetry,
	getContentFilterGuidance,
	retryAssistantCall,
} from "../../../src/utils/retry/retry.ts";

const originalOffline = process.env.NYCODE_OFFLINE;

afterEach(() => {
	if (originalOffline === undefined) {
		delete process.env.NYCODE_OFFLINE;
	} else {
		process.env.NYCODE_OFFLINE = originalOffline;
	}
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function makeAssistantMessage(
	overrides: Partial<AssistantMessage> & Pick<AssistantMessage, "stopReason" | "content">,
): AssistantMessage {
	return {
		role: "assistant",
		api: "openai-responses",
		provider: "openai",
		model: "gpt-5",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		timestamp: 100,
		...overrides,
	};
}

describe("Typed RetryDecision, WebSocket 1009 fallback, content-filter guidance, and offline guards (Achado 22)", () => {
	it("classifies WebSocket 1009/oversize, content-filter, fatal auth/quota/context/schema, server-directed, and backoff decisions", () => {
		// 1. WebSocket 1009 / WebsocketMessageTooLarge -> fallback-http
		const wsError = Object.assign(new Error("WebSocket closed with code 1009 (WebsocketMessageTooLarge)"), {
			closeCode: 1009,
		});
		expect(classifyProviderError(wsError)).toEqual({
			kind: "fallback-http",
			reason: "WebSocket closed with code 1009 (WebsocketMessageTooLarge)",
		});
		expect(
			classifyAssistantRetry(
				makeAssistantMessage({
					stopReason: "error",
					errorMessage: "WebsocketMessageTooLarge: frame exceeded limit (close code 1009)",
					content: [],
				}),
			),
		).toEqual({
			kind: "fallback-http",
			reason: "WebSocket message exceeded frame size limit",
		});

		// 2. Content filter -> content-filter with guidance
		expect(getContentFilterGuidance("Output blocked by content filtering policy")).toBe(CONTENT_FILTER_GUIDANCE);
		expect(getContentFilterGuidance("503 service unavailable")).toBeUndefined();
		expect(classifyProviderError(new Error("Output blocked by content_filter"))).toEqual({
			kind: "content-filter",
			guidance: CONTENT_FILTER_GUIDANCE,
		});
		expect(
			classifyAssistantRetry(
				makeAssistantMessage({
					stopReason: "error",
					errorMessage: "Response stopped due to content_filter",
					content: [],
				}),
			),
		).toEqual({
			kind: "content-filter",
			guidance: CONTENT_FILTER_GUIDANCE,
		});

		// 3. Fatal auth / quota / context window / schema errors -> never
		for (const fatalBody of [
			"ContextWindowExceeded: prompt is too long",
			"insufficient_quota: billing hard limit",
			'{"error":{"code":"1308","message":"usage limit"}}',
			"invalid_api_key",
			"invalid_json_schema: strict mode violation",
		]) {
			const providerErr = Object.assign(new Error(fatalBody), { status: 429, headers: new Headers() });
			expect(classifyProviderError(providerErr).kind).toBe("never");
			expect(
				classifyAssistantRetry(makeAssistantMessage({ stopReason: "error", errorMessage: fatalBody, content: [] }))
					.kind,
			).toBe("never");
		}

		// 4. Server-directed Retry-After / retry-after-ms
		const retryAfterErr = Object.assign(new Error("429 Too Many Requests"), {
			status: 429,
			headers: new Headers({ "retry-after-ms": "250" }),
		});
		expect(classifyProviderError(retryAfterErr)).toEqual({
			kind: "server-directed",
			delayMs: 250,
		});
		expect(
			classifyAssistantRetry(
				makeAssistantMessage({
					stopReason: "error",
					errorMessage: "429 rate limit exceeded, please retry after 2.5 seconds",
					content: [],
				}),
			),
		).toEqual({
			kind: "server-directed",
			delayMs: 2500,
		});

		// 5. Transient 503 -> backoff
		const transient503 = Object.assign(new Error("503 Service Unavailable"), {
			status: 503,
			headers: new Headers(),
		});
		const backoffDecision = classifyProviderError(transient503, { retryIndex: 1 });
		expect(backoffDecision.kind).toBe("backoff");
	});

	it("switches transport via onFallbackHttp on 1009 without consuming retry budget", async () => {
		let transport: "ws" | "http" = "ws";
		let attempts = 0;

		const result = await retryProviderRequest(
			async () => {
				attempts += 1;
				if (transport === "ws") {
					throw Object.assign(new Error("Frame too large"), { closeCode: 1009 });
				}
				return "completed-via-http";
			},
			{
				maxRetries: 0,
				onFallbackHttp: () => {
					transport = "http";
				},
			},
		);

		expect(result).toBe("completed-via-http");
		expect(attempts).toBe(2);
	});

	it("enforces NYCODE_OFFLINE=1 and AbortSignal guards on maxConnectionRetryDurationMs", async () => {
		// When NYCODE_OFFLINE=1, maxConnectionRetryDurationMs MUST NOT extend retries past maxRetries=0
		process.env.NYCODE_OFFLINE = "1";
		let offlineCalls = 0;
		await expect(
			retryProviderRequest(
				async () => {
					offlineCalls += 1;
					throw new Error("read ECONNRESET");
				},
				{ maxRetries: 0, maxConnectionRetryDurationMs: 30_000 },
			),
		).rejects.toThrow("ECONNRESET");
		expect(offlineCalls).toBe(1);

		let offlineAssistantCalls = 0;
		const offlineAssistantMsg = await retryAssistantCall(
			async () => {
				offlineAssistantCalls += 1;
				return makeAssistantMessage({
					stopReason: "error",
					errorMessage: "fetch failed: read ECONNRESET",
					content: [],
				});
			},
			{ enabled: true, maxRetries: 0, baseDelayMs: 10, maxConnectionRetryDurationMs: 30_000 },
			undefined,
		);
		expect(offlineAssistantMsg.stopReason).toBe("error");
		expect(offlineAssistantCalls).toBe(1);

		// When online (NYCODE_OFFLINE=0), maxConnectionRetryDurationMs allows recovering from pure connection drop
		process.env.NYCODE_OFFLINE = "0";
		let onlineCalls = 0;
		const recoveredOnline = await retryAssistantCall(
			async () => {
				onlineCalls += 1;
				if (onlineCalls === 1) {
					return makeAssistantMessage({
						stopReason: "error",
						errorMessage: "socket hang up (ECONNRESET)",
						content: [],
					});
				}
				return makeAssistantMessage({
					stopReason: "stop",
					content: [{ type: "text", text: "recovered" }],
				});
			},
			{ enabled: true, maxRetries: 0, baseDelayMs: 5, maxConnectionRetryDurationMs: 5_000 },
			undefined,
		);
		expect(recoveredOnline.stopReason).toBe("stop");
		expect(onlineCalls).toBe(2);

		// Aborted signal disables extended connection retries immediately
		const abortController = new AbortController();
		abortController.abort();
		let abortedCalls = 0;
		await expect(
			retryProviderRequest(
				async () => {
					abortedCalls += 1;
					throw new Error("read ECONNRESET");
				},
				{
					maxRetries: 0,
					maxConnectionRetryDurationMs: 30_000,
					signal: abortController.signal,
				},
			),
		).rejects.toThrow(/aborted/i);
		expect(abortedCalls).toBe(1);
	});
});
