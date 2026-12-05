/**
 * End-of-turn todo check (todo.sync only). One block per user turn, from `agent_before_settle`.
 *
 * Block when the turn ran >= MIN_CALLS tool calls, the list did not change and an item is open (pending/in_progress;
 * blocked is deferred). The message offers three exits: complete/fail, block/cancel, or `todo confirm`.
 * A1 nudge (plan execution): the model closed its own (unlinked) items but no linked plan step advanced; it runs
 * with plan steps linked, i.e. after approval. Plan mode itself (planning, read-only) is skipped by both, because
 * an enabled `plan-mode` entry means no execution is happening yet.
 * Skips: subagent, plan mode, a completion-gate/plan-gate block already in this turn, this check already fired.
 */
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { readTodoTurnState, type TodoSyncItem } from "../_shared/events/plan-mode-state.ts";
import { readTodoSyncEnabled } from "./stale-reminder.ts";
import { isOpen, listChangedSince, modelOwnClosedWithoutStepAdvance, toStatus } from "./status.ts";

export const TURN_CHECK_TYPE = "todo-turn-check";
const MIN_CALLS = 3;
const MAX_LISTED = 8;

type LooseRecord = Record<string, unknown>;
type Decision = { kind: "list" | "step"; message: string } | undefined;

const isRecord = (v: unknown): v is LooseRecord => typeof v === "object" && v !== null;

const isUser = (e: LooseRecord): boolean => isRecord(e.message) && e.type === "message" && e.message.role === "user";

const blocksOf = (e: LooseRecord): LooseRecord[] => {
	if (e.type !== "message" || !isRecord(e.message) || e.message.role !== "assistant") return [];
	if (!Array.isArray(e.message.content)) return [];
	return e.message.content.filter(isRecord);
};

/** Items of the last todo snapshot written before `index`. */
function itemsBefore(branch: readonly LooseRecord[], index: number): TodoSyncItem[] {
	const snap = branch.slice(0, index).findLast((e) => e.type === "custom" && e.customType === "nycode:todo");
	const rawTodos = snap && isRecord(snap.data) && Array.isArray(snap.data.todos) ? snap.data.todos : [];
	const out: TodoSyncItem[] = [];
	for (const raw of rawTodos) {
		if (!isRecord(raw) || typeof raw.id !== "number" || !Number.isFinite(raw.id)) continue;
		out.push({
			id: raw.id,
			text: String(raw.text ?? ""),
			status: toStatus(raw.status),
			...(typeof raw.planStep === "number" ? { planStep: raw.planStep } : {}),
		});
	}
	return out;
}

/** Pure decision over the branch, the drafts of this settle and the current items. */
export function decideTurnCheck(
	branch: readonly LooseRecord[],
	drafts: readonly LooseRecord[],
	items: readonly TodoSyncItem[],
): Decision {
	let start = 0;
	let planMode = false;
	for (const [i, entry] of branch.entries()) {
		if (isUser(entry)) start = i + 1;
		if (entry.type === "custom" && entry.customType === "plan-mode") {
			planMode = isRecord(entry.data) && entry.data.enabled === true;
		}
	}
	if (planMode) return undefined;
	const turn = [...branch.slice(start), ...drafts];
	const marked = (type: string) =>
		turn.some((e) => e.customType === type && (e.type === "custom" || e.type === "custom_message"));
	if (marked("completion-gate") || marked("plan-gate") || marked(TURN_CHECK_TYPE)) return undefined;

	const calls = turn.flatMap(blocksOf).filter((b) => b.type === "toolCall");
	const confirmed = calls.some((b) => b.name === "todo" && isRecord(b.arguments) && b.arguments.action === "confirm");
	if (confirmed) return undefined;

	if (modelOwnClosedWithoutStepAdvance(itemsBefore(branch, start), items)) {
		return {
			kind: "step",
			message:
				"Todo check: you closed your own todo item(s) but no plan step advanced. If a plan step is done, complete its linked todo item (todo complete id=<n>) or write [DONE:n]; otherwise carry on.",
		};
	}
	if (calls.length < MIN_CALLS || listChangedSince(branch, start)) return undefined;
	// Plan-linked items advance with the plan (plan-gate covers execution), as the stale reminder does.
	const open = items.filter((t) => isOpen(t.status) && t.planStep === undefined);
	if (open.length === 0) return undefined;
	const lines = open.slice(0, MAX_LISTED).map((t) => `#${t.id} [${t.status}] ${t.text.slice(0, 60)}`);
	if (open.length > MAX_LISTED) lines.push(`+${open.length - MAX_LISTED} more`);
	return {
		kind: "list",
		message: `Todo check: this turn ran ${calls.length} tool calls and the todo list did not change. Open items:\n${lines.join("\n")}\nBefore you stop, do one of: complete or fail an item; block or cancel it (deferred); or call \`todo confirm\` if the list is already right. This check fires once per turn.`,
	};
}

/** Registers the check; a no-op in subagents and unless todo.sync is on. */
export function registerTurnCheck(nycode: ExtensionAPI): void {
	if (process.env.NYCODE_SUBAGENT === "1") return;
	nycode.on("agent_before_settle", (event, ctx) => {
		try {
			if (!readTodoSyncEnabled(nycode)) return;
			const state = readTodoTurnState(nycode.events);
			if (!state) return;
			const decision = decideTurnCheck(
				ctx.sessionManager.getBranch() as unknown as LooseRecord[],
				event.entries as unknown as LooseRecord[],
				state.items,
			);
			if (!decision) return;
			return {
				entries: [
					...event.entries,
					{ type: "custom", customType: TURN_CHECK_TYPE, data: { kind: decision.kind } },
					{ type: "custom_message", customType: TURN_CHECK_TYPE, content: decision.message, display: true },
				],
				continue: true,
			};
		} catch {
			return; // fail open: never traps the session
		}
	});
}
