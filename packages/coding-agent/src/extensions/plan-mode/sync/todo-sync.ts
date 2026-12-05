/** Publishes active plan steps to the todo extension (contract in `_shared/events/plan-mode-state.ts`), deduplicating unchanged snapshots. */
import type { ExtensionAPI, ExtensionContext } from "../../../core/extensions/types.ts";
import { PLAN_STEPS_CHANNEL, type PlanStepsEvent } from "../../_shared/events/plan-mode-state.ts";
import type { TodoItem } from "../plan-tasks.ts";

const sessionOf = (ctx: ExtensionContext | undefined): string | undefined => {
	try {
		return (ctx?.sessionManager as { getSessionId?: () => string } | undefined)?.getSessionId?.();
	} catch {
		return undefined; // stale session context
	}
};

export function createStepPublisher(nycode: ExtensionAPI) {
	let last = "";
	const emit = (ev: PlanStepsEvent): void => {
		const json = JSON.stringify(ev);
		if (json === last) return;
		last = json;
		nycode.events.emit(PLAN_STEPS_CHANNEL, ev);
	};
	return {
		/** Plan executing: publish current steps. */
		publish(ctx: ExtensionContext | undefined, items: TodoItem[]): void {
			const steps = items.map((t) => ({ step: t.step, text: t.text, completed: t.completed }));
			const session = sessionOf(ctx);
			emit({ ...(session !== undefined ? { session } : {}), executing: true, steps });
		},
		/** Not executing (finished, cancelled, or restored branch without a plan): clear linked items. */
		end(ctx: ExtensionContext | undefined): void {
			const session = sessionOf(ctx);
			emit({ ...(session !== undefined ? { session } : {}), executing: false, steps: [] });
		},
		/** New session or switched branch: force the next snapshot to emit even if identical to the last one. */
		reset(): void {
			last = "";
		},
	};
}
