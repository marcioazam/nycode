// Cached tables (ERNDL-1354, design §10 "Cached tables"): a table's rows in memory, current after every adopted
// commit, filed in declared indexes and ordered indexes, read synchronously. `self.cache(table, spec)` declares one in
// the table owner's factory; its spec is checked here once (cached columns, index forms over them, the table index each
// mirrors). It loads every row at activation, in one turn of the store's commit queue; from then on the commit step
// (`cache-step.ts`) reads back the rows commits change and the cache adopts them commit by commit after `COMMIT`, then
// tells its change listeners (`subscribe`), then its owner's commit listeners (`cache-commit.ts`, ERNDL-1389). A
// `where` (ERNDL-1390) keeps only the rows whose stored values hold it: a row leaving it leaves the cache. With
// `map` (ERNDL-1380) it holds the owner's record of each row instead, each record checked to keep its key, index and
// `intern` columns with the stored values; an equal record (`sameJson`) is no change. The caches of one owner share one
// interner and one commit feed.

import type { Context } from "../../context/index.ts";
import {
	ByEq,
	ByPrefix,
	bool,
	type CacheValue,
	type IndexForm,
	int,
	num,
	obj,
	opt,
	type Schema,
	str,
} from "../../contracts/index.ts";
import { formNormal, orderedNormal, whereNormal } from "../../contracts/internal.ts";
import type { ChordError } from "../../data/index.ts";
import { invalid, sameJson } from "../../data/internal.ts";
import type { JsonValue } from "../../json.ts";
import type { SqliteExecutor, SqliteValue } from "../../sqlite/index.ts";
import { chordMetrics } from "../../telemetry.ts";
import { VIEW_AT } from "../cache-commits/cache-check.ts";
import type { CommitFeed } from "../cache-commits/cache-commit.ts";
import { CacheView, type CheckScope, Overlay } from "../cache-commits/cache-overlay.ts";
import type { Column, Columns, IndexColumn, ScalarColumn } from "../columns/columns.ts";
import { checkScalar, decodeScalar, RowCodec, versionColumn } from "../columns/rows.ts";
import type { WhereNode } from "../expression/expression.ts";
import { quote, TableSql } from "../expression/sql.ts";
import type { ChordStore } from "../store.ts";
import type { TableDefinition } from "../tables/table.ts";
import { type CachedRow, CacheIndex, EqKey, mirroredIndex, type RowKey } from "./cache-index.ts";
import { OrderedIndex, type Shifts } from "./cache-ordered.ts";
import type { CacheChange, CachedTable } from "./handle.ts";
import type { Interner } from "./interner.ts";
import { cachedColumns, cacheWhere, type DeclaredSpec, loadCondition, type ScalarNames } from "./spec.ts";

/** The columns a cache's `where` may name: non-`opt` `str`, `int` or `bool` ones, never a `host(...)` one. */
export type WhereColumn<C extends Columns> = {
	[N in IndexColumn<C>]: C[N] extends { readonly host: unknown } ? never : N;
}[IndexColumn<C>];

/** The cached columns of spec `S` over columns `C`. */
export type CachedNames<C extends Columns, S> = S extends { readonly columns: readonly (infer N)[] }
	? N
	: ScalarNames<C>;

/** A change listener's subscription: one per `subscribe` call, so the same function subscribed twice is told twice. */
type Subscription = { readonly listener: (changes: readonly CacheChange[]) => void };

/**
 * A mapped cache's `map` as it calls it (a decoded row and its stored values; each record checked) and its records'
 * schema, if `map` came with one.
 */
type Mapping = {
	readonly record: (row: CachedRow, stored: { readonly [column: string]: SqliteValue }) => CachedRow;
	readonly schema: Schema | undefined;
};

/** A scalar column's schema by its type. */
const SCALARS = { str: () => str(), int: () => int(), num: () => num(), bool: () => bool() };

/** The rows a load reads per statement: bounds a load's transient memory (every row is read, page by page). */
const LOAD_PAGE = 1000;

/** The bytes one array slot takes (a pointer): what a splice moves per slot. */
const SLOT_BYTES = 8;

/**
 * One cache of a table, owned by the attempt that declared it: its rows (or the owner's records of them) by row key,
 * its indexes and ordered indexes, the overlay of a commit group not adopted yet, and its change listeners; its key,
 * index and `intern` text values are interned in the owner's interner. Read anywhere on its host; written only by
 * `load` and `adopt`.
 */
export class TableCache implements CachedTable<CachedRow, object> {
	/** The table's SQL name. */
	readonly table: string;
	readonly label: string;
	/** The cached columns, in the table's order. */
	readonly columns: readonly Column[];
	/** The table's key columns, in order. */
	readonly key: readonly string[];
	/** Its indexes and ordered indexes, as an overlay records a change in them. */
	readonly filings: readonly (CacheIndex | OrderedIndex)[];
	/**
	 * Its `where` and its indexes' and ordered indexes' forms (by name) in normal form: what a `cached` member's facts
	 * are compared to.
	 */
	readonly forms: {
		readonly where: JsonValue;
		readonly indexes: ReadonlyMap<string, JsonValue>;
		readonly ordered: ReadonlyMap<string, JsonValue>;
	};
	readonly #definition: TableDefinition;
	readonly #sql: TableSql;
	readonly #names: ReadonlySet<string>;
	/** The columns a write must assign to change what it holds: the cached ones and the `where`'s. */
	readonly #reads: ReadonlySet<string>;
	/** Its `where`: each column with its value and the value as stored (a row is kept when it stores every one). */
	readonly #where: readonly { readonly column: Column; readonly value: CacheValue; readonly stored: SqliteValue }[];
	/** The load's condition: the `where`'s terms; none without one. */
	readonly #loadWhere: WhereNode | undefined;
	/** The key columns the load pages by: those the `where` doesn't fix (all of them when it fixes every one). */
	readonly #loadOrder: readonly string[];
	/** The `where` as `[column, value]` pairs, values stored: the condition an index's SQL read and a selection add. */
	readonly heldTerms: readonly (readonly [column: string, value: SqliteValue])[];
	readonly #codec: RowCodec;
	readonly #keyColumns: readonly Column[];
	/**
	 * The text fields whose values are interned (`InternedField`): the key's, the equality and prefix columns of its
	 * indexes and the spec's `intern` (an `opt(...)` one read by own presence), and the `where`'s cached `str` columns
	 * (shared only where the row's own field keeps the value).
	 */
	readonly #interned: readonly InternedField[];
	/** The owner's record of a row (`map`, checked) and the records' schema; none: rows as read. */
	readonly #map: Mapping | undefined;
	readonly #interner: Interner;
	readonly #rows = new Map<RowKey, CachedRow>();
	readonly #indexes: ReadonlyMap<string, CacheIndex>;
	readonly #ordered: ReadonlyMap<string, OrderedIndex>;
	/** The cached columns' physical names: the columns and each `json(...)` one's version. */
	readonly #physical: readonly string[];
	/**
	 * What the load and the read-back select: the physical columns and the `where`'s uncached columns (for the
	 * check).
	 */
	readonly #selected: readonly string[];
	/** The read-back of the rows of a commit's changed keys, bound as one JSON array, in the commit step. */
	readonly readBack: string;
	/** Its owner's commit listeners (`self.subscribeCommit`), told after its own listeners. */
	readonly commits: CommitFeed;
	#overlay: Overlay | undefined;
	readonly #subscriptions = new Set<Subscription>();
	/** Where a throwing listener's error goes (its host's `onError`), from its load on: only a loaded cache is told. */
	#report: ((error: unknown) => void) | undefined;
	/** Set once its attempt ended: reads throw it, and a load under way stops. */
	#ended: ChordError | undefined;

	/**
	 * Checks `spec` against table `definition`, stored as `table` (its SQL name; declaration policy: JavaScript callers
	 * reach every check); `interner` and `commits` are its owner's. A reload's staging makes one to check a spec, and
	 * loads none.
	 */
	constructor(
		definition: TableDefinition,
		table: string,
		spec: DeclaredSpec,
		interner: Interner,
		commits: CommitFeed,
		label: string,
	) {
		const sql = new TableSql(table, definition.columns, definition.rows.physical, definition.key);
		this.table = table;
		this.label = `${label}: cache of "${definition.name}"`;
		this.#definition = definition;
		this.#sql = sql;
		this.#interner = interner;
		this.commits = commits;
		this.columns = cachedColumns(definition, spec, this.label);
		this.#names = new Set(this.columns.map(({ name }) => name));
		this.#where = cacheWhere(definition, spec.where, `${this.label}: where`);
		this.#reads = new Set([...this.#names, ...this.#where.map(({ column }) => column.name)]);
		this.#loadWhere = loadCondition(this.#where);
		this.heldTerms = this.#where.map(({ column, stored }) => [column.name, stored] as const);
		this.key = definition.key;
		this.#keyColumns = definition.key.map((name) => definition.byName.get(name)!);
		this.#codec = new RowCodec(this.columns, definition.key, definition.name);
		this.#physical = [
			...this.columns.map(({ name }) => name),
			...this.columns.filter(({ type }) => type === "json").map(({ name }) => versionColumn(name)),
		];
		const whereColumns = this.#where.map(({ column }) => column);
		this.#selected = [
			...this.#physical,
			...whereColumns.map(({ name }) => name).filter((name) => !this.#names.has(name)),
		];
		this.readBack = sql.getManyColumns(this.#selected);
		// The load pages through the rows the `where` keeps in key order: by an index of its columns, then the key's
		// other columns (a key column it fixes orders nothing; with every key column fixed, at most one row).
		const free = definition.key.filter((name) => !whereColumns.some((column) => column.name === name));
		this.#loadOrder = free.length > 0 ? free : definition.key;
		if (whereColumns.length > 0) this.#mirror(whereColumns, free, `${this.label}: where`);
		const select = `SELECT ${this.#physical.map(quote).join(", ")} FROM ${quote(sql.table)}`;
		this.#indexes = this.#compileIndexes(spec, select);
		this.#ordered = this.#compileOrdered(spec, select);
		this.filings = [...this.#indexes.values(), ...this.#ordered.values()];
		this.forms = {
			where: whereNormal(spec.where),
			indexes: new Map(Object.entries(spec.indexes ?? {}).map(([name, form]) => [name, formNormal(form)])),
			ordered: new Map(Object.entries(spec.ordered ?? {}).map(([name, form]) => [name, orderedNormal(form)])),
		};
		// Order columns are left out unless `intern` lists them: they form no key, so a shared string would save only their
		// duplicated text.
		const interned = new Set(definition.key);
		for (const form of Object.values(spec.indexes ?? {})) {
			for (const column of form.kind === "eq" ? form.columns : [form.column, ...form.eq]) interned.add(column);
		}
		for (const { by } of Object.values(spec.ordered ?? {})) for (const column of by.columns) interned.add(column);
		for (const column of this.#internedColumns(spec)) interned.add(column);
		const fields: InternedField[] = [...interned]
			.map((name) => definition.byName.get(name)!)
			.filter(({ type }) => type === "str")
			.map(({ name, optional }) => ({ kind: "routed", name, optional }));
		// A cached `str` column of the `where` holds one value in every row: one string for all of them. A record
		// need not keep it: only a field that is the record's own and holds that value is shared.
		for (const { column, value } of this.#where) {
			if (column.type === "str" && this.#names.has(column.name) && !interned.has(column.name)) {
				fields.push({ kind: "where", name: column.name, value: value as string });
			}
		}
		this.#interned = fields;
		this.#map = spec.map === undefined ? undefined : this.#mapping(spec.map, spec);
	}

	get(key: object): CachedRow | undefined {
		this.#assertLive();
		const rowKey = this.keyOfKey(key);
		return rowKey === undefined ? undefined : this.#rows.get(rowKey);
	}

	/** Index `name`; an unknown one is refused (`invalid/args`). */
	index(name: string): CacheIndex {
		const index = this.#indexes.get(name);
		if (index === undefined) throw invalid("args", `${this.label}: no index "${name}"`);
		return index;
	}

	/** Ordered index `name`; an unknown one is refused (`invalid/args`). */
	ordered(name: string): OrderedIndex {
		const ordered = this.#ordered.get(name);
		if (ordered === undefined) throw invalid("args", `${this.label}: no ordered index "${name}"`);
		return ordered;
	}

	get size(): number {
		this.#assertLive();
		return this.#rows.size;
	}

	/** Every adopted row: its rows map's own iterator (no copy). */
	rows(): IterableIterator<CachedRow> {
		this.#assertLive();
		return this.adoptedRows();
	}

	/**
	 * The schema of its rows: an `obj(...)` of the cached columns by type, without their defaults, or its records' as
	 * `map` came with it (what a `cached` member's facts declare for it); `undefined`: a mapped cache without one.
	 */
	rowSchema(): Schema | undefined {
		if (this.#map !== undefined) return this.#map.schema;
		const properties = this.columns.map((column) => {
			const schema = column.type === "json" ? (column.json.schema as Schema) : SCALARS[column.type]();
			return [column.name, column.optional ? opt(schema) : schema] as const;
		});
		return obj(Object.fromEntries(properties));
	}

	/** How many distinct values its owner's interner holds (shared by the owner's caches). */
	get interned(): number {
		return this.#interner.size;
	}

	/** The adopted row of `key`. */
	adopted(key: RowKey): CachedRow | undefined {
		return this.#rows.get(key);
	}

	/** Its adopted rows, as a view without a group's overlay reads them: without `rows`'s liveness check. */
	adoptedRows(): IterableIterator<CachedRow> {
		return this.#rows.values();
	}

	/** The row keys of its adopted rows, as a view through a group's overlay walks them. */
	adoptedKeys(): IterableIterator<RowKey> {
		return this.#rows.keys();
	}

	/** Whether row key `key` has an adopted row. */
	hasAdopted(key: RowKey): boolean {
		return this.#rows.has(key);
	}

	/**
	 * The number of adopted rows, as a view through a group's overlay counts from it: without `size`'s liveness check
	 * (the view checks its own scope).
	 */
	get adoptedSize(): number {
		return this.#rows.size;
	}

	/**
	 * Whether any of `columns` is in its `where`: a bulk write assigning one may move rows in or out, so it selects
	 * every key its condition matches; one assigning none selects only the kept rows' (`heldTerms`).
	 */
	assignsWhere(columns: readonly string[]): boolean {
		return this.#where.some(({ column }) => columns.includes(column.name));
	}

	/** Whether any of `columns` is cached or in its `where`: an `update` assigning none changes nothing it holds. */
	caches(columns: readonly string[]): boolean {
		return columns.some((column) => this.#reads.has(column));
	}

	/** Whether it keeps the read-back row `stored`: the row stores every value of its `where` (before any decode). */
	holds(stored: { readonly [column: string]: SqliteValue }): boolean {
		const where = this.#where;
		for (let at = 0; at < where.length; at++) if (stored[where[at]!.column.name] !== where[at]!.stored) return false;
		return true;
	}

	/** The row key of a key object (`get`'s); `undefined` when a text part is held by no row. */
	keyOfKey(key: object): RowKey | undefined {
		// The key's columns as the table's types give them: strings and integers.
		const fields = key as { readonly [column: string]: string | number };
		if (this.#keyColumns.length === 1) return fields[this.#keyColumns[0]!.name];
		return this.#composite((at) => fields[this.#keyColumns[at]!.name]!);
	}

	/** The row key of a key's stored values in key order (a step's changed key); `undefined` as for `keyOfKey`. */
	keyOfParams(params: readonly SqliteValue[]): RowKey | undefined {
		// Key columns are `str` or `int`: their stored values are strings and numbers.
		if (this.#keyColumns.length === 1) return params[0] as RowKey;
		return this.#composite((at) => params[at] as string | number);
	}

	/**
	 * The row key of a change to `after` (`undefined`: a deletion) whose key's stored values gave `known`
	 * (`keyOfParams`): for a key of one column the row's own value, interned (the rows' map holds it); for several,
	 * `known` when its text parts were all held, else made from `after` (a new row's: interned now).
	 */
	keyOfChange(known: RowKey | undefined, after: CachedRow | undefined): RowKey {
		if (after === undefined) return known!;
		return this.#keyColumns.length === 1 ? this.keyOfRow(after) : (known ?? this.keyOfRow(after));
	}

	/** The row key of `row`, whose text values are interned. */
	keyOfRow(row: CachedRow): RowKey {
		if (this.#keyColumns.length === 1) return row[this.#keyColumns[0]!.name] as RowKey;
		return this.#composite((at) => row[this.#keyColumns[at]!.name] as string | number)!;
	}

	/** A composite row key: each part a text value's interned number or an integer's digits, joined by `.`. */
	#composite(value: (at: number) => string | number): RowKey | undefined {
		let key = "";
		for (let at = 0; at < this.#keyColumns.length; at++) {
			const part = value(at);
			const text = typeof part === "string" ? this.#interner.id(part)?.toString(36) : String(part);
			if (text === undefined) return undefined;
			key += `${at === 0 ? "" : "."}${text}`;
		}
		return key;
	}

	/**
	 * A stored row of the cached columns as the cache holds it, not yet interned: the row, or the owner's record of it
	 * (`map`). One the code cannot read throws; so does a record that does not keep a key, index or intern field's
	 * value.
	 */
	recordOf(stored: { readonly [column: string]: SqliteValue }, context: Context): CachedRow {
		const row = this.#codec.decode(stored, context);
		return this.#map === undefined ? row : this.#map.record(row, stored);
	}

	/**
	 * Interns `row`'s key, index and `intern` values (a record keeps them under the columns' names), held by the row
	 * from now on (`release` lets go of them). The row is a fresh one Chord decoded or `map` made: its values are swapped
	 * for the equal interned strings before anyone keeps it.
	 */
	intern(row: CachedRow): void {
		const fields = row as { [column: string]: unknown };
		const interned = this.#interned;
		for (let at = 0; at < interned.length; at++) {
			const field = interned[at]!.name;
			const value = internedText(row, interned[at]!);
			if (value === undefined) continue;
			const shared = this.#interner.acquire(value);
			try {
				fields[field] = shared;
			} catch (error) {
				// A record whose fields are not writable (a frozen one): it holds nothing, and its load or commit fails.
				this.#interner.release(shared);
				this.#releaseFirst(row, at);
				throw new Error(`${this.label}: map's record does not let its field "${field}" be written`, {
					cause: error,
				});
			}
		}
	}

	/** Lets go of `row`'s interned values (`intern`'s holds). */
	release(row: CachedRow): void {
		this.#releaseFirst(row, this.#interned.length);
	}

	/** Lets go of the interned values of `row`'s first `count` interned fields. */
	#releaseFirst(row: CachedRow, count: number): void {
		for (let at = 0; at < count; at++) {
			const value = internedText(row, this.#interned[at]!);
			if (value !== undefined) this.#interner.release(value);
		}
	}

	/** Whether two rows of the cache hold the same values: in every cached column, or in every field of a record. */
	same(a: CachedRow, b: CachedRow): boolean {
		if (this.#map !== undefined) return sameJson(a, b);
		for (const column of this.columns) {
			const x = a[column.name];
			const y = b[column.name];
			if (x !== y && (column.type !== "json" || !sameJson(x, y))) return false;
		}
		return true;
	}

	/** The overlay of the commit group in `transaction`: made for it, replacing one of another (rolled-back) group. */
	overlayFor(transaction: SqliteExecutor): Overlay {
		if (this.#overlay?.transaction !== transaction) this.#overlay = new Overlay(transaction);
		return this.#overlay;
	}

	/** The overlay of the group in `transaction`, if it has one. */
	overlayAt(transaction: SqliteExecutor): Overlay | undefined {
		return this.#overlay?.transaction === transaction ? this.#overlay : undefined;
	}

	/** The group in `transaction` rolled back or was refused: its overlay goes. */
	dropOverlay(transaction: SqliteExecutor): void {
		if (this.#overlay?.transaction === transaction) this.#overlay = undefined;
	}

	/** A view through the overlay of the group in `transaction`, valid while `scope` is open (a step check's `read`). */
	[VIEW_AT](transaction: SqliteExecutor, scope: CheckScope): CacheView {
		this.#assertLive();
		return new CacheView(this, this.overlayAt(transaction), scope);
	}

	/**
	 * Adopts one commit's `changes` (made in its step): a row whose routing an index reads is unchanged takes its old
	 * row's place there, any other is unfiled from the entries of before and filed in those of after; before's interned
	 * values are let go of; its group's overlay goes. Counts the splices and the bytes they moved. Its listeners are
	 * told by `tell`, once every cache of the commit adopted.
	 */
	adopt(changes: readonly CacheChange[], context: Context): void {
		const shifts: Shifts = { splices: 0, slots: 0 };
		for (const { key, before, after } of changes) {
			if (before !== undefined && after !== undefined) {
				for (const index of this.#indexes.values()) index.replace(key, before, after);
				for (const ordered of this.#ordered.values()) ordered.replace(before, after, shifts);
				this.release(before);
				this.#rows.set(key, after);
				continue;
			}
			if (before !== undefined) {
				for (const index of this.#indexes.values()) index.unfile(key, before);
				for (const ordered of this.#ordered.values()) ordered.unfile(before, shifts);
				this.release(before);
				this.#rows.delete(key);
				continue;
			}
			this.#rows.set(key, after!);
			for (const index of this.#indexes.values()) index.file(key, after!);
			for (const ordered of this.#ordered.values()) ordered.file(after!, shifts);
		}
		// Every step of its group ran before `COMMIT`: none reads the overlay any more, and the next step is of a group
		// whose turn comes after this adoption.
		this.#overlay = undefined;
		if (this.#ordered.size > 0) {
			const metrics = chordMetrics(context.telemetry.metrics);
			metrics.counter("chord.cache.splices").add(shifts.splices);
			metrics.counter("chord.cache.bytes_moved").add(shifts.slots * SLOT_BYTES);
		}
	}

	/**
	 * Tells its listeners one adopted commit's `changes`, inside its publication. A listener subscribed meanwhile hears
	 * from the next commit on, one removed meanwhile is not called; one that throws is removed and reported.
	 */
	tell(changes: readonly CacheChange[]): void {
		if (this.#subscriptions.size === 0) return;
		for (const subscription of [...this.#subscriptions]) {
			if (!this.#subscriptions.has(subscription)) continue;
			try {
				subscription.listener(changes);
			} catch (error) {
				// As a throwing watch listener: it ends, and the commit (adopted already) stands.
				this.#subscriptions.delete(subscription);
				this.#report!(error);
			}
		}
	}

	/** Calls `listener` with each adopted commit's changes, until the returned removal or its attempt's end. */
	subscribe(listener: (changes: readonly CacheChange[]) => void): () => void {
		this.#assertLive();
		const subscription: Subscription = { listener };
		this.#subscriptions.add(subscription);
		return () => {
			this.#subscriptions.delete(subscription);
		};
	}

	/**
	 * Loads every row in key order, a page at a time, in one turn of the store's commit queue (no commit lands between a
	 * read and its adoption), each ordered entry sorted once at the end; then takes its place in the store's caches,
	 * in the same synchronous section as its last check of its attempt's end: every later commit's step keeps it
	 * current, and a listener that throws is reported to `report`. Its attempt's end stops it at the turn's start or at
	 * a page and throws that end; a failure throws (its activation fails `broken`).
	 */
	async load(store: ChordStore, report: (error: unknown) => void, context: Context): Promise<void> {
		this.#report = report;
		const sql = this.#sql;
		const order = { columns: this.#loadOrder, direction: "asc" } as const;
		await store.inLine(async () => {
			let loaded = 0;
			let after: SqliteValue[] | undefined;
			for (;;) {
				this.#assertLive();
				const statement = sql.select(this.#loadWhere, order, after, LOAD_PAGE, this.#selected);
				const page = await store.read(
					(executor) => executor.all<{ [column: string]: SqliteValue }>(statement.sql, ...statement.params),
					context,
				);
				this.#assertLive();
				for (const stored of page) this.#file(this.recordOf(stored, context));
				loaded += page.length;
				if (page.length < LOAD_PAGE) break;
				const last = page.at(-1)!;
				after = order.columns.map((column) => last[column]!);
			}
			for (const ordered of this.#ordered.values()) ordered.settle();
			chordMetrics(context.telemetry.metrics).counter("chord.cache.loaded").add(loaded);
			store.caches.register(this);
		}).done;
	}

	/** A loaded row put in place: interned, held by its key, filed (unsorted in its ordered entries). */
	#file(row: CachedRow): void {
		this.intern(row);
		const key = this.keyOfRow(row);
		this.#rows.set(key, row);
		for (const index of this.#indexes.values()) index.file(key, row);
		for (const ordered of this.#ordered.values()) ordered.load(row);
	}

	/**
	 * Its attempt ended: `store`'s commits keep it current no more, a load under way stops, its listeners are dropped,
	 * and reads and `subscribe` throw `error`.
	 */
	end(store: ChordStore, error: ChordError): void {
		this.#ended = error;
		this.#overlay = undefined;
		this.#subscriptions.clear();
		store.caches.unregister(this);
	}

	/** The spec's `intern` columns, checked: cached `str` columns (declaration policy). */
	#internedColumns(spec: DeclaredSpec): readonly string[] {
		const listed = spec.intern ?? [];
		if (!Array.isArray(listed)) throw new Error(`${this.label}: intern is an array of column names`);
		for (const name of listed) {
			if (this.#cachedColumn(name, `${this.label}: intern`).type !== "str") {
				throw new Error(`${this.label}: intern: column "${name}" is not a str() column`);
			}
		}
		return listed;
	}

	/**
	 * The owner's `map` as the cache calls it: each record checked to keep the key's, every index's (their columns,
	 * prefix, `eq`, `where` and order) and every `intern` column's fields under the column's name with the stored value
	 * (decoded for the comparison: never the row `map` was handed, which it could have changed), so the indexes file what
	 * their SQL reads find and `intern` shares what it names (declaration policy the types cannot express: a few
	 * comparisons per row).
	 */
	#mapping(map: (row: CachedRow) => CachedRow, spec: DeclaredSpec): Mapping {
		if (typeof map !== "function") throw new Error(`${this.label}: map is a function from a row to its record`);
		const routed = new Set([...this.key, ...(spec.intern ?? [])]);
		for (const form of Object.values(spec.indexes ?? {})) {
			for (const column of form.kind === "eq" ? form.columns : [form.column, ...form.eq]) routed.add(column);
			for (const column of Object.keys(form.where ?? {})) routed.add(column);
		}
		for (const { by, order } of Object.values(spec.ordered ?? {})) {
			for (const column of [...by.columns, ...Object.keys(by.where ?? {}), ...order]) routed.add(column);
		}
		// Key, index and intern columns are scalar ones (never `json(...)` or `host(...)`).
		const columns = [...routed].map((name) => this.#definition.byName.get(name)! as ScalarColumn);
		const record = (row: CachedRow, stored: { readonly [column: string]: SqliteValue }): CachedRow => {
			const mapped = map(row);
			for (const column of columns) {
				const value = stored[column.name]!;
				const held = value === null ? undefined : decodeScalar(column, value);
				const kept = valueIn(mapped, column.name, column.optional);
				if (kept !== held) {
					throw new Error(
						`${this.label}: map's record holds ${JSON.stringify(kept)} in "${column.name}", ` +
							`the row ${JSON.stringify(held)}: a key, index or intern field keeps the row's value under its name`,
					);
				}
			}
			return mapped;
		};
		return { record, schema: spec.schema };
	}

	#assertLive(): void {
		if (this.#ended !== undefined) throw this.#ended;
	}

	/** `#assertLive` as its indexes call it (one function per cache, not per index). */
	readonly #live = (): void => this.#assertLive();

	#compileIndexes(spec: DeclaredSpec, select: string): ReadonlyMap<string, CacheIndex> {
		return new Map(
			Object.entries(spec.indexes ?? {}).map(([name, form]) => {
				const what = `${this.label}: index "${name}"`;
				const { equal, prefix } = this.#formColumns(form, what);
				const eq = this.#eqKey(equal, form.where, what);
				const mirrors = this.#mirror(equal, prefix === undefined ? [] : [prefix.name], what);
				return [name, new CacheIndex(name, form, mirrors, eq, this.#interner, select, this.#live)] as const;
			}),
		);
	}

	/** A form's equality columns and, for a `byPrefix`, its prefix column, checked. */
	#formColumns(form: IndexForm, what: string): { readonly equal: Column[]; readonly prefix: Column | undefined } {
		if (form instanceof ByEq) {
			const equal = this.#indexColumns(form.columns, what);
			if (equal.length === 0) throw new Error(`${what}: byEq needs a column`);
			return { equal, prefix: undefined };
		}
		if (!(form instanceof ByPrefix)) throw new Error(`${what}: expected byEq(...) or byPrefix(...)`);
		const [prefix] = this.#indexColumns([form.column], what);
		if (prefix!.type !== "str") throw new Error(`${what}: byPrefix's column "${prefix!.name}" is not a str()`);
		const equal = this.#indexColumns(form.eq, `${what}: eq`);
		if (equal.some(({ name }) => name === prefix!.name)) {
			throw new Error(`${what}: the prefix column "${prefix!.name}" is also an eq column`);
		}
		return { equal, prefix };
	}

	#compileOrdered(spec: DeclaredSpec, select: string): ReadonlyMap<string, OrderedIndex> {
		const definition = this.#definition;
		return new Map(
			Object.entries(spec.ordered ?? {}).map(([name, form]) => {
				const what = `${this.label}: ordered index "${name}"`;
				if (!(form.by instanceof ByEq)) throw new Error(`${what}: expected by: byEq(...)`);
				const direction = form.direction ?? "asc";
				if (direction !== "asc" && direction !== "desc") {
					throw new Error(`${what}: direction "asc" or "desc", not ${JSON.stringify(direction)}`);
				}
				const by = this.#indexColumns(form.by.columns, what);
				if (by.length === 0) throw new Error(`${what}: by: byEq needs a column`);
				const declared = this.#indexColumns(form.order, `${what}: order`);
				// The key ends the order (total), and a column the entry fixes orders nothing within it.
				const names = [...declared.map(({ name }) => name), ...definition.key];
				const order = [...new Set(names)]
					.filter((column) => !by.some(({ name }) => name === column))
					.map((column) => ({ name: column, text: definition.byName.get(column)!.type === "str" }));
				const mirrors = this.#mirror(
					by,
					order.map(({ name }) => name),
					what,
				);
				const eq = this.#eqKey(by, form.by.where, what);
				return [name, new OrderedIndex(name, mirrors, eq, order, direction, select, this.#live)];
			}),
		);
	}

	/**
	 * `names` checked as columns of an index: cached, non-`opt` `str`, `int` or `bool` (an index column of the table),
	 * none twice.
	 */
	#indexColumns(names: readonly string[], what: string): Column[] {
		if (!Array.isArray(names)) throw new Error(`${what}: expected column names`);
		if (new Set(names).size !== names.length) throw new Error(`${what}: a column occurs twice`);
		return names.map((name) => {
			const column = this.#cachedColumn(name, what);
			if (column.optional || column.type === "num" || column.type === "json") {
				throw new Error(`${what}: column "${name}" is not a non-opt str(), int() or bool() column`);
			}
			return column;
		});
	}

	/** The cached column `name`; an uncached or unknown one is refused. */
	#cachedColumn(name: string, what: string): Column {
		if (typeof name !== "string" || !this.#names.has(name)) {
			throw new Error(`${what}: column ${JSON.stringify(name)} is not cached`);
		}
		return this.#definition.byName.get(name)!;
	}

	/** The equality part of a form, its `where` checked: cached scalar columns, values of their types. */
	#eqKey(columns: readonly Column[], where: unknown, what: string): EqKey {
		if (where !== undefined && (typeof where !== "object" || where === null)) {
			throw new Error(`${what}: where is an object of column values`);
		}
		// Its values in their stored form (a lone surrogate as U+FFFD): what a row holds and its SQL read binds.
		const checked = Object.entries(where ?? {}).map(([name, value]) => {
			const column = this.#cachedColumn(name, `${what}: where`);
			if (column.type === "json") throw new Error(`${what}: where: column "${name}" is a json(...) column`);
			return [name, checkScalar(column.type, value, `${what}: where: column "${name}"`)] as const;
		});
		return new EqKey(columns, Object.fromEntries(checked), this.heldTerms, this.#interner);
	}

	/** The table index a form mirrors (its SQL read uses it); none is refused, naming the columns it needs. */
	#mirror(leading: readonly Column[], then: readonly string[], what: string): string {
		const names = leading.map(({ name }) => name);
		const found = mirroredIndex(this.#definition, names, then);
		if (found !== undefined) return found;
		const needed = [names.join(", "), then.join(", ")].filter((part) => part !== "").join(", then ");
		throw new Error(`${what}: no table index starts with ${needed} (declare one in the table's indexes)`);
	}
}

/**
 * A text field a cache interns: a routed one (the key's, an index's, `intern`'s; an `opt(...)` one read by own
 * presence), or a cached `str` column of the `where` (`value`), shared only where the row's own field holds that value.
 */
type InternedField =
	| { readonly kind: "routed"; readonly name: string; readonly optional: boolean }
	| { readonly kind: "where"; readonly name: string; readonly value: string };

/**
 * The text `row` holds in interned field `field`; `undefined`: none to share (an absent value, a record's other
 * field).
 */
function internedText(row: CachedRow, field: InternedField): string | undefined {
	if (field.kind === "routed") return valueIn(row, field.name, field.optional) as string | undefined;
	return Object.hasOwn(row, field.name) && row[field.name] === field.value ? field.value : undefined;
}

/**
 * `row`'s value in `column`: an `opt(...)` column's only as `row`'s own property, absent when `NULL` (never a member
 * `row` inherits, as `constructor`).
 */
function valueIn(row: CachedRow, column: string, optional: boolean): unknown {
	return optional && !Object.hasOwn(row, column) ? undefined : row[column];
}
