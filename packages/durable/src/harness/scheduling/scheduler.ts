import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { Transaction } from "../../session/transaction.ts";
import type { ConversationId, TaskId } from "../../types.ts";
import type { RegistrySnapshot } from "../extensions/types.ts";
import type { SettledTask, Wake } from "../types.ts";
import { drainReservations } from "./dispatch/drain.ts";
import { blockedReasonOf } from "./dispatch/resolution.ts";
import { computeWake, deliverWake } from "./dispatch/wake.ts";
import { SchedulerState } from "./model/state.ts";
import type { BlockedReason, BlockedSubject, TaskSchedulerOptions } from "./model/types.ts";
import { abortConversation, abortTask } from "./operations/abort.ts";
import { inspectScheduler, measureIdleState, measureIndexSizes } from "./operations/inspection.ts";
import { joinInvocations, openScheduler, resumeScheduling } from "./operations/lifecycle.ts";
import { waitForIdle, waitForTask } from "./operations/waiting.ts";
import { membershipKeys } from "./ownership/membership-keys.ts";
import { reconcilePass } from "./reconcile/reconcile.ts";

/**
 * Durable task scheduler of one Harness.
 *
 * `live` mirrors every committed non-terminal task record: pending, running, waiting, sleeping, and completing. The
 * synchronous commit listener updates it on the Session line, so code running on the line reads exactly the committed
 * state from it.
 *
 * Tasks and conversations form one ownership tree (spec §5.5): a task's parent is its owner task, or its conversation;
 * a conversation's parent is its owner task, if any. Walks up that tree decide what reaches one task: a cancelling
 * owner, a scope. `below` lists the tree downward around live work, so what lies below one node is a walk down from
 * it: a task's live ordinary owned work, which holds its outcome as `completing` and delays its abort handler, a
 * scope's tasks, a cascade's reach. No pass visits every live task; the sets below hold each pass's candidates.
 *
 * The ownership indexes are bounded by live work: an owner edge and an ended task's ownership fields are kept only while
 * something is listed below them in `below`, so only the chains above live tasks are known, whole. Work that appears
 * later below a dropped node finds it unknown and loads its chain from storage again.
 *
 * Invariant: every task transition is decided and written by one callback serialized on the Session line. That covers
 * reservation, marks, runtime commits, finalization, and the step before each phase, which applies the precedence rules
 * and writes a fault or handover. Handlers and joins run off the line. An invocation ends inside the step that decides
 * its end, so a runtime commit it queued either lands before that decision or is rejected.
 *
 * Decisions stay serialized; their storage overlaps (group commit). The Session stores the commits of several jobs in
 * one call while the line runs on, and this memory changes only as each commit is published. So every decision reads
 * it in a decision region (`decisionRegion()`): synchronous, recording the keys it reads (a task's record, the live work
 * below a node, the cancellation intent set), staging nothing; when one of them has an unpublished writer, the region waits
 * for its publication and runs again, and only a region that read nothing unpublished is applied. Every commit writes
 * the memberships its task changes alter (`membershipKeys()`), so a walk that a pending commit would change waits.
 *
 * This class is the facade the Harness uses. The logic lives in the modules of this directory, as functions over one
 * `SchedulerState` (`model/state.ts`): `ownership/` (the ownership index and its walks), `tracking/` (the committed
 * mirror), `contexts/` (kept context ranges), `reconcile/` (abort marks and finalization), `dispatch/` (reservation,
 * wake, definition resolution), `invocation/` (running a task), `runtime/` (the `TaskRuntime` handlers receive) and
 * `operations/` (open, join, abort, wait, inspect).
 */
export class TaskScheduler {
	readonly #state: SchedulerState;

	constructor(options: TaskSchedulerOptions) {
		const state = new SchedulerState(options);
		state.hooks.reconcile = () => reconcilePass(state);
		state.hooks.drain = () => drainReservations(state);
		state.hooks.deliverWake = () => deliverWake(state);
		this.#state = state;
	}

	/** Provider sessions opened through task runtimes, which close releases. */
	get providerSessionIds(): Set<string> {
		return this.#state.providerSessionIds;
	}

	/**
	 * Load live tasks and change surviving `running` tasks back to `pending`, counting the restart. Dispatches nothing;
	 * a task cut off `settings.restartLimit` times ends when it is next reserved. Read-only, it only loads them: a
	 * `running` task stays as committed, running in another process.
	 */
	open(context: Context): Promise<void> {
		return openScheduler(this.#state, context);
	}

	/**
	 * Enable scheduling, and make sleeping tasks that are due runnable: a host wakeup, such as an alarm, calls this.
	 * Idempotent; the kick does nothing once closing.
	 */
	resume(): void {
		resumeScheduling(this.#state);
	}

	/**
	 * Why a live task cannot run here, if it cannot: its definition is missing, too old, or failed to migrate. A running
	 * task, an abort-marked one, and one holding its outcome are never blocked.
	 */
	blockedReason(record: BlockedSubject): BlockedReason | undefined {
		return blockedReasonOf(this.#state, record);
	}

	/** Call `listener` when blocked reasons may have changed without a commit: a registry change or a failed migration. */
	subscribeBlocked(listener: () => void): () => void {
		const listeners = this.#state.blockedListeners;
		listeners.add(listener);
		return () => listeners.delete(listener);
	}

	/**
	 * When the Session next needs a process: `active` while some task can run now or is running, `at` for the earliest
	 * sleep not yet due. Synchronous, from memory; a task whose chain is not loaded yet counts as it would alone.
	 */
	wake(): Wake {
		return computeWake(this.#state);
	}

	/**
	 * Signal every invocation and wait for them, then write the tasks they ran back as `pending` (`writeAtClose`), as a
	 * close is not a crash. Close calls this after every close listener has run, so waits, watches, and streams a task
	 * holds end with the Session's reason, not as cancelled by its signal.
	 */
	join(): Promise<void> {
		return joinInvocations(this.#state);
	}

	/**
	 * Commit the abort mark, or settle a task that no registered definition can take as `orphaned` when nothing it owns
	 * is live, then join the run invocation seen on the line; the commit listener signalled it. The abort invocation
	 * starts once the task's ordinary owned work is gone. A `completing` task is only marked. A request replaces a
	 * `restart` mark, so a task abandoned after a restart that waits for its definition is orphaned; with `keepRestart`,
	 * as for an owner's own cleanup, such a task keeps its mark and waits on.
	 */
	abort(id: TaskId, context: Context, keepRestart = false): Promise<"marked" | "terminal"> {
		return abortTask(this.#state, id, context, keepRestart);
	}

	waitForTask(id: TaskId, context: Context): Promise<SettledTask<JsonValue>> {
		return waitForTask(this.#state, id, context);
	}

	/**
	 * Resolve when ordinary traversal from the conversation, or from every ownerless conversation, reaches no live
	 * non-background task.
	 */
	waitForIdle(conversationId: ConversationId | undefined, context: Context): Promise<void> {
		return waitForIdle(this.#state, conversationId, context);
	}

	/**
	 * `Conversation.abort()`: in one commit, withdraw the queued inputs and mark every live non-background task that
	 * ordinary traversal from the conversation reaches; resolves once the scope is idle. With `background`, traversal
	 * crosses background boundaries, and the wait also covers every task it reached.
	 */
	abortConversation(conversationId: ConversationId, background: boolean, context: Context): Promise<void> {
		return abortConversation(this.#state, conversationId, background, context);
	}

	/**
	 * The ownership memberships a commit's task and conversation changes write (group commit §4.2), at its admission on
	 * the line: for each task created or made terminal, every node from its parent up to and including the nearest live
	 * task, or the root conversation, and then the roots too, conservatively, as a pending end may unlist the root a
	 * creation finds listed; for each conversation created under a task, that task; and the intent set when
	 * a change sets, upgrades, or clears a mark or a held or ended outcome other than `completed`. Loads the chains it
	 * walks; the nodes it installs stay until the commit is published.
	 */
	membershipKeys(tx: Transaction): readonly string[] | Promise<readonly string[]> {
		return membershipKeys(this.#state, tx);
	}

	/** Sizes of the ownership indexes, for tests that bound the scheduler's memory. */
	get indexSizes(): ReturnType<typeof measureIndexSizes> {
		return measureIndexSizes(this.#state);
	}

	/** The kept contexts' idle state, for tests (a diagnostic, computed on demand); see `measureIdleState`. */
	get idleState(): ReturnType<typeof measureIdleState> {
		return measureIdleState(this.#state);
	}

	/**
	 * Scheduling state and every live task with its derived state, read on the Session line. Runs no task code: a
	 * pending migration shows as `ready` with `migrates`, and only a migration the scheduler already tried, or one that
	 * cannot exist, shows as failed.
	 */
	inspect(snapshot: RegistrySnapshot): ReturnType<typeof inspectScheduler> {
		return inspectScheduler(this.#state, snapshot);
	}
}
