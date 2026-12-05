// The "fork-notice" message a forked session receives while background runs are active (experimental.forkNotice).
import type { ActiveRun } from "../checkpoint/active-runs.ts";

/** The notice text, or undefined when no run is active. */
export function buildForkNotice(runs: readonly ActiveRun[]): string | undefined {
	if (runs.length === 0) return undefined;
	return [
		`This session is a fork. ${runs.length} subagent run${runs.length === 1 ? " is" : "s are"} still working from before the fork`,
		`and will report their results here (ids: ${runs.map((run) => run.id).join(", ")}).`,
		"If the fork point is earlier than their start, do not treat them as requests of this branch.",
		"Files and repositories are shared with the original session: check their current state before editing what it was doing.",
	].join(" ");
}
