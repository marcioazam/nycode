import type { AssistantMessage, ToolResultMessage } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import { DEFAULT_COMPACTION_SETTINGS } from "../../../../src/core/compaction/compaction.ts";
import { planToolResultClearing } from "../../../../src/core/compaction/prune-tool-results.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

function assistantCall(id: string, toolName: string, timestamp: number): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "toolCall", id, name: toolName, arguments: { path: "file.ts" } }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: ZERO_COST },
		stopReason: "toolUse",
		timestamp,
	};
}

function toolResult(
	id: string,
	toolName: string,
	text: string,
	options: { isError?: boolean; fullOutputPath?: string; timestamp?: number } = {},
): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: id,
		toolName,
		content: [{ type: "text", text }],
		...(options.fullOutputPath !== undefined ? { details: { fullOutputPath: options.fullOutputPath } } : {}),
		isError: options.isError ?? false,
		timestamp: options.timestamp ?? 1,
	};
}

describe("planToolResultClearing (U01-CMP-016)", () => {
	it("clears stale large non-error tool results, preserves errors and recent turns, and includes fullOutputPath", () => {
		const sm = SessionManager.inMemory();
		sm.appendMessage({ role: "user", content: [{ type: "text", text: "inspect" }], timestamp: 1 });
		sm.appendMessage(assistantCall("c1", "read", 2));
		const oldOkId = sm.appendMessage(
			toolResult("c1", "read", "A".repeat(20_000), { fullOutputPath: "/tmp/out.txt", timestamp: 3 }),
		);
		sm.appendMessage(assistantCall("c2", "bash", 4));
		sm.appendMessage(toolResult("c2", "bash", "E".repeat(20_000), { isError: true, timestamp: 5 }));
		sm.appendMessage(assistantCall("c3", "read", 6));
		sm.appendMessage(toolResult("c3", "read", "R".repeat(8_000), { timestamp: 7 }));

		const plan = planToolResultClearing(
			sm.getBranch(),
			{ ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 1_500 },
			10_000,
		);

		expect(plan.edits).toHaveLength(1);
		const edit = plan.edits[0];
		if (!edit) throw new Error("expected clearing edit");
		expect(edit.targetId).toBe(oldOkId);
		expect(edit.toolName).toBe("read");
		const content = edit.replacement.content;
		if (typeof content === "string") throw new Error("expected block content");
		const stubBlock = content[0];
		expect(stubBlock?.type).toBe("text");
		if (stubBlock?.type === "text") {
			expect(stubBlock.text).toContain("Full output: /tmp/out.txt.");
		}
		expect(plan.reclaimedTokens).toBeGreaterThan(4_000);
		expect(plan.shouldApply).toBe(true);
	});

	it("skips already-cleared stubs and small tool results", () => {
		const sm = SessionManager.inMemory();
		sm.appendMessage(assistantCall("c1", "read", 1));
		sm.appendMessage(
			toolResult("c1", "read", `[Tool result cleared before compaction: read (5.0KB). ${"x".repeat(3000)}]`, {
				timestamp: 2,
			}),
		);
		sm.appendMessage(assistantCall("c2", "read", 3));
		sm.appendMessage(toolResult("c2", "read", "small", { timestamp: 4 }));
		sm.appendMessage({ role: "user", content: [{ type: "text", text: "Z".repeat(4_000) }], timestamp: 5 });

		const plan = planToolResultClearing(
			sm.getBranch(),
			{ ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 500 },
			5_000,
		);

		expect(plan.edits).toEqual([]);
		expect(plan.shouldApply).toBe(false);
	});
});
