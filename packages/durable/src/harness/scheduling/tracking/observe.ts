/** Commit listener: applies a publication's task, conversation and submission changes to the scheduler. */
import type { ObservedCommit } from "../../../session/publication/commit-publisher.ts";
import type { ConversationId, TaskId } from "../../../types.ts";
import { settleIdle } from "../contexts/idle-settlement.ts";
import { advanceContexts } from "../contexts/kept-contexts.ts";
import { kick, scheduleReconcile } from "../coordination/triggers.ts";
import { conversationNode, parentOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import { cancellationIntent, failedOutcome, isSettled, parked } from "../model/task-records.ts";
import type { AnyTaskRecord } from "../model/types.ts";
import { belowCancelled } from "../ownership/cancellation.ts";
import { edgeOf, isKnown, knownNode, setEdge, sweepDropped } from "../ownership/tree-index.ts";
import { trackRecord } from "./track.ts";

export function observeCommit(s: SchedulerState, publication: ObservedCommit): void {
	// A commit held in memory changes documents only.
	if (publication.kind === "memory") return;
	advanceContexts(s, publication);
	const updated: AnyTaskRecord[] = [];
	const failed: TaskId[] = [];
	let changed = false;
	// The conversations whose idleness the commit's task changes can change; undefined when a chain is not known.
	let dirty: Set<ConversationId> | undefined = new Set();
	// Edges first, so the tasks a commit creates in a new conversation hang from it.
	for (const change of publication.changes) {
		if (change.type === "conversation" && !s.tree.edges.has(change.value.id)) {
			setEdge(s, change.value.id, change.value.owner?.taskId ?? null);
		}
	}
	for (const change of publication.changes) {
		if (change.type !== "task") continue;
		changed = true;
		const record = change.value;
		const previous = s.live.get(record.id);
		if (failedOutcome(record) && (previous === undefined || !failedOutcome(previous))) failed.push(record.id);
		trackRecord(s, previous, record);
		// Idleness counts live tasks, so only a task that became live or ended can change it, and the inactivity of kept
		// contexts also a task that parked or woke. Collected before `sweepDropped()`, which may forget the chain of a task
		// that ended.
		const liveness =
			previous === undefined || record.state.status === "terminal" || parked(previous) !== parked(record);
		if (liveness && dirty !== undefined && !addScopesAbove(s, record, dirty)) dirty = undefined;
		if (isSettled(record)) {
			s.failedMigrations.delete(record.id);
			s.failFastChecks.delete(record.id);
			s.taskWaiters.resolve(record.id, record);
			// Its owner may finalize now.
			scheduleReconcile(s);
			continue;
		}
		if (record.abortRequested && previous?.abortRequested !== true) {
			s.cascadePending = true;
			// Signal a run invocation of the newly marked task; its next step ends it. Abort listeners are task code, which
			// never runs inside a publication: the signal follows in a microtask, after host commit listeners.
			const invocation = s.invocations.get(record.id);
			if (invocation?.mode === "run") queueMicrotask(() => invocation.controller.abort());
		}
		// A request replacing a `restart` mark upgrades the marks of the work below.
		if (previous?.abortReason !== undefined && record.abortReason === undefined) s.cascadePending = true;
		const status = record.state.status;
		if (status === "completing" && previous?.state.status !== "completing") {
			if (cancellationIntent(record)) s.cascadePending = true;
			scheduleReconcile(s);
		}
		if (status === "waiting" && record.state.policy === "failFast" && previous?.state.status !== "waiting") {
			s.failFastChecks.add(record.id);
			scheduleReconcile(s);
		}
		// Its owners and place never change: what is above it is checked once, when it becomes live.
		if (previous === undefined) updated.push(record);
	}
	for (const id of failed) {
		for (const waiter of s.waiters.get(id) ?? []) {
			const state = s.live.get(waiter)?.state;
			if (state?.status === "waiting" && state.policy === "failFast") {
				s.failFastChecks.add(waiter);
				scheduleReconcile(s);
			}
		}
	}
	for (const change of publication.changes) {
		// A queued input below a cancelled owner is withdrawn, even after its cascade.
		if (change.type !== "submission" || change.value.status !== "queued" || change.value.type !== "input") continue;
		// Only an owner with cancellation intent withdraws it; a later intent's mark runs the cascade then.
		if (s.intent.size === 0) continue;
		const conversation = change.value.conversationId;
		if (!isKnown(s, conversationNode(conversation)) || belowCancelled(s, { kind: "conversation", conversation })) {
			s.cascadePending = true;
		}
	}
	for (const record of updated) {
		// Work created below a cancelled owner, even after its cascade, is aborted too.
		if (s.tree.unloaded.has(record.id)) scheduleReconcile(s);
		else if (!record.background && !record.abortRequested && belowCancelled(s, parentOf(record))) {
			s.cascadePending = true;
		}
	}
	// A cascade that a reservation or step found pending runs with the next commit of any kind.
	if (s.cascadePending) scheduleReconcile(s);
	sweepDropped(s);
	if (!changed) return;
	settleIdle(s, dirty);
	kick(s);
}

/**
 * Add the conversations above `record` to `scopes`: those whose idleness a change of it can change. False when an
 * owner edge or owner task on the way up is not known. A conversation already in `scopes` has everything above it
 * there too.
 */
function addScopesAbove(s: SchedulerState, record: AnyTaskRecord, scopes: Set<ConversationId>): boolean {
	// A child task lives in its owner's conversation, so the first conversation above a task is its own: the walk skips
	// the owner chain between, which made a change deep in a long chain cost its depth.
	let conversation = record.conversationId;
	while (!scopes.has(conversation)) {
		scopes.add(conversation);
		const owner = edgeOf(s, conversation);
		if (owner === undefined) return false;
		if (owner === null) return true;
		const node = knownNode(s, owner);
		if (node === undefined) return false;
		conversation = node.conversationId;
	}
	return true;
}
