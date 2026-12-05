// A remote object's last binding (§7): what it was granted, the granted-set cache shared per version and grants, its
// event members' nodes, and the preparation and adoption of a `bound` entry's snapshot (the members as values or
// failed, in the entry's order), applied inside the batch of its message.

import type { Contract } from "../../contracts/index.ts";
import {
	currentMembers,
	type MemberNames,
	type MethodData,
	NO_GRANTS,
	type VersionData,
} from "../../contracts/internal.ts";
import { EventNode } from "../../host/internal.ts";
import { lacking } from "../../host/members/members.ts";
import type { JsonValue } from "../../json.ts";
import type { BoundEntry } from "../../link/internal.ts";
import { errorFromWire, parsePart } from "../../link/internal.ts";
import type { Batch } from "../../state/internal.ts";
import type { HostLink } from "../host-link.ts";
import { type MemberSnapshot, NO_SNAPSHOT, Replica } from "./replica.ts";

/**
 * The last binding: what it was granted, its methods, their names (the wire's indexes), a replica per member, and a
 * node per event member, at which the events arriving for this binding go out (a new binding has new nodes, so its
 * reference's subscriptions move there from its counter value: nothing of an earlier binding reaches them).
 */
export type Bound = {
	readonly granted: ReadonlySet<string>;
	readonly methods: ReadonlyMap<string, MethodData>;
	readonly names: MemberNames;
	readonly replicas: ReadonlyMap<string, Replica>;
	/** Event member `member`'s node (its reference binds at its own version: the provider mapped what arrives). */
	eventNode(member: string): EventNode | undefined;
};

/**
 * The event nodes of a new binding with event members `members` (new nodes: nothing of an earlier binding reaches its
 * reference's subscriptions); one shared lookup without nodes for a binding without event members.
 */
export function eventNodes(members: readonly string[]): (member: string) => EventNode | undefined {
	if (members.length === 0) return NO_EVENT_NODES;
	const nodes = new Map(members.map((member) => [member, new EventNode()]));
	return (member) => nodes.get(member);
}

const NO_EVENT_NODES = (): undefined => undefined;

/**
 * The set `names` of `version`'s grants, `bits` the bit set of their indexes: one per version and grant while a
 * binding has it, shared by every remote object of the version granted the same, so the members granted it are found
 * by the set's identity (`grantedMembers`), not rebuilt per binding; its references' `granted` is that one set,
 * read-only by convention (as the provider's sets are shared per decision). Kept weakly: gone once no binding has it,
 * its slot with it, every slot and registration with the version (`GrantedSets`).
 */
function grantedSet(version: VersionData, bits: number, names: readonly string[]): ReadonlySet<string> {
	let sets = grantedSets.get(version);
	if (sets === undefined) {
		const slots = new Map<number, WeakRef<ReadonlySet<string>>>();
		// Drops the slot of a collected set, unless it holds another set of the same grants made since.
		const collected = new FinalizationRegistry<{ readonly bits: number; readonly ref: WeakRef<ReadonlySet<string>> }>(
			({ bits, ref }) => {
				if (slots.get(bits) === ref) slots.delete(bits);
			},
		);
		sets = { slots, collected };
		grantedSets.set(version, sets);
	}
	let set = sets.slots.get(bits)?.deref();
	if (set === undefined) {
		set = new Set(names);
		const ref = new WeakRef(set);
		sets.slots.set(bits, ref);
		sets.collected.register(set, { bits, ref });
	}
	return set;
}

/**
 * A version's granted sets by their indexes' bits, each while a binding has it, and the registry that drops a
 * collected one's slot: owned by the version's entry alone, so a set an app keeps keeps neither the slots nor their
 * registrations once the version is gone.
 */
type GrantedSets = {
	readonly slots: Map<number, WeakRef<ReadonlySet<string>>>;
	readonly collected: FinalizationRegistry<{ readonly bits: number; readonly ref: WeakRef<ReadonlySet<string>> }>;
};

/** The granted sets of each version (`grantedSet`): gone with the version. */
const grantedSets = new WeakMap<VersionData, GrantedSets>();

/**
 * The names `entry` grants, from its indexes into this version's grants (one outside them is a protocol error); the
 * last binding's set `last` when equal, so a re-hold granted the same changes nothing a UI compares (`useLive`).
 */
export function grantedFrom(
	entry: BoundEntry,
	version: VersionData,
	last: ReadonlySet<string> | undefined,
): ReadonlySet<string> {
	const indexes = entry.granted;
	if (indexes.length === 0) return NO_GRANTS;
	const { grants } = version;
	// The bit set of its indexes while they ascend, as providers send them, into at most 30 grants (a small
	// integer): other input gets a set of its own in its order.
	let bits = 0;
	let shared = grants.length <= 30;
	for (let at = 0; at < indexes.length; at++) {
		const index = indexes[at]!;
		if (grants[index] === undefined) throw new Error(`hold ${entry.hold}: no grant ${index} in bound`);
		if (at > 0 && index <= indexes[at - 1]!) shared = false;
		else bits |= 1 << index;
	}
	if (last !== undefined && last.size === indexes.length && indexes.every((index) => last.has(grants[index]!))) {
		return last;
	}
	const names = indexes.map((index) => grants[index]!);
	return shared ? grantedSet(version, bits, names) : new Set(names);
}

/**
 * The snapshot of one `bound` entry prepared, nothing applied yet: every granted state member once, as a value or as
 * failed, in the entry's order. `takesSnapshot` decides whether a member's snapshot is this object's (a followed
 * member's made for a follow set the object does not follow under is not: none, its part never opened). Throws on a
 * snapshot that does not fit (a protocol error), and `too_large/part` for a value past the link's limits, before
 * anything changed.
 */
export function snapshots(
	entry: BoundEntry,
	names: MemberNames,
	followed: ReadonlySet<string>,
	takesSnapshot: (member: string | undefined, follows: number) => boolean,
	link: HostLink,
): { readonly snapshots: readonly (MemberSnapshot | undefined)[]; readonly order: readonly number[] } {
	// The snapshot by member index, applied in the entry's order (values, then failures); a list and no map of
	// names, which cost 0.5 KiB per binding with its iteration.
	const snapshots: (MemberSnapshot | undefined)[] = new Array(names.state.length);
	// Exactly one per member once complete (a list grown by push reserves 17 slots).
	const order: number[] = new Array(names.state.length);
	let added = 0;
	const add = (index: number, state: MemberSnapshot): void => {
		if (names.state[index] === undefined || snapshots[index] !== undefined) {
			throw new Error(`hold ${entry.hold}: member ${index} in bound`);
		}
		snapshots[index] = state;
		order[added++] = index;
	};
	// Fresh JSON from the link: state is JSON and never validated (§30). A followed member's snapshot made for a follow
	// set it does not follow under (sent before its provider applied the set that started it, or after it stopped)
	// is not its: none, its part never opened (ERNDL-1242; its fresh start comes later, or nothing does).
	const follows = entry.follows ?? 0;
	for (const { member, value } of entry.members) {
		if (!takesSnapshot(names.state[member], follows)) add(member, NO_SNAPSHOT);
		else
			add(member, {
				kind: "value",
				value: parsePart(link.openPart(value, link.limits, link.context)) as JsonValue,
			});
	}
	for (const { member, error } of entry.failed) {
		if (!takesSnapshot(names.state[member], follows)) add(member, NO_SNAPSHOT);
		else add(member, { kind: "failed", error: errorFromWire(error) });
	}
	if (added !== names.state.length) {
		// Only a followed member may be missing (ERNDL-1242: not followed, or no value yet: it starts fresh later).
		for (let index = 0; index < names.state.length; index++) {
			if (snapshots[index] !== undefined) continue;
			if (!followed.has(names.state[index]!)) throw new Error(`hold ${entry.hold}: the snapshot misses a member`);
			snapshots[index] = NO_SNAPSHOT;
			order[added++] = index;
		}
	}
	return { snapshots, order };
}

/**
 * The binding adopting a prepared `bound` entry inside the batch of its message: `publish` gets it first, so a
 * derive recomputing in this batch reads the new binding through its reference; then a member the object had gets the
 * snapshot (`reset`), a new one its first value, in the entry's `order`; a member no longer granted fails (its replica
 * stays, for a later binding that has it again).
 */
export function adoptBound(
	granted: ReadonlySet<string>,
	methods: ReadonlyMap<string, MethodData>,
	names: MemberNames,
	snapshots: readonly (MemberSnapshot | undefined)[],
	order: readonly number[],
	previous: ReadonlyMap<string, Replica> | undefined,
	batch: Batch,
	label: string,
	contract: Contract,
	publish: (bound: Bound) => void,
): void {
	const replicas = new Map<string, Replica>();
	const bound: Bound = { granted, methods, names, replicas, eventNode: eventNodes(names.events) };
	publish(bound);
	for (const index of order) {
		const member = names.state[index]!;
		// Prepared: every index of the order has its snapshot.
		const state = snapshots[index]!;
		const replica = previous?.get(member);
		if (replica === undefined) {
			replicas.set(member, new Replica(batch, state));
		} else {
			replica.reset(state);
			replicas.set(member, replica);
		}
	}
	if (previous === undefined) return;
	// The replicas set above are the snapshot's members: the others are no longer granted.
	previous.forEach((replica, member) => {
		if (replicas.has(member)) return;
		replica.vanish(lacking(label, contract, member, "state member"));
		replicas.set(member, replica);
	});
}

/**
 * The members a binding joining now has not seen, each with its replica's count of values now (0 without one): its
 * own history starts there. Every member when the object is not live, else the members failed or missing from the
 * binding (not granted).
 */
export function unseen(bound: Bound, contract: Contract, live: boolean): ReadonlyMap<string, number> {
	const missing = new Map<string, number>();
	// Indexed once per join: a search of the binding's names per member made a join O(members²).
	const granted = new Set(bound.names.state);
	for (const member of currentMembers(contract).state.keys()) {
		const replica = bound.replicas.get(member);
		const good = live && granted.has(member) && replica?.start().kind === "value";
		if (!good) missing.set(member, replica?.generation ?? 0);
	}
	return missing;
}
