/** Aborting one task or a whole conversation. */
import { awaitWithContext, type Context } from "@nycode/chord/context";
import type { ConversationId, TaskId } from "../../../types.ts";
import { awaitPublished, decisionRegion } from "../coordination/decision-region.ts";
import { resolveDefinition } from "../dispatch/resolution.ts";
import { terminateTask } from "../invocation/step.ts";
import { conversationNode } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import { isRunnable, withAbortMark } from "../model/task-records.ts";
import type { Scope } from "../model/types.ts";
import { inScope } from "../ownership/cancellation.ts";
import { loadScopes, reloadScopes } from "../ownership/chain-loading.ts";
import { hasOwnedLive, walkDown } from "../ownership/walks.ts";
import { waitForIdle, waitForTask } from "./waiting.ts";

/**
 * Commit the abort mark, or settle a task that no registered definition can take as `orphaned` when nothing it owns
 * is live, then join the run invocation seen on the line; the commit listener signalled it. The abort invocation
 * starts once the task's ordinary owned work is gone. A `completing` task is only marked. A request replaces a
 * `restart` mark, so a task abandoned after a restart that waits for its definition is orphaned; with `keepRestart`,
 * as for an owner's own cleanup, such a task keeps its mark and waits on.
 */
export async function abortTask(
	s: SchedulerState,
	id: TaskId,
	context: Context,
	keepRestart = false,
): Promise<"marked" | "terminal"> {
	const marked = await s.session.commitWith(async (tx) => {
		const current = await tx.task(id);
		if (current === undefined) throw new Error(`Task ${id} does not exist`);
		if (current.state.status === "terminal") return { result: "terminal" as const };
		const invocation = s.invocations.get(id);
		// A restart-marked task has no run invocation; it only waits for its abort.
		if (keepRestart && current.abortReason === "restart") return { result: "marked" as const };
		if (invocation === undefined && isRunnable(current)) {
			await loadScopes(s, false);
			const owns = await decisionRegion(s, () => hasOwnedLive(s, id), reloadScopes(s));
			// Resolved once that decision stands, as it may run `migrate`.
			const resolution = owns ? undefined : resolveDefinition(s, current, s.registry.snapshot());
			if (resolution?.kind === "blocked") {
				await terminateTask(s, tx, current, { status: "orphaned", reason: resolution.reason });
				return { result: "marked" as const };
			}
		}
		if (!current.abortRequested || current.abortReason !== undefined) tx.setTask(withAbortMark(current));
		return { result: "marked" as const, run: invocation?.mode === "run" ? invocation : undefined };
	}, context);
	// The commit listener signalled the run; join it. A run that ignores its signal can outlive a failed Session,
	// which ends the wait instead.
	if (marked.run !== undefined) {
		await awaitWithContext(Promise.race([marked.run.done, s.session.failed]), context);
	}
	return marked.result;
}

/**
 * `Conversation.abort()`: in one commit, withdraw the queued inputs and mark every live non-background task that
 * ordinary traversal from the conversation reaches; resolves once the scope is idle. With `background`, traversal
 * crosses background boundaries, and the wait also covers every task it reached.
 */
export async function abortConversation(
	s: SchedulerState,
	conversationId: ConversationId,
	background: boolean,
	context: Context,
): Promise<void> {
	const reached = await s.session.commitWith(async (tx) => {
		await awaitPublished(s);
		const queued = await loadScopes(s, true);
		const scope: Scope = { kind: "conversation", conversation: conversationId };
		const reached: TaskId[] = [];
		const walk = walkDown(s, conversationNode(conversationId), { crossBackground: background });
		for (const { node, live } of walk) {
			if (live === undefined || (node.background && !background)) continue;
			reached.push(live.id);
			if (!live.abortRequested || live.abortReason !== undefined) tx.setTask(withAbortMark(live));
		}
		for (const id of queued) {
			if (inScope(s, { kind: "conversation", conversation: id }, scope, background) === true)
				await s.withdrawInputs(tx, id);
		}
		return reached;
	}, context);
	if (background) for (const id of reached) await waitForTask(s, id, context);
	await waitForIdle(s, conversationId, context);
}
