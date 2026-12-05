// One entry of a `state` message as a remote object takes it (ERNDL-1242): its fresh starts indexed once, whether a
// member's ops or failure are the object's (the follow fence), and the decoding of the whole entry into what adopts it
// into the replicas inside the message's batch.

import type { Op } from "../../delta/index.ts";
import type { JsonValue } from "../../json.ts";
import { errorFromWire, parsePart, type StateEntry } from "../../link/internal.ts";
import type { HostLink } from "../host-link.ts";
import type { Bound } from "./bound.ts";
import type { Follows } from "./follows.ts";
import type { Replica } from "./replica.ts";

/** A state entry's fresh starts by member index, with their follow sets' numbers; `undefined` for an entry with none. */
export type FreshIndex = ReadonlyMap<number, number> | undefined;

/**
 * Indexes `entry`'s fresh starts once (ERNDL-1242), so a wide entry costs O(members), not O(members × fresh starts);
 * an entry without any (the usual one) allocates nothing. A member started twice in one entry is a protocol error.
 */
export function freshIndex(entry: StateEntry): FreshIndex {
	const { fresh } = entry;
	if (fresh.length === 0) return undefined;
	const index = new Map<number, number>();
	for (const { member, n } of fresh) {
		if (index.has(member)) throw new Error(`hold ${entry.hold}: member ${member} fresh twice in one state`);
		index.set(member, n);
	}
	return index;
}

/** The replica of state member `index` of binding `bound`; throws on one outside it (a protocol error of hold `id`). */
export function replicaAt(bound: Bound, id: number, index: number): Replica {
	const name = bound.names.state[index];
	const found = name === undefined ? undefined : bound.replicas.get(name);
	if (found === undefined) throw new Error(`hold ${id}: no state member ${index}`);
	return found;
}

/**
 * Whether a state entry's ops or failure of member `index` (replica `target`) are the object's: a member the entry
 * starts fresh (`fresh`, its entry's index), when its follow set is one the member is followed under (`startsAt`);
 * any other, when it has a value or a failure here. Others are dropped unopened (ERNDL-1242: a followed member the
 * object does not follow, or whose fresh start it waits for).
 */
export function takes(
	target: Replica,
	index: number,
	fresh: FreshIndex,
	names: readonly string[],
	follows: Follows | undefined,
): boolean {
	const n = fresh?.get(index);
	return n === undefined ? !target.empty : follows?.startsAt(names[index]!, n) === true;
}

/** Up to this many members a state entry scans for a member listed twice; more keep a set (the measured crossover). */
const SCANNED = 32;

/**
 * Decodes and prepares one entry of a state message (its members by index, each with its ops) of a live binding
 * `bound`, without changing anything yet: returns what adopts it into the replicas, run inside the batch that applies
 * the whole message. `follows` is the object's follow fence (`Follows.startsAt`); throws on an entry that does not
 * fit (a protocol error), and `too_large/part` for ops past the link's limits.
 */
export function prepareEntry(
	entry: StateEntry,
	link: HostLink,
	bound: Bound,
	follows: Follows | undefined,
): () => void {
	const { hold: id, members, failed, retired } = entry;
	const names = bound.names.state;
	// Indexed once per entry (none for the usual entry without fresh starts): each member asks it in O(1).
	const fresh = freshIndex(entry);
	// Fresh starts first (ERNDL-1242): a followed member started for its set decodes anew from here (`takes`).
	if (fresh !== undefined) {
		for (const member of fresh.keys()) {
			const target = replicaAt(bound, id, member);
			if (takes(target, member, fresh, names, follows)) target.restart();
		}
	}
	// Made by the first retirement (rare): no allocation per message otherwise.
	let retirements: Set<Replica> | undefined;
	for (const member of retired) {
		const target = replicaAt(bound, id, member);
		if (!takes(target, member, fresh, names, follows)) continue;
		retirements ??= new Set();
		if (retirements.has(target)) throw new Error(`hold ${id}: member ${member} retired twice in one state`);
		retirements.add(target);
	}
	// A frame of a few members (the usual one) scans the earlier ones for a member listed twice; a wider one keeps a
	// set of the changed replicas, so a frame of n members costs O(n), not O(n²).
	const changed = members.length > SCANNED ? new Set<Replica>() : undefined;
	const updates: { readonly target: Replica; readonly value: JsonValue; readonly ops: readonly Op[] }[] = [];
	for (let at = 0; at < members.length; at++) {
		const { member, ops } = members[at]!;
		const target = replicaAt(bound, id, member);
		let twice = changed?.has(target) === true;
		for (let earlier = 0; changed === undefined && earlier < at; earlier++)
			twice ||= members[earlier]!.member === member;
		if (twice) throw new Error(`hold ${id}: member ${member} twice in one state`);
		changed?.add(target);
		// Not followed here: dropped unopened, as an event nobody listens to.
		if (!takes(target, member, fresh, names, follows)) continue;
		const { value, ops: decoded } = target.decode(parsePart(link.openPart(ops, link.limits, link.context)));
		updates.push({ target, value, ops: decoded });
	}
	const failures: { readonly target: Replica; readonly error: unknown }[] = [];
	for (const { member, error } of failed) {
		const target = replicaAt(bound, id, member);
		if (takes(target, member, fresh, names, follows)) failures.push({ target, error: errorFromWire(error) });
	}
	return () => {
		for (const { target, value, ops } of updates) target.adopt(value, ops, retirements?.has(target) === true);
		for (const { target, error } of failures) target.fail(error);
		// A retirement without ops (a derive whose value stayed, rule 21): the flag alone, after the failures (a
		// failed member keeps it for its next value).
		if (retirements !== undefined) {
			for (const target of retirements) {
				const updated = changed?.has(target) ?? updates.some((update) => update.target === target);
				if (!updated) target.retireAlone();
			}
		}
	};
}
