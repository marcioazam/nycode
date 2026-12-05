/** Where /goal persists its state, and the reader the post-compaction attachment uses to restore the condition. */

import type { SessionEntry } from "../../../core/session/session-manager.ts";

/** Session entry type the goal state persists under. */
export const GOAL_ENTRY = "goal";

/** The condition of the goal that is active at the end of `entries`, or undefined when the newest goal entry ended it. */
export function activeGoalCondition(entries: readonly SessionEntry[]): string | undefined {
	const latest = entries.findLast((entry) => entry.type === "custom" && entry.customType === GOAL_ENTRY);
	if (latest?.type !== "custom") return undefined;
	// Wire boundary: the entry data is whatever the session file held.
	const data = latest.data as { state?: unknown; condition?: unknown } | undefined;
	return data?.state === "active" && typeof data.condition === "string" && data.condition.trim() !== ""
		? data.condition
		: undefined;
}
