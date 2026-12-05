// Parking and activation spans for an attempt (dependency model §3, slice 14 §3.2, ERNDL-1242): waits on dependencies,
// pinned keys, admissions, named query readers, followed members and holder demand; records `chord.activate` and
// `chord.park.duration`. Functions over the attempt's state (`AttemptState`).

import type { TelemetryContext } from "@nycode/telemetry";
import { awaitWithContext, withTelemetry } from "../../../context/index.ts";
import { currentVersion } from "../../../contracts/internal.ts";
import type { FailureCause } from "../../../data/index.ts";
import { NO_ITEMS } from "../../../lists.ts";
import { type Dependent, type DeriveSource, Source } from "../../../state/internal.ts";
import { capped, MAX_MESSAGE, OpenSpan, spanFailed, untraced } from "../../../telemetry.ts";
import { attemptNodes, checkListRule, followedReads, getsFollowed } from "../../demand/member-reads.ts";
import type { Reader } from "../../queries/query-reader.ts";
import { openReaders } from "../../queries/read-declarations.ts";
import type { RefState } from "../../reference/ref-state.ts";
import type { RetryWalk } from "../../reference/reference/target.ts";
import type { Binding } from "../../reference/reference.ts";
import type { Deadline } from "../deadline.ts";
import { checkDependencies, type Dependency, ParkedLong, type Parking, parkedCause, pinKeys } from "../dependencies.ts";
import { type Activated, type AttemptState, type DemandWait, DROPPED, type NotLive, RECHECK } from "./state.ts";

/** A parked attempt whose check found nothing to wait for: the shared answer. */
export const READY: Parking = { kind: "ready" };

/**
 * Starts an activation span on the host's adapter linked to `link` (none when it records nothing); the activation's
 * steps (its natives' opens, its references' holds) run under it.
 */
export function startActivation(s: AttemptState, link: TelemetryContext): void {
	const { host, served, label } = s.object;
	if (untraced(host.telemetry)) return;
	const attributes = {
		"chord.host": host.spanHost,
		type: served.contract.name,
		object: capped(label),
		attempt: s.trace.attempt,
	};
	const activation = new OpenSpan(host.telemetry, "chord.activate", attributes);
	if (!untraced(link)) activation.span.addLink({ context: link });
	s.activation = activation;
	s.opening = withTelemetry(activation.span, s.opening);
}

/**
 * Its activation's outcome, as its object took it: its span ends with it (a failure's error and a transient one's
 * backoff an event). An attempt still parked (its span ended `parked`) that fails or ends there records it in a short
 * span linked to the parked one, as its resumed steps would run in one (review L4).
 */
export function endActivation(s: AttemptState, outcome: Activated): void {
	const current = s.activation;
	if (current === undefined) return;
	if (current.ended) {
		if (outcome.kind === "live") return;
		startActivation(s, current.span);
	}
	// Set above, or by an earlier activation of this recording host (`current` exists only when it records).
	const activation = s.activation!;
	const { span } = activation;
	if (outcome.kind === "failed") {
		spanFailed(span, "activation_failed", outcome.cause.error);
		if (outcome.retryAt !== undefined)
			span.addEvent("chord.retry", { backoff: Math.max(0, outcome.retryAt - Date.now()) });
	}
	span.setAttributes({ outcome: outcome.kind });
	activation.end();
}

/** It parked showing `shown`: its activation span ends `parked` with the cause as an event. */
function parkedOn(s: AttemptState, shown: RefState): void {
	s.parkedAt ??= performance.now();
	const activation = s.activation;
	if (activation === undefined || activation.ended) return;
	const cause = shown.kind === "failed" ? shown.cause.error.message.slice(0, MAX_MESSAGE) : "loading";
	activation.span.addEvent("chord.park", { cause });
	activation.span.setAttributes({ outcome: "parked" });
	activation.end();
}

/** It leaves its parking (its dependencies live, or abandoned): its park's duration is recorded. */
function parkEnded(s: AttemptState): void {
	if (s.parkedAt === undefined) return;
	s.object.host.metrics.histogram("chord.park.duration").record(performance.now() - s.parkedAt);
	s.parkedAt = undefined;
}

/** Its dependencies are live after it parked: its own steps run in a new activation span, linked to the parked one. */
function unparked(s: AttemptState): void {
	parkEnded(s);
	const parked = s.activation;
	if (parked?.ended) startActivation(s, parked.span);
}

/**
 * Parks until `step` finds nothing to wait for (dependency model §3), with no timer: the deadline paused,
 * `parked_long`'s report the only clock. `step` runs at every change of what the attempt waits on (after its batch):
 * its `dependencies`, a pinned key, its admission; what it finds is shown on its object. Resolves `undefined` once
 * the attempt may go on, else with how it ends: abandoned, or broken (a cycle, an ended dependency).
 */
export async function park(
	s: AttemptState,
	dependencies: readonly Dependency[],
	step: (long: ParkedLong) => Promise<Parking>,
	deadline: Deadline,
): Promise<NotLive | undefined> {
	const { object } = s;
	deadline.pause();
	s.parked = dependencies;
	object.waitsFor(dependencies);
	// Waiters on a registry are woken when its value turns usable or its failure changes.
	const waits: (() => void)[] = [];
	for (const each of dependencies) if (each.kind === "registry") waits.push(each.value.wait(s.attempt));
	const long = new ParkedLong(object);
	try {
		for (;;) {
			s.moved = false;
			const parking = await step(long);
			if (s.abandoned !== undefined) return s.abandoned;
			if (parking.kind === "broken") return { kind: "failed", cause: { kind: "broken", error: parking.error } };
			// Changed while it checked (its keys loaded, its admission settled): checked again.
			if (parking.kind === "ready" && !s.moved) {
				// Its own steps follow: `loading` until its outcome (a failure shows as the failure, not this).
				object.unparked(s.attempt);
				unparked(s);
				return undefined;
			}
			if (parking.kind === "parked") {
				object.parked(s.attempt, parking.shown, parking.firstPass);
				if (parking.cause !== undefined) s.settleCheck(parking.cause);
				parkedOn(s, parking.shown);
			}
			// `nextChange` resolves `false` only once the attempt was abandoned.
			if (!(await nextChange(s))) return s.abandoned!;
		}
	} finally {
		parkEnded(s);
		long.stop();
		for (const release of waits) release();
		s.parked = undefined;
		object.waitsFor(NO_ITEMS);
		deadline.resume();
	}
}

/**
 * Waits for the next change of a dependency (at once when one came during the check); `false` when the attempt was
 * abandoned meanwhile (its end, the only thing that stops the wait).
 */
async function nextChange(s: AttemptState): Promise<boolean> {
	if (s.moved) return true;
	s.changed = Promise.withResolvers();
	try {
		await awaitWithContext(s.changed.promise, s.opening);
		return true;
	} catch {
		return false;
	} finally {
		s.changed = undefined;
	}
}

/**
 * One check of its factory's dependencies while it parks on them: once all are live, the keys the factory pinned on
 * them are loaded (a failed load parks it `waiting` until the next change or a retry).
 */
export async function checkParkedDependencies(
	s: AttemptState,
	dependencies: readonly Dependency[],
	long: ParkedLong,
): Promise<Parking> {
	const check = checkDependencies(dependencies);
	if (check.kind !== "parked") s.settleCheck(undefined);
	if (check.kind === "broken") return check;
	if (check.kind === "parked") {
		long.blockedBy(check.blocker);
		return { kind: "parked", shown: check.shown, firstPass: check.firstPass, cause: parkedCause(check) };
	}
	const pinned = await pinKeys(bindings(s), long, s.opening);
	return pinned === undefined ? READY : { kind: "parked", shown: pinned, firstPass: true, cause: undefined };
}

/** The references its factory declared. */
function bindings(s: AttemptState): Binding[] {
	return s.references.map(({ binding }) => binding);
}

/** Whether its factory pinned keys on its dependencies' keyed members (`at(key)`), which load while it is parked. */
export function pinsKeys(s: AttemptState): boolean {
	for (const { binding } of s.references) if (binding.pinsKeys) return true;
	return false;
}

/** Whether its version has followed members (ERNDL-1242). */
export function followsMembers(s: AttemptState): boolean {
	return currentVersion(s.object.served.contract).followed.size > 0;
}

/**
 * Its own steps before the natives in a version with followed members (ERNDL-1242): its own queries something follows
 * now load (a load its holders let go of meanwhile is not waited for; one still wanted that fails breaks the
 * attempt), the readers something follows now are waited for while something still does, then both are armed: from
 * then on each reads only while something follows it.
 */
export async function followedSteps(s: AttemptState, deadline: Deadline): Promise<NotLive | undefined> {
	for (const query of s.queries) {
		if (query.live.followers === 0) continue;
		const loading = query.load(s.opening);
		try {
			for (;;) {
				const loaded = await whileDemanded(s, loading, demandWait(s));
				if (loaded !== DROPPED) break;
				if (query.live.followers > 0) continue;
				// Let go of: a failure it still meets is reported (nobody awaits it to report it).
				query.abandon(loading);
				break;
			}
		} catch (error) {
			return s.broken(error);
		}
	}
	for (const query of s.queries) query.arm(s.opening);
	if (s.readers.length === 0) return undefined;
	const wanted = wantedReaders(s);
	if (wanted.length > 0) {
		const reading = await awaitReaders(s, wanted, "followed", deadline);
		if (reading !== undefined) return reading;
	}
	for (const reader of s.readers) reader.arm(s.opening);
	return undefined;
}

/**
 * The member check's walks (ERNDL-1242), each only where it can find something: the list rule when the attempt
 * declared a list or got a reference to a contract with followed members (decision 138: a plain member reaches
 * neither); with followed members of its own, what it follows for its life (`followMembers`). The graph's nodes are
 * built once for both.
 */
export function checkMembers(
	s: AttemptState,
	state: ReadonlyMap<string, DeriveSource>,
	followed: ReadonlySet<string>,
): void {
	const listRule = s.extras?.listed !== undefined || getsFollowed(s.references);
	if (!listRule && followed.size === 0) return;
	const nodes = attemptNodes(s.readers);
	if (listRule) checkListRule(state, followed, nodes);
	if (followed.size > 0) followMembers(s, followed, followedReads(state, followed, nodes));
}

/**
 * A version with followed members (ERNDL-1242): the object follows its plain state members for the attempt's life,
 * and every reader but the ones only followed members read (`followedReads`): what they read runs as long as the
 * object lives, as before followed members (a reader only a method reads too). A followed member is followed by its
 * holders, and by this attempt for as long as its object's holders demand it (`demandMember`).
 */
function followMembers(s: AttemptState, followed: ReadonlySet<string>, followedReach: ReadonlySet<unknown>): void {
	const follows: Source[] = [];
	for (const { source } of s.readers) if (!followedReach.has(source)) follows.push(source);
	for (const { live } of s.queries) if (!followedReach.has(live)) follows.push(live);
	for (const [member, source] of s.members!.state) {
		if (source instanceof Source && !followed.has(member)) follows.push(source);
	}
	for (const source of follows) source.follow();
	s.more().lifeFollows = follows;
	const demand = s.object.memberDemand;
	if (demand !== undefined) for (const member of demand.members) demandMember(s, member, true);
}

/**
 * Its object's holders demand followed member `member` now (`followed`), or no longer: it follows the member's
 * source meanwhile (a restart's successor opens what its holders read before they move to it). One that lets go
 * while it activates checks its readers again: one nothing follows any more is not waited for.
 */
export function demandMember(s: AttemptState, member: string, followed: boolean): void {
	const source = s.members?.state.get(member);
	// Before its member check (it asks its object's demand there), or a member its version has plain or lacks.
	if (!(source instanceof Source) || !currentVersion(s.object.served.contract).followed.has(member)) return;
	const extras = s.more();
	if (followed) {
		if (extras.demanded?.has(member) === true) return;
		extras.demanded ??= new Map();
		extras.demanded.set(member, source);
		source.follow();
	} else if (extras.demanded?.delete(member) === true) {
		source.unfollow();
		if (s.isLive) return;
		s.dependencyMoved();
		const wait = extras.demandWait;
		if (wait === undefined) return;
		// Decided here, not when the drop reaches the wait's await a few microtasks later: a read resolving in between
		// would let a reader check open the next reader.
		wait.current = false;
		wait.dropped.resolve(DROPPED);
	}
}

/** At its end it lets go of what it followed (a document outlives the attempt). */
export function unfollowMembers(s: AttemptState): void {
	const extras = s.extras;
	// Only an attempt of a version with followed members follows anything.
	if (extras === undefined) return;
	const { lifeFollows, demanded } = extras;
	extras.lifeFollows = undefined;
	extras.demanded = undefined;
	if (lifeFollows !== undefined) for (const source of lifeFollows) source.unfollow();
	if (demanded !== undefined) for (const source of demanded.values()) source.unfollow();
}

/**
 * Its readers something follows now (its plain members, through their derives), in declaration order; each follows
 * its arguments' source at once, so a reader declared before it that its arguments read is wanted too (asked last to
 * first). The others open when something follows them, after activation.
 */
function wantedReaders(s: AttemptState): readonly Reader[] {
	const wanted: Reader[] = [];
	for (let at = s.readers.length - 1; at >= 0; at--) {
		const reader = s.readers[at]!;
		if (reader.wanted(s.opening)) wanted.push(reader);
	}
	return wanted.reverse();
}

/**
 * Opens `readers` (named queries something follows now; in `step` "followed", a version with followed members, at
 * each check those something still follows) and waits until each has a value (slice 14 §3.2), after its
 * derives are attached (the ones computing arguments are computed here) and before the others are computed (they
 * may read a live query). A reader that cannot read yet, or whose first run failed, parks the attempt on it
 * (`loading`, or `failed { waiting }`): its next adoption or a move of what it reads checks again. Arguments its
 * provider refuses and a builder that throws fail the attempt `broken`. Resolves `undefined` once all have values,
 * else with how the attempt ends.
 */
export async function awaitReaders(
	s: AttemptState,
	readers: readonly Reader[],
	step: "every" | "followed",
	deadline: Deadline,
): Promise<NotLive | undefined> {
	const label = `${s.object.label}: a live query`;
	// Follows a reader this attempt is parked on: its next adoption (a good run heals it) checks again.
	const wake: Dependent = { invalidate: () => s.dependencyMoved(), sourceRetired: () => {} };
	const open =
		step === "every"
			? (long: ParkedLong) => openReaders(readers, wake, long, label, s.opening)
			: (long: ParkedLong) => openFollowedReaders(s, readers, wake, long, label);
	try {
		return await park(s, NO_ITEMS, open, deadline);
	} finally {
		for (const reader of readers) reader.source.dependents.delete(wake);
	}
}

/**
 * One check of the readers something followed when its reader step began (a version with followed members): those
 * something still follows are opened; a read its holders let go of meanwhile is not waited for (the check ends, and
 * the next leaves that reader out).
 */
async function openFollowedReaders(
	s: AttemptState,
	readers: readonly Reader[],
	wake: Dependent,
	long: ParkedLong,
	label: string,
): Promise<Parking> {
	// Last to first: a reader its holders let go of lets go of its arguments too, so an earlier reader that only
	// those arguments read is let go of in the same pass (a chain is released whole, never waited on).
	for (let at = readers.length - 1; at >= 0; at--) {
		const reader = readers[at]!;
		if (reader.source.followers === 0) reader.pause();
	}
	// Given up on at a drop, at once (`demandMember`): it then opens no further reader and installs no wake (the next
	// check decides who is still wanted).
	const wait = demandWait(s);
	const opening = openReaders(
		readers.filter((reader) => reader.source.followers > 0),
		wake,
		long,
		label,
		s.opening,
		() => wait.current,
	);
	const opened = await whileDemanded(s, opening, wait);
	return opened === DROPPED ? RECHECK : opened;
}

/** A wait its object's holders can end, from now until `whileDemanded` over it settles. */
function demandWait(s: AttemptState): DemandWait {
	const wait: DemandWait = { dropped: Promise.withResolvers(), current: true };
	s.more().demandWait = wait;
	return wait;
}

/**
 * `work` (a reader step's check, an own query's first load), until it settles or its object's holders let go of a
 * member this attempt follows for them (`demandMember` ends `wait`), whichever comes first: `DROPPED` then, `work`
 * left to settle into nothing (its own rejection observed here, never unhandled). A rejection of `work` before that
 * throws.
 */
async function whileDemanded<T>(s: AttemptState, work: Promise<T>, wait: DemandWait): Promise<T | typeof DROPPED> {
	const settled = work.then(
		(value) => ({ kind: "value", value }) as const,
		(error: unknown) => ({ kind: "error", error }) as const,
	);
	try {
		const outcome = await Promise.race([settled, wait.dropped.promise]);
		if (outcome === DROPPED) return DROPPED;
		if (outcome.kind === "error") throw outcome.error;
		return outcome.value;
	} finally {
		s.extras!.demandWait = undefined;
	}
}

/**
 * `ref.retry()` on its parked object (`failed { waiting }`): passed on to every failed dependency (a broken or
 * transient one retries, a parked one passes it on, a request waiting in an index is left alone), as a step of
 * `walk`; then it checks again (a key that failed to load is loaded again).
 */
export function retryParkedDependencies(s: AttemptState, walk: RetryWalk): void {
	for (const dependency of s.parked ?? NO_ITEMS) {
		if (dependency.kind === "reference" && dependency.binding.refState.kind === "failed") {
			dependency.binding.retry(walk);
		}
	}
	s.dependencyMoved();
}

/**
 * Its first dependency check: why it parked (`parkedCause`), `undefined` when it went on (its dependencies live) or
 * its activation ended before (its predecessor's references are released once it is done).
 */
export function firstCheck(s: AttemptState): Promise<FailureCause | undefined> {
	const check = s.check;
	if (check?.done === true) return Promise.resolve(check.cause);
	if (check !== undefined) return check.waiting.promise;
	const waiting = Promise.withResolvers<FailureCause | undefined>();
	s.check = { done: false, waiting };
	return waiting.promise;
}
