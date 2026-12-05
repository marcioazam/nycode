// openai-codex: cached continuation recovery, SSE retries and backoff, rate limits, zstd bodies, account id extraction.

import { zstdDecompressSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
	getOpenAICodexWebSocketDebugStats,
	stream as streamOpenAICodexResponses,
} from "../../../../src/api/openai-codex/openai-codex-responses.ts";
import type { Model } from "../../../../src/types/model-types.ts";
import { normalizeContext } from "../../../../src/utils/transcript.ts";
import { buildCodexModel, buildSSEPayload, mockToken } from "./openai-codex-stream-test-support.ts";

describe("openai-codex streaming", () => {
	it.each([
		"websocket",
		"sse",
	] as const)("recovers a missing cached websocket continuation via %s", async (recoveryTransport) => {
		const token = mockToken();
		const sessionId = `missing-continuation-${recoveryTransport}`;
		const encoder = new TextEncoder();
		const fetchMock = vi.fn(
			async () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(encoder.encode(buildSSEPayload({ status: "completed" })));
							controller.close();
						},
					}),
					{ status: 200, headers: { "content-type": "text/event-stream" } },
				),
		);
		vi.stubGlobal("fetch", fetchMock);
		const sentBodies: Array<{
			connectionId: number;
			input: unknown[];
			previous_response_id?: string;
		}> = [];
		let connections = 0;

		class MockWebSocket {
			static OPEN = 1;
			static CLOSED = 3;
			readyState = MockWebSocket.OPEN;
			private readonly connectionId = ++connections;
			private listeners = new Map<string, Set<(event: unknown) => void>>();

			constructor(_url: string, _protocols?: string | string[] | { headers?: Record<string, string> }) {
				queueMicrotask(() => this.dispatch("open", {}));
			}

			addEventListener(type: string, listener: (event: unknown) => void): void {
				let listeners = this.listeners.get(type);
				if (!listeners) {
					listeners = new Set();
					this.listeners.set(type, listeners);
				}
				listeners.add(listener);
			}

			removeEventListener(type: string, listener: (event: unknown) => void): void {
				this.listeners.get(type)?.delete(listener);
			}

			send(data: string): void {
				const body = JSON.parse(data) as { input: unknown[]; previous_response_id?: string };
				sentBodies.push({ ...body, connectionId: this.connectionId });
				if (sentBodies.length === 2) {
					this.dispatchEvents([
						{
							type: "codex.rate_limits",
							plan_type: "plus",
							rate_limits: {
								allowed: true,
								limit_reached: false,
								primary: {
									used_percent: 7,
									window_minutes: 10080,
									reset_after_seconds: 556112,
									reset_at: 1785269351,
								},
								secondary: null,
							},
							code_review_rate_limits: null,
							additional_rate_limits: null,
							credits: { has_credits: false, unlimited: false, balance: "0" },
							promo: null,
						},
						{
							type: "error",
							status: 400,
							error: {
								code: "previous_response_not_found",
								message: "Previous response with id 'resp_1' not found.",
								param: "previous_response_id",
							},
						},
					]);
					return;
				}
				if (sentBodies.length === 3 && recoveryTransport === "sse") {
					queueMicrotask(() => this.dispatch("error", { message: "retry websocket failed" }));
					return;
				}

				const response =
					sentBodies.length === 1
						? { responseId: "resp_1", messageId: "msg_1", text: "Hello" }
						: { responseId: "resp_2", messageId: "msg_2", text: "Recovered" };
				this.dispatchEvents([
					{ type: "response.created", response: { id: response.responseId } },
					{
						type: "response.output_item.added",
						output_index: 0,
						item: {
							type: "message",
							id: response.messageId,
							role: "assistant",
							status: "in_progress",
							content: [],
						},
					},
					{
						type: "response.output_item.done",
						output_index: 0,
						item: {
							type: "message",
							id: response.messageId,
							role: "assistant",
							status: "completed",
							content: [{ type: "output_text", text: response.text }],
						},
					},
					{
						type: "response.completed",
						response: {
							id: response.responseId,
							status: "completed",
							usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
						},
					},
				]);
			}

			close(): void {
				this.readyState = MockWebSocket.CLOSED;
			}

			private dispatchEvents(events: unknown[]): void {
				queueMicrotask(() => {
					for (const event of events) {
						this.dispatch("message", { data: JSON.stringify(event) });
					}
				});
			}

			private dispatch(type: string, event: unknown): void {
				for (const listener of this.listeners.get(type) ?? []) {
					listener(event);
				}
			}
		}

		vi.stubGlobal("WebSocket", MockWebSocket);

		const model: Model<"openai-codex-responses"> = {
			id: "gpt-5.1-codex",
			name: "GPT-5.1 Codex",
			api: "openai-codex-responses",
			provider: "openai-codex",
			baseUrl: "https://chatgpt.com/backend-api",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 400000,
			maxTokens: 128000,
		};
		const firstContext = normalizeContext({
			systemPrompt: "You are a helpful assistant.",
			messages: [{ role: "user", content: "Say hello", timestamp: 1 }],
		});

		const first = await streamOpenAICodexResponses(model, firstContext, {
			apiKey: token,
			sessionId,
			transport: "websocket-cached",
		}).result();
		const secondContext = normalizeContext({
			messages: [...firstContext.messages, first, { role: "user", content: "Now finish", timestamp: 2 }],
		});
		const eventTypes: string[] = [];
		const secondStream = streamOpenAICodexResponses(model, secondContext, {
			apiKey: token,
			sessionId,
			transport: "websocket-cached",
		});
		for await (const event of secondStream) {
			eventTypes.push(event.type);
		}
		const second = await secondStream.result();

		expect(second.stopReason).toBe("stop");
		expect(second.content.find((content) => content.type === "text")?.text).toBe(
			recoveryTransport === "sse" ? "Hello" : "Recovered",
		);
		expect(eventTypes.filter((type) => type === "start")).toHaveLength(1);
		expect(eventTypes).not.toContain("error");
		expect(connections).toBe(2);
		expect(sentBodies).toHaveLength(3);
		expect(sentBodies.map((body) => body.connectionId)).toEqual([1, 1, 2]);
		expect(sentBodies[1].previous_response_id).toBe("resp_1");
		expect(sentBodies[1].input).toEqual([{ role: "user", content: [{ type: "input_text", text: "Now finish" }] }]);
		expect(sentBodies[2].previous_response_id).toBeUndefined();
		expect(sentBodies[2].input).toHaveLength(4);
		expect(sentBodies[2].input.at(-1)).toEqual({
			role: "user",
			content: [{ type: "input_text", text: "Now finish" }],
		});
		expect(fetchMock).toHaveBeenCalledTimes(recoveryTransport === "sse" ? 1 : 0);
		expect(getOpenAICodexWebSocketDebugStats(sessionId)).toMatchObject({
			requests: 3,
			connectionsCreated: 2,
			connectionsReused: 1,
			fullContextRequests: 2,
			deltaRequests: 1,
			websocketFailures: recoveryTransport === "sse" ? 1 : 0,
			sseFallbacks: recoveryTransport === "sse" ? 1 : 0,
		});
	});

	it.each([
		["retry-after-ms", () => ({ "content-type": "application/json", "retry-after-ms": "1500" }), 1500],
		["retry-after seconds", () => ({ "content-type": "application/json", "retry-after": "60" }), 60_000],
		[
			"retry-after HTTP date",
			() => ({ "content-type": "application/json", "retry-after": new Date(Date.now() + 45_000).toUTCString() }),
			45_000,
		],
	] as const)("uses %s for SSE retries", async (_name, makeHeaders, expectedDelay) => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-05-13T00:00:00Z"));
		const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
		const token = mockToken();
		const encoder = new TextEncoder();
		const sse = buildSSEPayload({ status: "completed" });
		let codexRequests = 0;

		const fetchMock = vi.fn(async (input: string | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url !== "https://chatgpt.com/backend-api/codex/responses") {
				throw new Error(`Unexpected URL: ${url}`);
			}

			codexRequests++;
			if (codexRequests === 1) {
				return new Response(JSON.stringify({ error: { code: "rate_limit_exceeded", message: "rate limited" } }), {
					status: 429,
					headers: makeHeaders(),
				});
			}

			return new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(encoder.encode(sse));
						controller.close();
					},
				}),
				{ status: 200, headers: { "content-type": "text/event-stream" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const model: Model<"openai-codex-responses"> = {
			id: "gpt-5.1-codex",
			name: "GPT-5.1 Codex",
			api: "openai-codex-responses",
			provider: "openai-codex",
			baseUrl: "https://chatgpt.com/backend-api",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 400000,
			maxTokens: 128000,
		};
		const context = normalizeContext({
			systemPrompt: "You are a helpful assistant.",
			messages: [{ role: "user", content: "Say hello", timestamp: Date.now() }],
		});

		const resultPromise = streamOpenAICodexResponses(model, context, {
			apiKey: token,
			transport: "sse",
			maxRetries: 1,
		}).result();
		await vi.advanceTimersByTimeAsync(0);
		expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), expectedDelay);

		await vi.advanceTimersToNextTimerAsync();
		const result = await resultPromise;
		expect(result.content.find((content) => content.type === "text")?.text).toBe("Hello");
		expect(codexRequests).toBe(2);
	});

	it.each([429, 503])("fails immediately when a %i retry delay exceeds the limit", async (status) => {
		const token = mockToken();
		const fetchMock = vi.fn(
			async () =>
				new Response(JSON.stringify({ error: { code: "temporarily_unavailable", message: "retry later" } }), {
					status,
					headers: { "content-type": "application/json", "retry-after": "2" },
				}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const model: Model<"openai-codex-responses"> = {
			id: "gpt-5.1-codex",
			name: "GPT-5.1 Codex",
			api: "openai-codex-responses",
			provider: "openai-codex",
			baseUrl: "https://chatgpt.com/backend-api",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 400000,
			maxTokens: 128000,
		};
		const context = normalizeContext({
			systemPrompt: "You are a helpful assistant.",
			messages: [{ role: "user", content: "Say hello", timestamp: Date.now() }],
		});

		const result = await streamOpenAICodexResponses(model, context, {
			apiKey: token,
			transport: "sse",
			maxRetries: 3,
			maxRetryDelayMs: 1000,
		}).result();

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("Server requested 2s retry delay (max: 1s)");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("zstd-compresses SSE request bodies", async () => {
		const token = mockToken();
		const encoder = new TextEncoder();
		const sse = buildSSEPayload({ status: "completed" });

		let capturedEncoding: string | null = null;
		let capturedBody: Uint8Array | string | undefined;

		const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url !== "https://chatgpt.com/backend-api/codex/responses") {
				throw new Error(`Unexpected URL: ${url}`);
			}
			const headers = init?.headers instanceof Headers ? init.headers : undefined;
			capturedEncoding = headers?.get("content-encoding") ?? null;
			capturedBody = init?.body as Uint8Array | string | undefined;
			return new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(encoder.encode(sse));
						controller.close();
					},
				}),
				{ status: 200, headers: { "content-type": "text/event-stream" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const model: Model<"openai-codex-responses"> = {
			id: "gpt-5.1-codex",
			name: "GPT-5.1 Codex",
			api: "openai-codex-responses",
			provider: "openai-codex",
			baseUrl: "https://chatgpt.com/backend-api",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 400000,
			maxTokens: 128000,
		};

		const largeText = "compress me ".repeat(400);
		await streamOpenAICodexResponses(
			model,
			normalizeContext({
				systemPrompt: "You are a helpful assistant.",
				messages: [{ role: "user", content: largeText, timestamp: 1 }],
			}),
			{ apiKey: token, transport: "sse" },
		).result();

		expect(capturedEncoding).toBe("zstd");
		expect(capturedBody).toBeInstanceOf(Uint8Array);
		const decoded = JSON.parse(Buffer.from(zstdDecompressSync(capturedBody as Uint8Array)).toString("utf8")) as {
			input: Array<{ content: Array<{ text: string }> }>;
		};
		expect(decoded.input[1].content[0].text).toBe(largeText);

		capturedEncoding = null;
		capturedBody = undefined;
		await streamOpenAICodexResponses(
			model,
			normalizeContext({
				systemPrompt: "You are a helpful assistant.",
				messages: [{ role: "user", content: "hi", timestamp: 1 }],
			}),
			{ apiKey: token, transport: "sse" },
		).result();

		expect(capturedEncoding).toBe("zstd");
		expect(capturedBody).toBeInstanceOf(Uint8Array);
	});

	it("uses exponential backoff across repeated SSE retries without retry headers", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-05-13T00:00:00Z"));
		const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
		const token = mockToken();
		const encoder = new TextEncoder();
		const sse = buildSSEPayload({ status: "completed" });
		let codexRequests = 0;

		const fetchMock = vi.fn(async (input: string | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url !== "https://chatgpt.com/backend-api/codex/responses") {
				throw new Error(`Unexpected URL: ${url}`);
			}

			codexRequests++;
			if (codexRequests <= 3) {
				return new Response(JSON.stringify({ error: { code: "rate_limit_exceeded", message: "rate limited" } }), {
					status: 429,
					headers: { "content-type": "application/json" },
				});
			}

			return new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(encoder.encode(sse));
						controller.close();
					},
				}),
				{ status: 200, headers: { "content-type": "text/event-stream" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const model: Model<"openai-codex-responses"> = {
			id: "gpt-5.1-codex",
			name: "GPT-5.1 Codex",
			api: "openai-codex-responses",
			provider: "openai-codex",
			baseUrl: "https://chatgpt.com/backend-api",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 400000,
			maxTokens: 128000,
		};
		const context = normalizeContext({
			systemPrompt: "You are a helpful assistant.",
			messages: [{ role: "user", content: "Say hello", timestamp: Date.now() }],
		});

		const retryTimeoutDelays = () =>
			setTimeoutSpy.mock.calls
				.map((call) => call[1])
				.filter((delay): delay is number => delay === 1000 || delay === 2000 || delay === 4000);

		const resultPromise = streamOpenAICodexResponses(model, context, {
			apiKey: token,
			transport: "sse",
			maxRetries: 3,
		}).result();
		await vi.advanceTimersByTimeAsync(0);
		expect(retryTimeoutDelays()).toEqual([1000]);

		await vi.advanceTimersToNextTimerAsync();
		expect(retryTimeoutDelays()).toEqual([1000, 2000]);

		await vi.advanceTimersToNextTimerAsync();
		expect(retryTimeoutDelays()).toEqual([1000, 2000, 4000]);

		await vi.advanceTimersToNextTimerAsync();
		const result = await resultPromise;
		expect(result.content.find((content) => content.type === "text")?.text).toBe("Hello");
		expect(codexRequests).toBe(4);
	});

	it("extracts chatgpt-account-id from base64url JWT payloads containing - and _ across padding variants", async () => {
		const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
		const model = buildCodexModel("gpt-5.1-codex");
		const context = normalizeContext({
			systemPrompt: "You are a helpful assistant.",
			messages: [{ role: "user", content: "Say hello", timestamp: Date.now() }],
		});

		const seenPadLengths = new Set<number>();
		for (const accountId of ["acc_base64url_1", "acc_base64url_12", "acc_base64url_123"]) {
			const unpaddedPayload = Buffer.from(
				JSON.stringify({
					name: "José xx>xx?",
					"https://api.openai.com/auth": { chatgpt_account_id: accountId },
				}),
				"utf8",
			).toString("base64url");
			expect(unpaddedPayload).toContain("-");
			expect(unpaddedPayload).toContain("_");
			expect(unpaddedPayload).not.toContain("=");

			const padLen = (4 - (unpaddedPayload.length % 4)) % 4;
			seenPadLengths.add(padLen);
			const paddedPayload = `${unpaddedPayload}${"=".repeat(padLen)}`;

			for (const payloadSegment of padLen === 0 ? [unpaddedPayload] : [unpaddedPayload, paddedPayload]) {
				const seenAccountIds: Array<string | null> = [];
				const encoder = new TextEncoder();
				vi.stubGlobal(
					"fetch",
					vi.fn(async (_input: string | URL, init?: RequestInit) => {
						const headers = new Headers(init?.headers);
						seenAccountIds.push(headers.get("chatgpt-account-id"));
						return new Response(
							new ReadableStream<Uint8Array>({
								start(controller) {
									controller.enqueue(encoder.encode(buildSSEPayload({ status: "completed" })));
									controller.close();
								},
							}),
							{ status: 200, headers: { "content-type": "text/event-stream" } },
						);
					}),
				);

				const result = await streamOpenAICodexResponses(model, context, {
					apiKey: `${header}.${payloadSegment}.sig`,
					transport: "sse",
				}).result();
				expect(result.stopReason).toBe("stop");
				expect(seenAccountIds).toEqual([accountId]);
			}
		}
		expect(seenPadLengths).toEqual(new Set([0, 1, 2]));

		// Invalid misaligned padding must still fail account extraction (needs ==, given only =).
		const needsTwoPads = Buffer.from(
			JSON.stringify({
				name: "José xx>xx?",
				"https://api.openai.com/auth": { chatgpt_account_id: "acc_base64url_12" },
			}),
			"utf8",
		).toString("base64url");
		const misalignedPad = needsTwoPads.length % 4 === 2 ? `${needsTwoPads}=` : `${needsTwoPads}==`;
		const badResult = await streamOpenAICodexResponses(model, context, {
			apiKey: `${header}.${misalignedPad}.sig`,
			transport: "sse",
		}).result();
		expect(badResult.stopReason).toBe("error");
		expect(badResult.errorMessage).toContain("Failed to extract accountId from token");
	});
});
