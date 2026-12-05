// Per-run wiring of experimental.subagentV2 (audit finding 15) for foreground and background runs alike: the
// `timeout_ms` deadline (steer at 80% through the run's inbox, stop at 100% the way /tasks stops it) and the harness's
// own record of the files the run changed. The rules live in core/subagent/.
import { randomUUID } from "node:crypto";
import { armDeadline } from "../../../core/subagent/deadline.ts";
import { changedFiles, childSurfaces, verifiedChangesLine } from "../../../core/subagent/surfaces.ts";
import { stopRun } from "../fleet/source.ts";
import { appendInbox, currentFleetDir } from "../fleet/store.ts";

/** What a call under experimental.subagentV2 carries to each of its runs. */
export interface TreeLimits {
	timeoutMs?: number | undefined;
}

export interface RunWatch {
	/** The notes for the parent: the deadline when it fired, then the verified changes. Disarms the deadline; a
	 * second call (the cleanup path) returns nothing. */
	finish(): string[];
	/** Whether the deadline stopped the run. */
	readonly deadlineHit: boolean;
}

/** Arms the deadline and takes the before-snapshot of the run `id` in `cwd`; nothing when `limits` is undefined. */
export function watchRun(id: string, cwd: string, brief: string, limits: TreeLimits | undefined): RunWatch | undefined {
	if (!limits) return undefined;
	const before = changedFiles(cwd);
	let hit = false;
	let finished = false;
	const disarm = armDeadline(limits.timeoutMs, {
		steer: (text) => {
			const dir = currentFleetDir();
			if (dir) appendInbox(dir, id, { id: randomUUID().slice(0, 8), t: Date.now(), text });
		},
		stop: () => {
			hit = true;
			stopRun(id, "agent");
		},
	});
	return {
		get deadlineHit() {
			return hit;
		},
		finish() {
			disarm();
			if (finished) return [];
			finished = true;
			const verified = verifiedChangesLine(before, changedFiles(cwd), childSurfaces(brief));
			return [
				...(hit
					? [
							`[Output is partial: the run reached its timeout_ms deadline (${limits.timeoutMs} ms) and was stopped.]`,
						]
					: []),
				...(verified ? [verified] : []),
			];
		},
	};
}
