import { afterEach, describe, expect, it } from "vitest";
import { stream as streamNycodeMessages } from "../../../src/api/nycode/nycode-messages.ts";
import type { Model } from "../../../src/types/model-types.ts";
import { isContextOverflow } from "../../../src/utils/errors/overflow.ts";
import { isRetryableAssistantError, retryAssistantCall } from "../../../src/utils/retry/retry.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";
import { type HttpSseFaultServer, startHttpSseFaultServer } from "./http-sse-fault-server.ts";

let activeServer: HttpSseFaultServer | undefined;

afterEach(async () => {
	if (activeServer) {
		await activeServer.close();
		activeServer = undefined;
	}
});

function createLoopbackModel(baseUrl: string): Model<"nycode-messages"> {
	return {
		id: "test-model",
		name: "Test Model",
		api: "nycode-messages",
		provider: "nycode-test",
		baseUrl,
		reasoning: false,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 4096,
	};
}

describe("HTTP/SSE loopback fault injection", () => {
	it("reassembles multi-byte UTF-8 SSE chunks split across arbitrary 3-byte TCP boundaries", async () => {
		activeServer = await startHttpSseFaultServer([{ kind: "split_utf8", text: "Ação 🚀 日本語テスト" }]);
		const model = createLoopbackModel(activeServer.baseUrl);
		const msg = await streamNycodeMessages(
			model,
			normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
			{ apiKey: "secret-key" },
		).result();

		expect(msg.stopReason).toBe("stop");
		expect(msg.content).toEqual([{ type: "text", text: "Ação 🚀 日本語テスト", textSignature: undefined }]);
	});

	it("surfaces clean error AssistantMessage on partial_eof, malformed_json, connection_reset, and redirect_302", async () => {
		activeServer = await startHttpSseFaultServer([
			{ kind: "partial_eof" },
			{ kind: "malformed_json" },
			{ kind: "connection_reset" },
			{ kind: "redirect_302", location: "http://127.0.0.1:9/steal" },
		]);
		const model = createLoopbackModel(activeServer.baseUrl);

		const eofMsg = await streamNycodeMessages(
			model,
			normalizeContext({ messages: [{ role: "user", content: "1", timestamp: 1 }] }),
			{ apiKey: "secret-key" },
		).result();
		expect(eofMsg.stopReason).toBe("error");
		expect(eofMsg.errorMessage).toContain("ended without a terminal event");

		const badJsonMsg = await streamNycodeMessages(
			model,
			normalizeContext({ messages: [{ role: "user", content: "2", timestamp: 2 }] }),
			{ apiKey: "secret-key" },
		).result();
		expect(badJsonMsg.stopReason).toBe("error");

		const resetMsg = await streamNycodeMessages(
			model,
			normalizeContext({ messages: [{ role: "user", content: "3", timestamp: 3 }] }),
			{ apiKey: "secret-key" },
		).result();
		expect(resetMsg.stopReason).toBe("error");
		expect(isRetryableAssistantError(resetMsg)).toBe(true);

		// Redirects are strictly rejected so Bearer apiKey is never forwarded to another endpoint.
		const redirectMsg = await streamNycodeMessages(
			model,
			normalizeContext({ messages: [{ role: "user", content: "4", timestamp: 4 }] }),
			{ apiKey: "secret-key" },
		).result();
		expect(redirectMsg.stopReason).toBe("error");
		expect(activeServer.requests).toHaveLength(4);
	});

	it("classifies 429 Retry-After with retryAssistantCall recovery, quota_exceeded, context_overflow, and stall abort", async () => {
		activeServer = await startHttpSseFaultServer([
			{ kind: "rate_limit", retryAfterMs: 25 },
			{ kind: "success", text: "recovered after 429" },
			{ kind: "quota_exceeded" },
			{ kind: "context_overflow" },
			{ kind: "stall", delayMs: 10_000 },
		]);
		const model = createLoopbackModel(activeServer.baseUrl);

		let capturedHeaders: Record<string, string> | undefined;
		const recoveredMsg = await retryAssistantCall(
			() =>
				streamNycodeMessages(
					model,
					normalizeContext({ messages: [{ role: "user", content: "rate", timestamp: 1 }] }),
					{
						apiKey: "secret-key",
						onResponse: ({ headers }) => {
							if (!capturedHeaders) capturedHeaders = headers;
						},
					},
				).result(),
			{ enabled: true, maxRetries: 2, baseDelayMs: 10 },
			undefined,
		);
		expect(capturedHeaders?.["retry-after-ms"]).toBe("25");
		expect(recoveredMsg.stopReason).toBe("stop");
		expect(recoveredMsg.content[0]).toMatchObject({ type: "text", text: "recovered after 429" });

		const quotaMsg = await streamNycodeMessages(
			model,
			normalizeContext({ messages: [{ role: "user", content: "quota", timestamp: 2 }] }),
			{ apiKey: "secret-key" },
		).result();
		expect(quotaMsg.stopReason).toBe("error");
		expect(isRetryableAssistantError(quotaMsg)).toBe(false);

		const overflowMsg = await streamNycodeMessages(
			model,
			normalizeContext({ messages: [{ role: "user", content: "overflow", timestamp: 3 }] }),
			{ apiKey: "secret-key" },
		).result();
		expect(isContextOverflow(overflowMsg)).toBe(true);

		const abortController = new AbortController();
		setTimeout(() => abortController.abort(), 25);
		const stalledMsg = await streamNycodeMessages(
			model,
			normalizeContext({ messages: [{ role: "user", content: "stall", timestamp: 4 }] }),
			{ apiKey: "secret-key", signal: abortController.signal },
		).result();
		expect(stalledMsg.stopReason).toBe("aborted");
	});

	it("rejects baseUrl containing embedded URL credentials before issuing network request", async () => {
		const model = createLoopbackModel("https://user:pass@example.com");
		const msg = await streamNycodeMessages(
			model,
			normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
			{ apiKey: "secret-key" },
		).result();
		expect(msg.stopReason).toBe("error");
		expect(msg.errorMessage).toContain("must not embed URL credentials");
	});
});
