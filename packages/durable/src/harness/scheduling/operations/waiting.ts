/** Waiting for a task to settle or a scope to go idle. */
import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { ConversationId, TaskId } from "../../../types.ts";
import type { SettledTask } from "../../types.ts";
import { closedError } from "../../util.ts";
import { decisionRegion, readLiveRecord } from "../coordination/decision-region.ts";
import { scheduleReconcile } from "../coordination/triggers.ts";
import type { SchedulerState } from "../model/state.ts";
import { isIdle } from "../ownership/idle.ts";

export async function waitForTask(s: SchedulerState, id: TaskId, context: Context): Promise<SettledTask<JsonValue>> {
	// Check and register on the line so no terminal publication falls between them.
	const found = await s.session.readOnLine(async (storage) => {
		if (s.closing) throw closedError(s.session);
		if (await decisionRegion(s, () => readLiveRecord(s, id) !== undefined)) {
			return { promise: s.taskWaiters.add(id, context) };
		}
		const record = await storage.task(id, context);
		if (record === undefined) throw new Error(`Task ${id} does not exist`);
		// Cast: a task that is not live (`live` mirrors every committed non-terminal record) is terminal.
		return { promise: Promise.resolve(record as SettledTask<JsonValue>) };
	});
	return found.promise;
}

/**
 * Resolve when ordinary traversal from the conversation, or from every ownerless conversation, reaches no live
 * non-background task.
 */
export function waitForIdle(
	s: SchedulerState,
	conversationId: ConversationId | undefined,
	context: Context,
): Promise<void> {
	if (s.closing) return Promise.reject(closedError(s.session));
	if (isIdle(s, conversationId)) return Promise.resolve();
	scheduleReconcile(s);
	return s.idleWaiters.add(conversationId, context);
}
