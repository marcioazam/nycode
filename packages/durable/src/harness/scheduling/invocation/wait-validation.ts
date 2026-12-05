/** Validation of a wait: existing tasks, `failFast` ownership, no wait-for cycle. */
import type { Transaction } from "../../../session/transaction.ts";
import type { TaskId } from "../../../types.ts";
import { decisionRegion, readLiveRecord } from "../coordination/decision-region.ts";
import { overlayOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import type { AnyTaskRecord, ErasedRunningTask, Invocation, Overlay } from "../model/types.ts";
import { loadScopes, reloadScopes } from "../ownership/chain-loading.ts";
import { walkDown } from "../ownership/walks.ts";

/**
 * A wait names existing tasks, and `failFast` only tasks the waiter owns. It may not close a cycle in the wait-for
 * graph, whose edges run from each task to what it waits on and to its live ordinary owned work (spec §5.5); waiting
 * on itself or on an owner holding it are the shortest such cycles. An abort handler cannot wait.
 *
 * Invariant: the wait-for graph is acyclic. Only a wait adds an edge between existing tasks, as a new task has only
 * incoming edges, so checking each wait maintains it.
 */
export async function validateWait(
	s: SchedulerState,
	tx: Transaction,
	invocation: Invocation,
	current: ErasedRunningTask,
	on: readonly TaskId[],
	policy: string,
): Promise<void> {
	if (invocation.mode === "abort") throw new Error(`Abort handler of task ${current.id} cannot wait`);
	// Owned work is found by walks down, which need the chains of every live task loaded.
	await loadScopes(s, false);
	// Tasks in `on` that are not live, read from Storage: terminal, or missing.
	const ended = new Map<TaskId, AnyTaskRecord | null>();
	for (;;) {
		const checked = await decisionRegion(
			s,
			() => checkWait(s, current, on, policy, overlayOf(tx), ended),
			reloadScopes(s),
		);
		if (checked === undefined) return;
		if (checked.kind === "missing") {
			for (const id of checked.missing) ended.set(id, (await s.session.lineStorage.task(id, s.context)) ?? null);
			continue;
		}
		throw checked.error;
	}
}

/**
 * `validateWait()`'s decision region: why the wait is refused, `undefined` when it may be stored, or the tasks in
 * `on` it needs from Storage first, when `ended` lacks them.
 */
function checkWait(
	s: SchedulerState,
	current: ErasedRunningTask,
	on: readonly TaskId[],
	policy: string,
	overlay: Overlay,
	ended: ReadonlyMap<TaskId, AnyTaskRecord | null>,
):
	| { readonly kind: "missing"; readonly missing: readonly TaskId[] }
	| { readonly kind: "refused"; readonly error: Error }
	| undefined {
	const targets: TaskId[] = [];
	const missing: TaskId[] = [];
	for (const id of on) {
		const member = overlay.tasks.get(id) ?? readLiveRecord(s, id) ?? ended.get(id);
		if (member === undefined) {
			missing.push(id);
			continue;
		}
		if (member === null) return { kind: "refused", error: new Error(`Task ${id} does not exist`) };
		if (policy === "failFast" && member.owner !== current.id) {
			return {
				kind: "refused",
				error: new Error(`Task ${current.id} can wait failFast only on tasks it owns; ${id} is not one`),
			};
		}
		// A live child already holds the waiter (task-owned tasks are never background): waiting on it adds no edge. A
		// terminal task has no edges.
		if (member.state.status !== "terminal" && member.owner !== current.id) targets.push(id);
	}
	if (missing.length > 0) return { kind: "missing", missing };
	if (targets.length === 0) return undefined;
	const cycle = waitCycle(s, current.id, targets, overlay);
	if (cycle === undefined) return undefined;
	return {
		kind: "refused",
		error: new Error(
			`Task ${current.id} cannot wait on ${cycle[0]}: ${[current.id, ...cycle].join(" -> ")} is a wait cycle`,
		),
	};
}

/**
 * The path from a member of `on` back to `task` in the wait-for graph, if the wait would close a cycle (spec §5.1).
 * An edge X -> Y means X cannot settle before Y: Y is in the `on` of waiting X that is not abort-marked, or Y is live
 * ordinary owned work of X, which holds X as `completing`. Each task is visited once and each subtree walked once,
 * so a check is bounded by the live work it reaches. Part of a decision region: it records every record it reads.
 * Owned work is found by walks down, which need the chains of every live task loaded.
 */
function waitCycle(s: SchedulerState, task: TaskId, on: readonly TaskId[], overlay: Overlay): TaskId[] | undefined {
	const from = new Map<TaskId, TaskId | undefined>();
	const walked = new Set<TaskId>();
	const pending: TaskId[] = [];
	const reach = (id: TaskId, via: TaskId | undefined) => {
		if (from.has(id)) return;
		from.set(id, via);
		pending.push(id);
	};
	const path = (end: TaskId): TaskId[] => {
		const steps: TaskId[] = [];
		for (let at: TaskId | undefined = end; at !== undefined; at = from.get(at)) steps.unshift(at);
		return steps;
	};
	for (const id of on) reach(id, undefined);
	for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
		if (id === task) return path(id);
		const record = overlay.tasks.get(id) ?? readLiveRecord(s, id);
		if (record === undefined || record.state.status === "terminal") continue;
		// An abort-marked task waits only for its owned work, as abort runs bottom-up (`waitingOn`).
		if (record.state.status === "waiting" && !record.abortRequested) {
			for (const member of record.state.on) reach(member, id);
		}
		if (walked.has(id)) continue;
		walked.add(id);
		// Below a walked task the walk does not go again: its own walk covered what lies below.
		const found: TaskId[] = [];
		const walk = walkDown(s, id, { overlay, enter: (below) => !walked.has(below) });
		for (const { id: below, node, live } of walk) {
			if (live === undefined || node.background) continue;
			found.push(below);
			reach(below, id);
		}
		for (const below of found) walked.add(below);
	}
	return undefined;
}
