// Devices, stores, filesystems and seed batches shared by the sync tests of this directory.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach } from "vitest";
import { BACKGROUND_CONTEXT, type Context } from "../../../src/context/index.ts";
import { int, opt, str } from "../../../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../../../src/sqlite/node.ts";
import { type Backend, sqliteBackend } from "../../../src/store/backend.ts";
import type { StagedWrite } from "../../../src/store/commit-step/step.ts";
import { type ChordStore, openStore, type Store } from "../../../src/store/store.ts";
import { defineTable } from "../../../src/store/tables/table.ts";
import { TableChanges } from "../../../src/store/tables/table-changes.ts";
import { TableHandle } from "../../../src/store/tables/table-handle.ts";
import { prepareTables } from "../../../src/store/tables/table-migration.ts";
import {
	type BatchInfo,
	FileSystemSyncRemote,
	pullSession,
	type Seq,
	type SessionSyncMaintenance,
	type SyncFileSystem,
	type SyncState,
	type SyncStateStore,
	uploadSession,
} from "../../../src/sync/index.ts";
import { tableOwner } from "../../support/stores.ts";
import { nodeFiles } from "../node-files.ts";

export const context = BACKGROUND_CONTEXT;
export const SESSION = "session-1";
export const directories: string[] = [];
export const stores: Store[] = [];

afterEach(async () => {
	for (const store of stores.splice(0)) await store.close(context);
	for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

export async function remote(files: SyncFileSystem = nodeFiles): Promise<FileSystemSyncRemote> {
	const directory = await mkdtemp(join(tmpdir(), "chord-sync-"));
	directories.push(directory);
	return new FileSystemSyncRemote(files, directory);
}

/**
 * `nodeFiles` recording the operations that put a file or a name on disk, with their paths below the latest remote's
 * root (`.` for the root itself).
 */
export function recordingFiles(operations: string[]): SyncFileSystem {
	const below = (path: string) => relative(directories.at(-1)!, path) || ".";
	return {
		...nodeFiles,
		createDir: (path, options, ctx) => {
			operations.push(`createDir ${below(path)}`);
			return nodeFiles.createDir(path, options, ctx);
		},
		flushFile: (path, ctx) => {
			operations.push(`flushFile ${below(path)}`);
			return nodeFiles.flushFile(path, ctx);
		},
		renameFile: (source, destination, ctx) => {
			operations.push(`rename ${below(destination)}`);
			return nodeFiles.renameFile(source, destination, ctx);
		},
		flushDir: (path, ctx) => {
			operations.push(`flushDir ${below(path)}`);
			return nodeFiles.flushDir(path, ctx);
		},
	};
}

/** `nodeFiles` counting the readers it opens and closes: a body left open shows without waiting for GC. */
export function countingFiles(): {
	readonly files: SyncFileSystem;
	readonly readers: { opened: number; closed: number };
} {
	const readers = { opened: 0, closed: 0 };
	const files: SyncFileSystem = {
		...nodeFiles,
		openBinaryReader: async (path, options, ctx) => {
			const result = await nodeFiles.openBinaryReader(path, options, ctx);
			if (!result.ok) return result;
			readers.opened++;
			const reader = result.value;
			const close = (closeContext: Context) => {
				readers.closed++;
				return reader.close(closeContext);
			};
			return { ok: true, value: { ...reader, close } };
		},
	};
	return { files, readers };
}

/** A backend over the SQLite file at `path`, `:memory:` by default. */
export async function backend(path = ":memory:"): Promise<Backend> {
	return sqliteBackend(await openNodeSqliteDatabase(path));
}

/** A store with its outbox on. */
export async function sessionStore(path = ":memory:"): Promise<Store> {
	return openStore(await backend(path), context, { outbox: true });
}

/** The table every copy writes: a counter per id. */
export const Counts = defineTable("counts", {
	version: 1,
	columns: { id: str(), n: int(), pad: opt(str()) },
	key: ["id"],
});
export const TABLE = "app.sync:counts";
export const OPEN = { admit: () => true, adopt: () => {} };

/** One batch of the test's history: rows to put. */
export type Rows = readonly { readonly id: string; readonly n: number; readonly pad?: string }[];

/** Commits each batch of rows to `store`, preparing the table first (its creation is a commit of its own). */
export async function commitAll(store: Store, batches: readonly Rows[]): Promise<void> {
	const chord = store as ChordStore;
	await prepareTables([{ definition: Counts, table: TABLE }], chord, OPEN, "app.sync", context);
	const handle = new TableHandle(Counts, TABLE, chord, tableOwner());
	for (const rows of batches) {
		const staged: StagedWrite[] = [];
		const changes = new TableChanges(handle, staged);
		for (const row of rows) changes.put(row);
		await chord.commit(staged, OPEN, context);
	}
}

/** What a copy holds, as one comparable value: every part of its export. */
export async function reads(store: Store): Promise<unknown[]> {
	const parts: unknown[] = [];
	for await (const part of store.export(context)) parts.push(part);
	return parts;
}

export class MemoryState implements SyncStateStore {
	readonly states = new Map<string, SyncState>();
	async get(sessionId: string, _context: Context): Promise<SyncState | undefined> {
		return this.states.get(sessionId);
	}
	async set(sessionId: string, state: SyncState, _context: Context): Promise<void> {
		this.states.set(sessionId, state);
	}
	async delete(sessionId: string, _context: Context): Promise<void> {
		this.states.delete(sessionId);
	}
}

/** `store` with some methods replaced: the remote keeps private fields, so the rest stay bound to it. */
export function overriding(
	store: FileSystemSyncRemote,
	overrides: Partial<SessionSyncMaintenance>,
): SessionSyncMaintenance {
	return new Proxy(store, {
		get(target, property) {
			const own = (overrides as Record<PropertyKey, unknown>)[property];
			if (own !== undefined) return own;
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

export const tracked = (store: Store): Store => {
	stores.push(store);
	return store;
};

/**
 * One device with its copy of a session, which it continues as its own. A copy starts empty: its first pull restores
 * it into a fresh backend, or its first commit opens a store with an outbox.
 */
export function device(name: string, remoteStore: FileSystemSyncRemote) {
	const state = new MemoryState();
	const copies = new Map<string, Store>();
	const self = {
		name,
		state,
		/** The copy's store, opened on first use. */
		async store(sessionId = SESSION): Promise<Store> {
			let store = copies.get(sessionId);
			if (store === undefined) {
				store = tracked(await sessionStore());
				copies.set(sessionId, store);
			}
			return store;
		},
		has: (sessionId = SESSION) => copies.has(sessionId),
		async commit(batches: readonly Rows[], sessionId = SESSION): Promise<void> {
			await commitAll(await self.store(sessionId), batches);
		},
		async upload(sessionId = SESSION) {
			return uploadSession({
				sessionId,
				device: name,
				source: await self.store(sessionId),
				store: remoteStore,
				state,
				context,
			});
		},
		async pull(sessionId = SESSION): Promise<Seq> {
			const existing = copies.get(sessionId);
			const result = await pullSession({
				sessionId,
				store: remoteStore,
				local:
					existing === undefined
						? { kind: "empty", backend: await backend() }
						: { kind: "store", store: existing },
				state,
				context,
			});
			if (existing === undefined) copies.set(sessionId, tracked(result.store));
			return result.head;
		},
		/** Drops the copy, as a host does before restoring it fresh. */
		async forget(sessionId = SESSION): Promise<void> {
			const store = copies.get(sessionId);
			copies.delete(sessionId);
			await state.delete(sessionId, context);
			if (store !== undefined) {
				stores.splice(stores.indexOf(store), 1);
				await store.close(context);
			}
		},
		/** Renames a copy: the new session id has no remote history, so no sync state either. */
		rename(from: string, to: string): void {
			const store = copies.get(from)!;
			copies.delete(from);
			copies.set(to, store);
			state.states.delete(from);
		},
	};
	return self;
}

/** Ten batches of rows: new ids and updates of earlier ones. */
export function seedBatches(): Rows[] {
	return [
		[{ id: "a", n: 1 }],
		[
			{ id: "b", n: 1 },
			{ id: "c", n: 1 },
		],
		[{ id: "a", n: 2 }],
		[{ id: "d", n: 1 }],
		[{ id: "b", n: 2 }],
		[{ id: "e", n: 1 }],
		[{ id: "a", n: 3 }],
		[{ id: "f", n: 1 }],
		[
			{ id: "g", n: 1 },
			{ id: "c", n: 2 },
		],
		[{ id: "h", n: 1 }],
	];
}

/** One row a single device adds. */
export const entry = (id: number): Rows => [{ id: `x${id}`, n: id }];

export const slot = (after: number, to: number, device: string): BatchInfo => ({
	after: after,
	to: to,
	device,
});
