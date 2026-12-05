// Logical addresses, document lifecycle failures and rollbacks (storage conformance cases, split from `storage-conformance.ts` for the 800-line limit).

import type { JsonValue } from "@nycode/chord/json";
import type { StorageWrite } from "../../../storage/types.ts";
import type { DocumentCreate, DocumentId, EntryId, SubmissionId, SubmissionRecord, TaskId } from "../../../types.ts";
import type { StorageConformanceCase, StorageConformanceOptions } from "../../types.ts";
import { commitWrites } from "../commit-writes.ts";
import { context, createCase, createRoot, type Expect, entry, pendingTask } from "./helpers.ts";

/** Logical addresses, document lifecycle failures and rollbacks. */
export function addressesCases(options: StorageConformanceOptions, expect: Expect): StorageConformanceCase[] {
	return [
		createCase(options, "indexes logical addresses and exact-scope scans independently", async (storage) => {
			const rootId = await createRoot(storage);
			const firstId = await storage.mintId<DocumentId>();
			const secondId = await storage.mintId<DocumentId>();
			const conversationId = await storage.mintId<DocumentId>();
			const taskId = await storage.mintId<TaskId<JsonValue>>();
			const taskSingletonId = await storage.mintId<DocumentId>();
			const taskFamilyId = await storage.mintId<DocumentId>();
			const taskOtherKindId = await storage.mintId<DocumentId>();
			const createdAt = await commitWrites(
				storage,
				[
					{ type: "task", value: pendingTask(taskId, rootId) },
					{
						type: "document.create",
						record: {
							id: firstId,
							kind: "cache",
							scope: { kind: "session" },
							key: "__proto__",
						},
						content: { kind: "base", version: 1, value: { owner: "first" } },
					},
					{
						type: "document.create",
						record: {
							id: secondId,
							kind: "cache",
							scope: { kind: "session" },
							key: "constructor",
						},
						content: { kind: "base", version: 1, value: { owner: "second" } },
					},
					{
						type: "document.create",
						record: {
							id: conversationId,
							kind: "cache",
							scope: { kind: "conversation", conversationId: rootId },
							history: "latest",
							fork: "current",
							key: "__proto__",
						},
						content: { kind: "base", version: 1, value: { owner: "conversation" } },
					},
					{
						type: "document.create",
						record: {
							id: taskSingletonId,
							kind: "task.cache",
							scope: { kind: "task", taskId },
						},
						content: { kind: "base", version: 1, value: { owner: "singleton" } },
					},
					{
						type: "document.create",
						record: {
							id: taskFamilyId,
							kind: "task.cache",
							scope: { kind: "task", taskId },
							key: "member",
						},
						content: { kind: "base", version: 1, value: { owner: "family" } },
					},
					{
						type: "document.create",
						record: {
							id: taskOtherKindId,
							kind: "task.other",
							scope: { kind: "task", taskId },
						},
						content: { kind: "base", version: 1, value: { owner: "other" } },
					},
				],
				context,
			);

			expect(
				(
					await storage.findDocument(
						{ kind: "cache", scope: { kind: "session" }, key: "__proto__" },
						"current",
						context,
					)
				)?.id,
			).toBe(firstId);
			expect(
				(await storage.scanDocuments({ scope: { kind: "session" }, at: "current" }, 1, undefined, context)).items,
			).toHaveLength(1);
			const first = await storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current" },
				1,
				undefined,
				context,
			);
			const second = await storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current" },
				1,
				first.next,
				context,
			);
			expect([...first.items, ...second.items].map(({ id }) => id)).toEqual([firstId, secondId]);
			expect(
				(
					await storage.scanDocuments(
						{ scope: { kind: "conversation", conversationId: rootId }, at: "current" },
						10,
						undefined,
						context,
					)
				).items.map(({ id }) => id),
			).toEqual([conversationId]);
			expect(
				(await storage.findDocument({ kind: "task.cache", scope: { kind: "task", taskId } }, "current", context))
					?.id,
			).toBe(taskSingletonId);
			expect(
				(
					await storage.findDocument(
						{ kind: "task.cache", scope: { kind: "task", taskId }, key: "member" },
						"current",
						context,
					)
				)?.id,
			).toBe(taskFamilyId);
			expect(
				(
					await storage.scanDocuments(
						{ scope: { kind: "task", taskId }, at: "current", kind: "task.cache" },
						10,
						undefined,
						context,
					)
				).items.map(({ id }) => id),
			).toEqual([taskSingletonId, taskFamilyId]);
			await expect(storage.document(taskSingletonId, createdAt, context)).rejects.toThrow(
				"does not retain historical content",
			);
		}),

		createCase(
			options,
			"keeps document lifecycle failures atomic and gives create-plus-retire an empty lifetime",
			async (storage) => {
				const rootId = await createRoot(storage);
				const firstId = await storage.mintId<DocumentId>();
				const secondId = await storage.mintId<DocumentId>();
				const record = {
					id: firstId,
					kind: "singleton",
					scope: { kind: "session" },
				} satisfies DocumentCreate;
				await commitWrites(
					storage,
					[{ type: "document.create", record, content: { kind: "base", version: 1, value: { value: 1 } } }],
					context,
				);
				await expect(
					commitWrites(
						storage,
						[
							{
								type: "document.create",
								record: { ...record, id: secondId },
								content: { kind: "base", version: 1, value: { value: 2 } },
							},
							{ type: "document.change", id: firstId, content: { kind: "delta", version: 1, ops: [] } },
						],
						context,
					),
				).rejects.toThrow("already has a current incarnation");
				expect((await storage.document(firstId, "current", context))?.value).toEqual({ value: 1 });
				expect(await storage.document(secondId, "current", context)).toBeUndefined();

				const emptyId = await storage.mintId<DocumentId>();
				const emptyAt = await commitWrites(
					storage,
					[
						{
							type: "document.create",
							record: {
								id: emptyId,
								kind: record.kind,
								key: "empty",
								scope: { kind: "conversation", conversationId: rootId },
								history: "rewindable",
								fork: "initial",
							},
							content: { kind: "base", version: 1, value: {} },
						},
						{ type: "document.retire", id: emptyId },
					],
					context,
				);
				expect(await storage.document(emptyId, "current", context)).toBeUndefined();
				expect(await storage.document(emptyId, emptyAt, context)).toBeUndefined();
				expect(
					await storage.findDocument(
						{
							kind: record.kind,
							scope: { kind: "conversation", conversationId: rootId },
							key: "empty",
						},
						emptyAt,
						context,
					),
				).toBeUndefined();
			},
		),

		createCase(
			options,
			"refuses a creation and a change of one document in one commit, in either order",
			async (storage) => {
				await createRoot(storage);
				for (const order of ["create first", "change first"] as const) {
					const id = await storage.mintId<DocumentId>();
					const create: StorageWrite = {
						type: "document.create",
						record: { id, kind: "twice", key: order, scope: { kind: "session" } },
						content: { kind: "base", version: 1, value: { x: 1 } },
					};
					const change: StorageWrite = {
						type: "document.change",
						id,
						content: { kind: "delta", version: 1, ops: [["s", ["x"], 2]] },
					};
					const writes = order === "create first" ? [create, change] : [change, create];
					await expect(commitWrites(storage, writes, context)).rejects.toThrow("more than one content command");
					expect(await storage.document(id, "current", context)).toBeUndefined();
				}
			},
		),

		createCase(
			options,
			"rolls back record tables and secondary indexes when a document command fails",
			async (storage) => {
				const rootId = await createRoot(storage);
				const taskId = await storage.mintId<TaskId<JsonValue>>();
				const submissionId = await storage.mintId<SubmissionId>();
				const documentId = await storage.mintId<DocumentId>();
				const task = pendingTask(taskId, rootId);
				const submission: SubmissionRecord = {
					id: submissionId,
					conversationId: rootId,
					requestId: "atomic",
					type: "input",
					status: "queued",
				};
				const record = {
					id: documentId,
					kind: "atomic",
					scope: { kind: "session" },
				} satisfies DocumentCreate;
				const baselineSeq = await commitWrites(
					storage,
					[
						{ type: "task", value: task },
						{ type: "submission", value: submission },
						{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 1 } } },
					],
					context,
				);

				const entryId = await storage.mintId<EntryId>();
				const conflictingDocumentId = await storage.mintId<DocumentId>();
				await expect(
					commitWrites(
						storage,
						[
							{
								type: "task",
								value: { ...task, state: { status: "running", checkpoint: { phase: "effect" } } },
							},
							{
								type: "submission",
								value: { ...submission, status: "unanswered", reason: "failed" },
							},
							{ type: "entry", value: entry(entryId, rootId, "transient") },
							{
								type: "document.create",
								record: { ...record, id: conflictingDocumentId },
								content: { kind: "base", version: 1, value: { count: 2 } },
							},
						],
						context,
					),
				).rejects.toThrow("already has a current incarnation");

				expect(await storage.task(taskId, context)).toEqual(task);
				expect((await storage.scanTasks({ status: "pending" }, 10, undefined, context)).items).toEqual([task]);
				expect(await storage.submissionByRequest(rootId, "atomic", context)).toEqual(submission);
				expect(await storage.entry(entryId, context)).toBeUndefined();
				expect(await storage.document(conflictingDocumentId, "current", context)).toBeUndefined();
				expect(
					(await storage.findDocument({ kind: record.kind, scope: record.scope }, "current", context))?.id,
				).toBe(documentId);
				const afterRollbackSeq = await commitWrites(
					storage,
					[
						{
							type: "document.change",
							id: documentId,
							content: { kind: "delta", version: 1, ops: [["s", ["count"], 3]] },
						},
					],
					context,
				);
				expect(afterRollbackSeq).toBeGreaterThan(baselineSeq);
			},
		),
	];
}
