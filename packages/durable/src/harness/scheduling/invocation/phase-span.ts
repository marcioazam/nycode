/** Telemetry span and metrics of one phase. */
import { withTelemetry } from "@nycode/chord/context";
import { ownedSlice } from "@nycode/chord/delta";
import { createTypedSpanStarter } from "@nycode/telemetry";
import { DURABLE_TELEMETRY_SCHEMA } from "../../telemetry.ts";
import type { SchedulerState } from "../model/state.ts";
import type { ErasedRunningTask, Invocation } from "../model/types.ts";

/** A phase owns its decision commit, not the next handler, a durable wait, or recovery. */
export function runPhase<T>(
	s: SchedulerState,
	invocation: Invocation,
	task: ErasedRunningTask,
	run: () => Promise<T>,
): Promise<T> {
	const parent =
		task.trace === undefined ? s.telemetry : (s.telemetry.propagation?.extract(task.trace) ?? s.telemetry);
	const checkpoint = task.state.checkpoint;
	const attempt = checkpoint.attempt;
	const resumed = s.resumed.delete(task.id);
	return createTypedSpanStarter(parent, [DURABLE_TELEMETRY_SCHEMA])(
		"nycode.durable.phase",
		{
			"task.id": task.id,
			"task.name": task.kind,
			phase: checkpoint.phase,
			kind: invocation.mode,
			resumed,
			...(attempt === undefined ? {} : { attempt }),
		},
		async (span) => {
			if (span.propagation !== undefined && invocation.links !== undefined) {
				for (const carrier of invocation.links) span.addLink({ context: span.propagation.extract(carrier) });
			}
			const previous = invocation.context;
			invocation.context = withTelemetry(span, previous);
			const started = performance.now();
			try {
				return await run();
			} finally {
				invocation.context = previous;
				// Cleared only when the invocation ends (`startInvocation`), after its last phase.
				const state = invocation.record!.state;
				const terminal =
					invocation.fault ??
					(state.status === "terminal" || state.status === "completing" ? state.outcome : undefined);
				// With no outcome and not parked, the state is `pending` or `running`, which has its checkpoint (the `!` below).
				const outcome =
					terminal !== undefined
						? terminal.status === "completed"
							? "done"
							: terminal.status === "aborted"
								? "aborted"
								: "faulted"
						: state.status === "waiting" || state.status === "sleeping"
							? state.status
							: invocation.ended || s.closing
								? "aborted"
								: `next=${state.checkpoint!.phase}`;
				span.setAttributes({ outcome });
				if (terminal?.status === "faulted" || terminal?.status === "failed" || terminal?.status === "orphaned") {
					const message = terminal.status === "orphaned" ? terminal.reason : terminal.error.message;
					span.setStatus({
						status: "error",
						error: { name: `task_${terminal.status}`, message: ownedSlice(message, 0, 500) },
					});
				} else if (outcome === "aborted") {
					span.setStatus({ status: "ok" });
				}
				s.durationMetric.record(
					performance.now() - started,
					{ task: task.kind, phase: checkpoint.phase, outcome },
					span,
				);
			}
		},
	);
}
