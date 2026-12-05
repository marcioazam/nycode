import { describe, expect, it } from "vitest";
import { stream as streamAnthropic } from "../../../../src/api/anthropic/anthropic-messages.ts";
import { transformMessages } from "../../../../src/api/transform-messages.ts";
import { getModel, normalizeContext } from "../../../../src/compat.ts";
import type { AssistantMessage, Message } from "../../../../src/types/messages.ts";
import type { Tool } from "../../../../src/types/tools-and-context.ts";

class PayloadCaptured extends Error {
	constructor() {
		super("payload captured");
	}
}

interface CapturedAnthropicPayload {
	system?: Array<{ type: string; text: string; cache_control?: { type: string; ttl?: string } }>;
	tools?: Array<{ name: string; cache_control?: { type: string; ttl?: string } }>;
	messages: Array<{
		role: string;
		content: string | Array<{ type: string; text?: string; cache_control?: { type: string; ttl?: string } }>;
	}>;
}

async function captureAnthropicPayload(
	systemPrompt: string,
	messages: Message[],
	options: { apiKey?: string; cacheRetention?: "none" | "short" | "long"; tools?: Tool[] } = {},
): Promise<CapturedAnthropicPayload> {
	const model = getModel("anthropic", "claude-haiku-4-5");
	let captured: CapturedAnthropicPayload | undefined;
	const context = normalizeContext({
		systemPrompt,
		...(options.tools ? { tools: options.tools } : {}),
		messages,
	});
	try {
		const stream = streamAnthropic(model, context, {
			apiKey: options.apiKey ?? "sk-ant-api03-fake-key",
			...(options.cacheRetention ? { cacheRetention: options.cacheRetention } : {}),
			onPayload: (payload) => {
				captured = payload as CapturedAnthropicPayload;
				throw new PayloadCaptured();
			},
		});
		for await (const event of stream) {
			if (event.type === "error") break;
		}
	} catch {
		// Expected short-circuit on PayloadCaptured
	}
	if (!captured) throw new Error("Expected Anthropic payload to be captured");
	return captured;
}

function countCacheControls(value: unknown): number {
	return JSON.stringify(value).split('"cache_control"').length - 1;
}

describe("Anthropic system <cwd> isolation and cache checkpoints", () => {
	const baseTools: Tool[] = [
		{
			name: "read",
			description: "Read file",
			parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
		},
	];

	it("splits volatile <cwd> out of cached system prefix so distinct worktrees share identical cached blocks", async () => {
		const makePrompt = (cwd: string) =>
			`You are a coding assistant.\n\n<rules>\n- Be concise\n</rules>\n\n<cwd>\n${cwd}\n</cwd>`;
		const userMsg: Message = { role: "user", content: "hi", timestamp: 1 };

		const payloadA = await captureAnthropicPayload(makePrompt("/worktrees/a"), [userMsg], {
			tools: baseTools,
			cacheRetention: "long",
		});
		const payloadB = await captureAnthropicPayload(makePrompt("/worktrees/b/sub"), [userMsg], {
			tools: baseTools,
			cacheRetention: "long",
		});

		expect(payloadA.system).toHaveLength(2);
		expect(payloadB.system).toHaveLength(2);
		expect(payloadA.system?.[0]).toEqual(payloadB.system?.[0]);
		expect(payloadA.system?.[0]?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
		expect(payloadA.system?.[1]).toEqual({ type: "text", text: "<cwd>\n/worktrees/a\n</cwd>" });
		expect(payloadB.system?.[1]).toEqual({ type: "text", text: "<cwd>\n/worktrees/b/sub\n</cwd>" });
		expect(payloadA.system?.[1]?.cache_control).toBeUndefined();
	});

	it("places one stable intermediate checkpoint in long conversations while respecting the 4-breakpoint cap", async () => {
		const messages: Message[] = [];
		const emptyUsage = {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};
		for (let turn = 0; turn < 12; turn++) {
			messages.push({ role: "user", content: `user-${turn}`, timestamp: turn * 2 + 1 });
			messages.push({
				role: "assistant",
				content: [{ type: "text", text: `reply-${turn}` }],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude-haiku-4-5",
				usage: emptyUsage,
				stopReason: "stop",
				timestamp: turn * 2 + 2,
			});
		}
		messages.push({ role: "user", content: "final question", timestamp: 99 });

		const standardPayload = await captureAnthropicPayload("Static prompt\n\n<cwd>\n/repo\n</cwd>", messages, {
			tools: baseTools,
		});
		// 1 tool + 1 static system + 1 intermediate checkpoint (index 14/15) + 1 tail = 4 breakpoints
		expect(countCacheControls(standardPayload)).toBe(4);

		// OAuth token adds the Claude Code identity block, consuming 3 prefix slots (tools + 2 system),
		// leaving exactly 1 message slot so total breakpoints never exceed 4.
		const oauthPayload = await captureAnthropicPayload("Static prompt\n\n<cwd>\n/repo\n</cwd>", messages, {
			apiKey: "sk-ant-oat01-fake-oauth-token",
			tools: baseTools,
		});
		expect(countCacheControls(oauthPayload)).toBeLessThanOrEqual(4);
	});

	it("drops orphaned toolResults belonging to skipped errored/aborted assistant turns without dropping subsequent turns", () => {
		const model = getModel("anthropic", "claude-haiku-4-5");
		const usage = {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};
		const erroredAssistant: AssistantMessage = {
			role: "assistant",
			content: [{ type: "toolCall", id: "call_dup", name: "read", arguments: { path: "a.ts" } }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage,
			stopReason: "error",
			timestamp: 2,
		};
		const validAssistant: AssistantMessage = {
			...erroredAssistant,
			stopReason: "toolUse",
			timestamp: 4,
		};
		const transformed = transformMessages(
			[
				{ role: "user", content: "go", timestamp: 1 },
				erroredAssistant,
				{
					role: "toolResult",
					toolCallId: "call_dup",
					toolName: "read",
					content: [{ type: "text", text: "cancelled" }],
					isError: true,
					timestamp: 3,
				},
				validAssistant,
				{
					role: "toolResult",
					toolCallId: "call_dup",
					toolName: "read",
					content: [{ type: "text", text: "real contents" }],
					isError: false,
					timestamp: 5,
				},
			],
			model,
		);

		expect(transformed.map((m) => m.role)).toEqual(["user", "assistant", "toolResult"]);
		const keptResult = transformed[2];
		expect(keptResult?.role).toBe("toolResult");
		if (keptResult?.role === "toolResult") {
			expect(keptResult.content).toEqual([{ type: "text", text: "real contents" }]);
		}
	});
});
