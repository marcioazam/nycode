/** Running an invocation: phase handlers in run mode, the abort handler in abort mode. */
import type { Transaction } from "../../../session/transaction.ts";
import { kick } from "../coordination/triggers.ts";
import { wakeGate } from "../dispatch/wake.ts";
import type { SchedulerState } from "../model/state.ts";
import { erased } from "../model/task-definitions.ts";
import { aboutTask, isRunning } from "../model/task-records.ts";
import type { ErasedRunningTask, Phase, PhaseResult, Reservation } from "../model/types.ts";
import { buildRuntime } from "../runtime/task-runtime.ts";
import { endInvocation } from "./lifecycle.ts";
import { runPhase } from "./phase-span.ts";
import { applyProgress, decideStep, stepRules } from "./step.ts";

export function startInvocation(s: SchedulerState, reservation: Reservation): void {
	const invocation = reservation.invocation;
	void (async () => {
		try {
			if (invocation.mode === "run") await runInvocation(s, reservation);
			else await runAbortInvocation(s, reservation);
		} catch (error) {
			s.report(error, { kind: "task_error", ...aboutTask(invocation, invocation.extension) }, invocation.context);
		} finally {
			endInvocation(s, invocation);
			invocation.record = undefined;
			invocation.links = undefined;
			invocation.fault = undefined;
			invocation.finish();
			kick(s);
		}
	})();
}

/** Run phase handlers, each preceded by a step that decides on the line whether the invocation continues. */
async function runInvocation(s: SchedulerState, reservation: Reservation): Promise<void> {
	const invocation = reservation.invocation;
	const state: Parameters<typeof applyProgress>[3] = {
		task: reservation.task,
		snapshot: reservation.snapshot,
		publication: reservation.publication,
		reported: undefined,
	};
	const phase: Phase = { snapshot: () => state.snapshot, task: () => state.task, agent: undefined };
	const runtime = buildRuntime(s, invocation, phase);
	const progress = (tx: Transaction, current: ErasedRunningTask) =>
		applyProgress(s, tx, current, state, invocation.extension, invocation.context);
	let current = await decideStep(s, invocation, (task) => stepRules(s, task, undefined), progress);
	while (current !== undefined && !s.closing) {
		const task = current;
		current = await runPhase(s, invocation, task, async () => {
			const checkpoint = task.state.checkpoint;
			// Each phase handler resolves its agent afresh, at first use.
			phase.agent = undefined;
			let previous: PhaseResult;
			try {
				// The checkpoint is task data, stored as JSON: a phase the definition does not have faults the task, by name.
				const phases = erased(state.task).phases;
				const handler = Object.hasOwn(phases, checkpoint.phase) ? phases[checkpoint.phase] : undefined;
				if (handler === undefined) throw new Error(`Task ${task.kind} has no phase "${checkpoint.phase}"`);
				await handler(task, runtime, invocation.context);
				previous = { checkpoint };
			} catch (error) {
				previous = { checkpoint, failure: { error } };
			}
			return decideStep(s, invocation, (next) => stepRules(s, next, previous), progress);
		});
	}
	// A gate's sleep committed under a snapshot the registry has since replaced: the phase could not take a fresh one,
	// so it is woken as a publication would have woken it.
	const record = s.live.get(invocation.taskId);
	if (record !== undefined && s.publications !== state.publication) {
		wakeGate(s, record);
		kick(s);
	}
}

/** Run the abort handler once; rules 1, 2, and 4 apply, and returning without an outcome faults. */
async function runAbortInvocation(s: SchedulerState, reservation: Reservation): Promise<void> {
	const invocation = reservation.invocation;
	const current = s.live.get(invocation.taskId);
	if (current === undefined || !isRunning(current) || s.closing) return;
	await runPhase(s, invocation, current, async () => {
		let failure: { readonly error: unknown } | undefined;
		try {
			const phase: Phase = {
				snapshot: () => reservation.snapshot,
				task: () => reservation.task,
				agent: undefined,
			};
			const runtime = buildRuntime(s, invocation, phase);
			await erased(reservation.task).abort(current, runtime, invocation.context);
		} catch (error) {
			failure = { error };
		}
		const message = `Abort handler of task ${invocation.taskId} returned without a terminal outcome`;
		await decideStep(s, invocation, () => ({ kind: "fault", error: failure?.error ?? new Error(message) }));
	});
}
