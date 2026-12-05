// What an attempt's factory declares (the `Self` and `StoreSelf` methods): documents, tables, live queries, caches,
// named queries, readers, lists, ordered sources, derives, references, registries, writables, events, wake signals,
// contributions, natives, followed sources, routines and jobs. Functions over the attempt's state (`AttemptState`).

import { type Context, withAbortSignal } from "../../../context/index.ts";
import type { Contract, EventSource, NamedQuery, OrderedRows, ParamsOf } from "../../../contracts/index.ts";
import type { ChordError } from "../../../data/index.ts";
import { checkParams } from "../../../data/internal.ts";
import type { DocumentDefinition, HandleOf, JsonObject, KeyedBy } from "../../../documents/index.ts";
import type { KeyedSlot, KeySource } from "../../../documents/internal.ts";
import type { JobDefinition, JobHandle, JobImplementation } from "../../../jobs/index.ts";
import { type AnyJobImplementation, Job } from "../../../jobs/internal.ts";
import type { JsonValue } from "../../../json.ts";
import { appended, NO_ITEMS } from "../../../lists.ts";
import type { Contribution, Registry, RegistryValue } from "../../../registries/index.ts";
import type { Writable } from "../../../state/index.ts";
import { Derive, WritableSource } from "../../../state/internal.ts";
import type { DeclaredSpec } from "../../../store/cache/spec.ts";
import type { CommitChanges } from "../../../store/cache-commits/cache-commit.ts";
import { checkExposedOnce } from "../../../store/columns/column-set.ts";
import type { Columns, RowOf } from "../../../store/columns/columns.ts";
import { tableSqlName } from "../../../store/expression/sql.ts";
import type { LiveTarget } from "../../../store/live-reads/shared-read.ts";
import { checkLiveQuery, LiveQuery } from "../../../store/queries/live-query.ts";
import type { Query } from "../../../store/queries/query.ts";
import type { TableDefinition } from "../../../store/tables/table.ts";
import { type Table, TableHandle } from "../../../store/tables/table-handle.ts";
import type { NativeWatchable, Watchable, WatchEnd } from "../../../watch.ts";
import { refuseAdmittedJob } from "../../admission/admission.ts";
import { AttemptCaches } from "../../cached/cached-table.ts";
import type { HostError } from "../../host-types.ts";
import type { ListOptions } from "../../lists/list-lifecycle.ts";
import { OwnEventSource } from "../../members/events.ts";
import {
	type OrderedAttaching,
	type OrderedOverAttach,
	OrderedSource,
	type OrderedValueAttach,
	type OrderedValueOverAttach,
	orderedOver,
} from "../../ordered/ordered-source.ts";
import { NamedQueryHandle, OwnQuery, type QueriesOptions } from "../../queries/named-query.ts";
import { OwnLiveQuery } from "../../queries/own-query.ts";
import {
	listName,
	listReader,
	listSource,
	liveReader,
	namedBuilders,
	orderedListReader,
	orderedSite,
	pagesOf,
	type ReaderSite,
	readerSite,
	rowsReader,
	tableExpected,
	undeclaredTable,
} from "../../queries/read-declarations.ts";
import type { Reference } from "../../reference/reference/shapes.ts";
import { type OnLiveHandler, Routines } from "../../routines/routines.ts";
import { type FollowAttach, FollowSource } from "../follow/follow.ts";
import { type FollowOverAttach, followedOver, followOver } from "../follow/follow-over.ts";
import { type Native, type NativeCloseReason, NativeHandle, type NativeOptions } from "../native.ts";
import { retrySource } from "../retry-on.ts";
import { followEnded } from "./lifecycle.ts";
import type { ListHandle, OrderedSourceOptions, QueryBuilders, WholeList } from "./self.ts";
import type { AttemptState } from "./state.ts";

/** `self.document`: declares a document slot on this object, once per name per attempt. */
export function declareDocument<D extends DocumentDefinition<JsonObject, KeyedBy, boolean>>(
	s: AttemptState,
	definition: D,
): HandleOf<D> {
	s.assertDeclaring("document");
	const what = `document "${definition.name}"`;
	s.declared ??= new Map();
	if (s.declared.has(definition.name)) throw new Error(`${s.object.label}: ${what} is declared twice`);
	if (definition.persist) {
		s.assertPersistable(what);
		s.object.claimDocuments("chord");
	}
	s.declared.set(definition.name, definition);
	return s.object.documents.declare(definition, s.token, s.attempt);
}

/** `handle.at(key)`: pins `key` of `slot` while this attempt's factory's pins are held, and returns its source. */
export function declareAt(s: AttemptState, slot: KeyedSlot, key: string): KeySource {
	s.assertDeclaring("document(...).at");
	s.pins = appended(s.pins, slot.pin(key, s.opening));
	return slot.source(key);
}

/** `self.table`: a table of the host's store, once per name. */
export function declareTable<C extends Columns, K extends readonly string[]>(
	s: AttemptState,
	definition: TableDefinition<C, K>,
): Table<C, K> {
	s.assertDeclaring("table");
	const { object } = s;
	const { served, label } = object;
	const store = s.assertPersistable(`table "${definition.name}"`);
	s.more().tables ??= new Map();
	if (s.extras!.tables!.has(definition.name))
		throw new Error(`${label}: table "${definition.name}" is declared twice`);
	checkExposedOnce(
		definition,
		[...s.extras!.tables!.values()].map((declared) => declared.definition),
		label,
	);
	const sqlName = tableSqlName(served.contract.name, definition.name);
	object.claimTable(sqlName);
	const owner = {
		label,
		scope: object.documents,
		assertLive: () => object.documents.assertLive(),
		fail: (error: ChordError) => object.failLive(s.attempt, { kind: "broken", error }),
	};
	// The handle's rows are the definition's, typed by `C` and `K`.
	const handle = new TableHandle(definition as unknown as TableDefinition, sqlName, store, owner);
	s.extras!.tables!.set(definition.name, handle);
	return handle as unknown as Table<C, K>;
}

/** `self.query`: a live query over a table this attempt declared, run at activation and in every commit that writes it. */
export function declareQuery<C extends Columns, K extends readonly string[]>(
	s: AttemptState,
	table: Table<C, K>,
	q: Query<C, K>,
	limit: number,
): Watchable<RowOf<C>[]> {
	s.assertDeclaring("query");
	const { host, label } = s.object;
	// Plugin code may pass any table: only a handle this attempt declared is taken (its object's own table).
	const handle: unknown = table;
	if (handle instanceof NamedQueryHandle) throw tableExpected(label);
	if (!(handle instanceof TableHandle) || s.extras?.tables?.get(handle.definition.name) !== handle) {
		throw undeclaredTable(label, "query");
	}
	checkLiveQuery(handle.definition, q as unknown as Query, limit, label);
	const owner = {
		label,
		report: (error: unknown) =>
			host.report({ kind: "query_failed", object: label, query: handle.definition.name, error }),
	};
	const { rows } = handle.definition;
	// The owner's window: its value the rows themselves.
	const live = new LiveQuery({ store: handle.store, batch: host.batch }, owner, {
		kind: "rows",
		// Checked above: a positive integer.
		range: { limit: limit as number },
		present: (items) => items,
	});
	const target: LiveTarget = {
		// The query is of `handle`'s table (checked above); every column of the row is read.
		spec: { query: q as unknown as Query, table: handle.sql.table, projection: {}, owner: handle },
		// The owner's own window: nobody shares it.
		sharing: undefined,
		// A table's rows hold its columns' values: scalars and JSON.
		decode: (stored, context) => rows.decode(stored, context) as JsonValue,
	};
	s.queries = appended(s.queries, new OwnLiveQuery(live, target, owner));
	// Its rows are the table's, typed by `C`.
	return live as unknown as Watchable<RowOf<C>[]>;
}

/** `self.cache`: a cache of a table this attempt declared, loaded at activation and kept current per commit. */
export function declareCache(s: AttemptState, table: unknown, spec: object): never {
	s.assertDeclaring("cache");
	const { label } = s.object;
	// Plugin code may pass any table: only a handle this attempt declared is taken (its object's own table).
	if (!(table instanceof TableHandle) || s.extras?.tables?.get(table.definition.name) !== table) {
		throw undeclaredTable(label, "cache");
	}
	s.more().caches ??= new AttemptCaches(table.store, s.commitFeed());
	// The spec is checked against the table's columns; its rows and reads are typed by `StoreSelf.cache`'s forms.
	const { definition, sql } = table;
	return s.extras!.caches!.declare(definition, sql.table, spec as DeclaredSpec, label) as never;
}

/** `self.subscribeCommit`: calls `listener` once per adopted commit that changed any of this object's caches. */
export function declareSubscribeCommit(s: AttemptState, listener: (commit: CommitChanges) => void): void {
	s.assertDeclaring("subscribeCommit");
	s.commitFeed().listen(listener);
}

/** `self.queries`: the named queries over a table this attempt declared, one per builder. */
export function declareQueries<
	C extends Columns,
	K extends readonly string[],
	T,
	A extends { readonly [query: string]: unknown },
>(
	s: AttemptState,
	table: Table<C, K>,
	options: QueriesOptions<RowOf<C>, T>,
	builders: QueryBuilders<C, K, A>,
): { readonly [N in keyof A]: NamedQuery<T, A[N]> } {
	s.assertDeclaring("queries");
	const { label } = s.object;
	// Plugin code may pass any table: only a handle this attempt declared is taken (its object's own table).
	const handle: unknown = table;
	if (!(handle instanceof TableHandle) || s.extras?.tables?.get(handle.definition.name) !== handle) {
		throw undeclaredTable(label, "queries");
	}
	// The mapping is the plugin's, typed by the table's rows; Chord hands it decoded rows.
	const mapped = options as QueriesOptions<unknown, unknown>;
	const named = namedBuilders(label, builders).map(
		({ name, builder, args }) => [name, new OwnQuery(label, name, handle, builder, mapped, args)] as const,
	);
	// One named query per builder, typed by the mapping's items and the builders' arguments.
	return Object.fromEntries(named) as unknown as { readonly [N in keyof A]: NamedQuery<T, A[N]> };
}

/** `self.liveQuery`: a named query read live, opened once the dependencies are live. */
export function declareLiveQuery<T, A>(
	s: AttemptState,
	query: NamedQuery<T, A>,
	args: A | Watchable<A>,
	range: { readonly first: number },
): Watchable<{ rows: T[]; more: boolean }> {
	s.assertDeclaring("liveQuery");
	const { reader, source } = rowsReader(siteOf(s), query, args, range);
	s.readers = appended(s.readers, reader);
	// Its value is what `present` builds from the query's items.
	return source as unknown as Watchable<{ rows: T[]; more: boolean }>;
}

/** `self.count`: the exact number of rows of a named query, live. */
export function declareCount<T, A>(
	s: AttemptState,
	query: NamedQuery<T, A>,
	args: A | Watchable<A>,
): Watchable<number> {
	s.assertDeclaring("count");
	const { reader, source } = liveReader(siteOf(s), "count", query, args, { kind: "count" });
	s.readers = appended(s.readers, reader);
	// A count's value is its number.
	return source as unknown as Watchable<number>;
}

/** `self.list`: a list of a named query's or ordered member's rows, whole or paged, kept by its object across attempts. */
export function declareList<T, A>(
	s: AttemptState,
	name: string,
	sources: readonly (readonly [NamedQuery<T, A>, A | Watchable<A>])[] | OrderedRows<T>,
	options?: ListOptions,
): ListHandle<T> | WholeList<T> {
	s.assertDeclaring("list");
	const { host, label } = s.object;
	const pages = pagesOf(label, options);
	const source = listSource(label, sources);
	// Checked last: a list refused for another reason does not take its name.
	s.more().listed ??= new Set();
	const listed = listName(label, name, s.extras!.listed!);
	const memory = s.object.listMemory(listed);
	const serving = () => !s.token.sealed;
	const { reader, list } =
		source.kind === "ordered"
			? orderedListReader(
					orderedSite(host, label, () => s.dependencyMoved()),
					listed,
					source.member,
					pages,
					memory,
					serving,
				)
			: listReader(siteOf(s), listed, source.source, pages, memory, serving);
	s.readers = appended(s.readers, reader);
	// Its value is `{ rows, moreAfter }` of the query's items, or of the ordered member's rows.
	const value = list as unknown as Watchable<{ rows: T[]; moreAfter: boolean }>;
	return pages.kind === "whole" ? { value } : { value, more: (ctx) => list.more(ctx) };
}

/** `self.ordered`: an ordered member's implementation, fixed or over a writable input, raw or projected. */
export function declareOrdered<T extends JsonValue>(
	s: AttemptState,
	first: FollowAttach<unknown[]> | OrderedValueAttach<unknown> | Writable<unknown>,
	second?:
		| OrderedSourceOptions<unknown, JsonValue>
		| OrderedOverAttach<unknown, unknown>
		| OrderedValueOverAttach<unknown, unknown>,
	third?: OrderedSourceOptions<unknown, JsonValue>,
): OrderedRows<T> {
	s.assertDeclaring("ordered");
	const { host, label } = s.object;
	// The forms differ by their second argument: an attach after the input, else the options. Either observer's calls
	// are a value and ops on it: the source reads the ops as splices or takes it whole.
	const over = typeof second === "function";
	const attaching: OrderedAttaching = over
		? { kind: "over", over: orderedOver(first, label), attach: second as OrderedOverAttach<unknown, unknown> }
		: { kind: "fixed", attach: first as FollowAttach<unknown[]> };
	const options = over ? third : (second as OrderedSourceOptions<unknown, JsonValue> | undefined);
	const source = new OrderedSource(
		attaching,
		{
			label,
			// Its attachments run as the live object's work: no activation span, no opener mark.
			context: withAbortSignal(s.abort.signal, s.context),
			metrics: host.metrics,
			batch: host.batch,
			report: (error) => host.report({ kind: "follow_failed", object: label, error }),
		},
		options?.project,
	);
	s.more().ordered = appended(s.extras!.ordered ?? NO_ITEMS, source);
	// Its rows are the runtime's or their projections, `T`.
	return source as unknown as OrderedRows<T>;
}

/** Where this attempt's readers live. */
function siteOf(s: AttemptState): ReaderSite {
	const { host, label } = s.object;
	return readerSite(host, label, () => s.dependencyMoved());
}

/** `self.derive`: a value computed from `sources`. */
export function declareDerive<
	const S extends readonly (Watchable<unknown> | NativeWatchable<unknown>)[],
	T extends JsonValue,
>(
	s: AttemptState,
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
): Watchable<T> {
	s.assertDeclaring("derive");
	// The values are the sources' values, in order; the result is `T`.
	const derive = new Derive(sources, compute as (values: readonly unknown[]) => T, s.object.host.batch);
	s.derives = appended(s.derives, derive);
	return derive as unknown as Watchable<T>;
}

/** `self.get`: a reference to another object, bound during activation. */
export function declareGet<C extends Contract>(s: AttemptState, Type: C, params: ParamsOf<C>): Reference<C> {
	s.assertDeclaring("get");
	const { host } = s.object;
	const checked = checkParams(Type, params, s.opening);
	const binding = host.reference(Type, s.object, s.caller(), {});
	s.references = appended(s.references, { binding, contract: Type, params: checked });
	s.dependencies = appended(s.dependencies ?? NO_ITEMS, { kind: "reference", binding });
	// The binding was built from `Type`'s members.
	return binding.reference as Reference<C>;
}

/** `self.registry`: a registry's composed value, a dependency of the attempt. */
export function declareRegistry<C, V>(s: AttemptState, R: Registry<C, V>): RegistryValue<V> {
	s.assertDeclaring("registry");
	const value = s.object.host.registryRecord(R.name).value(R.version);
	s.dependencies = appended(s.dependencies ?? NO_ITEMS, { kind: "registry", value });
	// Its values are the composition as `R`'s version has it, `V`.
	return value as RegistryValue<V>;
}

/** `self.writable`: an in-process value the attempt sets; its watches end with it. */
export function declareWritable<T>(s: AttemptState, initial: T): Writable<T> {
	s.assertDeclaring("writable");
	const owner = {
		context: s.context,
		assertUsable: () => {
			if (s.token.sealed) throw s.object.ended();
		},
	};
	const writable = new WritableSource(initial, owner, s.object.host.batch);
	s.declarations().writables.push(writable);
	return writable;
}

/** `self.events`: an event source of the attempt, detached at its end. */
export function declareEvents<T>(s: AttemptState): EventSource<T> {
	s.assertDeclaring("events");
	const { object } = s;
	s.more().sourceOwner ??= {
		events: object.host.events,
		sealed: () => (s.token.sealed ? object.ended() : undefined),
	};
	const source = new OwnEventSource(s.extras!.sourceOwner!);
	s.extras!.sources = appended(s.extras!.sources ?? NO_ITEMS, source);
	// Its values are `T`: JSON the object emits, never validated (as state).
	return source as unknown as EventSource<T>;
}

/** `self.retryOn`: the wake signals its object follows after the factory returned. */
export function declareRetryOn(
	s: AttemptState,
	sources: readonly (Watchable<unknown> | NativeWatchable<unknown>)[],
): void {
	s.assertDeclaring("retryOn");
	const { retrySources } = s.declarations();
	for (const source of sources) retrySources.push(retrySource(source, s.object.label));
}

/** `self.contribute`: a value contributed to a registry while the object is live (host-lifetime local types only). */
export function declareContribute<C>(s: AttemptState, R: Registry<C, unknown>, value: Contribution<C>): void {
	s.assertDeclaring("contribute");
	const { served, label } = s.object;
	// R21: the types allow it only to host-lifetime objects; plugin code is bundled without type checks.
	if (served.kind !== "local" || !served.hostLifetime) {
		throw new Error(`${label}: self.contribute is valid only in a local type with empty params`);
	}
	const { declared } = s.declarations();
	if (declared.some(({ registry }) => registry.name === R.name)) {
		throw new Error(`${label}: registry ${R.name} is contributed to twice`);
	}
	declared.push({ registry: R as Registry<unknown, unknown>, value });
}

/** `self.open`: a native opened during activation and closed in reverse when the attempt ends. */
export function declareOpen<T>(
	s: AttemptState,
	open: (context: Context) => Promise<T>,
	close: (value: T, reason: NativeCloseReason, context: Context) => void | Promise<void>,
	options: NativeOptions,
): Native<T> {
	s.assertDeclaring("open");
	const { host, label, served } = s.object;
	const closeTimeout = options.closeTimeout ?? host.timeouts.close;
	const owner = {
		object: label,
		type: served.contract.name,
		position: s.natives.length + 1,
		context: s.context,
		telemetry: host.telemetry,
		host: host.spanHost,
		report: (error: HostError) => host.report(error),
	};
	const native = new NativeHandle(open, close, closeTimeout, owner);
	s.natives = appended(s.natives, native);
	return native;
}

/** `self.follow`: a source following another runtime's observer (plain or over a changing source), attached during activation. */
export function declareFollow<S, T>(
	s: AttemptState,
	first: FollowAttach<T> | NativeWatchable<S | undefined>,
	attach?: FollowOverAttach<S, T>,
): Watchable<T> {
	s.assertDeclaring("follow");
	const { host, label } = s.object;
	// The source holds what the runtime gives it, `T`, as Chord's JSON sources do; the forms differ by their arity.
	const attached =
		attach === undefined
			? (first as unknown as FollowAttach<JsonValue>)
			: followOver(followedOver(first, label), attach as unknown as FollowOverAttach<unknown, JsonValue>, {
					label,
					// Its later attachments run as the live object's work: no activation span, no opener mark.
					context: withAbortSignal(s.abort.signal, s.context),
					metrics: host.metrics,
					live: () => s.isLive,
					waiting: (what) => {
						if (what !== undefined || s.extras !== undefined) s.more().followWaitingFor = what;
					},
					report: (error) => host.report({ kind: "follow_failed", object: label, error }),
				});
	const owner = { label, context: s.context, ended: (end: WatchEnd) => followEnded(s, end) };
	const source = new FollowSource(attached, owner, host.batch);
	s.follows = appended(s.follows, source);
	return source as unknown as Watchable<T>;
}

/** `self.on`: registers a routine reacting to `source`. */
export function declareOn(
	s: AttemptState,
	source: Watchable<unknown> | NativeWatchable<unknown>,
	fn: (...args: never[]) => void | Promise<void>,
): void {
	s.assertDeclaring("on");
	s.more().routines ??= new Routines();
	s.extras!.routines!.on(source, fn);
}

/** `self.onLive`: registers a routine run once the attempt goes live. */
export function declareOnLive(s: AttemptState, fn: OnLiveHandler): void {
	s.assertDeclaring("onLive");
	s.more().routines ??= new Routines();
	s.extras!.routines!.onLive(fn);
}

/** `self.job`: a job of the object, once per name; its runs are admitted to the attempt's drain. */
export function declareJob<A, R, S>(
	s: AttemptState,
	definition: JobDefinition<A, R, S>,
	implementation: JobImplementation<A, R, S>,
): JobHandle<A, R, S> {
	s.assertDeclaring("job");
	const { object } = s;
	refuseAdmittedJob(s.served, object.label);
	s.more().jobs ??= new Map();
	if (s.extras!.jobs!.has(definition.name)) {
		throw new Error(`${object.label}: job "${definition.name}" is declared twice`);
	}
	if (definition.persist !== undefined) {
		s.assertPersistable(`job "${definition.name}"`);
		object.claimDocuments("chord.jobs");
		object.claimDocuments("chord.job-states");
	}
	const owner = {
		host: object.host,
		caller: s.caller(),
		context: s.context,
		signal: s.abort.signal,
		token: s.token,
		documents: object.documents,
		admit: (running: Promise<unknown>, cleanup?: () => void) => {
			s.running ??= new Map();
			s.admit(s.running, running, cleanup);
		},
		admitRun: (running: Promise<unknown>, cleanup: () => void) => {
			s.more().runs ??= new Map();
			s.admit(s.extras!.runs!, running, cleanup);
		},
	};
	// The job keeps its runs as JSON and calls the implementation with them; the handle types them again.
	const records = object.jobRecords(definition as JobDefinition<unknown, unknown, unknown>);
	const job = new Job(records, implementation as unknown as AnyJobImplementation, owner);
	s.extras!.jobs!.set(definition.name, job);
	return job as unknown as JobHandle<A, R, S>;
}
