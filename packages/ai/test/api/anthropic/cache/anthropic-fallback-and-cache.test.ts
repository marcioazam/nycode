import type Anthropic from "@anthropic-ai/sdk";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { type AnthropicOptions, stream as streamAnthropic } from "../../../../src/api/anthropic/anthropic-messages.ts";
import { getModel, normalizeContext } from "../../../../src/compat.ts";
import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from "../../../../src/index.ts";
import type { AssistantStopDetails, ToolResultMessage } from "../../../../src/types/messages.ts";
import type { Model } from "../../../../src/types/model-types.ts";
import type { Context } from "../../../../src/types/tools-and-context.ts";

interface SystemTextBlock {
	type: "text";
	text: string;
	cache_control?: { type: string; ttl?: string };
}

interface CapturedAnthropicPayload {
	model: string;
	betas?: string[];
	fallbacks?: Array<{ model: string }>;
	system?: SystemTextBlock[];
	tools?: Array<{ name: string; cache_control?: { type: string; ttl?: string } }>;
	messages: Array<{
		role: string;
		content: string | Array<{ type: string; cache_control?: { type: string; ttl?: string } }>;
	}>;
}

function countCacheControls(payload: CapturedAnthropicPayload): number {
	let count = 0;
	for (const block of payload.system ?? []) {
		if (block.cache_control) count++;
	}
	for (const tool of payload.tools ?? []) {
		if (tool.cache_control) count++;
	}
	for (const message of payload.messages) {
		if (Array.isArray(message.content)) {
			for (const block of message.content) {
				if (block.cache_control) count++;
			}
		}
	}
	return count;
}

async function capturePayload(
	model: Model<"anthropic-messages">,
	context: Context,
	options: AnthropicOptions,
): Promise<CapturedAnthropicPayload> {
	let captured: CapturedAnthropicPayload | undefined;
	await streamAnthropic(model, normalizeContext(context), {
		...options,
		onPayload: (payload) => {
			captured = payload as CapturedAnthropicPayload;
			throw new Error("payload captured");
		},
	}).result();
	if (!captured) throw new Error("Expected payload capture");
	return captured;
}

function createFakeClient(events: Array<{ event: string; data: string }>): Anthropic {
	const body = events.map(({ event, data }) => `event: ${event}\ndata: ${data}\n`).join("\n");
	const response = new Response(body, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
	return {
		beta: {
			messages: {
				create: () => ({
					asResponse: async () => response,
				}),
			},
		},
	} as unknown as Anthropic;
}

const sampleTool = {
	name: "read",
	description: "Read a file",
	parameters: Type.Object({ path: Type.String() }),
};

describe("Anthropic fallbackModels, stopDetails, and dynamic cache boundary", () => {
	it("satisfies IsJsonCompatible for AssistantStopDetails", () => {
		const msg: ToolResultMessage<AssistantStopDetails> = {
			role: "toolResult",
			toolCallId: "tc_1",
			toolName: "probe",
			content: [],
			details: { type: "refusal", category: "cyber", explanation: null },
			isError: false,
			timestamp: 1,
		};
		expect(msg.details?.category).toBe("cyber");
	});

	it("merges, deduplicates, and excludes current model.id in params.fallbacks and enables beta", async () => {
		const model = getModel("anthropic", "claude-fable-5-2");
		const payload = await capturePayload(
			model,
			{ messages: [{ role: "user", content: "hi", timestamp: 1 }] },
			{
				apiKey: "sk-ant-api-test",
				fallbackModels: [model.id, "claude-opus-5", "claude-sonnet-4-6", "claude-sonnet-4-6", "  "],
			},
		);

		expect(payload.betas).toContain("server-side-fallback-2026-07-01");
		expect(payload.fallbacks).toEqual([{ model: "claude-opus-5" }, { model: "claude-sonnet-4-6" }]);
	});

	it("omits server-side fallback beta when fallbackModels only contains model.id", async () => {
		const model = getModel("anthropic", "claude-opus-5");
		const payload = await capturePayload(
			model,
			{ messages: [{ role: "user", content: "hi", timestamp: 1 }] },
			{
				apiKey: "sk-ant-api-test",
				fallbackModels: [model.id, ""],
			},
		);

		expect(payload.betas ?? []).not.toContain("server-side-fallback-2026-07-01");
		expect(payload.fallbacks).toBeUndefined();
	});

	it("attributes cost using catalog pricing when an options.fallbackModels entry answers", async () => {
		const primary = getModel("anthropic", "claude-opus-5");
		const fallback = getModel("anthropic", "claude-haiku-4-5");
		const client = createFakeClient([
			{
				event: "message_start",
				data: JSON.stringify({
					type: "message_start",
					message: {
						id: "msg_fb_pricing",
						model: fallback.id,
						usage: { input_tokens: 1_000_000, output_tokens: 0 },
					},
				}),
			},
			{
				event: "content_block_start",
				data: JSON.stringify({
					type: "content_block_start",
					index: 0,
					content_block: { type: "text", text: "ok" },
				}),
			},
			{
				event: "content_block_stop",
				data: JSON.stringify({ type: "content_block_stop", index: 0 }),
			},
			{
				event: "message_delta",
				data: JSON.stringify({
					type: "message_delta",
					delta: { stop_reason: "end_turn" },
					usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 },
				}),
			},
			{
				event: "message_stop",
				data: JSON.stringify({ type: "message_stop" }),
			},
		]);

		const result = await streamAnthropic(
			primary,
			normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
			{
				client,
				fallbackModels: [fallback.id],
			},
		).result();

		expect(result.model).toBe(primary.id);
		expect(result.responseModel).toBe(fallback.id);
		expect(result.usage.cost.input).toBeCloseTo(fallback.cost.input, 6);
		expect(result.usage.cost.output).toBeCloseTo(fallback.cost.output, 6);
		expect(result.usage.cost.input).not.toBeCloseTo(primary.cost.input, 6);
	});

	it("splits SYSTEM_PROMPT_DYNAMIC_BOUNDARY with <= 4 cache_control marks under API key", async () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");
		const payload = await capturePayload(
			model,
			{
				systemPrompt: `Static base instructions.\n\n${SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n\n<cwd>\n/work\n</cwd>`,
				tools: [sampleTool],
				messages: [{ role: "user", content: "hello", timestamp: 1 }],
			},
			{
				apiKey: "sk-ant-api-test",
				cacheRetention: "short",
			},
		);

		expect(payload.system).toHaveLength(2);
		expect(payload.system?.[0]?.text).toBe("Static base instructions.");
		expect(payload.system?.[0]?.cache_control).toEqual({ type: "ephemeral" });
		expect(payload.system?.[1]?.text).toBe("<cwd>\n/work\n</cwd>");
		// The <cwd> block stays uncached so worktrees share the cached prefix (anthropic-cache-prefix-and-checkpoints).
		expect(payload.system?.[1]?.cache_control).toBeUndefined();
		// Static system, tools and the last user message; the uncached <cwd> leaves the fourth mark unused.
		expect(countCacheControls(payload)).toBe(3);
	});

	it("keeps total cache_control marks <= 4 under OAuth when SYSTEM_PROMPT_DYNAMIC_BOUNDARY splits system", async () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");
		const payload = await capturePayload(
			model,
			{
				systemPrompt: `Static base instructions.\n\n${SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n\n<cwd>\n/work\n</cwd>`,
				tools: [sampleTool],
				messages: [{ role: "user", content: "hello", timestamp: 1 }],
			},
			{
				apiKey: "sk-ant-oat01-test-token",
				cacheRetention: "short",
			},
		);

		expect(payload.system).toHaveLength(3);
		expect(payload.system?.[0]?.text).toContain("Claude Code");
		expect(payload.system?.[0]?.cache_control).toBeUndefined();
		expect(payload.system?.[1]?.text).toBe("Static base instructions.");
		expect(payload.system?.[1]?.cache_control).toEqual({ type: "ephemeral" });
		expect(payload.system?.[2]?.text).toBe("<cwd>\n/work\n</cwd>");
		// The <cwd> block stays uncached so worktrees share the cached prefix (anthropic-cache-prefix-and-checkpoints).
		expect(payload.system?.[2]?.cache_control).toBeUndefined();
		// Static system, tools and the last user message; the uncached <cwd> leaves the fourth mark unused.
		expect(countCacheControls(payload)).toBe(3);
	});

	it("keeps <= 4 cache_control marks under OAuth without boundary and omits empty blocks around boundary", async () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");
		const withoutBoundary = await capturePayload(
			model,
			{
				systemPrompt: "Only static text.",
				tools: [sampleTool],
				messages: [{ role: "user", content: "hello", timestamp: 1 }],
			},
			{
				apiKey: "sk-ant-oat01-test-token",
				cacheRetention: "short",
			},
		);
		expect(withoutBoundary.system).toHaveLength(2);
		expect(withoutBoundary.system?.[0]?.cache_control).toEqual({ type: "ephemeral" });
		expect(withoutBoundary.system?.[1]?.cache_control).toEqual({ type: "ephemeral" });
		expect(countCacheControls(withoutBoundary)).toBe(4);

		const trailingBoundary = await capturePayload(
			model,
			{
				systemPrompt: `Only static text.\n\n${SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n`,
				tools: [sampleTool],
				messages: [{ role: "user", content: "hello", timestamp: 1 }],
			},
			{
				apiKey: "sk-ant-api-test",
				cacheRetention: "none",
			},
		);
		expect(trailingBoundary.system).toEqual([{ type: "text", text: "Only static text." }]);
		expect(countCacheControls(trailingBoundary)).toBe(0);
	});
});
