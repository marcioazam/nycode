// Document history: rewinds, tails, copied bases and version transitions (storage conformance cases, split from `storage-conformance.ts` for the 800-line limit).

import type { Op } from "@nycode/chord/delta";
import type { ConversationId, DocumentCreate, DocumentId, JsonObject } from "../../../types.ts";
import type { StorageConformanceCase, StorageConformanceOptions } from "../../types.ts";
import { commitWrites } from "../commit-writes.ts";
import { context, createCase, createRoot, type Expect } from "./helpers.ts";

/** Document history: rewinds, tails, copied bases and version transitions. */
export function documentsCases(options: StorageConformanceOptions, expect: Expect): StorageConformanceCase[] {
	return [
		createCase(options, "reconstructs rewindable documents and preserves half-open incarnations", async (storage) => {
			const rootId = await createRoot(storage);
			const firstId = await storage.mintId<DocumentId>();
			const firstRecord = {
				id: firstId,
				kind: "conversation.notes",
				scope: { kind: "conversation", conversationId: rootId },
				history: "rewindable",
				fork: "asOf",
			} satisfies DocumentCreate;
			const initial: JsonObject = { items: ["a"], nested: { count: 1 } };
			const createdAt = await commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: firstRecord,
						content: { kind: "base", version: 1, value: initial },
					},
				],
				context,
			);
			const appended = ["b"];
			const ops: Op[] = [
				["p", ["items"], 1, 0, appended],
				["s", ["nested", "count"], 2],
			];
			const changedAt = await commitWrites(
				storage,
				[{ type: "document.change", id: firstId, content: { kind: "delta", version: 1, ops } }],
				context,
			);

			(initial.items as string[]).push("caller mutation");
			appended.push("caller mutation");
			expect(await storage.document(firstId, createdAt, context)).toMatchObject({
				version: 1,
				value: { items: ["a"], nested: { count: 1 } },
				deltasSinceBase: 0,
			});
			const changed = (await storage.document(firstId, changedAt, context))!;
			expect(changed.value).toEqual({ items: ["a", "b"], nested: { count: 2 } });
			expect(changed.deltasSinceBase).toBe(1);
			(changed.value.items as string[]).push("read mutation");
			expect((await storage.document(firstId, "current", context))?.value).toEqual({
				items: ["a", "b"],
				nested: { count: 2 },
			});

			const checkpointAt = await commitWrites(
				storage,
				[
					{
						type: "document.change",
						id: firstId,
						content: { kind: "base", version: 2, value: { items: ["checkpoint"], nested: { count: 3 } } },
					},
				],
				context,
			);
			const replacedAt = await commitWrites(
				storage,
				[
					{
						type: "document.change",
						id: firstId,
						content: {
							kind: "delta",
							version: 2,
							ops: [["r", { items: ["replacement"], nested: { count: 4 } }]],
						},
					},
				],
				context,
			);
			expect(await storage.document(firstId, changedAt, context)).toMatchObject({
				version: 1,
				value: { items: ["a", "b"], nested: { count: 2 } },
			});
			expect(await storage.document(firstId, checkpointAt, context)).toMatchObject({
				version: 2,
				value: { items: ["checkpoint"], nested: { count: 3 } },
				deltasSinceBase: 0,
			});
			expect(await storage.document(firstId, replacedAt, context)).toMatchObject({
				value: { items: ["replacement"], nested: { count: 4 } },
				deltasSinceBase: 1,
			});
			expect((await storage.document(firstId, "current", context))?.deltasSinceBase).toBe(1);

			const secondId = await storage.mintId<DocumentId>();
			const retiredAt = await commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: { ...firstRecord, id: secondId },
						content: { kind: "base", version: 1, value: { items: ["new"] } },
					},
					{ type: "document.retire", id: firstId },
					{
						type: "document.change",
						id: firstId,
						content: { kind: "delta", version: 2, ops: [["s", ["retiring"], true]] },
					},
				],
				context,
			);
			const address = { kind: firstRecord.kind, scope: firstRecord.scope };
			expect((await storage.findDocument(address, changedAt, context))?.id).toBe(firstId);
			expect(await storage.findDocument(address, retiredAt, context)).toMatchObject({
				id: secondId,
				createdAt: retiredAt,
			});
			expect(
				(
					await storage.scanDocuments({ scope: firstRecord.scope, at: changedAt }, 10, undefined, context)
				).items.map(({ id }) => id),
			).toEqual([firstId]);
			expect(
				(
					await storage.scanDocuments({ scope: firstRecord.scope, at: retiredAt }, 10, undefined, context)
				).items.map(({ id }) => id),
			).toEqual([secondId]);
			expect(await storage.document(firstId, retiredAt, context)).toBeUndefined();
			expect((await storage.document(secondId, "current", context))?.value).toEqual({ items: ["new"] });
		}),

		createCase(options, "streams long document tails across root replacement deltas", async (storage) => {
			const rootId = await createRoot(storage);
			const id = await storage.mintId<DocumentId>();
			const record = {
				id,
				kind: "conversation.long-tail",
				scope: { kind: "conversation", conversationId: rootId },
				history: "rewindable",
				fork: "asOf",
			} satisfies DocumentCreate;
			const initial = {
				revision: 0,
				rows: Array.from({ length: 512 }, (_, value) => ({ value, stable: `row-${value}` })),
			};
			const createdAt = await commitWrites(
				storage,
				[{ type: "document.create", record, content: { kind: "base", version: 1, value: initial } }],
				context,
			);
			const beforeReplacement = structuredClone(initial);
			let beforeReplacementAt = createdAt;
			for (let revision = 1; revision <= 24; revision++) {
				const index = (revision * 17) % beforeReplacement.rows.length;
				beforeReplacement.rows[index]!.value = -revision;
				beforeReplacement.revision = revision;
				beforeReplacementAt = await commitWrites(
					storage,
					[
						{
							type: "document.change",
							id,
							content: {
								kind: "delta",
								version: 1,
								ops: [
									["s", ["rows", index, "value"], -revision],
									["s", ["revision"], revision],
								],
							},
						},
					],
					context,
				);
			}

			const replacement = {
				revision: 100,
				rows: Array.from({ length: 512 }, (_, value) => ({ value: 10_000 + value, stable: `new-${value}` })),
			};
			const replacementSnapshot = structuredClone(replacement);
			const replacementAt = await commitWrites(
				storage,
				[
					{
						type: "document.change",
						id,
						content: { kind: "delta", version: 1, ops: [["r", replacement]] },
					},
				],
				context,
			);
			replacement.rows[0]!.value = -999;

			const current = structuredClone(replacementSnapshot);
			for (let revision = 101; revision <= 124; revision++) {
				const index = (revision * 19) % current.rows.length;
				current.rows[index]!.value = -revision;
				current.revision = revision;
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
									["s", ["rows", index, "value"], -revision],
									["s", ["revision"], revision],
								],
							},
						},
					],
					context,
				);
			}

			expect((await storage.document(id, createdAt, context))?.value).toEqual(initial);
			expect((await storage.document(id, beforeReplacementAt, context))?.value).toEqual(beforeReplacement);
			expect((await storage.document(id, replacementAt, context))?.value).toEqual(replacementSnapshot);
			const read = (await storage.document(id, "current", context))!;
			expect(read.value).toEqual(current);
			(read.value.rows as Array<{ value: number }>)[0]!.value = -1_000;
			expect((await storage.document(id, "current", context))?.value).toEqual(current);
		}),

		createCase(
			options,
			"copies stored document bases independently and rejects ambiguous sources",
			async (storage) => {
				const rootId = await createRoot(storage);
				const childId = await storage.mintId<ConversationId>();
				const secondChildId = await storage.mintId<ConversationId>();
				await commitWrites(
					storage,
					[
						{ type: "conversation", value: { id: childId } },
						{ type: "conversation", value: { id: secondChildId } },
					],
					context,
				);
				const sourceId = await storage.mintId<DocumentId>();
				const sourceRecord = {
					id: sourceId,
					kind: "copy.source",
					scope: { kind: "conversation", conversationId: rootId },
					history: "rewindable",
					fork: "asOf",
				} satisfies DocumentCreate;
				const createdAt = await commitWrites(
					storage,
					[
						{
							type: "document.create",
							record: sourceRecord,
							content: { kind: "base", version: 2, value: { count: 1, rows: [{ value: "base" }] } },
						},
					],
					context,
				);
				await commitWrites(
					storage,
					[
						{
							type: "document.change",
							id: sourceId,
							content: {
								kind: "delta",
								version: 2,
								ops: [
									["s", ["count"], 2],
									["p", ["rows"], 1, 0, [{ value: "current" }]],
								],
							},
						},
					],
					context,
				);
				const historicalCopyId = await storage.mintId<DocumentId>();
				const currentCopyId = await storage.mintId<DocumentId>();
				const retiredCopyId = await storage.mintId<DocumentId>();
				const childRecord = (id: DocumentId, conversationId: ConversationId): DocumentCreate => ({
					id,
					kind: sourceRecord.kind,
					scope: { kind: "conversation", conversationId },
					history: "rewindable",
					fork: "asOf",
				});
				await commitWrites(
					storage,
					[
						{
							type: "document.copy",
							record: childRecord(historicalCopyId, childId),
							source: { id: sourceId, at: createdAt },
						},
						{
							type: "document.copy",
							record: childRecord(currentCopyId, secondChildId),
							source: { id: sourceId, at: "current" },
						},
						{
							type: "document.copy",
							record: childRecord(retiredCopyId, rootId),
							source: { id: sourceId, at: "current" },
						},
						{ type: "document.retire", id: retiredCopyId },
					],
					context,
				);
				expect(await storage.document(historicalCopyId, "current", context)).toMatchObject({
					version: 2,
					value: { count: 1, rows: [{ value: "base" }] },
				});
				expect(await storage.document(currentCopyId, "current", context)).toMatchObject({
					version: 2,
					value: { count: 2, rows: [{ value: "base" }, { value: "current" }] },
				});
				expect(await storage.document(retiredCopyId, "current", context)).toBeUndefined();

				await commitWrites(
					storage,
					[
						{
							type: "document.change",
							id: sourceId,
							content: { kind: "base", version: 2, value: { count: 99, rows: [] } },
						},
						{ type: "document.retire", id: sourceId },
					],
					context,
				);
				expect((await storage.document(currentCopyId, "current", context))?.value).toEqual({
					count: 2,
					rows: [{ value: "base" }, { value: "current" }],
				});

				const latestSourceId = await storage.mintId<DocumentId>();
				const latestCopyId = await storage.mintId<DocumentId>();
				const latestSource = {
					id: latestSourceId,
					kind: "copy.latest",
					scope: { kind: "conversation", conversationId: rootId },
					history: "latest",
					fork: "current",
				} satisfies DocumentCreate;
				await commitWrites(
					storage,
					[
						{
							type: "document.create",
							record: latestSource,
							content: { kind: "base", version: 4, value: { retained: "copy" } },
						},
					],
					context,
				);
				await commitWrites(
					storage,
					[
						{
							type: "document.copy",
							record: {
								...latestSource,
								id: latestCopyId,
								scope: { kind: "conversation", conversationId: childId },
							},
							source: { id: latestSourceId, at: "current" },
						},
					],
					context,
				);
				await commitWrites(
					storage,
					[
						{
							type: "document.change",
							id: latestSourceId,
							content: { kind: "base", version: 4, value: { retained: "source-only" } },
						},
						{ type: "document.retire", id: latestSourceId },
					],
					context,
				);
				expect(await storage.document(latestCopyId, "current", context)).toMatchObject({
					version: 4,
					value: { retained: "copy" },
				});

				const conflictId = await storage.mintId<DocumentId>();
				let conflictError: unknown;
				try {
					await commitWrites(
						storage,
						[
							{
								type: "document.copy",
								record: childRecord(conflictId, childId),
								source: { id: currentCopyId, at: "current" },
							},
							{ type: "document.retire", id: currentCopyId },
						],
						context,
					);
				} catch (error) {
					conflictError = error;
				}
				// Rejected without effect: the copy and the retirement in the same batch are both absent.
				expect(conflictError instanceof Error).toBe(true);
				expect(await storage.document(conflictId, "current", context)).toBeUndefined();
				expect((await storage.document(currentCopyId, "current", context))?.value).toEqual({
					count: 2,
					rows: [{ value: "base" }, { value: "current" }],
				});

				const mismatchId = await storage.mintId<DocumentId>();
				let mismatchError: unknown;
				try {
					await commitWrites(
						storage,
						[
							{
								type: "document.copy",
								record: { ...childRecord(mismatchId, childId), kind: "copy.mismatch" },
								source: { id: currentCopyId, at: "current" },
							},
						],
						context,
					);
				} catch (error) {
					mismatchError = error;
				}
				expect(mismatchError instanceof Error).toBe(true);
				expect(await storage.document(mismatchId, "current", context)).toBeUndefined();
			},
		),

		createCase(
			options,
			"uses bases for version transitions and rejects historical reads of current-only documents",
			async (storage) => {
				await createRoot(storage);
				const id = await storage.mintId<DocumentId>();
				const record = {
					id,
					kind: "session.settings",
					scope: { kind: "session" },
				} satisfies DocumentCreate;
				await commitWrites(
					storage,
					[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 1 } } }],
					context,
				);
				await commitWrites(
					storage,
					[{ type: "document.change", id, content: { kind: "delta", version: 1, ops: [["s", ["count"], 2]] } }],
					context,
				);
				const migratedAt = await commitWrites(
					storage,
					[{ type: "document.change", id, content: { kind: "base", version: 2, value: { count: 3 } } }],
					context,
				);
				expect(await storage.document(id, "current", context)).toMatchObject({ version: 2, value: { count: 3 } });
				await expect(storage.document(id, migratedAt, context)).rejects.toThrow(
					"does not retain historical content",
				);

				await expect(
					commitWrites(
						storage,
						[{ type: "document.change", id, content: { kind: "delta", version: 1, ops: [["s", ["count"], 4]] } }],
						context,
					),
				).rejects.toThrow("version transition requires a base");
				expect((await storage.document(id, "current", context))?.value).toEqual({ count: 3 });
				await commitWrites(storage, [{ type: "document.retire", id }], context);
				expect(await storage.document(id, "current", context)).toBeUndefined();
			},
		),
	];
}
