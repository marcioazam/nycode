// What a live attempt answers (§4, §13, Q10): a method call under its seal fence and the drain, and the members of its
// implementation (state, keyed, queries, cached, ordered, events) as a consumer of any version of its type reads them,
// through the mappings it makes per version. Functions over the attempt's state (`AttemptState`); the attempt's object
// checked the members (`Attempt.activate`) before it serves any of them.

import type { TelemetryContext } from "@nycode/telemetry";
import { awaitWithContext, type Context, withTelemetry } from "../../../context/index.ts";
import { grantedAt, versionAt } from "../../../contracts/internal.ts";
import type { ChordError } from "../../../data/index.ts";
import { checkArgs, invalid, type Value } from "../../../data/internal.ts";
import type { KeyedSlot } from "../../../documents/internal.ts";
import type { JsonValue } from "../../../json.ts";
import type { DeriveSource } from "../../../state/internal.ts";
import { capped, OpenSpan, untraced } from "../../../telemetry.ts";
import type { ResolvedCached } from "../../cached/cached-member.ts";
import { CallContext, type Caller, withLinkedAbortSignal } from "../../call-context/ctx.ts";
import { AdaptedMembers } from "../../members/adapted.ts";
import type { EventNode } from "../../members/events.ts";
import { lacking, type Method } from "../../members/members.ts";
import type { ResolvedOrdered } from "../../ordered/ordered-member.ts";
import type { ResolvedQuery } from "../../queries/named-query.ts";
import type { PinnedKey } from "./self.ts";
import type { AttemptState } from "./state.ts";

/**
 * Calls a method for `caller`, bound at `version`: a method it lacks fails first, `forbidden` for a grantable one
 * not granted, `invalid/member` for any other (for an older version after its table's checks), then the arguments
 * are checked against that version (L1) and, for an older one (Q10), mapped forwards, the handler's result mapped
 * back, or the provider's replacement of a removed method run instead; a refused method fails `contract_mismatch`.
 * The handler runs under a ctx aborted by the caller and by this attempt's end, admitted to the drain before it runs.
 * Either rejects the caller at once; the handler runs on, its transactions refused, and the drain waits for it. Its
 * `ctx.get` references are released when it settles. Measured choices (fix round 2): one body for every version (with
 * the shared part in a helper function, a call over a link was about 10% slower in the links benchmark), and no
 * `async` (a check's throw is returned as a rejection; as an async function a local call allocated about 250 B more).
 */
export function callMethod(
	s: AttemptState,
	method: string,
	args: unknown,
	context: Context,
	caller: Caller,
	version: number,
	parent: TelemetryContext,
): Promise<unknown> {
	let checked: ReturnType<typeof checkArgs>;
	let handler: Method | undefined;
	try {
		context.abortSignal?.throwIfAborted();
		// Its own served type: an old attempt answers old work by the contract it was made with.
		const served = s.served;
		const own = s.members!.methods.get(method);
		// A method its caller's version marks grantable and it was not granted is refused before any mapping or
		// replacement runs, also one removed since.
		const at = own === undefined ? versionAt(served.contract, version) : undefined;
		const refused = at?.grantable.has(method)
			? !grantedAt(served.contract, version, s.granted).has(method)
			: version === served.contract.version;
		if (at !== undefined && refused) throw lacking(s.object.label, served.contract, method, "method", at);
		checked = checkArgs(served.provider, method, args, version, context);
		const call = checked.kind === "call" ? checked.call : undefined;
		// The provider's own code over this attempt's members (kept since its provider replaces a method): calls
		// through them run directly, with no admission, argument check or count.
		handler = call !== undefined ? (callArgs, ctx) => call(callArgs as Value, ctx, s.extras!.current) : own;
		if (handler === undefined) throw lacking(s.object.label, served.contract, method, "method");
	} catch (error) {
		return Promise.reject(error);
	}
	const { host, served } = s.object;
	const linked = withLinkedAbortSignal(s.abort.signal, context);
	const callContext = linked.context;
	// A local object's handlers act as the host, its principal and its incarnation (§4); a remote one's as their
	// caller. The caller stays the reference's (presence, §19).
	const acting = served.kind === "remote" ? caller : { principal: host.principal, incarnation: host.incarnation };
	// Its span only when something records (§30: nothing else is made per call).
	const span = !served.traced || untraced(parent) ? undefined : methodSpan(s, parent, method, acting, context);
	const ctx = new CallContext(
		span === undefined ? callContext : withTelemetry(span.span, callContext),
		acting,
		host,
		s.attempt,
	);
	// Admitted to the drain before the handler runs: the handler may end its own object before it returns.
	const running = Promise.withResolvers<unknown>();
	host.count("calls", 1);
	host.metrics.upDownCounter("chord.calls.in_flight").add(1);
	s.running ??= new Map();
	s.admit(s.running, running.promise, () => {
		host.count("calls", -1);
		host.metrics.upDownCounter("chord.calls.in_flight").add(-1);
		linked.release();
		ctx.settle();
	});
	span?.endWhen(running.promise, "method_failed", callContext.abortSignal);
	// Plugin code, not type-checked: a synchronous throw or a plain value becomes the promise. Constants: the closure
	// captures them, not the `let`s above.
	const run = handler;
	const runArgs = checked.args;
	(async () => run(runArgs, ctx))().then(running.resolve, running.reject);
	const settled = awaitWithContext(running.promise, callContext);
	if (checked.kind === "call" || checked.result === undefined) return settled;
	// The handler's result is the current version's: its mapping back is the provider's (results are not validated).
	const back = checked.result;
	return settled.then((result) => back(result as Value));
}

/** The `chord.method` span of a call of `method` acting as `acting`, under `parent`. */
function methodSpan(
	s: AttemptState,
	parent: TelemetryContext,
	method: string,
	acting: Caller,
	context: Context,
): OpenSpan<"chord.method"> {
	const { host, served, label } = s.object;
	return new OpenSpan(parent, "chord.method", {
		"chord.host": host.spanHost,
		type: served.contract.name,
		member: method,
		object: capped(label),
		"principal.kind": capped(acting.principal?.kind ?? "none"),
		...host.principalAttributes(acting.principal, context),
	});
}

/**
 * The keyed member `member`'s ultimate slot (slice 6a §12, rule 22: through re-exposures); an unknown one fails
 * `invalid/member`.
 */
export function keyedSlotOf(s: AttemptState, member: string): KeyedSlot {
	const keyed = s.members!.keyed.get(member);
	if (keyed === undefined) throw invalid("member", `${s.object.label} has no keyed member "${member}"`);
	return keyed.kind === "own" ? keyed.slot : keyed.binding.keyedSlot(keyed.member);
}

/**
 * Where the named query `name` of its `queries` member `member` stands: its own declaration, or through a re-exposed
 * member what its reference resolves (through every facade, as `keyedSlotOf`); an unknown one fails `invalid/member`.
 */
export function resolveQueryOf(s: AttemptState, member: string, name: string): ResolvedQuery {
	const queries = s.members!.queries.get(member);
	if (queries?.kind === "reexposed") return queries.binding.resolveQuery(queries.member, name);
	const query = queries?.queries.get(name);
	if (query === undefined) {
		return { kind: "failed", error: invalid("member", `${s.object.label} has no query "${member}.${name}"`) };
	}
	return query.resolve();
}

/** Where its `cached` member `member` stands (ERNDL-1354): its own caches; an unknown one fails `invalid/member`. */
export function resolveCachedOf(s: AttemptState, member: string): ResolvedCached {
	const caches = s.members!.cached.get(member);
	if (caches === undefined) {
		return { kind: "failed", error: invalid("member", `${s.object.label} has no cached member "${member}"`) };
	}
	return { kind: "caches", caches };
}

/** Where its ordered member `member` stands (ERNDL-1317): its own source; an unknown one fails `invalid/member`. */
export function resolveOrderedOf(s: AttemptState, member: string): ResolvedOrdered {
	const source = s.members!.ordered.get(member);
	if (source === undefined) {
		return { kind: "failed", error: invalid("member", `${s.object.label} has no ordered member "${member}"`) };
	}
	return { kind: "source", source };
}

/** The state member `member`, as Chord follows it; one it lacks fails (`forbidden` when not granted). */
export function stateMemberOf(s: AttemptState, member: string): DeriveSource {
	const source = s.members!.state.get(member);
	if (source === undefined) throw lacking(s.object.label, s.served.contract, member, "state member");
	return source;
}

/**
 * State member `member` as a consumer of `version` follows it: its own member at its version, else its shared mapping
 * for that version (`AdaptedMembers`); `invalid/member` for one it lacks, `contract_mismatch` for a version or
 * member its provider refuses.
 */
export function memberAtVersion(s: AttemptState, member: string, version: number): DeriveSource {
	if (version === s.served.contract.version) return stateMemberOf(s, member);
	return adaptedAt(s, version).member(member);
}

/** How a consumer of `version` reads keyed member `member`'s documents: mapped when older (`undefined`: as they are). */
export function keyMappingAt(
	s: AttemptState,
	member: string,
	version: number,
): ((current: JsonValue) => JsonValue) | undefined {
	if (version === s.served.contract.version) return undefined;
	return adaptedAt(s, version).keyed(member);
}

/**
 * Pins `key` of keyed member `member` on this instance, loaded (its own slot's document, or the re-exposed reference's
 * key), as a consumer of `version` reads it (mapped when older); `release` lets it go.
 */
export async function pinMemberKey(
	s: AttemptState,
	member: string,
	key: string,
	version: number,
	context: Context,
): Promise<PinnedKey> {
	const keyed = s.members!.keyed.get(member);
	if (keyed === undefined) throw invalid("member", `${s.object.label} has no keyed member "${member}"`);
	const raw =
		keyed.kind === "own"
			? await pinned(keyed.slot, key, context)
			: await keyed.binding.pinKey(keyed.member, key, context);
	if (version === s.served.contract.version) return raw;
	try {
		const mapped = adaptedAt(s, version).key(member, raw.source);
		return {
			source: mapped.source,
			release: () => {
				mapped.release();
				raw.release();
			},
		};
	} catch (error) {
		raw.release();
		throw error;
	}
}

/** Pins `key` on `slot` and loads it when it is not in memory; a failed load releases the pin. */
async function pinned(slot: KeyedSlot, key: string, context: Context): Promise<PinnedKey> {
	const release = slot.pin(key, context);
	try {
		await slot.ensure(key, context);
	} catch (error) {
		release();
		throw error;
	}
	return { source: slot.source(key), release };
}

/** No consumer of `version` is left: its shared mapping goes. */
export function dropAdaptedVersion(s: AttemptState, version: number): void {
	const adapted = s.extras?.adapted?.get(version);
	if (adapted === undefined) return;
	s.extras!.adapted!.delete(version);
	adapted.detach(s.object.ended());
}

/** Why its provider refuses consumers of `version` (`refusal`), found once per version; `undefined` when it serves them. */
export function refusalAtVersion(s: AttemptState, version: number): ChordError | undefined {
	return version === s.served.contract.version ? undefined : adaptedAt(s, version).refused;
}

/** Its mapping for `version`, made by the first use, reading this instance's own members and provider. */
function adaptedAt(s: AttemptState, version: number): AdaptedMembers {
	s.more().adapted ??= new Map();
	let adapted = s.extras!.adapted!.get(version);
	if (adapted === undefined) {
		const { host, label } = s.object;
		adapted = new AdaptedMembers(
			{
				served: s.served,
				granted: s.granted,
				label,
				batch: host.batch,
				member: (name) => stateMemberOf(s, name),
				event: (name) => s.members?.events.get(name),
				report: (member, error) => host.report({ kind: "derive_failed", object: label, member, error }),
				reportEvent: (member, error) =>
					host.report({ kind: "event_mapping_failed", object: label, member, version, error }),
				metrics: host.metrics,
			},
			version,
		);
		s.extras!.adapted!.set(version, adapted);
	}
	return adapted;
}

/**
 * Event member `member`'s node as a binding of `version` taps it: its own at its version, else its shared mapping
 * for that version; `undefined` for one it lacks (not granted, or removed since that version), before the members
 * check, and for a version its provider does not serve.
 */
export function eventNodeAt(s: AttemptState, member: string, version: number): EventNode | undefined {
	if (version === s.served.contract.version) return s.members?.events.get(member);
	return adaptedAt(s, version).event(member);
}
