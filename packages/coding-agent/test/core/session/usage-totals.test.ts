import type { AssistantMessage, Usage } from "@nycode/ai/compat";
import { describe, expect, it } from "vitest";
import type { SessionEntry } from "../../../src/core/session/session-manager.ts";
import { combineUsage, getTotalSessionUsage } from "../../../src/core/session/usage-totals.ts";

function usage(total: number, totalFromProvider?: boolean): Usage {
	return {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			total,
			...(totalFromProvider === undefined ? {} : { totalFromProvider }),
		},
	};
}

describe("combineUsage", () => {
	it("marks the combined total as provider-reported only when both totals are", () => {
		expect(combineUsage(usage(1, true), usage(2, true)).cost).toMatchObject({ total: 3, totalFromProvider: true });
		expect(combineUsage(usage(1, true), usage(2)).cost.totalFromProvider).toBe(false);
		expect(combineUsage(usage(1), usage(2, true)).cost.totalFromProvider).toBe(false);
		expect(combineUsage(usage(1), usage(2)).cost.totalFromProvider).toBe(false);
	});

	it("sums image output tokens when either side reports them", () => {
		expect(combineUsage({ ...usage(1), imageOutput: 3 }, usage(2)).imageOutput).toBe(3);
		expect(combineUsage({ ...usage(1), imageOutput: 3 }, { ...usage(2), imageOutput: 4 }).imageOutput).toBe(7);
		expect(combineUsage(usage(1), usage(2)).imageOutput).toBeUndefined();
	});
});

describe("getTotalSessionUsage", () => {
	it("aggregates assistant, auxiliary usage, toolResult, compaction, and branch_summary entries", () => {
		const makeUsage = (
			input: number,
			output: number,
			cacheRead: number,
			cacheWrite: number,
			total: number,
		): Usage => ({
			input,
			output,
			cacheRead,
			cacheWrite,
			totalTokens: input + output + cacheRead + cacheWrite,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total },
		});
		const entries: SessionEntry[] = [
			{
				type: "message",
				id: "m1",
				parentId: null,
				timestamp: "",
				message: {
					role: "assistant",
					content: [],
					api: "anthropic-messages",
					provider: "anthropic",
					model: "claude-sonnet",
					usage: makeUsage(100, 50, 200, 10, 0.1),
					stopReason: "stop",
					timestamp: 0,
				} as AssistantMessage,
			},
			{
				type: "usage",
				id: "u1",
				parentId: "m1",
				timestamp: "",
				kind: "btw",
				provider: "anthropic",
				model: "claude-sonnet",
				usage: makeUsage(20, 15, 0, 0, 0.02),
			},
			{
				type: "usage",
				id: "u2",
				parentId: "u1",
				timestamp: "",
				kind: "subagent",
				provider: "anthropic",
				model: "claude-haiku",
				usage: makeUsage(30, 25, 50, 5, 0.03),
			},
			{
				type: "compaction",
				id: "c1",
				parentId: "u2",
				timestamp: "",
				summary: "s",
				firstKeptEntryId: "m1",
				tokensBefore: 100,
				usage: makeUsage(10, 5, 0, 0, 0.01),
			},
		];
		const totals = getTotalSessionUsage(entries);
		expect(totals.input).toBe(160);
		expect(totals.output).toBe(95);
		expect(totals.cacheRead).toBe(250);
		expect(totals.cacheWrite).toBe(15);
		expect(totals.cost).toBeCloseTo(0.16, 6);
	});
});
