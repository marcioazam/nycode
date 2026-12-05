// SqliteStorage batches.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SqliteDatabase, SqliteValue } from "@nycode/chord/sqlite";
import { describe, expect, it } from "vitest";
import { SqliteStorage as SqliteStorageClass } from "../../../../src/storage/sqlite/index.ts";
import { openNodeSqliteDatabase } from "../../../../src/storage/sqlite/node.ts";
import type { StorageWrite } from "../../../../src/storage/types.ts";
import { commitWrites } from "../../../../src/testing/storage/commit-writes.ts";
import type { ConversationId, DocumentCreate, DocumentId, EntryId } from "../../../../src/types.ts";
import { ROOT_CONVERSATION_ID } from "../../../../src/types.ts";
import { context, createSqliteStorage, openStorages, tempDirectories } from "./storage-test-support.ts";

describe("SqliteStorage batches", () => {
	/** `database` whose transactions' `get` and `all` calls fail where `fail` returns a failure for the call. */
	function faultyDatabase(
		database: SqliteDatabase,
		fail: (method: "get" | "all", sql: string) => (() => Promise<never>) | undefined,
	): SqliteDatabase {
		return {
			exec: (sql) => database.exec(sql),
			run: (sql, ...params) => database.run(sql, ...params),
			runCounted: (sql, ...params) => database.runCounted(sql, ...params),
			get: (sql, ...params) => database.get(sql, ...params),
			all: (sql, ...params) => database.all(sql, ...params),
			close: () => database.close(),
			transaction: (callback) =>
				database.transaction((transaction) =>
					callback({
						exec: (sql) => transaction.exec(sql),
						run: (sql, ...params) => transaction.run(sql, ...params),
						runCounted: (sql, ...params) => transaction.runCounted(sql, ...params),
						get: <T extends object>(sql: string, ...params: SqliteValue[]) => {
							const failure = fail("get", sql);
							return failure === undefined ? transaction.get<T>(sql, ...params) : failure();
						},
						all: <T extends object>(sql: string, ...params: SqliteValue[]) => {
							const failure = fail("all", sql);
							return failure === undefined ? transaction.all<T>(sql, ...params) : failure();
						},
					}),
				),
		};
	}

	async function openDatabase(): Promise<SqliteDatabase> {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-sqlite-"));
		tempDirectories.add(directory);
		return openNodeSqliteDatabase(join(directory, "storage.sqlite"));
	}

	for (const mode of ["undefined rejection", "synchronous throw"] as const) {
		it(`rejects the whole call, the batches written before it included, when a copy's source read fails with a ${mode}`, async () => {
			// The first batch passes its checks; the second batch's copy reads its source from the database, so the first
			// is written before that read, which fails.
			let failCopy = false;
			const storage = await SqliteStorageClass.open(
				faultyDatabase(await openDatabase(), (method, sql) => {
					if (!failCopy || method !== "get" || !sql.includes("SELECT record FROM documents WHERE id = ?")) return;
					return () => {
						if (mode === "synchronous throw") throw new Error("sync driver failure");
						return Promise.reject(undefined);
					};
				}),
			);
			openStorages.add(storage);
			await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
			const record = (id: DocumentId, conversationId: ConversationId): DocumentCreate => ({
				id,
				kind: "copied",
				scope: { kind: "conversation", conversationId },
				history: "rewindable",
				fork: "asOf",
			});
			const sourceId = await storage.mintId<DocumentId>();
			await commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: record(sourceId, ROOT_CONVERSATION_ID),
						content: { kind: "base", version: 1, value: { n: 1 } },
					},
				],
				context,
			);
			const entryId = await storage.mintId<EntryId>();
			const childId = await storage.mintId<ConversationId>();
			const batches: StorageWrite[][] = [
				[{ type: "entry", value: { id: entryId, conversationId: ROOT_CONVERSATION_ID, kind: "note" } }],
				[
					{ type: "conversation", value: { id: childId } },
					{
						type: "document.copy",
						record: record(await storage.mintId<DocumentId>(), childId),
						source: { id: sourceId, at: "current" },
					},
				],
			];
			failCopy = true;
			const receipts: number[] = [];
			const outcome = await storage
				.commit(batches, (index) => receipts.push(index), context)
				.then(
					() => "resolved",
					() => "rejected",
				);
			failCopy = false;
			expect(outcome).toBe("rejected");
			expect(receipts).toEqual([]);
			expect(await storage.entry(entryId, context)).toBeUndefined();
			expect(await storage.conversation(childId, context)).toBeUndefined();
		});
	}

	it("rejects the whole call when a copy source's stored base is missing", async () => {
		// Copying must refuse an invalid source, but missing stored revisions are corruption: the transaction's
		// outcome is unknown and the batches before the copy must roll back instead of committing as a refusal prefix.
		const { storage, path } = await createSqliteStorage();
		await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
		const sourceId = await storage.mintId<DocumentId>();
		const record = (id: DocumentId, conversationId: ConversationId): DocumentCreate => ({
			id,
			kind: "corrupt.copy",
			scope: { kind: "conversation", conversationId },
			history: "rewindable",
			fork: "asOf",
		});
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: record(sourceId, ROOT_CONVERSATION_ID),
					content: { kind: "base", version: 1, value: { n: 1 } },
				},
			],
			context,
		);
		const database = new DatabaseSync(path);
		try {
			database.prepare("DELETE FROM document_revisions WHERE document_id = ?").run(sourceId);
		} finally {
			database.close();
		}

		const childId = await storage.mintId<ConversationId>();
		const copyId = await storage.mintId<DocumentId>();
		const receipts: number[] = [];
		await expect(
			storage.commit(
				[
					[{ type: "conversation", value: { id: childId } }],
					[
						{
							type: "document.copy",
							record: record(copyId, childId),
							source: { id: sourceId, at: "current" },
						},
					],
				],
				(index) => receipts.push(index),
				context,
			),
		).rejects.toThrow(`Document ${sourceId} is missing a required base`);
		expect(receipts).toEqual([]);
		expect(await storage.conversation(childId, context)).toBeUndefined();
		expect(await storage.document(copyId, "current", context)).toBeUndefined();
	});

	/** How a check's read of record types fails in the database. */
	const failures: Record<string, () => Promise<never>> = {
		"an Error rejection": () => Promise.reject(new Error("disk I/O error")),
		"a synchronous throw": () => {
			throw new Error("disk I/O error");
		},
		"a primitive rejection": () => Promise.reject("disk I/O error"),
		"an undefined rejection": () => Promise.reject(undefined),
	};
	for (const [name, fail] of Object.entries(failures)) {
		it(`rejects a batch call whose check read fails in the database with ${name}, and refuses only for its own checks`, async () => {
			// A driver failure in the checks' read of record types, armed for the next batch call.
			let failCheck = false;
			const storage = await SqliteStorageClass.open(
				faultyDatabase(await openDatabase(), (_method, sql) =>
					failCheck && sql.includes("record_type") ? fail : undefined,
				),
			);
			openStorages.add(storage);
			await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
			const first = await storage.mintId<EntryId>();
			const second = await storage.mintId<EntryId>();
			const batches: StorageWrite[][] = [first, second].map((id) => [
				{ type: "entry", value: { id, conversationId: ROOT_CONVERSATION_ID, kind: "note" } },
			]);
			failCheck = true;
			const receipts: number[] = [];
			const outcome = await storage
				.commit(batches, (index) => receipts.push(index), context)
				.then(
					(result) => ({ kind: "resolved", result }),
					() => ({ kind: "rejected" }),
				);
			failCheck = false;
			// Unknown outcome, rolled back whole: nothing received, nothing stored.
			expect(outcome).toEqual({ kind: "rejected" });
			expect(receipts).toEqual([]);
			expect(await storage.entry(first, context)).toBeUndefined();
			// Durable's own check still refuses, keeping the batches before it.
			const refused = await storage.commit(
				[batches[0]!, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }]],
				(index) => receipts.push(index),
				context,
			);
			expect(refused.stored).toBe(1);
			expect(refused.kind === "refused" && String(refused.refused)).toContain("already belongs to conversation");
			expect(receipts).toEqual([0]);
			expect(await storage.entry(first, context)).toBeDefined();
		});
	}
});
