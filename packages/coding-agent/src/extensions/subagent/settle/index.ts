/**
 * Headless settle for background subagent runs (NYCODE_SUBAGENT_HEADLESS_SETTLE=1; off by default because the turn that
 * reads the result costs tokens; ZCode audit finding 25). `nycode -p` and `--mode json` (every child is one) exit once
 * their prompt settles, and quitting SIGTERMs each live background child (cancelAllBackgroundRuns), so a run started
 * with `background: true` in a headless session was killed and its result lost. With the flag on, the settle boundary
 * of a headless run waits while a background run is live or its completion notice is still undelivered. The notice
 * arrives as a queued message, so the boundary continues the run with it instead of letting the process exit.
 * Interactive and RPC sessions keep background runs in the background.
 */
import type { ExtensionAPI } from "../../../core/extensions/types.ts";
import { isSubagentPhaseEvent, SUBAGENT_CHANNEL } from "../../_shared/events/subagent-events.ts";
import { backgroundRun } from "../fleet/background.ts";

/** Whether headless sessions wait for their background runs. */
export function headlessSettleEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return env.NYCODE_SUBAGENT_HEADLESS_SETTLE === "1";
}

/** Holds a headless run open until its background runs have reported; a no-op while the flag is off. */
export function registerHeadlessSettle(nycode: ExtensionAPI): void {
	if (!headlessSettleEnabled()) return;
	/** Background runs started in this session whose completion notice has not been delivered yet. */
	const awaiting = new Set<string>();
	const waiters = new Set<() => void>();
	let shutdown = false;
	const nudge = (): void => {
		const pending = [...waiters];
		waiters.clear();
		for (const resolve of pending) resolve();
	};
	// The stop event goes out in the same delivery as the completion message, just before it is queued; the waiter
	// resumes in a later microtask, after the message is in the queue.
	const unsubscribe = nycode.events.on(SUBAGENT_CHANNEL, (data) => {
		if (!isSubagentPhaseEvent(data)) return;
		if (data.phase === "start") {
			const run = backgroundRun(data.agentId);
			if (run?.state === "running") awaiting.add(data.agentId);
			return;
		}
		awaiting.delete(data.agentId);
		nudge();
	});
	// A signal disposes the session: quitting cancels the children, and the wait must not outlive the session.
	nycode.on("session_shutdown", () => {
		shutdown = true;
		awaiting.clear();
		unsubscribe?.();
		nudge();
	});
	nycode.on("agent_before_settle", async (_event, ctx) => {
		if (ctx.hasUI || (ctx.mode !== "print" && ctx.mode !== "json")) return;
		while (!shutdown && awaiting.size > 0) {
			await new Promise<void>((resolve) => {
				waiters.add(resolve);
			});
		}
	});
}
