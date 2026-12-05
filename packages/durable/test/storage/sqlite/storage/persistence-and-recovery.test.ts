// SqliteStorage: records, prefixes, metadata, documents, transactions and rewindable points across reopen.

import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { copyJson, type JsonValue } from "@nycode/chord/json";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { COUNTS_COMPILES, compileCounting } from "../../../../../chord/test/sqlite/fake-durable-object-storage.ts";
import { idFromNumber } from "../../../../src/ids.ts";
import { MemoryStorage } from "../../../../src/storage/memory.ts";
import { SqliteStorage as SqliteStorageClass } from "../../../../src/storage/sqlite/index.ts";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { commitWrites } from "../../../../src/testing/storage/commit-writes.ts";
import type {
	ConversationId,
	DocumentCreate,
	DocumentId,
	EntryId,
	SubmissionId,
	SubmissionRecord,
	TaskId,
} from "../../../../src/types.ts";
import { ROOT_CONVERSATION_ID } from "../../../../src/types.ts";
import { createRoot, pendingTask } from "../../storage-fixtures.ts";
import {
	context,
	createSqliteStorage,
	entry,
	openStorages,
	revisionCount,
	scalar,
	tempDirectories,
} from "./storage-test-support.ts";

describe("Pico SqliteStorage", () => {
	it("persists records, sequence allocation, and global ID allocation across reopen", async () => {
		const { storage, path } = await createSqliteStorage();
		expect(await createRoot(storage)).toBe(1);
		const entryId = await storage.mintId<EntryId>();
		expect(
			await commitWrites(storage, [{ type: "entry", value: entry(entryId, ROOT_CONVERSATION_ID) }], context),
		).toBe(2);
		await storage.close(context);
		openStorages.delete(storage);

		const reopened = await openNodeSqliteStorage(path);
		openStorages.add(reopened);
		expect(await reopened.entry(entryId, context)).toEqual({
			entry: entry(entryId, ROOT_CONVERSATION_ID),
			commitSeq: 2,
		});
		expect(await reopened.mintId<EntryId>()).toBe(entryId + 1);
		expect(
			await commitWrites(
				reopened,
				[{ type: "task", value: pendingTask(await reopened.mintId<TaskId<JsonValue>>()) }],
				context,
			),
		).toBe(3);
	});

	it("namespaces tables and indexes with a prefix across reopen", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-sqlite-"));
		tempDirectories.add(directory);
		const path = join(directory, "storage.sqlite");
		const host = new DatabaseSync(path);
		try {
			host.exec("CREATE TABLE tasks (text TEXT)");
		} finally {
			host.close();
		}
		const storage = await openNodeSqliteStorage(path, { prefix: "nycode_" });
		expect(await createRoot(storage)).toBe(1);
		await storage.close(context);

		const reopened = await openNodeSqliteStorage(path, { prefix: "nycode_" });
		openStorages.add(reopened);
		expect(await reopened.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
		const database = new DatabaseSync(path);
		try {
			const names = database
				.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%'")
				.all()
				.map((row) => String(row.name));
			expect(names.filter((name) => !name.startsWith("nycode_"))).toEqual(["tasks"]);
			expect(names).toContain("nycode_tasks");
		} finally {
			database.close();
		}
	});

	it("rejects an invalid prefix before creating the database", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-sqlite-"));
		tempDirectories.add(directory);
		const databaseDirectory = join(directory, "nested");
		await expect(
			openNodeSqliteStorage(join(databaseDirectory, "storage.sqlite"), { prefix: "bad-prefix" }),
		).rejects.toThrow("Invalid SQLite schema prefix");
		await expect(stat(databaseDirectory)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("rejects persisted metadata corruption on reopen", async () => {
		const { storage, path } = await createSqliteStorage();
		await storage.close(context);
		openStorages.delete(storage);
		const database = new DatabaseSync(path);
		try {
			database.exec("DELETE FROM durable_metadata");
		} finally {
			database.close();
		}
		await expect(openNodeSqliteStorage(path)).rejects.toThrow("Durable SQLite metadata is missing");
	});

	it("rejects a document whose required base is missing", async () => {
		const { storage, path } = await createSqliteStorage();
		await createRoot(storage);
		const id = await storage.mintId<DocumentId>();
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: { id, kind: "corrupt", scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { retained: true } },
				},
			],
			context,
		);
		const database = new DatabaseSync(path);
		try {
			database.prepare("DELETE FROM document_revisions WHERE document_id = ?").run(id);
		} finally {
			database.close();
		}
		await expect(storage.document(id, "current", context)).rejects.toThrow(
			`Document ${id} is missing a required base`,
		);
	});

	it("round-trips arbitrary JSON document values through SQL serialization", async () => {
		const { storage } = await createSqliteStorage();
		await createRoot(storage);
		await fc.assert(
			fc.asyncProperty(
				fc.dictionary(fc.string({ maxLength: 20 }), fc.jsonValue({ maxDepth: 3 }), { maxKeys: 8 }),
				async (value) => {
					// Canonicalize as JSON first: JSON cannot represent negative zero. `copyJson` then proves the
					// generated tree is strict JSON without a cast.
					const input = copyJson(JSON.parse(JSON.stringify(value)));
					if (typeof input !== "object" || input === null || Array.isArray(input)) {
						throw new Error("Internal error: the document property generator produced no object");
					}
					const id = await storage.mintId<DocumentId>();
					await commitWrites(
						storage,
						[
							{
								type: "document.create",
								record: { id, kind: "json.property", scope: { kind: "session" }, key: `${id}` },
								content: { kind: "base", version: 1, value: input },
							},
						],
						context,
					);
					expect((await storage.document(id, "current", context))?.value).toEqual(input);
				},
			),
			{ numRuns: 40 },
		);
	});

	it("replays detached root replacements and follow-up edits while rejecting corrupt operations", async () => {
		const { storage, path } = await createSqliteStorage();
		await createRoot(storage);
		const id = await storage.mintId<DocumentId>();
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: { id, kind: "replay", scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { nested: { value: 1 }, rows: [] } },
				},
			],
			context,
		);
		await commitWrites(
			storage,
			[
				{
					type: "document.change",
					id,
					content: {
						kind: "delta",
						version: 1,
						ops: [["r", { nested: { value: 2 }, rows: [{ id: 1 }] }]],
					},
				},
			],
			context,
		);
		await commitWrites(
			storage,
			[
				{
					type: "document.change",
					id,
					content: {
						kind: "delta",
						version: 1,
						ops: [
							["s", ["nested", "value"], 3],
							["p", ["rows"], 1, 0, [{ id: 2 }]],
							["m", ["rows"], [1, 0]],
						],
					},
				},
			],
			context,
		);
		await commitWrites(
			storage,
			[
				{
					type: "document.change",
					id,
					content: { kind: "delta", version: 1, ops: [["s", ["nested", "value"], 4]] },
				},
			],
			context,
		);

		const expected = { nested: { value: 4 }, rows: [{ id: 2 }, { id: 1 }] };
		const first = (await storage.document(id, "current", context))!;
		expect(first.value).toEqual(expected);
		(first.value.nested as { value: number }).value = 99;
		(first.value.rows as Array<{ id: number }>)[0]!.id = 99;
		expect((await storage.document(id, "current", context))?.value).toEqual(expected);

		const database = new DatabaseSync(path);
		try {
			database
				.prepare(`UPDATE document_revisions SET content = ? WHERE document_id = ? AND seq =
					(SELECT max(seq) FROM document_revisions WHERE document_id = ?)`)
				.run('[["unknown"]]', id, id);
		} finally {
			database.close();
		}
		await expect(storage.document(id, "current", context)).rejects.toThrow("unknown op verb");
	});

	it("rolls SQL rows and sequence allocation back as one transaction", async () => {
		const { storage, path } = await createSqliteStorage();
		await createRoot(storage);
		const transientId = await storage.mintId<EntryId>();
		const transientTaskId = await storage.mintId<TaskId<JsonValue>>();
		const circular: { self?: unknown } = {};
		circular.self = circular;
		await expect(
			commitWrites(
				storage,
				[
					{ type: "entry", value: entry(transientId, ROOT_CONVERSATION_ID) },
					{
						type: "task",
						value: { ...pendingTask(transientTaskId), input: circular as unknown as JsonValue },
					},
				],
				context,
			),
		).rejects.toThrow("circular structure");
		expect(await storage.entry(transientId, context)).toBeUndefined();
		expect(await storage.task(transientTaskId, context)).toBeUndefined();
		const committedId = await storage.mintId<EntryId>();
		expect(
			await commitWrites(storage, [{ type: "entry", value: entry(committedId, ROOT_CONVERSATION_ID) }], context),
		).toBe(2);

		const db = new DatabaseSync(path, { readOnly: true });
		try {
			expect(scalar(db, "SELECT count(*) AS value FROM entries")).toBe(1);
			expect(scalar(db, "SELECT next_seq AS value FROM durable_metadata WHERE singleton = 1")).toBe(3);
		} finally {
			db.close();
		}
	});

	it("reconstructs recent and ancient rewindable points after reopen", async () => {
		const { storage, path } = await createSqliteStorage();
		await createRoot(storage);
		const id = await storage.mintId<DocumentId>();
		const record = {
			id,
			kind: "history",
			scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
			history: "rewindable",
			fork: "asOf",
		} satisfies DocumentCreate;
		const createdAt = await commitWrites(
			storage,
			[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 0 } } }],
			context,
		);
		let ancientAt = createdAt;
		let recentAt = createdAt;
		for (let count = 1; count <= 40; count++) {
			recentAt = await commitWrites(
				storage,
				[
					{
						type: "document.change",
						id,
						content:
							count === 20
								? { kind: "base", version: 1, value: { count } }
								: { kind: "delta", version: 1, ops: [["s", ["count"], count]] },
					},
				],
				context,
			);
			if (count === 5) ancientAt = recentAt;
		}
		await storage.close(context);
		openStorages.delete(storage);
		const reopened = await openNodeSqliteStorage(path);
		openStorages.add(reopened);
		expect((await reopened.document(id, ancientAt, context))?.value).toEqual({ count: 5 });
		expect((await reopened.document(id, recentAt, context))?.value).toEqual({ count: 40 });
	});

	it("uses indexes for exact addresses, exact scopes, entry history, and document revision tails", async () => {
		const { storage, path } = await createSqliteStorage();
		await storage.close(context);
		openStorages.delete(storage);
		const db = new DatabaseSync(path, { readOnly: true });
		try {
			const plans = [
				db
					.prepare(`EXPLAIN QUERY PLAN SELECT record FROM documents
						WHERE kind = ? AND scope_kind = ? AND owner_id = ? AND family = ? AND key_value = ?
						AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1`)
					.all("kind", "session", 0, 0, ""),
				db
					.prepare(`EXPLAIN QUERY PLAN SELECT record FROM documents
						WHERE kind = ? AND scope_kind = ? AND owner_id = ? AND family = ? AND key_value = ?
						AND created_at <= ? AND (retired_at IS NULL OR retired_at > ?)
						ORDER BY created_at DESC LIMIT 1`)
					.all("kind", "conversation", 1, 0, "", 10, 10),
				db
					.prepare(`EXPLAIN QUERY PLAN SELECT record FROM documents
						WHERE scope_kind = ? AND owner_id = ? AND kind = ? AND id > ? ORDER BY id LIMIT +?`)
					.all("task", 1, "kind", 0, 10),
				db
					.prepare(`EXPLAIN QUERY PLAN SELECT record FROM entries
						WHERE conversation_id = ? AND id <= ? ORDER BY id DESC LIMIT +?`)
					.all(1, 10, 10),
				db
					.prepare(`EXPLAIN QUERY PLAN SELECT record FROM entries
						WHERE conversation_id = ? AND head IS NOT NULL AND id <= ? ORDER BY id DESC LIMIT 1`)
					.all(1, 10),
				db
					.prepare("EXPLAIN QUERY PLAN SELECT record FROM tasks WHERE status = ? AND id > ? ORDER BY id LIMIT +?")
					.all("pending", 0, 10),
				db
					.prepare(`EXPLAIN QUERY PLAN SELECT seq, kind, version, content FROM document_revisions
						WHERE document_id = ? AND kind = 'base' AND seq <= ? ORDER BY seq DESC LIMIT 1`)
					.all(1, 10),
				db
					.prepare(`EXPLAIN QUERY PLAN SELECT seq, kind, version, content FROM document_revisions
						WHERE document_id = ? AND seq > ? AND seq <= ? ORDER BY seq`)
					.all(1, 5, 10),
			];
			const details = plans.map((plan) => plan.map((row) => (row as { readonly detail: string }).detail).join("\n"));
			expect(details[0]).toContain("documents_by_address");
			expect(details[1]).toContain("documents_by_address");
			expect(details[2]).toContain("documents_by_scope_kind");
			expect(details[3]).toContain("entries_by_conversation");
			expect(details[4]).toContain("entry_heads_by_conversation");
			expect(details[5]).toContain("tasks_by_status");
			expect(details[6]).toContain("document_revisions_by_kind");
			expect(details[7]).toContain("sqlite_autoindex_document_revisions_1");
			for (const detail of details.slice(0, 3)) expect(detail).not.toContain("SCAN documents");
			expect(details[7]).not.toContain("SCAN document_revisions");
		} finally {
			db.close();
		}
	});

	// D83: with a bound `LIMIT ?`, SQLite compiled a scan's statement again at every call.
	it.skipIf(!COUNTS_COMPILES)(
		"scans of another limit compile nothing once their statements are prepared (skipped where node:sqlite has no setAuthorizer)",
		async () => {
			const { db, compiles } = compileCounting();
			const storage = await SqliteStorageClass.open(db);
			openStorages.add(storage);
			await createRoot(storage);
			const scans = (limit: number) =>
				Promise.all([
					storage.scanConversations({}, limit, undefined, context),
					storage.scanEntries({ conversationId: ROOT_CONVERSATION_ID }, limit, undefined, context),
					storage.scanEntries(
						{ conversationId: ROOT_CONVERSATION_ID, order: "ascending" },
						limit,
						undefined,
						context,
					),
					storage.scanTasks({ status: "pending" }, limit, undefined, context),
					storage.scanSubmissions({}, limit, undefined, context),
					storage.scanDocuments({ scope: { kind: "session" }, at: "current" }, limit, undefined, context),
				]);
			await scans(1);
			const before = compiles();
			const pages = await scans(5);
			expect([pages[0].items.length, compiles() - before]).toEqual([1, 0]);
		},
	);

	it("reclaims current-only revisions only after a base or retirement", async () => {
		const { storage, path } = await createSqliteStorage();
		await createRoot(storage);
		const id = await storage.mintId<DocumentId>();
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: { id, kind: "latest", scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { count: 0 } },
				},
			],
			context,
		);
		for (let count = 1; count <= 10; count++) {
			await commitWrites(
				storage,
				[{ type: "document.change", id, content: { kind: "delta", version: 1, ops: [["s", ["count"], count]] } }],
				context,
			);
		}
		expect(revisionCount(path, id)).toBe(11);
		const revisions = new DatabaseSync(path, { readOnly: true });
		try {
			const row = revisions
				.prepare(
					"SELECT content FROM document_revisions WHERE document_id = ? AND kind = 'delta' ORDER BY seq DESC LIMIT 1",
				)
				.get(id) as { readonly content: string };
			expect(JSON.parse(row.content)).toEqual([["s", ["count"], 10]]);
		} finally {
			revisions.close();
		}
		await commitWrites(
			storage,
			[{ type: "document.change", id, content: { kind: "base", version: 1, value: { count: 11 } } }],
			context,
		);
		expect(revisionCount(path, id)).toBe(1);
		await commitWrites(
			storage,
			[
				{
					type: "document.change",
					id,
					content: { kind: "delta", version: 1, ops: [["r", { count: 12 }]] },
				},
			],
			context,
		);
		expect(revisionCount(path, id)).toBe(2);
		await commitWrites(storage, [{ type: "document.retire", id }], context);
		expect(revisionCount(path, id)).toBe(0);
	});

	it("auto-checkpoints WAL frames and truncates the WAL on close", async () => {
		const { storage, path } = await createSqliteStorage({ walAutoCheckpointPages: 1 });
		await createRoot(storage);
		for (let index = 0; index < 20; index++) {
			await commitWrites(
				storage,
				[
					{
						type: "entry",
						value: entry(await storage.mintId<EntryId>(), ROOT_CONVERSATION_ID, {
							text: "x".repeat(32 * 1024),
							index,
						}),
					},
				],
				context,
			);
		}
		const walPath = `${path}-wal`;
		expect((await stat(walPath)).size).toBeLessThan(512 * 1024);
		const observer = new DatabaseSync(path, { readOnly: true });
		try {
			expect(scalar(observer, "SELECT count(*) AS value FROM entries")).toBe(20);
			await storage.close(context);
			openStorages.delete(storage);
			expect((await stat(walPath)).size).toBe(0);
		} finally {
			observer.close();
		}
	});

	it("reuses pages released by current-only checkpoints", async () => {
		const { storage, path } = await createSqliteStorage();
		await createRoot(storage);
		const id = await storage.mintId<DocumentId>();
		const large = "x".repeat(512 * 1024);
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: { id, kind: "reuse", scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { text: large } },
				},
			],
			context,
		);
		await commitWrites(
			storage,
			[{ type: "document.change", id, content: { kind: "base", version: 1, value: { text: "small" } } }],
			context,
		);
		const before = new DatabaseSync(path, { readOnly: true });
		let pagesAfterDelete: number;
		let freeAfterDelete: number;
		try {
			pagesAfterDelete = scalar(before, "SELECT page_count AS value FROM pragma_page_count() ");
			freeAfterDelete = scalar(before, "SELECT freelist_count AS value FROM pragma_freelist_count() ");
		} finally {
			before.close();
		}
		expect(freeAfterDelete).toBeGreaterThan(0);
		await commitWrites(
			storage,
			[{ type: "document.change", id, content: { kind: "base", version: 1, value: { text: large } } }],
			context,
		);
		const after = new DatabaseSync(path, { readOnly: true });
		try {
			const pagesAfterReuse = scalar(after, "SELECT page_count AS value FROM pragma_page_count() ");
			const freeAfterReuse = scalar(after, "SELECT freelist_count AS value FROM pragma_freelist_count() ");
			expect(pagesAfterReuse).toBeLessThanOrEqual(pagesAfterDelete + 2);
			expect(freeAfterReuse).toBeLessThan(freeAfterDelete);
		} finally {
			after.close();
		}
	});

	it("keeps representative row and document storage bounded", async () => {
		const { storage, path } = await createSqliteStorage();
		await createRoot(storage);
		for (let index = 0; index < 100; index++) {
			await commitWrites(
				storage,
				[
					{
						type: "entry",
						value: entry(await storage.mintId<EntryId>(), ROOT_CONVERSATION_ID, {
							index,
							text: "x".repeat(1_024),
						}),
					},
				],
				context,
			);
		}
		const documentId = await storage.mintId<DocumentId>();
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: {
						id: documentId,
						kind: "size.history",
						scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
						history: "rewindable",
						fork: "asOf",
					},
					content: { kind: "base", version: 1, value: { count: 0 } },
				},
			],
			context,
		);
		for (let count = 1; count <= 100; count++) {
			await commitWrites(
				storage,
				[
					{
						type: "document.change",
						id: documentId,
						content: { kind: "delta", version: 1, ops: [["s", ["count"], count]] },
					},
				],
				context,
			);
		}
		await storage.close(context);
		openStorages.delete(storage);
		expect((await stat(path)).size).toBeLessThan(1024 * 1024);
	});

	it("includes Number.MAX_SAFE_INTEGER records on descending first scans, matching MemoryStorage", async () => {
		const maxId = Number.MAX_SAFE_INTEGER;
		// Conversations
		{
			const sqlite = (await createSqliteStorage()).storage;
			const memory = new MemoryStorage();
			const maxConversation = idFromNumber<ConversationId>(maxId);
			for (const store of [sqlite, memory]) {
				await commitWrites(
					store,
					[
						{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
						{ type: "conversation", value: { id: maxConversation } },
					],
					context,
				);
			}
			const sqlitePage1 = await sqlite.scanConversations({ order: "descending" }, 1, undefined, context);
			const memoryPage1 = await memory.scanConversations({ order: "descending" }, 1, undefined, context);
			expect(sqlitePage1.items.map((item) => item.id)).toEqual([maxConversation]);
			expect(sqlitePage1).toEqual(memoryPage1);
			const sqlitePage2 = await sqlite.scanConversations({ order: "descending" }, 1, sqlitePage1.next, context);
			expect(sqlitePage2.items.map((item) => item.id)).toEqual([ROOT_CONVERSATION_ID]);
		}
		// Tasks
		{
			const sqlite = (await createSqliteStorage()).storage;
			const memory = new MemoryStorage();
			const earlyTask = idFromNumber<TaskId<JsonValue>>(2);
			const maxTask = idFromNumber<TaskId<JsonValue>>(maxId);
			for (const store of [sqlite, memory]) {
				await createRoot(store);
				await commitWrites(
					store,
					[
						{ type: "task", value: pendingTask(earlyTask) },
						{ type: "task", value: pendingTask(maxTask) },
					],
					context,
				);
			}
			const sqlitePage1 = await sqlite.scanTasks({ order: "descending" }, 1, undefined, context);
			const memoryPage1 = await memory.scanTasks({ order: "descending" }, 1, undefined, context);
			expect(sqlitePage1.items.map((item) => item.id)).toEqual([maxTask]);
			expect(sqlitePage1).toEqual(memoryPage1);
			const sqlitePage2 = await sqlite.scanTasks({ order: "descending" }, 1, sqlitePage1.next, context);
			expect(sqlitePage2.items.map((item) => item.id)).toEqual([earlyTask]);
		}
		// Submissions
		{
			const sqlite = (await createSqliteStorage()).storage;
			const memory = new MemoryStorage();
			const earlySubmission: SubmissionRecord = {
				id: idFromNumber<SubmissionId>(2),
				conversationId: ROOT_CONVERSATION_ID,
				type: "input",
				status: "queued",
			};
			const maxSubmission: SubmissionRecord = {
				id: idFromNumber<SubmissionId>(maxId),
				conversationId: ROOT_CONVERSATION_ID,
				type: "input",
				status: "queued",
			};
			for (const store of [sqlite, memory]) {
				await createRoot(store);
				await commitWrites(
					store,
					[
						{ type: "submission", value: earlySubmission },
						{ type: "submission", value: maxSubmission },
					],
					context,
				);
			}
			const sqlitePage1 = await sqlite.scanSubmissions({ order: "descending" }, 1, undefined, context);
			const memoryPage1 = await memory.scanSubmissions({ order: "descending" }, 1, undefined, context);
			expect(sqlitePage1.items.map((item) => item.id)).toEqual([maxSubmission.id]);
			expect(sqlitePage1).toEqual(memoryPage1);
			const sqlitePage2 = await sqlite.scanSubmissions({ order: "descending" }, 1, sqlitePage1.next, context);
			expect(sqlitePage2.items.map((item) => item.id)).toEqual([earlySubmission.id]);
		}
	});
});
