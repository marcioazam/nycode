// Objects (§6): one per identity, from its first attempt to its end. Its state across attempts (its documents, line
// and job runs), the instance its references follow (`followed`: decision "References are the only indirection"), its
// holders, retries after failures (backoff, `ref.retry()`, passed
// on while parked), what it shows while its attempt is parked on dependencies (dependency model §3), its first outcome
// (the start barrier, decision (a)), a live object's failure (slice 6a §1.4), the waits and cycle checks of activations
// (Q5, its instance id and the activation chain it was created for), lingering after its last reference (§3, D8), the
// job runs that keep it alive (§15), its contributions to registries while live and its wake signals (`retryOn`, slice
// 8), its ending, revocation included (§4, R11), and what a reload does to it (decision "Reload restarts every affected
// object; old work finishes on old code"): a restart, whose old attempt serves old work until it drained and its
// successor's requests are ready, a retry on the new code, or its end by its type's removal, after which its
// references wait with their last values and follow the next object of the identity; and, for an admitted type (slice
// 14 §2.2), what a change of its admission does to it: its attempt sealed at once and a new one admitted, a denial
// shown as `failed { denied }`, its holders listed in presence only while it is allowed.
//
// `ChordObject` is the class the host, references and plugin code know: it holds everything it keeps in one
// `#internals` (`object/internals.ts`) and each method hands it to the function that does the work
// (`object/{serving,outcomes,restarts,ending}.ts`), so no internal member is a property of the object.

import type { TelemetryContext } from "@nycode/telemetry";
import type { Context } from "../../context/index.ts";
import type { Contract, ParamsOf } from "../../contracts/index.ts";
import { grantedAt } from "../../contracts/internal.ts";
import type { ChordError, FailureCause, Principal } from "../../data/index.ts";
import { binds, invalid } from "../../data/internal.ts";
import { Documents, type KeyedSlot } from "../../documents/internal.ts";
import type { JobDefinition } from "../../jobs/index.ts";
import type { JobRecords } from "../../jobs/internal.ts";
import type { JsonValue } from "../../json.ts";
import { CHAIN } from "../../link/internal.ts";
import { NO_ITEMS } from "../../lists.ts";
import type { DeriveSource } from "../../state/internal.ts";
import type { TableDefinition } from "../../store/tables/table.ts";
import { chordMetrics } from "../../telemetry.ts";
import type { Allowed, Verdict } from "../admission/admission.ts";
import type { ResolvedCached } from "../cached/cached-member.ts";
import type { Caller } from "../call-context/ctx.ts";
import type { MemberDemand } from "../demand/member-demand.ts";
import type { AnyHost } from "../host.ts";
import type { ListMemory } from "../lists/list-lifecycle.ts";
import { refusal } from "../members/adapted.ts";
import type { ResolvedOrdered } from "../ordered/ordered-member.ts";
import type { MembersChange, ResolvedQuery } from "../queries/named-query.ts";
import { LIVE, LOADING, type RefState } from "../reference/ref-state.ts";
import {
	type CheckedParams,
	type Followed,
	type RetryWalk,
	retryWalk,
	type Target,
} from "../reference/reference/target.ts";
import type { Binding } from "../reference/reference.ts";
import { OPENING } from "../reload/old-work.ts";
import type { Request } from "../reload/staging.ts";
import type { PinnedKey } from "./attempt/self.ts";
import type { Attempt } from "./attempt.ts";
import type { Dependency } from "./dependencies.ts";
import type { CloseFailed } from "./native.ts";
import { endObject, removeObject, stopObject, unbindObjectSets } from "./object/ending.ts";
import type { Holder } from "./object/holder.ts";
import { ObjectDocuments, ObjectInternals } from "./object/internals.ts";
import {
	failLiveAttempt,
	followWakes,
	parkedAttempt,
	retryObject,
	startAttempt,
	unparkedAttempt,
} from "./object/outcomes.ts";
import { readmitAttempt, recordAdmission, reloadObject, startRestartedSuccessor } from "./object/restarts.ts";
import type { Served } from "./object/served.ts";
import {
	countJobRuns,
	followedOf,
	holdBy,
	jobRecordsOf,
	listMemoryOf,
	memberFollowedBy,
	unholdBy,
	waitAtGate,
} from "./object/serving.ts";
import type { RetrySource } from "./retry-on.ts";

/** What a reload does to an object whose type is still served: a live one restarts, any other is retried. */
export type ReloadFate = "restart" | "retry";

/** No holders listed: what presence gets of an admitted object that is not allowed. */
const NO_HOLDERS: readonly Holder[] = NO_ITEMS;

/**
 * One object. Each attempt is a fresh `Attempt`; the documents, the line, the job runs and the holders outlive it. An
 * attempt parked on its dependencies waits for them without a timer; a transient failure (its own) is retried after its
 * backoff window, or at once when a reference asks (`retry`); a broken one stays failed until a reference asks.
 * The object ends with its last reference, a live one after its type's `linger` (never, for a host-lifetime object),
 * or when the host closes.
 */
export class ChordObject implements Target {
	/** An object on this host (a reference's target that is not held over a link). */
	readonly kind = "local";
	readonly host: AnyHost;
	/** Its served type: replaced by a reload that restarts or retries it. */
	served: Served;
	readonly params: ParamsOf<Contract>;
	/** Its params' identity key (empty for empty params). */
	readonly key: string;
	/** The principal in a remote object's identity, which its factory gets; `undefined` for a local object. */
	readonly principal: Principal | undefined;
	readonly identity: string;
	/** The object in errors, reports and cycles: its type, and its params key when it has params. */
	readonly label: string;
	/**
	 * The activation chain it was created for (Q5): the instance ids of the activations waiting for it, from the hold
	 * that created it (a trusted link's) or the activation here that declared it; empty otherwise.
	 */
	readonly chain: readonly string[];
	/** Its documents and line, across its attempts. */
	readonly documents: Documents;
	readonly #internals: ObjectInternals;

	constructor(
		host: AnyHost,
		served: Served,
		params: ParamsOf<Contract>,
		principal: Principal | undefined,
		key: string,
		identity: string,
		trigger: TelemetryContext,
		context: Context,
		chain: readonly string[],
	) {
		this.host = host;
		this.served = served;
		this.params = params;
		this.principal = principal;
		this.key = key;
		this.identity = identity;
		// Joined: one flat string (a template's result is kept as the tree of its parts, three times its size).
		this.label = key === "" ? served.contract.name : [served.contract.name, "(", key, ")"].join("");
		this.chain = chain;
		const allowed = served.kind !== "remote" || served.admission === undefined;
		this.#internals = new ObjectInternals(this, context, trigger, allowed);
		this.documents = new Documents(new ObjectDocuments(this, context));
	}

	/** A document of the live object the code cannot read fails it `broken` (slice 6a §1.4); ignored when not live. */
	documentFailed(error: ChordError): void {
		const { state } = this.#internals;
		if (state.kind === "live") this.failLive(state.attempt, { kind: "broken", error });
	}

	/** The object's state as its references show it. */
	get state(): RefState {
		const { state } = this.#internals;
		if (state.kind === "failed") return state.failure;
		if (state.kind === "live") return LIVE;
		if (state.kind === "ended") return state.ended;
		return state.kind === "activating" ? state.shown : LOADING;
	}

	/**
	 * Whether its state members have values for a holder of `version`: once live (a local object stays live until it
	 * ends), and while a restart's old attempt is open (its consumers check their version through `stateFor`); for a
	 * version that has a member plain which the instance's has followed, once that member has its first outcome too
	 * (ERNDL-1242: its holders are told then).
	 */
	hydratedFor(version: number): boolean {
		const instance = this.instance;
		if (instance === undefined) return false;
		return this.#internals.extras?.demand?.hydratedFor(version, instance) ?? true;
	}

	/**
	 * The state a same-host consumer of `version` and `fingerprint` sees (rule 5): `live` while a restart's open old
	 * attempt binds that version and its successor is not parked on a failure; otherwise `state`.
	 */
	stateFor(version: number, fingerprint: string): RefState {
		const { state } = this.#internals;
		if (state.kind === "activating" && state.shown.kind !== "failed" && this.oldServes(version, fingerprint)) {
			return LIVE;
		}
		return this.state;
	}

	/** Whether a restart's open old attempt binds `version` and `fingerprint`: its consumers of that version may use it. */
	oldServes(version: number, fingerprint: string): boolean {
		const old = this.openOldAttempt;
		// One that refuses the version a member serves it nothing (its mapping would throw, N1).
		return (
			old !== undefined && binds(old.served.provider, version, fingerprint) && old.refusalAt(version) === undefined
		);
	}

	/**
	 * A restart's old attempt while it is open (draining, not sealed yet): old work runs on it, and consumers whose
	 * version it binds see it as the live instance; `undefined` otherwise.
	 */
	get openOldAttempt(): Attempt | undefined {
		return this.#internals.openOldAttempt;
	}

	/** Resolves at its first outcome (the start barrier waits for it); never rejects. */
	get firstOutcome(): Promise<void> {
		const internals = this.#internals;
		if (internals.hasFirstOutcome) return Promise.resolve();
		internals.more().firstOutcome ??= Promise.withResolvers<void>();
		return internals.extras!.firstOutcome!.promise;
	}

	/**
	 * Whether an activation is under way: waiting for its previous instance's teardown, or activating and showing
	 * `loading` (its factory, its natives' opens, a dependency still loading); a parked wait (`failed { waiting }`) is not.
	 */
	get activating(): boolean {
		const { state } = this.#internals;
		return state.kind === "waiting" || (state.kind === "activating" && state.shown.kind === "loading");
	}

	/** Whether it holds up the start barrier: it has no first outcome yet. */
	get blocksFirstPass(): boolean {
		return !this.#internals.hasFirstOutcome;
	}

	/**
	 * The error of its last failure while none went live since: a failed attempt's, or the cause its parked attempt
	 * showed last (kept when the dependency falls back to `loading`, so a getter's deadline names it).
	 */
	get lastFailure(): ChordError | undefined {
		return this.#internals.lastFailure;
	}

	/** The span of the activation under way, when one runs and is recorded (getters waiting for it link to it). */
	get activationSpan(): TelemetryContext | undefined {
		const { state } = this.#internals;
		return state.kind === "activating" ? state.attempt.activationSpan : undefined;
	}

	/** Its instance id while an attempt activates; `undefined` otherwise (a hold's chain names only activations). */
	get activationId(): string | undefined {
		const { state, instance } = this.#internals;
		return state.kind === "activating" ? instance : undefined;
	}

	/**
	 * The chain a hold this object's activation makes over a link carries (Q5): its own chain and its instance id, the
	 * last 32; `undefined` when it is not activating.
	 */
	activationChain(): string[] | undefined {
		const id = this.activationId;
		if (id === undefined) return undefined;
		const { chain } = this;
		return [...(chain.length < CHAIN ? chain : chain.slice(chain.length - CHAIN + 1)), id];
	}

	/** Its holders, for a presence list made after they took it: none while an admitted object is not allowed. */
	get holders(): Iterable<Holder> {
		const { allowed, holders } = this.#internals;
		return allowed ? holders : NO_HOLDERS;
	}

	/**
	 * What its live attempt's admission allowed, with the fingerprint of the admission schema it was decided under: a
	 * reload's staging rehearses its new factory with it (slice 14 §2.5); `undefined` without one.
	 */
	get admitted(): { readonly allowed: Allowed; readonly fingerprint: string } | undefined {
		const { state } = this.#internals;
		if (state.kind !== "live") return undefined;
		const { admitted, served } = state.attempt;
		if (admitted === undefined || served.kind !== "remote" || served.admission === undefined) return undefined;
		return { allowed: admitted, fingerprint: served.admission.fingerprint };
	}

	/**
	 * The names its last live attempt's admission granted (slice 15 §1.2: a restart's open old attempt's while its
	 * successor loads), kept while it loads or failed; none for a local object, before it is live and while denied.
	 */
	get granted(): ReadonlySet<string> {
		return this.#internals.granted;
	}

	/**
	 * `granted` as a binding of `version` has it: older versions' names through the history of the instance shown (the
	 * attempt that granted it, live or a restart's open old one), which binds `version` whenever a binding is live; no
	 * contract of its own is kept, so a retired one goes with its attempt.
	 */
	grantedFor(version: number): ReadonlySet<string> {
		const attempt = this.instance;
		return attempt === undefined
			? this.#internals.granted
			: grantedAt(attempt.served.contract, version, this.#internals.granted);
	}

	/** The live object's state members, as Chord follows them. */
	get stateMembers(): ReadonlyMap<string, DeriveSource> {
		return this.#internals.liveAttempt().stateMembers;
	}

	/**
	 * Starts an attempt when waiting or failed and returns it; a trigger while an attempt runs (or once live) is ignored.
	 * After a failure the holders are told: their references are loading again.
	 */
	attempt(): Attempt | undefined {
		return startAttempt(this.#internals);
	}

	/**
	 * `ref.retry()` and a `retry` message, as a step of `walk` (handled once per walk: a diamond reaches it twice): an
	 * attempt now when failed (a broken one too) or waiting, its backoff window skipped; passed on to the failed
	 * dependencies while parked `failed { waiting }`; ignored otherwise (an attempt runs, or it is live).
	 */
	retry(walk: RetryWalk = retryWalk()): void {
		retryObject(this.#internals, walk);
	}

	/**
	 * Follows `sources` as its wake signals instead of the last attempt's (`self.retryOn`, right after a factory
	 * returned): a new value retries it while failed, as `ref.retry()` does; one while it activates retries it at once
	 * if that attempt fails; one while live does nothing.
	 */
	retryOn(sources: readonly RetrySource[]): void {
		followWakes(this.#internals, sources);
	}

	/** Calls a method of the live object for a reference's `binding`: as its caller, at its version (`callAs`). */
	call(method: string, args: unknown, binding: Binding, context: Context): Promise<unknown> {
		return this.callAs(method, args, context, binding.caller, binding.contract.version);
	}

	/** Members on this host are no replicas (decision "References share one wire hold"). */
	generationOf(): undefined {
		return undefined;
	}

	/**
	 * Calls a method of the live object for `caller`, bound at `version` (an older one maps its arguments and result,
	 * Q10), its `chord.method` span under `parent` (the caller's span on this host, a call's carrier over a link). While
	 * an attempt activates (a reload's restart, a retry), new work waits for its outcome (the gate); old work runs on a
	 * restart's open old attempt.
	 */
	async callAs(
		method: string,
		args: unknown,
		context: Context,
		caller: Caller,
		version: number,
		parent?: TelemetryContext,
	): Promise<unknown> {
		const internals = this.#internals;
		if (internals.state.kind === "activating") {
			// Old work runs on the open old attempt (rule 2): work begun before the reload finishes on old code, and a
			// restart's drain never waits on itself. The old attempt checks the call's version against its own contract.
			const old = this.openOldAttempt;
			if (old !== undefined && this.host.oldWork.of(context)) {
				return old.call(method, args, context, caller, version, parent ?? context.telemetry);
			}
			// Old work here found no open old attempt (else it was routed above): any version cycles through the gate.
			await this.host.waitAsOldWork(this.#openerGate(context), this, this.served.contract, context);
			// The attempt it waited for may refuse its version a member: nothing of it runs (its holder waits unbound).
			const refused = refusal(this.served, version);
			if (refused !== undefined) throw refused;
		}
		return internals.liveAttempt().call(method, args, context, caller, version, parent ?? context.telemetry);
	}

	/** Whether a consumer of `contract`'s version and fingerprint binds to this object's provider now (R6, Q10). */
	binds(contract: Contract): boolean {
		return binds(this.served.provider, contract.version, contract.fingerprint);
	}

	/** Its params as checked, with their identity key. */
	get checkedParams(): CheckedParams {
		return { params: this.params, key: this.key };
	}

	/**
	 * What a reference of `version` follows for state member `member` now (decision "References are the only
	 * indirection"): the shown instance's member (its mapping at an older version) while that instance is live, while a
	 * restart keeps it open, and after a live failure until its admitted commits published; else nothing:
	 * `failed` with the cause's error, or `loading`, with that member to take a last value from.
	 */
	followed(member: string, version: number): Followed {
		return followedOf(this.#internals, member, version);
	}

	/**
	 * The instance its references follow now (they attach to it; they take last values only from an instance they
	 * attached to); `undefined` once it stopped changing.
	 */
	get attachable(): Attempt | undefined {
		const { following, exposed } = this.#internals;
		return following ? exposed : undefined;
	}

	/**
	 * The live instance, which references pin their keys on (a new one: they pin again), or a restart's open old
	 * attempt; `undefined` otherwise.
	 */
	get instance(): Attempt | undefined {
		const { state } = this.#internals;
		return state.kind === "live" ? state.attempt : this.openOldAttempt;
	}

	/** The live instance's state member `member` as a consumer of `version` follows it (a hold over a link). */
	liveMember(member: string, version: number): DeriveSource {
		return this.#internals.liveAttempt().memberAt(member, version);
	}

	/** How a consumer of `version` reads keyed member `member`'s documents: mapped back when older (`undefined`: as they are). */
	keyedMapping(member: string, version: number): ((current: JsonValue) => JsonValue) | undefined {
		return this.#internals.liveAttempt().keyMapping(member, version);
	}

	/**
	 * The gate, with an activation's opener waiting here recorded as an edge of its object (a wait of old work on that
	 * object then sees it), the waits of old work checked again when one starts.
	 */
	async #openerGate(context: Context): Promise<void> {
		const opener = context.value(OPENING);
		if (opener === undefined) return waitAtGate(this.#internals, context);
		const openerInternals = opener.#internals;
		openerInternals.more().gateWaits ??= new Set();
		const waits = openerInternals.extras!.gateWaits!;
		waits.add(this);
		this.host.reloadCycles.recheck();
		try {
			await waitAtGate(this.#internals, context);
		} finally {
			waits.delete(this);
		}
	}

	/**
	 * What its activation waits for now (reload cycles, rule 6): the objects its parked attempt's dependencies are bound
	 * to, and those whose gate its opener waits at.
	 */
	waitEdges(): ChordObject[] {
		const { extras, waitingFor } = this.#internals;
		const edges = [...(extras?.gateWaits ?? [])];
		for (const dependency of waitingFor) {
			const target = dependency.kind === "reference" ? dependency.binding.target : undefined;
			if (target instanceof ChordObject) edges.push(target);
		}
		return edges;
	}

	/** The keyed member `member` of the live object: its ultimate slot (slice 6a §12). */
	keyedMember(member: string): KeyedSlot {
		return this.#internals.liveAttempt().keyedMember(member);
	}

	/**
	 * What its list `name` keeps across its attempts: its end, so a reload's successor opens the window the list had.
	 * It goes with the object.
	 */
	listMemory(name: string): { memory: ListMemory } {
		return listMemoryOf(this.#internals, name);
	}

	/**
	 * Where the named query `name` of `queries` member `member` stands for a consumer of `contract`: the serving
	 * instance's (`serving`), loading or failed by this object's state.
	 */
	resolveQuery(member: string, name: string, contract: Contract): ResolvedQuery {
		// A restart's old attempt serves no query to a version it does not serve (`stateFor`): it waits for the successor.
		if (this.#internals.state.kind === "activating" && !this.oldServes(contract.version, contract.fingerprint)) {
			return { kind: "loading", error: this.#internals.notLiveYet() };
		}
		const serving = this.#internals.serving();
		return serving.kind === "loading" || serving.kind === "failed"
			? serving
			: serving.attempt.resolveQuery(member, name);
	}

	/**
	 * Where ordered member `member` stands for a consumer of `contract` (ERNDL-1317): the serving instance's source,
	 * loading or failed by this object's state (as `resolveQuery`).
	 */
	resolveOrdered(member: string, contract: Contract): ResolvedOrdered {
		if (this.#internals.state.kind === "activating" && !this.oldServes(contract.version, contract.fingerprint)) {
			return { kind: "loading", error: this.#internals.notLiveYet() };
		}
		const serving = this.#internals.serving();
		return serving.kind === "loading" || serving.kind === "failed" ? serving : serving.attempt.resolveOrdered(member);
	}

	/**
	 * Where `cached` member `member` stands for a consumer of `contract` (ERNDL-1354): the serving instance's caches,
	 * loading or failed by this object's state (as `resolveQuery`).
	 */
	resolveCached(member: string, contract: Contract): ResolvedCached {
		if (this.#internals.state.kind === "activating" && !this.oldServes(contract.version, contract.fingerprint)) {
			return { kind: "loading", error: this.#internals.notLiveYet() };
		}
		const serving = this.#internals.serving();
		return serving.kind === "loading" || serving.kind === "failed" ? serving : serving.attempt.resolveCached(member);
	}

	/** Tells each holder that some of its re-exposed `queries` members moved or stopped serving (a facade, D115). */
	queriesChanged(change: MembersChange): void {
		for (const holder of this.#internals.holders.snapshot()) holder.queriesChanged(change);
	}

	/** Pins `key` of keyed member `member` on the live instance, as a consumer of `version` reads it (`Attempt.pinKey`). */
	pinKey(member: string, key: string, version: number, context: Context): Promise<PinnedKey> {
		return this.#internals.liveAttempt().pinKey(member, key, version, context);
	}

	/**
	 * Counts `holder` as a reference to this object (the holder reads `state` itself), listed in its type's presence; a
	 * lingering object stays.
	 */
	hold(holder: Holder): void {
		holdBy(this.#internals, holder);
	}

	/**
	 * A holder of it follows followed member `member` now, or no longer (ERNDL-1242): counted, so whichever attempt it
	 * runs follows the member while a holder does (a restart's successor opens what its holders read, and lets go when
	 * the last left).
	 */
	memberFollowed(member: string, followed: boolean): void {
		memberFollowedBy(this.#internals, member, followed);
	}

	/** Its holders' demand of its followed members (ERNDL-1242); `undefined` until a holder had some. */
	get memberDemand(): MemberDemand | undefined {
		return this.#internals.extras?.demand;
	}

	/** `holder` was released: the object may end (`idle`). */
	unhold(holder: Holder): void {
		unholdBy(this.#internals, holder);
	}

	/**
	 * The records of job `definition`'s runs, made by its first declaration. A later declaration (a new attempt's, after a
	 * reload) at another version takes the records over (each run keeps its version, slice 7b §8); one at the same
	 * version with another fingerprint is refused (`checkJob`).
	 */
	jobRecords(definition: JobDefinition<unknown, unknown, unknown>): JobRecords {
		return jobRecordsOf(this.#internals, definition);
	}

	/** Refuses a declaration of a job its records cannot take (`JobRecords.check`); a reload's staging checks it too. */
	checkJob(definition: JobDefinition<unknown, unknown, unknown>): void {
		this.#internals.extras?.jobs?.get(definition.name)?.check(definition);
	}

	/**
	 * Claims table `table` (its SQL name) in the host's store for this object, until its end (slice 6b claims); held by
	 * another owner: `invalid/args`, which fails the declaring factory.
	 */
	claimTable(table: string): void {
		// Its attempt asserted the store before it declared the table (`AttemptState.assertPersistable`).
		this.host.store!.claims.table(table, this);
	}

	/** Its type's name: the owner of its documents and tables in the store (R2). */
	get owner(): string {
		return this.served.contract.name;
	}

	/** The live instance's declaration of table `table` (SQL name), if it has one (a host data import's history). */
	declaredTable(table: string): TableDefinition | undefined {
		return this.instance?.declaredTable(table);
	}

	/** Claims this object's documents in `namespace` of the host's store, as `claimTable`. */
	claimDocuments(namespace: string): void {
		// Its attempt asserted the store before it persisted anything (`AttemptState.assertPersistable`).
		this.host.store!.claims.documents(this.served.contract.name, namespace, this);
	}

	/**
	 * A runtime failure of the live attempt `attempt`: `broken` (a `migrate` failing on access, a stored version newer
	 * than the code, a refused commit) or `transient` (a followed runtime failed, R4): the attempt is sealed and the
	 * object `failed` with `cause`; calls reject with it, holders are told, its references keep their last values once the
	 * admitted commits adopted (`followed`), the natives close in the background (then its references are released),
	 * `onError` gets `object_failed` once. Documents and job runs stay. Recovery: a broken failure by `ref.retry()`, a
	 * transient one after its identity's backoff too (a new attempt, whose members its references follow once live). A
	 * failure of a sealed attempt is ignored, so several at once fail it once.
	 */
	failLive(attempt: Attempt, cause: FailureCause): void {
		failLiveAttempt(this.#internals, attempt, cause);
	}

	/**
	 * Adds `delta` to its running and finishing job runs (and `host.activity.jobs`). A new run keeps a lingering object;
	 * the last one settling on an object without references ends it as its last release would (`idle`).
	 */
	countRuns(delta: number): void {
		countJobRuns(this.#internals, delta);
	}

	/**
	 * Throws `invalid/cycle` when waiting for `dependency` closes a chain of waits back to this object (Q5). Every other
	 * object on the chain fails broken with the same error, so no part of a cycle waits for a retry. Counts the objects
	 * it visits (`chord.cycle.visits`). Otherwise, a dependency whose activation is in this object's chain closes a
	 * cycle through other hosts (they fail through their dependency on this one).
	 */
	assertNoCycle(dependency: Target, context: Context): void {
		const visited = new Set<Target>();
		const cycle = dependency.pathTo(this, visited);
		chordMetrics(context.telemetry.metrics).counter("chord.cycle.visits").add(visited.size);
		if (cycle === undefined) {
			const across = dependency.activationId;
			if (across === undefined || !this.chain.includes(across)) return;
			throw this.host.cycle(this.chain, across, [this.label, dependency.label]);
		}
		const error = invalid("cycle", `dependency cycle: ${[this, ...cycle].map(({ label }) => label).join(" → ")}`);
		for (const object of cycle) {
			const { state } = object.#internals;
			if (object !== this && state.kind === "activating") {
				state.attempt.abandon({ kind: "failed", cause: { kind: "broken", error } });
			}
		}
		throw error;
	}

	/**
	 * `attempt`'s admission bound its requests: the admissions of the sealed attempts before it are let go (slice 14
	 * §2.2, rule 4).
	 */
	admitting(attempt: Attempt): void {
		recordAdmission(this.#internals, attempt);
	}

	/**
	 * The admission of `attempt` no longer says what it allowed (slice 14 §2.2, "Watch"): `verdict` is another value,
	 * a denial, or no decision (a source that failed or ended). The object's current attempt is sealed and a new one
	 * admits; a restart's old attempt that still drains is sealed; the last attempt of a failed object makes the object
	 * follow a denial without running its failed factory again. An attempt a later one replaced tells nothing.
	 */
	readmit(attempt: Attempt, verdict: Verdict): void {
		readmitAttempt(this.#internals, attempt, verdict);
	}

	/** Its parked attempt waits for `dependencies` (none once it leaves parking): the waits a cycle check follows. */
	waitsFor(dependencies: readonly Dependency[]): void {
		this.#internals.waitingFor = dependencies;
	}

	/**
	 * A dependency of its current attempt changed (its state, or its first outcome): a parked attempt checks again; an
	 * attempt past its dependency check ignores it (R18 after live), and so does any other state.
	 */
	dependencyMoved(): void {
		const { state } = this.#internals;
		if (state.kind === "activating") state.attempt.dependencyMoved();
	}

	/**
	 * Its attempt `attempt` is parked showing `shown` (`loading` or `failed { waiting }`): holders are told when that
	 * changed (a cause compared by value). `firstPass`: no blocker here is still without its first outcome, so this
	 * object has its first outcome now.
	 */
	parked(attempt: Attempt, shown: RefState, firstPass: boolean): void {
		parkedAttempt(this.#internals, attempt, shown, firstPass);
	}

	/** Its attempt `attempt` left parking for its own steps: it shows `loading` until its outcome. */
	unparked(attempt: Attempt): void {
		unparkedAttempt(this.#internals, attempt);
	}

	/**
	 * Ends the object (once): sealed now, its holders and running calls told `error` (`released` by default), torn down
	 * in the background with reason `end`, close failures reported.
	 */
	end(error: ChordError = this.ended()): void {
		endObject(this.#internals, error);
	}

	/**
	 * Ends the object for `host.close`: sealed now; returns its teardown (reason `close`), which the host runs once every
	 * object is sealed, so no reference it releases starts an ending in the background.
	 */
	stop(): () => Promise<CloseFailed[]> {
		return stopObject(this.#internals);
	}

	/**
	 * Ends the object because a reload removed its type (slice 7b §4): as `end` (natives close with reason `end`,
	 * running calls' callers rejected `released`, handlers drained), but its holders' requests are not ended: they wait
	 * unbound with `cause` (`not_served`), references with their last values, until the next object of its identity
	 * binds them (`Removal`).
	 */
	remove(cause: FailureCause): void {
		removeObject(this.#internals, cause);
	}

	/**
	 * The column sets its tables exposed are served no more (slice 14 §5): reads over them fail `unavailable`. A
	 * table's owner has empty params, so it lives as long as its host serves its type; it leaves in two ways. An
	 * object whose type a reload removed drops its sets at its seal, so another object may bind the name at once (a
	 * reload moving a set to another plugin's table ends this object and starts that one in one commit; this object's
	 * teardown runs later). A closing host drops them when every object is torn down: the readers end with their
	 * objects, not on a read that failed because its publisher was torn down first.
	 */
	unbindSets(): void {
		unbindObjectSets(this.#internals);
	}

	/** What a reload does to this object, whose type is still served: a live object restarts, any other is retried. */
	reloadFate(): ReloadFate {
		return this.#internals.state.kind === "live" ? "restart" : "retry";
	}

	/**
	 * Takes `fate` with its new served type (after the reload's commit) and, for a restart, its new factory's requests as
	 * staging recorded them; returns the new attempt, whose first dependency check the reload's report waits for (a
	 * retry's).
	 */
	reload(served: Served, fate: ReloadFate, requests: readonly Request[]): Attempt {
		// Its members per version stay: the previous version's are mapped once the new attempt goes live.
		this.served = served;
		return reloadObject(this.#internals, fate, requests);
	}

	/** Starts a restart's readiness and its successor, once every fate of the reload started (its served types are new). */
	startSuccessor(): void {
		startRestartedSuccessor(this.#internals);
	}

	/** What a restart's readiness finds now: a failed request the successor waits for, if any (the report's). */
	get readinessCause(): FailureCause | undefined {
		return this.#internals.extras?.readiness?.cause;
	}

	/** The `released` error of this object. */
	ended(): ChordError {
		return this.#internals.ended();
	}

	/** The chain of waits from this activation to `target` (see `Target`), through its parked attempt's dependencies. */
	pathTo(target: ChordObject, visited: Set<Target>): ChordObject[] | undefined {
		if (this === target) return [this];
		visited.add(this);
		for (const dependency of this.#internals.waitingFor) {
			const next = dependency.kind === "reference" ? dependency.binding.target : undefined;
			if (next === undefined || visited.has(next)) continue;
			const rest = next.pathTo(target, visited);
			if (rest !== undefined) return [this, ...rest];
		}
		return undefined;
	}
}
