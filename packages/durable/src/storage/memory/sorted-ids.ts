import type { Id } from "../../types.ts";
import type { ScanStart } from "../scan.ts";

// Sorted id lists, the indexes MemoryStorage scans: binary searches, ordered inserts and removals, scan order.

/** The id at `index` of a sorted id list; the binary searches and their callers stay inside the list. */
export const idAt = <I extends Id<string>>(ids: readonly I[], index: number): I => {
	const id = ids[index];
	if (id === undefined) throw new Error(`Internal error: index ${index} is outside ${ids.length} sorted ids`);
	return id;
};

export const lowerBound = <I extends Id<string>>(ids: readonly I[], target: number): number => {
	let low = 0;
	let high = ids.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (idAt(ids, middle) < target) low = middle + 1;
		else high = middle;
	}
	return low;
};

export const upperBound = <I extends Id<string>>(ids: readonly I[], target: number): number => {
	let low = 0;
	let high = ids.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (idAt(ids, middle) <= target) low = middle + 1;
		else high = middle;
	}
	return low;
};

export const insertSorted = <I extends Id<string>>(ids: I[], id: I): void => {
	const last = ids.at(-1);
	if (last === undefined || last < id) ids.push(id);
	else ids.splice(lowerBound(ids, id), 0, id);
};

export const removeSorted = <I extends Id<string>>(ids: I[], id: I): void => {
	const index = lowerBound(ids, id);
	if (ids[index] === id) ids.splice(index, 1);
};

export const insertMapId = <K, I extends Id<string>>(index: Map<K, I[]>, key: K, id: I): void => {
	let ids = index.get(key);
	if (ids === undefined) {
		ids = [];
		index.set(key, ids);
	}
	insertSorted(ids, id);
};

/** Indexes of sorted `ids` in scan order, after the cursor's ID when there is one. */
export function* scanIndexes(ids: readonly Id<string>[], start: ScanStart): Generator<number> {
	if (start.order === "ascending") {
		const first = start.after === undefined ? 0 : upperBound(ids, start.after);
		for (let index = first; index < ids.length; index++) yield index;
	} else {
		const end = start.after === undefined ? ids.length : lowerBound(ids, start.after);
		for (let index = end - 1; index >= 0; index--) yield index;
	}
}
