/** Decision regions (group commit §6): synchronous reads of scheduler memory that wait for unpublished writers. */
import { ALL_KEYS, taskKey } from "../../../session/keys.ts";
import type { TaskId } from "../../../types.ts";
import type { SchedulerState } from "../model/state.ts";
import type { AnyTaskRecord } from "../model/types.ts";

/**
 * Run `decide`, a decision region (group commit §6): synchronous, reading scheduler memory and recording the keys it
 * reads, staging nothing and changing no scheduler state. When a key it read has an unpublished writer, its result,
 * or its error, is dropped: once that writer is published, `refresh` reloads what the region needs and it runs
 * again. A waiting job holds the line, so unpublished writes only shrink, and the runs converge. What a region read
 * that had no unpublished writer gets none for the rest of the job, so its result stands while the job applies it.
 */
export async function decisionRegion<T>(
	s: SchedulerState,
	decide: () => T,
	refresh?: () => Promise<unknown>,
): Promise<T> {
	for (;;) {
		const keys = new Set<string>();
		s.reading = keys;
		let result: { readonly kind: "value"; readonly value: T } | { readonly kind: "error"; readonly error: unknown };
		try {
			result = { kind: "value", value: decide() };
		} catch (error) {
			result = { kind: "error", error };
		} finally {
			s.reading = undefined;
		}
		const gates: Promise<void>[] = [];
		for (const key of keys) {
			const gate = s.session.touch(key);
			if (gate !== undefined) gates.push(gate);
		}
		if (gates.length === 0) {
			if (result.kind === "error") throw result.error;
			return result.value;
		}
		await Promise.all(gates);
		await refresh?.();
	}
}

/** In a decision region, note that it reads `key`; anywhere else, nothing. */
export function recordRead(s: SchedulerState, key: string): void {
	s.reading?.add(key);
}

/** A live task's committed record, read by a decision region. */
export function readLiveRecord(s: SchedulerState, id: TaskId): AnyTaskRecord | undefined {
	recordRead(s, taskKey(id));
	return s.live.get(id);
}

/**
 * On the line: wait until every commit admitted before is published, for a decision that reads what cannot be keyed,
 * every live task (open, inspection) or every task a conversation abort reaches.
 */
export async function awaitPublished(s: SchedulerState): Promise<void> {
	const gate = s.session.touch(ALL_KEYS);
	if (gate !== undefined) await gate;
}
