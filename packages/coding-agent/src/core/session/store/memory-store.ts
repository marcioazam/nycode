/**
 * Reference in-memory implementation of all 6 `SessionStore` methods.
 * Suitable for tests, ephemeral sessions, and conformance baselines.
 */

import { foldSessionSummary } from "./summary.ts";
import type { SessionKey, SessionListItem, SessionStore, SessionStoreEntry, SessionSummaryRecord } from "./types.ts";

interface StoredMainSession {
	entries: SessionStoreEntry[];
	mtime: number;
	summary: SessionSummaryRecord;
}

interface ProjectBucket {
	sessions: Map<string, StoredMainSession>;
	subkeys: Map<string, Map<string, SessionStoreEntry[]>>;
}

export interface InMemorySessionStoreOptions {
	/** Optional clock override returning epoch milliseconds (defaults to `Date.now`). */
	readonly now?: () => number;
}

function cloneEntries(entries: readonly SessionStoreEntry[]): SessionStoreEntry[] {
	return entries.map((entry) => structuredClone(entry));
}

export class InMemorySessionStore implements Required<SessionStore> {
	private readonly projects = new Map<string, ProjectBucket>();
	private readonly now: () => number;

	constructor(options: InMemorySessionStoreOptions = {}) {
		this.now = options.now ?? Date.now;
	}

	private getOrCreateProject(projectKey: string): ProjectBucket {
		let bucket = this.projects.get(projectKey);
		if (!bucket) {
			bucket = {
				sessions: new Map(),
				subkeys: new Map(),
			};
			this.projects.set(projectKey, bucket);
		}
		return bucket;
	}

	async append(key: SessionKey, entries: readonly SessionStoreEntry[]): Promise<void> {
		if (entries.length === 0) {
			return;
		}
		const bucket = this.getOrCreateProject(key.projectKey);
		const cloned = cloneEntries(entries);

		if (key.subpath !== undefined) {
			let sessionSubkeys = bucket.subkeys.get(key.sessionId);
			if (!sessionSubkeys) {
				sessionSubkeys = new Map();
				bucket.subkeys.set(key.sessionId, sessionSubkeys);
			}
			const existing = sessionSubkeys.get(key.subpath);
			if (existing) {
				existing.push(...cloned);
			} else {
				sessionSubkeys.set(key.subpath, cloned);
			}
			return;
		}

		const mtime = this.now();
		const existing = bucket.sessions.get(key.sessionId);
		if (existing) {
			existing.entries.push(...cloned);
			existing.mtime = mtime;
			existing.summary = foldSessionSummary(existing.summary, key, cloned, mtime);
		} else {
			bucket.sessions.set(key.sessionId, {
				entries: cloned,
				mtime,
				summary: foldSessionSummary(undefined, key, cloned, mtime),
			});
		}
	}

	async load(key: SessionKey): Promise<SessionStoreEntry[] | null> {
		const bucket = this.projects.get(key.projectKey);
		if (!bucket) {
			return null;
		}
		if (key.subpath !== undefined) {
			const entries = bucket.subkeys.get(key.sessionId)?.get(key.subpath);
			return entries ? cloneEntries(entries) : null;
		}
		const main = bucket.sessions.get(key.sessionId);
		return main ? cloneEntries(main.entries) : null;
	}

	async listSessions(projectKey: string): Promise<SessionListItem[]> {
		const bucket = this.projects.get(projectKey);
		if (!bucket) {
			return [];
		}
		const items: SessionListItem[] = [];
		for (const [sessionId, session] of bucket.sessions.entries()) {
			items.push({ sessionId, mtime: session.mtime });
		}
		return items;
	}

	async listSessionSummaries(projectKey: string): Promise<SessionSummaryRecord[]> {
		const bucket = this.projects.get(projectKey);
		if (!bucket) {
			return [];
		}
		const records: SessionSummaryRecord[] = [];
		for (const session of bucket.sessions.values()) {
			records.push(structuredClone(session.summary));
		}
		return records;
	}

	async delete(key: SessionKey): Promise<void> {
		const bucket = this.projects.get(key.projectKey);
		if (!bucket) {
			return;
		}
		if (key.subpath !== undefined) {
			const sessionSubkeys = bucket.subkeys.get(key.sessionId);
			if (!sessionSubkeys) {
				return;
			}
			sessionSubkeys.delete(key.subpath);
			if (sessionSubkeys.size === 0) {
				bucket.subkeys.delete(key.sessionId);
			}
			return;
		}
		bucket.sessions.delete(key.sessionId);
		bucket.subkeys.delete(key.sessionId);
		if (bucket.sessions.size === 0 && bucket.subkeys.size === 0) {
			this.projects.delete(key.projectKey);
		}
	}

	async listSubkeys(key: SessionKey): Promise<string[]> {
		const bucket = this.projects.get(key.projectKey);
		if (!bucket) {
			return [];
		}
		const sessionSubkeys = bucket.subkeys.get(key.sessionId);
		if (!sessionSubkeys) {
			return [];
		}
		return [...sessionSubkeys.keys()];
	}
}
