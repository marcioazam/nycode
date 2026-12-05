import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
	type AnthropicOptions,
	isContextManagementDisabledForSession,
	stream as streamAnthropic,
	streamSimple as streamSimpleAnthropic,
} from "../../../src/api/anthropic/anthropic-messages.ts";
import { getModel, normalizeContext } from "../../../src/compat.ts";
import { cleanupSessionResources } from "../../../src/session-resources.ts";
import type { AnthropicContextManagementDiagnostic } from "../../../src/types/anthropic-context-management.ts";
import type { Model } from "../../../src/types/model-types.ts";
import type { Context } from "../../../src/types/tools-and-context.ts";

interface CapturedPayload {
	betas?: string[];
	context_management?: {
		edits?: Array<Record<string, unknown>>;
	};
	thread?: { type: "create" } | { type: "continue"; previous_message_id: string };
}

function makeSseResponse(events: Array<{ event: string; data: unknown }>): Response {
	const body = events.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n`).join("\n");
	return new Response(body, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function basicEvents(overrides?: {
	messageStartContextManagement?: unknown;
	messageDeltaContextManagement?: unknown;
	id?: string;
}): Array<{ event: string; data: unknown }> {
	return [
		{
			event: "message_start",
			data: {
				type: "message_start",
				message: {
					id: overrides?.id ?? "msg_cm_1",
					model: "claude-sonnet-4-6",
					usage: { input_tokens: 1000, output_tokens: 0 },
					...(overrides?.messageStartContextManagement !== undefined
						? { context_management: overrides.messageStartContextManagement }
						: {}),
				},
			},
		},
		{
			event: "content_block_start",
			data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "ok" } },
		},
		{
			event: "content_block_stop",
			data: { type: "content_block_stop", index: 0 },
		},
		{
			event: "message_delta",
			data: {
				type: "message_delta",
				delta: { stop_reason: "end_turn" },
				usage: { input_tokens: 1000, output_tokens: 10 },
				...(overrides?.messageDeltaContextManagement !== undefined
					? { context_management: overrides.messageDeltaContextManagement }
					: {}),
			},
		},
		{
			event: "message_stop",
			data: { type: "message_stop" },
		},
	];
}

async function capturePayload(
	model: Model<"anthropic-messages">,
	context: Context,
	options: AnthropicOptions,
): Promise<CapturedPayload> {
	let captured: CapturedPayload | undefined;
	await streamAnthropic(model, normalizeContext(context), {
		...options,
		onPayload: (payload) => {
			captured = payload as CapturedPayload;
			throw new Error("captured");
		},
	}).result();
	if (!captured) throw new Error("Expected payload capture");
	return captured;
}

describe("Anthropic context_management", () => {
	afterEach(() => {
		cleanupSessionResources();
	});

	it("wires context-management-2025-06-27 beta and clear_thinking + clear_tool_uses edits in order", async () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");
		const payload = await capturePayload(
			model,
			{ messages: [{ role: "user", content: "hi", timestamp: 1 }] },
			{
				apiKey: "sk-ant-api-test",
				contextManagement: {
					clearToolUses: {
						triggerTokens: 100_000,
						keepToolUses: 5,
						clearAtLeastTokens: 20_000,
						excludeTools: ["question", "memory"],
						clearToolInputs: true,
					},
					clearThinking: { keepTurns: 2 },
				},
			},
		);

		expect(payload.betas).toContain("context-management-2025-06-27");
		expect(payload.context_management?.edits).toEqual([
			{
				type: "clear_thinking_20251015",
				keep: { type: "thinking_turns", value: 2 },
			},
			{
				type: "clear_tool_uses_20250919",
				trigger: { type: "input_tokens", value: 100_000 },
				keep: { type: "tool_uses", value: 5 },
				clear_at_least: { type: "input_tokens", value: 20_000 },
				exclude_tools: ["question", "memory"],
				clear_tool_inputs: true,
			},
		]);
	});

	it("supports clearThinking keepTurns='all', opt-in compact_20260112, and streamSimple forwarding", async () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");
		let captured: CapturedPayload | undefined;
		await streamSimpleAnthropic(
			model,
			normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
			{
				apiKey: "sk-ant-api-test",
				contextManagement: {
					clearThinking: { keepTurns: "all" },
					compact: { triggerTokens: 150_000, pauseAfterCompaction: false, instructions: "Keep paths." },
				},
				onPayload: (payload) => {
					captured = payload as CapturedPayload;
					throw new Error("captured");
				},
			},
		).result();

		expect(captured?.betas).toContain("context-management-2025-06-27");
		expect(captured?.betas).toContain("compact-2026-01-12");
		expect(captured?.context_management?.edits).toEqual([
			{ type: "clear_thinking_20251015", keep: "all" },
			{
				type: "compact_20260112",
				trigger: { type: "input_tokens", value: 150_000 },
				pause_after_compaction: false,
				instructions: "Keep paths.",
			},
		]);
	});

	it("falls back once on HTTP 400 rejecting context_management and remembers session until cleanup", async () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");
		const sentBodies: CapturedPayload[] = [];
		let attempts = 0;
		const client = {
			beta: {
				messages: {
					create: (body: CapturedPayload) => ({
						asResponse: async () => {
							sentBodies.push(body);
							attempts += 1;
							if (attempts === 1) {
								throw new Anthropic.APIError(
									400,
									{
										type: "error",
										error: { type: "invalid_request_error", message: "Unknown field: context_management" },
									},
									"400 Unknown field: context_management",
									new Headers(),
								);
							}
							return makeSseResponse(basicEvents());
						},
					}),
				},
			},
		} as unknown as Anthropic;

		const sessionId = "sess-cm-fallback-1";
		const context = normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] });
		const cmConfig = { clearToolUses: { triggerTokens: 100_000, keepToolUses: 5 } };

		const first = await streamAnthropic(model, context, {
			client,
			sessionId,
			contextManagement: cmConfig,
		}).result();

		expect(first.stopReason).toBe("stop");
		expect(sentBodies).toHaveLength(2);
		expect(sentBodies[0]?.context_management).toBeDefined();
		expect(sentBodies[0]?.betas).toContain("context-management-2025-06-27");
		expect(sentBodies[1]?.context_management).toBeUndefined();
		expect(sentBodies[1]?.betas ?? []).not.toContain("context-management-2025-06-27");
		expect(first.diagnostics?.some((d) => d.type === "anthropic_context_management_fallback")).toBe(true);
		expect(isContextManagementDisabledForSession(sessionId)).toBe(true);

		// Second turn in the same session skips context_management immediately without another 400.
		const second = await streamAnthropic(model, context, {
			client,
			sessionId,
			contextManagement: cmConfig,
		}).result();
		expect(second.stopReason).toBe("stop");
		expect(sentBodies).toHaveLength(3);
		expect(sentBodies[2]?.context_management).toBeUndefined();

		cleanupSessionResources(sessionId);
		expect(isContextManagementDisabledForSession(sessionId)).toBe(false);
	});

	it("captures applied_edits from message_start and message_delta into anthropic_context_management diagnostic", async () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");
		const clientStart = {
			beta: {
				messages: {
					create: () => ({
						asResponse: async () =>
							makeSseResponse(
								basicEvents({
									messageStartContextManagement: {
										applied_edits: [
											{
												type: "clear_tool_uses_20250919",
												cleared_tool_uses: 4,
												cleared_input_tokens: 24_000,
											},
										],
									},
								}),
							),
					}),
				},
			},
		} as unknown as Anthropic;

		const resStart = await streamAnthropic(
			model,
			normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
			{ client: clientStart },
		).result();

		const diagStart = resStart.diagnostics?.find(
			(d): d is AnthropicContextManagementDiagnostic => d.type === "anthropic_context_management",
		);
		expect(diagStart?.appliedEdits).toEqual([
			{ type: "clear_tool_uses_20250919", clearedToolUses: 4, clearedInputTokens: 24_000 },
		]);

		const clientDelta = {
			beta: {
				messages: {
					create: () => ({
						asResponse: async () =>
							makeSseResponse(
								basicEvents({
									messageDeltaContextManagement: {
										applied_edits: [
											{
												type: "clear_thinking_20251015",
												cleared_thinking_turns: 3,
												cleared_input_tokens: 12_500,
											},
										],
									},
								}),
							),
					}),
				},
			},
		} as unknown as Anthropic;

		const resDelta = await streamAnthropic(
			model,
			normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
			{ client: clientDelta },
		).result();

		const diagDelta = resDelta.diagnostics?.find(
			(d): d is AnthropicContextManagementDiagnostic => d.type === "anthropic_context_management",
		);
		expect(diagDelta?.appliedEdits).toEqual([
			{ type: "clear_thinking_20251015", clearedThinkingTurns: 3, clearedInputTokens: 12_500 },
		]);
	});

	it("invalidates message thread continuation when context_management config changes or edits apply", async () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");
		const sentBodies: CapturedPayload[] = [];
		let callIndex = 0;
		const client = {
			beta: {
				messages: {
					create: (body: CapturedPayload) => ({
						asResponse: async () => {
							sentBodies.push(body);
							callIndex += 1;
							if (callIndex === 2) {
								return makeSseResponse(
									basicEvents({
										id: "msg_cm_2",
										messageDeltaContextManagement: {
											applied_edits: [
												{
													type: "clear_tool_uses_20250919",
													cleared_tool_uses: 2,
													cleared_input_tokens: 21_000,
												},
											],
										},
									}),
								);
							}
							return makeSseResponse(basicEvents({ id: `msg_cm_${callIndex}` }));
						},
					}),
				},
			},
		} as unknown as Anthropic;

		const sessionId = "sess-cm-thread-1";
		const turn1 = await streamAnthropic(
			model,
			normalizeContext({ messages: [{ role: "user", content: "turn 1", timestamp: 1 }] }),
			{ client, sessionId },
		).result();
		expect(sentBodies[0]?.thread).toEqual({ type: "create" });

		// Turn 2 toggles contextManagement on -> hashThreadPrefix differs -> must create a fresh thread.
		const turn2 = await streamAnthropic(
			model,
			normalizeContext({
				messages: [
					{ role: "user", content: "turn 1", timestamp: 1 },
					turn1,
					{ role: "user", content: "turn 2", timestamp: 2 },
				],
			}),
			{
				client,
				sessionId,
				contextManagement: { clearToolUses: { triggerTokens: 100_000, keepToolUses: 5 } },
			},
		).result();
		expect(sentBodies[1]?.thread).toEqual({ type: "create" });

		// Turn 3 after applied_edits in Turn 2 -> Turn 2 did not record continuation -> creates fresh thread.
		await streamAnthropic(
			model,
			normalizeContext({
				messages: [
					{ role: "user", content: "turn 1", timestamp: 1 },
					turn1,
					{ role: "user", content: "turn 2", timestamp: 2 },
					turn2,
					{ role: "user", content: "turn 3", timestamp: 3 },
				],
			}),
			{
				client,
				sessionId,
				contextManagement: { clearToolUses: { triggerTokens: 100_000, keepToolUses: 5 } },
			},
		).result();
		expect(sentBodies[2]?.thread).toEqual({ type: "create" });
	});
});
