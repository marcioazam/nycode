import { type AssistantMessage, createAssistantMessageEventStream } from "@nycode/ai";
import { obj, str } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { agentLoop, ensureUniqueToolCallIds, MAX_TOOL_CALL_ID_LENGTH } from "../../src/index.ts";
import type { AgentContext, AgentLoopConfig, AgentTool } from "../../src/types.ts";
import { createModel, createUsage } from "../agent-loop/scripted-loop-fixtures.ts";

const echoSchema = obj({ value: str() });

function makeAssistantWithTools(ids: string[]): AssistantMessage {
	return {
		role: "assistant",
		content: ids.map((id, idx) => ({
			type: "toolCall" as const,
			id,
			name: "echo",
			arguments: { value: `v${idx}` },
		})),
		api: "openai-completions",
		provider: "openai",
		model: "gpt-4o-mini",
		usage: createUsage(),
		stopReason: "toolUse",
		timestamp: 1,
	};
}

describe("ensureUniqueToolCallIds", () => {
	it("returns exact message reference when all toolCall IDs are unique and non-empty", () => {
		const dispatched = new Set<string>();
		const msg = makeAssistantWithTools(["call_1", "call_2"]);
		const result = ensureUniqueToolCallIds(msg, dispatched);
		expect(result).toBe(msg);
		expect([...dispatched]).toEqual(["call_1", "call_2"]);
	});

	it("deduplicates intra-batch collisions, cross-turn collisions, empty IDs, and keeps IDs <= 40 chars", () => {
		const longId = "call_abcdefghijklmnopqrstuvwxyz0123456789_extra";
		const dispatched = new Set<string>(["call_prev"]);
		const msg = makeAssistantWithTools(["call_prev", "dup_id", "dup_id", "", longId, longId]);

		const result = ensureUniqueToolCallIds(msg, dispatched);
		const ids = result.content.flatMap((b) => (b.type === "toolCall" ? [b.id] : []));

		expect(new Set(ids).size).toBe(ids.length);
		expect(ids[0]).toBe("call_prev_dup1");
		expect(ids[1]).toBe("dup_id");
		expect(ids[2]).toBe("dup_id_dup1");
		expect(ids[3]?.startsWith("call_")).toBe(true);
		expect(ids[5]?.length).toBeLessThanOrEqual(MAX_TOOL_CALL_ID_LENGTH);
	});

	it("rewrites colliding toolCall IDs across turns in agentLoop so toolResults never collide", async () => {
		const seenCallIds: string[] = [];
		const echoTool: AgentTool<typeof echoSchema> = {
			name: "echo",
			label: "Echo",
			description: "Echo value",
			parameters: echoSchema,
			async execute(toolCallId, params) {
				seenCallIds.push(toolCallId);
				return { content: [{ type: "text", text: params.value }], details: {} };
			},
		};

		let callNum = 0;
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: (msgs) =>
				msgs.filter((m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult"),
		};

		const initialContext: AgentContext = {
			messages: [
				{ role: "user", content: "prev", timestamp: 1 },
				makeAssistantWithTools(["call_0"]),
				{
					role: "toolResult",
					toolCallId: "call_0",
					toolName: "echo",
					content: [{ type: "text", text: "v0" }],
					isError: false,
					timestamp: 2,
				},
			],
			tools: [echoTool],
		};

		const loop = agentLoop(
			[{ role: "user", content: "next", timestamp: 3 }],
			initialContext,
			config,
			undefined,
			() => {
				callNum++;
				const s = createAssistantMessageEventStream();
				queueMicrotask(() => {
					if (callNum === 1) {
						// OpenAI-compatible server repeats "call_0" twice in same batch and collides with turn 1!
						const msg = makeAssistantWithTools(["call_0", "call_0"]);
						s.push({ type: "start", partial: msg });
						s.push({ type: "done", reason: "toolUse", message: msg });
					} else {
						const done: AssistantMessage = {
							...makeAssistantWithTools([]),
							content: [{ type: "text", text: "all done" }],
							stopReason: "stop",
						};
						s.push({ type: "start", partial: done });
						s.push({ type: "done", reason: "stop", message: done });
					}
				});
				return s;
			},
		);

		for await (const _ev of loop) {
			// consume events
		}

		expect(seenCallIds).toEqual(["call_0_dup1", "call_0_dup2"]);
	});
});
