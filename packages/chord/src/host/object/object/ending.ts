// How an object ends (§3, §4, D8, R11, slice 7b §4): when it has nothing left to keep it (its last reference, its job
// runs, its `linger`), its seal (forgotten by the host, holders told, attempt sealed), its teardown in the background,
// and the three ways to end it: an end, the host closing, the removal of its type. Functions over the object's state
// (`ObjectInternals`).

import type { ChordError, FailureCause } from "../../../data/index.ts";
import { NO_ITEMS } from "../../../lists.ts";
import type { CloseFailed, NativeCloseReason } from "../native.ts";
import type { Removal } from "./holder.ts";
import { CLOSE, END, type Ending, NO_JOBS, type ObjectInternals, type Teardown } from "./internals.ts";

/**
 * A remote object or a local one with params ends once it has no references and no running or finishing job runs:
 * a live one once its type's `linger` passed without a new reference, any other at once.
 */
export function idle(o: ObjectInternals): void {
	const kind = o.state.kind;
	// A run waiting for a live attempt keeps its object only while one is live or activating.
	const running = o.runs > 0 && (kind === "live" || kind === "activating");
	const kept = o.holders.size > 0 || running || (o.served.kind === "local" && o.served.hostLifetime);
	if (kept || o.state.kind === "ended" || o.lingering !== undefined) return;
	if (o.state.kind !== "live" || o.served.linger === 0) {
		o.object.end();
		return;
	}
	// A new holder clears the timer (`hold`), so an expiry finds none.
	o.lingering = setTimeout(() => {
		o.stopLingering();
		o.object.end();
	}, o.served.linger);
	o.host.count("lingering", 1);
}

/**
 * Ends the object (once): sealed now, its holders and running calls told `error`, torn down in the background with
 * reason `end`, close failures reported.
 */
export function endObject(o: ObjectInternals, error: ChordError): void {
	const teardown = sealObject(o, { kind: "end", error });
	if (teardown.kind !== "none") o.host.ending(o.identity, o.reported(tearDown(o, teardown, END)));
}

/**
 * Ends the object for `host.close`: sealed now; returns its teardown (reason `close`), which the host runs once every
 * object is sealed, so no reference it releases starts an ending in the background.
 */
export function stopObject(o: ObjectInternals): () => Promise<CloseFailed[]> {
	const teardown = sealObject(o, { kind: "end", error: o.ended() });
	return () => tearDown(o, teardown, CLOSE);
}

/**
 * Ends the object because a reload removed its type (slice 7b §4): as `end` (natives close with reason `end`,
 * running calls' callers rejected `released`, handlers drained), but its holders' requests are not ended: they wait
 * unbound with `cause` (`not_served`), references with their last values, until the next object of its identity
 * binds them (`Removal`).
 */
export function removeObject(o: ObjectInternals, cause: FailureCause): void {
	const teardown = sealObject(o, { kind: "removed", error: o.ended(), cause });
	unbindObjectSets(o);
	if (teardown.kind !== "none") o.host.ending(o.identity, o.reported(tearDown(o, teardown, END)));
}

/** The column sets its tables exposed are served no more (slice 14 §5): reads over them fail `unavailable`. */
export function unbindObjectSets(o: ObjectInternals): void {
	const reads = o.host.store?.reads;
	if (reads === undefined) return;
	for (const set of reads.boundBy(o.object)) reads.unbind(set, o.object);
}

/**
 * Marks the object ended: forgotten by the host, waits rejected, references to it ended with `error` (and gone from
 * its type's presence), its job runs ended (signals fired, waiters rejected), its transactions refused, its attempt
 * sealed. Returns what is left to tear down; it releases nothing itself.
 */
function sealObject(o: ObjectInternals, ending: Ending): Teardown {
	const { error } = ending;
	const { state } = o;
	if (state.kind === "ended") return { kind: "none" };
	// A restart's teardown (its old attempt's end) finishes before this one (they share its documents).
	const previous = o.host.endingOf(o.identity);
	// Its ending rejects the callers of a restart's old attempt too, at once; that attempt's end closes it.
	o.extras?.old?.attempt.seal(error);
	o.dropKept();
	o.extras?.readiness?.release();
	if (o.extras !== undefined) o.extras.readiness = undefined;
	if (o.extras !== undefined) o.extras.showsReadiness = undefined;
	if (o.extras !== undefined) o.extras.startSuccessor = undefined;
	o.state = { kind: "ended", ended: { kind: "ended", error } };
	o.wakeGate();
	for (const records of o.extras?.jobs?.values() ?? NO_JOBS) records.end(error);
	const flush = o.extras?.flush;
	if (flush !== undefined) clearTimeout(flush.timer);
	if (o.extras !== undefined) o.extras.flush = undefined;
	o.documents.seal();
	o.stopLingering();
	o.extras?.wakes?.stop();
	o.host.forget(o.object);
	// An object of the start barrier's cohort that ends before its first outcome settles it as ended.
	o.settleFirstOutcome();
	// Sealed: its instance stops changing; its references take their last values from it.
	o.following = false;
	// Its attempt's contexts abort before its references end: a call's context links both, and a transaction its
	// end cancels then finds the attempt's end as what aborted it, not its caller's (ERNDL-1190). The seal below
	// finishes the attempt's end.
	if (state.kind === "activating" || state.kind === "live") state.attempt.abandon({ kind: "ended", error });
	const holders = o.holders.snapshot();
	o.holders.clear();
	o.host.unreferenced(o.object, holders, o.context);
	// Its type removed: its references wait with their last values, which they take from the instance shown (still
	// here); otherwise they end with it.
	const removal: Removal | undefined =
		ending.kind === "removed"
			? { cause: ending.cause, host: o.host, params: o.object.checkedParams, context: o.context }
			: undefined;
	for (const holder of holders) {
		if (removal === undefined) holder.end(error);
		else holder.removed(removal);
	}
	o.exposed = undefined;
	// A failed attempt is closed (or closing) since it failed.
	if (state.kind === "waiting" || state.kind === "failed") return { kind: "end", previous };
	if (state.kind === "live") o.withdraw(state.attempt);
	state.attempt.seal(error);
	return { kind: "close", attempt: state.attempt, previous };
}

/**
 * Once the previous teardowns finished (a failed attempt's closes may read the documents): drains and closes a
 * sealed attempt, then releases its references (after the closes, which may use them), then waits for an admitted
 * commit step to adopt and drops the documents and job runs. Resolves with the closes that threw.
 */
async function tearDown(o: ObjectInternals, teardown: Teardown, reason: NativeCloseReason): Promise<CloseFailed[]> {
	if (teardown.kind === "none") return [];
	await teardown.previous;
	const failures = teardown.kind === "close" ? await teardown.attempt.close(reason) : [];
	if (teardown.kind === "close") {
		teardown.attempt.detach();
		teardown.attempt.releaseReferences();
	}
	// Last, as its references: nothing of it is admitted any more.
	const admissions = o.admissions ?? NO_ITEMS;
	o.admissions = undefined;
	for (const attempt of admissions) attempt.releaseAdmission();
	await o.documents.settled();
	o.documents.end();
	o.host.store?.claims.release(o.object);
	for (const records of o.extras?.jobs?.values() ?? NO_JOBS) records.drop();
	if (o.extras !== undefined) o.extras.jobs = undefined;
	return failures;
}
