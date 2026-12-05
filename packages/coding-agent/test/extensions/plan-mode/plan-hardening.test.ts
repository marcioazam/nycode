// Regression and property tests for EXT31 plan-mode hardening (U02-EXT31-009..015).
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import {
	CLEAR_CONTEXT_CHOICE,
	type PlanActionHost,
	promptPlanNextAction,
} from "../../../src/extensions/plan-mode/actions/clear-context.ts";
import { lintPlan } from "../../../src/extensions/plan-mode/actions/plan-lint.ts";
import { drawerLines } from "../../../src/extensions/plan-mode/manage.ts";
import { PLAN_RESET_CHOICE } from "../../../src/extensions/plan-mode/messages.ts";
import {
	cleanStepText,
	numberedMarker,
	numberedStepText,
	restoredPlanState,
	type TodoItem,
} from "../../../src/extensions/plan-mode/plan-tasks.ts";
import { isSafeCommand } from "../../../src/extensions/plan-mode/policy/bash-allowlist.ts";
import { isPlanModeToolAllowed } from "../../../src/extensions/plan-mode/policy/tool-policy.ts";
import { PlanSection } from "../../../src/extensions/plan-mode/section.ts";
import { PlanTimes, spendSince, tableRow } from "../../../src/extensions/plan-mode/table.ts";
import type { UiTheme } from "../../../src/extensions/subagent/fleet-ui/panel.ts";
import { stripAnsi } from "./fake-nycode-api.ts";

const plainTheme: UiTheme = {
	fg: (_color, text) => text,
	bold: (text) => text,
};

describe("U02-EXT31-009: terminal sanitization in plan-mode drawer and section", () => {
	it("strips ANSI CSI, OSC, and C0 control sequences from drawer fields", () => {
		const item: TodoItem = {
			step: 1,
			text: "Step \x1b[31mred\x1b[0m\x1b]8;;https://evil.test\x07link\x1b]8;;\x07\r\nline",
			description: "Desc \x1b[2Jclear\x07bell",
			note: "Note \x1b[1mbold\x1b[0m\x08bs",
			completed: false,
			status: "blocked",
		};
		const lines = drawerLines(
			item,
			{
				state: "bloqueado\x1b[31m!",
				agent: "worker\x1b[32m-1\x07",
				file: "/tmp/plan\x1b[0m.md",
			},
			plainTheme,
			120,
		);
		const joined = lines.join("\n");
		expect(joined).not.toContain("\x1b");
		expect(joined).not.toContain("\x07");
		expect(joined).not.toContain("\r");
		expect(joined).toContain("Step red");
		expect(joined).toContain("Desc clear");
		expect(joined).toContain("Note bold");
		expect(joined).toContain("worker-1");
		expect(joined).toContain("/tmp/plan.md");
	});

	it("sanitizes todo.doing in PlanSection header rendering", () => {
		const section = new PlanSection();
		let factory: ((tui: unknown, theme: unknown) => { render(width: number): string[] }) | undefined;
		const ctx = {
			hasUI: true,
			ui: {
				setWidget: (_key: string, value: unknown) => {
					if (typeof value === "function") {
						factory = value as (tui: unknown, theme: unknown) => { render(width: number): string[] };
					}
				},
			},
			sessionManager: { getBranch: () => [] },
		} as unknown as ExtensionContext;
		try {
			section.update(ctx, [{ step: 1, text: "Run check", completed: false }], "plan", {
				todo: { done: 0, total: 1, doing: "inspect\x1b[2J\x1b]8;;https://evil.test\x07-bad\x07\r\nnext" },
			});
			const comp = factory?.({ requestRender() {} }, plainTheme);
			const rendered = (comp?.render(120) ?? []).join("\n");
			expect(rendered).not.toContain("\x1b[2J");
			expect(rendered).not.toContain("\x1b]");
			expect(rendered).not.toContain("\x07");
			expect(rendered).not.toContain("\r");
			expect(stripAnsi(rendered)).toContain("inspect-bad next");
		} finally {
			section.shutdown(ctx);
		}
	});
});

describe("U02-EXT31-011: unified promptPlanNextAction dispatch", () => {
	function makeActionFixtures(choice: string) {
		const sent: Array<{ customType: string; content: string }> = [];
		const nycode = {
			sendMessage: (msg: { customType: string; content: string }) => {
				sent.push(msg);
			},
			sendUserMessage: vi.fn(),
		} as unknown as ExtensionAPI;
		const resetLeaf = vi.fn();
		const select = vi.fn(async () => choice);
		const ctx = {
			hasUI: true,
			isIdle: () => true,
			ui: { select, editor: vi.fn(async () => "") },
			sessionManager: { getLeafId: () => "leaf-1", resetLeaf },
		} as unknown as ExtensionContext;
		const startFreshExecution = vi.fn();
		const beginExecutionState = vi.fn();
		const host: PlanActionHost = {
			getTodoItems: () => [{ step: 1, text: "Update module", completed: false }],
			getPlanFile: () => "",
			beginExecutionState,
			clearPlanFromTool: vi.fn(),
			shouldShowClearContext: () => true,
			startFreshExecution,
		};
		return { nycode, ctx, host, sent, resetLeaf, select, startFreshExecution, beginExecutionState };
	}

	it("dispatches PLAN_RESET_CHOICE to host.startFreshExecution", async () => {
		const f = makeActionFixtures(PLAN_RESET_CHOICE);
		await promptPlanNextAction(f.nycode, f.ctx, f.host);
		expect(f.startFreshExecution).toHaveBeenCalledTimes(1);
		expect(f.resetLeaf).not.toHaveBeenCalled();
	});

	it("dispatches CLEAR_CONTEXT_CHOICE to clearContextAndExecute", async () => {
		const f = makeActionFixtures(CLEAR_CONTEXT_CHOICE);
		await promptPlanNextAction(f.nycode, f.ctx, f.host);
		expect(f.startFreshExecution).not.toHaveBeenCalled();
		expect(f.resetLeaf).toHaveBeenCalledTimes(1);
		expect(f.beginExecutionState).toHaveBeenCalledTimes(1);
		expect(f.sent[0]?.customType).toBe("plan-mode-execute");
		expect(f.sent[0]?.content).toContain("[CONTEXT CLEARED FOR PLAN EXECUTION]");
	});
});

describe("U02-EXT31-012: plan-lint mixed fences and reversed AC ranges", () => {
	it("does not close a backtick fence on an inner tilde fence", () => {
		const plan = [
			"Tier: T0 (small)",
			"1. Document markdown example",
			"```markdown",
			"~~~",
			"TODO: literal example inside outer backtick fence",
			"~~~",
			"```",
			"- check: vitest run",
		].join("\n");
		const problems = lintPlan(plan);
		expect(problems.some((p) => p.includes("placeholder"))).toBe(false);
	});

	it("covers acceptance criteria listed in reversed range order (AC3-AC1)", () => {
		const plan = [
			"Tier: T1 (feature)",
			"## Criteria",
			"- AC1: When requested, the tool SHALL return JSON.",
			"- AC2: When invalid, the tool SHALL reject input.",
			"- AC3: When aborted, the tool SHALL stop cleanly.",
			"## Tasks",
			"1. Implement validation (AC3-AC1)",
			"- check: vitest run",
		].join("\n");
		const problems = lintPlan(plan);
		expect(problems.some((p) => p.includes("not covered"))).toBe(false);
	});
});

describe("U02-EXT31-013: spendSince, waiting row state, and PlanSection.restore", () => {
	it("ignores session entries with invalid or NaN timestamps in spendSince", () => {
		const entries = [
			{
				type: "message",
				timestamp: "not-a-valid-date",
				message: { role: "assistant", usage: { totalTokens: 500, cost: { total: 0.5 } } },
			},
			{
				type: "message",
				timestamp: "2026-12-04T12:00:00.000Z",
				message: { role: "assistant", usage: { totalTokens: 120, cost: { total: 0.02 } } },
			},
		];
		const result = spendSince(entries, Date.parse("2026-12-04T11:00:00.000Z"));
		expect(result).toEqual({ tokens: 120, cost: 0.02 });
	});

	it("renders waiting label without corrupting task text containing 'pausado'", () => {
		const item: TodoItem = { step: 1, text: "Retomar serviço pausado no cluster", completed: false };
		const row = tableRow(item, plainTheme, 120, new PlanTimes(), 1_000, false, 1, { waiting: true });
		expect(row).toContain("em espera");
		expect(row).toContain("Retomar serviço pausado no cluster");
	});

	it("rejects persisted marks whose status is not 'skipped' in PlanSection.restore", () => {
		const section = new PlanSection();
		section.restore(
			{
				marks: [
					[1, { status: "skipped", note: "ok" }],
					[2, { status: "blocked", note: "should be ignored" }],
					[3.5, { status: "skipped", note: "non-integer step" }],
				],
				paused: false,
			},
			true,
		);
		expect(section.exportMarks()).toEqual([[1, { status: "skipped", note: "ok" }]]);
	});
});

describe("U02-EXT31-015: restoredPlanState validation and root-dir tool policy", () => {
	it("rejects todo lists with malformed status, non-finite step, or wrong optional field types", () => {
		const valid = restoredPlanState({
			enabled: true,
			executing: false,
			todos: [{ step: 1, text: "Check", completed: false, status: "skipped", note: "n/a" }],
		});
		expect(valid.todos).toHaveLength(1);

		const badStatus = restoredPlanState({
			todos: [{ step: 1, text: "Check", completed: false, status: "unknown" }],
		});
		expect(badStatus.todos).toBeUndefined();

		const badStep = restoredPlanState({
			todos: [{ step: Number.NaN, text: "Check", completed: false }],
		});
		expect(badStep.todos).toBeUndefined();

		const badDoing = restoredPlanState({
			todos: [{ step: 1, text: "Check", completed: false, doing: "yes" }],
		});
		expect(badDoing.todos).toBeUndefined();
	});

	it("denies writes to nonexistent top-level paths without slicing the first character", () => {
		const verdict = isPlanModeToolAllowed("write", { path: "/nonexistent-ext31-root-file.md" }, "/tmp/plans-dir");
		expect(verdict.ok).toBe(false);
	});
});

describe("EXT31 plan-mode property tests (fast-check)", () => {
	it("isSafeCommand rejects unquoted command substitution and output redirection", () => {
		const safeArg = fc.stringMatching(/^[a-zA-Z0-9._/-]{1,12}$/).filter((s) => !s.startsWith("-"));
		fc.assert(
			fc.property(safeArg, fc.constantFrom("$(id)", "`id`", "> /tmp/out", ">> /tmp/out"), (arg, danger) => {
				expect(isSafeCommand(`ls ${arg} ${danger}`)).toBe(false);
			}),
			{ numRuns: 80 },
		);
	});

	it("numberedMarker, numberedStepText, and cleanStepText never throw and enforce 50-char cut", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 120 }), (line) => {
				const marker = numberedMarker(line);
				const stepText = numberedStepText(line);
				if (!marker) expect(stepText).toBeUndefined();
				const cut = cleanStepText(line, true);
				expect(cut.length).toBeLessThanOrEqual(50);
			}),
			{ numRuns: 100 },
		);
	});

	it("drawerLines never emits raw ESC, BEL, or CR under plain theme", () => {
		fc.assert(
			fc.property(
				fc.string({ maxLength: 80 }),
				fc.string({ maxLength: 80 }),
				fc.string({ maxLength: 40 }),
				(text, note, agent) => {
					const lines = drawerLines(
						{ step: 1, text, note, completed: false },
						{ state: "pendente", agent },
						plainTheme,
						80,
					);
					const joined = lines.join("\n");
					expect(joined).not.toContain("\x1b");
					expect(joined).not.toContain("\x07");
					expect(joined).not.toContain("\r");
				},
			),
			{ numRuns: 80 },
		);
	});

	it("lintPlan never throws on arbitrary multi-line strings with fences", () => {
		const lineArb = fc.oneof(
			fc.constantFrom("Tier: T0 (a)", "Tier: T2 (b)", "```", "~~~", "1. Step", "- AC1: SHALL work", "TODO"),
			fc.string({ maxLength: 60 }),
		);
		fc.assert(
			fc.property(fc.array(lineArb, { maxLength: 25 }), (lines) => {
				const problems = lintPlan(lines.join("\n"));
				expect(Array.isArray(problems)).toBe(true);
			}),
			{ numRuns: 80 },
		);
	});
});
