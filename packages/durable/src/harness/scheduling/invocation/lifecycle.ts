/** Creating and ending an in-memory invocation of a task. */
import { withAbortSignal } from "@nycode/chord/context";
import type { SchedulerState } from "../model/state.ts";
import { withCheckpoint } from "../model/task-records.ts";
import type { Invocation, RunnableTaskRecord } from "../model/types.ts";

export function endedError(invocation: Invocation): Error {
	return new Error(`Task ${invocation.taskId} invocation has ended`);
}

export function createInvocation(
	s: SchedulerState,
	record: RunnableTaskRecord,
	mode: "run" | "abort",
	extension: string | undefined,
): Invocation {
	const controller = new AbortController();
	const { promise: done, resolve: finish } = Promise.withResolvers<void>();
	const invocation: Invocation = {
		taskId: record.id,
		kind: record.kind,
		extension,
		conversationId: record.conversationId,
		mode,
		controller,
		links: record.startedAt === undefined ? record.links : undefined,
		context: withAbortSignal(controller.signal, s.context),
		record: withCheckpoint(record),
		watches: new Set(),
		timers: new Set(),
		ended: false,
		done,
		finish: () => finish(),
	};
	s.invocations.set(record.id, invocation);
	return invocation;
}

/** End an invocation: its runtime operations reject from now on, its signal aborts, its watches stop, and its task is free. */
export function endInvocation(s: SchedulerState, invocation: Invocation): void {
	if (invocation.ended) return;
	invocation.ended = true;
	if (s.invocations.get(invocation.taskId) === invocation) {
		s.invocations.delete(invocation.taskId);
		if (s.live.has(invocation.taskId)) s.runnable.add(invocation.taskId);
	}
	for (const watch of invocation.watches) void watch.stop();
	for (const disarm of invocation.timers) disarm();
	invocation.timers.clear();
	// Pending waits bound to the invocation, such as a tool's waitForTask(), reject with it.
	invocation.controller.abort(endedError(invocation));
}
