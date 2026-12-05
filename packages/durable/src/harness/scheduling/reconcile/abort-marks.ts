/** Abort marks that committed records imply (spec §5.4, §5.5). */
import { INTENT_KEY } from "../../../session/keys.ts";
import type { TaskId } from "../../../types.ts";
import { decisionRegion, readLiveRecord, recordRead } from "../coordination/decision-region.ts";
import type { SchedulerState } from "../model/state.ts";
import { failedOutcome } from "../model/task-records.ts";
import type { AnyTaskRecord } from "../model/types.ts";
import { reloadScopes } from "../ownership/chain-loading.ts";
import { walkDown } from "../ownership/walks.ts";

/**
 * The abort marks committed records imply (spec §5.4, §5.5): every live foreground task below a live owner with
 * cancellation intent, which is its nearest one (a walk down from each owner with intent does not enter another,
 * whose own walk covers what is below it), and every other live task in the `on` of a `failFast` waiter one of whose
 * tasks failed. A cascade from an abandoned owner passes its `restart` reason on; any other intent marks, or upgrades
 * a `restart` mark, as a request. Collected first, so a request wins over a `restart` mark of the same pass. Derived
 * again on every pass, as loading edges can reveal a cancelled owner. Takes the `failFast` checks once its decision
 * stands.
 */
export async function deriveMarks(
	s: SchedulerState,
): Promise<Map<TaskId, { readonly record: AnyTaskRecord; readonly reason: "restart" | undefined }>> {
	// Terminal tasks in a checked `on`, read from Storage: each one's outcome is final.
	const ended = new Map<TaskId, AnyTaskRecord | null>();
	for (;;) {
		const plan = await decisionRegion(s, () => planMarks(s, ended), reloadScopes(s));
		if (plan.kind === "missing") {
			for (const id of plan.missing) ended.set(id, (await s.session.lineStorage.task(id, s.context)) ?? null);
			continue;
		}
		for (const id of plan.checked) s.failFastChecks.delete(id);
		return plan.marks;
	}
}

/** `deriveMarks()`' decision region; the `failFast` members it needs from Storage first, when `ended` lacks them. */
function planMarks(
	s: SchedulerState,
	ended: ReadonlyMap<TaskId, AnyTaskRecord | null>,
):
	| { readonly kind: "missing"; readonly missing: readonly TaskId[] }
	| {
			readonly kind: "marks";
			readonly marks: Map<TaskId, { readonly record: AnyTaskRecord; readonly reason: "restart" | undefined }>;
			readonly checked: readonly TaskId[];
	  } {
	const marks = new Map<TaskId, { readonly record: AnyTaskRecord; readonly reason: "restart" | undefined }>();
	// A mark rewrites the whole record, so the record it copies is read as a task record, keyed: a commit of the task
	// that is not published yet makes the region wait and run again, rather than stage a mark over a stale checkpoint.
	const mark = (found: AnyTaskRecord, reason: "restart" | undefined): void => {
		// `found` comes from the live mirror, which a region read does not change: the record is there.
		const record = readLiveRecord(s, found.id)!;
		const staged = marks.get(record.id);
		if (staged !== undefined && staged.reason === undefined) return;
		if (record.abortRequested && (record.abortReason === undefined || reason !== undefined)) return;
		marks.set(record.id, { record, reason });
	};
	recordRead(s, INTENT_KEY);
	for (const id of s.intent) {
		// `intent` holds only live tasks (`trackRecord` keeps it in step with `live`).
		const owner = readLiveRecord(s, id)!;
		// Only an owner abandoned after a restart, and nothing else, passes its reason on.
		const restart = owner.abortReason === "restart" && !failedOutcome(owner);
		for (const { node, live } of walkDown(s, id, { enter: (below) => !s.intent.has(below) })) {
			if (live !== undefined && !node.background) mark(live, restart ? "restart" : undefined);
		}
	}
	const checked = [...s.failFastChecks];
	const missing: TaskId[] = [];
	for (const id of checked) {
		const waiter = readLiveRecord(s, id);
		if (waiter?.state.status !== "waiting") continue;
		let failed = false;
		for (const member of waiter.state.on) {
			const record = readLiveRecord(s, member) ?? ended.get(member);
			if (record === undefined) missing.push(member);
			else if (record !== null && failedOutcome(record)) failed = true;
		}
		if (!failed) continue;
		// Every other live task: the failed one keeps its own outcome.
		for (const member of waiter.state.on) {
			const record = readLiveRecord(s, member);
			if (record !== undefined && !failedOutcome(record)) mark(record, undefined);
		}
	}
	return missing.length > 0 ? { kind: "missing", missing } : { kind: "marks", marks, checked };
}
