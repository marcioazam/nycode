/** Guards of the runtime's reads and commits: they fail once the invocation ended. */
import type { Context } from "@nycode/chord/context";
import type { SessionImpl } from "../../../session/session.ts";
import type { Transaction } from "../../../session/transaction.ts";
import type { CommitOptions, DocumentWatch } from "../../../session-types.ts";
import type { JsonObject } from "../../../types.ts";
import { closedError } from "../../util.ts";
import { decisionRegion, readLiveRecord } from "../coordination/decision-region.ts";
import { endedError } from "../invocation/lifecycle.ts";
import type { SchedulerState } from "../model/state.ts";
import { isRunning } from "../model/task-records.ts";
import type { ErasedRunningTask, Invocation } from "../model/types.ts";

/** Overloaded Session method bound for forwarding an argument list unchanged. */
export function sessionMethod(
	session: SessionImpl,
	name: "snapshot" | "snapshotAsOf" | "watchDoc",
): (...args: readonly unknown[]) => Promise<unknown> {
	// Cast: no signature types a forward of the argument list of an overloaded method; the caller restores the overloads.
	return (session[name] as (...args: readonly unknown[]) => Promise<unknown>).bind(session);
}

/** Run a committed-state read unless the invocation has ended. */
export async function readUnlessEnded<T>(invocation: Invocation, read: () => Promise<T>): Promise<T> {
	if (invocation.ended) throw endedError(invocation);
	return read();
}

/** Commit after rereading the task on the line and gating the invocation. */
export function commitGated<T>(
	s: SchedulerState,
	invocation: Invocation,
	change: (tx: Transaction, current: ErasedRunningTask) => T | Promise<T>,
	context: Context,
	options?: CommitOptions,
): Promise<T> {
	if (invocation.ended) return Promise.reject(endedError(invocation));
	return s.session.commitWith(
		async (tx) => {
			if (invocation.ended) throw endedError(invocation);
			if (s.closing) throw closedError(s.session);
			const current = await decisionRegion(s, () => {
				const found = readLiveRecord(s, invocation.taskId);
				if (found === undefined) throw new Error(`Task ${invocation.taskId} is terminal`);
				if (!isRunning(found)) throw new Error(`Task ${invocation.taskId} is ${found.state.status}`);
				if (invocation.mode === "run" && found.abortRequested) {
					throw new Error(`Task ${invocation.taskId} has a durable abort mark`);
				}
				return found;
			});
			// The step that ends it may have run while the region waited.
			if (invocation.ended) throw endedError(invocation);
			return change(tx, current);
		},
		context,
		{ conversationId: invocation.conversationId, taskId: invocation.taskId },
		options,
	);
}

export async function watchDocument(
	s: SchedulerState,
	invocation: Invocation,
	args: readonly unknown[],
): Promise<DocumentWatch<JsonObject> | undefined> {
	if (invocation.ended) throw endedError(invocation);
	// Cast: the overloads of `watchDoc` give each token kind the same watch of its document's JSON object.
	const watch = (await sessionMethod(s.session, "watchDoc")(...args)) as DocumentWatch<JsonObject> | undefined;
	if (watch === undefined) return undefined;
	if (invocation.ended) {
		void watch.stop();
		throw endedError(invocation);
	}
	invocation.watches.add(watch);
	void watch.closed.then(() => invocation.watches.delete(watch));
	return watch;
}
