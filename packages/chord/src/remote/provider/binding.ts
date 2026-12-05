// A hold's binding (§7, §22, ERNDL-1242): the members its caller was granted at the hold's version and their names,
// the snapshot and subscription of every member taken in one synchronous step when its `bound` goes, the members its
// consumer follows (subscribed fresh, their starts echoing the follow set's number), the ops of the members per batch
// (sent at once, or pending while the window is full), each member with its own Delta encoder, and the taps of the
// instance's event members until it unbinds.

import type { Context } from "../../context/index.ts";
import {
	grantedAt,
	grantedMembers,
	grantIndexes,
	type MemberNames,
	type MembersData,
	memberOrder,
	sortedState,
	type VersionData,
	versionAt,
} from "../../contracts/internal.ts";
import { type Encoder, encoder, type Op, PendingOps } from "../../delta/index.ts";
import type { Attempt, ChordObject, EventNode, Tap } from "../../host/internal.ts";
import type { JsonValue } from "../../json.ts";
import {
	type BoundEntry,
	type FailedMember,
	type FreshMember,
	jsonPart,
	NO_FRESH,
	NO_RETIRED,
	type StateEntry,
	wireError,
} from "../../link/internal.ts";
import { appended, NO_ITEMS } from "../../lists.ts";
import { type DeriveSource, Source, type Subscriber, type WatchStart } from "../../state/internal.ts";
import { chordMetrics } from "../../telemetry.ts";
import type { WatchCall } from "../../watch.ts";
import type { Hold } from "./hold.ts";
import type { ProviderSide } from "./provider.ts";

/** No event taps: a binding without event members, or no longer shown live. */
const NO_TAPS: readonly (readonly [EventNode, Tap])[] = [];

/** The followed members a follow set names, as a list (its object counts them) and as a set (each member asks it). */
export type FollowedNames = { readonly names: readonly string[]; readonly named: ReadonlySet<string> };

/** No followed member named. */
export const NO_NAMES: FollowedNames = { names: NO_ITEMS, named: new Set() };

/**
 * The followed members `indexes` name (ERNDL-1242: into `version`'s sorted state members, grantable ones included),
 * each once, as a list and a set; `undefined` when one names no followed member (wire input: its caller's protocol
 * error).
 */
export function followedNames(version: VersionData, indexes: readonly number[]): FollowedNames | undefined {
	if (indexes.length === 0) return NO_NAMES;
	const names = sortedState(version);
	const named = new Set<string>();
	for (const index of indexes) {
		const member = names[index];
		if (member === undefined || !version.followed.has(member)) return undefined;
		named.add(member);
	}
	return { names: [...named], named };
}

/**
 * A hold's binding: what its `bound` grants, while its object shows it live. Its subscriptions feed the members' calls
 * into its hold's batch (`advanced`): failures fold per member (a failure drops what was pending for it and replaces
 * one not sent yet, one at most per member however long the consumer stalls; the value after it, a root replacement,
 * replaces the failure), a retirement waits for a value. Its followed members waiting to be sent fresh (`#fresh`),
 * each with the number of the set that started it, die with it: an unbound hold follows nothing.
 */
export class Binding {
	readonly kind = "bound" as const;
	/** The hold's version of its instance's contract (its followed members). */
	readonly version: VersionData;
	/** The members granted to its caller, at the hold's version. */
	readonly members: MembersData;
	/** Their names, which the wire's indexes point into. */
	readonly names: MemberNames;
	/** The members it follows, in the order they were subscribed. */
	followed: readonly Followed[] = NO_ITEMS;
	/** The instance it was bound to: it follows it on while it still changes (a restart's open old attempt). */
	readonly instance: Attempt;
	readonly #hold: Hold;
	readonly #provider: ProviderSide;
	/** The members the current batch changed, with their ops, in order. */
	#changes: readonly (readonly [Followed, readonly Op[]])[] = NO_ITEMS;
	/** The members that failed since the last message that carried this hold, by member in the order they first failed. */
	#failed: Map<number, FailedMember> | undefined;
	/** The members whose document was retired since the last message that carried this hold (ORed while it waits). */
	#retired: readonly number[] = NO_RETIRED;
	#touched = false;
	/**
	 * The binding's taps on its instance's event members: their events go into the event flush's message; the shared
	 * empty list for a binding without event members, and once its object no longer shows it live (state may still
	 * follow its instance then).
	 */
	#taps: readonly (readonly [EventNode, Tap])[] = NO_TAPS;
	/** The followed members waiting to be sent fresh, each with the number of the set that started it. */
	#fresh: Map<Followed, number> | undefined;

	constructor(hold: Hold, provider: ProviderSide, instance: Attempt) {
		this.#hold = hold;
		this.#provider = provider;
		this.instance = instance;
		const { contract } = instance.served;
		const version = versionAt(contract, hold.contract.version);
		// Its version's names (an older consumer's: a given member removed since included), as its `bound` grants them.
		const members = grantedMembers(version, grantedAt(contract, hold.contract.version, instance.granted));
		this.version = version;
		this.members = members;
		this.names = memberOrder(members);
	}

	/**
	 * The binding's snapshot, taken in this synchronous step with the subscription (race 2), so each member's next ops
	 * continue exactly from it: every member of the hold's version as a value or failed — a followed member its
	 * consumer does not follow neither subscribed nor sent (ERNDL-1242), one without a value yet starting fresh — and
	 * its event members tapped from the counter value now (it gets only what is emitted after its `bound`). Names
	 * travel as indexes into the bound version (2b). Counts one encode (`chord.link.encodes`).
	 */
	snapshot(object: ChordObject, version: number, named: ReadonlySet<string>, n: number, context: Context): BoundEntry {
		const { instance } = this;
		const members: BoundEntry["members"][number][] = [];
		// Followed members whose value is past the link's limits: dropped from the binding in one pass at the end.
		let oversized: Set<Followed> | undefined;
		const failed: FailedMember[] = [];
		const at = this.version;
		const names = this.names.state;
		for (let index = 0; index < names.length; index++) {
			const member = names[index]!;
			const followedMember = at.followed.has(member);
			// A followed member its consumer does not follow is neither subscribed nor sent (ERNDL-1242).
			if (followedMember && !named.has(member)) continue;
			const source = this.#sourceOf(object, member, version);
			// A followed member is subscribed first: it has a value only while followed (a paused list runs again).
			const followed = followedMember ? this.#follow(index, source) : undefined;
			let value: JsonValue;
			if (followed !== undefined) {
				// A followed member's start tells none from a failure: none yet (a reader runs now), its first frame or
				// failure goes as a fresh start.
				const start = followed.source instanceof Source ? followed.source.start() : undefined;
				if (start?.kind === "none") {
					this.#markFresh(followed, n);
					continue;
				}
				if (start?.kind === "failed") {
					// It is followed already: it recovers with a root replacement.
					failed.push({ member: index, error: wireError(start.error) });
					continue;
				}
				value = start === undefined ? source.value : start.value;
			} else {
				try {
					value = source.value;
				} catch (error) {
					// A failed member (a derive whose compute throws; a member its version has plain, its hold waited for
					// to have an outcome) is followed: it recovers with a root replacement.
					failed.push({ member: index, error: wireError(error) });
					if (source instanceof Source) this.#follow(index, source);
					continue;
				}
			}
			try {
				members.push({ member: index, value: this.#provider.link.part(jsonPart(value), context) });
			} catch (error) {
				// A value past the link's limits: failed for this hold, which takes no more of it.
				failed.push({ member: index, error: wireError(error) });
				if (followed !== undefined) {
					this.#dropFollowed(followed);
					oversized ??= new Set();
					oversized.add(followed);
				}
				continue;
			}
			// A constant never changes: nothing to follow.
			if (followed === undefined && source instanceof Source) this.#follow(index, source);
		}
		if (oversized !== undefined) {
			const dropped = oversized;
			this.followed = this.followed.filter((followed) => !dropped.has(followed));
		}
		// A binding without event members taps nothing (no cost per binding for contracts without events).
		if (this.names.events.length > 0) this.#tapEvents(version);
		chordMetrics(context.telemetry.metrics).counter("chord.link.encodes").add(1);
		const granted = grantIndexes(instance.served.contract, version, instance.granted);
		// After no follow set (most holds): no number at all, as before followed members.
		return n === 0
			? { hold: this.#hold.id, granted, members, failed }
			: { hold: this.#hold.id, granted, members, failed, follows: n };
	}

	/**
	 * This batch's entry of the `state` message: the members it changed with their ops, each encoded once with its
	 * member's encoder, and the members that failed; resets both. Counts one encode per hold (`chord.link.encodes`).
	 */
	entry(context: Context): StateEntry {
		const { link } = this.#provider;
		const members = this.#take().map(([followed, ops]) => ({
			member: followed.index,
			ops: link.part(jsonPart(followed.encoder.encode(ops)), context),
		}));
		return this.#entry(members, context);
	}

	/** The window is full: this batch's ops join the members' pending queues (raw, never mutated). */
	queue(): void {
		for (const [followed, ops] of this.#take()) {
			followed.pending ??= new PendingOps();
			followed.pending.push(ops);
		}
	}

	/**
	 * The entry of a freed slot's `state` message: each member's pending ops encoded once, or `[["r", value]]` after an
	 * overflow, all reflecting the latest commit; and the members that failed meanwhile. Counts one encode per hold.
	 */
	pendingEntry(context: Context): StateEntry {
		const { link } = this.#provider;
		const members: StateEntry["members"][number][] = [];
		for (const followed of this.followed) {
			const { index, source, pending } = followed;
			if (pending === undefined || pending.size === 0) continue;
			const taken = pending.take();
			const ops = taken.kind === "replace" ? [["r", source.value] as const] : taken.ops;
			if (ops.length > 0) {
				members.push({ member: index, ops: link.part(jsonPart(followed.encoder.encode(ops)), context) });
			}
		}
		return this.#entry(members, context);
	}

	/**
	 * The binding follows what the hold's consumer follows now (ERNDL-1242): each member no longer followed is
	 * unsubscribed, each newly followed one starts fresh, in a batch (the fresh values leave in one `state` message at
	 * its end).
	 */
	refollow(object: ChordObject, version: number, named: ReadonlySet<string>): void {
		const at = this.version;
		const names = this.names.state;
		// One pass over what it subscribes: kept, or stopped (with whatever of it waited); then one over the names.
		const kept: Followed[] = [];
		const subscribed = new Set<number>();
		let stopped: Set<number> | undefined;
		for (const followed of this.followed) {
			const member = names[followed.index]!;
			if (!at.followed.has(member) || named.has(member)) {
				kept.push(followed);
				subscribed.add(followed.index);
				continue;
			}
			this.#dropFollowed(followed);
			stopped ??= new Set();
			stopped.add(followed.index);
		}
		if (stopped !== undefined) {
			this.followed = kept;
			const gone = stopped;
			if (this.#retired.length > 0) this.#retired = this.#retired.filter((index) => !gone.has(index));
		}
		const { link } = this.#provider;
		link.host.batch.within(() => {
			for (let index = 0; index < names.length; index++) {
				const member = names[index]!;
				if (!named.has(member) || subscribed.has(index)) continue;
				this.#startFollowing(index, this.#sourceOf(object, member, version));
			}
		}, link.context);
	}

	/** Stops following every member of the binding, and its event members. */
	unfollowAll(): void {
		for (const followed of this.followed)
			if (followed.source instanceof Source) followed.source.unsubscribe(followed);
		// The fresh starts die with the binding: an unbound hold follows nothing.
		this.#fresh = undefined;
		this.untap();
	}

	/** A call of followed member `followed`'s source (its subscription): fed into this hold's batch (`#follow`). */
	advanced(followed: Followed, call: WatchCall<JsonValue>): void {
		this.#touch();
		if (call.kind === "failed") {
			followed.pending?.take();
			// By member, in the order they first failed: a later failure replaces the one waiting in its place (a `Map`
			// keeps a replaced key's position), and none is searched for.
			this.#failed ??= new Map();
			this.#failed.set(followed.index, { member: followed.index, error: wireError(call.error) });
			return;
		}
		const { index } = followed;
		this.#failed?.delete(index);
		const { ops, retired } = call;
		// A retired derive's frame may carry no ops (rule 21): only the flag travels.
		if (ops.length > 0) this.#changes = appended(this.#changes, [followed, ops]);
		// A new list per retirement (rare): the shared empty one is never written to.
		if (retired && !this.#retired.includes(index)) this.#retired = [...this.#retired, index];
	}

	/** The source a hold of its version reads for `member`: an older version's is its instance's mapping (Q10). */
	#sourceOf(object: ChordObject, member: string, version: number): DeriveSource {
		return version === object.served.contract.version
			? object.stateMembers.get(member)!
			: object.liveMember(member, version);
	}

	/**
	 * Starts following member `index` fresh: subscribed (a paused reader runs), its value queued as
	 * `[["r", value]]` when it has one, its failure when it fails, else nothing until its first frame; the entry that
	 * carries it lists it as fresh.
	 */
	#startFollowing(index: number, source: DeriveSource): void {
		const followed = this.#follow(index, source);
		this.#markFresh(followed, this.#hold.followsN);
		const start = startOf(source);
		if (start.kind === "value") {
			this.advanced(followed, { kind: "value", value: start.value, ops: [["r", start.value]], retired: false });
		} else if (start.kind === "failed") {
			this.advanced(followed, { kind: "failed", error: start.error });
		}
	}

	/**
	 * Stops following `followed`: unsubscribed, its waiting fresh start and failure dropped (its ops pending for a slot
	 * go with it once its caller drops it from the binding; a `follow` arrives outside any batch, so the batch's own
	 * changes are empty).
	 */
	#dropFollowed(followed: Followed): void {
		if (followed.source instanceof Source) followed.source.unsubscribe(followed);
		this.#fresh?.delete(followed);
		this.#failed?.delete(followed.index);
	}

	/**
	 * `followed` starts fresh, for the follow set applied last: the next entry that carries it says so. Only a followed
	 * member its consumer follows starts fresh.
	 */
	#markFresh(followed: Followed, n: number): void {
		this.#fresh ??= new Map();
		this.#fresh.set(followed, n);
	}

	/**
	 * Follows member `index` from its snapshot on (a failed one too: it may recover in this hold): its own encoder and
	 * pending queue, and a subscription feeding its calls into this hold's batch.
	 */
	#follow(index: number, source: DeriveSource): Followed {
		const followed = new Followed(this, index, source);
		// A constant never changes: nothing to subscribe to.
		if (source instanceof Source) source.subscribe(followed);
		this.followed = appended(this.followed, followed);
		return followed;
	}

	/** Takes the current batch's changes; the binding is untouched again. */
	#take(): readonly (readonly [Followed, readonly Op[]])[] {
		const changes = this.#changes;
		this.#changes = NO_ITEMS;
		this.#touched = false;
		return changes;
	}

	/** A state entry with `members` and the failures and retirements since the last one; counts one encode. */
	#entry(members: StateEntry["members"], context: Context): StateEntry {
		// A message's lists are its own (`Message` types them mutable): a fresh list, of the failures in the order they
		// first failed.
		const failures = this.#failed;
		const failed = failures === undefined ? [] : [...failures.values()];
		const waiting = this.#fresh;
		const fresh = waiting === undefined || waiting.size === 0 ? NO_FRESH : this.#takeFresh(waiting, members, failed);
		let retired = this.#retired;
		this.#failed = undefined;
		this.#retired = NO_RETIRED;
		if (retired.length > 0 && failures !== undefined && failures.size > 0) {
			// A failed member's retirement travels with its next value, never with its failure.
			const kept = retired.filter((index) => failures.has(index));
			if (kept.length > 0) {
				this.#retired = kept;
				retired = retired.filter((index) => !failures.has(index));
			}
		}
		chordMetrics(context.telemetry.metrics).counter("chord.link.encodes").add(1);
		return { hold: this.#hold.id, members, failed, retired, fresh };
	}

	/**
	 * The fresh members this entry carries (their ops or failure), each with the number of the follow set that started
	 * it: listed, and fresh no more.
	 */
	#takeFresh(
		waiting: Map<Followed, number>,
		members: StateEntry["members"],
		failed: readonly FailedMember[],
	): readonly FreshMember[] {
		// The members this entry carries, indexed once: O(members + waiting), never a search per waiting member.
		const carried = new Set<number>();
		for (const { member } of members) carried.add(member);
		for (const { member } of failed) carried.add(member);
		const fresh: FreshMember[] = [];
		for (const [followed, n] of waiting) {
			if (!carried.has(followed.index)) continue;
			fresh.push({ member: followed.index, n });
			waiting.delete(followed);
		}
		return fresh.length === 0 ? NO_FRESH : fresh;
	}

	#touch(): void {
		if (this.#touched) return;
		this.#touched = true;
		this.#provider.touched(this.#hold);
	}

	/** Stops its event members (its state may still follow its instance). */
	untap(): void {
		if (this.#taps === NO_TAPS) return;
		for (const [node, tap] of this.#taps) node.untap(tap);
		this.#taps = NO_TAPS;
	}

	/** Taps the event members of the binding (it has some) on its instance at `version`, from the counter now. */
	#tapEvents(version: number): void {
		const names = this.names.events;
		const boundAt = this.#provider.link.host.events.counter;
		const taps: (readonly [EventNode, Tap])[] = [];
		for (const [index, member] of names.entries()) {
			const node = this.instance.eventNode(member, version);
			if (node === undefined) continue;
			const tap: Tap = {
				boundAt,
				deliver: (entry, flush) => this.#provider.queueEvent(this.#hold.id, index, entry, flush),
			};
			node.tap(tap);
			taps.push([node, tap]);
		}
		this.#taps = taps;
	}
}

/**
 * A state member a bound hold follows: its index in the bound version, its source, and the subscriber of its source
 * itself (its calls go to its binding: `Binding.advanced`); its own encoder (R1, path interning) and the ops waiting
 * for a slot of the window, each made by its first use (a fresh encoder has no state; most members never wait). A
 * followed member cost a subscriber record with three closures, an encoder (a set and a map) and a queue up front,
 * about 0.5 KiB.
 */
export class Followed implements Subscriber {
	readonly index: number;
	/** Its source (subscribed when it changes, a constant's never). */
	readonly source: DeriveSource;
	/** The ops waiting for a slot of the window, once some waited. */
	pending: PendingOps | undefined;
	readonly #binding: Binding;
	#encoder: Encoder | undefined;

	constructor(binding: Binding, index: number, source: DeriveSource) {
		this.#binding = binding;
		this.index = index;
		this.source = source;
	}

	/** Its encoder, made by its first encode. */
	get encoder(): Encoder {
		this.#encoder ??= encoder();
		return this.#encoder;
	}

	advance(call: WatchCall<JsonValue>): void {
		this.#binding.advanced(this, call);
	}

	/** The member's source ended with its object, which ends this hold. */
	end(): void {}

	endAfterDelivery(): void {}
}

/** What a hold takes of `source` (a constant's value at once). */
function startOf(source: DeriveSource): WatchStart {
	return source instanceof Source ? source.start() : { kind: "value", value: source.value };
}
