// What a binding is bound to (§7): an object on this host (`ChordObject`), or an object held over a link
// (`RemoteObject`), plus the small shapes its methods exchange (`Attachable`, `Followed`, `RetryWalk`, `CheckedParams`).

import type { Context } from "../../../context/index.ts";
import type { Contract, ParamsOf } from "../../../contracts/index.ts";
import type { ChordError } from "../../../data/index.ts";
import type { KeyedSlot } from "../../../documents/internal.ts";
import type { JsonValue } from "../../../json.ts";
import { RETRY_HOPS } from "../../../link/internal.ts";
import type { DeriveSource } from "../../../state/internal.ts";
import type { ResolvedCached } from "../../cached/cached-member.ts";
import type { EventNode } from "../../members/events.ts";
import type { PinnedKey } from "../../object/attempt/self.ts";
import type { ChordObject } from "../../object/object.ts";
import type { ResolvedOrdered } from "../../ordered/ordered-member.ts";
import type { ResolvedQuery } from "../../queries/named-query.ts";
import type { RefState } from "../ref-state.ts";
import type { Binding } from "../reference.ts";

/**
 * What a binding is bound to: an object on this host (`ChordObject`), or an object held over a path, the parent link
 * or a route address (`RemoteObject`). It tells its holders of each change of `state`.
 */
export interface Target {
	/** Where it is: an object on this host, or one held over a link (another host decides what it serves). */
	readonly kind: "local" | "remote";
	/** The object in errors: its type, and its params key when it has params. */
	readonly label: string;
	/** Its state as its references show it. */
	readonly state: RefState;
	/**
	 * Its state as a reference of `version` and `fingerprint` sees it: on this host `live` also while a restart's open
	 * old attempt binds that version (decision "Reload restarts every affected object", rule 5); `state` over a link.
	 */
	stateFor(version: number, fingerprint: string): RefState;
	/**
	 * Whether its state members have values for a reference of `version`: live once (and, on this host, a member its
	 * version has plain that the instance's has followed has its first outcome, ERNDL-1242), for a remote object bound
	 * once.
	 */
	hydratedFor(version: number): boolean;
	/**
	 * The names its binding was granted last (slice 15 §1.4): kept while it loads or failed; none for a local object,
	 * before the first binding and while denied.
	 */
	readonly granted: ReadonlySet<string>;
	/**
	 * `granted` as a binding of `version` has it (D153 Q1): the same set at the version that granted it; an older
	 * version's names (`grantedAt`) for an older consumer on this host.
	 */
	grantedFor(version: number): ReadonlySet<string>;
	/** The error of its last failure (an attempt's, or the dependencies it is parked on) while none went live since. */
	readonly lastFailure: ChordError | undefined;
	/** Its instance id while it activates on this host (Q5); `undefined` otherwise and over a link. */
	readonly activationId: string | undefined;
	/**
	 * Whether it holds up this host's start barrier: an object here without its first outcome (decision (a)); a remote
	 * object never does.
	 */
	readonly blocksFirstPass: boolean;
	/** Counts `binding` as a reference; the binding reads `state` itself. */
	hold(binding: Binding): void;
	/** `binding` was released. */
	unhold(binding: Binding): void;
	/**
	 * Followed member `member` is followed through one of its references now (`followed`), or no longer (ERNDL-1242):
	 * over a link it asks the provider for the member, or stops; on this host the member's source is followed directly.
	 */
	memberFollowed(member: string, followed: boolean): void;
	/**
	 * Calls a method of the live object for `binding` (its caller, at its contract's version: an older one is mapped,
	 * Q10); over a link the call is the binding's own, cancelled with its release.
	 */
	call(method: string, args: unknown, binding: Binding, context: Context): Promise<unknown>;
	/**
	 * What a reference of `version` follows for state member `member` now (decision "References are the only
	 * indirection"): the live instance's member (a replica over a link), or nothing (`loading`, or `failed` with the
	 * cause's error), with the member a reference takes its last value from.
	 */
	followed(member: string, version: number): Followed;
	/** The instance its references follow now (they attach to it); `undefined` once it stopped changing. */
	readonly attachable: Attachable | undefined;
	/** Its live instance (a reference's keys pin there; a new one, they pin again); `undefined` when not live. */
	readonly instance: unknown;
	/** The keyed member `member` of the live object: its ultimate slot (slice 6a §12; only local objects have any). */
	keyedMember(member: string): KeyedSlot;
	/**
	 * Where the named query `name` of `queries` member `member` stands for a consumer of `contract` (slice 14 §3.1;
	 * local objects only): the live object's declaration (through every facade), or why there is none, by state.
	 */
	resolveQuery(member: string, name: string, contract: Contract): ResolvedQuery;
	/**
	 * Where ordered member `member` stands for a consumer of `contract` (ERNDL-1317; local objects only): the live
	 * object's source, or why there is none, by state.
	 */
	resolveOrdered(member: string, contract: Contract): ResolvedOrdered;
	/**
	 * Where `cached` member `member` stands for a consumer of `contract` (ERNDL-1354; local objects only): the live
	 * object's caches, or why there are none, by state.
	 */
	resolveCached(member: string, contract: Contract): ResolvedCached;
	/**
	 * How a consumer of `version` reads keyed member `member`'s documents: mapped back to its version when older
	 * (slice 7b §7), `undefined` when as they are; `contract_mismatch` when the provider refuses it.
	 */
	keyedMapping(member: string, version: number): ((current: JsonValue) => JsonValue) | undefined;
	/**
	 * Pins `key` of keyed member `member` on the live instance, loaded, as a consumer of `version` reads it (mapped when
	 * older); only a live local object has keyed members.
	 */
	pinKey(member: string, key: string, version: number, context: Context): Promise<PinnedKey>;
	/**
	 * `ref.retry()` from `binding`, as one step of `walk`: an attempt now if failed; an object parked on failed
	 * dependencies passes it on; ignored otherwise.
	 */
	retry(walk: RetryWalk, binding: Binding): void;
	/**
	 * How many values the shared replica of state member `member` took (a remote object's; decision "References share
	 * one wire hold"); `undefined` without one (and on this host, where members are no replicas).
	 */
	generationOf(member: string): number | undefined;
	/**
	 * The chain of activation waits from this object to `target`, both included (Q5); `undefined` when there is none.
	 * `visited` keeps a search over shared dependencies linear in the waits.
	 */
	pathTo(target: ChordObject, visited: Set<Target>): ChordObject[] | undefined;
}

/**
 * An instance a reference attaches to (`Target.attachable`): it keeps last values of the members that instance was
 * granted, and taps its event members' nodes at its version (none for a member it lacks).
 */
export type Attachable = {
	readonly granted: ReadonlySet<string>;
	eventNode(member: string, version: number): EventNode | undefined;
};

/**
 * What a reference follows of its target for one state member (`Target.followed`): the member of the instance it
 * follows (`instance`, still changing), a member its live instance lacks (`forbidden` when not granted, else
 * `invalid/member`), or nothing: its target loads (no call) or failed (one `failed` call with the cause's error);
 * `last` is the member of `instance`, which stopped changing, that a reference attached to it takes a last value from
 * (never one it never attached to). `denied`: an admission refused its caller (slice 14 §2.2): no value is kept, reads
 * throw the error.
 */
export type Followed =
	| { readonly kind: "live"; readonly source: DeriveSource; readonly instance: unknown }
	| { readonly kind: "lacking"; readonly error: ChordError }
	| { readonly kind: "denied"; readonly error: ChordError }
	| { readonly kind: "loading"; readonly last: DeriveSource | undefined; readonly instance: unknown }
	| {
			readonly kind: "failed";
			readonly error: ChordError;
			readonly last: DeriveSource | undefined;
			readonly instance: unknown;
	  };

/**
 * One retry's walk through parked objects on this host (dependency model §3.7, audit A5): the objects it reached (one
 * reached again, through a diamond, ignores it) and the hop budget a `retry` message to another host carries (none is
 * sent at 0, so a waiting ring of hosts stops).
 */
export type RetryWalk = { readonly visited: Set<ChordObject>; readonly hops: number };

/** A walk starting here: `ref.retry()`'s, with the first host's budget, or a `retry` message's, with one hop less. */
export function retryWalk(hops = RETRY_HOPS): RetryWalk {
	return { visited: new Set(), hops };
}

/** A reference's params as L1 checked them, with their identity key. */
export type CheckedParams = { readonly params: ParamsOf<Contract>; readonly key: string };
