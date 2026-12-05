// A subagent run's wall-time limit (`timeout_ms`, experimental.subagentV2): at 80% of it the child is told to write its
// handoff now (through its inbox, which it reads as a steer), and at 100% the run is stopped the way /tasks stops it,
// so the parent gets the partial result instead of a run killed with nothing to show.

/** What arming a deadline needs from the fleet: the inbox and stop of one run. */
export interface DeadlineFleet {
	steer(text: string): void;
	stop(): void;
}

export const DEADLINE_WARN_AT = 0.8;
export const MIN_TIMEOUT_MS = 10_000;
export const MAX_TIMEOUT_MS = 6 * 60 * 60_000;

/** The deadline in milliseconds from the tool's `timeout_ms` (clamped to 10 s .. 6 h), or undefined when unset. */
export function deadlineMs(raw: unknown): number | undefined {
	if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return undefined;
	return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(raw)));
}

/** The text the child gets at 80% of its time. */
export function deadlineSteer(remainingMs: number): string {
	return `Deadline: about ${Math.round(remainingMs / 1000)}s left before this run is stopped. Stop starting new work: write your handoff now (what is done, what is left, where you stopped) as your final reply.`;
}

/** Arms the warning and the stop; the returned function disarms both (call it when the run ends). */
export function armDeadline(timeoutMs: number | undefined, fleet: DeadlineFleet): () => void {
	if (timeoutMs === undefined) return () => {};
	const warnAt = Math.floor(timeoutMs * DEADLINE_WARN_AT);
	const warn = setTimeout(() => fleet.steer(deadlineSteer(timeoutMs - warnAt)), warnAt);
	const stop = setTimeout(() => fleet.stop(), timeoutMs);
	warn.unref?.();
	stop.unref?.();
	return () => {
		clearTimeout(warn);
		clearTimeout(stop);
	};
}
