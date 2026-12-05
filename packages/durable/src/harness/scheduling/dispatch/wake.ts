/** When the Session next needs a process: the wake, the sleep timer, due sleeps and gate wakes. */
import type { JsonValue } from "@nycode/chord/json";
import type { TaskState } from "../../../types.ts";
import type { RegistrySnapshot } from "../../extensions/types.ts";
import type { Wake } from "../../types.ts";
import { kick } from "../coordination/triggers.ts";
import { ON_WAKE, REGISTRY } from "../model/constants.ts";
import type { SchedulerState } from "../model/state.ts";
import { asleep } from "../model/task-records.ts";
import type { AnyTaskRecord } from "../model/types.ts";
import { reconcileWork } from "../reconcile/reconcile.ts";
import { fitDefinition, waitingOn } from "./resolution.ts";

/**
 * When the Session next needs a process: `active` while some task can run now or is running, `at` for the earliest
 * sleep not yet due. Synchronous, from memory; a task whose chain is not loaded yet counts as it would alone.
 */
export function computeWake(s: SchedulerState): Wake {
	// A read-only Harness runs nothing, so it never needs a process.
	if (s.readOnly) return { active: false };
	const now = s.now();
	// A reconcile pass with work to do is work too: it finalizes held outcomes and marks cascades, at open as
	// recovery. A process that dies before it lands must be woken again. A pass with nothing to do is not.
	const active = s.invocations.size > 0 || s.reconcilingWork > 0 || reconcileWork(s) || runsNow(s, now);
	// The earliest sleep not yet due: only `sleeping` holds sleeping tasks, so no pass visits every live task. A sleep
	// without `until` waits only for signals, which a delivery's commit wakes.
	let at: number | undefined;
	for (const id of s.sleeping) {
		// `sleeping` holds only live tasks (`trackRecord` keeps it in step with `live`).
		const record = s.live.get(id)!;
		if (isAsleep(s, record, now) && record.state.until !== undefined) {
			at = at === undefined ? record.state.until : Math.min(at, record.state.until);
		}
	}
	return at === undefined ? { active } : { active, at };
}

/** Whether a live task can run now: the scan `wake()` needs only while no invocation runs. */
function runsNow(s: SchedulerState, now: number): boolean {
	let snapshot: RegistrySnapshot | undefined;
	let snapshotFailed = false;
	for (const record of s.live.values()) {
		const state = record.state;
		if (state.status === "completing") continue;
		if (state.status === "waiting" && !record.abortRequested && waitingOn(s, record, true).length > 0) continue;
		if (isAsleep(s, record, now)) continue;
		// An abort invocation waits for the live work below it, which counts itself.
		if (record.abortRequested && waitingOn(s, record, true).length > 0) continue;
		// A task no definition can take waits for a registry change, except an abort-marked one, which is orphaned.
		if (!record.abortRequested || record.abortReason !== undefined) {
			if (snapshot === undefined && !snapshotFailed) {
				try {
					snapshot = s.registry.snapshot();
				} catch (error) {
					snapshotFailed = true;
					s.report(error, REGISTRY);
				}
			}
			if (snapshot !== undefined && fitDefinition(s, record, snapshot.task(record.kind)).kind === "blocked")
				continue;
		}
		return true;
	}
	return false;
}

/**
 * Keep the timer for the earliest sleep. It keeps the process alive, unlike the context expiry timer: a process with a
 * sleeping task has work left, such as a retry backoff. Rechecks the clock when it fires, so a wake before `until`
 * only arms it again.
 */
function armTimer(s: SchedulerState, at: number | undefined): void {
	if (s.wakeup.timer !== undefined && s.wakeup.timer.at === at) return;
	s.wakeup.timer?.disarm();
	s.wakeup.timer = undefined;
	if (at === undefined || s.closing) return;
	const disarm = s.timers.foreground(() => {
		s.wakeup.timer = undefined;
		wakeDue(s);
		kick(s);
	}, at - s.now());
	s.wakeup.timer = { at, disarm };
}

/** A sleeping record that cannot wake yet (`asleep()`), unless a gate wake runs it before its time. */
export function isAsleep(
	s: SchedulerState,
	record: AnyTaskRecord,
	now: number,
): record is AnyTaskRecord & {
	readonly state: Extract<TaskState<JsonValue, JsonValue>, { readonly status: "sleeping" }>;
} {
	return asleep(record, now) && !s.gateWakes.has(record.id);
}

/**
 * Wake a call parked at a gate, so its gates are asked again; a sleep whose deadline passed takes the deadline path
 * when reserved (`wokeBy()`). Other records are left alone.
 */
export function wakeGate(s: SchedulerState, record: AnyTaskRecord): void {
	if (!s.parkedAtGate(record)) return;
	s.gateWakes.add(record.id);
	s.runnable.add(record.id);
}

/** Make every sleeping task whose time has come a reservation candidate. */
export function wakeDue(s: SchedulerState): void {
	for (const id of s.sleeping) {
		// `sleeping` holds only live tasks (`trackRecord` keeps it in step with `live`).
		if (!isAsleep(s, s.live.get(id)!, s.now())) s.runnable.add(id);
	}
}

/** Offer the recomputed wake: arm the built-in timer, or tell `onWake` of a change. Runs in the microtask `scheduleWake` queued. */
export function deliverWake(s: SchedulerState): void {
	const wake = computeWake(s);
	if (s.onWake === undefined) {
		armTimer(s, s.enabled ? wake.at : undefined);
		return;
	}
	const last = s.wakeup.lastWake;
	if (last !== undefined && last.active === wake.active && last.at === wake.at) return;
	try {
		s.onWake(wake);
		// Only a delivered wake counts: after a throw, the next change or kick offers it again.
		s.wakeup.lastWake = wake;
	} catch (error) {
		s.report(error, ON_WAKE);
	}
}
