// A lookup in one of MemoryStorage's maps by a key one of its indexes holds.

/** The value under `key`: the indexes and the maps change together, so an absent value is an internal error. */
export const lookup = <K, V>(map: ReadonlyMap<K, V>, key: K, what: string): V => {
	const value = map.get(key);
	if (value === undefined) throw new Error(`Internal error: no ${what} ${String(key)}`);
	return value;
};
