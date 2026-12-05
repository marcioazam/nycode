// What changes replace an object's attempt (decision "Reload restarts every affected object; old work finishes on old
// code", slice 7b §9, slice 14 §2.2): a change of its admission (its attempt sealed and a new one admitted, a denial
// shown, the admissions let go), and a reload's fate for it (a restart whose old attempt serves old work until it
// drained, or a retry on the new code). Functions over the object's state (`ObjectInternals`).

import type { ChordError, FailureCause } from "../../../data/index.ts";
import { stackless } from "../../../data/internal.ts";
import { appended, NO_ITEMS } from "../../../lists.ts";
import { revoked, type Verdict } from "../../admission/admission.ts";
import { type Failed, LOADING, type RefState } from "../../reference/ref-state.ts";
import { Readiness } from "../../reload/readiness.ts";
import type { Request } from "../../reload/staging.ts";
import { uuidv7 } from "../../uuid.ts";
import type { Attempt } from "../attempt.ts";
import type { CloseFailed } from "../native.ts";
import type { ReloadFate } from "../object.ts";
import { END, type ObjectInternals, type ObjectState, RELOAD, sameState } from "./internals.ts";
import { runAttempt } from "./outcomes.ts";
import { disallowObject, reloadDemand } from "./serving.ts";

/**
 * `attempt`'s admission bound its requests: the admissions of the sealed attempts before it are let go (slice 14
 * §2.2, rule 4).
 */
export function recordAdmission(o: ObjectInternals, attempt: Attempt): void {
	o.admissions = appended(o.admissions ?? NO_ITEMS, attempt);
	releaseSuperseded(o);
}

/**
 * Releases the admission of every sealed attempt a later one's followed (its requests are bound: a source held only
 * by them stays held). The last one's stays, sealed or not, until a later attempt's binds or the object ends.
 */
function releaseSuperseded(o: ObjectInternals): void {
	const { admissions } = o;
	if (admissions === undefined) return;
	const last = admissions.at(-1);
	// The list as it is now: each release takes its attempt out by replacing the list.
	for (const attempt of admissions) {
		if (attempt === last || !attempt.sealed) continue;
		attempt.releaseAdmission();
		const left = o.admissions ?? NO_ITEMS;
		const at = left.indexOf(attempt);
		if (at !== -1) o.admissions = left.slice(0, at).concat(left.slice(at + 1));
	}
}

/**
 * The admission of `attempt` no longer says what it allowed (slice 14 §2.2, "Watch"): `verdict` is another value,
 * a denial, or no decision (a source that failed or ended). What follows depends on where the attempt stands: the
 * object's current attempt is sealed and a new one admits (`rebuild`); a restart's old attempt that still drains
 * is sealed (`sealDraining`); the last attempt of a failed object makes the object follow a denial without
 * running its failed factory again (`followFailed`). An attempt a later one replaced tells nothing.
 */
export function readmitAttempt(o: ObjectInternals, attempt: Attempt, verdict: Verdict): void {
	const denial = verdict.kind === "deny" ? verdict.error : undefined;
	const { state } = o;
	if ((state.kind === "live" || state.kind === "activating") && state.attempt === attempt) {
		rebuild(o, attempt, denial);
	} else if (o.extras?.old?.attempt === attempt && attempt.draining) {
		sealDraining(o, attempt, denial);
	} else if (state.kind === "failed" && o.admissions?.at(-1) === attempt) {
		followFailed(o, attempt, verdict);
	}
}

/**
 * Seals the object's attempt `attempt` at once, with no drain, and admits afresh: its running calls are rejected
 * `forbidden/revoked` for a denial (`denial`, its `forbidden` error) and `unavailable` otherwise, nothing of it is
 * published from here on (its holders stop following it in this flush: they keep their last values while it loads,
 * none for a denial, which the object shows at once), and it is torn down in the background. A new attempt admits,
 * one microtask later, and a call that crossed the seal waits for it at the gate. A lingering object without
 * holders ends instead.
 */
function rebuild(o: ObjectInternals, attempt: Attempt, denial: ChordError | undefined): void {
	if (o.lingering !== undefined) {
		o.object.end();
		return;
	}
	attempt.seal(readmitted(o, denial));
	const next = o.newAttempt();
	o.state = { kind: "activating", attempt: next, shown: LOADING };
	if (denial !== undefined) showDenied(o, denial);
	cut(o, attempt);
	const closing = attempt.close(END).then((failures) => {
		attempt.detach();
		attempt.releaseReferences();
		return failures;
	});
	o.host.ending(o.identity, o.reported(closing));
	void runAttempt(o, next, o.host.endingOf(o.identity));
}

/**
 * A restart's old attempt `attempt`, still draining, is sealed at once (its successor admits by itself): the old
 * work on it is rejected as `rebuild` rejects calls, and its holders leave it in this flush; a denial is shown
 * now, not when the successor's own admission finds it. Its end (`endOld`) goes on from here: it closes the
 * attempt and lets its admission's requests go (never here: a reference is not released inside a batch).
 */
function sealDraining(o: ObjectInternals, attempt: Attempt, denial: ChordError | undefined): void {
	attempt.seal(readmitted(o, denial));
	if (denial !== undefined) showDenied(o, denial);
	cut(o, attempt);
}

/**
 * A failed object follows its last attempt's admission (the factory of `attempt` broke, or it failed live): a
 * denial is shown at once, `failed { denied }` in place of its failure, with no value kept and its holders out of
 * presence, and the failed factory is not run for it; another allowed value retries the object, as a wake signal
 * does; a source that failed changes nothing.
 */
function followFailed(o: ObjectInternals, attempt: Attempt, verdict: Verdict): void {
	if (verdict.kind === "allow") {
		o.object.retry();
		return;
	}
	if (verdict.kind !== "deny") return;
	// Denied: no backoff, woken by the decision.
	o.host.backoff.delete(o.identity);
	showDenied(o, verdict.error);
	cut(o, attempt);
}

/** What a change of its admission rejects running calls with: `forbidden/revoked` for a denial, else `unavailable`. */
function readmitted(o: ObjectInternals, denial: ChordError | undefined): ChordError {
	if (denial !== undefined) return revoked(o.label, denial);
	return stackless({ code: "unavailable", message: `${o.label}: its admission changed` });
}

/**
 * The object shows `failed { denied }` with `denial` from now on, in place of what it shows while it activates or
 * of its failure, and presence lists its holders no more. Its caller tells the holders (`cut`).
 */
function showDenied(o: ObjectInternals, denial: ChordError): void {
	const shown: Failed = { kind: "failed", cause: { kind: "denied", error: denial }, retryAt: undefined };
	const { state } = o;
	if (state.kind === "activating") o.state = { kind: "activating", attempt: state.attempt, shown };
	else if (state.kind === "failed") o.state = { kind: "failed", failure: shown };
	else return;
	o.lastFailure = denial;
	disallowObject(o);
}

/**
 * Nothing of `attempt` is published from here on: the references that follow it leave it now, taking what the
 * object shows (their last values while it loads, none for a denial), and every holder is told.
 */
function cut(o: ObjectInternals, attempt: Attempt): void {
	const exposed = o.exposed === attempt;
	if (exposed) o.following = false;
	o.notify();
	if (exposed) o.exposed = undefined;
}

/**
 * Takes `fate` with its new served type (after the reload's commit) and, for a restart, its new factory's requests as
 * staging recorded them; returns the new attempt, whose first dependency check the reload's report waits for (a
 * retry's).
 */
export function reloadObject(o: ObjectInternals, fate: ReloadFate, requests: readonly Request[]): Attempt {
	reloadDemand(o);
	const attempt = fate === "restart" ? restart(o, requests) : retryReloaded(o);
	attempt.startedByReload();
	return attempt;
}

/**
 * A restart (decision "Reload restarts every affected object; old work finishes on old code"): its routines stop,
 * new calls wait at the gate, old work runs on the old attempt, and consumers whose version it binds see it live; its
 * contributions stay (until its seal with natives, F-b; until its successor is live without, F-c). It is sealed once
 * its successor's recorded requests are ready and its calls, routed old work included, drained, bounded by the
 * reload drain bound; then its natives close with reason `reload` and the successor, a new instance (D4), runs its
 * factory. Readiness and successor start once every fate of the reload started (`startSuccessor`).
 */
function restart(o: ObjectInternals, requests: readonly Request[]): Attempt {
	// A restart starts from a live object (`reloadFate`).
	const old = (o.state as Extract<ObjectState, { readonly kind: "live" }>).attempt;
	o.more().old = { kind: "old", attempt: old };
	old.beginDrain();
	old.stopRoutines();
	if (!old.opensNatives) o.more().kept = old;
	o.instance = uuidv7();
	const attempt = replace(o);
	const shows = (cause: FailureCause | undefined): void => readinessShown(o, attempt, cause);
	const readiness = new Readiness(o.host, o.caller(), requests, shows, o.context);
	o.more().readiness = readiness;
	const due = Date.now() + o.host.timeouts.reload;
	const ended = endOld(o, old, readiness, due);
	o.host.ending(o.identity, o.reported(ended));
	const ending = o.host.endingOf(o.identity);
	o.more().startSuccessor = () => startRestarted(o, attempt, old, readiness, ended, ending);
	return attempt;
}

/**
 * Ends a restart's old attempt: once its successor's requests are ready and its calls drained (routed old work joins
 * while the drain runs), by `due`; sealed (in-memory job runs end `aborted { reload }`), its references take their
 * last values once its admitted commits published (a store write is not a running call's promise), its natives
 * close with reason `reload`.
 */
async function endOld(o: ObjectInternals, old: Attempt, readiness: Readiness, due: number): Promise<CloseFailed[]> {
	await readiness.ready(due);
	await old.drainCalls(due);
	// With natives its contributions leave at the seal (F-b); without, they stay for its successor (F-c), unless a
	// failure dropped them already.
	if (old.opensNatives) o.withdraw(old);
	old.seal(reloadedError(o), "reload");
	releaseSuperseded(o);
	// Sealed, it is no longer the instance its holders bind (`instance`, `stateFor`): a hold waiting for a window
	// slot unbinds now, before an `ack` could bind it to nothing; bound holds and references follow it on until it
	// stopped changing.
	o.notify();
	await o.documents.settled();
	o.stopFollowing(old);
	const failures = await old.close(RELOAD);
	old.detach();
	return failures;
}

/** Starts a restart's readiness and its successor, once every fate of the reload started (its served types are new). */
export function startRestartedSuccessor(o: ObjectInternals): void {
	const start = o.extras?.startSuccessor;
	if (o.extras !== undefined) o.extras.startSuccessor = undefined;
	start?.();
}

/**
 * Binds the readiness, whose failures the successor shows until the old attempt ended (`readinessShown`). The
 * successor runs after `ending`; once the old attempt ended (`ended`) and the successor's own requests bound, the old
 * attempt's references and the readiness bindings are released (F-a: a dependency held only by them never ends; a
 * successor a later reload replaces never releases them early).
 */
function startRestarted(
	o: ObjectInternals,
	attempt: Attempt,
	old: Attempt,
	readiness: Readiness,
	ended: Promise<unknown>,
	ending: Promise<void> | undefined,
): void {
	o.more().showsReadiness = attempt;
	// Before the successor's own steps (`ending` settles after `ended`): its own checks show what it waits for then.
	void ended.then(() => {
		if (o.extras?.showsReadiness === attempt) o.extras.showsReadiness = undefined;
	});
	readiness.start();
	void runAttempt(o, attempt, ending);
	void Promise.all([ended, attempt.checked]).then(() => {
		old.releaseReferences();
		readiness.release();
		if (o.extras?.readiness === readiness) o.extras.readiness = undefined;
	});
}

/**
 * A restart's readiness found `cause` (a failed request), or none any more: while the old attempt has not ended, the
 * successor `attempt` shows it (new calls get the cause, consumers see the failure; old work still runs on the old
 * attempt), and shows `loading` again once the request recovered. Its kept contributions stay: only the successor's
 * own failure or park drops them (F-c).
 */
function readinessShown(o: ObjectInternals, attempt: Attempt, cause: FailureCause | undefined): void {
	const { state } = o;
	if (o.extras?.showsReadiness !== attempt || state.kind !== "activating" || state.attempt !== attempt) return;
	const shown: RefState = cause === undefined ? LOADING : { kind: "failed", cause, retryAt: undefined };
	if (sameState(state.shown, shown)) return;
	o.state = { kind: "activating", attempt, shown };
	if (cause !== undefined) o.lastFailure = cause.error;
	o.notify();
	o.host.reloadCycles.recheck();
}

/**
 * A reload retries an object that is not live (slice 7b §9, decision 1): a parked attempt is replaced in one
 * handover (it opened nothing: the new attempt's requests bind before the old ones are released, M§3.9); an attempt
 * in its own steps is sealed, its natives close with reason `reload`, and the new one activates after that teardown;
 * a failed or waiting one gets an attempt now, its backoff skipped.
 */
function retryReloaded(o: ObjectInternals): Attempt {
	const { state } = o;
	if (state.kind === "activating") {
		const { attempt: old } = state;
		const parked = old.isParked;
		// A parked attempt's successor waits for no teardown of it (its references are released after it bound).
		const ending = o.host.endingOf(o.identity);
		old.seal(reloadedError(o), "reload");
		const attempt = replace(o);
		if (parked) void runAttempt(o, attempt, ending);
		const after = parked ? attempt.checked : Promise.resolve();
		const closing = after
			.then(() => old.close(RELOAD))
			.then((failures) => {
				old.detach();
				old.releaseReferences();
				return failures;
			});
		o.host.ending(o.identity, o.reported(closing));
		if (!parked) void runAttempt(o, attempt, o.host.endingOf(o.identity));
		return attempt;
	}
	o.host.backoff.skip(o.identity);
	// Waiting or failed (`reloadFate`): an attempt starts.
	return o.object.attempt()!;
}

/** A new attempt replacing the current one, holders told; its caller starts it (`runAttempt`) after what it waits for. */
function replace(o: ObjectInternals): Attempt {
	const attempt = o.newAttempt();
	o.state = { kind: "activating", attempt, shown: LOADING };
	o.notify();
	return attempt;
}

/** The `released` error of an attempt a reload replaced. */
function reloadedError(o: ObjectInternals): ChordError {
	return stackless({ code: "released", reason: "ended", message: `${o.label}: replaced by a reload` });
}
