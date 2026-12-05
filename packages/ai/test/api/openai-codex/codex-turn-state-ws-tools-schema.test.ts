import { zstdDecompressSync } from "node:zlib";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { streamSimple as streamSimpleOpenAICompletions } from "../../../src/api/openai/openai-completions.ts";
import { streamSimple as streamSimpleOpenAIResponses } from "../../../src/api/openai/openai-responses.ts";
import {
	type CodexRateLimitHeaders,
	closeOpenAICodexWebSocketSessions,
	getOpenAICodexWebSocketDebugStats,
	prewarmOpenAICodexSession,
	resetOpenAICodexWebSocketDebugStats,
	stream as streamOpenAICodexResponses,
	streamSimple as streamSimpleOpenAICodexResponses,
} from "../../../src/api/openai-codex/openai-codex-responses.ts";
import { prewarmOpenAICodexSession as rootPrewarmExport } from "../../../src/index.ts";
import type { Model } from "../../../src/types/model-types.ts";
import type { Tool } from "../../../src/types/tools-and-context.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";

const originalOffline = process.env.NYCODE_OFFLINE;

afterEach(() => {
	vi.unstubAllGlobals();
	if (originalOffline === undefined) {
		delete process.env.NYCODE_OFFLINE;
	} else {
		process.env.NYCODE_OFFLINE = originalOffline;
	}
	closeOpenAICodexWebSocketSessions();
	resetOpenAICodexWebSocketDebugStats();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function makeJwt(accountId: string, nonce = "n1"): string {
	const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" }), "utf8").toString("base64url");
	const payload = Buffer.from(
		JSON.stringify({
			jti: nonce,
			"https://api.openai.com/auth": { chatgpt_account_id: accountId },
		}),
		"utf8",
	).toString("base64url");
	return `${header}.${payload}.sig`;
}

function decodeRawRequestJson(body: RequestInit["body"] | undefined): string {
	if (typeof body === "string") return body;
	if (body instanceof Uint8Array) {
		return Buffer.from(zstdDecompressSync(body)).toString("utf8");
	}
	throw new Error("Unexpected request body type");
}

function buildCodexModel(id = "gpt-5.1-codex"): Model<"openai-codex-responses"> {
	return {
		id,
		name: id,
		api: "openai-codex-responses",
		provider: "openai-codex",
		baseUrl: "https://chatgpt.com/backend-api",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 400000,
		maxTokens: 128000,
	};
}

function makeCompletedSSEBody(responseId = "resp_ok", text = "done"): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	const payload = [
		`data: ${JSON.stringify({
			type: "response.output_item.added",
			output_index: 0,
			item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] },
		})}`,
		`data: ${JSON.stringify({
			type: "response.content_part.added",
			output_index: 0,
			content_index: 0,
			part: { type: "output_text", text: "" },
		})}`,
		`data: ${JSON.stringify({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text })}`,
		`data: ${JSON.stringify({
			type: "response.output_item.done",
			output_index: 0,
			item: {
				type: "message",
				id: "msg_1",
				role: "assistant",
				status: "completed",
				content: [{ type: "output_text", text }],
			},
		})}`,
		`data: ${JSON.stringify({
			type: "response.completed",
			response: {
				id: responseId,
				status: "completed",
				usage: {
					input_tokens: 4,
					output_tokens: 2,
					total_tokens: 6,
					input_tokens_details: { cached_tokens: 0 },
				},
			},
		})}`,
		"",
	].join("\n\n");
	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(payload));
			controller.close();
		},
	});
}

describe("Achado 03: x-codex-turn-state sticky header and routing-first JSON key ordering", () => {
	it("captures x-codex-turn-state within a turn for retries/fallbacks, clears it on 401 auth rotation, and never leaks across turns", async () => {
		const model = buildCodexModel();
		const context = normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] });
		const seenTurnStates: Array<string | null> = [];
		let callCount = 0;

		vi.stubGlobal(
			"fetch",
			vi.fn(async (_url: string | URL, init?: RequestInit) => {
				callCount += 1;
				const reqHeaders = new Headers(init?.headers);
				seenTurnStates.push(reqHeaders.get("x-codex-turn-state"));

				if (callCount === 1) {
					return new Response("overloaded", {
						status: 503,
						headers: {
							"x-codex-turn-state": "ts_turn_1_sticky",
							"retry-after-ms": "1",
						},
					});
				}
				return new Response(makeCompletedSSEBody(`resp_${callCount}`), {
					status: 200,
					headers: {
						"content-type": "text/event-stream",
						"x-codex-turn-state": "ts_turn_1_final",
					},
				});
			}),
		);

		// Turn 1: call 1 has no turn-state, receives ts_turn_1_sticky on 503, replays it on retry call 2
		const turn1 = await streamOpenAICodexResponses(model, context, {
			apiKey: makeJwt("acct_1"),
			transport: "sse",
			maxRetries: 1,
		}).result();
		expect(turn1.stopReason).toBe("stop");
		expect(seenTurnStates).toEqual([null, "ts_turn_1_sticky"]);

		// Turn 2 (separate stream call): MUST NOT carry over ts_turn_1_final from Turn 1
		const turn2 = await streamOpenAICodexResponses(model, context, {
			apiKey: makeJwt("acct_1"),
			transport: "sse",
		}).result();
		expect(turn2.stopReason).toBe("stop");
		expect(seenTurnStates[2]).toBeNull();

		// Turn 3: 401 auth rotation clears turn-state before retrying with new token
		const authRotationStates: Array<{ auth: string | null; turnState: string | null }> = [];
		let authAttempt = 0;
		const tokenOld = makeJwt("acct_1", "old");
		const tokenNew = makeJwt("acct_2", "new");
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_url: string | URL, init?: RequestInit) => {
				authAttempt += 1;
				const h = new Headers(init?.headers);
				authRotationStates.push({
					auth: h.get("authorization"),
					turnState: h.get("x-codex-turn-state"),
				});
				if (authAttempt === 1) {
					return new Response("unauthorized", {
						status: 401,
						headers: { "x-codex-turn-state": "ts_stale_auth" },
					});
				}
				return new Response(makeCompletedSSEBody("resp_after_401"), {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}),
		);

		const turn3 = await streamOpenAICodexResponses(model, context, {
			apiKey: tokenOld,
			transport: "sse",
			onUnauthorized: async () => ({ apiKey: tokenNew }),
		}).result();
		expect(turn3.stopReason).toBe("stop");
		expect(authRotationStates).toEqual([
			{ auth: `Bearer ${tokenOld}`, turnState: null },
			{ auth: `Bearer ${tokenNew}`, turnState: null },
		]);
	});

	it("places model, stream, and service_tier at the very front of serialized JSON before tools and input", async () => {
		const model = buildCodexModel();
		let rawCodexJson = "";
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_url: string | URL, init?: RequestInit) => {
				rawCodexJson = decodeRawRequestJson(init?.body);
				return new Response(makeCompletedSSEBody(), {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}),
		);

		const dummyTool: Tool = {
			name: "echo",
			description: "Echo text",
			parameters: Type.Object({ text: Type.String() }),
		};

		await streamOpenAICodexResponses(
			model,
			normalizeContext({
				systemPrompt: "sys",
				messages: [{ role: "user", content: "order check", timestamp: 1 }],
				tools: [dummyTool],
			}),
			{
				apiKey: makeJwt("acct_order"),
				transport: "sse",
				serviceTier: "priority",
			},
		).result();

		expect(rawCodexJson.startsWith('{"model":"gpt-5.1-codex","stream":true,"service_tier":"priority"')).toBe(true);
		const modelIdx = rawCodexJson.indexOf('"model":');
		const streamIdx = rawCodexJson.indexOf('"stream":');
		const tierIdx = rawCodexJson.indexOf('"service_tier":');
		const toolsIdx = rawCodexJson.indexOf('"tools":');
		const inputIdx = rawCodexJson.indexOf('"input":');
		expect(modelIdx).toBe(1);
		expect(streamIdx).toBeGreaterThan(modelIdx);
		expect(tierIdx).toBeGreaterThan(streamIdx);
		expect(toolsIdx).toBeGreaterThan(tierIdx);
		expect(inputIdx).toBeGreaterThan(tierIdx);
	});
});

describe("Achado 30 & Achado 21: WebSocket pool auth keying, non-permanent 1009/transient fallback, dispatcher/rate-limits, and prewarm", () => {
	it("falls back per-request on 1009 or oversized payload without poisoning the session, and recovers after short transient cooldown", async () => {
		vi.useFakeTimers();
		const model = buildCodexModel();
		const token = makeJwt("acct_ws");
		let wsConnections = 0;
		let failMode: "1009" | "transient" | "ok" = "1009";
		let sseCalls = 0;

		class MockWebSocket {
			readyState = 1;
			private listeners = new Map<string, Set<(event: unknown) => void>>();

			constructor() {
				wsConnections += 1;
				queueMicrotask(() => {
					if (failMode === "transient") {
						this.readyState = 3;
						this.dispatch("error", {
							message: "upstream connect error",
							status: 503,
							headers: { "retry-after": "2" },
						});
						return;
					}
					this.dispatch("open", {});
				});
			}

			addEventListener(type: string, listener: (event: unknown) => void): void {
				let set = this.listeners.get(type);
				if (!set) {
					set = new Set();
					this.listeners.set(type, set);
				}
				set.add(listener);
			}

			removeEventListener(type: string, listener: (event: unknown) => void): void {
				this.listeners.get(type)?.delete(listener);
			}

			send(): void {
				queueMicrotask(() => {
					if (failMode === "1009") {
						this.readyState = 3;
						this.dispatch("close", { code: 1009, reason: "Message too big", wasClean: false });
						return;
					}
					this.dispatch("message", {
						data: JSON.stringify({
							type: "codex.rate_limits",
							rate_limits: {
								plan_type: "pro",
								primary: { used_percent: 42.5, window_minutes: 300, resets_at: 1700000000 },
								secondary: { used_percent: 12, window_minutes: 10080, resets_at: 1700500000 },
							},
						}),
					});
					this.dispatch("message", {
						data: JSON.stringify({
							type: "response.completed",
							response: {
								id: `resp_ws_${wsConnections}`,
								status: "completed",
								usage: { input_tokens: 2, output_tokens: 2, total_tokens: 4 },
							},
						}),
					});
				});
			}

			close(): void {
				this.readyState = 3;
			}

			private dispatch(type: string, event: unknown): void {
				for (const listener of this.listeners.get(type) ?? []) {
					listener(event);
				}
			}
		}

		vi.stubGlobal("WebSocket", MockWebSocket);
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				sseCalls += 1;
				return new Response(makeCompletedSSEBody(`resp_sse_${sseCalls}`), {
					status: 200,
					headers: {
						"content-type": "text/event-stream",
						"x-codex-primary-used-percent": "55",
						"x-codex-secondary-used-percent": "15",
						"x-codex-plan-type": "plus",
					},
				});
			}),
		);

		const context = normalizeContext({ messages: [{ role: "user", content: "turn", timestamp: 1 }] });
		const observedRateLimits: CodexRateLimitHeaders[] = [];

		// 1. 1009 close code falls back to SSE for THIS request only; session is NOT poisoned
		const res1009 = await streamOpenAICodexResponses(model, context, {
			apiKey: token,
			sessionId: "sess_resilience",
			onCodexRateLimits: (rl) => {
				observedRateLimits.push(rl);
			},
		}).result();
		expect(res1009.stopReason).toBe("stop");
		expect(sseCalls).toBe(1);
		expect(observedRateLimits[0]?.primaryUsedPercent).toBe(55);
		expect(getOpenAICodexWebSocketDebugStats("sess_resilience")?.websocketFallbackActive).toBe(false);

		// 2. Next normal request immediately uses WebSocket (and forwards WS codex.rate_limits!)
		failMode = "ok";
		const resWsOk = await streamOpenAICodexResponses(model, context, {
			apiKey: token,
			sessionId: "sess_resilience",
			onCodexRateLimits: (rl) => {
				observedRateLimits.push(rl);
			},
		}).result();
		expect(resWsOk.stopReason).toBe("stop");
		expect(sseCalls).toBe(1);
		expect(observedRateLimits[1]).toMatchObject({
			planType: "pro",
			primaryUsedPercent: 42.5,
			secondaryUsedPercent: 12,
		});

		// 3. Oversized payload (> maxWebSocketPayloadBytes) uses SSE for that turn without poisoning WS
		const resOversize = await streamOpenAICodexResponses(model, context, {
			apiKey: token,
			sessionId: "sess_resilience",
			maxWebSocketPayloadBytes: 10,
		}).result();
		expect(resOversize.stopReason).toBe("stop");
		expect(sseCalls).toBe(2);
		expect(getOpenAICodexWebSocketDebugStats("sess_resilience")?.websocketFallbackActive).toBe(false);

		// 4. Transient WS connect failure sets short 5s cooldown, then recovers after 5s
		closeOpenAICodexWebSocketSessions();
		failMode = "transient";
		await streamOpenAICodexResponses(model, context, {
			apiKey: token,
			sessionId: "sess_cooldown",
		}).result();
		expect(sseCalls).toBe(3);
		expect(getOpenAICodexWebSocketDebugStats("sess_cooldown")?.websocketFallbackActive).toBe(true);

		// Advance past 5_000ms transient cooldown -> WebSocket is tried again and succeeds
		await vi.advanceTimersByTimeAsync(5_100);
		failMode = "ok";
		const wsBeforeRecovery = wsConnections;
		await streamOpenAICodexResponses(model, context, {
			apiKey: token,
			sessionId: "sess_cooldown",
		}).result();
		expect(wsConnections).toBe(wsBeforeRecovery + 1);
		expect(getOpenAICodexWebSocketDebugStats("sess_cooldown")?.websocketFallbackActive).toBe(false);
	});

	it("prewarms WebSocket with 0 tokens when online, reuses socket on first turn, keys pool by authRevision, and no-ops when NYCODE_OFFLINE=1", async () => {
		expect(rootPrewarmExport).toBe(prewarmOpenAICodexSession);

		const customDispatcher = { kind: "custom-undici-dispatcher" };
		const wsInitCalls: Array<{ url: string; init: unknown }> = [];
		const sentFrames: string[] = [];

		class PrewarmMockWebSocket {
			readyState = 1;
			private listeners = new Map<string, Set<(event: unknown) => void>>();

			constructor(url: string, init?: unknown) {
				wsInitCalls.push({ url, init });
				queueMicrotask(() => this.dispatch("open", {}));
			}

			addEventListener(type: string, listener: (event: unknown) => void): void {
				let set = this.listeners.get(type);
				if (!set) {
					set = new Set();
					this.listeners.set(type, set);
				}
				set.add(listener);
			}

			removeEventListener(type: string, listener: (event: unknown) => void): void {
				this.listeners.get(type)?.delete(listener);
			}

			send(data: string): void {
				sentFrames.push(data);
				queueMicrotask(() => {
					this.dispatch("message", {
						data: JSON.stringify({
							type: "response.completed",
							response: {
								id: "resp_reused_1",
								status: "completed",
								usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
							},
						}),
					});
				});
			}

			close(): void {
				this.readyState = 3;
			}

			private dispatch(type: string, event: unknown): void {
				for (const listener of this.listeners.get(type) ?? []) {
					listener(event);
				}
			}
		}

		vi.stubGlobal("WebSocket", PrewarmMockWebSocket);

		const tokenRev1 = makeJwt("acct_prewarm", "rev1");
		const tokenRev2 = makeJwt("acct_prewarm", "rev2");

		// Strict no-op when NYCODE_OFFLINE=1
		process.env.NYCODE_OFFLINE = "1";
		expect(
			await prewarmOpenAICodexSession({
				apiKey: tokenRev1,
				sessionId: "sess_prewarm",
			}),
		).toBe(false);
		expect(wsInitCalls).toHaveLength(0);

		// Online prewarm opens handshake with 0 frames sent and forwards custom dispatcher
		process.env.NYCODE_OFFLINE = "0";
		expect(
			await prewarmOpenAICodexSession({
				apiKey: tokenRev1,
				sessionId: "sess_prewarm",
				dispatcher: customDispatcher,
			}),
		).toBe(true);
		expect(wsInitCalls).toHaveLength(1);
		expect(sentFrames).toHaveLength(0);
		expect((wsInitCalls[0]?.init as { dispatcher?: unknown })?.dispatcher).toBe(customDispatcher);

		// First stream turn reuses the prewarmed socket!
		const model = buildCodexModel();
		const turn1 = await streamOpenAICodexResponses(
			model,
			normalizeContext({ messages: [{ role: "user", content: "first turn", timestamp: 1 }] }),
			{ apiKey: tokenRev1, sessionId: "sess_prewarm" },
		).result();
		expect(turn1.stopReason).toBe("stop");
		expect(wsInitCalls).toHaveLength(1);
		expect(getOpenAICodexWebSocketDebugStats("sess_prewarm")).toMatchObject({
			connectionsCreated: 0,
			connectionsReused: 1,
		});

		// Rotating token (same accountId, new authRevision) evicts old socket and opens a new one
		const turn2 = await streamOpenAICodexResponses(
			model,
			normalizeContext({ messages: [{ role: "user", content: "rotated token turn", timestamp: 2 }] }),
			{ apiKey: tokenRev2, sessionId: "sess_prewarm" },
		).result();
		expect(turn2.stopReason).toBe("stop");
		expect(wsInitCalls).toHaveLength(2);
	});
});

describe("Achado 07 & Achado 12: Custom Lark Freeform Tool (apply_patch) and Output Schema", () => {
	it("serializes Tool.customFormat as type:'custom', parses streamed custom_tool_call into ToolCall{input}, and replays custom_tool_call_output", async () => {
		const model = buildCodexModel();
		const larkPatchTool: Tool = {
			name: "apply_patch",
			description: "Apply a freeform patch",
			parameters: Type.Object({ input: Type.String() }),
			customFormat: {
				type: "grammar",
				syntax: "lark",
				definition: 'start: "*** Begin Patch" /(.|\\n)+/ "*** End Patch"',
			},
		};

		const rawPatchText = "*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n*** End Patch";
		const capturedBodies: Array<Record<string, unknown>> = [];
		const encoder = new TextEncoder();
		let requestNum = 0;

		vi.stubGlobal(
			"fetch",
			vi.fn(async (_url: string | URL, init?: RequestInit) => {
				requestNum += 1;
				capturedBodies.push(JSON.parse(decodeRawRequestJson(init?.body)) as Record<string, unknown>);

				if (requestNum === 1) {
					const sse = [
						`data: ${JSON.stringify({
							type: "response.output_item.added",
							output_index: 0,
							item: {
								type: "custom_tool_call",
								id: "ctc_item_1",
								call_id: "call_patch_1",
								name: "apply_patch",
								input: "",
							},
						})}`,
						`data: ${JSON.stringify({
							type: "response.custom_tool_call_input.delta",
							output_index: 0,
							item_id: "ctc_item_1",
							delta: rawPatchText.slice(0, 20),
						})}`,
						`data: ${JSON.stringify({
							type: "response.custom_tool_call_input.delta",
							output_index: 0,
							item_id: "ctc_item_1",
							delta: rawPatchText.slice(20),
						})}`,
						`data: ${JSON.stringify({
							type: "response.custom_tool_call_input.done",
							output_index: 0,
							item_id: "ctc_item_1",
							input: rawPatchText,
						})}`,
						`data: ${JSON.stringify({
							type: "response.output_item.done",
							output_index: 0,
							item: {
								type: "custom_tool_call",
								id: "ctc_item_1",
								call_id: "call_patch_1",
								name: "apply_patch",
								input: rawPatchText,
							},
						})}`,
						`data: ${JSON.stringify({
							type: "response.completed",
							response: {
								id: "resp_patch_1",
								status: "completed",
								usage: { input_tokens: 10, output_tokens: 8, total_tokens: 18 },
							},
						})}`,
						"",
					].join("\n\n");
					return new Response(
						new ReadableStream<Uint8Array>({
							start(c) {
								c.enqueue(encoder.encode(sse));
								c.close();
							},
						}),
						{ status: 200, headers: { "content-type": "text/event-stream" } },
					);
				}

				return new Response(makeCompletedSSEBody("resp_patch_2", "Patch applied"), {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}),
		);

		// Turn 1: model emits custom_tool_call
		const assistantTurn1 = await streamOpenAICodexResponses(
			model,
			normalizeContext({
				messages: [{ role: "user", content: "patch a.ts", timestamp: 1 }],
				tools: [larkPatchTool],
			}),
			{ apiKey: makeJwt("acct_lark"), transport: "sse" },
		).result();

		expect(capturedBodies[0]?.tools).toEqual([
			{
				type: "custom",
				name: "apply_patch",
				description: "Apply a freeform patch",
				format: {
					type: "grammar",
					syntax: "lark",
					definition: 'start: "*** Begin Patch" /(.|\\n)+/ "*** End Patch"',
				},
			},
		]);

		expect(assistantTurn1.stopReason).toBe("toolUse");
		const toolCallBlock = assistantTurn1.content.find((b) => b.type === "toolCall");
		expect(toolCallBlock).toMatchObject({
			type: "toolCall",
			name: "apply_patch",
			arguments: { input: rawPatchText },
		});

		// Turn 2: replay assistant custom_tool_call + toolResult -> serialized as custom_tool_call & custom_tool_call_output
		const assistantTurn2 = await streamOpenAICodexResponses(
			model,
			normalizeContext({
				messages: [
					{ role: "user", content: "patch a.ts", timestamp: 1 },
					assistantTurn1,
					{
						role: "toolResult",
						toolCallId: toolCallBlock!.id,
						toolName: "apply_patch",
						content: [{ type: "text", text: "Updated a.ts" }],
						isError: false,
						timestamp: 2,
					},
				],
				tools: [larkPatchTool],
			}),
			{ apiKey: makeJwt("acct_lark"), transport: "sse" },
		).result();

		expect(assistantTurn2.stopReason).toBe("stop");
		const turn2Input = capturedBodies[1]?.input as Array<Record<string, unknown>>;
		expect(turn2Input.some((item) => item.type === "custom_tool_call" && item.input === rawPatchText)).toBe(true);
		expect(turn2Input.some((item) => item.type === "custom_tool_call_output" && item.output === "Updated a.ts")).toBe(
			true,
		);
	});

	it("wires outputSchema to text.format in OpenAI/Codex Responses and response_format in OpenAI Completions", async () => {
		const schema: Record<string, unknown> = {
			type: "object",
			properties: {
				summary: { type: "string" },
				passed: { type: "boolean" },
			},
			required: ["summary", "passed"],
			additionalProperties: false,
		};

		// 1. Codex Responses via streamSimple
		let codexPayload: Record<string, unknown> | undefined;
		await streamSimpleOpenAICodexResponses(
			buildCodexModel(),
			normalizeContext({ messages: [{ role: "user", content: "json", timestamp: 1 }] }),
			{
				apiKey: makeJwt("acct_schema"),
				transport: "sse",
				outputSchema: schema,
				onPayload: (p) => {
					codexPayload = p as Record<string, unknown>;
					throw new Error("stop_after_payload");
				},
			},
		).result();
		expect(codexPayload?.text).toEqual({
			verbosity: "low",
			format: {
				type: "json_schema",
				name: "response",
				strict: true,
				schema,
			},
		});

		// 2. OpenAI Responses via streamSimple
		const responsesModel: Model<"openai-responses"> = {
			id: "gpt-5",
			name: "GPT-5",
			api: "openai-responses",
			provider: "openai",
			baseUrl: "https://api.openai.com/v1",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 400000,
			maxTokens: 128000,
		};
		let openAIResponsesPayload: Record<string, unknown> | undefined;
		await streamSimpleOpenAIResponses(
			responsesModel,
			normalizeContext({ messages: [{ role: "user", content: "json", timestamp: 1 }] }),
			{
				apiKey: "sk-test",
				outputSchema: schema,
				onPayload: (p) => {
					openAIResponsesPayload = p as Record<string, unknown>;
					throw new Error("stop_after_payload");
				},
			},
		).result();
		expect(openAIResponsesPayload?.text).toEqual({
			format: {
				type: "json_schema",
				name: "response",
				strict: true,
				schema,
			},
		});

		// 3. OpenAI Completions via streamSimple
		const completionsModel: Model<"openai-completions"> = {
			id: "gpt-4.1",
			name: "GPT-4.1",
			api: "openai-completions",
			provider: "openai",
			baseUrl: "https://api.openai.com/v1",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 16384,
		};
		let completionsPayload: Record<string, unknown> | undefined;
		await streamSimpleOpenAICompletions(
			completionsModel,
			normalizeContext({ messages: [{ role: "user", content: "json", timestamp: 1 }] }),
			{
				apiKey: "sk-test",
				outputSchema: schema,
				onPayload: (p) => {
					completionsPayload = p as Record<string, unknown>;
					throw new Error("stop_after_payload");
				},
			},
		).result();
		expect(completionsPayload?.response_format).toEqual({
			type: "json_schema",
			json_schema: {
				name: "response",
				strict: true,
				schema,
			},
		});
	});
});
