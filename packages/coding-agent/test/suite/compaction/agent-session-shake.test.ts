// Audit finding 10: shake spills old large tool results before LLM compaction. The warm-prefix handoff
// summary is main's compaction cache reuse (NYCODE_COMPACT_CACHE_REUSE, summary-recovery.ts).
import { readFileSync } from "node:fs";
import type { AgentMessage } from "@nycode/agent-core";
import { fauxAssistantMessage, type ToolResultMessage } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findShakeTargets, SHAKE_MIN_TOKENS } from "../../../src/core/compaction/pruning/read-supersede-and-shake.ts";
import { createHarness } from "../harness.ts";

afterEach(() => vi.unstubAllEnvs());

function toolResult(text: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: `c${Math.random()}`,
		toolName: "bash",
		content: [{ type: "text", text }],
		isError: false,
		timestamp: 0,
	};
}

describe("findShakeTargets", () => {
	it("picks large text results outside the recent window only", () => {
		const big = toolResult("x".repeat(SHAKE_MIN_TOKENS * 4 + 40));
		const small = toolResult("short");
		const recentBig = toolResult("y".repeat(SHAKE_MIN_TOKENS * 4 + 40));
		const messages: AgentMessage[] = [big, small, recentBig];
		expect(findShakeTargets(messages, SHAKE_MIN_TOKENS)).toEqual([big]);
		expect(findShakeTargets(messages, 0)).toEqual([big, recentBig]);
	});

	it("skips results with images", () => {
		const withImage: ToolResultMessage = {
			...toolResult("x".repeat(SHAKE_MIN_TOKENS * 4 + 40)),
			content: [
				{ type: "text", text: "x".repeat(SHAKE_MIN_TOKENS * 4 + 40) },
				{ type: "image", data: "AAAA", mimeType: "image/png" },
			],
		};
		expect(findShakeTargets([withImage], 0)).toEqual([]);
	});
});

describe("shake at the compaction threshold (NYCODE_SHAKE=1)", () => {
	it("spills the old result to disk and skips the summary call", async () => {
		vi.stubEnv("NYCODE_SHAKE", "1");
		const harness = await createHarness({
			settings: { compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 200 } },
		});
		try {
			const model = harness.session.model;
			if (!model) throw new Error("no model");
			const window = model.contextWindow;
			const hugeText = "z".repeat(window * 4);
			harness.sessionManager.appendMessage({ role: "user", content: "run it", timestamp: 1 });
			harness.sessionManager.appendMessage({
				...fauxAssistantMessage("ok"),
				content: [{ type: "toolCall", id: "big", name: "bash", arguments: { command: "cat big" } }],
				stopReason: "toolUse",
			});
			harness.sessionManager.appendMessage({ ...toolResult(hugeText), toolCallId: "big" });
			harness.sessionManager.appendMessage({ ...fauxAssistantMessage("done"), timestamp: 2 });
			// Recent turns after the big result fill the keepRecentTokens window.
			harness.sessionManager.appendMessage({ role: "user", content: "r".repeat(2000), timestamp: 3 });
			harness.sessionManager.appendMessage({ ...fauxAssistantMessage("noted"), timestamp: 4 });
			harness.session.agent.state.messages = harness.sessionManager.buildSessionProjection().messages;
			harness.setResponses([fauxAssistantMessage("next")]);

			await harness.session.prompt("continue");

			expect(harness.eventsOfType("compaction_end")).toEqual([]);
			const shaken = harness.session.agent.state.messages.find(
				(m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "big",
			);
			const notice = shaken?.content[0]?.type === "text" ? shaken.content[0].text : "";
			expect(notice).toMatch(/^\[Old tool output moved out of context/);
			const path = /Full text: (\S+)/.exec(notice)?.[1];
			expect(readFileSync(path as string, "utf8")).toBe(hugeText);
			expect(harness.faux.state.callCount).toBe(1);
		} finally {
			harness.cleanup();
		}
	});
});
