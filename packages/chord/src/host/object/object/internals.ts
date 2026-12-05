// The state of one object (see `ChordObject`): every field it keeps across its attempts, in one object that
// `ChordObject` holds in a `#` field and the modules of this directory work on, and the few operations every one of
// them needs (telling its holders, settling its first outcome, withdrawing contributions). Nothing here is a property of
// the object that the host, references or plugin code can reach.

import type { TelemetryContext } from "@nycode/telemetry";
import type { Context } from "../../../context/index.ts";
import { NO_GRANTS } from "../../../contracts/internal.ts";
import { ChordError, type FailureCause } from "../../../data/index.ts";
import { sameCause, stackless } from "../../../data/internal.ts";
import type { Documents, DocumentsOwner, TransactionCancelled } from "../../../documents/internal.ts";
import type { JobRecords } from "../../../jobs/internal.ts";
import type { RegistryContribution } from "../../../registries/internal.ts";
import { SmallSet } from "../../../small-set.ts";
import type { Batch } from "../../../state/internal.ts";
import type { ChordStore } from "../../../store/store.ts";
import type { Caller } from "../../call-context/ctx.ts";
import type { MemberDemand } from "../../demand/member-demand.ts";
import type { AnyHost } from "../../host.ts";
import type { ListMemory } from "../../lists/list-lifecycle.ts";
import type { Unserved } from "../../queries/named-query.ts";
import type { Ended, Failed, RefState } from "../../reference/ref-state.ts";
import type { Readiness } from "../../reload/readiness.ts";
import { Attempt } from "../attempt.ts";
import type { Dependency } from "../dependencies.ts";
import type { CloseFailed, NativeCloseReason } from "../native.ts";
import type { ChordObject } from "../object.ts";
import type { RetryWakes } from "../retry-on.ts";
import type { Holder } from "./holder.ts";
import type { Served } from "./served.ts";

/**
 * Where an object stands. `waiting`: for its identity's backoff window before its first attempt. `activating` has what
 * its references show: `loading`, or `failed { waiting }` while its attempt is parked on a failed dependency. `failed`
 * has the state its references show.
 */
export type ObjectState =
	| { readonly kind: "waiting" }
	| {
			readonly kind: "activating";
			readonly attempt: Attempt;
			readonly shown: RefState;
	  }
	| { readonly kind: "live"; readonly attempt: Attempt }
	| { readonly kind: "failed"; readonly failure: Failed }
	| { readonly kind: "ended"; readonly ended: Ended };

/**
 * What an ended object still has to do once its previous teardowns finished (`previous`): drain and close its attempt;
 * then drop its documents and job runs (`end` alone).
 */
export type Teardown =
	| { readonly kind: "none" }
	| { readonly kind: "end"; readonly previous: Promise<void> | undefined }
	| { readonly kind: "close"; readonly attempt: Attempt; readonly previous: Promise<void> | undefined };

/** How an object ends: by an end (its last reference, revocation, the host closing) or by its type's removal. */
export type Ending =
	| { readonly kind: "end"; readonly error: ChordError }
	| { readonly kind: "removed"; readonly error: ChordError; readonly cause: FailureCause };

/**
 * Which attempt serves an object's members now (`ObjectInternals.serving`): the live one (its state itself, no copy)
 * or a restart's open old attempt; or why none does.
 */
export type Serving = { readonly kind: "live"; readonly attempt: Attempt } | OldAttempt | Unserved;

/** A restart's old attempt, as `serving` gives it while it is open: made once when the restart sets it. */
export type OldAttempt = { readonly kind: "old"; readonly attempt: Attempt };

export const END: NativeCloseReason = { kind: "end" };

export const CLOSE: NativeCloseReason = { kind: "close" };

export const RELOAD: NativeCloseReason = { kind: "reload" };

/** Before its first attempt: the shared state. */
export const WAITING: ObjectState = { kind: "waiting" };

/** No dependencies waited for: the shared empty list. */
export const NO_DEPENDENCIES: readonly Dependency[] = [];

/** No job runs: the shared empty list. */
export const NO_JOBS: readonly JobRecords[] = [];

/** What a list keeps before its first value: nothing. */
export const NO_LIST_MEMORY: ListMemory = { kind: "none" };

/** No contributions leaving: the shared empty list. */
export const NO_CONTRIBUTIONS: readonly RegistryContribution[] = [];

/**
 * An object as the owner of its documents: what `Documents` asks of it, read from the object when asked (one small
 * record per object, where an owner made of closures cost 280 B).
 */
export class ObjectDocuments implements DocumentsOwner {
	readonly #object: ChordObject;
	readonly context: Context;

	constructor(object: ChordObject, context: Context) {
		this.#object = object;
		this.context = context;
	}

	get label(): string {
		return this.#object.label;
	}

	get batch(): Batch {
		return this.#object.host.batch;
	}

	get store(): { readonly store: ChordStore; readonly owner: string } | undefined {
		const { host, served } = this.#object;
		return host.store === undefined ? undefined : { store: host.store, owner: served.contract.name };
	}

	get telemetry(): TelemetryContext {
		return this.#object.host.telemetry;
	}

	fail(error: ChordError): void {
		this.#object.documentFailed(error);
	}

	report(error: TransactionCancelled): void {
		this.#object.host.report(error);
	}
}

/**
 * What an object has only for features few objects use (jobs, the start barrier, wake signals, restarts and reload
 * cycles, calls waiting at the gate, lists, followed-member demand), made by the first of them: a field each cost every
 * object 8 B for as long as it lives.
 */
export type ObjectExtras = {
	/** Its job runs by job name, across its attempts; made by the first job. */
	jobs: Map<string, JobRecords> | undefined;
	/**
	 * Its first outcome (decision (a)): live, failed, parked with no blocker here still without one, or ended; once.
	 * The promise is made by the first who waits for it (the start barrier, for host-lifetime objects).
	 */
	firstOutcome: PromiseWithResolvers<void> | undefined;
	/** The one timer storing its jobs' held state changes by their earliest deadline (D8), while one is held. */
	flush: { readonly deadline: number; readonly timer: ReturnType<typeof setTimeout> } | undefined;
	/** Its wake signals (`retryOn`), the last attempt's declaration; made by the first. */
	wakes: RetryWakes | undefined;
	/**
	 * A restart's old attempt while it is open (until it stopped changing): old work runs on it, and consumers whose
	 * version it binds see it live (decision "Reload restarts every affected object", rules 2 and 5).
	 */
	old: OldAttempt | undefined;
	/**
	 * A restart's old attempt without natives whose contributions stay in the tables until its successor is live (F-c),
	 * replaced there in one batch; they leave if the successor fails, parks on a failure or the object ends.
	 */
	kept: Attempt | undefined;
	/** A restart's readiness, until its successor's first dependency check. */
	readiness: Readiness | undefined;
	/** A restart's successor that shows its readiness's failures, until the old attempt ended. */
	showsReadiness: Attempt | undefined;
	/** Starts a restart's readiness and successor, once every fate of its reload started (`startSuccessor`). */
	startSuccessor: (() => void) | undefined;
	/** The objects whose gate its activation's opener waits at now: its wait edges for reload cycles. */
	gateWaits: Set<ChordObject> | undefined;
	/** Resolves at its next change of state, for calls waiting at the gate; made by the first one. */
	changed: PromiseWithResolvers<void> | undefined;
	/** What its lists keep across its attempts (slice 14 §4), by list name; made by the first list. */
	lists: Map<string, { memory: ListMemory }> | undefined;
	/** Its holders' demand of its followed members (ERNDL-1242), made by the first holder with some. */
	demand: MemberDemand | undefined;
};

/** Whether two states of a reference say the same: the same object, or failures with the same cause (by value). */
export function sameState(a: RefState, b: RefState): boolean {
	if (a === b) return true;
	return a.kind === "failed" && b.kind === "failed" && a.retryAt === b.retryAt && sameCause(a.cause, b.cause);
}

/**
 * The state of one object: plain fields the modules of this directory read and write, and the operations that only
 * touch those fields. Held by `ChordObject` in a `#` field; it never leaves the directory.
 */
export class ObjectInternals {
	/** The `ChordObject` itself: the identity the host, its references and its attempts know it by. */
	readonly object: ChordObject;
	/** The context of every attempt: its creator's, without the creator's cancellation. */
	readonly context: Context;
	/**
	 * What its next attempt's activation span links to: its first trigger (the span that created it, a hold's carrier),
	 * then the last attempt's span (a retry's trigger).
	 */
	trigger: TelemetryContext;
	/** Its attempts so far (the activation span's `attempt`). */
	attempts = 0;
	/** What it has only for features few objects use (`ObjectExtras`), made by the first of them. */
	extras: ObjectExtras | undefined;
	/** This instance's id (uuidv7), minted at its first attempt: a restarted object is a new instance (D4). */
	instance: string | undefined;
	state: ObjectState = WAITING;
	/** References and holds of this object (most have one: no `Set` for it). */
	readonly holders = new SmallSet<Holder>();
	/** The dependencies its parked attempt waits for; their objects are followed to find cycles (Q5). */
	waitingFor: readonly Dependency[] = NO_DEPENDENCIES;
	hasFirstOutcome = false;
	/** The error of the last failed attempt, or the last cause a parked attempt showed, until one goes live. */
	lastFailure: ChordError | undefined;
	/** Ends the object when its type's `linger` passed after its last reference; cleared by a new one. */
	lingering: ReturnType<typeof setTimeout> | undefined;
	/** Its running and finishing job runs: they keep it alive like references (D4), without being references. */
	runs = 0;
	/**
	 * The instance its references follow (`followed`): the live one, or the last one that went live while it still
	 * changes after a failure or during a restart (references take their last values from it when it stops);
	 * `undefined` before the first went live and once it stopped changing.
	 */
	exposed: Attempt | undefined;
	/**
	 * Whether references still follow `exposed`, which may still change: while it is live, while a restart keeps it
	 * open for old work, or failed live until the commits admitted before it published (every member, its own and
	 * re-exposed ones: audit A10); not once it stopped changing.
	 */
	following = false;
	/**
	 * The attempts whose admission holds its requests, in the order they bound them (slice 14 §2.2, rule 4): a sealed
	 * one's are released once a later one bound its own, so a source held only by admissions never ends across a
	 * rebuild. Made by the first (admitted types only).
	 */
	admissions: readonly Attempt[] | undefined;
	/**
	 * Whether presence lists show an admitted object's holders (§19): from its first allow until a denial. Always true
	 * for a type without an admission.
	 */
	allowed: boolean;
	/** What its last live attempt was granted (slice 15 §1.4): kept while it loads or failed, none once denied. */
	granted: ReadonlySet<string> = NO_GRANTS;

	constructor(object: ChordObject, context: Context, trigger: TelemetryContext, allowed: boolean) {
		this.object = object;
		this.context = context;
		this.trigger = trigger;
		this.allowed = allowed;
	}

	get host(): AnyHost {
		return this.object.host;
	}

	get label(): string {
		return this.object.label;
	}

	get identity(): string {
		return this.object.identity;
	}

	get documents(): Documents {
		return this.object.documents;
	}

	/** Its served type: replaced by a reload that restarts or retries it. */
	get served(): Served {
		return this.object.served;
	}

	/** Its extras, made by the first feature that needs one (all of them start undefined). */
	more(): ObjectExtras {
		this.extras ??= {
			jobs: undefined,
			firstOutcome: undefined,
			flush: undefined,
			wakes: undefined,
			old: undefined,
			kept: undefined,
			readiness: undefined,
			showsReadiness: undefined,
			startSuccessor: undefined,
			gateWaits: undefined,
			changed: undefined,
			lists: undefined,
			demand: undefined,
		};
		return this.extras;
	}

	/** Its restart's old attempt while it is open, as `serving` gives it. */
	openOld(): OldAttempt | undefined {
		const old = this.extras?.old;
		return old?.attempt.draining === true ? old : undefined;
	}

	/**
	 * A restart's old attempt while it is open (draining, not sealed yet): old work runs on it, and consumers whose
	 * version it binds see it as the live instance; `undefined` otherwise.
	 */
	get openOldAttempt(): Attempt | undefined {
		return this.openOld()?.attempt;
	}

	/** The `released` error of this object. */
	ended(): ChordError {
		return stackless({ code: "released", reason: "ended", message: `${this.label}: ended` });
	}

	notLiveYet(): ChordError {
		return new ChordError({ code: "not_ready", message: `${this.label}: not live yet` });
	}

	/** Whom its own requests act as: the host for a local object, its principal for a remote one. */
	caller(): Caller {
		const { host, served, principal } = this.object;
		return { principal: served.kind === "remote" ? principal : host.principal, incarnation: host.incarnation };
	}

	/** Its next attempt, its activation span linked to the trigger of the last (or its first trigger). */
	newAttempt(): Attempt {
		return new Attempt(this.object, this.context, { trigger: this.trigger, attempt: ++this.attempts });
	}

	/**
	 * The attempt serving its members, by its state: the live one, or a restart's open old attempt while its successor
	 * activates; `failed` (ended, or failed with its cause) or `loading` (waiting, activating) when none serves.
	 */
	serving(): Serving {
		const { state } = this;
		// The live state itself, or the old attempt's record: calls reach their attempt through here, with nothing made
		// per call.
		if (state.kind === "live") return state;
		const old = this.openOld();
		if (old !== undefined && state.kind === "activating") return old;
		if (state.kind === "ended") return { kind: "failed", error: this.ended() };
		if (state.kind === "failed") return { kind: "failed", error: state.failure.cause.error };
		return { kind: "loading", error: this.notLiveYet() };
	}

	/**
	 * The live attempt, or a restart's open old attempt (its consumers saw it live); `not_ready` before the object went
	 * live and while it activates again, the cause while failed, `released` once it ended.
	 */
	liveAttempt(): Attempt {
		const serving = this.serving();
		if (serving.kind === "live" || serving.kind === "old") return serving.attempt;
		throw serving.error;
	}

	/** Tells every holder that the state changed: references first follow what it shows now (`followed`). */
	notify(): void {
		this.wakeGate();
		const holders = this.holders.snapshot();
		// In one batch when some reference's members move (one frame each, a diamond over several sees one change); no
		// commit at all for references that used none (activation churn).
		const retarget = (): void => {
			for (const holder of holders) holder.retarget();
		};
		if (holders.some((holder) => holder.following)) this.host.batch.within(retarget, this.context);
		else retarget();
		for (const holder of holders) holder.moved();
	}

	/** Calls waiting at the gate check the state again. */
	wakeGate(): void {
		this.extras?.changed?.resolve();
		if (this.extras !== undefined) this.extras.changed = undefined;
	}

	/** The settlement of its first outcome (once): dependents parked on it check their first pass again. */
	settleFirstOutcome(): void {
		if (this.hasFirstOutcome) return;
		this.hasFirstOutcome = true;
		this.extras?.firstOutcome?.resolve();
		if (this.extras !== undefined) this.extras.firstOutcome = undefined;
		this.holders.forEach((holder) => {
			holder.dependent?.dependencyMoved();
		});
	}

	/** Its linger timer stops (a new holder, its expiry, its end): no longer counted as lingering. */
	stopLingering(): void {
		if (this.lingering === undefined) return;
		clearTimeout(this.lingering);
		this.lingering = undefined;
		this.host.count("lingering", -1);
	}

	/** The contributions a restart kept for its successor leave the tables (F-c): it will not take them over now. */
	dropKept(): void {
		const kept = this.extras?.kept;
		if (kept === undefined) return;
		if (this.extras !== undefined) this.extras.kept = undefined;
		this.withdraw(kept);
	}

	/**
	 * The live attempt `attempt` leaves the registries' tables (it fails or ends), inside a batch; a composition this
	 * leaving makes wakes no wake signal of this object.
	 */
	withdraw(attempt: Attempt): void {
		const { contributions } = attempt;
		if (contributions.length === 0) return;
		const { batch } = this.host;
		const wakes = this.extras?.wakes;
		batch.within(() => {
			if (wakes !== undefined) {
				wakes.leaving = true;
				batch.flushing(() => {
					wakes.leaving = false;
				});
			}
			for (const contribution of contributions) contribution.record.remove(contribution);
		}, this.context);
	}

	/**
	 * `attempt`, the instance shown, stopped changing (a live failure's admitted commits published, a restart's old
	 * attempt sealed): its references take their last values from it, holds leave it, and the object lets it go (a
	 * reference made later never attached to it: it takes nothing from it).
	 */
	stopFollowing(attempt: Attempt): void {
		if (this.extras?.old?.attempt === attempt) this.extras.old = undefined;
		if (this.exposed !== attempt || !this.following) return;
		this.following = false;
		this.notify();
		// Its references took their values (`notify` retargets them at once): a failed object keeps no ended instance.
		this.exposed = undefined;
	}

	/** Reports the close failures of a teardown nobody waits for. */
	async reported(closing: Promise<CloseFailed[]>): Promise<void> {
		for (const failure of await closing) this.host.report(failure);
	}
}
