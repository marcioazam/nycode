import { existsSync, readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "../../../core/extensions/types.ts";
import { isBypassOn } from "../../../core/permissions/bypass-state.ts";
import { CANCEL_RULE, DONE_RULE } from "../../../core/plan/framing.ts";
import { PLAN_ENDED_NOTE, PLAN_RESET_CHOICE } from "../messages.ts";
import type { TodoItem } from "../plan-tasks.ts";

export interface PlanActionHost {
	getTodoItems(): TodoItem[];
	getPlanFile(): string;
	beginExecutionState(ctx: ExtensionContext): void;
	clearPlanFromTool(): void;
	shouldShowClearContext(): boolean;
	startFreshExecution?(ctx: ExtensionContext): void;
}

export const CLEAR_CONTEXT_CHOICE = "Clear context & execute";

interface BranchableSessionManager {
	getLeafId?: () => string | null;
	resetLeaf?: () => void;
}

function readApprovedPlan(planFile: string): string | undefined {
	if (!planFile || !existsSync(planFile)) return undefined;
	try {
		const content = readFileSync(planFile, "utf8").trim();
		return content.length > 0 ? content : undefined;
	} catch {
		return undefined;
	}
}

function buildExecutionMessage(
	todoItems: readonly TodoItem[],
	planFile: string,
	options?: { clearedContext?: boolean; approvedPlanText?: string },
): string {
	const planRef = planFile
		? `Follow the plan file ${planFile} (or materialize the plan file into the task's existing record if this project tracks plans in-repo) before changing code.`
		: "Follow the approved plan before changing code.";
	const firstStep = todoItems[0];
	const base = firstStep
		? `Execute the plan. Start with: ${firstStep.text}\n${DONE_RULE}\nThe plan steps are already in the todo list and follow the tags; do not add them again.\n${CANCEL_RULE}\n${planRef}\n${PLAN_ENDED_NOTE}`
		: `Execute the plan you just created.\n${PLAN_ENDED_NOTE}`;
	if (!options?.clearedContext) return base;

	const todoSummary =
		todoItems.length > 0
			? `\n\nApproved steps:\n${todoItems.map((item) => `${item.step}. ${item.text}`).join("\n")}`
			: "";
	const planBlock = options.approvedPlanText
		? `\n\n<approved_plan path="${planFile}">\n${options.approvedPlanText}\n</approved_plan>`
		: todoSummary;
	return `[CONTEXT CLEARED FOR PLAN EXECUTION]\nPrevious exploration stays preserved in the parent session branch.${planBlock}\n\n${base}`;
}

/** Leave plan mode and start a turn that executes the approved plan. */
export function startExecution(
	nycode: ExtensionAPI,
	ctx: ExtensionContext,
	host: PlanActionHost,
	options?: { clearedContext?: boolean; approvedPlanText?: string },
): void {
	host.beginExecutionState(ctx);
	const todoItems = host.getTodoItems();
	const planFile = host.getPlanFile();
	const execMessage = buildExecutionMessage(todoItems, planFile, options);
	nycode.sendMessage({ customType: "plan-mode-execute", content: execMessage, display: true }, { triggerTurn: true });
}

/**
 * Starts a clean branch in the session tree (keeping exploratory planning history intact
 * in the previous branch) and begins execution carrying the approved plan and todo items.
 */
export function clearContextAndExecute(
	nycode: ExtensionAPI,
	ctx: ExtensionContext,
	host: PlanActionHost,
): { previousLeafId: string | null; cleared: boolean } {
	const sm = ctx.sessionManager as unknown as BranchableSessionManager | undefined;
	const previousLeafId = sm?.getLeafId?.() ?? null;
	const approvedPlanText = readApprovedPlan(host.getPlanFile());
	let cleared = false;
	if (typeof sm?.resetLeaf === "function") {
		sm.resetLeaf();
		cleared = true;
	}
	startExecution(nycode, ctx, host, {
		clearedContext: cleared,
		...(approvedPlanText !== undefined ? { approvedPlanText } : {}),
	});
	return { previousLeafId, cleared };
}

/** Ask the user how to proceed after a plan is ready; under bypass nobody is asked and the plan executes at once. */
export async function promptPlanNextAction(
	nycode: ExtensionAPI,
	ctx: ExtensionContext,
	host: PlanActionHost,
): Promise<void> {
	if (isBypassOn()) {
		startExecution(nycode, ctx, host);
		return;
	}
	const todoItems = host.getTodoItems();
	const executeLabel = todoItems.length > 0 ? "Execute the plan (track progress)" : "Execute the plan";
	const choices = [
		executeLabel,
		...(host.shouldShowClearContext() ? [CLEAR_CONTEXT_CHOICE] : []),
		"Stay in plan mode",
		"Refine the plan",
	];
	const choice = await ctx.ui.select("Plan mode - what next?", choices);

	if (choice === PLAN_RESET_CHOICE && host.startFreshExecution) {
		host.startFreshExecution(ctx);
	} else if (choice === CLEAR_CONTEXT_CHOICE) {
		clearContextAndExecute(nycode, ctx, host);
	} else if (choice?.startsWith("Execute")) {
		startExecution(nycode, ctx, host);
	} else if (choice === "Refine the plan") {
		host.clearPlanFromTool();
		const refinement = await ctx.ui.editor("Refine the plan:", "");
		if (refinement?.trim()) {
			// A bare send throws (and is silently swallowed) while the agent is
			// streaming, so mid-stream invocations queue as a follow-up turn.
			nycode.sendUserMessage(refinement.trim(), ctx.isIdle() ? {} : { deliverAs: "followUp" });
		}
	}
}
