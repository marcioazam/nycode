/** Drain loop that runs reservation passes and starts the reserved invocations. */
import { failSession } from "../coordination/host-calls.ts";
import { kick } from "../coordination/triggers.ts";
import { startInvocation } from "../invocation/run.ts";
import type { SchedulerState } from "../model/state.ts";
import { reservePass } from "./reserve.ts";

export async function drainReservations(s: SchedulerState): Promise<void> {
	try {
		while (s.dirty && s.enabled && !s.closing) {
			s.dirty = false;
			for (const reservation of await reservePass(s)) startInvocation(s, reservation);
		}
	} catch (error) {
		// As in `reconcilePass()`: the reservation commit runs no extension code.
		failSession(s, error);
	} finally {
		s.draining = false;
		// A wakeup that arrived after the loop's last check still needs its pass.
		if (s.dirty) kick(s);
	}
}
