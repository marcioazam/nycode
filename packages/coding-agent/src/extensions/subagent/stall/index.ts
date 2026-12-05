/**
 * Stall clock for background subagent runs (NYCODE_SUBAGENT_STALL_WARN=1; off by default because the warning is a
 * message the coordinator model reads). A run whose child shows no real progress for 15 minutes gets a warning. Real
 * progress is `message_end` or `tool_execution_start` on the child's event stream (BackgroundRun.progressAt); streamed
 * deltas do not count. Later warnings back off to 30 min, 1 h, 2 h, then every 4 h, and new progress starts the count
 * over. It only warns and never kills: a long build is legitimate, and the coordinator decides (ZCode audit finding 15).
 */
import type { BackgroundRun } from "../fleet/background.ts";

/** Quiet time before the first warning. */
export const STALL_FIRST_MS = 15 * 60_000;
/** The backoff stops doubling here. */
const STALL_MAX_MS = 4 * 60 * 60_000;
/** The longest the timer sleeps. New progress moves a run's due time without touching the timer, so a shorter sleep
 * is what notices a fresh quiet stretch on time. It also keeps every delay far below Node's 2^31-1 ms setTimeout limit,
 * above which a timer fires after 1 ms and the clock would spin. */
const CHECK_EVERY_MS = 60_000;

export type StallRun = Pick<BackgroundRun, "id" | "agent" | "state" | "live" | "progressAt">;

/** Whether the stall warning is on. */
export function stallWarnEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return env.NYCODE_SUBAGENT_STALL_WARN === "1";
}

/** Wait before the next warning once `warned` warnings went out for the same quiet stretch. */
export function stallIntervalMs(warned: number): number {
	const step = Number.isFinite(warned) && warned > 0 ? warned : 0;
	return Math.min(STALL_FIRST_MS * 2 ** step, STALL_MAX_MS);
}

/** What the coordinator reads about a quiet run. */
export function stallText(run: Pick<BackgroundRun, "id" | "agent">, quietMs: number): string {
	const minutes = Math.max(1, Math.round(quietMs / 60_000));
	return `Background subagent run ${run.id} (${run.agent}) has shown no model or tool activity for ${minutes} min. It may be stuck (a pending prompt, a lock, a hung command) or running one long command. Check it with {status: true}; if it is stuck or no longer needed, stop it with {cancel: "${run.id}"}, otherwise keep waiting. This is a warning, not a failure.`;
}

export interface StallWatch {
	/** Check now and schedule the next check; call when a run starts. */
	arm(): void;
	/** Clear the timer and the warning counts. */
	stop(): void;
}

/** Warnings sent for one quiet stretch of one run: `since` is the progressAt they belong to. */
interface Warned {
	since: number;
	count: number;
	at: number;
}

/** One timer for every run in `runs()`, re-armed for whichever run is due next (at most CHECK_EVERY_MS away); `warn`
 * gets each stalled run. */
export function createStallWatch(
	runs: () => readonly StallRun[],
	warn: (run: StallRun, quietMs: number) => void,
	now: () => number = Date.now,
): StallWatch {
	const warned = new Map<string, Warned>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let generation = 0;

	const dueAt = (run: StallRun): number => {
		const record = warned.get(run.id);
		return record?.since === run.progressAt
			? record.at + stallIntervalMs(record.count)
			: run.progressAt + STALL_FIRST_MS;
	};

	const check = (): void => {
		const currentGen = generation;
		clearTimeout(timer);
		timer = undefined;
		const t = now();
		const live = runs().filter((run) => run.state === "running" && run.live === true);
		for (const id of warned.keys()) if (!live.some((run) => run.id === id)) warned.delete(id);
		let next = Number.POSITIVE_INFINITY;
		for (const run of live) {
			if (dueAt(run) <= t) {
				const record = warned.get(run.id);
				const count = record?.since === run.progressAt ? record.count + 1 : 1;
				warned.set(run.id, { since: run.progressAt, count, at: t });
				try {
					warn(run, t - run.progressAt);
				} catch {
					// Warning delivery failure must never escape a timer callback or stop the stall clock.
				}
				if (generation !== currentGen) return;
			}
			next = Math.min(next, dueAt(run));
		}
		if (generation !== currentGen || next === Number.POSITIVE_INFINITY) return;
		timer = setTimeout(check, Math.min(Math.max(0, next - t), CHECK_EVERY_MS));
		timer.unref?.();
	};

	return {
		arm: check,
		stop() {
			generation++;
			clearTimeout(timer);
			timer = undefined;
			warned.clear();
		},
	};
}
