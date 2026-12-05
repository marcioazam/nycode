// The record ID namespace, batched commits and close (storage conformance cases, split from `storage-conformance.ts` for the 800-line limit).

import type { JsonValue } from "@nycode/chord/json";
import { idFromNumber } from "../../../ids.ts";
import type { Storage } from "../../../storage/types.ts";
import {
	type ConversationId,
	type DocumentCreate,
	type DocumentId,
	type EntryId,
	ROOT_CONVERSATION_ID,
	type Seq,
	type TaskId,
} from "../../../types.ts";
import type { StorageConformanceCase, StorageConformanceOptions } from "../../types.ts";
import { commitWrites } from "../commit-writes.ts";
import { context, createCase, createRoot, type Expect, entry, pendingTask } from "./helpers.ts";

/** The record ID namespace, batched commits and close. */
export function batchesCases(options: StorageConformanceOptions, expect: Expect): StorageConformanceCase[] {
	return [
		createCase(options, "keeps one global record ID namespace and rejects exhausted ID minting", async (storage) => {
			const rootId = await createRoot(storage);
			const explicitEntryId = idFromNumber<EntryId>(100);
			await commitWrites(storage, [{ type: "entry", value: entry(explicitEntryId, rootId) }], context);
			expect(await storage.mintId<EntryId>()).toBe(101);
			await expect(
				commitWrites(
					storage,
					[{ type: "task", value: pendingTask(idFromNumber<TaskId<JsonValue>>(explicitEntryId), rootId) }],
					context,
				),
			).rejects.toThrow(`ID ${explicitEntryId} already belongs to entry`);

			await commitWrites(
				storage,
				[{ type: "entry", value: entry(idFromNumber<EntryId>(Number.MAX_SAFE_INTEGER), rootId, "last-id") }],
				context,
			);
			await expect(storage.mintId<EntryId>()).rejects.toThrow("ID space is exhausted");
			await expect(storage.mintId<EntryId>()).rejects.toThrow("ID space is exhausted");
		}),

		createCase(
			options,
			"commits batches in order, each with its seq, checked against the earlier ones",
			async (storage) => {
				const rootId = await createRoot(storage);
				const firstId = await storage.mintId<EntryId>();
				const lastId = await storage.mintId<EntryId>();
				const documentId = await storage.mintId<DocumentId>();
				const receipts: [number, Seq][] = [];
				let read: ReturnType<Storage["entry"]> | undefined;
				const result = await storage.commit(
					[
						[
							{ type: "entry", value: entry(firstId, rootId) },
							{
								type: "document.create",
								record: {
									id: documentId,
									kind: "batch.doc",
									scope: { kind: "conversation", conversationId: rootId },
									history: "latest",
									fork: "initial",
								},
								content: { kind: "base", version: 1, value: { count: 1 } },
							},
						],
						// Changes the document the batch before created.
						[
							{
								type: "document.change",
								id: documentId,
								content: { kind: "delta", version: 1, ops: [["s", ["count"], 2]] },
							},
						],
						[{ type: "entry", value: entry(lastId, rootId) }],
					],
					(index, seq) => {
						receipts.push([index, seq]);
						// Receipts follow the last durable batch: a read started at the first observes it.
						read ??= storage.entry(lastId, context);
					},
					context,
				);
				expect(result).toEqual({ kind: "stored", stored: 3 });
				expect(receipts.map(([index]) => index)).toEqual([0, 1, 2]);
				const [[, first], [, second], [, last]] = receipts as [[number, Seq], [number, Seq], [number, Seq]];
				expect(second).toBeGreaterThan(first);
				expect(last).toBeGreaterThan(second);
				expect((await read)?.commitSeq).toBe(last);
				expect((await storage.entry(firstId, context))?.commitSeq).toBe(first);
				expect((await storage.document(documentId, "current", context))?.value).toEqual({ count: 2 });
				const next = await commitWrites(
					storage,
					[{ type: "entry", value: entry(await storage.mintId<EntryId>(), rootId) }],
					context,
				);
				expect(next).toBeGreaterThan(last);
			},
		),

		createCase(options, "stores the batches before the first one refused, and none after it", async (storage) => {
			const rootId = await createRoot(storage);
			const firstId = await storage.mintId<EntryId>();
			const afterId = await storage.mintId<EntryId>();
			const receipts: number[] = [];
			const result = await storage.commit(
				[
					[{ type: "entry", value: entry(firstId, rootId) }],
					// Refused against the state the first batch left: the ID is taken now.
					[
						{ type: "task", value: pendingTask(await storage.mintId<TaskId<JsonValue>>(), rootId) },
						{ type: "entry", value: entry(firstId, rootId) },
					],
					[{ type: "entry", value: entry(afterId, rootId) }],
				],
				(index) => receipts.push(index),
				context,
			);
			expect(result.stored).toBe(1);
			expect(result.kind === "refused" && String(result.refused)).toBe(
				`Error: ID ${firstId} already belongs to entry`,
			);
			expect(receipts).toEqual([0]);
			expect(await storage.entry(firstId, context)).toBeDefined();
			expect(await storage.entry(afterId, context)).toBeUndefined();
			expect((await storage.scanTasks({}, 10, undefined, context)).items.map((task) => task.id)).toEqual([]);

			// A refused first batch stores nothing; the storage goes on.
			const refused = await storage.commit(
				[[{ type: "conversation", value: { id: rootId } }]],
				(index) => receipts.push(index),
				context,
			);
			expect(refused.stored).toBe(0);
			expect(refused.kind === "refused" && String(refused.refused)).toBe(
				`Error: ID ${rootId} already belongs to conversation`,
			);
			expect(receipts).toEqual([0]);
			await commitWrites(storage, [{ type: "entry", value: entry(afterId, rootId) }], context);
			expect(await storage.entry(afterId, context)).toBeDefined();
		}),

		createCase(
			options,
			"refuses a later batch its own malformed actions fail, keeping the batches before it",
			async (storage) => {
				const rootId = await createRoot(storage);
				const documentId = await storage.mintId<DocumentId>();
				await commitWrites(
					storage,
					[
						{
							type: "document.create",
							record: { id: documentId, kind: "staged", scope: { kind: "session" } },
							content: { kind: "base", version: 1, value: { n: 1 } },
						},
					],
					context,
				);
				const firstId = await storage.mintId<EntryId>();
				const secondId = await storage.mintId<EntryId>();
				const afterId = await storage.mintId<EntryId>();
				const receipts: number[] = [];
				const result = await storage.commit(
					[
						[{ type: "entry", value: entry(firstId, rootId) }],
						// Malformed in itself, whatever is stored: one document retired twice.
						[
							{ type: "entry", value: entry(secondId, rootId) },
							{ type: "document.retire", id: documentId },
							{ type: "document.retire", id: documentId },
						],
						[{ type: "entry", value: entry(afterId, rootId) }],
					],
					(index) => receipts.push(index),
					context,
				);
				expect(result.stored).toBe(1);
				expect(result.kind).toBe("refused");
				expect(receipts).toEqual([0]);
				expect(await storage.entry(firstId, context)).toBeDefined();
				expect(await storage.entry(secondId, context)).toBeUndefined();
				expect(await storage.entry(afterId, context)).toBeUndefined();
				expect((await storage.document(documentId, "current", context))?.value).toEqual({ n: 1 });
			},
		),

		createCase(options, "resolves a batched copy against the state the earlier batches left", async (storage) => {
			const rootId = await createRoot(storage);
			const childId = await storage.mintId<ConversationId>();
			const sourceId = await storage.mintId<DocumentId>();
			const copyId = await storage.mintId<DocumentId>();
			const record = (id: DocumentId, conversationId: ConversationId): DocumentCreate => ({
				id,
				kind: "batch.copy",
				scope: { kind: "conversation", conversationId },
				history: "rewindable",
				fork: "asOf",
			});
			const seqs: Seq[] = [];
			const result = await storage.commit(
				[
					[
						{
							type: "document.create",
							record: record(sourceId, rootId),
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
							record: record(copyId, childId),
							source: { id: sourceId, at: "current" },
						},
					],
				],
				(_index, seq) => seqs.push(seq),
				context,
			);
			expect(result).toEqual({ kind: "stored", stored: 3 });
			expect((await storage.document(copyId, "current", context))?.value).toEqual({ count: 2 });
			expect((await storage.document(sourceId, seqs[0]!, context))?.value).toEqual({ count: 1 });

			// A copy whose source the same batch changes is refused before the batch writes anything.
			const laterId = await storage.mintId<ConversationId>();
			const laterCopyId = await storage.mintId<DocumentId>();
			const refused = await storage.commit(
				[
					[
						{ type: "conversation", value: { id: laterId } },
						{
							type: "document.copy",
							record: record(laterCopyId, laterId),
							source: { id: sourceId, at: "current" },
						},
						{
							type: "document.change",
							id: sourceId,
							content: { kind: "delta", version: 1, ops: [["s", ["count"], 3]] },
						},
					],
				],
				() => {},
				context,
			);
			expect(refused.stored).toBe(0);
			expect(refused.kind).toBe("refused");
			expect(await storage.conversation(laterId, context)).toBeUndefined();
			expect((await storage.document(sourceId, "current", context))?.value).toEqual({ count: 2 });
		}),

		createCase(options, "rejects every operation after close", async (storage) => {
			await createRoot(storage);
			await storage.close(context);
			await expect(storage.conversation(ROOT_CONVERSATION_ID, context)).rejects.toThrow("closed");
			await expect(
				commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context),
			).rejects.toThrow("closed");
			await expect(storage.mintId<ConversationId>()).rejects.toThrow("closed");
		}),
	];
}
