// What a factory declares with and what it is: `Self` and `StoreSelf` (the declarations an attempt takes while its factory
// runs), the factory types of the contract kinds, and the shapes `self.list`, `self.ordered` and `self.queries` hand out.

import type { Context } from "../../../context/index.ts";
import type {
	AdmittedOf,
	Contract,
	EventSource,
	Implementation,
	NamedQuery,
	OrderedRows,
	ParamsOf,
	Schema,
} from "../../../contracts/index.ts";
import type { ShapeOf } from "../../../contracts/internal.ts";
import type { Principal } from "../../../data/index.ts";
import type { DocumentDefinition, HandleOf, JsonObject, KeyedBy, Tx } from "../../../documents/index.ts";
import type { JobDefinition, JobHandle, JobImplementation } from "../../../jobs/index.ts";
import type { JsonValue } from "../../../json.ts";
import type { Contribution, Registry, RegistryValue } from "../../../registries/index.ts";
import type { Writable } from "../../../state/index.ts";
import type { DeriveSource } from "../../../state/internal.ts";
import type { OrderedFormOf } from "../../../store/cache/cache-ordered.ts";
import type {
	CachedTableOf,
	CacheSpec,
	ExactlyTheSchema,
	IndexFormOf,
	MappedSpec,
	MappedTableOf,
	ScalarNames,
} from "../../../store/cache/spec.ts";
import type { CommitChanges } from "../../../store/cache-commits/cache-commit.ts";
import type { Columns, RowOf } from "../../../store/columns/columns.ts";
import type { Order } from "../../../store/expression/sql.ts";
import type { Query } from "../../../store/queries/query.ts";
import type { KeyOf, TableDefinition } from "../../../store/tables/table.ts";
import type { Table } from "../../../store/tables/table-handle.ts";
import type { NativeWatchable, Watchable } from "../../../watch.ts";
import type { Ctx } from "../../call-context/ctx.ts";
import type { ListOptions } from "../../lists/list-lifecycle.ts";
import type { OrderedOverAttach, OrderedValueAttach, OrderedValueOverAttach } from "../../ordered/ordered-source.ts";
import type { QueriesOptions } from "../../queries/named-query.ts";
import type { Reference } from "../../reference/reference/shapes.ts";
import type { RoutineDeclarations } from "../../routines/routines.ts";
import type { FollowAttach } from "../follow/follow.ts";
import type { FollowOverAttach } from "../follow/follow-over.ts";
import type { Native, NativeCloseReason, NativeOptions } from "../native.ts";

/**
 * What a factory declares with. Declarations (`document`, `derive`, `get`, `registry`, `writable`, `events`, `retryOn`,
 * `open`, `on`, `onLive`, `job`; `table`, `query` and `contribute` in `StoreSelf`) are valid only while it runs. `P` is
 * the app's principal type, which the ctx of routine calls and job runs carry.
 */
export interface Self<P extends Principal = Principal> extends RoutineDeclarations<P> {
	/** This object's documents of `definition`, in memory for its life (across its attempts). */
	document<D extends DocumentDefinition<JsonObject, KeyedBy, false>>(definition: D): HandleOf<D>;
	/**
	 * A value computed from `sources` (JSON watchables and native ones: a `writable`, a registry value, `ref.state`) by
	 * the pure, synchronous `compute`; always JSON.
	 */
	derive<const S extends readonly (Watchable<unknown> | NativeWatchable<unknown>)[], T extends JsonValue>(
		sources: S,
		compute: (
			values: {
				readonly [I in keyof S]: S[I] extends Watchable<infer V>
					? V
					: S[I] extends NativeWatchable<infer V>
						? V
						: never;
			},
		) => T,
	): Watchable<T>;
	/** A reference to another object, live once this object is, released when it ends. */
	get<C extends Contract>(Type: C, params: ParamsOf<C>): Reference<C>;
	/**
	 * Registry `R`'s composed value as this plugin's version of `R` sees it: a declared dependency, as `get` is
	 * (the attempt parks until it has a usable value: `failed { waiting }` while it has none, woken when it has). Read
	 * `.value` at use; once live, a later failure of the registry keeps its last good value while every contribution it
	 * was built from is still in the table.
	 */
	registry<C, V>(R: Registry<C, V>): RegistryValue<V>;
	/**
	 * An in-process value this attempt sets (`set`, identity compared): a contribution, a derive source and an `on`
	 * source, never a state member; its watches end with the attempt, and `set` after its end throws `released`.
	 */
	writable<T>(initial: T): Writable<T>;
	/**
	 * An event source of this attempt (decision "Events: fire-and-forget members"), implementing an event member: `emit`
	 * delivers a JSON value once to each reference bound to the object before it, at the event flush (a microtask), after
	 * the state published before it; never kept, never folded, dropped for a holder that cannot keep up. Emits are no
	 * transaction work (`await self.tx(...)`, then `emit`); after the attempt's seal `emit` throws `released`.
	 */
	events<T>(): EventSource<T>;
	/**
	 * Wake signals: a new value of any of `sources` (registry values; constants never change) retries this object
	 * while it is failed, as `ref.retry()` does, and once more at once if its current activation fails. Followed from
	 * the factory's return until the next attempt's declaration or the object's end; failures wake nothing.
	 */
	retryOn(...sources: readonly (Watchable<unknown> | NativeWatchable<unknown>)[]): void;
	/**
	 * A native, opened during activation after the references are live and the earlier natives are open, and closed
	 * in reverse when the attempt ends. `open` gets a context aborted when the attempt is abandoned; `close` one aborted
	 * at the close timeout. Throw `broken(error)` from `open` when retrying is pointless.
	 */
	open<T>(
		open: (context: Context) => Promise<T>,
		close: (value: T, reason: NativeCloseReason, context: Context) => void | Promise<void>,
		options?: NativeOptions,
	): Native<T>;
	/** Runs `fn` as one transaction of this object (§9). */
	tx<R>(fn: (tx: Tx) => R | Promise<R>, context: Context): Promise<R>;
	/**
	 * A source following another runtime's synchronous observer (Durable's views, slice 6b §3): `attach` runs during
	 * activation once the natives opened (a rejection or `undefined` fails the activation `transient`), and the observer
	 * is detached when the attempt ends. Its runtime failing fails this object `transient`; its `ended` is final, the
	 * source keeping its last value. A state member, a derive source, an `on` source.
	 */
	follow<T>(attach: FollowAttach<T>): Watchable<T>;
	/**
	 * A followed source over a changing source (ERNDL-1191): `attach` runs for each value of `over` (a registry value
	 * or a writable) that is not `undefined`. Activation waits for a value; a new value replaces the attachment (the
	 * old one detached, the new one's calls held until it attached, then one replacement with its newest value), and
	 * one overtaken while it attaches never shows; `undefined` keeps the last value. A failure of the source still
	 * given while live (its attach rejecting, its runtime failing) makes the member failed (`follow_failed`), retried
	 * after a backoff or at the next value; the object stays live. A failure while the object activates fails it
	 * `transient`, as a plain follow's: over a registry value, declare `self.retryOn(over)` so that its next value wakes
	 * it (else it waits for its backoff, up to 60 s); a writable is the attempt's own and wakes nothing.
	 */
	follow<S, T>(over: NativeWatchable<S | undefined>, attach: FollowOverAttach<S, T>): Watchable<T>;
	/**
	 * This object's job `definition` (§15), once per job name: `run` runs each started run outside transactions,
	 * `finish` records its outcome in one. Starts are taken once the object is live.
	 */
	job<A, R, S>(definition: JobDefinition<A, R, S>, implementation: JobImplementation<A, R, S, P>): JobHandle<A, R, S>;
	/**
	 * A named query read live (slice 14 §3): the first `range.first` rows of `query` for `args`, and whether a further
	 * row exists, as a JSON watchable. `args` may be a watchable of the arguments: the member shows the previous rows
	 * until the read for the new arguments has run. Opened once this object's dependencies are live; a commit that
	 * can change its rows runs it again in its step. Another object's query is read through its reference
	 * (`self.get(Store, {}).member.name`), the owner's own through what `self.queries` returned.
	 */
	liveQuery<T, A>(
		query: NamedQuery<T, A>,
		args: A | Watchable<A>,
		range: { readonly first: number },
	): Watchable<{ rows: T[]; more: boolean }>;
	/**
	 * The exact number of rows of a named query for `args`, live (slice 14 §3.1). Expensive, know what you are doing:
	 * every run reads every matching row, nothing caps it, and it runs again on every write to its tables except an
	 * `update` that assigns none of its condition's columns. Count what a key or an index bounds.
	 */
	count<T, A>(query: NamedQuery<T, A>, args: A | Watchable<A>): Watchable<number>;
	/**
	 * A list read whole (ERNDL-1411): every row of a named query from its first value, with no end, so there is
	 * no `more` (`moreAfter` stays false); otherwise a list as the paged one below: it backs a followed member, runs
	 * only while followed, follows each commit by the rows it wrote, and keeps through failures and restarts. The
	 * whole forms come first: the paged forms stay last, so `Parameters<Self["list"]>` and `ReturnType<Self["list"]>`
	 * keep reflecting them.
	 */
	list<T, A>(name: string, sources: readonly (readonly [NamedQuery<T, A>, A | Watchable<A>])[]): WholeList<T>;
	/** A list over a reference's ordered member read whole: every row of the member, no end, no `more`. */
	list<T>(name: string, rows: OrderedRows<T>): WholeList<T>;
	/**
	 * A list a screen loads more of (slice 14 §4): the rows of a named query from the start of its order through the
	 * list's end, `options.first` rows at first and that many more per `more`, all of them once none follows. Loaded
	 * rows stay live, rows that arrive in front of the end join, and a list that shows everything takes every row that
	 * arrives. `more` resolves once the list shows the rows it asked for (or switched to other arguments); while it
	 * waits, a failure of the list (a failed run, a row the mapping cannot read, refused arguments) rejects it and its
	 * request stays for the run that heals the list (a `more` after a rejected one loads both pages); on a failed list
	 * without an end it rejects at once. `name` is the list's within this object: its end survives a reload by it. One
	 * source, `[[namedQuery, args]]`; `args` may be a watchable of the arguments (other arguments start with a first
	 * page).
	 */
	list<T, A>(
		name: string,
		sources: readonly (readonly [NamedQuery<T, A>, A | Watchable<A>])[],
		options: ListOptions,
	): ListHandle<T>;
	/**
	 * A list over a reference's ordered member (ERNDL-1317, design §11 "Lists over an ordered source"): the member's
	 * rows from the start of its order through the list's end, as over a named query, read from its provider's rows in
	 * memory. `more` reads the rows behind the end at its call; `moreAfter` is exact. Screens of one provider object
	 * share its source; each list has its own window. A list over this object's own `self.ordered` source is refused:
	 * it reads an ordered member through a reference.
	 */
	list<T>(name: string, rows: OrderedRows<T>, options: ListOptions): ListHandle<T>;
	/**
	 * An ordered member's implementation over a changing input (ERNDL-1399): `attach` runs for the value `over` (a
	 * writable of this attempt's) holds, as `self.ordered(attach)`'s attach does; each new value (by identity) is
	 * another input. After each batch that changed `over` (A, B, A in one batch changes nothing) the attachment of the
	 * input before is let go of (its calls and its late settlement count no more; detached before the next attach
	 * starts), every list over the member starts its window again as a first page of the new input within the same
	 * list object (a `more` asked meanwhile is one of its pages, those asked before drop), and the new input attaches
	 * while a list reads it; each list shows its rows until the new input's first value, then switches in one frame. A
	 * list's kept end is a position of its input: another input opens a first page. The input is the attempt's: this
	 * object's restart is another input (its lists open a first page of the writable's initial value). (Listed before
	 * the forms below, so that a mistake in those is told against theirs.)
	 */
	ordered<S, T extends JsonValue>(over: Writable<S>, attach: OrderedOverAttach<S, T>): OrderedRows<T>;
	/** `self.ordered(over, attach)` over the owner's values (`project`), as `self.ordered(attach, { project })`. */
	ordered<S, V, T extends JsonValue>(
		over: Writable<S>,
		attach: OrderedValueOverAttach<S, V>,
		options: OrderedSourceOptions<V, T>,
	): OrderedRows<T>;
	/**
	 * The implementation of an ordered member (ERNDL-1317): another runtime's rows in the member's order, attached
	 * (`attach`, as `self.follow`'s: the whole array as its value, each change a call with the ops on it, top-level
	 * splices in ascending order the cheap path, `sortedSplices` makes them; a call's `retired` is ignored) only while a
	 * list reads it, a microtask after the last one let go detached; lists of every screen of this object share it. A
	 * failure fails the lists with their last rows until its next value (also one made before the attachment resolved);
	 * an attachment that fails (rejected, `undefined`, or its runtime ending it `failed`) is reported `follow_failed`
	 * once per episode and attached again after a backoff; the object stays live. Its runtime ending it `ended` is
	 * final for that attachment: its rows stay while lists read them.
	 */
	ordered<T extends JsonValue>(attach: FollowAttach<T[]>): OrderedRows<T>;
	/**
	 * An ordered member's implementation over the owner's values (ERNDL-1381): the array holds any values (cached
	 * records), and `project` makes the member's row of one (its declared schema, order fields and key), called only for
	 * the values a list's window shows (and to compare one with a window's end: the first past it, a search's probes).
	 * The array is in the order of its values' current projections: whatever changes a value's projection (a mark, a
	 * field) is told as a splice in the same batch; Chord never projects again a value it was not told of. Every call
	 * is applied at once (in the batch running, else in one of its own), never queued: the owner may splice its array
	 * in place, or hand a new one, at any time; the arrays its ops put in are kept as given.
	 */
	ordered<V, T extends JsonValue>(attach: OrderedValueAttach<V>, options: OrderedSourceOptions<V, T>): OrderedRows<T>;
}

/**
 * What `self.ordered` takes besides its attachment, over the owner's values: how one becomes the member's row (its
 * changes told as `OrderedValueOp`s).
 */
export type OrderedSourceOptions<V, T extends JsonValue> = {
	/** The member's row of `value` (pure; its projection may change only as a splice of `value` told says). */
	readonly project: (value: V) => T;
};

/** What `self.list` returns: the list's value for a state member, and `more` for a method. */
export type ListHandle<T> = {
	/** The loaded rows in order, and whether rows may follow them. */
	readonly value: Watchable<{ rows: T[]; moreAfter: boolean }>;
	/** Loads one more page behind the last one; resolves once its rows are in `value`. */
	more(context: Context): Promise<null>;
};

/** What `self.list` returns for a list read whole: its value for a state member; nothing to load, so no `more`. */
export type WholeList<T> = {
	/** Every row in order (`moreAfter` is always false). */
	readonly value: Watchable<{ rows: T[]; moreAfter: boolean }>;
};

/** What a named query's builder returns: a query of the table (`C`, `K`), joined or not. */
export type BuiltQuery<C extends Columns, K extends readonly string[]> = {
	readonly table: TableDefinition<C, K>;
	readonly order: Order;
};

/** A named query's builder: a pure function of the query's arguments. */
export type QueryBuilder<C extends Columns, K extends readonly string[], A> = (args: A) => BuiltQuery<C, K>;

/**
 * The builders `self.queries` takes, by query name: a builder for a query the contract lists (the contract has its
 * argument schema), or `[argsSchema, builder]` for a query private to its owner.
 */
export type QueryBuilders<C extends Columns, K extends readonly string[], A> = {
	readonly [N in keyof A]: QueryBuilder<C, K, A[N]> | readonly [Schema, QueryBuilder<C, K, A[N]>];
};

/**
 * What the factory of a `local` type with empty params declares with: one object per host and type, so its data may
 * persist (P3). `P` as for `Self`.
 */
export interface StoreSelf<P extends Principal = Principal> extends Self<P> {
	/** This object's documents of `definition`: in memory for its life, or persisted in the host's store. */
	document<D extends DocumentDefinition<JsonObject, KeyedBy, boolean>>(definition: D): HandleOf<D>;
	/** This object's table `definition` in the host's store, once per table name. */
	table<C extends Columns, K extends readonly string[]>(definition: TableDefinition<C, K>): Table<C, K>;
	/**
	 * A live query (decision "Live queries over an object's own tables"): the rows of `q` (at most `limit`, in its
	 * order) over `table`, a table this factory declared, as a JSON watchable (a state member, a derive source). Run
	 * before the object goes live, and again in the commit step of every commit of this object that writes `table`
	 * (one query per such commit, bounded by `limit`; not for tables written hundreds of times a second). A limit is
	 * required (`invalid/args`).
	 */
	query<C extends Columns, K extends readonly string[]>(
		table: Table<C, K>,
		q: Query<C, K>,
		limit: number,
	): Watchable<RowOf<C>[]>;
	/**
	 * Named queries over `table`, a table this factory declared (slice 14 §3.1): one per entry of `builders`, each a
	 * pure function of its arguments returning a query of the table. What it returns implements a `queries` member of
	 * the contract (the queries listed there; the others are private to this object and bring their argument schema).
	 * `options.map` turns a row (and a joined query's partner) into the item readers get, from the columns `reads`
	 * (and `partnerReads`) list: a change of another column is no change of the item.
	 */
	queries<C extends Columns, K extends readonly string[], T, A extends { readonly [query: string]: unknown }>(
		table: Table<C, K>,
		options: QueriesOptions<RowOf<C>, T>,
		builders: QueryBuilders<C, K, A>,
	): { readonly [N in keyof A]: NamedQuery<T, A[N]> };
	/**
	 * A cache of `table`, a table this factory declared (ERNDL-1354, design §10 "Cached tables"): its rows in memory,
	 * current after every adopted commit, filed in the declared indexes (`byEq`, `byPrefix`) and ordered indexes, read
	 * synchronously. Loaded before the object goes live; every commit's step keeps it current (no one reports what it
	 * changed). Each index mirrors a table index (refused when none does). Metadata only: no `json(...)` column unless
	 * listed. With `map`, it holds the owner's compact record of each row instead (`MappedSpec`), typed by `map`'s
	 * result; with `schema` beside it too (to implement a `cached` member), the record holds exactly the schema's fields,
	 * of its types.
	 */
	cache<C extends Columns, K extends readonly string[], const S extends CacheSpec<C>>(
		table: Table<C, K>,
		spec: S,
	): CachedTableOf<C, K, S>;
	cache<
		C extends Columns,
		K extends readonly string[],
		const N extends keyof C & string = ScalarNames<C> & string,
		M extends KeyOf<C, K> & ExactlyTheSchema<M, Sc> = never,
		const I extends { readonly [name: string]: IndexFormOf<C, keyof M & string> } = Record<never, never>,
		const O extends { readonly [name: string]: OrderedFormOf<C, keyof M & string> } = Record<never, never>,
		const Sc extends Schema | undefined = undefined,
	>(table: Table<C, K>, spec: MappedSpec<C, N, M, I, O> & { readonly schema?: Sc }): MappedTableOf<C, K, M, I, O>;
	/**
	 * Calls `listener` once per adopted commit that changed any of this object's caches (ERNDL-1389, design §10 "Cached
	 * tables"), with all of them (`commit.changes(cache)`): after every cache of the commit adopted it and their
	 * per-table listeners ran, inside the commit's publication, before its transaction resolves; one call per commit of
	 * a group, in queue order. A listener reads caches; a `self.tx` there rejects `invalid/reentrant`. One that throws
	 * is removed and reported (`listener_error`), and the commit stands. Ends with the attempt.
	 */
	subscribeCommit(listener: (commit: CommitChanges) => void): void;
	/**
	 * Contributes `value` to registry `R` from the moment this object is live until it ends, fails or restarts (R21: a
	 * host-lifetime object): a plain value, or a Chord watchable of one (followed: its change recomposes). At most one
	 * per registry.
	 */
	contribute<C>(R: Registry<C, unknown>, value: Contribution<C>): void;
}

/** A key of a keyed member pinned on one instance, loaded: its source (mapped when older), and the release (once). */
export type PinnedKey = { readonly source: DeriveSource; readonly release: () => void };

/**
 * A factory: synchronous and declarative, run once per attempt. A remote one also gets the principal in its object's
 * identity and returns every member, its grantable state and event members as builders (slice 15 §1.3); one of a
 * contract served with `admit` (it declares an `admission` or ticks) gets the admitted value after
 * the principal, `granted` among it (slice 14 §2.1; `self.job` is refused there). Methods get a `Ctx` for the app's
 * principal type `P`.
 */
export type Factory<C extends Contract, P extends Principal = Principal> = ShapeOf<C>["kind"] extends "local"
	? (params: ParamsOf<C>, self: keyof ParamsOf<C> extends never ? StoreSelf<P> : Self<P>) => Implementation<C, Ctx<P>>
	: [AdmittedOf<C>] extends [never]
		? (params: ParamsOf<C>, principal: P, self: Self<P>) => Implementation<C, Ctx<P>>
		: (params: ParamsOf<C>, principal: P, admitted: AdmittedOf<C>, self: Self<P>) => Implementation<C, Ctx<P>>;
