/** Calls into the host (metrics, settings, listeners, Session failure) that must not throw into the scheduler. */
import type { Context } from "@nycode/chord/context";
import type { ReportTask } from "../../../types.ts";
import { DEFAULT_RESTART_LIMIT } from "../../documents/agent.ts";
import { SETTINGS, TELEMETRY } from "../model/constants.ts";
import type { SchedulerState } from "../model/state.ts";
import { installerOf } from "../model/task-definitions.ts";
import { aboutTask, type reportTask } from "../model/task-records.ts";

/**
 * Count a task in or out of `nycode.durable.tasks.active`. Commit observers count at a commit's publication, which must not
 * throw, so a throwing adapter is reported.
 */
export function countActive(s: SchedulerState, delta: 1 | -1, kind: string): void {
	try {
		s.activeMetric.add(delta, { task: kind });
	} catch (error) {
		s.report(error, TELEMETRY);
	}
}

/** Fail the Session, which reports it, for a throw in one of the scheduler's own commits; ignored once closing. */
export function failSession(s: SchedulerState, error: unknown, context?: Context): void {
	if (!s.closing) s.session.fail(error, context);
}

/** What a report about `task` says of it: the task, and the extension that installed its current definition. */
export function aboutCurrentTask(
	s: SchedulerState,
	task: Parameters<typeof reportTask>[0],
): {
	readonly task: ReportTask;
	readonly extension?: string;
} {
	let extension: string | undefined;
	try {
		const snapshot = s.registry.snapshot();
		extension = installerOf(snapshot, snapshot.task(task.kind));
	} catch {
		// A registry that throws is reported where it is read for scheduling; a report goes out without the name.
	}
	return aboutTask(task, extension);
}

/** `settings.restartLimit`, or the default when the host's settings throw. */
export function restartLimit(s: SchedulerState): number {
	try {
		return s.settings().restartLimit;
	} catch (error) {
		s.report(error, SETTINGS);
		return DEFAULT_RESTART_LIMIT;
	}
}

/**
 * `settings.contextRetentionMs`, or 0 when the host's settings throw. Kept contexts are only a cache, so dropping them
 * is safe, while a throw here would escape commit listeners, reconciliation, and the expiry timer.
 */
export function contextRetentionMs(s: SchedulerState): number {
	try {
		return s.settings().contextRetentionMs;
	} catch (error) {
		s.report(error, SETTINGS);
		return 0;
	}
}

export function notifyBlocked(s: SchedulerState): void {
	for (const listener of [...s.blockedListeners]) {
		try {
			listener();
		} catch (error) {
			s.report(error, { kind: "listener_error" });
		}
	}
}
