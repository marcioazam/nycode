// U10A-004 (codebase review 2026-12-01): the assistant message an `Agent` synthesizes for a failed run.

import type { AssistantMessage } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import { Agent } from "../../src/index.ts";

function lastAssistantMessage(agent: Agent): AssistantMessage {
	const message = agent.state.messages.at(-1);
	if (message?.role !== "assistant") throw new Error("Expected the transcript to end with an assistant message");
	return message;
}

describe("Agent run failure message", () => {
	it("gives each failure message its own usage record", async () => {
		const agent = new Agent({
			streamFn: () => {
				throw new Error("provider exploded");
			},
		});

		await agent.prompt("first");
		// A host that adds costs up in place must not change the next failure message.
		const first = lastAssistantMessage(agent);
		first.usage.input = 99;
		first.usage.cost.total = 1.5;
		await agent.prompt("second");

		const second = lastAssistantMessage(agent);
		expect(second).not.toBe(first);
		expect(second.usage).toEqual({
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		});
	});
});
