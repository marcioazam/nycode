// A cache as reads and its owner hold it (ERNDL-1354): synchronous reads as of the last adopted commit — a row by key, index entries, ordered entries, every row — the change a commit makes to one row, and the owner's change feed.

import type { CachedRowsOf, IndexValues } from "../../contracts/index.ts";
import type { CachedRow, RowKey } from "./cache-index.ts";

/** Values an index read takes, by index name. */
export type ValuesByName = { readonly [name: string]: readonly unknown[] };

/** A cache as reads take it (its owner's handle, a step check's view): synchronous, as of the last adopted commit. */
export interface CachedRead<R, K, I extends ValuesByName = ValuesByName, O extends ValuesByName = ValuesByName>
	extends CachedRowsOf<R> {
	/** The row with `key`, or `undefined`. */
	get(key: K): R | undefined;
	/** Index `name`. */
	index<N extends keyof I & string>(name: N): CachedIndex<R, I[N]>;
	/** Ordered index `name`. */
	ordered<N extends keyof O & string>(name: N): CachedOrdered<R, O[N]>;
	/** How many rows it holds. */
	readonly size: number;
	/**
	 * Every row it holds, each once, in no stated order, the rows as they are (no copy): O(rows); through a step check's
	 * group overlay, O(adopted rows + the rows the group changed). Read it now, don't keep it across turns: call `rows`
	 * again.
	 */
	rows(): IterableIterator<R>;
}

/** A cache as its owner holds it (`self.cache`): its reads and its change feed. */
export interface CachedTable<R, K, I extends ValuesByName = ValuesByName, O extends ValuesByName = ValuesByName>
	extends CachedRead<R, K, I, O> {
	/**
	 * Calls `listener` with each adopted commit's changes to this cache, once per commit, inside the commit's
	 * publication, after every cache the commit changed adopted it; until the returned removal or the attempt's end. A
	 * listener reads caches; a `self.tx` there rejects `invalid/reentrant`. One that throws is removed and reported
	 * (`listener_error`), and the commit stands. Throws the attempt's end once it ended.
	 */
	subscribe(listener: (changes: readonly CachedChange<R>[]) => void): () => void;
}

/** One row a commit changed in a cache: its row key, and its row before and after (`undefined`: absent). */
export type CachedChange<R> = {
	readonly key: RowKey;
	readonly before: R | undefined;
	readonly after: R | undefined;
};

/** An index as reads take it. */
export interface CachedIndex<R, V extends readonly unknown[]> {
	/**
	 * Every row of the entry of `values`, by row key: complete, never a part. The entry's live map, changed in place at
	 * each commit's adoption (never within a synchronous read); an entry of one row is a small map of that row, one that
	 * grows to two rows or shrinks to one is a new map, an emptied entry is dropped and a later one is a new map, and no
	 * entry gives the shared empty map. Read it now, don't keep it across turns: call `get` again.
	 */
	get(...values: V): ReadonlyMap<RowKey, R>;
}

/** An ordered index as reads take it. */
export interface CachedOrdered<R, V extends readonly unknown[]> {
	/**
	 * The rows of the entry of `values` in the declared order: the live array, valid until the next commit's adoption
	 * (read it now, don't keep it across turns).
	 */
	rows(...values: V): readonly R[];
}

/** The values each index of spec `S` over rows `R` takes, by name (`indexes` or `ordered`'s `by`). */
export type ValuesOf<R, S> = S extends { readonly [name: string]: unknown }
	? { readonly [N in keyof S & string]: IndexValues<R, S[N] extends { readonly by: infer B } ? B : S[N]> }
	: ValuesByName;

/** One row a commit changed, as the commit step makes it: its row before is the adopted one or the group's. */
export type CacheChange = CachedChange<CachedRow>;
