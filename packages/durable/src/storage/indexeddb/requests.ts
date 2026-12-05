import type { ScanStart } from "../scan.ts";
import { MAX_KEY } from "./schema.ts";

// IndexedDB's callbacks as promises, its key ranges, and the cursor walks the scans use.

/** A failure IndexedDB reported without an error of its own: the database's, like every `DOMException` it throws. */
export class IndexedDbFailure extends Error {}

/**
 * Whether `error`, or an error it was caused by (a copy's rejection wraps its cause), is IndexedDB's own: a
 * `DOMException`, or a failure it reported without one. Any other error of a batch's checks is one of Durable's.
 */
export function fromIndexedDb(error: unknown): boolean {
	const seen = new Set<unknown>();
	for (let at: unknown = error; at !== null && typeof at === "object" && !seen.has(at); ) {
		if (at instanceof DOMException || at instanceof IndexedDbFailure) return true;
		seen.add(at);
		at = (at as { cause?: unknown }).cause;
	}
	return false;
}

export const requestResult = <T>(request: IDBRequest<T>): Promise<T> =>
	new Promise<T>((resolve, reject) => {
		request.addEventListener("success", () => resolve(request.result), { once: true });
		request.addEventListener(
			"error",
			() => reject(request.error ?? new IndexedDbFailure("IndexedDB request failed")),
			{
				once: true,
			},
		);
	});

export const transactionResult = (transaction: IDBTransaction): Promise<void> =>
	new Promise<void>((resolve, reject) => {
		transaction.addEventListener("complete", () => resolve(), { once: true });
		transaction.addEventListener(
			"abort",
			() => reject(transaction.error ?? new IndexedDbFailure("IndexedDB transaction was aborted")),
			{ once: true },
		);
		transaction.addEventListener(
			"error",
			() => reject(transaction.error ?? new IndexedDbFailure("IndexedDB transaction failed")),
			{ once: true },
		);
	});

export const keyRanges = (): typeof IDBKeyRange => {
	if (typeof IDBKeyRange === "undefined") throw new Error("IndexedDB key ranges are not available");
	return IDBKeyRange;
};

export const cursorValues = <T>(
	source: IDBObjectStore | IDBIndex,
	range: IDBKeyRange | IDBValidKey | null,
	direction: IDBCursorDirection,
	limit: number,
	accept: (value: T) => boolean = () => true,
): Promise<T[]> =>
	new Promise<T[]>((resolve, reject) => {
		const values: T[] = [];
		const request = source.openCursor(range, direction);
		request.addEventListener(
			"error",
			() => reject(request.error ?? new IndexedDbFailure("IndexedDB cursor failed")),
			{
				once: true,
			},
		);
		request.addEventListener("success", () => {
			const cursor = request.result;
			if (cursor === null) {
				resolve(values);
				return;
			}
			const value = cursor.value as T;
			if (accept(value)) values.push(value);
			if (values.length >= limit) {
				resolve(values);
				return;
			}
			cursor.continue();
		});
	});

export const firstCursorValue = <T>(
	source: IDBObjectStore | IDBIndex,
	range: IDBKeyRange | IDBValidKey | null,
	direction: IDBCursorDirection,
	accept: (value: T) => boolean = () => true,
): Promise<T | undefined> =>
	new Promise<T | undefined>((resolve, reject) => {
		const request = source.openCursor(range, direction);
		request.addEventListener(
			"error",
			() => reject(request.error ?? new IndexedDbFailure("IndexedDB cursor failed")),
			{
				once: true,
			},
		);
		request.addEventListener("success", () => {
			const cursor = request.result;
			if (cursor === null) {
				resolve(undefined);
				return;
			}
			const value = cursor.value as T;
			if (accept(value)) {
				resolve(value);
				return;
			}
			cursor.continue();
		});
	});

export const primaryRange = (start: ScanStart): IDBKeyRange | null => {
	if (start.after === undefined) return null;
	return start.order === "ascending"
		? keyRanges().lowerBound(start.after, true)
		: keyRanges().upperBound(start.after, true);
};

export const compoundIdRange = (
	prefix: readonly IDBValidKey[],
	minimum: number,
	maximum: number,
	minimumOpen = false,
	maximumOpen = false,
): IDBKeyRange => keyRanges().bound([...prefix, minimum], [...prefix, maximum], minimumOpen, maximumOpen);

export const scanCompoundRows = <T extends { readonly id: number }>(
	index: IDBIndex,
	prefix: readonly IDBValidKey[],
	start: ScanStart,
	limit: number,
	accept: (value: T) => boolean,
): Promise<T[]> => {
	const minimum = start.order === "ascending" && start.after !== undefined ? start.after : 0;
	const maximum = start.order === "descending" && start.after !== undefined ? start.after : MAX_KEY;
	return cursorValues<T>(
		index,
		compoundIdRange(
			prefix,
			minimum,
			maximum,
			start.order === "ascending" && start.after !== undefined,
			start.order === "descending" && start.after !== undefined,
		),
		start.order === "ascending" ? "next" : "prev",
		limit,
		accept,
	);
};
