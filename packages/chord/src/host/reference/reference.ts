// References (§7): what `get` and `hold` return, a plain object built from the contract's members, and its binding to
// the object: counted as a reference, it follows the object's state, parks calls while loading, keeps the
// per-reference watches and event subscriptions and is released once. A binding whose object a reload removed, or
// whose version it no longer binds, waits unbound and binds again (slice 7b §6); one of an older version reads adapted
// members (Q10).

import { BACKGROUND_CONTEXT, type Context } from "../../context/index.ts";
import type { Contract, EventSubscription } from "../../contracts/index.ts";
import { currentVersion, grantedMembers, NO_GRANTS } from "../../contracts/internal.ts";
import { ChordError, type FailureCause, type Principal } from "../../data/index.ts";
import { stackless } from "../../data/internal.ts";
import type { KeyedSlot } from "../../documents/internal.ts";
import type { JsonValue } from "../../json.ts";
import { appended, NO_ITEMS } from "../../lists.ts";
import { type Batch, type DeriveSource, openWhenValued, valueless } from "../../state/internal.ts";
import type { Watch } from "../../watch.ts";
import type { ResolvedCached } from "../cached/cached-member.ts";
import { type Caller, withLinkedAbortSignal } from "../call-context/ctx.ts";
import type { EventListener, EventNode, HostEvents } from "../members/events.ts";
import type { PinnedKey } from "../object/attempt/self.ts";
import type { Holder, Removal } from "../object/object/holder.ts";
import type { ChordObject } from "../object/object.ts";
import type { ResolvedOrdered } from "../ordered/ordered-member.ts";
import type { QueriesChange, QueryFollower, ResolvedQuery } from "../queries/named-query.ts";
import type { UnboundRequest } from "../routing/unbound.ts";
import { ParkedCalls } from "./parked.ts";
import type { Ended, Failed, ReferenceState, RefState } from "./ref-state.ts";
import {
	type BindingState,
	type Bound,
	boundOf,
	createWatchableState,
	endBindingSources,
	type GrantProjection,
	lastFailureOf,
	projectGrant,
	refStateOf,
	waitedFailure,
} from "./reference/binding-state.ts";
import { InstanceFollowers } from "./reference/instance-followers.ts";
import { buildReference, KeyedMemberAt } from "./reference/member-handles.ts";
import type { Reference } from "./reference/shapes.ts";
import { type Attachable, type RetryWalk, retryWalk, type Target } from "./reference/target.ts";
import { type Decision, DONE, StateWaits, WAIT } from "./reference/waits.ts";
import {
	type BindingEvents,
	bindingEventTaps,
	detachBindingEvents,
	retargetBindingEvents,
	subscribeBindingEvents,
} from "./reference-events.ts";
import { ReferenceKeys } from "./reference-keys.ts";
import { ReferenceSource } from "./reference-source.ts";

/** A remote reference's key to whether the last state it settled in was live (`useLive`, `TuiScope.live`). */
export const WAS_LIVE = Symbol("chord.wasLive");

/**
 * A reference's binding to its object: counted by the object as one of its references while bound, and told of each
 * change of its state. Calls run while live, park while loading (sent in order once live) and reject while failed.
 * Released, or ended with its object, it ends the watches taken through it and rejects the calls made through it.
 */
export class Binding implements Holder, UnboundRequest {
	readonly reference: Reference<Contract>;
	/** Who calls through this reference: the principal it was got as, and this host's incarnation. */
	readonly caller: Caller;
	/** The contract's name, for errors. */
	readonly #name: string;
	/** The consumer's contract (its version is the binding's) until the reference is released (it keeps none then). */
	#contract: Contract | undefined;
	/** How long a call made while loading waits: the reference's `readyTimeout`. */
	readonly #parkTimeout: number;
	#state: BindingState;
	/** The watches taken through it, ended with it; made by the first. */
	#watches: Set<Watch<JsonValue>> | undefined;
	/**
	 * Aborted when the reference ends: its calls' callers are rejected and their handlers' contexts aborted. Made by the
	 * first call and dropped at the end, so a released reference keeps no error (whose stack keeps its frames).
	 */
	#calls: AbortController | undefined;
	/** Calls made while loading; made by the first. */
	#parked: ParkedCalls | undefined;
	/**
	 * Waits for a state (getters, member watches before the first binding); each checks the state at every change.
	 * Made by the first.
	 */
	#waits: StateWaits | undefined;
	/** `ref.state`, made on first access. */
	#refState: ReferenceState | undefined;
	/** The keys its object's factory pinned with `ref.member.at(key)`: pinned once bound, released with it. */
	#ats: readonly KeyedMemberAt[] = NO_ITEMS;
	/** Its state members as consumers follow them (`ReferenceSource`), by name; each made by its first use. */
	#sources: Map<string, ReferenceSource> | undefined;
	/** The keys of its object's keyed members it holds (key watches, `at(key)` pins); made by the first. */
	#heldKeys: ReferenceKeys | undefined;
	/** The instance it attached to last: it takes last values only from that one (never one it never followed). */
	#attached: Attachable | undefined;
	/** Whether presence lists show it: every reference but a restart's readiness bindings (`unlist`). */
	#listed = true;
	/** Its events, for a contract with event members only (one slot otherwise); dropped at its end (it keeps no host). */
	#events: BindingEvents | undefined;
	/**
	 * The state members it has not seen since it joined a shared remote object, each with its replica's count of values
	 * then (decision "References share one wire hold"); one is seen once that count passes. Made at the join.
	 */
	#unseen: Map<string, number> | undefined;
	/** The failure it waited with last: waiting again for the same cause shows the same state (`wait`). */
	#waited: Failed | undefined;
	/** Whether it was seen live or denied: from then on its grantable members are there only while granted (`#exposes`). */
	#decided = false;
	/** Whether the last state it settled in was live, not failed: a UI shows it while it loads again (`WAS_LIVE`). */
	#wasLive = false;
	/** Its grant at its version (`to`), by its target's it was read from: made when seen live, dropped by a denial. */
	#projection: GrantProjection | undefined;
	/** Who reads its object's named queries: each told what they read changed (`followQueries`); made by the first. */
	#followers: InstanceFollowers | undefined;

	constructor(
		contract: Contract,
		batch: Batch,
		dependent: ChordObject | undefined,
		caller: Caller,
		parkTimeout: number,
		events: HostEvents,
	) {
		this.#name = contract.name;
		this.#contract = contract;
		this.caller = caller;
		this.#parkTimeout = parkTimeout;
		this.#state = { kind: "unbound", batch, dependent };
		// Event bookkeeping only for a contract with event members: others pay nothing for events per binding.
		if (currentVersion(contract).members.events.size > 0) {
			this.#events = { host: events, at: undefined, taps: undefined };
		}
		this.reference = buildReference(this, contract, {
			release: () => this.release(),
			retry: () => this.retry(),
			watchableState: () => this.#watchableState(),
			exposes: (member) => this.#exposes(member),
			granted: () => this.#granted(),
			wasLive: () => this.#wasLive,
			wasLiveKey: WAS_LIVE,
			call: (member, args, context) => this.#call(member, args, context),
		});
	}

	/** The consumer's contract: its version is the binding's. Only an unreleased binding is asked. */
	get contract(): Contract {
		return this.#contract!;
	}

	/** The object whose attempt declared this reference, until it is released. */
	get dependent(): ChordObject | undefined {
		const state = this.#state;
		return state.kind === "released" ? undefined : state.dependent;
	}

	/** Whom it acts for (the unbound index's revocation). */
	get principal(): Principal | undefined {
		return this.caller.principal;
	}

	/** The reference's state. */
	get refState(): RefState {
		return refStateOf(this.#state, this.#contract);
	}

	/** The object it is bound to; `undefined` while it is not bound. */
	get target(): Target | undefined {
		return this.#state.kind === "bound" ? this.#state.target : undefined;
	}

	/** The object in errors: its label once bound, else the contract's name. */
	get label(): string {
		return this.#state.kind === "bound" ? this.#state.target.label : this.#name;
	}

	/** The error of the object's last failure while none went live since, or of the check that left it unbound. */
	get lastFailure(): ChordError | undefined {
		return lastFailureOf(this.#state);
	}

	/**
	 * Binds to `target`, which counts this binding as a reference; its members and keys follow what `target` shows now
	 * (one frame from their last values), and the reference takes its state.
	 */
	bind(target: Target): void {
		const state = this.#state;
		if (state.kind === "unbound") this.#boundTo(target, state.batch, state.dependent);
	}

	/** Counted by `target` as a reference: its members and keys follow what `target` shows now, and it is told. */
	#boundTo(target: Target, batch: Batch, dependent: ChordObject | undefined): void {
		this.#state = { kind: "bound", batch, dependent, target };
		target.hold(this);
		// `hold` may release it at once (a presence derive): `retarget` sees that. A batch only when members move.
		if (this.following) batch.within(() => this.retarget(), BACKGROUND_CONTEXT);
		else this.retarget();
		this.moved();
	}

	/** Whether its members or keys were used: `retarget` moves them (in a batch). */
	get following(): boolean {
		return this.#sources !== undefined || this.#heldKeys !== undefined;
	}

	/**
	 * It joined a shared remote object that was bound already: `unseen` are the members it has not seen, with their
	 * replicas' counts of values now. Until a value arrives for one, it shows no last value of it from before the join
	 * (as on a fresh failed snapshot), whether it is read meanwhile or not. A member it holds a value of its own for (a
	 * binding that followed another object before) keeps its history.
	 */
	joined(unseen: ReadonlyMap<string, number>): void {
		for (const [member, count] of unseen) {
			const source = this.#sources?.get(member);
			if (source !== undefined && !source.unbound) continue;
			this.#unseen ??= new Map();
			this.#unseen.set(member, count);
			source?.unseen(() => this.#seen(member));
		}
	}

	/**
	 * Moves to `target` keeping everything of its own (its reference, watches, subscriptions, waiters, calls, last
	 * values, unseen members): a reference retrying alone after `too_large/part` (decision "References share one wire
	 * hold"). Its previous target let it go already; its members and keys follow `target`, and it is told.
	 */
	transfer(target: Target): void {
		const state = this.#state;
		if (state.kind === "bound") this.#boundTo(target, state.batch, state.dependent);
	}

	/**
	 * Inside a batch when `following`: its members and keys follow what its object shows now (`Target.followed`): the live instance's
	 * members (moved there, one frame each), or their last values (one `failed` call for a failure). The first time it
	 * points at nothing, every member of its version gets its last value, read or not.
	 */
	retarget(): void {
		const state = this.#state;
		if (state.kind !== "bound") return;
		const { target } = state;
		const { version } = this.contract;
		const attachable = target.attachable;
		if (this.#events !== undefined) retargetBindingEvents(this.#events, this.refState.kind === "live", attachable);
		if (attachable !== undefined) this.#attached = attachable;
		// Detaching from an instance it attached to: every member keeps its last value (none before it ever attached).
		else if (this.#attached !== undefined) this.#keepAll();
		const attached = this.#attached;
		for (const [member, source] of this.#sources ?? []) source.place(target.followed(member, version), attached);
		// Its last values taken: it keeps no node of that instance (GC).
		if (attachable === undefined) this.#attached = undefined;
		this.#heldKeys?.follow(BACKGROUND_CONTEXT);
		// Another live instance only: a provider's own reads retire with its attempt, a facade's are told at its seal.
		this.#followers?.told(target.instance);
	}

	/**
	 * Tells the readers of its object's named queries what they read changed: its object has another live instance,
	 * or (a facade) some of its `queries` members moved or stopped serving (`ChordObject.queriesChanged`).
	 */
	queriesChanged(change: QueriesChange): void {
		this.#followers?.changed(change);
	}

	/**
	 * Tells `follower` of what its object's named queries read from now on (a restart's successor: the readers read
	 * that one's, slice 14 §3.2; a facade's members moving or stopping), until `unfollowQueries`.
	 */
	followQueries(follower: QueryFollower): void {
		this.#followers ??= new InstanceFollowers();
		this.#followers.follow(follower, this.target?.instance);
	}

	/** Stops telling `follower`. */
	unfollowQueries(follower: QueryFollower): void {
		this.#followers?.unfollow(follower);
	}

	/**
	 * Its object left it (slice 7b §6): its type was removed, or its provider no longer binds its version. The request
	 * waits unbound with `removal.cause` in the host's index, its members and keys keeping their last values (taken from
	 * the instance it leaves; one `failed` call), and binds again, by name, when a publication serves it: its members
	 * move to the next object's instance and its keys pin there again (one frame each); parked calls flush or reject;
	 * presence lists it again.
	 */
	removed(removal: Removal): void {
		const state = this.#state;
		if (state.kind !== "bound") return;
		const { error } = removal.cause;
		state.batch.within(() => {
			// Its last values from the instance it attached to (one refused at its binding attached to none).
			if (this.#attached !== undefined) this.#keepAll();
			for (const source of this.#sources?.values() ?? []) source.fail(error, BACKGROUND_CONTEXT);
			this.#heldKeys?.fail(error, BACKGROUND_CONTEXT);
		}, BACKGROUND_CONTEXT);
		// Its last values taken: it keeps no node of that instance (GC).
		this.#attached = undefined;
		// Unbound: no events until it binds again (then from that binding's counter value, even to the same instance).
		if (this.#events !== undefined) detachBindingEvents(this.#events);
		this.#state = { kind: "unbound", batch: state.batch, dependent: state.dependent };
		removal.host.rewait(this, this.contract, removal);
	}

	/**
	 * Every state member of its version the instance it attached to was granted (its object may be live no more) gets a
	 * source, read or not, so each keeps a last value while it points at nothing (no-op for one already made). The
	 * grant is its own, at its version (an older consumer's names: a member removed since included), as the instance's
	 * last live binding gave it.
	 */
	#keepAll(): void {
		const version = currentVersion(this.contract);
		const { state } = grantedMembers(version, this.#projection?.to ?? NO_GRANTS);
		// A followed member keeps a value only while followed (ERNDL-1242): only one with a source can be.
		for (const member of state.keys()) if (!version.followed.has(member)) this.#memberSource(member);
	}

	/**
	 * Leaves the reference unbound in the host's unbound index (`leave` takes it out): `loading` before the publication
	 * (no `cause`), else `failed` with `cause` (`waiting`); `place` checks it again when the index wakes it.
	 */
	wait(cause: FailureCause | undefined, place: () => void, leave: () => void): void {
		const state = this.#state;
		if (state.kind !== "unbound") return;
		const failure = waitedFailure(cause, this.#waited);
		this.#waited = failure;
		const { batch, dependent } = state;
		this.#state = { kind: "waiting", batch, dependent, failure, place, leave };
		// Unchanged while loading: nothing to tell.
		if (failure !== undefined) this.moved();
	}

	/** Woken by the unbound index (out of it already): checked again where it goes. */
	wake(): void {
		const state = this.#state;
		if (state.kind !== "waiting") return;
		const { batch, dependent } = state;
		this.#state = { kind: "unbound", batch, dependent };
		state.place();
	}

	/**
	 * A reference that cannot be bound (where it goes refused it): failed broken with `cause` until `ref.retry()` runs
	 * `bind` again (a route's `authorize` may admit it later).
	 */
	refuse(cause: FailureCause, bind: () => void): void {
		const state = this.#state;
		if (state.kind !== "unbound") return;
		const failure: Failed = { kind: "failed", cause, retryAt: undefined };
		this.#state = { kind: "refused", batch: state.batch, dependent: state.dependent, failure, bind };
		this.moved();
	}

	/**
	 * The state may have changed: `ref.state`'s watches are told; live sends the parked calls in order, failed
	 * rejects them with the cause; waits for a state decide; the object whose attempt declared it re-evaluates.
	 */
	moved(): void {
		this.#refState?.moved();
		const bound = this.#state;
		// Its events follow what it shows: an older version's reference goes live once its implied members have their
		// first outcome (ERNDL-1242), which no retarget tells; its taps start there, from the counter then.
		if (this.#events !== undefined && bound.kind === "bound") {
			retargetBindingEvents(this.#events, this.refState.kind === "live", bound.target.attachable);
		}
		const state = this.refState;
		this.#settled(state);
		if (state.kind === "live") {
			this.#parked?.flush(
				(method, args, context) => this.#send(method, args, context),
				() => this.refState.kind === "live",
			);
		} else if (state.kind === "failed") {
			this.#parked?.reject(state.cause.error);
		}
		this.#waits?.check();
		this.dependent?.dependencyMoved();
	}

	/** Whether presence lists show it (§19). */
	get listed(): boolean {
		return this.#listed;
	}

	/** Keeps it out of presence lists, before it binds: a restart's readiness binding is no consumer of its own. */
	unlist(): void {
		this.#listed = false;
	}

	/** Whether its members have values now: bound to an object that shows it live and has them. */
	#hydratedNow(): boolean {
		const state = this.#state;
		return state.kind === "bound" && state.target.hydratedFor(this.contract.version) && this.refState.kind === "live";
	}

	/** Resolves once `done(state)` holds, checked now and at every change; rejects at its end or `context`'s abort. */
	until(done: (state: RefState) => boolean, context: Context): Promise<void> {
		return this.#until((state) => (done(state) ? DONE : WAIT), context);
	}

	/**
	 * Calls `moved` at every change of the reference's state from now on, until the returned release or the
	 * reference's end: `until` for a wait that is never done, without its promise and its abort listener (a decision
	 * follows each of its references so, slice 14 §2.2, and ends all its follows by one listener). Not called now: its
	 * caller does that once it kept the release, which that first telling may need. `undefined` for a released
	 * reference, which tells nothing.
	 */
	followState(moved: () => void): (() => void) | undefined {
		if (this.#state.kind === "released") return undefined;
		this.#waits ??= new StateWaits();
		return this.#waits.follow(moved);
	}

	/**
	 * Resolves when the reference is live (its members have values: `refState`); rejects with a broken or denied
	 * failure's error (neither heals by waiting), or its end. Getters wait for it.
	 */
	live(context: Context): Promise<void> {
		return this.#until((state) => {
			if (state.kind === "live") return DONE;
			if (state.kind !== "failed") return WAIT;
			const { kind, error } = state.cause;
			return kind === "broken" || kind === "denied" ? { kind: "failed", error } : WAIT;
		}, context);
	}

	/**
	 * The state member behind `member`, as consumers follow it (`ReferenceSource`): the instance's member while its
	 * object is live, its last value while it points at nothing; reads throw `released`, the failure's error, or
	 * `not_ready` when it never had a value.
	 */
	member(member: string): DeriveSource {
		return this.#memberSource(member);
	}

	/** The source of state member `member`, made by its first use, following what its target shows now. */
	#memberSource(member: string): ReferenceSource {
		this.#sources ??= new Map();
		let source = this.#sources.get(member);
		if (source !== undefined) return source;
		const state = this.#state;
		// A released reference throws its end (`#target`): it makes no source.
		if (state.kind === "released") throw state.state.error;
		const followed = currentVersion(this.contract).followed.has(member) ? { member, reference: this } : undefined;
		source = new ReferenceSource(state.batch, this, followed);
		this.#sources.set(member, source);
		if (this.#unseen?.has(member) === true) source.unseen(() => this.#seen(member));
		// New, nothing follows it yet: placing it needs no batch.
		if (state.kind === "bound") source.place(state.target.followed(member, this.contract.version), this.#attached);
		return source;
	}

	/**
	 * Whether member `member`, unseen at its join, took a value since (its replica's count of values passed the one
	 * recorded then, also across rebinds and a private retry's copies): from then on it is seen for good.
	 */
	#seen(member: string): boolean {
		const count = this.#unseen?.get(member);
		if (count === undefined) return true;
		const generation = this.target?.generationOf(member);
		if (generation === undefined || generation <= count) return false;
		// `count` came from it.
		this.#unseen!.delete(member);
		return true;
	}

	/** Followed member `member` is followed through it now, or no longer: its object is told (a remote one asks for it). */
	memberFollowed(member: string, followed: boolean): void {
		const state = this.#state;
		if (state.kind === "bound") state.target.memberFollowed(member, followed);
	}

	/** The followed members followed through it now, each once (its object counts them while it holds it). */
	followedMembers(): readonly string[] {
		const sources = this.#sources;
		const { followed } = currentVersion(this.contract);
		if (sources === undefined || followed.size === 0) return NO_ITEMS;
		let members: readonly string[] = NO_ITEMS;
		for (const member of followed) {
			if ((sources.get(member)?.followers ?? 0) > 0) members = appended(members, member);
		}
		return members;
	}

	/** What a read of a member that never had a value throws: `released`, the failure's error, or `not_ready`. */
	none(): ChordError {
		try {
			this.#target();
		} catch (error) {
			return error as ChordError;
		}
		return new ChordError({ code: "not_ready", message: `${this.label}: not live yet` });
	}

	/**
	 * Subscribes `listener` to event member `member` at once, bound or not: it gets what this reference receives while
	 * it is bound to an instance that has the member (granted it). Rejects `released` once released, and an aborted
	 * `context`'s reason.
	 */
	subscribeEvents(member: string, listener: EventListener, context: Context): Promise<EventSubscription> {
		const state = this.#state;
		if (state.kind === "released") return Promise.reject(state.state.error);
		// Its contract has event members (`member` is one) and it is not released: it has its events.
		return subscribeBindingEvents(this.#events!, this.contract.version, member, listener, context);
	}

	/**
	 * Feeds `node` (an object's member re-exposing event member `member`) what this reference receives, until
	 * `unforwardEvents`; nothing for a released reference.
	 */
	forwardEvents(member: string, node: EventNode): void {
		if (this.#state.kind !== "released") bindingEventTaps(this.#events!, this.contract.version).forward(member, node);
	}

	/** Stops feeding `node`. */
	unforwardEvents(member: string, node: EventNode): void {
		this.#events?.taps?.unforward(member, node);
	}

	/** The keyed member `member`'s slot (slice 6a §12), as `member` resolves a state member. */
	keyedSlot(member: string): KeyedSlot {
		return this.#target().keyedMember(member);
	}

	/**
	 * Where the named query `name` of `queries` member `member` stands (`ResolvedQuery`): its object's, while bound and
	 * not failed; else this reference's own state says it: loading before its binding, failed with its cause.
	 */
	resolveQuery(member: string, name: string): ResolvedQuery {
		const bound = this.#bound();
		return bound.kind === "bound" ? bound.target.resolveQuery(member, name, this.contract) : bound;
	}

	/** Where ordered member `member` stands (`ResolvedOrdered`), as `resolveQuery` resolves a named query. */
	resolveOrdered(member: string): ResolvedOrdered {
		const bound = this.#bound();
		return bound.kind === "bound" ? bound.target.resolveOrdered(member, this.contract) : bound;
	}

	/** Where `cached` member `member` stands (`ResolvedCached`), as `resolveQuery` resolves a named query. */
	resolveCached(member: string): ResolvedCached {
		const bound = this.#bound();
		return bound.kind === "bound" ? bound.target.resolveCached(member, this.contract) : bound;
	}

	/** How this reference reads keyed member `member`'s documents (`Target.keyedMapping`), as `keyedSlot` resolves. */
	keyedMapping(member: string): ((current: JsonValue) => JsonValue) | undefined {
		return this.#target().keyedMapping(member, this.contract.version);
	}

	/**
	 * Holds `key` of keyed member `member` (a key watch, a factory's `at(key)`, an object re-exposing this member): its
	 * source, pinned on the live instance and following its object's instances (`ReferenceKeys`); `release` once.
	 */
	pinKey(member: string, key: string, context: Context): Promise<PinnedKey> {
		const state = this.#state;
		if (state.kind === "released") return Promise.reject(state.state.error);
		this.#heldKeys ??= new ReferenceKeys({
			batch: state.batch,
			version: this.contract.version,
			target: () => this.target,
			none: () => this.none(),
		});
		return this.#heldKeys.hold(member, key, context);
	}

	/** The bound object unless it failed: throws `released`, the failure's error, `not_ready` before the binding. */
	#target(): Target {
		const bound = this.#bound();
		if (bound.kind === "bound") return bound.target;
		throw bound.error;
	}

	/**
	 * The bound object unless it failed, by its state: `loading` before the binding (unbound, or waiting with no
	 * failure yet), `failed` with the error of its failure or release.
	 */
	#bound(): Bound {
		return boundOf(this.#state, () => this.refState, this.#name);
	}

	/**
	 * A watch of `member` that ends when this reference is released, through its member (`ReferenceSource`): opened at
	 * once once it has a value (its last one while its object is not live, frames again when it is); before its first
	 * value it waits for its object's (`firstValues`: through failures, until the reference ends or `context` aborts).
	 */
	async watch(member: string, context: Context): Promise<Watch<JsonValue>> {
		// Checked here too: a constant's own watch has no batch to check. A released reference throws below.
		if (this.#state.kind !== "released") this.#state.batch.assertOutside("watch");
		const source = this.#memberSource(member);
		// Never had a value: it waits for its object's, as before the first binding.
		if (source.unbound) await this.firstValues(context);
		// A followed member has a value once followed (ERNDL-1242): it waits for it.
		if (valueless(source)) return this.follow(await openWhenValued(source, () => source.openWatch(context), context));
		return this.follow(source.openWatch(context));
	}

	/**
	 * Resolves once its object's members have values (its first binding, for a watch on a reference that never had any);
	 * rejects only when the reference ends (released, revoked, its host closed) or `context` aborts: a failure is waited
	 * through (Opus G3).
	 */
	async firstValues(context: Context): Promise<void> {
		if (this.#hydratedNow()) return;
		await this.#until((state) => (state.kind === "live" ? DONE : WAIT), context);
	}

	/** Resolves once the object's members have values; rejects when the reference fails or is released first. */
	async hydrated(context: Context): Promise<void> {
		if (this.#hydratedNow()) return;
		await this.#until((state) => {
			if (state.kind === "live") return DONE;
			if (state.kind === "failed") return { kind: "failed", error: state.cause.error };
			return WAIT;
		}, context);
	}

	/**
	 * Ends `watch` when this reference is released; returns it. A watch opened while the reference was released (an
	 * async keyed watch racing `release`) is ended at once, its pin with it, and the caller gets `released`.
	 */
	follow<W extends Watch<JsonValue>>(watch: W): W {
		if (this.#state.kind === "released") {
			watch.end({ kind: "ended" });
			throw this.#state.state.error;
		}
		this.#watches ??= new Set();
		const watches = this.#watches;
		watches.add(watch);
		void watch.closed.then(() => watches.delete(watch));
		return watch;
	}

	/**
	 * `ref.member.at(key)`: only while its object's factory runs (the reference not yet bound); pinned once bound
	 * (`pinKeys`), released with the reference.
	 */
	at(member: string, key: string): KeyedMemberAt {
		if (this.#state.kind !== "unbound" || this.#state.dependent === undefined) {
			throw new Error(`${this.#name}: ${member}.at(key) is valid only in the factory`);
		}
		const at = new KeyedMemberAt(this, member, key);
		this.#ats = appended(this.#ats, at);
		return at;
	}

	/** Whether its object's factory pinned keys on it (`at(key)`). */
	get pinsKeys(): boolean {
		return this.#ats.length > 0;
	}

	/**
	 * Pins the keys of `at(key)` on the live object's keyed members and loads those not in memory, before the
	 * dependent goes live (slice 6a §12); `undefined` when there are none. A failed load rejects.
	 */
	pinKeys(context: Context): Promise<void> | undefined {
		if (this.#ats.length === 0) return undefined;
		return (async () => {
			for (const at of this.#ats) await at.pin(this, context);
		})();
	}

	/**
	 * `ref.retry()`, as a step of `walk` (a new one for `ref.retry()`, passed on through parked objects): the object is
	 * asked for an attempt now (ignored unless failed; a parked one passes it on); a refused reference is placed again;
	 * one waiting in the index is left as it is (an event wakes it).
	 */
	retry(walk: RetryWalk = retryWalk()): void {
		const state = this.#state;
		if (state.kind === "bound") {
			state.target.retry(walk, this);
			return;
		}
		if (state.kind !== "refused") return;
		this.#state = { kind: "unbound", batch: state.batch, dependent: state.dependent };
		this.moved();
		state.bind();
	}

	/** Releases the reference (idempotent); the object may end when it was its last. */
	release(): void {
		const state = this.#state;
		if (state.kind === "released") return;
		state.batch.assertOutside("release");
		// First: an object over a link rejects the calls itself and sends no cancel for them.
		if (state.kind === "bound") state.target.unhold(this);
		this.end(this.#released());
	}

	/**
	 * Ends the reference without releasing it from its object (it ended): watches end, calls (running and parked)
	 * reject with `error`, `ref.state` is `ended` with it; the object whose attempt declared it checks again.
	 */
	end(error: ChordError): void {
		// Kept by `ref.state`: its stack is made text now, so the error holds none of the frames' objects.
		void error.stack;
		const ended: Ended = { kind: "ended", error };
		const previous = this.#state;
		this.#state = { kind: "released", state: ended };
		this.#contract = undefined;
		if (previous.kind === "waiting") previous.leave();
		for (const at of this.#ats) at.release();
		// Its subscriptions end and its event members untap (taken out first: a stopping subscription finds none).
		const eventTaps = this.#events?.taps;
		this.#events = undefined;
		eventTaps?.end();
		// Its members' and keys' watches end, derives over them are marked; their instance subscriptions go.
		const sources = this.#sources;
		const keys = this.#heldKeys;
		this.#sources = undefined;
		this.#heldKeys = undefined;
		this.#attached = undefined;
		this.#unseen = undefined;
		if (previous.kind !== "released" && (sources !== undefined || keys !== undefined)) {
			endBindingSources(previous.batch, sources, keys, error);
		}
		this.#calls?.abort(error);
		this.#calls = undefined;
		this.#parked?.reject(error);
		this.#parked = undefined;
		if (this.#watches !== undefined) for (const watch of this.#watches) watch.end({ kind: "ended" });
		this.#refState?.released(ended);
		this.#waits?.end(error);
		// An ended dependency breaks a parked dependent (it cannot come back).
		if (previous.kind !== "released") previous.dependent?.dependencyMoved();
	}

	#call(method: string, args: unknown, context: Context): Promise<unknown> {
		const state = this.refState;
		switch (state.kind) {
			case "live":
				// Calls queued before it went live are still being sent: a new one never overtakes them.
				if (this.#parked?.waiting) return this.#parked.park(method, args, context);
				return this.#send(method, args, context);
			case "loading":
				this.#parked ??= new ParkedCalls(this.#parkTimeout, this.label);
				return this.#parked.park(method, args, context);
			case "failed":
				throw state.cause.error;
			case "ended":
				throw state.error;
		}
	}

	/** Calls the live object; the call is aborted when the reference ends. */
	#send(method: string, args: unknown, context: Context): Promise<unknown> {
		// Only a bound reference is live.
		const { target } = this.#state as Extract<BindingState, { readonly kind: "bound" }>;
		this.#calls ??= new AbortController();
		const linked = withLinkedAbortSignal(this.#calls.signal, context);
		return target.call(method, args, this, linked.context).finally(linked.release);
	}

	/**
	 * Settles once `decide` does for the reference's state, checked now and at every change; rejects when the reference
	 * ends (with its error, `released` when it is released already) or `context` aborts.
	 */
	#until(decide: (state: RefState) => Decision, context: Context): Promise<void> {
		if (this.#state.kind === "released") return Promise.reject(this.#state.state.error);
		this.#waits ??= new StateWaits();
		return this.#waits.until(decide, () => this.refState, context);
	}

	#watchableState(): ReferenceState {
		this.#refState ??= createWatchableState(this.#state, () => this.refState);
		return this.#refState;
	}

	/**
	 * Whether grantable member `member` is there: granted, once it was live or denied; every one before, so a factory
	 * wires a dependency that has not bound yet (slice 15 §1.4: `forbidden` once it binds without the grant).
	 */
	#exposes(member: string): boolean {
		const granted = this.#granted();
		return this.#decided ? granted.has(member) : true;
	}

	/** Its grant, read through: a rebind changes it in its batch, before `moved`; none before it; throws once released. */
	#granted(): ReadonlySet<string> {
		const state = this.#state;
		if (state.kind === "released") throw state.state.error;
		if (state.kind === "bound") this.#settled(this.refState);
		return this.#projection?.to ?? NO_GRANTS;
	}

	/** Takes what `state` says: live, its target's grant at its version; denied, none; failed, it is live no more. */
	#settled(state: RefState): void {
		if (state.kind === "failed") {
			this.#wasLive = false;
			if (state.cause.kind === "denied") [this.#decided, this.#projection] = [true, undefined];
		}
		if (state.kind !== "live") return;
		this.#projection = projectGrant(this.#state, this.contract.version, this.#projection);
		this.#wasLive = this.#decided = true;
	}

	/** The error of this reference's release by its holder (`released`, no reason). */
	#released(): ChordError {
		return stackless({ code: "released", message: `${this.#name}: released` });
	}
}
