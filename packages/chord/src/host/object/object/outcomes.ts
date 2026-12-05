// What an object does with the outcome of its attempts (§6, slice 6a §1.4, slice 8, dependency model §3): starting one,
// the retries after a failure (backoff, `ref.retry()`, wake signals), what the object shows while its attempt is parked,
// an attempt going live (its contributions, its holders, its jobs) or failing, and a live object's failure. Functions
// over the object's state (`ObjectInternals`).

import type { FailureCause } from "../../../data/index.ts";
import { type Failed, LOADING, type RefState } from "../../reference/ref-state.ts";
import type { RetryWalk } from "../../reference/reference/target.ts";
import { uuidv7 } from "../../uuid.ts";
import type { Attempt } from "../attempt.ts";
import { type RetrySource, RetryWakes } from "../retry-on.ts";
import { idle } from "./ending.ts";
import { END, NO_CONTRIBUTIONS, type ObjectInternals, sameState } from "./internals.ts";
import { disallowObject, refusedBy, unbindUnfit, unfitReason } from "./serving.ts";

/**
 * Starts an attempt when waiting or failed and returns it; a trigger while an attempt runs (or once live) is ignored.
 * After a failure the holders are told: their references are loading again.
 */
export function startAttempt(o: ObjectInternals): Attempt | undefined {
	const { state } = o;
	if (state.kind !== "waiting" && state.kind !== "failed") return undefined;
	o.instance ??= uuidv7();
	const attempt = o.newAttempt();
	o.state = { kind: "activating", attempt, shown: LOADING };
	if (state.kind === "failed") o.notify();
	void runAttempt(o, attempt, o.host.endingOf(o.identity));
	return attempt;
}

/**
 * `ref.retry()` and a `retry` message, as a step of `walk` (handled once per walk: a diamond reaches it twice): an
 * attempt now when failed (a broken one too) or waiting, its backoff window skipped; passed on to the failed
 * dependencies while parked `failed { waiting }`; ignored otherwise (an attempt runs, or it is live).
 */
export function retryObject(o: ObjectInternals, walk: RetryWalk): void {
	if (walk.visited.has(o.object)) return;
	walk.visited.add(o.object);
	const { state } = o;
	if (state.kind === "activating") {
		if (state.shown.kind === "failed") state.attempt.retryDependencies(walk);
		return;
	}
	if (state.kind !== "waiting" && state.kind !== "failed") return;
	o.host.backoff.skip(o.identity);
	o.object.attempt();
}

/**
 * Follows `sources` as its wake signals instead of the last attempt's (`self.retryOn`, right after a factory
 * returned): a new value retries it while failed, as `ref.retry()` does; one while it activates retries it at once
 * if that attempt fails; one while live does nothing.
 */
export function followWakes(o: ObjectInternals, sources: readonly RetrySource[]): void {
	if (o.extras?.wakes === undefined && sources.length === 0) return;
	o.more().wakes ??= new RetryWakes();
	o.extras!.wakes!.replace(sources, () => wake(o));
}

/**
 * A wake signal's new value (inside its batch): retries a failed object (after the batch: a factory may not run in
 * one), remembered while it activates, ignored while live and when its own contributions' leaving made it.
 */
function wake(o: ObjectInternals): void {
	const { state } = o;
	// Called by its wakes only.
	const wakes = o.extras!.wakes!;
	if (state.kind === "activating") {
		// While parked its dependencies decide (dependency model §3.8).
		if (!state.attempt.isParked) wakes.during = state.attempt;
		return;
	}
	if (state.kind !== "failed" || wakes.leaving) return;
	queueMicrotask(() => o.object.retry());
}

/** Runs `attempt`'s activation once `ending` (its predecessors' teardowns, if any) finished; takes its outcome. */
export async function runAttempt(
	o: ObjectInternals,
	attempt: Attempt,
	ending: Promise<void> | undefined,
): Promise<void> {
	const outcome = await attempt.activate(ending);
	o.trigger = attempt.activationSpan ?? o.trigger;
	// The object may have ended after the activation's last step.
	if (o.state.kind !== "activating" || o.state.attempt !== attempt) {
		attempt.activated({ kind: "ended" });
		return;
	}
	switch (outcome.kind) {
		case "live":
			wentLive(o, attempt);
			attempt.activated(outcome);
			return;
		case "failed":
			failedAttempt(o, attempt, outcome.cause);
			attempt.activated({ ...outcome, retryAt: o.host.backoff.until(o.identity) });
			return;
		case "ended":
			attempt.activated(outcome);
	}
}

function wentLive(o: ObjectInternals, attempt: Attempt): void {
	if (o.extras?.wakes !== undefined) o.extras.wakes.during = undefined;
	// Before the new instance is shown: holders of a version its provider does not bind leave with their last values,
	// which their references take from the instance shown so far.
	const unbound = unbindUnfit(o, (holder) => unfitReason(o, holder));
	o.state = { kind: "live", attempt };
	o.granted = attempt.granted;
	o.exposed = attempt;
	o.following = true;
	if (!o.allowed) {
		// An admitted object's first allow, or its first since a denial: presence lists its holders from now on (§19).
		o.allowed = true;
		o.holders.forEach((holder) => {
			o.host.referenced(o.object, holder, o.context);
		});
	}
	const { contributions } = attempt;
	// A restart's kept contributions leave in the batch the new ones enter (F-c), so no reader sees a gap.
	const leaving = o.extras?.kept?.contributions ?? NO_CONTRIBUTIONS;
	if (o.extras !== undefined) o.extras.kept = undefined;
	// In the registries' tables before anyone sees it live (a getter released now reads them recomposed).
	if (contributions.length > 0 || leaving.length > 0) {
		o.host.batch.within(() => {
			for (const contribution of leaving) contribution.record.remove(contribution);
			for (const contribution of contributions) contribution.record.add(contribution);
		}, o.context);
		// Contributions entering a registry nobody serves are reported as at a publication.
		for (const contribution of contributions) contribution.record.reportUndeclared();
	}
	o.lastFailure = undefined;
	o.host.wentLive(o.object);
	// Its references move to the new instance (one frame each); holds get a fresh `bound`.
	o.notify();
	o.settleFirstOutcome();
	attempt.live();
	takeJobs(o, attempt);
	// Its last holders may have left for their version: it ends as at their release.
	if (unbound) idle(o);
}

/**
 * After `attempt` went live: the jobs it does not declare block their runs (slice 7b §8); after a reload, the blocked
 * runs of the jobs it declares are retried.
 */
function takeJobs(o: ObjectInternals, attempt: Attempt): void {
	const jobs = o.extras?.jobs;
	if (jobs === undefined || jobs.size === 0) return;
	const reloaded = attempt.reloadStarted;
	for (const [name, records] of jobs) {
		if (!attempt.declaresJob(name)) records.undeclare();
		else if (reloaded) void records.retryBlocked(o.context);
	}
}

/**
 * Records a failed attempt: reported, torn down in the background (reason `end`), its references released once its
 * natives closed, its holders told. Transient: a backoff window, whose end is the failure's `retryAt`; broken: no
 * automatic retry.
 */
function failedAttempt(o: ObjectInternals, attempt: Attempt, cause: FailureCause): void {
	o.dropKept();
	const wokenBy = o.extras?.wakes?.during === attempt;
	if (o.extras?.wakes !== undefined) o.extras.wakes.during = undefined;
	if (cause.kind === "transient") o.host.backoff.failed(o.identity);
	else o.host.backoff.delete(o.identity);
	const failure: Failed = { kind: "failed", cause, retryAt: o.host.backoff.until(o.identity) };
	o.state = { kind: "failed", failure };
	o.lastFailure = cause.error;
	attempt.seal(o.ended());
	const closing = attempt.close(END).then((failures) => {
		attempt.detach();
		// Released once its natives closed (a close may use them, §6, §13).
		attempt.releaseReferences();
		return failures;
	});
	o.host.ending(o.identity, o.reported(closing));
	o.host.report({ kind: "activation_failed", object: o.label, failure: cause });
	// A holder of a version its provider refuses a member waits for a publication, as a fresh hold does (`hold`); one
	// of a version it no longer binds sees the failure, as on main.
	unbindUnfit(o, (holder) => refusedBy(o, holder));
	o.notify();
	o.settleFirstOutcome();
	// Job runs kept it while it activated; failed, they keep it no longer.
	idle(o);
	// A wake signal arrived while it activated: it retries it now.
	if (wokenBy) o.object.retry();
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
export function failLiveAttempt(o: ObjectInternals, attempt: Attempt, cause: FailureCause): void {
	const { state } = o;
	if (state.kind !== "live" || state.attempt !== attempt) return;
	const { error } = cause;
	if (cause.kind === "transient") o.host.backoff.failed(o.identity);
	else o.host.backoff.delete(o.identity);
	const failure: Failed = { kind: "failed", cause, retryAt: o.host.backoff.until(o.identity) };
	o.state = { kind: "failed", failure };
	o.lastFailure = error;
	o.withdraw(attempt);
	attempt.seal(error);
	// Its references follow every member on until the commits admitted before the seal adopted and published once
	// (frames included), then stop. A retry's factory and hydration wait for both (its ending), so no old commit
	// lands in a new attempt.
	const frozen = o.documents.settled().then(() => o.stopFollowing(attempt));
	const closing = Promise.all([attempt.close(END), frozen]).then(([failures]) => {
		attempt.detach();
		attempt.releaseReferences();
		return failures;
	});
	o.host.ending(o.identity, o.reported(closing));
	o.host.report({ kind: "object_failed", object: o.label, failure: cause });
	o.notify();
	idle(o);
}

/**
 * Its attempt `attempt` is parked showing `shown` (`loading` or `failed { waiting }`): holders are told when that
 * changed (a cause compared by value). `firstPass`: no blocker here is still without its first outcome, so this
 * object has its first outcome now.
 */
export function parkedAttempt(o: ObjectInternals, attempt: Attempt, shown: RefState, firstPass: boolean): void {
	const { state } = o;
	if (state.kind !== "activating" || state.attempt !== attempt) return;
	if (!sameState(state.shown, shown)) {
		o.state = { kind: "activating", attempt, shown };
		if (shown.kind === "failed") {
			o.lastFailure = shown.cause.error;
			// A restart's successor parked on a failure: the old attempt's kept contributions leave (F-c).
			o.dropKept();
			if (shown.cause.kind === "denied") disallowObject(o);
		}
		o.notify();
	}
	if (firstPass) o.settleFirstOutcome();
	// A park may close a cycle with a wait of old work (rule 6).
	o.host.reloadCycles.recheck();
}

/** Its attempt `attempt` left parking for its own steps: it shows `loading` until its outcome. */
export function unparkedAttempt(o: ObjectInternals, attempt: Attempt): void {
	const { state } = o;
	if (state.kind !== "activating" || state.attempt !== attempt) return;
	if (!sameState(state.shown, LOADING)) parkedAttempt(o, attempt, LOADING, false);
}
