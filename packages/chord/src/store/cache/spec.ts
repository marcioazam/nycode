// A cache's declared spec (ERNDL-1354, design §10): what `self.cache` takes, as types and as JavaScript callers are checked — the cached columns, the rows kept (`where`), the interned text columns, the indexes and ordered indexes, and a mapped cache's record checked against its schema.

import type {
	ByEq,
	ByPrefix,
	CacheValue,
	IndexForm,
	Optional,
	OrderedForm,
	Schema,
	Static,
	StringSchema,
} from "../../contracts/index.ts";
import type { SqliteValue } from "../../sqlite/index.ts";
import type { Column, Columns, IndexColumn, RowOf } from "../columns/columns.ts";
import { checkScalar, toSqlite } from "../columns/rows.ts";
import type { WhereNode } from "../expression/expression.ts";
import type { KeyOf, TableDefinition } from "../tables/table.ts";
import type { CachedNames, WhereColumn } from "./cache.ts";
import type { CachedRow } from "./cache-index.ts";
import type { OrderedFormOf } from "./cache-ordered.ts";
import type { CachedTable, ValuesOf } from "./handle.ts";

/** The text columns `intern` may name: `str()` ones, `opt(...)` or not (never a `json(...)` or `host(...)` one). */
export type TextColumn<C extends Columns> = {
	[N in keyof C]: C[N] extends
		| { readonly json: unknown }
		| { readonly host: unknown }
		| { readonly schema: { readonly json: unknown } }
		? never
		: C[N] extends StringSchema | Optional<StringSchema>
			? N
			: never;
}[keyof C] &
	string;

/** The text columns a `byPrefix` may name: non-`opt` `str` ones (an index column). */
export type PrefixColumn<C extends Columns> = TextColumn<C> & IndexColumn<C>;

/** The index forms a cache over columns `C` may declare: over index columns of the table (among fields `F`). */
export type IndexFormOf<C extends Columns, F extends string = keyof C & string> =
	| ByEq<readonly (IndexColumn<C> & F)[]>
	| ByPrefix<PrefixColumn<C> & F, readonly (IndexColumn<C> & F)[]>;

/**
 * A cache's `where`: the values non-`opt` `str`, `int` or `bool` columns of the table (never a `host(...)` one) hold
 * in every row the cache keeps, cached or not (an uncached one is read for the check only).
 */
export type CacheWhere<C extends Columns> = {
	readonly [N in keyof C]?: N extends WhereColumn<C> ? RowOf<C>[N] : never;
};

/** What `self.cache` takes: the cached columns, the rows kept, the indexes and the ordered indexes over them. */
export type CacheSpec<C extends Columns> = {
	/** The cached columns: every scalar one by default (a `json(...)` one only when listed; never a `host(...)` one). */
	readonly columns?: readonly (keyof C & string)[];
	/** Only the rows holding these values are kept: one leaving them leaves the cache. */
	readonly where?: CacheWhere<C>;
	/** Cached text columns whose values are interned besides the key's and the indexes' (small enums, people's ids). */
	readonly intern?: readonly TextColumn<C>[];
	/** None: a spec with `map` is a `MappedSpec`. */
	readonly map?: undefined;
	/** Indexes by name: `byEq(...)` or `byPrefix(...)` over cached index columns. */
	readonly indexes?: { readonly [name: string]: IndexFormOf<C> };
	/** Ordered indexes by name: per `byEq` entry, its rows in `order`. */
	readonly ordered?: { readonly [name: string]: OrderedFormOf<C> };
};

/**
 * What `self.cache` takes with `map` (the owner's compact record of each row): the columns read back (`N`, every
 * scalar one by default), `map` from such a row to its record (`M`), more text columns to intern, and the indexes and
 * ordered indexes over the record's fields; `schema`, the record's (needed only to implement a `cached` member), comes
 * beside it (`StoreSelf.cache`). A record holds the key, every column an index or ordered index reads (its columns,
 * prefix, `eq`, `where`, order) and every `intern` column under the column's name with the row's value: the indexes
 * mirror table indexes, so they file what SQL reads, and `intern` shares what it names.
 */
export type MappedSpec<C extends Columns, N extends keyof C & string, M, I, O> = {
	/** The columns read back and handed to `map`: every scalar one by default (a `json(...)` one only when listed). */
	readonly columns?: readonly N[];
	/** Only the rows holding these values are kept (checked on the stored row: `map` never sees another). */
	readonly where?: CacheWhere<C>;
	/**
	 * The record of a row: pure, synchronous, a fresh plain object per call whose top-level fields are writable (the
	 * cache interns them in place), plain data with no other record in it.
	 */
	readonly map: (row: Readonly<Pick<RowOf<C>, N & keyof RowOf<C>>>) => M;
	/**
	 * Text columns read back whose values are interned besides the key's and the indexes': the record keeps each under
	 * the column's name with the row's value.
	 */
	readonly intern?: readonly NoInfer<N & TextColumn<C>>[];
	/** Indexes by name over the record's fields (columns of the table, read back). */
	readonly indexes?: I;
	/** Ordered indexes by name over the record's fields. */
	readonly ordered?: O;
};

/** A spec as Chord checks it, whatever its table's columns: what every `CacheSpec` and `MappedSpec` is. */
export type DeclaredSpec = {
	readonly columns?: readonly string[];
	readonly where?: { readonly [column: string]: CacheValue };
	readonly map?: (row: CachedRow) => CachedRow;
	readonly schema?: Schema;
	readonly intern?: readonly string[];
	readonly indexes?: { readonly [name: string]: IndexForm };
	readonly ordered?: { readonly [name: string]: OrderedForm };
};

/** The columns cached by default: every column but `json(...)` ones (`opt(...)` or not) and `host(...)` ones. */
export type ScalarNames<C extends Columns> = {
	[N in keyof C]: C[N] extends
		| { readonly json: unknown }
		| { readonly host: unknown }
		| { readonly schema: { readonly json: unknown } }
		? never
		: N;
}[keyof C];

/** A cached row of spec `S` over columns `C`: its cached columns, typed as table reads type them. */
export type CachedRowOf<C extends Columns, S> = Pick<RowOf<C>, CachedNames<C, S> & keyof RowOf<C>>;

/**
 * Whether every value of type `M` is one of type `T` with no field `T` does not declare, at any depth: each member of
 * a union `M` fits some member of `T`, an array's elements fit, an object holds no key `T`'s object lacks and every key
 * `T`'s object requires, each field fitting. `true` or `false`.
 */
export type FitsExactly<M, T> = [M extends unknown ? (FitsSome<M, T> extends true ? never : M) : never] extends [never]
	? true
	: false;

/** Whether `M` (one member) fits some member of `T`. */
type FitsSome<M, T> = [T extends unknown ? (Fits<M, T> extends true ? T : never) : never] extends [never]
	? false
	: true;

/** Whether `M` (one member) fits `T` (one member); anything fits `unknown` (an unrestricted schema). */
type Fits<M, T> = unknown extends T
	? true
	: M extends readonly (infer E)[]
		? T extends readonly (infer F)[]
			? FitsExactly<E, F>
			: false
		: M extends object
			? T extends object
				? FitsObject<M, T>
				: false
			: [M] extends [T]
				? true
				: false;

/**
 * Whether object `M` holds no key `T` lacks, every key `T` requires (required in `M` and holding a value there), each
 * field fitting. A key of `M` that only ever holds `undefined` holds nothing (TypeScript adds one, `draft?:
 * undefined`, to each member of a union of object literals that lacks it).
 */
type FitsObject<M, T> = [Exclude<HeldKeys<M>, keyof T>] extends [never]
	? [Exclude<RequiredKeys<T>, RequiredKeys<M> & HeldKeys<M>>] extends [never]
		? [{ [K in HeldKeys<M>]-?: FitsExactly<M[K], T[K & keyof T]> }[HeldKeys<M>]] extends [true]
			? true
			: false
		: false
	: false;

/** The keys of `M` that can hold a value (not only `undefined`). */
type HeldKeys<M> = { [K in keyof M]-?: [Exclude<M[K], undefined>] extends [never] ? never : K }[keyof M];

/** The keys `T` requires (not optional). */
type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];

/**
 * A mapped cache's record `M` checked against its schema `S` (`undefined`: none given): nothing when `M` fits `S`
 * exactly (`FitsExactly`), else a required field naming the mismatch (a record may hold nothing the schema's readers
 * are not told of).
 */
export type ExactlyTheSchema<M, S> = [S] extends [undefined]
	? unknown
	: FitsExactly<M, Static<S>> extends true
		? unknown
		: { readonly "~schema": "map's record does not hold exactly the schema's fields, of its types" };

/** What `self.cache(table, spec)` with `map` returns: records `M`, indexes `I` and ordered indexes `O`. */
export type MappedTableOf<C extends Columns, K extends readonly string[], M, I, O> = CachedTable<
	M,
	KeyOf<C, K>,
	ValuesOf<M, I>,
	ValuesOf<M, O>
>;

/** What `self.cache(table, spec)` returns for a table of columns `C` and key `K`. */
export type CachedTableOf<C extends Columns, K extends readonly string[], S extends CacheSpec<C>> = CachedTable<
	CachedRowOf<C, S>,
	KeyOf<C, K>,
	ValuesOf<RowOf<C>, NonNullable<S["indexes"]>>,
	ValuesOf<RowOf<C>, NonNullable<S["ordered"]>>
>;

/** The cached columns of `spec` over table `definition`, checked: listed or every scalar one; the key among them. */
export function cachedColumns(definition: TableDefinition, spec: DeclaredSpec, label: string): Column[] {
	if (typeof spec !== "object" || spec === null) throw new Error(`${label}: expected a spec object`);
	const listed = spec.columns;
	let columns: Column[];
	if (listed === undefined) {
		columns = definition.columns.filter((column) => column.type !== "json" && !isHost(column));
	} else {
		if (!Array.isArray(listed)) throw new Error(`${label}: columns is an array of column names`);
		if (new Set(listed).size !== listed.length) throw new Error(`${label}: columns: a column occurs twice`);
		const named = new Set<string>(listed);
		for (const name of listed) definition.column(name, `${label}: columns`);
		columns = definition.columns.filter(({ name }) => named.has(name));
	}
	for (const column of columns) {
		// Rows would hold an address object per row; caches hold metadata as stored.
		if (isHost(column)) throw new Error(`${label}: column "${column.name}" is a host(...) column: not cached`);
	}
	for (const name of definition.key) {
		if (!columns.some((column) => column.name === name)) {
			throw new Error(`${label}: the key column "${name}" is not cached`);
		}
	}
	return columns;
}

/**
 * The `where` of a spec over table `definition`, checked: an object of non-`opt` `str`, `int` or `bool` columns of the
 * table (cached or not, never a `host(...)` one), values of their types; each value also as stored.
 */
export function cacheWhere(
	definition: TableDefinition,
	where: unknown,
	what: string,
): { readonly column: Column; readonly value: CacheValue; readonly stored: SqliteValue }[] {
	if (where === undefined) return [];
	if (typeof where !== "object" || where === null || Array.isArray(where)) {
		throw new Error(`${what}: expected an object of column values`);
	}
	const entries = Object.entries(where);
	if (entries.length === 0) throw new Error(`${what}: at least one column`);
	return entries.map(([name, value]) => {
		const column = definition.column(name, what);
		if (column.optional || column.type === "num" || column.type === "json" || isHost(column)) {
			throw new Error(`${what}: column "${name}" is not a non-opt str(), int() or bool() column`);
		}
		// Text in its stored form (a lone surrogate as U+FFFD), as SQLite holds and binds it.
		const checked = checkScalar(column.type, value, `${what}: column "${name}"`);
		return { column, value: checked, stored: toSqlite(checked) };
	});
}

/** The load's condition of a `where`: its columns' equalities; none without one. */
export function loadCondition(
	where: readonly { readonly column: Column; readonly value: CacheValue }[],
): WhereNode | undefined {
	if (where.length === 0) return undefined;
	const terms = where.map(({ column, value }): WhereNode => ({ eq: [column.name, value] }));
	return terms.length === 1 ? terms[0] : { and: terms };
}

/** Whether `column` is a `host(...)` column. */
function isHost(column: Column): boolean {
	return column.type === "str" && column.host !== undefined;
}
