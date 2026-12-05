// The state of one attempt (`AttemptState`): held by `Attempt` in a `#` field (ADR-0038), shared across the modules of
// this directory (declarations, activation, parking, members, lifecycle). Nothing outside this directory touches it.

import type { TelemetryContext } from "@nycode/telemetry";
import { type Context, withAbortSignal, withContextValue } from "../../../context/index.ts";
import type { Contract } from "../../../contracts/index.ts";
import { contractData, NO_GRANTS } from "../../../contracts/internal.ts";
import type { ChordError, FailureCause } from "../../../data/index.ts";
import { asChordError } from "../../../data/internal.ts";
import { type AnyDefinition, SealToken } from "../../../documents/internal.ts";
import type { Job } from "../../../jobs/internal.ts";
import { NO_ITEMS } from "../../../lists.ts";
import type { Registry } from "../../../registries/index.ts";
import type { RegistryContribution } from "../../../registries/internal.ts";
import type { Derive, Source } from "../../../state/internal.ts";
import { CommitFeed } from "../../../store/cache-commits/cache-commit.ts";
import type { ChordStore } from "../../../store/store.ts";
import type { TableHandle } from "../../../store/tables/table-handle.ts";
import type { OpenSpan } from "../../../telemetry.ts";
import type { Allowed, Decision, Verdict } from "../../admission/admission.ts";
import type { AttemptCaches } from "../../cached/cached-table.ts";
import type { Caller } from "../../call-context/ctx.ts";
import type { AdaptedMembers } from "../../members/adapted.ts";
import type { OwnEventSource, SourceOwner } from "../../members/events.ts";
import type { Members } from "../../members/members.ts";
import type { OrderedSource } from "../../ordered/ordered-source.ts";
import type { OwnLiveQuery } from "../../queries/own-query.ts";
import type { QueryFacade } from "../../queries/query-facade.ts";
import type { Reader } from "../../queries/query-reader.ts";
import { LOADING } from "../../reference/ref-state.ts";
import type { CheckedParams } from "../../reference/reference/target.ts";
import type { Binding } from "../../reference/reference.ts";
import { OPENING } from "../../reload/old-work.ts";
import type { Routines } from "../../routines/routines.ts";
import type { Attempt } from "../attempt.ts";
import type { Dependency, Parking } from "../dependencies.ts";
import type { FollowSource } from "../follow/follow.ts";
import type { NativeSlot } from "../native.ts";
import type { Served } from "../object/served.ts";
import type { ChordObject } from "../object.ts";
import type { RetrySource } from "../retry-on.ts";

/** No documents declared: the shared empty map. */
export const NO_DOCUMENTS: ReadonlyMap<string, AnyDefinition> = new Map();

/** No running work: the shared empty map. */
export const NO_WORK: ReadonlyMap<Promise<unknown>, (() => void) | undefined> = new Map();

/** A first dependency check that did not park: the shared answer. */
const NOT_PARKED = { done: true, cause: undefined } as const;

/** What a wait its object's holders let go of ends with (`whileDemanded`). */
export const DROPPED: unique symbol = Symbol("dropped");

/**
 * A wait its object's holders can end (`whileDemanded`): when they let go of a member it follows for them (`demand`),
 * `current` turns false at once and `dropped` resolves.
 */
export type DemandWait = { readonly dropped: PromiseWithResolvers<typeof DROPPED>; current: boolean };

/** A reader check its holders' demand ended: still loading, and checked again at once (its move is recorded). */
export const RECHECK: Parking = { kind: "parked", shown: LOADING, firstPass: false, cause: undefined };

/** Running work of one kind (calls, routine calls, job invocations), with the bookkeeping each runs once. */
export type Work = Map<Promise<unknown>, (() => void) | undefined>;

/** Its routines once started: aborted when they stop (its seal, a reload's handover or restart), and their running calls. */
export type RoutineRun = { readonly abort: AbortController; readonly calls: Work };

/**
 * What a reload did to an attempt: `started` (a reload started it), `callsDrained` (a restart drains its calls: old
 * work runs on it until its seal, and its end's drain does not wait for them again), `routinesStopped` (its routines
 * stopped, and do not start late).
 */
export type Reloaded = { started: boolean; callsDrained: boolean; routinesStopped: boolean };

/** An attempt's registry reads, contributions and wake signals, and its writables (slice 8). */
export type RegistryDeclarations = {
	/** Releases its registry reads (with its references): a read keeps an older version's mapping. */
	readonly reads: (() => void)[];
	/** Its wake signals (`self.retryOn`), handed to its object right after the factory. */
	readonly retrySources: RetrySource[];
	/** Its writables, whose watches end with it. */
	readonly writables: { detach(error: Error): void }[];
	/** Its contributions as declared, resolved during activation into `contributions`. */
	readonly declared: { readonly registry: Registry<unknown, unknown>; readonly value: unknown }[];
	contributions: readonly RegistryContribution[];
};

/** How an attempt's activation ended. */
export type Activation =
	| { readonly kind: "live" }
	| { readonly kind: "failed"; readonly cause: FailureCause }
	| { readonly kind: "ended"; readonly error: ChordError };

/** How an activation that did not go live ended. */
export type NotLive = Exclude<Activation, { readonly kind: "live" }>;

/** What an attempt's activation span links to (its object's first trigger, or its last attempt's span) and its number. */
export type AttemptTrace = { readonly trigger: TelemetryContext; readonly attempt: number };

/**
 * How an attempt's activation ended, for its span: live, failed (a transient failure's next attempt at `retryAt`), or
 * ended (abandoned, its object gone).
 */
export type Activated =
	| { readonly kind: "live" }
	| { readonly kind: "failed"; readonly cause: FailureCause; readonly retryAt: number | undefined }
	| { readonly kind: "ended" };

/** Its first dependency check, for a reload: waited for by someone, or done with why it parked (`undefined`: it did not). */
export type FirstCheck =
	| { readonly done: false; readonly waiting: PromiseWithResolvers<FailureCause | undefined> }
	| { readonly done: true; readonly cause: FailureCause | undefined };

/**
 * What an attempt has only for features few objects use (reloads, routines, jobs, tables, lists, registries, its own
 * events), made by the first of them: a field each cost every attempt 8 B for as long as its object lives.
 */
export type AttemptExtras = {
	/** Its shared mappings for the consumers of older versions (Q10), by version; made by the first. */
	adapted: Map<number, AdaptedMembers> | undefined;
	/** Its routines once they started. */
	routineRun: RoutineRun | undefined;
	/** Its routines as declared, made by the first. */
	routines: Routines | undefined;
	/** Its jobs by name, made by the first. */
	jobs: Map<string, Job> | undefined;
	/** The tables it declared, by name; made by the first. */
	tables: Map<string, TableHandle> | undefined;
	/** The names of the lists its factory declared: one list per name. Made by the first. */
	listed: Set<string> | undefined;
	/**
	 * Its running job invocations, as `running`: the drain at its end waits for them (a restart's drain does not: they
	 * are cut at its seal). Made by the first.
	 */
	runs: Work | undefined;
	/** A followed source's end while this attempt activated: it fails as it goes live (if its activation returned). */
	endedEarly: ChordError | undefined;
	/** What a follow over a changing source waits for while it activates (a value of its source), for the deadline's error. */
	followWaitingFor: string | undefined;
	/**
	 * While its reader step waits on reads or own loads (ERNDL-1242): ended when its object's holders let go of a member
	 * it follows for them, so a read nothing follows any more is not waited for.
	 */
	demandWait: DemandWait | undefined;
	/**
	 * What it follows for its life, from its member check on (`followMembers`): its plain state members and the readers
	 * not only followed members read; only a version with followed members has any (nothing pauses otherwise).
	 */
	lifeFollows: readonly Source[] | undefined;
	/** The followed members its object's holders demand (`demand`), by name, while some are. */
	demanded: Map<string, Source> | undefined;
	/** Its registry reads, contributions, wake signals and writables, made by the first. */
	registryDeclarations: RegistryDeclarations | undefined;
	/** What its own event sources check (its seal) and count with, made by the first `self.events()`. */
	sourceOwner: SourceOwner | undefined;
	/** Its own event sources, detached at its end; made by the first. */
	sources: readonly OwnEventSource[] | undefined;
	/** What a reload did to it, made by the first such step. */
	reloaded: Reloaded | undefined;
	/** What it follows of the references it re-exposes named queries through (a facade, D115); ended with it. */
	facade: QueryFacade | undefined;
	/** Its ordered sources (`self.ordered`), detached at its end; made by the first. */
	ordered: readonly OrderedSource[] | undefined;
	/**
	 * Its factory's members as exposed to its caller, which its provider's replacements of a method get as `current`;
	 * kept only when its provider has a replacement.
	 */
	current: unknown;
	/** Its caches (`self.cache`), loaded at activation and ended with it; made by the first. */
	caches: AttemptCaches | undefined;
	/** Its caches' commit listeners (`self.subscribeCommit`); made by the first cache or listener, ended with it. */
	commits: CommitFeed | undefined;
};

/**
 * The state of one attempt: plain fields the modules of this directory read and write, and the few operations that
 * only touch those fields. Held by `Attempt` in a `#` field; it never leaves the directory.
 */
export class AttemptState {
	/** The `Attempt` itself: the identity its object, the host, the documents and the registries know it by. */
	readonly attempt: Attempt;
	readonly object: ChordObject;
	/** The type its object was served as when it was made: its provider's `accepts` map its older consumers. */
	readonly served: Served;
	/** What it has only for features few objects use (`AttemptExtras`), made by the first of them. */
	extras: AttemptExtras | undefined;
	/** The object's context: the natives' closes run under it. */
	readonly context: Context;
	/** Aborted when the attempt is abandoned or ends: openers, activation's waits and calls run under its signal. */
	readonly abort = new AbortController();
	/** The object's context under this attempt's signal, and its activation span while one is recorded. */
	opening: Context;
	readonly trace: AttemptTrace;
	/** Its activation span while it runs (none when the host records nothing); a parked attempt resumes in a new one. */
	activation: OpenSpan<"chord.activate"> | undefined;
	/** When it parked (`performance.now()`), while it is parked: `chord.park.duration` once it leaves. */
	parkedAt: number | undefined;
	/** The seal token its handles and transactions carry (the seal fence). */
	readonly token = new SealToken();
	/** The documents it declared, by name: "declared twice" is per attempt. Made by the first: most attempts have none. */
	declared: Map<string, AnyDefinition> | undefined;
	/** Its factory's `at(key)` pins: the object holds them from its factory's return to the next one's (rule 6). */
	pins: readonly (() => void)[] = NO_ITEMS;
	declaring = false;
	/** Set once it went live: its derives' failures are reported from then on (`derive_failed`). */
	isLive = false;
	/**
	 * The checked implementation, once activation checked it. The member readers (`!`) run only on an attempt its
	 * object serves (live, or a restart's open old one), which checked them first.
	 */
	members: Members | undefined;
	derives: readonly Derive[] = NO_ITEMS;
	/** Its followed sources, attached in declaration order after the natives. */
	follows: readonly FollowSource[] = NO_ITEMS;
	/**
	 * Its own live queries, run at activation (after the tables are prepared; with followed members at its reader step,
	 * and then only while something follows each, `OwnLiveQuery`), detached at its end.
	 */
	queries: readonly OwnLiveQuery[] = NO_ITEMS;
	/** Its readers of named queries (`self.liveQuery`, `self.count`), opened once its dependencies are live. */
	readers: readonly Reader[] = NO_ITEMS;
	/** References this attempt declared with `self.get` (params checked), bound during activation. */
	references: readonly {
		readonly binding: Binding;
		readonly contract: Contract;
		readonly params: CheckedParams;
	}[] = NO_ITEMS;
	/**
	 * Its dependencies (`self.get` references and `self.registry` values) in declaration order: the parked cause and
	 * `parked_long` name the first that blocks. Made by the first; let go after the dependency check (a live attempt
	 * keeps none).
	 */
	dependencies: readonly Dependency[] | undefined;
	natives: readonly NativeSlot[] = NO_ITEMS;
	/**
	 * Running calls' handlers, routine calls and job runs, each with its bookkeeping (call counts, `ctx.get`
	 * references): an ending attempt waits for them (the drain); the bookkeeping runs once, when its work settles or at
	 * teardown for work stuck past the drain (decision "The seal fence" (4)). One map and one reaction per piece of work:
	 * the call path costs no more than before the cleanups. Made by the first: an object nobody calls keeps none.
	 */
	running: Work | undefined;
	/** What activation returns once the attempt was abandoned: a timeout, a cycle through its object, or its end. */
	abandoned: NotLive | undefined;
	/** Its dependencies while it is parked on them (the dependency check); `undefined` otherwise. */
	parked: readonly Dependency[] | undefined;
	/** A dependency changed since the last check: the parked attempt checks again (one check per batch of changes). */
	moved = false;
	/** What a parked attempt waiting for a change waits on; resolved after the change's batch. */
	changed: PromiseWithResolvers<void> | undefined;
	/**
	 * Its first dependency check, for a reload (its report, its predecessor's references): waited for by someone, or
	 * done with why it parked (`undefined`: it did not). Made by the first who asks or by the check.
	 */
	check: FirstCheck | undefined;
	/** An admitted type's decision, from its `admit` until its object releases it (`releaseAdmission`). */
	decision: Decision | undefined;
	/** What its decision allowed, from its first allow on: its factory's value. */
	admitted: Allowed | undefined;
	/** What its object was last told of its decision, from the allow on: the same object means nothing changed. */
	followed: Verdict | undefined;

	constructor(attempt: Attempt, object: ChordObject, context: Context, trace: AttemptTrace) {
		this.attempt = attempt;
		this.object = object;
		this.served = object.served;
		this.context = context;
		// Its opener's calls are known as its object's: their gate waits are the object's edges for reload cycles.
		this.opening = withContextValue(OPENING, object, withAbortSignal(this.abort.signal, context));
		this.trace = trace;
	}

	/**
	 * The names its admission granted (slice 15 §1.2): a remote object's ticks its caller has and the members they give
	 * (D149); none for a local object and a type without an admission.
	 */
	get granted(): ReadonlySet<string> {
		return this.admitted?.granted ?? NO_GRANTS;
	}

	/** Whether a restart drains it and it is not sealed yet: old work runs on it. */
	get draining(): boolean {
		return this.extras?.reloaded?.callsDrained === true && this.abandoned === undefined;
	}

	/**
	 * A dependency of this parked attempt changed (its state, its cause, its first outcome): it checks again after the
	 * batch that changed it, once however many changed. A change while it checks or loads pinned keys is remembered
	 * (`moved`); one outside parking costs a flag.
	 */
	dependencyMoved(): void {
		if (this.moved) return;
		this.moved = true;
		if (this.changed !== undefined) queueMicrotask(() => this.changed?.resolve());
	}

	/**
	 * Abandons the activation with `outcome` (once): its waits stop and the openers' and calls' contexts are aborted,
	 * their signal remembered by its token first: a transaction its own end cancels is not reported. A facade stops
	 * serving its re-exposed named queries (`endFacade`).
	 */
	abandon(outcome: NotLive): void {
		if (this.abandoned !== undefined) return;
		this.abandoned = outcome;
		const reason = outcome.kind === "ended" ? outcome.error : outcome.cause.error;
		this.token.endsWith(this.abort.signal);
		this.abort.abort(reason);
		this.cancelRoutines(reason);
		this.endFacade();
	}

	/**
	 * Its routines stop with `reason` (or may not start any more: `startRoutines` asks the abandonment too), their
	 * signal remembered by its token first: a transaction this stop cancels is not reported.
	 */
	cancelRoutines(reason: unknown): void {
		const run = this.extras?.routineRun;
		if (run === undefined || run.abort.signal.aborted) return;
		this.token.endsWith(run.abort.signal);
		run.abort.abort(reason);
	}

	/**
	 * A facade that stops (D115: sealed, failed or ended): its follows of its sources end, and its holders learn that its
	 * re-exposed members stopped serving: the readers that read through it keep their last values until its successor's
	 * are told (one that never read through it has nothing to keep).
	 */
	endFacade(): void {
		const facade = this.extras?.facade;
		if (facade === undefined) return;
		this.extras!.facade = undefined;
		facade.stop();
		this.object.queriesChanged({ kind: "gone", members: facade.members });
	}

	/** Its extras, made by the first feature that needs one (all of them start undefined). */
	more(): AttemptExtras {
		this.extras ??= {
			adapted: undefined,
			routineRun: undefined,
			routines: undefined,
			jobs: undefined,
			tables: undefined,
			listed: undefined,
			runs: undefined,
			endedEarly: undefined,
			followWaitingFor: undefined,
			demandWait: undefined,
			lifeFollows: undefined,
			demanded: undefined,
			registryDeclarations: undefined,
			sourceOwner: undefined,
			sources: undefined,
			reloaded: undefined,
			facade: undefined,
			ordered: undefined,
			current: undefined,
			caches: undefined,
			commits: undefined,
		};
		return this.extras;
	}

	/** Its caches' commit feed, made by the first `self.cache` or `self.subscribeCommit`. */
	commitFeed(): CommitFeed {
		const more = this.more();
		more.commits ??= new CommitFeed();
		return more.commits;
	}

	/** What a reload did to it, made by the first such step. */
	reload(): Reloaded {
		const more = this.more();
		more.reloaded ??= { started: false, callsDrained: false, routinesStopped: false };
		return more.reloaded;
	}

	/**
	 * Adds `running` to `work` (its calls, routine calls or job invocations: the drain), with `cleanup` run once: when
	 * it settles, or at teardown if it never does.
	 */
	admit(work: Work, running: Promise<unknown>, cleanup?: () => void): void {
		work.set(running, cleanup);
		// Out of the map already: the teardown ran the cleanup.
		const settled = (): void => {
			if (work.delete(running)) cleanup?.();
		};
		running.then(settled, settled);
	}

	/** Whom this object's own work acts for: a remote object as its principal, a local one as the host; from this host. */
	caller(): Caller {
		const { host, served, principal } = this.object;
		return { principal: served.kind === "remote" ? principal : host.principal, incarnation: host.incarnation };
	}

	/** How an activation step that threw ends: `broken`, unless the attempt was abandoned meanwhile. */
	broken(error: unknown): NotLive {
		const cause: FailureCause = { kind: "broken", error: asChordError(error, this.object.label) };
		return this.abandoned ?? { kind: "failed", cause };
	}

	/** Its registry declarations, made by the first. */
	declarations(): RegistryDeclarations {
		const more = this.more();
		more.registryDeclarations ??= {
			reads: [],
			retrySources: [],
			writables: [],
			declared: [],
			contributions: NO_ITEMS,
		};
		return more.registryDeclarations;
	}

	/** A declaration outside the factory is refused: plugin code may call `self` any time. */
	assertDeclaring(declaration: string): void {
		if (!this.declaring) {
			throw new Error(`${this.object.label}: self.${declaration} is valid only in the factory`);
		}
	}

	/**
	 * Persisted data needs a stable identity (P3: a `local` type with empty params, also checked by the types) and the
	 * host's store; returns the store.
	 */
	assertPersistable(what: string): ChordStore {
		const { host, served, label } = this.object;
		if (served.kind !== "local" || contractData(served.contract).params.fields.length > 0) {
			throw new Error(`${label}: ${what}: persist needs a stable identity (a local type with empty params)`);
		}
		if (host.store === undefined) throw new Error(`${label}: ${what}: persist needs a store`);
		return host.store;
	}

	/** Its first dependency check is done: parked for `cause`, or not (once). */
	settleCheck(cause: FailureCause | undefined): void {
		const check = this.check;
		if (check?.done === true) return;
		// Not parked (most attempts): the shared answer, nothing made.
		this.check = cause === undefined ? NOT_PARKED : { done: true, cause };
		check?.waiting.resolve(cause);
	}
}
