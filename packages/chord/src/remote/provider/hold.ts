// A hold arriving on a link and served here (§7, §22, W1): where it goes once the host published (waiting in the
// unbound index until then), why it is unbound (refused: kept in the index while it waits for a name, dependency model
// §1), the object it keeps, the notices of its object's failures and new attempts, the snapshot and subscription taken
// in one synchronous step when its `bound` goes (its first at the end of its turn, past the window; a rebinding when a
// slot of the window is free), and the ops of its members per batch (sent at once, or pending while the window is
// full), each member with its own Delta encoder. Across a reload a bound hold is kept while its object shows it live (a
// restart's open old attempt that binds its version, decision "Reload restarts every affected object"), then unbound
// (`loading` or `failed`, then a fresh `bound`; a `loading` one keeps its calls in flight and takes more by its old
// names); a version no longer bound or a removed type leaves it waiting unbound. A hold of an older version follows its
// object's adapted members (Q10). A bound hold taps its instance's event members from the counter value of its `bound`
// (decision "Events: fire-and-forget members"), until it unbinds. Its calls are decoded by what its consumer had
// applied when it sent them: one binding fence per unacknowledged `bound` (design §22; slice 14, where an admission may
// rebind a hold several times before the first `ack`).

import type { TelemetryContext } from "@nycode/telemetry";
import type { Context } from "../../context/index.ts";
import { type MemberNames, type MembersData, versionAt } from "../../contracts/internal.ts";
import { ChordError, type FailureCause, isChordError, type Principal } from "../../data/index.ts";
import { asChordError } from "../../data/internal.ts";
import {
	type Attempt,
	type Caller,
	type ChordObject,
	type Holder,
	type RefState,
	type Removal,
	retryWalk,
	revoked,
	type Serving,
	type UnboundRequest,
} from "../../host/internal.ts";
import {
	type BoundEntry,
	type FollowSet,
	type Limits,
	type Message,
	NO_FOLLOW_SET,
	oversized,
	readUtf8,
	type StateEntry,
	wireError,
} from "../../link/internal.ts";
import { NO_ITEMS } from "../../lists.ts";
import { Binding, type FollowedNames, followedNames, NO_NAMES } from "./binding.ts";
import type { ProviderSide } from "./provider.ts";
import { RelayedHold } from "./relay.ts";

/** A `hold` message. */
type HoldMessage = Extract<Message, { readonly kind: "hold" }>;

/**
 * What a `hold` message asks for. Whom it acts for is not part of it: a host takes that from the message once, as its
 * link allows (`ProviderSide`), and names it again only on a route link (`actingFor`). Its `chain` and `limit` are the
 * ones this host honours, sent on as they are when it relays the hold.
 */
export type HoldRequest = Omit<HoldMessage, "kind" | "origin" | "hold" | "principal" | "incarnation">;

/**
 * Where a hold stands: `unplaced` in the unbound index until the host's publication places it; `pending` until its
 * object is live (the activation, parking and retries; `told`: the failure its consumer was told, so the next attempt
 * is announced with `loading`); `binding` while its object is live and its `bound` waits (a first one for the end of
 * its turn, a rebinding for a slot); `bound` with the members its caller was granted and the members it follows.
 */
type HoldState =
	| { readonly kind: "unplaced"; readonly request: HoldRequest }
	| { readonly kind: "pending"; readonly told?: ChordError }
	| { readonly kind: "binding" }
	| Binding
	/**
	 * Refused where it arrived, with `cause`: `waiting` (not served here, another version, placed elsewhere by the
	 * provider's code) in the unbound index until a publication wakes it; `broken` (invalid params, a cycle, a route that
	 * refused, a part past the limits) until a `retry` restarts it.
	 */
	| { readonly kind: "refused"; readonly request: HoldRequest; readonly cause: FailureCause }
	| { readonly kind: "released" };

/**
 * What a call is decoded by: the names of a binding, the members granted at the hold's version and the names the
 * wire's indexes point into (while the hold rebinds after a `loading` its object's gate takes the call by name, design
 * §22; only contract data: kept after an unbind, it keeps no instance and no source), or the failure its consumer was
 * told (the call is refused with it: sent before the consumer learnt of the failure, its indexes are of a binding that
 * is gone).
 */
type Decoding =
	| { readonly kind: "names"; readonly members: MembersData; readonly names: MemberNames }
	| { readonly kind: "refused"; readonly error: ChordError };

/**
 * A binding fence (design §22): until its consumer acknowledged the `bound` numbered `until` (this host's own message
 * number), a call it sends was made before it applied that `bound`, so it is decoded by `before`.
 */
type Fence = { readonly until: number; readonly before: Decoding };

const PENDING: HoldState = { kind: "pending" };

const BINDING: HoldState = { kind: "binding" };

/**
 * What a hold's consumer follows (ERNDL-1242): the follow set it sent last, as its `hold` and `follow` messages name it
 * (indexes into its version's sorted state members, and the set's number, echoed with the fresh starts it makes and in
 * `bound`; kept across unbinds, rebinds and refusals); the followed members it names, checked against the hold's
 * version once its object is known (wire input: an index naming no followed member is a protocol error there; its
 * object counts them from its `hold` to its release); and its followed members waiting to be sent fresh, each with
 * the number of the set that started it (made by the first). One field per hold; most share `NOTHING_FOLLOWED`.
 */
type HoldFollows = FollowedNames & {
	readonly set: FollowSet;
};

/** A hold whose consumer follows nothing (set number 0): shared, never written. */
const NOTHING_FOLLOWED: HoldFollows = { set: NO_FOLLOW_SET, ...NO_NAMES };

/**
 * One hold served here: a reference to its object acting as its caller (the hold's principal). While pending, each
 * failure of its object is sent as `failed` (with the rest of its backoff window) and the next attempt as `loading`; a
 * hold that cannot be taken holds nothing: `failed { waiting }` (not served, another version) until a publication
 * re-runs its start, `failed { broken }` (invalid params, a cycle) until a `retry` does. Once live it binds, the first
 * time at the end of its turn, past the window (its `hold`'s answer), later when its link's window has a slot; then it
 * sends a part per batch that changed its members (or keeps their ops pending while the window is full), and `gone`
 * when its object ends. It counts as one of the host's references from its arrival to its end, bound or not.
 */
export class Hold implements Holder, UnboundRequest {
	readonly id: number;
	/** Whom the hold acts for: its calls run as it, with its origin's incarnation. */
	readonly caller: Caller;
	/** The limits per part of its params and its calls' arguments: its link's, the decoded one smaller when stamped (Q2). */
	readonly limits: Limits;
	readonly #provider: ProviderSide;
	#state: HoldState = PENDING;
	/** What it asks for (its params owned), once it started: it is placed again after a reload left it unbound. */
	#request: HoldRequest | undefined;
	/** The held object, from its binding until the hold is released. */
	#object: ChordObject | undefined;
	/**
	 * What decodes a call of a consumer that applied everything sent so far: the names of the last `bound`, or the
	 * failure it was told since; `undefined` before either.
	 */
	#latest: Decoding | undefined;
	/**
	 * One fence per `bound` its consumer has not acknowledged, oldest first: A, B, C sent before the first `ack` are two
	 * fences, and a call sent between B's and C's application is decoded by B's names. Each goes with the `ack` of
	 * its `bound` (`acknowledged`). Made by the first rebinding, dropped with the last fence: most holds bind once.
	 */
	#fences: Fence[] | undefined;
	/** Whether the hold counts as one of the host's references (`host.activity`): from its arrival until it ends. */
	#counted = true;
	/**
	 * Whether its first `bound` went (its `hold`'s answer), or a relay marked its hold `rebind` (its downstream had its
	 * answer): every later one is a rebinding, under the window.
	 */
	#answered = false;
	/** What its consumer follows (ERNDL-1242, `HoldFollows`): the shared `NOTHING_FOLLOWED` for most holds. */
	#follows: HoldFollows;

	constructor(id: number, provider: ProviderSide, caller: Caller, limits: Limits, follows: FollowSet) {
		this.id = id;
		this.#provider = provider;
		this.caller = caller;
		this.limits = limits;
		this.#follows = follows === NO_FOLLOW_SET ? NOTHING_FOLLOWED : { set: follows, ...NO_NAMES };
		provider.link.host.count("references", 1);
		provider.link.host.metrics.upDownCounter("chord.holds.active").add(1);
	}

	// Constants of every hold are getters on the class, not fields of each (8 B a field per hold).

	get kind(): "served" {
		return "served";
	}

	/** A hold is declared by no object on this host. */
	get dependent(): undefined {
		return undefined;
	}

	/** Presence lists show every hold. */
	get listed(): true {
		return true;
	}

	/** Whether the hold is bound: its members' changes are sent. */
	get bound(): boolean {
		return this.#state.kind === "bound";
	}

	/**
	 * Whether calls on it reach its object: bound, or by the names it was bound with while it rebinds (after a `loading`
	 * unbind: its fresh `bound` not sent yet).
	 */
	get callable(): boolean {
		return this.#decoding()?.kind === "names";
	}

	/**
	 * What a call it does not take is refused with: the failure its consumer was told (the call crossed that `failed` on
	 * the wire, and its consumer shows that cause), else `not_ready` (not bound yet).
	 */
	get refusal(): ChordError {
		const state = this.#state;
		if (state.kind === "refused") return state.cause.error;
		const decoding = this.#decoding();
		if (decoding?.kind === "refused") return decoding.error;
		return new ChordError({ code: "not_ready", message: `hold ${this.id}: not bound yet` });
	}

	/**
	 * What a call arriving now is decoded by: what its consumer had applied when it sent it, which is what the oldest
	 * `bound` it has not acknowledged replaced (another grant's indexes name other methods), else the latest.
	 */
	#decoding(): Decoding | undefined {
		const fences = this.#acknowledge();
		return fences.length > 0 ? fences[0]!.before : this.#latest;
	}

	/**
	 * Its consumer acknowledged one of this host's own messages: the fences that `ack` ends go (and what they keep: a
	 * binding's names, a failure). Whether none is left: its provider side asks it no more until it is fenced again.
	 */
	acknowledged(): boolean {
		return this.#acknowledge().length === 0;
	}

	/**
	 * Drops the fences its consumer acknowledged (acks arrive in order: they are the first ones) and returns the rest:
	 * a hold keeps one fence per `bound` not acknowledged yet, never one per rebinding of its life.
	 */
	#acknowledge(): readonly Fence[] {
		const fences = this.#fences;
		if (fences === undefined) return NO_ITEMS;
		while (fences.length > 0 && this.#provider.acknowledged(fences[0]!.until)) fences.shift();
		if (fences.length === 0) this.#fences = undefined;
		return fences;
	}

	/** Whom it acts for (the unbound index's revocation). */
	get principal(): Principal | undefined {
		return this.caller.principal;
	}

	/** Its consumer's contract version and fingerprint (its request's): the provider binds them or it waits. */
	get contract(): HoldRequest {
		return this.#request!;
	}

	/** Whether the hold holds no object: before the publication, or refused (revocation ends it, §4). */
	get unbound(): boolean {
		return this.#object === undefined && this.#state.kind !== "released";
	}

	/**
	 * Admits the hold: before the host's publication it waits in the unbound index, placed by the publication.
	 * Then its params within the link's part limit (`too_large/part`), then relayed (it is replaced by a relayed hold),
	 * or served here, its params opened and parsed (a malformed part is a protocol error), its object taken and followed
	 * (`moved`) in the turn it arrived. A hold that cannot be served here waits refused (`#refuse`).
	 */
	start(request: HoldRequest): void {
		// A relay's re-hold of a hold whose downstream had a `bound`: its binding is a rebinding.
		if (request.rebind === true) this.#answered = true;
		const { link } = this.#provider;
		if (!link.host.published) {
			this.#state = { kind: "unplaced", request: owned(request) };
			link.host.index(request.type, this, undefined);
			return;
		}
		let served: Serving;
		let text: string;
		try {
			const oversize = oversized(request.params, link.limits.part);
			if (oversize !== undefined) throw oversize;
			const placed = link.host.place(request, link, this.caller, link.context);
			if (placed.kind === "path") {
				// Counted where it is served: a relayed hold is not this host's reference.
				this.drop();
				// A message's lists are typed mutable; the hold's is never written.
				const relayed = { ...request, follows: this.#follows.set };
				new RelayedHold(this.id, this.#provider, relayed, this.caller, placed.path).start();
				return;
			}
			let params: unknown;
			try {
				// Read as text first (what `parsePart` does): the hold keeps it as its params.
				const json = link.openPart(request.params, this.limits, link.context);
				text = typeof json === "string" ? json : readUtf8(json);
				params = JSON.parse(text);
			} catch (error) {
				// Past its limits: the hold's \`too_large/part\`. No JSON: a protocol error, reported, and the link closes.
				if (isChordError(error, "too_large")) throw error;
				link.host.report({ kind: "protocol_error", error });
				link.close();
				return;
			}
			served = link.host.serving(request, params, this.caller.principal!, link.context);
		} catch (error) {
			this.#refuse(request, { kind: "broken", error: asChordError(error, request.type) });
			return;
		}
		if (served.kind === "waiting") {
			this.#refuse(request, served.cause);
			return;
		}
		const { object } = served;
		const { set } = this.#follows;
		// Most holds follow nothing: no version looked up.
		if (set.members.length > 0) {
			const names = followedNames(versionAt(object.served.contract, request.version), set.members);
			if (names === undefined) {
				this.#protocolError(`follows ${set.members.join(",")}`);
				return;
			}
			this.#follows = { set, ...names };
		}
		// Its params as the text they parsed from (strict UTF-8): the same bytes on the wire when it is relayed or placed
		// again, and owned, no view of the message they came in (which the link's buffers may hold). A copy of the bytes
		// kept 232 B per hold for a few bytes of JSON. Its type name and fingerprint are its object's contract's strings
		// where they are equal (the same text: only who owns the memory changes, 64 B per hold), else its own: an object
		// may still have its old contract while a reload publishes a new one (serving checked the new one).
		const { contract } = object.served;
		const { type, fingerprint } = request;
		// Spread as `owned` did: every field of the request it came with, in its order.
		this.#request = {
			...request,
			type: type === contract.name ? contract.name : type,
			fingerprint: fingerprint === contract.fingerprint ? contract.fingerprint : fingerprint,
			params: text,
		};
		this.#object = object;
		object.hold(this);
		this.moved();
	}

	/**
	 * Woken by the unbound index (out of it already): before the publication, placed now; refused `waiting`, its start
	 * runs again, announced with `loading` (then `bound` or `failed`).
	 */
	wake(): void {
		const state = this.#state;
		if (state.kind === "unplaced") {
			this.#state = PENDING;
			this.start(state.request);
		} else if (state.kind === "refused") {
			this.#restart(state.request);
		}
	}

	/**
	 * The object's state changed, or the hold took it: a pending hold binds once its object shows it live (its first
	 * `bound` at the end of its turn, a rebinding's when a slot is free), sends each failure, and announces the attempt
	 * after a failure with `loading`. A bound hold (or one whose `bound` waits) whose object no longer shows it live goes
	 * back to pending (slice 7b §6).
	 */
	moved(): void {
		const current = this.#state;
		const object = this.#object;
		if (object === undefined) return;
		if (current.kind === "bound" || current.kind === "binding") {
			const shown = this.#shown(object);
			if (shown.kind === "live") return;
			// Its instance still changes (a live failure's admitted commits, a restart's old attempt draining): its state
			// follows it on until it stopped (decision "References are the only indirection"); its events stop now, as a
			// reference's do: a binding not shown live gets no event (decision "Events: fire-and-forget members").
			if (current.kind === "bound" && object.attachable === current.instance) {
				current.untap();
				return;
			}
			this.#unbind(shown.kind === "failed" ? shown.cause : undefined, object);
		}
		this.#pending(object);
	}

	/**
	 * What its object shows to its version and fingerprint: `live` also while a restart's open old attempt binds them
	 * (decision "Reload restarts every affected object", rule 5).
	 */
	#shown(object: ChordObject): RefState {
		const { version, fingerprint } = this.contract;
		return object.stateFor(version, fingerprint);
	}

	/**
	 * Its object no longer shows it live (a restart, a live failure): no longer subscribed or waiting to send its `bound`,
	 * pending again. With `cause` (a failure, sent by `#pending`, which a consumer applies to a bound hold as a rebinding
	 * too, model §5) its calls in flight are rejected with its error, `forbidden/revoked` for a denial (slice 14 §2.2:
	 * access withdrawn under a running call). Without (`loading`, which tells the consumer it rebinds) they stay, and
	 * calls by the names it was bound with keep arriving (sent before its consumer learnt of the `loading`): each gets
	 * exactly one answer from what it waits on, the instance it already runs on (its result, or `released` at the seal) or
	 * its object's gate (the new instance's result, its failure, `park_timeout`, its end), design §22.
	 */
	#unbind(cause: FailureCause | undefined, object: ChordObject): void {
		const state = this.#state;
		if (state.kind === "bound") state.unfollowAll();
		if (cause !== undefined) {
			const { error } = cause;
			this.#provider.unbound(this, cause.kind === "denied" ? revoked(object.label, error) : error);
			this.#state = PENDING;
			return;
		}
		this.#provider.unbind(this);
		this.#state = PENDING;
		this.#provider.send({ kind: "loading", hold: this.id });
	}

	/**
	 * A `retry` message with `hops` left of its budget: the object is asked for an attempt now (it ignores this unless
	 * failed; parked, it passes it on, to other hosts with one hop less); a refused hold is started again (a route's
	 * `authorize` may admit it now).
	 */
	retry({ hops }: Extract<Message, { readonly kind: "retry" }>): void {
		const state = this.#state;
		if (state.kind !== "refused") {
			this.#object?.retry(retryWalk(hops - 1));
			return;
		}
		if (state.cause.kind === "waiting") this.#provider.link.host.unindex(state.request.type, this);
		this.#restart(state.request);
	}

	/** The pending hold's part of `moved`: binds once live, sends each failure, announces the next attempt. */
	#pending(object: ChordObject): void {
		const current = this.#state;
		if (current.kind !== "pending") return;
		const state = this.#shown(object);
		if (state.kind === "live") {
			// A member its version has plain that the instance's has followed is waited for (ERNDL-1242): its `bound`
			// carries it; the object tells its holders once it has its first outcome.
			if (!object.hydratedFor(this.contract.version)) return;
			this.#state = BINDING;
			if (this.#answered) this.#provider.rebind(this);
			else this.#provider.answer(this);
		} else if (state.kind === "failed") {
			// Each failure and each new cause (a parked object's blocker changed) is a message of its own.
			const { cause, retryAt } = state;
			const retryIn = retryAt === undefined ? {} : { retryIn: Math.max(0, retryAt - Date.now()) };
			const failed = { kind: cause.kind, error: wireError(cause.error) };
			this.#provider.send({ kind: "failed", hold: this.id, cause: failed, ...retryIn });
			// Told a failure, its consumer rejects what it still waits on: calls by the old names are not taken any more.
			// One that still arrives was sent before its consumer learnt of the failure; for a denial that is access
			// withdrawn under the call (`forbidden/revoked`), whether it had reached this host or not.
			const refusal = cause.kind === "denied" ? revoked(object.label, cause.error) : cause.error;
			this.#latest = { kind: "refused", error: refusal };
			this.#state = { kind: "pending", told: cause.error };
		} else if (state.kind === "loading" && current.told !== undefined) {
			this.#provider.send({ kind: "loading", hold: this.id });
			this.#state = PENDING;
		}
	}

	/** Starts a refused hold again, announced with `loading`. */
	#restart(request: HoldRequest): void {
		this.#state = PENDING;
		this.#provider.send({ kind: "loading", hold: this.id });
		this.start(request);
	}

	/** Calls a method of the held object as the hold's caller, its span under `parent` (the call's carrier, extracted). */
	call(method: string, args: unknown, parent: TelemetryContext, context: Context): Promise<unknown> {
		return this.#object!.callAs(method, args, context, this.caller, this.contract.version, parent);
	}

	/**
	 * The method at `index` of the binding's members (while it rebinds, of the names its consumer still has: its object
	 * answers by name) and whether its result carries byte segments (its schema has a `bytes()` leaf). Throws on an index
	 * outside them (a protocol error); a hold that is not callable has none.
	 */
	method(index: number): { readonly name: string; readonly resultBytes: boolean } {
		const decoding = this.#decoding();
		const bound = decoding?.kind === "names" ? decoding : undefined;
		const name = bound?.names.methods[index];
		if (name === undefined) throw new Error(`hold ${this.id}: no method ${index}`);
		return { name, resultBytes: bound!.members.methods.get(name)!.result.bytes };
	}

	/**
	 * The hold's binding, sent at the end of its turn (its first) or when a slot is free. The snapshot of every member, as
	 * a value or failed, and the subscription are taken in this synchronous step (race 2), so each member's next ops
	 * continue exactly from it, and its event members are tapped from the counter value now: it gets only what is emitted
	 * after its `bound`. Names travel as indexes into the bound version (2b). Counts one encode (`chord.link.encodes`).
	 */
	boundEntry(context: Context): BoundEntry {
		const object = this.#object!;
		// It binds the instance its object shows it (`#shown` live): the live one, or a restart's open old attempt; the
		// object tells its holds at that attempt's seal (`moved`), so a hold waiting for a slot never binds it later.
		const instance = object.instance!;
		const binding = this.#bind(instance);
		this.#answered = true;
		return binding.snapshot(object, this.contract.version, this.#follows.named, this.#follows.set.n, context);
	}

	/**
	 * The binding: the members its caller was granted and their names at the hold's version, with no member followed yet.
	 * What its consumer's calls were decoded by so far is fenced until it acknowledged this `bound`, the next of this
	 * host's own messages.
	 */
	#bind(instance: Attempt): Binding {
		const binding = new Binding(this, this.#provider, instance);
		const latest = this.#latest;
		if (latest !== undefined) {
			this.#fences ??= [];
			this.#fences.push({ until: this.#provider.nextOwn, before: latest });
			this.#provider.fenced(this);
		}
		this.#latest = { kind: "names", members: binding.members, names: binding.names };
		this.#state = binding;
		return binding;
	}

	/**
	 * This batch's entry of the `state` message (`Binding.entry`): the members it changed with their ops, and the
	 * members that failed. Only a bound hold has one.
	 */
	entry(context: Context): StateEntry {
		// The window asks it only while bound (`flush`), an invariant the types cannot express.
		return (this.#state as Binding).entry(context);
	}

	/**
	 * Its consumer follows `members` now, its follow set numbered `n` (a `follow` message, ERNDL-1242): kept; once its
	 * object is known the set is checked where it arrives (an index naming no followed member of the hold's version is
	 * a protocol error: reported, and the link closes) and its object counts the change. On a bound hold each followed
	 * member it follows now and did not is subscribed and starts fresh (its value as `[["r", value]]` when it has one,
	 * else its first frame, echoing `n`), and each it no longer follows is unsubscribed, with whatever of it waited to be
	 * sent and its encoder. Before its object is known (unplaced, refused) its start checks the set.
	 */
	follow(members: readonly number[], n: number): void {
		// A message's lists are typed mutable; this one is never written.
		const set = { members: members as number[], n };
		const object = this.#object;
		if (object === undefined) {
			this.#follows = { set, ...NO_NAMES };
			return;
		}
		const follows = followedNames(versionAt(object.served.contract, this.contract.version), members);
		if (follows === undefined) {
			this.#protocolError(`follows ${members.join(",")}`);
			return;
		}
		const before = this.#follows;
		this.#follows = { set, ...follows };
		for (const member of before.names) if (!follows.named.has(member)) object.memberFollowed(member, false);
		for (const member of follows.names) if (!before.named.has(member)) object.memberFollowed(member, true);
		const state = this.#state;
		if (state.kind === "bound") state.refollow(object, this.contract.version, follows.named);
	}

	/** The number of the follow set its consumer sent last: fresh starts of its binding echo it. */
	get followsN(): number {
		return this.#follows.set.n;
	}

	/** Wire input it cannot take (`what` of its follow set): a protocol error, reported, and its link closes. */
	#protocolError(what: string): void {
		const { link } = this.#provider;
		link.host.report({ kind: "protocol_error", error: new Error(`hold ${this.id}: ${what}: no followed member`) });
		link.close();
	}

	/** The window is full: this batch's ops join the members' pending queues (raw, never mutated). */
	queue(): void {
		// The window queues it only while bound (`flush`), an invariant the types cannot express.
		(this.#state as Binding).queue();
	}

	/**
	 * The entry of a freed slot's `state` message: each member's pending ops encoded once, or `[["r", value]]` after an
	 * overflow, all reflecting the latest commit; and the members that failed meanwhile. Counts one encode per hold.
	 */
	pendingEntry(context: Context): StateEntry {
		// Only a bound hold has pending ops, an invariant the types cannot express.
		return (this.#state as Binding).pendingEntry(context);
	}

	/** The consumer released the hold, or its link closed: its waits stop and its object loses this reference. */
	release(): void {
		this.drop();
		this.#object?.unhold(this);
		this.#object = undefined;
	}

	/** Ends the hold without releasing its object (the host closes and ends its objects itself). */
	drop(): void {
		const state = this.#state;
		const { host } = this.#provider.link;
		if (state.kind === "bound") {
			state.unfollowAll();
		} else if (state.kind === "unplaced" || (state.kind === "refused" && state.cause.kind === "waiting")) {
			host.unindex(state.request.type, this);
		}
		this.#state = { kind: "released" };
		if (this.#counted) {
			host.count("references", -1);
			host.metrics.upDownCounter("chord.holds.active").add(-1);
		}
		this.#counted = false;
	}

	/**
	 * The object ended while held (revocation; a reload, slice 7b), or the hold was revoked (or its host closed) while it
	 * held no object: the hold sends `gone` with `error`.
	 */
	end(error: ChordError): void {
		if (this.#state.kind === "released") return;
		this.#provider.forget(this, error);
		this.drop();
		this.#object = undefined;
		this.#provider.send({ kind: "gone", hold: this.id, error: wireError(error) });
	}

	/** The followed members its consumer follows now (ERNDL-1242), as its object counts them. */
	followedMembers(): readonly string[] {
		return this.#follows.names;
	}

	/** A hold over a link follows its object's instances in `moved` (a fresh `bound` for a new one). */
	retarget(): void {}

	/** A hold over a link holds a remote object, which has no `queries` member: no reader of its named queries to tell. */
	queriesChanged(): void {}

	/** It moves nothing in `retarget`. */
	get following(): false {
		return false;
	}

	/**
	 * Its object left it (slice 7b §6): its type was removed (`not_served`) or its provider no longer binds the hold's
	 * version (`version`): no longer subscribed, its calls in flight rejected, it waits refused with `removal.cause` in
	 * the host's index (a publication starts it again) and the consumer is sent `failed`, which unbinds a bound hold.
	 */
	removed(removal: Removal): void {
		const state = this.#state;
		if (state.kind === "released" || this.#object === undefined) return;
		if (state.kind === "bound") state.unfollowAll();
		this.#provider.unbound(this, removal.cause.error);
		this.#object = undefined;
		this.#refuse(this.contract, removal.cause);
	}

	/**
	 * Refuses the hold with `cause`, holding nothing: it keeps `request`, indexed under its type while `waiting` (a
	 * publication starts it again), for a `retry` otherwise.
	 */
	#refuse(request: HoldRequest, cause: FailureCause): void {
		this.#state = { kind: "refused", request: owned(request), cause };
		this.#latest = { kind: "refused", error: cause.error };
		if (cause.kind === "waiting") this.#provider.link.host.index(request.type, this, cause);
		this.#provider.send({
			kind: "failed",
			hold: this.id,
			cause: { kind: cause.kind, error: wireError(cause.error) },
		});
	}
}

/** `request` with its params owned, not a view of the message they came in (which the link's buffers may hold). */
function owned(request: HoldRequest): HoldRequest {
	const { params } = request;
	return typeof params === "string" ? request : { ...request, params: (params as Uint8Array).slice() };
}
