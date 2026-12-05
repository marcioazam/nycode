// What an object offers while it serves (§3, §15, D4, D8, slice 14 §4, ERNDL-1242): the gate new work waits at while an
// attempt activates, what its references follow, what its lists and its job runs keep across attempts, its holders'
// demand of followed members, and its holders: who holds it, who a new instance cannot serve (they wait unbound), and
// the job runs that keep it alive. Functions over the object's state (`ObjectInternals`).

import { awaitWithContext, type Context } from "../../../context/index.ts";
import { NO_GRANTS } from "../../../contracts/internal.ts";
import { ChordError, type FailureCause } from "../../../data/index.ts";
import { asChordError, binds } from "../../../data/internal.ts";
import type { JobDefinition } from "../../../jobs/index.ts";
import { JobRecords } from "../../../jobs/internal.ts";
import type { DeriveSource } from "../../../state/internal.ts";
import { impliedMembers, MemberDemand } from "../../demand/member-demand.ts";
import type { ListMemory } from "../../lists/list-lifecycle.ts";
import { refusal } from "../../members/adapted.ts";
import type { Followed } from "../../reference/reference/target.ts";
import { idle } from "./ending.ts";
import type { Holder } from "./holder.ts";
import { NO_JOBS, NO_LIST_MEMORY, type ObjectInternals } from "./internals.ts";

/**
 * Waits while an attempt activates until the object is live, failed or ended (`liveAttempt` then calls or throws);
 * rejects with the cause once the attempt parks on a failed dependency (`failed { waiting }`), and with
 * `unavailable/park_timeout` after `readyTimeout`, as a call parked on a reference. A hold over a link stays bound
 * while a restart's old attempt is open, so its consumer sees `live` and sends calls that arrive here: new work
 * waits for the new attempt, never `not_ready`.
 */
export async function waitAtGate(o: ObjectInternals, context: Context): Promise<void> {
	const { ready } = o.host.timeouts;
	const due = Date.now() + ready;
	for (;;) {
		const { state } = o;
		if (state.kind !== "activating") return;
		if (state.shown.kind === "failed") throw state.shown.cause.error;
		const left = due - Date.now();
		if (left <= 0) {
			const message = `${o.label}: a call waited ${ready} ms for its object to go live`;
			throw new ChordError({ code: "unavailable", reason: "park_timeout", message });
		}
		o.more().changed ??= Promise.withResolvers();
		const timer = Promise.withResolvers<void>();
		const timeout = setTimeout(timer.resolve, left);
		try {
			await awaitWithContext(Promise.race([o.extras!.changed!.promise, timer.promise]), context);
		} finally {
			clearTimeout(timeout);
		}
	}
}

/**
 * What a reference of `version` follows for state member `member` now (decision "References are the only
 * indirection"): the shown instance's member (its mapping at an older version) while that instance is live, while a
 * restart keeps it open, and after a live failure until its admitted commits published; else nothing:
 * `failed` with the cause's error, or `loading`, with that member to take a last value from.
 */
export function followedOf(o: ObjectInternals, member: string, version: number): Followed {
	const { exposed } = o;
	let shown: DeriveSource | undefined;
	let lacking: ChordError | undefined;
	if (exposed !== undefined) {
		try {
			shown = exposed.memberAt(member, version);
		} catch (error) {
			const failure = asChordError(error, o.label);
			// The shown instance does not serve this version (a restart's old one, while a reload brings it): nothing yet.
			if (failure.code !== "contract_mismatch") lacking = failure;
		}
	}
	if (exposed !== undefined && o.following) {
		if (shown !== undefined) return { kind: "live", source: shown, instance: exposed };
		if (lacking !== undefined) return { kind: "lacking", error: lacking };
		return { kind: "loading", last: undefined, instance: undefined };
	}
	const { state } = o;
	const failure =
		state.kind === "failed"
			? state.failure
			: state.kind === "activating" && state.shown.kind === "failed"
				? state.shown
				: undefined;
	if (failure === undefined) return { kind: "loading", last: shown, instance: exposed };
	const { kind, error } = failure.cause;
	// A denial keeps no value (slice 14 §2.2): what the caller may read is withdrawn with its access.
	if (kind === "denied") return { kind: "denied", error };
	return { kind: "failed", error, last: shown, instance: exposed };
}

/**
 * What its list `name` keeps across its attempts: its end, so a reload's successor opens the window the list had.
 * It goes with the object.
 */
export function listMemoryOf(o: ObjectInternals, name: string): { memory: ListMemory } {
	o.more().lists ??= new Map();
	let kept = o.extras!.lists!.get(name);
	if (kept === undefined) {
		kept = { memory: NO_LIST_MEMORY };
		o.extras!.lists!.set(name, kept);
	}
	return kept;
}

/**
 * The records of job `definition`'s runs, made by its first declaration. A later declaration (a new attempt's, after a
 * reload) at another version takes the records over (each run keeps its version, slice 7b §8); one at the same
 * version with another fingerprint is refused (`checkJob`).
 */
export function jobRecordsOf(o: ObjectInternals, definition: JobDefinition<unknown, unknown, unknown>): JobRecords {
	o.more().jobs ??= new Map();
	const records = o.extras!.jobs!.get(definition.name);
	if (records === undefined) {
		const { store } = o.host;
		const owner = {
			label: o.label,
			host: o.host,
			context: o.context,
			documents: o.documents,
			store: store === undefined ? undefined : { store, owner: o.served.contract.name },
			countRuns: (delta: number) => o.object.countRuns(delta),
			held: (deadline: number) => heldUntil(o, deadline),
		};
		const made = new JobRecords(definition, owner);
		o.extras!.jobs!.set(definition.name, made);
		return made;
	}
	o.object.checkJob(definition);
	records.redefine(definition);
	return records;
}

/** A held state change must be stored by `deadline`: the timer is set for the earliest one. */
function heldUntil(o: ObjectInternals, deadline: number): void {
	const flush = o.extras?.flush;
	if (flush !== undefined && flush.deadline <= deadline) return;
	if (flush !== undefined) clearTimeout(flush.timer);
	// A foreground timer: what is held is stored before the process may exit.
	const timer = setTimeout(() => void flushHeld(o), Math.max(0, deadline - Date.now()));
	o.more().flush = { deadline, timer };
}

/** The timer fired: every held change past its deadline is stored, and the timer set for the next one. */
async function flushHeld(o: ObjectInternals): Promise<void> {
	if (o.extras !== undefined) o.extras.flush = undefined;
	if (o.state.kind === "ended") return;
	const now = Date.now();
	const jobs = [...(o.extras?.jobs?.values() ?? NO_JOBS)];
	await Promise.all(jobs.map((records) => records.flushHeld(now)));
	const next = Math.min(...jobs.map((records) => records.nextDeadline()));
	if (Number.isFinite(next)) heldUntil(o, next);
}

/**
 * Adds `delta` to its running and finishing job runs (and `host.activity.jobs`). A new run keeps a lingering object;
 * the last one settling on an object without references ends it as its last release would (`idle`).
 */
export function countJobRuns(o: ObjectInternals, delta: number): void {
	o.runs += delta;
	o.host.count("jobs", delta);
	// A run started while the object lingers keeps it, like a new reference.
	if (delta > 0) o.stopLingering();
	if (o.runs === 0) idle(o);
}

/**
 * Counts `holder` as a reference to this object (the holder reads `state` itself), listed in its type's presence; a
 * lingering object stays.
 */
export function holdBy(o: ObjectInternals, holder: Holder): void {
	// A version it binds whose member its provider refuses (an older consumer): it waits unbound for a publication,
	// also on a failed or denied object. Not live, a version only a restart's old attempt binds waits for it.
	const unfit = o.state.kind === "live" ? unfitReason(o, holder) : refusedBy(o, holder);
	if (unfit !== undefined) {
		unbound(o, holder, unfit);
		// It may hold nothing else: it ends as at a release, once the caller's bind is over.
		queueMicrotask(() => idle(o));
		return;
	}
	o.holders.add(holder);
	countDemand(o, holder);
	o.stopLingering();
	// Last: a derive over the presence list may close a link synchronously, which may release this holder again.
	if (o.allowed) o.host.referenced(o.object, holder, o.context);
}

/**
 * A holder of it follows followed member `member` now, or no longer (ERNDL-1242): counted, so whichever attempt it
 * runs follows the member while a holder does (a restart's successor opens what its holders read, and lets go when
 * the last left).
 */
export function memberFollowedBy(o: ObjectInternals, member: string, followed: boolean): void {
	demandOf(o).followed(member, followed);
}

/** Its holders' demand of its followed members, made by the first that has one. */
function demandOf(o: ObjectInternals): MemberDemand {
	const extras = o.more();
	if (extras.demand !== undefined) return extras.demand;
	extras.demand = new MemberDemand({
		get contract() {
			return o.served.contract;
		},
		get demanding() {
			const { state } = o;
			return state.kind === "activating" || state.kind === "live" ? state.attempt : undefined;
		},
		holdersMoved: () => holdersMoved(o),
	});
	return extras.demand;
}

/** Counts what `holder` demands of its followed members (none, for most holders: no demand is made). */
function countDemand(o: ObjectInternals, holder: Holder): void {
	const demand = o.extras?.demand;
	if (demand !== undefined) demand.held(holder);
	else if (
		holder.followedMembers().length > 0 ||
		impliedMembers(o.served.contract, holder.contract.version).length > 0
	) {
		demandOf(o).held(holder);
	}
}

/**
 * Its contract changed: what its holders of older versions demand is counted anew against it (a version that has a
 * member plain the new one has followed demands it from now on).
 */
export function reloadDemand(o: ObjectInternals): void {
	const holders = o.holders.snapshot();
	const demand = o.extras?.demand;
	if (demand !== undefined) demand.reloaded(holders);
	else if (holders.some((holder) => impliedMembers(o.served.contract, holder.contract.version).length > 0)) {
		demandOf(o).reloaded(holders);
	}
}

/** Tells every holder to check the state again (a member a holder waited for has its first outcome). */
function holdersMoved(o: ObjectInternals): void {
	for (const holder of o.holders.snapshot()) holder.moved();
}

/** `holder` was released: the object may end (`idle`). */
export function unholdBy(o: ObjectInternals, holder: Holder): void {
	if (!o.holders.delete(holder)) return;
	o.extras?.demand?.released(holder);
	dropUnheld(o, holder.contract.version);
	idle(o);
	// Last: a derive over the presence list may close a link synchronously, which releases other holders again.
	o.host.unreferenced(o.object, [holder], o.context);
}

/**
 * Its holders `check` finds unfit (`unfitReason`: a version its provider does not bind, a reload dropped it, slice 7b
 * §6, or of which it refuses a member, `contract_mismatch`) leave it: they wait unbound `version`
 * (`failed { waiting }`), references with their last values, until a publication serves their version again. The
 * object and its other holders stay.
 */
export function unbindUnfit(o: ObjectInternals, check: (holder: Holder) => ChordError | undefined): boolean {
	let unfit: [Holder, ChordError][] | undefined;
	o.holders.forEach((holder) => {
		const error = check(holder);
		if (error === undefined) return;
		unfit ??= [];
		unfit.push([holder, error]);
	});
	if (unfit === undefined) return false;
	for (const [holder] of unfit) {
		o.holders.delete(holder);
		o.extras?.demand?.released(holder);
	}
	o.host.unreferenced(
		o.object,
		unfit.map(([holder]) => holder),
		o.context,
	);
	for (const [holder, error] of unfit) unbound(o, holder, error);
	return true;
}

/**
 * Why `holder` cannot bind to its served provider: its version is not one the provider binds, or the provider refuses a
 * member of it (`contract_mismatch`); `undefined` when it binds.
 */
export function unfitReason(o: ObjectInternals, holder: Holder): ChordError | undefined {
	const { contract, provider } = o.served;
	const { version, fingerprint } = holder.contract;
	if (binds(provider, version, fingerprint)) return refusal(o.served, version);
	return new ChordError({ code: "contract_mismatch", message: `${contract.name} v${version} is not served here` });
}

/**
 * The member of `holder`'s older version that its served provider, binding it, refuses (`contract_mismatch`); none
 * while a restart's open old attempt serves that version (old work's getters use it, as consumers of it do).
 */
export function refusedBy(o: ObjectInternals, holder: Holder): ChordError | undefined {
	const { version, fingerprint } = holder.contract;
	if (!binds(o.served.provider, version, fingerprint) || o.object.oldServes(version, fingerprint)) return undefined;
	return refusal(o.served, version);
}

/** An admitted object is denied: presence lists its holders no more, until its next allow (§19). */
export function disallowObject(o: ObjectInternals): void {
	o.granted = NO_GRANTS;
	// A holder of a version its provider no longer binds or refuses a member waits for one that serves it: the denial
	// is no answer for it (F3, G1). Its last holders gone, it ends as at their release, once the caller told the rest.
	if (unbindUnfit(o, (holder) => unfitReason(o, holder))) queueMicrotask(() => idle(o));
	if (!o.allowed) return;
	o.host.unreferenced(o.object, o.holders, o.context);
	o.allowed = false;
}

/**
 * `holder` (no longer held) waits unbound with `error` (`failed { waiting }`) until a publication fits it.
 */
function unbound(o: ObjectInternals, holder: Holder, error: ChordError): void {
	const cause: FailureCause = { kind: "waiting", error };
	holder.removed({ cause, host: o.host, params: o.object.checkedParams, context: o.context });
}

/**
 * The last holder of `version` left: the shown instance's shared mapping for it goes (Opus F2), so a long-lived
 * object keeps no mapped value nobody reads.
 */
function dropUnheld(o: ObjectInternals, version: number): void {
	if (heldAt(o, version)) return;
	o.exposed?.dropVersion(version);
}

/** Whether a holder of `version` holds it. */
function heldAt(o: ObjectInternals, version: number): boolean {
	return o.holders.some((holder) => holder.contract.version === version);
}
