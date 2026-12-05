// The Session's document retention and deferred-commit window: defaults, validation, and the guards around host settings.

/** Default document retention: ten minutes, as for kept contexts. */
let defaultRetention = 600_000;

/** Internal, for tests: the retention of every Session that keeps the default, as a suite run with eviction at once. */
export function setDefaultDocumentRetention(ms: number): void {
	defaultRetention = ms;
}

/**
 * A retention as given, when it is a number of milliseconds, `0` or more (`Infinity` keeps documents); otherwise the
 * default.
 */
export function documentRetention(ms: number | undefined): number {
	return typeof ms === "number" && ms >= 0 ? ms : defaultRetention;
}

/** Default `withinMs` of a deferred commit, `settings.progress.persistWithinMs`. */
const DEFAULT_PERSIST_WITHIN_MS = 1_000;

/**
 * A deferred commit's default window as given, when it is a number of milliseconds, `0` or more (`Infinity` waits for a
 * reading or writing commit or close); otherwise the default.
 */
export function persistWithin(ms: number | undefined): number {
	return typeof ms === "number" && ms >= 0 ? ms : DEFAULT_PERSIST_WITHIN_MS;
}

/**
 * Cache bookkeeping must never change the outcome of the operation it follows: a clock or a setting that throws counts
 * as now, and as the default.
 */
export function guardedClock(now: () => number): () => number {
	return () => {
		try {
			return now();
		} catch {
			return Date.now();
		}
	};
}

export function guardedRetention(retention: () => number | undefined): () => number {
	return () => {
		try {
			return documentRetention(retention());
		} catch {
			return documentRetention(undefined);
		}
	};
}

export function guardedPersistWithin(within: () => number | undefined): () => number {
	return () => {
		try {
			return persistWithin(within());
		} catch {
			return persistWithin(undefined);
		}
	};
}
