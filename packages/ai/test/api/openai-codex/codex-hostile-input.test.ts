// openai-codex: hostile or slow input (event headers, oversized SSE events, huge Retry-After, out-of-order WebSocket
// frames), a throwing handshake callback and session cleanup. Each test fails without the fix it names (report 06c).

import { describe, expect, it, vi } from "vitest";
import {
	getOpenAICodexWebSocketDebugStats,
	stream as streamOpenAICodexResponses,
} from "../../../src/api/openai-codex/openai-codex-responses.ts";
import { cleanupSessionResources } from "../../../src/session-resources.ts";
import type { AssistantMessage } from "../../../src/types/messages.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";
import { buildCodexModel, buildSSEPayload, mockToken } from "./openai-codex-stream/openai-codex-stream-test-support.ts";

const model = buildCodexModel("gpt-5.1-codex");
const context = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] });

function textOf(message: AssistantMessage): string {
	return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

function codexTextEvents(): Record<string, unknown>[] {
	return [
		{
			type: "response.output_item.added",
			item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] },
		},
		{ type: "response.content_part.added", part: { type: "output_text", text: "" } },
		{ type: "response.output_text.delta", delta: "Hello" },
		{
			type: "response.output_item.done",
			item: {
				type: "message",
				id: "msg_1",
				role: "assistant",
				status: "completed",
				content: [{ type: "output_text", text: "Hello" }],
			},
		},
		{
			type: "response.completed",
			response: {
				id: "resp_1",
				status: "completed",
				usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8, input_tokens_details: { cached_tokens: 0 } },
			},
		},
	];
}

class MockSocket {
	readyState = 1;
	readonly closeCalls: Array<{ code?: number | undefined; reason?: string | undefined }> = [];
	private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
	private readonly onSend: (socket: MockSocket) => void;

	constructor(openEvent: unknown, onSend: (socket: MockSocket) => void) {
		this.onSend = onSend;
		queueMicrotask(() => this.dispatch("open", openEvent));
	}

	addEventListener(type: string, listener: (event: unknown) => void): void {
		const set = this.listeners.get(type) ?? new Set();
		set.add(listener);
		this.listeners.set(type, set);
	}

	removeEventListener(type: string, listener: (event: unknown) => void): void {
		this.listeners.get(type)?.delete(listener);
	}

	send(): void {
		this.onSend(this);
	}

	close(code?: number, reason?: string): void {
		this.readyState = 3;
		this.closeCalls.push({ code, reason });
	}

	dispatch(type: string, event: unknown): void {
		for (const listener of this.listeners.get(type) ?? []) listener(event);
	}
}

/** Replaces the global WebSocket; `onSend` decides what the server answers to the request frame. */
function installMockWebSocket(options: { openEvent?: unknown; onSend: (socket: MockSocket) => void }): MockSocket[] {
	const sockets: MockSocket[] = [];
	class InstalledSocket extends MockSocket {
		constructor() {
			super(options.openEvent ?? {}, options.onSend);
			sockets.push(this);
		}
	}
	vi.stubGlobal("WebSocket", InstalledSocket);
	return sockets;
}

function sendAsPlainFrames(socket: MockSocket): void {
	queueMicrotask(() => {
		for (const event of codexTextEvents()) socket.dispatch("message", { data: JSON.stringify(event) });
	});
}

function sseResponse(body: string): Response {
	return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("openai-codex hostile input", () => {
	// U06-F2C-002: a header value Headers rejects (non-Latin-1 text) used to throw a TypeError out of the event mapper.
	it("keeps the Codex error message when an error event carries a header value Headers rejects", async () => {
		const errorEvent = {
			type: "error",
			message: "boom",
			headers: { "x-bad": "日本語", "retry-after": "3" },
		};
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => sseResponse(`data: ${JSON.stringify(errorEvent)}\n\n`)),
		);

		const result = await streamOpenAICodexResponses(model, context, {
			apiKey: mockToken(),
			transport: "sse",
		}).result();

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("boom");
	});

	// U06-F2C-003: an event that never reaches its blank-line terminator used to grow the buffer without limit.
	it("fails an SSE event that stays larger than the cap without a terminator, and stops reading", async () => {
		const chunk = new Uint8Array(4 * 1024 * 1024).fill(97);
		const maxPulls = 12;
		let pulls = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				const body = new ReadableStream<Uint8Array>({
					pull(controller) {
						pulls += 1;
						if (pulls > maxPulls) controller.close();
						else controller.enqueue(chunk);
					},
				});
				return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
			}),
		);

		const result = await streamOpenAICodexResponses(model, context, {
			apiKey: mockToken(),
			transport: "sse",
		}).result();

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("without a terminator");
		expect(pulls).toBeLessThan(maxPulls);
	});

	// U06-F2C-004: setTimeout fires after 1 ms for a delay above 2^31-1, so a huge Retry-After did not wait at all.
	it("clamps a huge Retry-After to the largest timer delay", async () => {
		const realSetTimeout = globalThis.setTimeout;
		const longDelays: number[] = [];
		const controller = new AbortController();
		vi.spyOn(globalThis, "setTimeout").mockImplementation((handler, delay) => {
			if (typeof delay === "number" && delay >= 1e9) {
				longDelays.push(delay);
				queueMicrotask(() => controller.abort());
				return realSetTimeout(() => {}, 0);
			}
			return realSetTimeout(handler, delay);
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("slow down", { status: 429, headers: { "retry-after": "4000000" } })),
		);

		const result = await streamOpenAICodexResponses(model, context, {
			apiKey: mockToken(),
			transport: "sse",
			maxRetries: 1,
			maxRetryDelayMs: 0,
			signal: controller.signal,
		}).result();

		expect(result.stopReason).toBe("aborted");
		expect(longDelays).toHaveLength(1);
		expect(longDelays[0]).toBeLessThanOrEqual(2 ** 31 - 1);
	});

	// U06-F2C-005: Blob frames decode asynchronously; a frame that decodes faster used to overtake the ones before it.
	it("delivers WebSocket frames in the order the socket fired them, whatever their decode time", async () => {
		installMockWebSocket({
			onSend: (socket) => {
				const events = codexTextEvents();
				for (const [index, event] of events.entries()) {
					const bytes = new TextEncoder().encode(JSON.stringify(event));
					const decodeDelayMs = (events.length - 1 - index) * 10;
					socket.dispatch("message", {
						data: {
							arrayBuffer: () =>
								new Promise<ArrayBuffer>((resolve) => setTimeout(() => resolve(bytes.buffer), decodeDelayMs)),
						},
					});
				}
				socket.dispatch("close", { code: 1006 });
			},
		});

		const result = await streamOpenAICodexResponses(model, context, {
			apiKey: mockToken(),
			transport: "websocket",
			sessionId: "s_order",
		}).result();

		expect(result.stopReason).toBe("stop");
		expect(textOf(result)).toBe("Hello");
	});

	// U06-F2C-001: a throwing handshake callback used to leave the pooled socket busy and open.
	it("closes the socket when the handshake onResponse callback throws", async () => {
		const sockets = installMockWebSocket({
			openEvent: { headers: { "x-codex-turn-state": "turn-1" } },
			onSend: sendAsPlainFrames,
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => sseResponse(buildSSEPayload({ status: "completed" }))),
		);

		const result = await streamOpenAICodexResponses(model, context, {
			apiKey: mockToken(),
			transport: "websocket",
			sessionId: "s_leak",
			onResponse: (response) => {
				if (response.status === 101) throw new Error("callback boom");
			},
		}).result();

		expect(sockets).toHaveLength(1);
		expect(sockets[0]?.closeCalls.length).toBeGreaterThan(0);
		expect(result.stopReason).toBe("stop");
	});

	// U06-F2C-007: the session cleanup closed the pooled sockets but left the debug counters and cooldown behind.
	it("drops the WebSocket debug stats when the session resources are cleaned up", async () => {
		installMockWebSocket({ onSend: sendAsPlainFrames });

		const result = await streamOpenAICodexResponses(model, context, {
			apiKey: mockToken(),
			transport: "websocket",
			sessionId: "s_cleanup",
		}).result();
		expect(result.stopReason).toBe("stop");
		expect(getOpenAICodexWebSocketDebugStats("s_cleanup")?.requests).toBe(1);

		cleanupSessionResources("s_cleanup");

		expect(getOpenAICodexWebSocketDebugStats("s_cleanup")).toBeUndefined();
	});
});
