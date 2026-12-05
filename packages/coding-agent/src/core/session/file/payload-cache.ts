import { existsSync } from "fs";
import { evictEntryPayload, selectColdEntryIds } from "../entries/cold-payloads.ts";
import { parseSessionEntryLine } from "../entries/entry-parsing.ts";
import type { EntryByteLocation, SessionEntry } from "../entries/entry-types.ts";
import { readEntrySlice } from "./entry-file-writer.ts";

/** What the cache needs from the session that owns it. */
export interface PayloadCacheHost {
	/** The in-memory entry for `id`, a stub while evicted. */
	entry(id: string): SessionEntry | undefined;
	/** Swap the in-memory entry for `id` in the index and the entry list. */
	replace(id: string, entry: SessionEntry): void;
	/** Where each persisted entry's line sits in the session file. */
	locations(): ReadonlyMap<string, EntryByteLocation>;
	/** The session file, when the session is persisted to one that was already written. */
	file(): string | undefined;
	/** Root-to-leaf path of the active branch. */
	branch(): SessionEntry[];
}

/**
 * Tracks the entries whose heavy payload was replaced by a stub in memory. The file is never rewritten for this:
 * an evicted entry is read back from its exact byte slice when something needs it.
 */
export class PayloadCache {
	readonly #evicted = new Set<string>();
	readonly #host: PayloadCacheHost;

	constructor(host: PayloadCacheHost) {
		this.#host = host;
	}

	get size(): number {
		return this.#evicted.size;
	}

	has(id: string): boolean {
		return this.#evicted.has(id);
	}

	clear(): void {
		this.#evicted.clear();
	}

	/** Evict cold entries of the active branch whose persisted line is `>= minBytes`; returns how many. */
	evict(minBytes: number): number {
		const file = this.#host.file();
		if (!file || !existsSync(file)) return 0;
		let evictedCount = 0;
		for (const id of selectColdEntryIds(this.#host.branch())) {
			if (this.#evicted.has(id)) continue;
			const loc = this.#host.locations().get(id);
			if (!loc || loc.byteLength < minBytes) continue;
			const entry = this.#host.entry(id);
			if (!entry) continue;
			const stub = evictEntryPayload(entry);
			if (!stub) continue;
			this.#host.replace(id, stub);
			this.#evicted.add(id);
			evictedCount++;
		}
		return evictedCount;
	}

	/** Read an evicted entry back from disk; the stub (or the live entry) when that is not possible. */
	rehydrate(id: string): SessionEntry | undefined {
		if (!this.#evicted.has(id)) return this.#host.entry(id);
		const loc = this.#host.locations().get(id);
		const file = this.#host.file();
		if (!loc || !file || !existsSync(file)) return this.#host.entry(id);

		const raw = readEntrySlice(file, loc);
		const parsed = raw === undefined ? null : parseSessionEntryLine(raw);
		// A slice that parses to another entry means the file changed under the tracked offsets: keep the stub.
		if (!parsed || parsed.type === "session" || parsed.id !== id) return this.#host.entry(id);

		this.#host.replace(id, parsed);
		this.#evicted.delete(id);
		return parsed;
	}

	rehydrateAll(): void {
		for (const id of [...this.#evicted]) this.rehydrate(id);
	}

	/** Rehydrate the evicted entries of `entries` (the active context), except those a `context_edit` replaces. */
	rehydrateActive(entries: readonly SessionEntry[]): void {
		if (this.#evicted.size === 0) return;
		const editedIds = new Set<string>();
		for (const entry of entries) {
			if (entry.type === "context_edit") editedIds.add(entry.targetId);
		}
		for (const entry of entries) {
			if (this.#evicted.has(entry.id) && !editedIds.has(entry.id)) this.rehydrate(entry.id);
		}
	}
}
