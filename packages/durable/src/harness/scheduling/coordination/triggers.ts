/** Triggers that start a scheduler pass later: reconcile, wake recomputation and reservation (kick). */
import type { SchedulerState } from "../model/state.ts";

export function scheduleReconcile(s: SchedulerState): void {
	// A read-only reconcile could only fail: what it writes is refused, and its own commits fail the Session.
	if (s.reconcileScheduled || s.closing || s.readOnly) return;
	s.reconcileScheduled = true;
	queueMicrotask(() => void s.hooks.reconcile());
}

export function kick(s: SchedulerState): void {
	scheduleWake(s);
	s.dirty = true;
	if (s.draining || !s.enabled || s.closing) return;
	s.draining = true;
	// Never commit synchronously from a commit or registry listener.
	queueMicrotask(() => void s.hooks.drain());
}

/**
 * Recompute the wake in a microtask the line never waits for, with no order relative to host commit listeners (one
 * already queued serves later changes too): `deliverWake` arms the built-in timer, or tells `onWake` of a change.
 */
export function scheduleWake(s: SchedulerState): void {
	if (s.wakeup.wakeScheduled || s.closing || s.readOnly) return;
	s.wakeup.wakeScheduled = true;
	queueMicrotask(() => {
		s.wakeup.wakeScheduled = false;
		if (s.closing) return;
		s.hooks.deliverWake();
	});
}
