// Commits, record detachment, entry cursors and conversation pages (storage conformance cases, split from `storage-conformance.ts` for the 800-line limit).

import type { JsonValue } from "@nycode/chord/json";
import { idFromNumber } from "../../../ids.ts";
import type { Storage } from "../../../storage/types.ts";
import {
	type ConversationId,
	type EntryId,
	ROOT_CONVERSATION_ID,
	type Seq,
	type SubmissionId,
	type SubmissionRecord,
	type TaskId,
} from "../../../types.ts";
import type { StorageConformanceCase, StorageConformanceOptions } from "../../types.ts";
import { commitWrites } from "../commit-writes.ts";
import { context, createCase, createRoot, type Expect, entry, pendingTask, type StoredTask } from "./helpers.ts";

/** Commits, record detachment, entry cursors and conversation pages. */
export function commitsCases(options: StorageConformanceOptions, expect: Expect): StorageConformanceCase[] {
	return [
		createCase(options, "reserves ID 1 for the immutable root conversation", async (storage) => {
			expect(await storage.mintId<ConversationId>()).toBe(2);
			await expect(createRoot(storage)).resolves.toBe(ROOT_CONVERSATION_ID);
			expect(await storage.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
			await expect(
				commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context),
			).rejects.toThrow(`ID ${ROOT_CONVERSATION_ID} already belongs to conversation`);
		}),

		createCase(
			options,
			"receives a durable commit once before resolving, and never a refused one",
			async (storage) => {
				const rootId = await createRoot(storage);
				const events: string[] = [];
				const entryId = await storage.mintId<EntryId>();
				let read: ReturnType<Storage["entry"]> | undefined;
				let seq: Seq | undefined;
				const result = await storage.commit(
					[[{ type: "entry", value: entry(entryId, rootId) }]],
					(_index, received) => {
						seq = received;
						events.push(`receive ${received}`);
						// The batch is durable when it is received: a read started now observes it.
						read = storage.entry(entryId, context);
					},
					context,
				);
				events.push(`resolve ${result.stored}`);
				expect(events).toEqual([`receive ${seq}`, "resolve 1"]);
				expect((await read)?.commitSeq).toBe(seq);

				events.length = 0;
				const refused = await storage.commit(
					[[{ type: "conversation", value: { id: rootId } }]],
					(_index, received) => events.push(`receive ${received}`),
					context,
				);
				expect(refused.stored).toBe(0);
				expect(refused.kind === "refused" && String(refused.refused)).toBe(
					`Error: ID ${rootId} already belongs to conversation`,
				);
				expect(events).toEqual([]);

				const next = await commitWrites(
					storage,
					[{ type: "entry", value: entry(await storage.mintId<EntryId>(), rootId) }],
					context,
				);
				expect(next).toBeGreaterThan(seq!);
			},
		),

		createCase(
			options,
			"commits mixed table writes atomically and rolls all of them back on failure",
			async (storage) => {
				const rootId = await createRoot(storage);
				const entryId = await storage.mintId<EntryId>();
				const taskId = await storage.mintId<TaskId<JsonValue>>();
				const submissionId = await storage.mintId<SubmissionId>();
				const task = pendingTask(taskId, rootId);
				const input: SubmissionRecord = {
					id: submissionId,
					conversationId: rootId,
					requestId: "request-1",
					type: "input",
					status: "placed",
					entry: entryId,
				};
				const initialSeq = await commitWrites(
					storage,
					[
						{ type: "entry", value: entry(entryId, rootId, "user", { data: { text: "hello" } }) },
						{ type: "task", value: task },
						{ type: "submission", value: input },
					],
					context,
				);

				expect(await storage.entry(entryId, context)).toEqual({
					entry: entry(entryId, rootId, "user", { data: { text: "hello" } }),
					commitSeq: initialSeq,
				});
				expect(await storage.task(taskId, context)).toEqual(task);
				expect(await storage.submission(submissionId, context)).toEqual(input);

				const transientEntryId = await storage.mintId<EntryId>();
				const runningTask: StoredTask = {
					...task,
					state: { status: "running", checkpoint: { phase: "effect" } },
				};
				const doneInput: SubmissionRecord = { ...input, status: "done", answer: transientEntryId };
				await expect(
					commitWrites(
						storage,
						[
							{ type: "task", value: runningTask },
							{ type: "submission", value: doneInput },
							{ type: "entry", value: entry(transientEntryId, rootId, "assistant") },
							{ type: "conversation", value: { id: rootId } },
						],
						context,
					),
				).rejects.toThrow(`ID ${rootId} already belongs to conversation`);

				expect(await storage.task(taskId, context)).toEqual(task);
				expect(await storage.submission(submissionId, context)).toEqual(input);
				expect(await storage.entry(transientEntryId, context)).toBeUndefined();
				const afterRollbackSeq = await commitWrites(
					storage,
					[{ type: "entry", value: entry(await storage.mintId<EntryId>(), rootId, "after-rollback") }],
					context,
				);
				expect(afterRollbackSeq).toBeGreaterThan(initialSeq);
			},
		),

		createCase(options, "detaches retained writes and every returned record", async (storage) => {
			const rootId = await createRoot(storage);
			const entryId = await storage.mintId<EntryId>();
			const taskId = await storage.mintId<TaskId<JsonValue>>();
			const submissionId = await storage.mintId<SubmissionId>();
			const entryData = { nested: [1, 2] };
			const checkpoint = { phase: "ready", nested: { count: 1 } };
			const detail = { codes: ["initial"] };
			const storedEntry = entry(entryId, rootId, "note", { data: entryData });
			const storedTask: StoredTask = {
				...pendingTask(taskId, rootId),
				state: { status: "pending", checkpoint },
			};
			const storedInput: SubmissionRecord = {
				id: submissionId,
				conversationId: rootId,
				type: "input",
				status: "unanswered",
				reason: "failed",
				detail,
			};
			await commitWrites(
				storage,
				[
					{ type: "entry", value: storedEntry },
					{ type: "task", value: storedTask },
					{ type: "submission", value: storedInput },
				],
				context,
			);

			entryData.nested.push(3);
			checkpoint.nested.count = 2;
			detail.codes.push("mutated");
			expect((await storage.entry(entryId, context))?.entry.data).toEqual({ nested: [1, 2] });
			expect((await storage.task(taskId, context))?.state).toEqual({
				status: "pending",
				checkpoint: { phase: "ready", nested: { count: 1 } },
			});
			expect((await storage.submission(submissionId, context))?.detail).toEqual({ codes: ["initial"] });

			const readEntry = (await storage.entry(entryId, context))!.entry;
			(readEntry.data as { nested: number[] }).nested.push(9);
			const readTask = (await storage.task(taskId, context))!;
			if (readTask.state.status !== "terminal") {
				(readTask.state.checkpoint as { phase: string; nested: { count: number } }).nested.count = 9;
			}
			const readInput = (await storage.submission(submissionId, context))!;
			(readInput.detail as { codes: string[] }).codes.push("read mutation");

			expect((await storage.entry(entryId, context))?.entry.data).toEqual({ nested: [1, 2] });
			expect((await storage.task(taskId, context))?.state).toEqual({
				status: "pending",
				checkpoint: { phase: "ready", nested: { count: 1 } },
			});
			expect((await storage.submission(submissionId, context))?.detail).toEqual({ codes: ["initial"] });
		}),

		createCase(options, "detaches prototype-like JSON keys without changing object prototypes", async (storage) => {
			const rootId = await createRoot(storage);
			const entryId = await storage.mintId<EntryId>();
			const data = JSON.parse(
				'{"__proto__":{"polluted":false},"constructor":{"label":"stored"},"toString":"value"}',
			) as Record<string, JsonValue>;
			await commitWrites(storage, [{ type: "entry", value: entry(entryId, rootId, "note", { data }) }], context);

			(Reflect.get(data, "__proto__") as Record<string, JsonValue>).polluted = true;
			(Reflect.get(data, "constructor") as Record<string, JsonValue>).label = "mutated";
			const firstRead = (await storage.entry(entryId, context))!.entry.data as Record<string, JsonValue>;
			expect(Object.getPrototypeOf(firstRead)).toBe(Object.prototype);
			expect(Object.hasOwn(firstRead, "__proto__")).toBe(true);
			expect(Reflect.get(firstRead, "__proto__")).toEqual({ polluted: false });
			expect(Reflect.get(firstRead, "constructor")).toEqual({ label: "stored" });
			expect(Reflect.get(firstRead, "toString")).toBe("value");
			expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

			(Reflect.get(firstRead, "__proto__") as Record<string, JsonValue>).polluted = true;
			const secondRead = (await storage.entry(entryId, context))!.entry.data as Record<string, JsonValue>;
			expect(Reflect.get(secondRead, "__proto__")).toEqual({ polluted: false });
			expect(Reflect.get(secondRead, "constructor")).toEqual({ label: "stored" });
			expect(Reflect.get(secondRead, "toString")).toBe("value");
		}),

		createCase(options, "indexes entries committed out of ID order", async (storage) => {
			const rootId = await createRoot(storage);
			await commitWrites(
				storage,
				[
					{ type: "entry", value: entry(idFromNumber<EntryId>(30), rootId) },
					{ type: "entry", value: entry(idFromNumber<EntryId>(10), rootId) },
					{
						type: "entry",
						value: entry(idFromNumber<EntryId>(20), rootId, "marker", {
							head: idFromNumber<EntryId>(10),
						}),
					},
				],
				context,
			);

			expect(
				(await storage.scanEntries({ conversationId: rootId }, 10, undefined, context)).items.map(({ id }) => id),
			).toEqual([30, 20, 10]);
			expect((await storage.findLatestHeadMarker(rootId, undefined, context))?.id).toBe(20);
		}),

		createCase(options, "continues an entry cursor below its last item after a newer commit", async (storage) => {
			const rootId = await createRoot(storage);
			const oldestId = await storage.mintId<EntryId>();
			const middleId = await storage.mintId<EntryId>();
			const newestId = await storage.mintId<EntryId>();
			await commitWrites(
				storage,
				[
					{ type: "entry", value: entry(oldestId, rootId) },
					{ type: "entry", value: entry(middleId, rootId) },
					{ type: "entry", value: entry(newestId, rootId) },
				],
				context,
			);

			const first = await storage.scanEntries({ conversationId: rootId }, 2, undefined, context);
			expect(first.items.map(({ id }) => id)).toEqual([newestId, middleId]);
			const appendedId = await storage.mintId<EntryId>();
			await commitWrites(storage, [{ type: "entry", value: entry(appendedId, rootId) }], context);
			const second = await storage.scanEntries({ conversationId: rootId }, 2, first.next, context);
			expect(second.items.map(({ id }) => id)).toEqual([oldestId]);
			expect(second.next).toBeUndefined();
		}),

		createCase(options, "paginates conversations by opaque cursor in ascending ID order", async (storage) => {
			const rootId = await createRoot(storage);
			const secondId = await storage.mintId<ConversationId>();
			const thirdId = await storage.mintId<ConversationId>();
			await commitWrites(
				storage,
				[
					{ type: "conversation", value: { id: thirdId } },
					{ type: "conversation", value: { id: secondId } },
				],
				context,
			);

			const first = await storage.scanConversations({}, 2, undefined, context);
			expect(first.items.map(({ id }) => id)).toEqual([rootId, secondId]);
			expect(first.next).toBeDefined();
			const roundTrippedCursor = JSON.parse(JSON.stringify(first.next)) as NonNullable<typeof first.next>;
			const second = await storage.scanConversations({}, 2, roundTrippedCursor, context);
			expect(second.items.map(({ id }) => id)).toEqual([thirdId]);
			expect(second.next).toBeUndefined();
		}),

		createCase(options, "filters and pages conversations by durable owner edges", async (storage) => {
			const rootId = await createRoot(storage);
			const otherOwnerId = await storage.mintId<ConversationId>();
			const firstTaskId = await storage.mintId<TaskId<JsonValue>>();
			const secondTaskId = await storage.mintId<TaskId<JsonValue>>();
			const firstId = await storage.mintId<ConversationId>();
			const secondId = await storage.mintId<ConversationId>();
			const thirdId = await storage.mintId<ConversationId>();
			await commitWrites(
				storage,
				[
					{ type: "conversation", value: { id: otherOwnerId } },
					{
						type: "conversation",
						value: { id: firstId, owner: { conversationId: rootId, taskId: firstTaskId } },
					},
					{
						type: "conversation",
						value: { id: secondId, owner: { conversationId: rootId, taskId: secondTaskId } },
					},
					{
						type: "conversation",
						value: { id: thirdId, owner: { conversationId: otherOwnerId, taskId: firstTaskId } },
					},
				],
				context,
			);

			const first = await storage.scanConversations({ ownerConversationId: rootId }, 1, undefined, context);
			expect(first.items.map(({ id }) => id)).toEqual([firstId]);
			expect(first.next).toBeDefined();
			const second = await storage.scanConversations({ ownerConversationId: rootId }, 1, first.next, context);
			expect(second.items.map(({ id }) => id)).toEqual([secondId]);
			expect(second.next).toBeUndefined();
			expect(
				(await storage.scanConversations({ ownerTaskId: firstTaskId }, 10, undefined, context)).items.map(
					({ id }) => id,
				),
			).toEqual([firstId, thirdId]);
			expect(
				(
					await storage.scanConversations(
						{ ownerConversationId: rootId, ownerTaskId: firstTaskId },
						10,
						undefined,
						context,
					)
				).items.map(({ id }) => id),
			).toEqual([firstId]);
		}),
	];
}
