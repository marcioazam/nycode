// Storages (removed after each test), fixtures and readers shared by the SqliteStorage tests of this directory.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import { afterEach } from "vitest";
import type { SqliteStorage } from "../../../../src/storage/sqlite/index.ts";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import type { ConversationId, DocumentId, EntryId, EntryRecord } from "../../../../src/types.ts";

export const context = BACKGROUND_CONTEXT;
export const openStorages = new Set<SqliteStorage>();
export const tempDirectories = new Set<string>();

afterEach(async () => {
	for (const storage of openStorages) await storage.close(context);
	openStorages.clear();
	for (const directory of tempDirectories) await rm(directory, { recursive: true, force: true });
	tempDirectories.clear();
});

export async function createSqliteStorage(options: { readonly walAutoCheckpointPages?: number } = {}) {
	const directory = await mkdtemp(join(tmpdir(), "nycode-durable-sqlite-"));
	tempDirectories.add(directory);
	const path = join(directory, "storage.sqlite");
	const storage = await openNodeSqliteStorage(path, options);
	openStorages.add(storage);
	return { storage, path };
}

export function entry(id: EntryId, conversationId: ConversationId, data?: JsonValue): EntryRecord {
	return { id, conversationId, kind: "message", ...(data === undefined ? {} : { data }) };
}

export function scalar(db: DatabaseSync, sql: string): number {
	const row = db.prepare(sql).get() as { readonly value: number };
	return row.value;
}

export function revisionCount(path: string, documentId: DocumentId): number {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const row = db
			.prepare("SELECT count(*) AS count FROM document_revisions WHERE document_id = ?")
			.get(documentId) as { readonly count: number };
		return row.count;
	} finally {
		db.close();
	}
}
