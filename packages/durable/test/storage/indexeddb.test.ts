/// <reference lib="dom" />

import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import { registerStorageConformance } from "@nycode/durable/testing";
import { IDBKeyRange as FakeIDBKeyRange, IDBObjectStore as FakeIDBObjectStore, IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { IndexedDbStorage } from "../../src/storage/indexeddb.ts";
import type { Storage, StorageWrite } from "../../src/storage/types.ts";
import { commitWrites } from "../../src/testing/storage/commit-writes.ts";
import type {
	ConversationId,
	DocumentCreate,
	DocumentId,
	EntryId,
	Seq,
	SubmissionId,
	TaskId,
} from "../../src/types.ts";
import { ROOT_CONVERSATION_ID } from "../../src/types.ts";
import { ReopeningStorage } from "./reopening-storage.ts";
import { createRoot, pendingTask } from "./storage-fixtures.ts";

Object.defineProperty(globalThis, "IDBKeyRange", { configurable: true, value: FakeIDBKeyRange });

const context = BACKGROUND_CONTEXT;

async function withStorage(use: (storage: Storage) => Promise<void>): Promise<void> {
	const indexedDB = new IDBFactory();
	const storage = await IndexedDbStorage.open("conformance", { indexedDB });
	try {
		await use(storage);
	} finally {
		await storage.close(context);
	}
}

registerStorageConformance({ describe, expect, it }, "IndexedDbStorage", withStorage);

registerStorageConformance({ describe, expect, it }, "IndexedDbStorage across reopen", async (use) => {
	const indexedDB = new IDBFactory();
	const name = "reopening-conformance";
	const created = await IndexedDbStorage.open(name, { indexedDB });
	await created.close(context);
	const reopen = () => IndexedDbStorage.open(name, { indexedDB });
	const storage = new ReopeningStorage(await reopen(), reopen);
	try {
		await use(storage);
	} finally {
		await storage.close(context);
	}
});

it("persists minted IDs across reopen", async () => {
	const indexedDB = new IDBFactory();
	const storage = await IndexedDbStorage.open("mint-reopen", { indexedDB });
	expect(await storage.mintId<EntryId>()).toBe(2);
	await storage.close(context);
	const reopened = await IndexedDbStorage.open("mint-reopen", { indexedDB });
	try {
		expect(await reopened.mintId<EntryId>()).toBe(3);
	} finally {
		await reopened.close(context);
	}
});

it("rolls back table writes when a later document copy fails", async () => {
	const indexedDB = new IDBFactory();
	const storage = await IndexedDbStorage.open("atomic-copy", { indexedDB });
	try {
		await createRoot(storage);
		const sourceId = await storage.mintId<DocumentId>();
		const source = {
			id: sourceId,
			kind: "source",
			scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
			history: "rewindable",
			fork: "asOf",
		} satisfies DocumentCreate;
		await commitWrites(
			storage,
			[{ type: "document.create", record: source, content: { kind: "base", version: 1, value: { count: 1 } } }],
			context,
		);
		const taskId = await storage.mintId<TaskId<JsonValue>>();
		const copyId = await storage.mintId<DocumentId>();
		await expect(
			commitWrites(
				storage,
				[
					{ type: "task", value: pendingTask(taskId) },
					{
						type: "document.copy",
						record: { ...source, id: copyId, kind: "mismatch" },
						source: { id: sourceId, at: "current" },
					},
				],
				context,
			),
		).rejects.toThrow("was rejected");
		expect(await storage.task(taskId, context)).toBeUndefined();
		expect(await storage.document(copyId, "current", context)).toBeUndefined();
	} finally {
		await storage.close(context);
	}
});

it("scans entries and head markers through fork ancestry", async () => {
	const indexedDB = new IDBFactory();
	const storage = await IndexedDbStorage.open("fork-ancestry", { indexedDB });
	try {
		await createRoot(storage);
		const rootFirst = await storage.mintId<EntryId>();
		const rootMarker = await storage.mintId<EntryId>();
		await commitWrites(
			storage,
			[
				{ type: "entry", value: { id: rootFirst, conversationId: ROOT_CONVERSATION_ID, kind: "first" } },
				{
					type: "entry",
					value: {
						id: rootMarker,
						conversationId: ROOT_CONVERSATION_ID,
						kind: "marker",
						head: rootFirst,
					},
				},
			],
			context,
		);
		const childId = await storage.mintId<ConversationId>();
		await commitWrites(
			storage,
			[
				{
					type: "conversation",
					value: { id: childId, parent: { conversationId: ROOT_CONVERSATION_ID, at: rootMarker } },
				},
			],
			context,
		);
		const childEntry = await storage.mintId<EntryId>();
		await commitWrites(
			storage,
			[{ type: "entry", value: { id: childEntry, conversationId: childId, kind: "child" } }],
			context,
		);
		expect(
			(await storage.scanEntries({ conversationId: childId }, 10, undefined, context)).items.map(({ id }) => id),
		).toEqual([childEntry, rootMarker, rootFirst]);
		expect((await storage.findLatestHeadMarker(childId, undefined, context))?.id).toBe(rootMarker);
	} finally {
		await storage.close(context);
	}
});

it("keeps one readwrite transaction active through many mixed writes", async () => {
	const indexedDB = new IDBFactory();
	const storage = await IndexedDbStorage.open("large-commit", { indexedDB });
	try {
		await createRoot(storage);
		const writes: StorageWrite[] = [];
		let lastEntryId: EntryId | undefined;
		let lastTaskId: TaskId<JsonValue> | undefined;
		let lastSubmissionId: SubmissionId | undefined;
		let lastDocumentId: DocumentId | undefined;
		for (let index = 0; index < 40; index++) {
			lastEntryId = await storage.mintId<EntryId>();
			lastTaskId = await storage.mintId<TaskId<JsonValue>>();
			lastSubmissionId = await storage.mintId<SubmissionId>();
			lastDocumentId = await storage.mintId<DocumentId>();
			writes.push(
				{
					type: "entry",
					value: { id: lastEntryId, conversationId: ROOT_CONVERSATION_ID, kind: "bulk", data: { index } },
				},
				{ type: "task", value: pendingTask(lastTaskId) },
				{
					type: "submission",
					value: {
						id: lastSubmissionId,
						conversationId: ROOT_CONVERSATION_ID,
						requestId: `bulk-${index}`,
						type: "input",
						status: "queued",
					},
				},
				{
					type: "document.create",
					record: { id: lastDocumentId, kind: "bulk", key: String(index), scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { index } },
				},
			);
		}
		await commitWrites(storage, writes, context);
		expect((await storage.entry(lastEntryId!, context))?.entry.data).toEqual({ index: 39 });
		expect(await storage.task(lastTaskId!, context)).toEqual(pendingTask(lastTaskId!));
		expect((await storage.submission(lastSubmissionId!, context))?.requestId).toBe("bulk-39");
		expect((await storage.document(lastDocumentId!, "current", context))?.value).toEqual({ index: 39 });
	} finally {
		await storage.close(context);
	}
});

describe("commit", () => {
	/** An entry of the root conversation. */
	const entryWrite = (id: EntryId): StorageWrite => ({
		type: "entry",
		value: { id, conversationId: ROOT_CONVERSATION_ID, kind: "batch" },
	});
	const sourceRecord = (id: DocumentId, conversationId: ConversationId = ROOT_CONVERSATION_ID): DocumentCreate => ({
		id,
		kind: "source",
		scope: { kind: "conversation", conversationId },
		history: "rewindable",
		fork: "asOf",
	});

	/** Opens a storage with its root conversation, runs `test` on it, closes it. */
	async function withRootedStorage(name: string, test: (storage: IndexedDbStorage) => Promise<void>): Promise<void> {
		const storage = await IndexedDbStorage.open(name, { indexedDB: new IDBFactory() });
		try {
			await createRoot(storage);
			await test(storage);
		} finally {
			await storage.close(context);
		}
	}

	it("stores the batches before a refused one, and the storage goes on", () =>
		withRootedStorage("batch-prefix", async (storage) => {
			const first = await storage.mintId<EntryId>();
			const after = await storage.mintId<EntryId>();
			const receipts: [number, Seq][] = [];
			const result = await storage.commit(
				[[entryWrite(first)], [entryWrite(first)], [entryWrite(after)]],
				(index, seq) => receipts.push([index, seq]),
				context,
			);
			expect(result.stored).toBe(1);
			expect(result.kind === "refused" && String(result.refused)).toBe(
				`Error: ID ${first} already belongs to entry`,
			);
			expect(receipts.map(([index]) => index)).toEqual([0]);
			expect((await storage.entry(first, context))?.commitSeq).toBe(receipts[0]![1]);
			expect(await storage.entry(after, context)).toBeUndefined();
			// The prefix advanced the metadata: the next commit takes the next seq.
			const next = await commitWrites(storage, [entryWrite(after)], context);
			expect(next).toBe(receipts[0]![1] + 1);
		}));

	it("resolves a copy against the state an earlier batch of the call left", () =>
		withRootedStorage("batch-copy", async (storage) => {
			const sourceId = await storage.mintId<DocumentId>();
			const childId = await storage.mintId<ConversationId>();
			const copyId = await storage.mintId<DocumentId>();
			const result = await storage.commit(
				[
					[
						{
							type: "document.create",
							record: sourceRecord(sourceId),
							content: { kind: "base", version: 1, value: { count: 1 } },
						},
					],
					[
						{
							type: "document.change",
							id: sourceId,
							content: { kind: "delta", version: 1, ops: [["s", ["count"], 2]] },
						},
					],
					[
						{ type: "conversation", value: { id: childId } },
						{
							type: "document.copy",
							record: sourceRecord(copyId, childId),
							source: { id: sourceId, at: "current" },
						},
					],
				],
				() => {},
				context,
			);
			expect(result).toEqual({ kind: "stored", stored: 3 });
			expect((await storage.document(copyId, "current", context))?.value).toEqual({ count: 2 });
		}));

	it("refuses a batch whose copy fails before it writes anything, keeping the batches before it", () =>
		withRootedStorage("batch-copy-refused", async (storage) => {
			const sourceId = await storage.mintId<DocumentId>();
			await commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: sourceRecord(sourceId),
						content: { kind: "base", version: 1, value: { count: 1 } },
					},
				],
				context,
			);
			const first = await storage.mintId<EntryId>();
			const taskId = await storage.mintId<TaskId<JsonValue>>();
			const copyId = await storage.mintId<DocumentId>();
			const result = await storage.commit(
				[
					[entryWrite(first)],
					// The task comes before the copy: the refusal must leave it unwritten.
					[
						{ type: "task", value: pendingTask(taskId) },
						{
							type: "document.copy",
							record: { ...sourceRecord(copyId), kind: "mismatch" },
							source: { id: sourceId, at: "current" },
						},
					],
				],
				() => {},
				context,
			);
			expect(result.stored).toBe(1);
			expect(result.kind === "refused" && String(result.refused)).toContain(`Document copy ${copyId} was rejected`);
			expect(await storage.entry(first, context)).toBeDefined();
			expect(await storage.task(taskId, context)).toBeUndefined();
			expect(await storage.document(copyId, "current", context)).toBeUndefined();
		}));

	it("rejects with nothing stored when IndexedDB fails during a batch's checks", () =>
		withRootedStorage("batch-check-failure", async (storage) => {
			const first = await storage.mintId<EntryId>();
			const second = await storage.mintId<EntryId>();
			const get = FakeIDBObjectStore.prototype.get;
			const failure = new DOMException("disk gone", "UnknownError");
			const spy = vi.spyOn(FakeIDBObjectStore.prototype, "get").mockImplementation(function (
				this: InstanceType<typeof FakeIDBObjectStore>,
				key: Parameters<typeof get>[0],
			) {
				if (this.name === "record_ids" && key === second) throw failure;
				return get.call(this, key);
			});
			const receipts: number[] = [];
			try {
				await expect(
					storage.commit([[entryWrite(first)], [entryWrite(second)]], (index) => receipts.push(index), context),
				).rejects.toBe(failure);
			} finally {
				spy.mockRestore();
			}
			expect(receipts).toEqual([]);
			expect(await storage.entry(first, context)).toBeUndefined();
			await commitWrites(storage, [entryWrite(first)], context);
			expect(await storage.entry(first, context)).toBeDefined();
		}));

	it("rejects with nothing stored when IndexedDB fails during a batch's writes", () =>
		withRootedStorage("batch-write-failure", async (storage) => {
			const first = await storage.mintId<EntryId>();
			const second = await storage.mintId<EntryId>();
			// A function cannot be stored: the put throws IndexedDB's `DataCloneError`.
			const unstorable = {
				type: "entry",
				value: { id: second, conversationId: ROOT_CONVERSATION_ID, kind: "batch", data: { f: () => {} } },
			} as unknown as StorageWrite;
			const receipts: number[] = [];
			await expect(
				storage.commit([[entryWrite(first)], [unstorable]], (index) => receipts.push(index), context),
			).rejects.toMatchObject({ name: "DataCloneError" });
			expect(receipts).toEqual([]);
			expect(await storage.entry(first, context)).toBeUndefined();
			expect(await storage.entry(second, context)).toBeUndefined();
		}));
});
