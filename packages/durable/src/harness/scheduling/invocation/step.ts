/** The step before each phase: precedence rules, progress, and the scheduler's own terminal writes. */
import { type Context, withoutAbortSignal } from "@nycode/chord/context";
import { errorMessage } from "../../../errors.ts";
import type { Transaction } from "../../../session/transaction.ts";
import type { RegistrySnapshot } from "../../extensions/types.ts";
import type { AnyTask } from "../../types.ts";
import { decisionRegion, readLiveRecord } from "../coordination/decision-region.ts";
import { failSession } from "../coordination/host-calls.ts";
import { scheduleReconcile } from "../coordination/triggers.ts";
import { overlayOf, parentOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import { canReserve, outdatedReason } from "../model/task-definitions.ts";
import { aboutTask, isRunning, jsonEqual, pendingAgain, recordTask, withState } from "../model/task-records.ts";
import type {
	AnyTaskRecord,
	ErasedRunningTask,
	Invocation,
	PhaseResult,
	ReportedTask,
	SchedulerOutcome,
	StepPlan,
} from "../model/types.ts";
import { belowCancelled } from "../ownership/cancellation.ts";
import { loadScopes, reloadScopes } from "../ownership/chain-loading.ts";
import { hasOwnedLive } from "../ownership/walks.ts";
import { endInvocation } from "./lifecycle.ts";

/** Continue with the next phase, the first one. */
const CONTINUE: StepPlan = { kind: "continue" };
/** Rule 5: the phase made durable progress; `applyProgress()` decides once the decision stands. */
const PROGRESS: StepPlan = { kind: "progress" };
/** End the invocation without a write. */
const END: StepPlan = { kind: "end" };
/** End it: an owner's cancellation intent reaches it before its cascade did; schedule the cascade. */
const CASCADE: StepPlan = { kind: "cascade" };

/**
 * Precedence rules for a run invocation, a decision region of its step. Rules 1 (terminal, `completing`, `waiting`, or
 * `sleeping`) and 2 (closing) are applied by `decideStep`. Progress (rule 5) is decided by `applyProgress()` once the decision
 * stands, as it takes a registry snapshot.
 */
export function stepRules(s: SchedulerState, current: ErasedRunningTask, previous: PhaseResult | undefined): StepPlan {
	// 3. abort mark: end; a fresh abort invocation starts once the task's ordinary owned work is gone.
	if (current.abortRequested) return END;
	// An owner's cancellation intent ends it too, before its cascade marks it; reservation then holds it back.
	if (!current.background && belowCancelled(s, parentOf(current))) return CASCADE;
	if (previous === undefined) return CONTINUE;
	// 4. uncaught error.
	if (previous.failure !== undefined) return { kind: "fault", error: previous.failure.error };
	// 6. no durable progress.
	if (jsonEqual(current.state.checkpoint, previous.checkpoint)) {
		const message = `Task ${current.kind} phase ${previous.checkpoint.phase} returned without durable progress`;
		return { kind: "fault", error: new Error(message) };
	}
	return PROGRESS;
}

/**
 * Rule 5, progress: refresh the snapshot; hand over to a replacement definition that can take the task, writing it
 * back as `pending`, or keep running under the old one, reported once per resolved definition. Returns whether the
 * invocation continues.
 */
export function applyProgress(
	s: SchedulerState,
	tx: Transaction,
	current: ErasedRunningTask,
	state: { task: AnyTask; snapshot: RegistrySnapshot; publication: number; reported: ReportedTask },
	extension: string | undefined,
	context: Context,
): boolean {
	state.publication = s.publications;
	state.snapshot = s.registry.snapshot();
	const next = state.snapshot.task(current.kind);
	if (next === state.task) return true;
	if (next !== undefined && canReserve(next, current)) {
		tx.setTask(pendingAgain(current, current.state));
		return false;
	}
	if (state.reported === undefined || state.reported.task !== next) {
		state.reported = { task: next };
		s.report(
			new Error(`Task ${current.id} keeps running under its old ${current.kind} definition`),
			{
				kind: "task_outdated",
				...aboutTask(recordTask(current), extension),
				reason: outdatedReason(next, current),
			},
			context,
		);
	}
	return true;
}

/** The `progress` of a step whose plan never says `progress`, as the abort handler's. */
function noProgress(): never {
	throw new Error("A step planned progress without a progress handler");
}

/**
 * One decision on the Session line, before a phase: a decision region (`decisionRegion()`) that reads the task's record. A
 * task that is no longer running (rule 1: terminal, `completing`, `waiting`, or `sleeping`) or a closing Harness (rule
 * 2) ends the invocation without a write; otherwise `plan` decides, and a decision that stands is applied: the
 * invocation continues, with `progress` for rule 5, or ends, with a fault written. Ending happens inside the callback,
 * before a fault's Harness cleanup. A rejected step, such as admission after close, also ends the invocation. Its
 * outcome goes to the invocation only, so it is a scheduler commit (`commitInternal()`).
 */
export async function decideStep(
	s: SchedulerState,
	invocation: Invocation,
	plan: (current: ErasedRunningTask) => StepPlan,
	progress: (tx: Transaction, current: ErasedRunningTask) => boolean = noProgress,
): Promise<ErasedRunningTask | undefined> {
	let fault: { readonly error: unknown } | undefined;
	try {
		const continued = await s.session.commitInternal(async (tx) => {
			const decided = await decisionRegion(s, () => {
				const found = readLiveRecord(s, invocation.taskId);
				if (found === undefined || !isRunning(found) || s.closing) return undefined;
				return { current: found, plan: plan(found) };
			});
			// No longer running, or closing: rules 1 and 2 end the invocation without a write.
			if (decided === undefined) {
				endInvocation(s, invocation);
				return undefined;
			}
			const { current } = decided;
			const step = decided.plan;
			if (step.kind === "continue") return current;
			if (step.kind === "progress" && progress(tx, current)) return current;
			endInvocation(s, invocation);
			if (step.kind === "cascade") {
				s.cascadePending = true;
				scheduleReconcile(s);
			}
			if (step.kind === "fault") {
				fault = { error: step.error };
				const message = errorMessage(step.error);
				invocation.fault = { status: "faulted", error: { message } };
				await terminateTask(s, tx, current, invocation.fault);
			}
			return undefined;
		}, withoutAbortSignal(invocation.context));
		// Reported once the fault is durable: a host may count it, for example toward a breaker.
		if (fault !== undefined)
			s.report(
				fault.error,
				{ kind: "task_faulted", ...aboutTask(invocation, invocation.extension), reason: "threw" },
				invocation.context,
			);
		return continued;
	} catch (error) {
		// The step writes the scheduler's own decision, a fault or a terminal record; a throw there would otherwise
		// leave the task running, to be reserved and run again.
		endInvocation(s, invocation);
		failSession(s, error, invocation.context);
		return undefined;
	}
}

/**
 * Write an outcome the scheduler decided. While the task's ordinary owned work is live it holds as `completing` and
 * its Harness cleanup waits for the final commit (spec §5.5, rule 4); otherwise it is terminal with its cleanup.
 */
export async function terminateTask(
	s: SchedulerState,
	tx: Transaction,
	record: AnyTaskRecord,
	outcome: SchedulerOutcome,
): Promise<void> {
	await loadScopes(s, false);
	if (await decisionRegion(s, () => hasOwnedLive(s, record.id, overlayOf(tx)), reloadScopes(s))) {
		tx.setTask(withState(record, { status: "completing", outcome }));
		return;
	}
	tx.setTask(withState(record, { status: "terminal", outcome }));
	await s.settleOutcome(tx, record, outcome);
}
