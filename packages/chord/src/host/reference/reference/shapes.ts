// Reference types (§7): a local contract's members, or a remote contract's plain members, the members its ticks give
// while its binding granted them and `granted`; and its state, `retry()` and `release()`.

import type { Contract, GrantedName, Implementation } from "../../../contracts/index.ts";
import type {
	CurrentMembers,
	CurrentTicks,
	GivenIn,
	MembersImplementation,
	MembersShape,
	ShapeOf,
	TicksShape,
} from "../../../contracts/internal.ts";
import type { NativeWatchable } from "../../../watch.ts";
import type { RefState } from "../ref-state.ts";

/**
 * A reference: a local contract's members, or a remote contract's plain members, the members its ticks give while its
 * binding granted them (`undefined` otherwise, slice 15 §1.4) and `granted`, the names granted (the ticks and the
 * members they give, D149); and its state, `retry()` and `release()`. Every use after release throws.
 */
export type Reference<C extends Contract> = ShapeOf<C>["kind"] extends "local"
	? Implementation<C> & Lifecycle
	: RemoteMembers<CurrentMembers<C>, CurrentTicks<C>> & { readonly granted: ReadonlySet<GrantedName<C>> } & Lifecycle;

/** A remote reference's members: the plain ones always, the ones its ticks give optional. */
type RemoteMembers<V extends MembersShape, T extends TicksShape> = {
	readonly [M in Exclude<keyof MembersImplementation<V>, GivenIn<T>>]: MembersImplementation<V>[M];
} & { readonly [M in GivenIn<T> & keyof MembersImplementation<V>]?: MembersImplementation<V>[M] };

/** What every reference has besides its members. */
type Lifecycle = {
	/** The reference's state: loading, live, failed or released; watches get every change. */
	readonly state: NativeWatchable<RefState>;
	/**
	 * Asks a failed object for an attempt now (the backoff skipped, a broken one renewed); an object parked on failed
	 * dependencies passes it on to them, once; otherwise nothing.
	 */
	retry(): void;
	release(): void;
};
