/** Diagnostics: index sizes, kept-context state and the inspection of live tasks. */

import type { RegistrySnapshot } from "../../extensions/types.ts";
import type { HarnessInspection, TaskInspection } from "../../types.ts";
import { awaitPublished } from "../coordination/decision-region.ts";
import { fitDefinition, waitingOn } from "../dispatch/resolution.ts";
import { isAsleep } from "../dispatch/wake.ts";
import type { SchedulerState } from "../model/state.ts";
import { erased, missingMigration } from "../model/task-definitions.ts";
import type { AnyTaskRecord } from "../model/types.ts";
import { loadScopes } from "../ownership/chain-loading.ts";
import { isInactive } from "../ownership/idle.ts";

/** Sizes of the ownership indexes, for tests that bound the scheduler's memory. */
export function measureIndexSizes(
	s: SchedulerState,
): Readonly<Record<"live" | "settled" | "edges" | "below" | "roots" | "unloaded" | "dropQueue" | "pins", number>> {
	let below = 0;
	for (const children of s.tree.below.values()) below += children.size;
	return {
		live: s.live.size,
		settled: s.tree.settled.size,
		edges: s.tree.edges.size,
		below,
		roots: s.tree.roots.size,
		unloaded: s.tree.unloaded.size,
		dropQueue: s.tree.dropQueue.size,
		pins: s.tree.pins.size,
	};
}

/**
 * The kept contexts' idle state, for tests (a diagnostic, computed on demand): how many are kept and how many are
 * idle, how many disagree with a full recompute (an idle period without `isInactive()`, or `isInactive()` without one; an
 * expiry order that differs from the idle periods, or is not sorted), and how many idle checks covered every scope.
 */
export function measureIdleState(
	s: SchedulerState,
): Readonly<Record<"contexts" | "idleContexts" | "idleMismatches" | "fullIdleChecks", number>> {
	let mismatches = 0;
	let idle = 0;
	for (const [conversationId, kept] of s.kept.contexts) {
		if (kept.idleSince !== undefined) idle++;
		if ((kept.idleSince !== undefined) !== isInactive(s, conversationId)) mismatches++;
		if (s.kept.idleOrder.get(conversationId) !== kept.idleSince) mismatches++;
	}
	let previous = Number.NEGATIVE_INFINITY;
	for (const [conversationId, idleSince] of s.kept.idleOrder) {
		if (idleSince < previous || s.kept.contexts.get(conversationId)?.idleSince !== idleSince) mismatches++;
		previous = idleSince;
	}
	return {
		contexts: s.kept.contexts.size,
		idleContexts: idle,
		idleMismatches: mismatches,
		fullIdleChecks: s.kept.fullIdleChecks,
	};
}

/**
 * Scheduling state and every live task with its derived state, read on the Session line. Runs no task code: a
 * pending migration shows as `ready` with `migrates`, and only a migration the scheduler already tried, or one that
 * cannot exist, shows as failed.
 */
export async function inspectScheduler(
	s: SchedulerState,
	snapshot: RegistrySnapshot,
): Promise<{ scheduling: HarnessInspection["scheduling"]; tasks: TaskInspection[] }> {
	await awaitPublished(s);
	await loadScopes(s, false);
	const tasks: TaskInspection[] = [];
	for (const record of s.live.values()) tasks.push({ record, state: inspectTask(s, record, snapshot) });
	const scheduling = s.closing ? "closing" : s.enabled ? "running" : "paused";
	return { scheduling, tasks };
}

function inspectTask(s: SchedulerState, record: AnyTaskRecord, snapshot: RegistrySnapshot): TaskInspection["state"] {
	if (s.invocations.has(record.id)) return { kind: "running" };
	if (record.state.status === "completing") return { kind: "completing" };
	const on = waitingOn(s, record);
	if (on.length > 0) return { kind: "waiting", on };
	if (isAsleep(s, record, s.now())) {
		const until = record.state.until;
		return until === undefined ? { kind: "sleeping" } : { kind: "sleeping", until };
	}
	const fit = fitDefinition(s, record, snapshot.task(record.kind));
	if (fit.kind === "blocked") return fit;
	if (fit.migrates && fit.task.definition.migrate === undefined) {
		return { kind: "blocked", reason: "migration_failed", error: missingMigration(record, erased(fit.task)) };
	}
	return { kind: "pending", migrates: fit.migrates };
}
