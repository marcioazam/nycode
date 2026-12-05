// The Session's loaded document trackers: bounded by use, an unobserved document leaves once its retention passed.
import type { Timers } from "../../timers.ts";
import type { DocumentId } from "../../types.ts";
import { documentKey } from "../keys.ts";
import type { LoadedDocument } from "../transaction/types.ts";

/** What the cache needs of its Session. */
export type DocumentCacheHost = {
	readonly clock: () => number;
	/** The retention now: a number of milliseconds, `Infinity` keeps documents. */
	readonly retentionMs: () => number;
	readonly timers: Timers;
	/** Whether `key` has an unpublished writer: a document with one is not swept, its publication touches it again. */
	readonly unpublished: (key: string) => boolean;
	/** Set once close began: no eviction is scheduled from then on. */
	readonly closing: () => boolean;
	/** Run an eviction as a job of the Session's own upkeep on the line. */
	readonly maintain: (work: () => Promise<void>) => Promise<void>;
};

/**
 * The cache is bounded by use: a document with no observer attached leaves it once it was not read or written for the
 * retention period, and the next access loads it from Storage. Eviction runs as a job on the mutation line, so no
 * transaction ever holds a tracker that leaves.
 */
export class DocumentCache {
	readonly #host: DocumentCacheHost;
	readonly #documents = new Map<string, LoadedDocument>();
	/** Cached documents with no observer attached, by address, oldest use first, with the time of that use. */
	readonly #idle = new Map<string, number>();
	/** Observers attached per document incarnation (record ID); a cached incarnation with any is never evicted. */
	readonly #attached = new Map<DocumentId, number>();
	/** The pending eviction: a timer for the oldest idle document, or a line job when the retention is 0. */
	#sweep: { readonly at: number; disarm: (() => void) | undefined } | undefined;
	#sweepJobs = 0;
	/** Set once the host declined a background timer: then none is kept, and the end of each commit evicts what expired. */
	#timersUnavailable = false;

	constructor(host: DocumentCacheHost) {
		this.#host = host;
	}

	/** The cached incarnation at `addressId`, without noting a use. */
	get(addressId: string): LoadedDocument | undefined {
		return this.#documents.get(addressId);
	}

	/** The cached incarnation at `addressId`, noting a use. */
	cached(addressId: string): LoadedDocument | undefined {
		const cached = this.#documents.get(addressId);
		if (cached !== undefined) this.touch(addressId);
		return cached;
	}

	/** Install a newly loaded or committed incarnation. */
	install(document: LoadedDocument): void {
		this.#documents.set(document.addressId, document);
		this.touch(document.addressId);
	}

	/** Remove a retired incarnation if it is still the cached occupant of its address. */
	evict(addressId: string, recordId: DocumentId): void {
		if (this.#documents.get(addressId)?.record.id === recordId) this.drop(addressId);
	}

	drop(addressId: string): void {
		this.#documents.delete(addressId);
		this.#idle.delete(addressId);
	}

	/** Drop every loaded tracker. */
	unload(): void {
		this.#documents.clear();
		this.#idle.clear();
	}

	/** Drop everything, the pins included: the Session closes. */
	clear(): void {
		this.unload();
		this.#attached.clear();
	}

	/** Note a use of a cached document: an unattached one becomes the newest idle one, and an eviction is scheduled. */
	touch(addressId: string): void {
		const cached = this.#documents.get(addressId);
		if (cached === undefined || this.#attached.has(cached.record.id)) return;
		const now = this.#host.clock();
		const since = this.#idle.get(addressId);
		// A hot document moves to the back at most once per granule, a tenth of the retention up to 1 s: it may then leave
		// up to a granule early, which costs a reload, while a commit-heavy workload skips the reordering.
		if (since !== undefined && now - since < Math.min(1_000, this.#host.retentionMs() / 10)) return;
		this.#idle.delete(addressId);
		this.#idle.set(addressId, now);
		// A pending sweep for the oldest document comes first unless the retention was shortened since; then it moves up.
		if (this.#sweep === undefined || this.#sweep.at > now + this.#host.retentionMs()) this.#scheduleSweep();
	}

	/** Pin a cached incarnation for one observer; the returned release unpins it once, idle again after the last. */
	pin(addressId: string, recordId: DocumentId): () => void {
		this.#attached.set(recordId, (this.#attached.get(recordId) ?? 0) + 1);
		this.#idle.delete(addressId);
		let pinned = true;
		return () => {
			if (!pinned) return;
			pinned = false;
			const count = (this.#attached.get(recordId) ?? 1) - 1;
			if (count > 0) {
				this.#attached.set(recordId, count);
				return;
			}
			this.#attached.delete(recordId);
			if (this.#documents.get(addressId)?.record.id === recordId) this.touch(addressId);
		};
	}

	/** On the line: evict the idle documents whose retention passed, oldest first, then schedule the next eviction. */
	sweepNow(): void {
		const expired = this.#host.clock() - this.#host.retentionMs();
		for (const [addressId, since] of this.#idle) {
			if (since > expired) break;
			// A document with an unpublished change stays until its publication touches it.
			if (this.#host.unpublished(documentKey(addressId))) continue;
			this.drop(addressId);
		}
		this.#scheduleSweep();
	}

	/** Cancel the pending eviction: the Session closes. */
	disarm(): void {
		this.#sweep?.disarm?.();
		this.#sweep = undefined;
	}

	/**
	 * Sizes for tests that bound memory: documents cached, how many are idle, how many incarnations are pinned, and how
	 * many sweep jobs were queued on the line so far.
	 */
	get sizes(): { readonly cached: number; readonly idle: number; readonly attached: number; readonly sweeps: number } {
		return {
			cached: this.#documents.size,
			idle: this.#idle.size,
			attached: this.#attached.size,
			sweeps: this.#sweepJobs,
		};
	}

	/**
	 * Schedule the eviction of the oldest idle document: on the line at once when the retention is 0, otherwise when it
	 * expires, by a background timer (`HarnessOptions.setTimer`), which never keeps the process alive. Where the host
	 * declines it, as the default does in Cloudflare Workers, none is kept: the end of each commit evicts what expired.
	 */
	#scheduleSweep(): void {
		if (this.#host.closing()) return;
		// Documents with unpublished changes are not swept: their publication touches them again.
		let oldest: number | undefined;
		for (const [addressId, since] of this.#idle) {
			if (this.#host.unpublished(documentKey(addressId))) continue;
			oldest = since;
			break;
		}
		if (oldest === undefined) return;
		const at = oldest + this.#host.retentionMs();
		if (this.#sweep !== undefined && this.#sweep.at <= at) return;
		this.#sweep?.disarm?.();
		// The pending sweep stays set until its job runs, so touches while the line is busy queue no more.
		const sweep: { readonly at: number; disarm: (() => void) | undefined } = { at, disarm: undefined };
		const run = (): void => {
			this.#sweepJobs++;
			this.#host
				.maintain(async () => {
					if (this.#sweep === sweep) this.#sweep = undefined;
					if (!this.#host.closing()) this.sweepNow();
				})
				.catch(() => {});
		};
		const delay = at - this.#host.clock();
		this.#sweep = sweep;
		if (delay <= 0) {
			queueMicrotask(run);
			return;
		}
		if (this.#timersUnavailable) {
			this.#sweep = undefined;
			return;
		}
		// A timer that fires early sweeps nothing and arms the next one.
		const disarm = this.#host.timers.background(run, delay);
		if (disarm === undefined) {
			this.#timersUnavailable = true;
			this.#sweep = undefined;
			return;
		}
		sweep.disarm = disarm;
	}
}
