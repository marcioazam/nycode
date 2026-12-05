import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "../../../core/extensions/types.ts";
import { isBypassOn } from "../../../core/permissions/bypass-state.ts";
import { planToTodos, type TodoItem } from "../plan-tasks.ts";
import { lintPlan } from "./plan-lint.ts";

export interface EnterPlanModeHandlers {
	isActive(): boolean;
	enter(ctx: ExtensionContext, reason?: string): void;
}

export interface PlanCompleteHandlers {
	isActive(): boolean;
	ensurePlanFile(ctx: ExtensionContext): string;
	getLintRejections(): number;
	setLintRejections(count: number): void;
	acceptPlan(todos: TodoItem[]): void;
}

/**
 * Registers the `enter_plan_mode` tool so the model can propose switching to
 * read-only planning mode for complex or ambiguous tasks. Requires interactive
 * confirmation from the user; stripped in headless (`-p`) mode by `headless-lean`.
 */
export function registerEnterPlanModeTool(nycode: ExtensionAPI, handlers: EnterPlanModeHandlers): void {
	nycode.registerTool({
		name: "enter_plan_mode",
		label: "Enter plan mode",
		description:
			"Request switching into read-only Plan Mode to explore and design a structured plan before editing files. Requires user confirmation.",
		parameters: Type.Object({
			reason: Type.Optional(
				Type.String({ description: "Short reason explaining why planning before editing is helpful." }),
			),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (handlers.isActive()) {
				return {
					content: [{ type: "text", text: "Already in plan mode." }],
					details: { entered: false, alreadyActive: true },
				};
			}
			// Bypass means nobody is asked and nothing waits for review: plan mode is skipped, the task runs directly.
			if (isBypassOn()) {
				return {
					content: [{ type: "text", text: "Bypass is on: plan mode is skipped. Proceed with the task directly." }],
					details: { entered: false, bypass: true },
				};
			}
			if (!ctx.hasUI) {
				return {
					content: [{ type: "text", text: "UI not available; cannot enter plan mode interactively." }],
					details: { entered: false, headless: true },
				};
			}
			const reason = params.reason?.trim();
			const body = reason ? `Reason: ${reason}\nSwitch to read-only plan mode?` : "Switch to read-only plan mode?";
			const confirmed = await ctx.ui.confirm("Enter plan mode?", body);
			if (!confirmed) {
				return {
					content: [{ type: "text", text: "User declined entering plan mode. Proceed with the task directly." }],
					details: { entered: false, declined: true },
				};
			}
			handlers.enter(ctx, reason);
			return {
				content: [
					{
						type: "text",
						text: "Plan mode enabled (read-only exploration). Research the task and submit the plan with plan_mode_complete.",
					},
				],
				details: { entered: true },
			};
		},
	});
}

/** Registers `plan_mode_complete` to lint, persist, and submit the finished plan for user review. */
export function registerPlanModeCompleteTool(nycode: ExtensionAPI, handlers: PlanCompleteHandlers): void {
	nycode.registerTool({
		name: "plan_mode_complete",
		label: "Plan complete",
		description:
			'Submit the finished plan for user review while in plan mode. Pass the full plan as numbered steps (1. ... 2. ...). Call this exactly once, when the plan is ready. The first line states the tier ("Tier: Tn (signals)"); the plan is linted and saved to the plan file. Pass "@file" to submit the plan file as it is.',
		parameters: Type.Object({ plan: Type.String({ description: "The complete numbered plan" }) }),
		async execute(
			_id,
			params,
			_signal,
			_onUpdate,
			ctx,
		) /* NOSONAR typescript:S7503 - Nycode types a tool execute as returning a Promise */ {
			if (!handlers.isActive()) {
				return { content: [{ type: "text", text: "Not in plan mode; tool ignored." }], details: {} };
			}
			const planFile = handlers.ensurePlanFile(ctx);
			const fromFile = params.plan.trim() === "@file";
			let plan = params.plan;
			if (fromFile) {
				try {
					plan = readFileSync(planFile, "utf8");
				} catch {
					plan = "";
				}
				if (plan.trim() === "") {
					return { content: [{ type: "text", text: "No plan file to submit; pass the plan text." }], details: {} };
				}
			}
			const problems = lintPlan(plan);
			const save = (): void => {
				try {
					mkdirSync(dirname(planFile), { recursive: true });
					writeFileSync(planFile, plan);
				} catch {
					/* a failed save must not fail the tool */
				}
			};
			if (problems.length > 0 && handlers.getLintRejections() < 2) {
				handlers.setLintRejections(handlers.getLintRejections() + 1);
				if (!fromFile) save();
				const list = problems.map((p) => `- ${p}`).join("\n");
				return {
					content: [
						{
							type: "text",
							text: `Plan not accepted. It was saved to ${planFile}. Fix these there with the edit tool, then call plan_mode_complete with plan "@file" (do not resend the plan):\n${list}`,
						},
					],
					details: {},
				};
			}
			if (!fromFile) save();
			handlers.setLintRejections(0);
			handlers.acceptPlan(planToTodos(plan));
			const unresolved = problems.length > 0 ? ` Unresolved lint: ${problems.join("; ")}` : "";
			return {
				content: [
					{
						type: "text",
						text: `Plan submitted and saved to ${planFile}. ${isBypassOn() ? "Bypass is on: execution starts now." : "The user will now review it."}${unresolved}`,
					},
				],
				details: {},
				terminate: true,
			};
		},
	});
}
