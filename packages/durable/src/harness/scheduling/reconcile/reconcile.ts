/** Reconcile pass: one commit that applies what committed records imply. */
import { resolveIdleWaiters, settleIdle } from "../contexts/idle-settlement.ts";
import { expireContexts, scheduleExpiry } from "../contexts/kept-contexts.ts";
import { decisionRegion } from "../coordination/decision-region.ts";
import { contextRetentionMs, failSession } from "../coordination/host-calls.ts";
import { scheduleWake } from "../coordination/triggers.ts";
import type { SchedulerState } from "../model/state.ts";
import { withAbortMark } from "../model/task-records.ts";
import { belowCancelled } from "../ownership/cancellation.ts";
import { loadScopes, reloadScopes } from "../ownership/chain-loading.ts";
import { deriveMarks } from "./abort-marks.ts";
import { finalizeCompleting } from "./finalize.ts";

/**
 * One commit that applies what committed records imply: abort marks below live owners with cancellation intent
 * (spec §5.4), `failFast` marks (spec §5.5), withdrawn queued inputs below cancelled owners, and the final terminal
 * record of every `completing` task whose ordinary owned work is gone. The durable records are the intent, so this
 * also repairs whatever a crash left unapplied. Resolves idle waiters that the loaded edges decide.
 */
export async function reconcilePass(s: SchedulerState): Promise<void> {
	s.reconcileScheduled = false;
	const work = reconcileWork(s);
	if (work) s.reconcilingWork++;
	try {
		await s.session.commitInternal(async (tx) => {
			if (s.closing) return;
			// A cascade scans the queued inputs, which waits for every unpublished commit: a request made before the scan
			// is covered by it, and none is published while the job holds the line after it.
			const cascade = s.cascadePending;
			const queued = await loadScopes(s, cascade);
			if (cascade) s.cascadePending = false;
			const marks = await deriveMarks(s);
			for (const { record, reason } of marks.values()) tx.setTask(withAbortMark(record, reason));
			const withdrawn = await decisionRegion(
				s,
				() => queued.filter((id) => belowCancelled(s, { kind: "conversation", conversation: id })),
				reloadScopes(s),
			);
			for (const id of withdrawn) await s.withdrawInputs(tx, id);
			await finalizeCompleting(s, tx);
		}, s.context);
	} catch (error) {
		// No extension code runs in this commit: a throw is a storage failure, a host callback, or a bug. None is fixed by
		// running the pass again, so it fails the Session, which reports it.
		failSession(s, error);
	}
	if (work) s.reconcilingWork--;
	scheduleWake(s);
	// Its commit's task changes were settled at their publication; a waiter that asked for this pass checks again, and
	// what its chain loads resolved can make any scope idle.
	if (s.tree.unknownsChanged) {
		settleIdle(s, undefined);
		return;
	}
	resolveIdleWaiters(s, undefined);
	// A pass checks expiry too, for hosts that decline the expiry timer.
	expireContexts(s, s.now(), contextRetentionMs(s));
	scheduleExpiry(s);
}

/** Whether a reconcile pass would have work: a cascade to derive, held outcomes to check, or `failFast` waits. */
export function reconcileWork(s: SchedulerState): boolean {
	return s.cascadePending || s.finalizeChecks.size > 0 || s.failFastChecks.size > 0;
}
