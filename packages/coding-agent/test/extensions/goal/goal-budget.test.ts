// Audit 18: optional token and time budgets for /goal, plus persistence, parsing and stall properties.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { composeGoalArgs } from "../../../src/extensions/goal/guided.ts";
import {
	budgetStatus,
	GOAL_ENTRY,
	lastGoalEntry,
	parseGoalArgs,
	type SessionReader,
} from "../../../src/extensions/goal/session.ts";
import { NO_STREAK, nextReasonStreak, normalizeReason } from "../../../src/extensions/goal/stall.ts";

describe("/goal budget flags", () => {
	it("reads leading --budget-tokens and --max-minutes and keeps the condition", () => {
		expect(parseGoalArgs("--budget-tokens 50000 --max-minutes 30 all tests pass")).toEqual({
			kind: "goal",
			condition: "all tests pass",
			budget: { tokens: 50_000, timeMs: 1_800_000 },
		});
		expect(parseGoalArgs("  tests pass  ")).toEqual({ kind: "goal", condition: "tests pass" });
		expect(parseGoalArgs("")).toEqual({ kind: "goal", condition: "" });
	});

	it("rejects a non-positive value and a budget without a condition", () => {
		expect(parseGoalArgs("--budget-tokens zero x")).toMatchObject({ kind: "error" });
		expect(parseGoalArgs("--max-minutes -1 x")).toMatchObject({ kind: "error" });
		expect(parseGoalArgs("--budget-tokens 100")).toMatchObject({ kind: "error" });
	});

	it("U02-EXT26-005: rejects fractional --budget-tokens and --max-idle-turns below 1", () => {
		expect(parseGoalArgs("--budget-tokens 0.5 ship it")).toMatchObject({ kind: "error" });
		expect(parseGoalArgs("--max-idle-turns 0.5 ship it")).toMatchObject({ kind: "error" });
	});
});

describe("goal budget status", () => {
	const budget = { tokens: 50_000, timeMs: 600_000 };

	it("is ok below 80%, warns once from 80%, and stops at 100%", () => {
		expect(budgetStatus(undefined, 1e9, 1e9, false)).toEqual({ kind: "ok" });
		expect(budgetStatus(budget, 39_999, 0, false)).toEqual({ kind: "ok" });
		expect(budgetStatus(budget, 40_000, 0, false)).toMatchObject({ kind: "warn" });
		expect(budgetStatus(budget, 45_000, 0, true)).toEqual({ kind: "ok" });
		expect(budgetStatus(budget, 50_000, 0, true)).toMatchObject({
			kind: "exhausted",
			reason: expect.stringContaining("Token budget"),
		});
		expect(budgetStatus(budget, 0, 600_000, true)).toMatchObject({
			kind: "exhausted",
			reason: expect.stringContaining("Time budget"),
		});
		expect(budgetStatus({ timeMs: 600_000 }, 0, 500_000, false)).toMatchObject({ kind: "warn" });
	});
});

describe("lastGoalEntry and composeGoalArgs", () => {
	it("U02-EXT26-003: lastGoalEntry preserves persisted budget and rejects unknown state", () => {
		const makeReader = (entries: unknown[]): SessionReader =>
			({ sessionManager: { getBranch: () => entries } }) as unknown as SessionReader;
		const restored = lastGoalEntry(
			makeReader([
				{
					type: "custom",
					customType: GOAL_ENTRY,
					data: {
						state: "active",
						condition: "ship",
						budget: { tokens: 50_000, timeMs: 60_000, maxIdleTurns: 3, verify: "npm test", audit: true },
					},
				},
			]),
		);
		expect(restored).toEqual({
			state: "active",
			condition: "ship",
			budget: { tokens: 50_000, timeMs: 60_000, maxIdleTurns: 3, verify: "npm test", audit: true },
		});
		expect(
			lastGoalEntry(
				makeReader([{ type: "custom", customType: GOAL_ENTRY, data: { state: "bogus", condition: "x" } }]),
			),
		).toBeUndefined();
	});

	it("U02-EXT26-007: composeGoalArgs skips empty segments and scales k/m budgets", () => {
		expect(composeGoalArgs(["", "tests pass", "", "1.5m"])).toBe("--budget-tokens 1500000 Done when: tests pass");
		expect(composeGoalArgs(["ship", "", "no breaking changes", "250k"])).toBe(
			"--budget-tokens 250000 ship. Constraints: no breaking changes",
		);
	});
});

describe("property tests for goal parsers and stall normalization", () => {
	it("parseGoalArgs never throws and produces positive budgets when kind is goal", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 120 }), (input) => {
				const res = parseGoalArgs(input);
				if (res.kind === "goal" && res.budget) {
					if (res.budget.tokens !== undefined) expect(res.budget.tokens).toBeGreaterThanOrEqual(1);
					if (res.budget.timeMs !== undefined) expect(res.budget.timeMs).toBeGreaterThan(0);
					if (res.budget.maxIdleTurns !== undefined) expect(res.budget.maxIdleTurns).toBeGreaterThanOrEqual(1);
				}
			}),
		);
	});

	it("normalizeReason is idempotent and nextReasonStreak counts only non-empty repeated reasons", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 80 }), (reason) => {
				const norm = normalizeReason(reason);
				expect(normalizeReason(norm)).toBe(norm);
				const s1 = nextReasonStreak(NO_STREAK, reason);
				const s2 = nextReasonStreak(s1, reason);
				if (norm === "") expect(s2).toEqual(NO_STREAK);
				else expect(s2).toEqual({ reason: norm, count: 2 });
			}),
		);
	});
});
