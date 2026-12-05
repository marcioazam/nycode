import { StorageRequestError } from "../errors.ts";
import { idFromNumber } from "../ids.ts";
import type { Id } from "../types.ts";
import type { Cursor, Page, ScanOrder } from "./types.ts";

/** Where a built-in storage scan starts: its order and the last ID a previous page returned. */
export type ScanStart = {
	readonly order: ScanOrder;
	readonly after: number | undefined;
};

/**
 * Resolve a scan's order and position. A cursor continues in the order it was created with, whether the query repeats
 * that order or omits it; a different `order` throws. A cursor without an order, written before scans had one,
 * continues in the scan's default order.
 */
export function scanStart(
	requested: ScanOrder | undefined,
	cursor: Readonly<Record<string, unknown>> | undefined,
	fallback: ScanOrder,
): ScanStart {
	if (requested !== undefined && requested !== "ascending" && requested !== "descending") {
		throw new StorageRequestError(`Invalid scan order: ${String(requested)}`);
	}
	if (cursor === undefined) return { order: requested ?? fallback, after: undefined };
	const { after, order: stored } = cursor;
	if (typeof after !== "number" || !Number.isSafeInteger(after))
		throw new StorageRequestError("Invalid storage cursor");
	if (stored !== undefined && stored !== "ascending" && stored !== "descending") {
		throw new StorageRequestError("Invalid storage cursor");
	}
	const order = stored ?? fallback;
	if (requested !== undefined && requested !== order) {
		throw new StorageRequestError(`The cursor continues a ${order} scan; the query asks for ${requested}`);
	}
	return { order, after };
}

/** The continuation of a scan whose last returned item has `id`. */
export function nextCursor(id: Id<string>, order: ScanOrder): { readonly after: number; readonly order: ScanOrder } {
	return { after: id, order };
}

/**
 * Check a scan's page size: a positive safe integer. Below one there is no item to continue after; a fraction or NaN
 * reaches a backend's own limit (SQL `LIMIT`, an IndexedDB count) as something else. Refused as a request error, like a
 * bad cursor, before the scan reads anything.
 */
export function scanLimit(limit: number): void {
	if (!Number.isSafeInteger(limit) || limit < 1) throw new StorageRequestError(`Invalid scan limit: ${String(limit)}`);
}

/**
 * The page a scan returns: the first `limit` of `values` (in scan order; one more than `limit` when a next page exists)
 * and the cursor after the last of them. `limit` is the caller's page size, a positive safe integer: below one there is
 * no item to continue after, so it is refused as a request error like a bad cursor.
 */
export function scanPage<T extends { readonly id: Id<string> }>(
	values: readonly T[],
	limit: number,
	order: ScanOrder,
): Page<T, Cursor> {
	scanLimit(limit);
	const items = values.slice(0, limit);
	const last = items.at(-1);
	if (values.length <= limit || last === undefined) return { items };
	return { items, next: nextCursor(last.id, order) };
}

/** The ID a cursor continues after, or `undefined` without a cursor; a cursor whose `after` is not an ID is refused. */
export function cursorId<I extends Id<string>>(cursor: Cursor | undefined): I | undefined {
	const after = cursor?.after;
	if (after === undefined) return undefined;
	if (typeof after !== "number" || !Number.isSafeInteger(after))
		throw new StorageRequestError("Invalid storage cursor");
	return idFromNumber<I>(after);
}
