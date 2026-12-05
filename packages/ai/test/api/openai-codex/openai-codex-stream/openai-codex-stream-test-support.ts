// Tokens, request readers, SSE and websocket fakes (timers and mocks restored after each test) shared by the openai-codex streaming tests of this directory.

import { zstdDecompressSync } from "node:zlib";
import { afterEach, vi } from "vitest";
import {
	closeOpenAICodexWebSocketSessions,
	resetOpenAICodexWebSocketDebugStats,
} from "../../../../src/api/openai-codex/openai-codex-responses.ts";
import type { Model } from "../../../../src/types/model-types.ts";

const originalAgentDir = process.env.NYCODE_CODING_AGENT_DIR;

afterEach(() => {
	vi.unstubAllGlobals();
	if (originalAgentDir === undefined) {
		delete process.env.NYCODE_CODING_AGENT_DIR;
	} else {
		process.env.NYCODE_CODING_AGENT_DIR = originalAgentDir;
	}
	closeOpenAICodexWebSocketSessions();
	resetOpenAICodexWebSocketDebugStats();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

export function mockToken(accountId = "acc_test"): string {
	const payload = Buffer.from(
		JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } }),
		"utf8",
	).toString("base64");
	return `aaa.${payload}.bbb`;
}

export function decodeCodexRequestBody(body: RequestInit["body"] | undefined): Record<string, unknown> | null {
	if (typeof body === "string") {
		return JSON.parse(body) as Record<string, unknown>;
	}
	if (body instanceof Uint8Array) {
		return JSON.parse(Buffer.from(zstdDecompressSync(body)).toString("utf8")) as Record<string, unknown>;
	}
	return null;
}

export function buildCodexModel(
	id: string,
	compat?: Model<"openai-codex-responses">["compat"],
	thinkingLevelMap?: Model<"openai-codex-responses">["thinkingLevelMap"],
): Model<"openai-codex-responses"> {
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
		...(compat ? { compat } : {}),
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
	};
}

/** Answers every SSE request with a short completed response and records the decoded request bodies. */
export function captureSSERequestBodies(): Array<Record<string, unknown> | null> {
	const encoder = new TextEncoder();
	const requestBodies: Array<Record<string, unknown> | null> = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_input: string | URL, init?: RequestInit) => {
			requestBodies.push(decodeCodexRequestBody(init?.body));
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
	return requestBodies;
}

/** Input items as roles, with configuration_update items shown with their effort. */
export function summarizeInput(body: Record<string, unknown> | null | undefined): string[] {
	const input = (body?.input ?? []) as Array<{ type?: string; role?: string; reasoning?: { effort?: string } }>;
	return input.map((item) =>
		item.type === "configuration_update"
			? `configuration_update:${item.reasoning?.effort}`
			: (item.role ?? `${item.type}`),
	);
}

export function buildSSEPayload({
	status,
	includeDone = false,
	endTurn,
}: {
	status: "completed" | "incomplete";
	includeDone?: boolean;
	endTurn?: boolean;
}): string {
	const terminalType = status === "incomplete" ? "response.incomplete" : "response.completed";
	const events = [
		`data: ${JSON.stringify({
			type: "response.output_item.added",
			item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] },
		})}`,
		`data: ${JSON.stringify({ type: "response.content_part.added", part: { type: "output_text", text: "" } })}`,
		`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "Hello" })}`,
		`data: ${JSON.stringify({
			type: "response.output_item.done",
			item: {
				type: "message",
				id: "msg_1",
				role: "assistant",
				status: "completed",
				content: [{ type: "output_text", text: "Hello" }],
			},
		})}`,
		`data: ${JSON.stringify({
			type: terminalType,
			response: {
				status,
				end_turn: endTurn,
				incomplete_details: status === "incomplete" ? { reason: "max_output_tokens" } : null,
				usage: {
					input_tokens: 5,
					output_tokens: 3,
					total_tokens: 8,
					input_tokens_details: { cached_tokens: 0 },
				},
			},
		})}`,
	];

	if (includeDone) {
		events.push("data: [DONE]");
	}

	return `${events.join("\n\n")}\n\n`;
}
