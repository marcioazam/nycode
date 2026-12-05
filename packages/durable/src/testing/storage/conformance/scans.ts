// Table scans, fork history, tasks and submissions (storage conformance cases, split from `storage-conformance.ts` for the 800-line limit).

import type { JsonValue } from "@nycode/chord/json";
import { idFromNumber } from "../../../ids.ts";
import type { Cursor, Page, ScanOrder, SubmissionQuery } from "../../../storage/types.ts";
import type { ConversationId, EntryId, SubmissionId, SubmissionRecord, TaskId } from "../../../types.ts";
import type { StorageConformanceCase, StorageConformanceOptions } from "../../types.ts";
import { commitWrites } from "../commit-writes.ts";
import {
	context,
	createCase,
	createRoot,
	type Expect,
	entry,
	type Identified,
	pendingTask,
	type StoredTask,
} from "./helpers.ts";

/** Table scans, fork history, tasks and submissions. */
export function scansCases(options: StorageConformanceOptions, expect: Expect): StorageConformanceCase[] {
	return [
		createCase(options, "scans deep fork history newest-first through every ancestor cap", async (storage) => {
			const rootId = await createRoot(storage);
			const rootFirst = await storage.mintId<EntryId>();
			const rootForkPoint = await storage.mintId<EntryId>();
			const rootExcludedSameCommit = await storage.mintId<EntryId>();
			const rootEntriesSeq = await commitWrites(
				storage,
				[
					{ type: "entry", value: entry(rootFirst, rootId) },
					{
						type: "entry",
						value: entry(rootForkPoint, rootId, "marker", { head: rootFirst }),
					},
					{ type: "entry", value: entry(rootExcludedSameCommit, rootId) },
				],
				context,
			);
			const childId = await storage.mintId<ConversationId>();
			await commitWrites(
				storage,
				[
					{
						type: "conversation",
						value: { id: childId, parent: { conversationId: rootId, at: rootForkPoint } },
					},
				],
				context,
			);
			const childForkPoint = await storage.mintId<EntryId>();
			const childExcluded = await storage.mintId<EntryId>();
			await commitWrites(
				storage,
				[
					{ type: "entry", value: entry(childForkPoint, childId, "note") },
					{ type: "entry", value: entry(childExcluded, childId) },
				],
				context,
			);
			const rootExcludedLater = await storage.mintId<EntryId>();
			await commitWrites(storage, [{ type: "entry", value: entry(rootExcludedLater, rootId) }], context);
			const grandchildId = await storage.mintId<ConversationId>();
			await commitWrites(
				storage,
				[
					{
						type: "conversation",
						value: { id: grandchildId, parent: { conversationId: childId, at: childForkPoint } },
					},
				],
				context,
			);
			const grandchildHead = await storage.mintId<EntryId>();
			const grandchildTail = await storage.mintId<EntryId>();
			const grandchildEntriesSeq = await commitWrites(
				storage,
				[
					{
						type: "entry",
						value: entry(grandchildHead, grandchildId, "marker", { head: grandchildHead }),
					},
					{ type: "entry", value: entry(grandchildTail, grandchildId) },
				],
				context,
			);
			const childExcludedLater = await storage.mintId<EntryId>();
			await commitWrites(storage, [{ type: "entry", value: entry(childExcludedLater, childId) }], context);

			const first = await storage.scanEntries({ conversationId: grandchildId }, 2, undefined, context);
			expect(first.items.map(({ id }) => id)).toEqual([grandchildTail, grandchildHead]);
			const second = await storage.scanEntries({ conversationId: grandchildId }, 2, first.next, context);
			expect(second.items.map(({ id }) => id)).toEqual([childForkPoint, rootForkPoint]);
			const third = await storage.scanEntries({ conversationId: grandchildId }, 2, second.next, context);
			expect(third.items.map(({ id }) => id)).toEqual([rootFirst]);
			expect(third.next).toBeUndefined();

			// Oldest first: the root's segment, then each fork's, each capped at the next fork point.
			const ascending = { conversationId: grandchildId, order: "ascending" } as const;
			const firstUp = await storage.scanEntries(ascending, 2, undefined, context);
			expect(firstUp.items.map(({ id }) => id)).toEqual([rootFirst, rootForkPoint]);
			const secondUp = await storage.scanEntries(ascending, 2, firstUp.next, context);
			expect(secondUp.items.map(({ id }) => id)).toEqual([childForkPoint, grandchildHead]);
			const thirdUp = await storage.scanEntries({ conversationId: grandchildId }, 2, secondUp.next, context);
			expect(thirdUp.items.map(({ id }) => id)).toEqual([grandchildTail]);
			expect(thirdUp.next).toBeUndefined();
			expect(
				(
					await storage.scanEntries(
						{ ...ascending, minEntryId: rootForkPoint, maxEntryId: childForkPoint },
						10,
						undefined,
						context,
					)
				).items.map(({ id }) => id),
			).toEqual([rootForkPoint, childForkPoint]);
			await expect(
				storage.scanEntries({ conversationId: grandchildId, order: "descending" }, 2, firstUp.next, context),
			).rejects.toThrow("cursor");

			const currentMarker = await storage.findLatestHeadMarker(grandchildId, undefined, context);
			expect(currentMarker?.id).toBe(grandchildHead);
			expect(currentMarker?.head).toBe(grandchildHead);
			const historicalMarker = await storage.findLatestHeadMarker(grandchildId, childForkPoint, context);
			expect(historicalMarker?.id).toBe(rootForkPoint);
			expect(historicalMarker?.head).toBe(rootFirst);
			expect(await storage.findLatestHeadMarker(grandchildId, rootFirst, context)).toBeUndefined();

			const activeFirst = await storage.scanEntries(
				{
					conversationId: grandchildId,
					...(currentMarker?.head === undefined ? {} : { minEntryId: currentMarker.head }),
				},
				1,
				undefined,
				context,
			);
			expect(activeFirst.items.map(({ id }) => id)).toEqual([grandchildTail]);
			expect(activeFirst.next).toBeDefined();
			const activeSecond = await storage.scanEntries(
				{
					conversationId: grandchildId,
					...(currentMarker?.head === undefined ? {} : { minEntryId: currentMarker.head }),
				},
				1,
				activeFirst.next,
				context,
			);
			expect(activeSecond.items.map(({ id }) => id)).toEqual([grandchildHead]);
			expect(activeSecond.next).toBeUndefined();

			expect(
				(
					await storage.scanEntries(
						{
							conversationId: grandchildId,
							...(historicalMarker?.head === undefined ? {} : { minEntryId: historicalMarker.head }),
							maxEntryId: childForkPoint,
						},
						10,
						undefined,
						context,
					)
				).items.map(({ id }) => id),
			).toEqual([childForkPoint, rootForkPoint, rootFirst]);

			expect(await storage.entry(rootFirst, context)).toEqual({
				entry: entry(rootFirst, rootId),
				commitSeq: rootEntriesSeq,
			});
			expect((await storage.entry(rootForkPoint, context))?.commitSeq).toBe(rootEntriesSeq);
			expect((await storage.entry(grandchildHead, context))?.commitSeq).toBe(grandchildEntriesSeq);
			expect((await storage.entry(grandchildTail, context))?.commitSeq).toBe(grandchildEntriesSeq);
			expect(await storage.entry(idFromNumber<EntryId>(999_999), context)).toBeUndefined();

			expect(await storage.entry(grandchildId, rootFirst, context)).toEqual({
				entry: entry(rootFirst, rootId),
				commitSeq: rootEntriesSeq,
			});
			expect((await storage.entry(grandchildId, childForkPoint, context))?.entry.conversationId).toBe(childId);
			expect((await storage.entry(grandchildId, grandchildTail, context))?.commitSeq).toBe(grandchildEntriesSeq);
			expect(await storage.entry(grandchildId, rootExcludedSameCommit, context)).toBeUndefined();
			expect(await storage.entry(grandchildId, rootExcludedLater, context)).toBeUndefined();
			expect(await storage.entry(grandchildId, childExcluded, context)).toBeUndefined();
			expect(await storage.entry(grandchildId, childExcludedLater, context)).toBeUndefined();
			expect(await storage.entry(rootId, grandchildHead, context)).toBeUndefined();
			expect(await storage.entry(grandchildId, idFromNumber<EntryId>(999_999), context)).toBeUndefined();
			await expect(storage.entry(idFromNumber<ConversationId>(999_999), rootFirst, context)).rejects.toThrow(
				"Unknown conversation",
			);
			await expect(
				storage.scanEntries({ conversationId: idFromNumber<ConversationId>(999_999) }, 10, undefined, context),
			).rejects.toThrow("Unknown conversation");
		}),

		createCase(options, "scans tables in either ID order and continues a cursor in its order", async (storage) => {
			const rootId = await createRoot(storage);
			const conversationIds = [rootId];
			const taskIds: TaskId<JsonValue>[] = [];
			const submissionIds: SubmissionId[] = [];
			for (let index = 0; index < 3; index++) {
				const conversationId = await storage.mintId<ConversationId>();
				const taskId = await storage.mintId<TaskId<JsonValue>>();
				const submissionId = await storage.mintId<SubmissionId>();
				await commitWrites(
					storage,
					[
						{ type: "conversation", value: { id: conversationId } },
						{ type: "task", value: pendingTask(taskId, rootId) },
						{
							type: "submission",
							value: { id: submissionId, conversationId: rootId, type: "input", status: "queued" },
						},
					],
					context,
				);
				conversationIds.push(conversationId);
				taskIds.push(taskId);
				submissionIds.push(submissionId);
			}
			type Scan = (order: ScanOrder | undefined, cursor: Cursor | undefined) => Promise<Page<Identified, Cursor>>;
			const scans: readonly (readonly [Scan, readonly number[]])[] = [
				[
					(order, cursor) =>
						storage.scanConversations({ ...(order === undefined ? {} : { order }) }, 2, cursor, context),
					conversationIds,
				],
				[
					(order, cursor) => storage.scanTasks({ ...(order === undefined ? {} : { order }) }, 2, cursor, context),
					taskIds,
				],
				[
					(order, cursor) =>
						storage.scanSubmissions({ ...(order === undefined ? {} : { order }) }, 2, cursor, context),
					submissionIds,
				],
			];
			const all = async (scan: Scan, order: ScanOrder | undefined): Promise<number[]> => {
				const found: number[] = [];
				let page = await scan(order, undefined);
				found.push(...page.items.map(({ id }) => id));
				while (page.next !== undefined) {
					// A cursor carries its order; the query may omit it.
					page = await scan(undefined, JSON.parse(JSON.stringify(page.next)) as Cursor);
					found.push(...page.items.map(({ id }) => id));
				}
				return found;
			};
			for (const [scan, ids] of scans) {
				const reversed = [...ids].reverse();
				expect(await all(scan, undefined)).toEqual(ids);
				expect(await all(scan, "ascending")).toEqual(ids);
				expect(await all(scan, "descending")).toEqual(reversed);
				const descending = await scan("descending", undefined);
				expect((await scan("descending", descending.next)).items.map(({ id }) => id)).toEqual(reversed.slice(2, 4));
				await expect(scan("ascending", descending.next)).rejects.toThrow("cursor");
			}
		}),

		// A page holds at least one item to continue after: a limit below one, or not an integer, is a request error, not
		// a TypeError from the missing last item or a page cut at the wrong place.
		createCase(options, "rejects a scan limit that is not a positive integer", async (storage) => {
			const rootId = await createRoot(storage);
			const taskId = await storage.mintId<TaskId<JsonValue>>();
			await commitWrites(storage, [{ type: "task", value: pendingTask(taskId, rootId) }], context);
			for (const limit of [0, -1, 1.5, Number.NaN]) {
				await expect(storage.scanConversations({}, limit, undefined, context)).rejects.toThrow("limit");
				await expect(storage.scanTasks({}, limit, undefined, context)).rejects.toThrow("limit");
				await expect(storage.scanSubmissions({}, limit, undefined, context)).rejects.toThrow("limit");
				await expect(storage.scanEntries({ conversationId: rootId }, limit, undefined, context)).rejects.toThrow(
					"limit",
				);
				await expect(
					storage.scanDocuments({ scope: { kind: "session" }, at: "current" }, limit, undefined, context),
				).rejects.toThrow("limit");
			}
			expect((await storage.scanTasks({}, 1, undefined, context)).items.map(({ id }) => id)).toEqual([taskId]);
		}),

		createCase(options, "replaces complete task records and pages filtered task scans", async (storage) => {
			const rootId = await createRoot(storage);
			const firstId = await storage.mintId<TaskId<JsonValue>>();
			const secondId = await storage.mintId<TaskId<JsonValue>>();
			const thirdId = await storage.mintId<TaskId<JsonValue>>();
			const first = { ...pendingTask(firstId, rootId), memos: { winner: "first" } } satisfies StoredTask;
			const second = { ...pendingTask(secondId, rootId), background: true } satisfies StoredTask;
			const third = { ...pendingTask(thirdId, rootId), abortRequested: true } satisfies StoredTask;
			await commitWrites(
				storage,
				[
					{ type: "task", value: first },
					{ type: "task", value: second },
					{ type: "task", value: third },
				],
				context,
			);

			const running: StoredTask = {
				...first,
				state: { status: "running", checkpoint: { phase: "effect", attempt: 1 } },
				abortRequested: true,
			};
			await commitWrites(storage, [{ type: "task", value: running }], context);
			expect(await storage.task(firstId, context)).toEqual(running);
			const terminal: StoredTask = {
				id: firstId,
				conversationId: rootId,
				kind: first.kind,
				version: first.version,
				input: first.input,
				state: { status: "terminal", outcome: { status: "completed", result: { entryId: 99 } } },
				background: false,
				abortRequested: true,
			};
			await commitWrites(storage, [{ type: "task", value: terminal }], context);
			expect(await storage.task(firstId, context)).toEqual(terminal);

			const pendingPage = await storage.scanTasks({ status: "pending" }, 1, undefined, context);
			expect(pendingPage.items.map(({ id }) => id)).toEqual([secondId]);
			expect(pendingPage.next).toBeDefined();
			expect(
				(await storage.scanTasks({ status: "pending" }, 1, pendingPage.next, context)).items.map(({ id }) => id),
			).toEqual([thirdId]);
			expect(
				(await storage.scanTasks({ status: "terminal", abortRequested: true }, 10, undefined, context)).items,
			).toEqual([terminal]);
			expect(
				(await storage.scanTasks({ background: true }, 10, undefined, context)).items.map(({ id }) => id),
			).toEqual([secondId]);
		}),

		createCase(options, "stores owners and scans waiting and completing tasks by status", async (storage) => {
			const rootId = await createRoot(storage);
			const ownerId = await storage.mintId<TaskId<JsonValue>>();
			const waitingId = await storage.mintId<TaskId<JsonValue>>();
			const completingId = await storage.mintId<TaskId<JsonValue>>();
			const owner = pendingTask(ownerId, rootId);
			const waiting: StoredTask = {
				...pendingTask(waitingId, rootId),
				owner: ownerId,
				state: { status: "waiting", checkpoint: { phase: "next" }, on: [ownerId], policy: "allSettled" },
				memos: { kept: true },
			};
			const { state: _state, ...base } = pendingTask(completingId, rootId);
			const completing: StoredTask = {
				...base,
				owner: ownerId,
				state: { status: "completing", outcome: { status: "failed", error: { message: "held" } } },
			};
			const writes = [owner, waiting, completing].map((value) => ({ type: "task", value }) as const);
			await commitWrites(storage, writes, context);
			expect(await storage.task(waitingId, context)).toEqual(waiting);
			expect(await storage.task(completingId, context)).toEqual(completing);
			const scan = async (status: StoredTask["state"]["status"]) =>
				(await storage.scanTasks({ status }, 10, undefined, context)).items;
			expect(await scan("waiting")).toEqual([waiting]);
			expect(await scan("completing")).toEqual([completing]);
			expect((await scan("pending")).map(({ id }) => id)).toEqual([ownerId]);
			const terminal: StoredTask = {
				...completing,
				state: { status: "terminal", outcome: completing.state.outcome! },
			};
			await commitWrites(storage, [{ type: "task", value: terminal }], context);
			expect(await scan("completing")).toEqual([]);
			expect(await scan("terminal")).toEqual([terminal]);
		}),

		createCase(options, "stores and scans sleeping tasks by status", async (storage) => {
			const rootId = await createRoot(storage);
			const sleepingId = await storage.mintId<TaskId<JsonValue>>();
			const sleeping: StoredTask = {
				...pendingTask(sleepingId, rootId),
				state: { status: "sleeping", checkpoint: { phase: "next" }, until: 61_000 },
				memos: { kept: true },
			};
			await commitWrites(storage, [{ type: "task", value: sleeping }], context);
			expect(await storage.task(sleepingId, context)).toEqual(sleeping);
			const scan = async (status: StoredTask["state"]["status"]) =>
				(await storage.scanTasks({ status }, 10, undefined, context)).items;
			expect(await scan("sleeping")).toEqual([sleeping]);
			const running: StoredTask = { ...sleeping, state: { status: "running", checkpoint: { phase: "next" } } };
			await commitWrites(storage, [{ type: "task", value: running }], context);
			expect(await scan("sleeping")).toEqual([]);
			expect(await scan("running")).toEqual([running]);
		}),

		createCase(options, "round-trips sleeps on signals, any waits, and wakes", async (storage) => {
			const rootId = await createRoot(storage);
			const ids = [] as TaskId<JsonValue>[];
			for (let index = 0; index < 5; index++) ids.push(await storage.mintId<TaskId<JsonValue>>());
			const signals = [{ signal: "app.answer", key: "a" }];
			const memos = { "nycode.signal.app.answer/a": { version: 1, value: { text: "yes" } } };
			const tasks: StoredTask[] = [
				// A sleep without `until`, waiting only for a signal.
				{ ...pendingTask(ids[0]!, rootId), state: { status: "sleeping", checkpoint: { phase: "next" }, signals } },
				{
					...pendingTask(ids[1]!, rootId),
					state: { status: "sleeping", checkpoint: { phase: "next" }, until: 61_000, signals },
					memos,
				},
				{
					...pendingTask(ids[2]!, rootId),
					state: { status: "waiting", checkpoint: { phase: "next" }, on: [ids[0]!, ids[1]!], policy: "any" },
				},
				{
					...pendingTask(ids[3]!, rootId),
					state: { status: "pending", checkpoint: { phase: "next" }, wake: { reason: "tasks", ended: [ids[0]!] } },
				},
				{
					...pendingTask(ids[4]!, rootId),
					state: {
						status: "running",
						checkpoint: { phase: "next" },
						wake: { reason: "signal", signal: "app.answer", key: "a" },
					},
				},
			];
			await commitWrites(
				storage,
				tasks.map((value) => ({ type: "task", value }) as const),
				context,
			);
			for (const task of tasks) expect(await storage.task(task.id, context)).toEqual(task);
			const scan = async (status: StoredTask["state"]["status"]) =>
				(await storage.scanTasks({ status }, 10, undefined, context)).items;
			expect(await scan("sleeping")).toEqual([tasks[0], tasks[1]]);
			expect(await scan("waiting")).toEqual([tasks[2]]);
		}),

		createCase(
			options,
			"indexes request IDs per conversation and replaces complete submission records",
			async (storage) => {
				const rootId = await createRoot(storage);
				const secondConversationId = await storage.mintId<ConversationId>();
				await commitWrites(storage, [{ type: "conversation", value: { id: secondConversationId } }], context);
				const firstId = await storage.mintId<SubmissionId>();
				const secondId = await storage.mintId<SubmissionId>();
				const otherConversationId = await storage.mintId<SubmissionId>();
				const first: SubmissionRecord = {
					id: firstId,
					conversationId: rootId,
					requestId: "same",
					type: "input",
					status: "queued",
				};
				const second: SubmissionRecord = {
					id: secondId,
					conversationId: rootId,
					requestId: "other",
					type: "input",
					status: "queued",
				};
				const otherConversation: SubmissionRecord = {
					id: otherConversationId,
					conversationId: secondConversationId,
					requestId: "same",
					type: "input",
					status: "queued",
				};
				await commitWrites(
					storage,
					[
						{ type: "submission", value: first },
						{ type: "submission", value: second },
						{ type: "submission", value: otherConversation },
					],
					context,
				);
				expect(await storage.submissionByRequest(rootId, "same", context)).toEqual(first);
				expect(await storage.submissionByRequest(secondConversationId, "same", context)).toEqual(otherConversation);

				const placedSecond: SubmissionRecord = {
					...second,
					status: "placed",
					entry: await storage.mintId<EntryId>(),
				};
				await commitWrites(storage, [{ type: "submission", value: placedSecond }], context);
				expect(await storage.submission(secondId, context)).toEqual(placedSecond);
				expect(await storage.submissionByRequest(rootId, "other", context)).toEqual(placedSecond);

				const ids = async (query: SubmissionQuery) => {
					const found: SubmissionId[] = [];
					let cursor: Cursor | undefined;
					do {
						const page = await storage.scanSubmissions(query, 1, cursor, context);
						found.push(...page.items.map(({ id }) => id));
						cursor = page.next;
					} while (cursor !== undefined);
					return found;
				};
				expect(await ids({})).toEqual([firstId, secondId, otherConversationId]);
				expect(await ids({ conversationId: rootId })).toEqual([firstId, secondId]);
				// A status change moves the record between status scans.
				expect(await ids({ status: "queued" })).toEqual([firstId, otherConversationId]);
				expect(await ids({ status: "placed" })).toEqual([secondId]);
				expect(await ids({ conversationId: secondConversationId, status: "queued" })).toEqual([
					otherConversationId,
				]);
				expect(await ids({ conversationId: secondConversationId, status: "placed" })).toEqual([]);
				expect((await storage.scanSubmissions({ status: "placed" }, 10, undefined, context)).items).toEqual([
					placedSecond,
				]);
			},
		),

		createCase(options, "stores passive write submissions without input-only lifecycle states", async (storage) => {
			const rootId = await createRoot(storage);
			const doneId = await storage.mintId<SubmissionId>();
			const failedId = await storage.mintId<SubmissionId>();
			const queuedDone: SubmissionRecord = {
				id: doneId,
				conversationId: rootId,
				requestId: "passive-done",
				type: "write",
				status: "queued",
			};
			const queuedFailed: SubmissionRecord = {
				id: failedId,
				conversationId: rootId,
				requestId: "passive-failed",
				type: "write",
				status: "queued",
			};
			await commitWrites(
				storage,
				[
					{ type: "submission", value: queuedDone },
					{ type: "submission", value: queuedFailed },
				],
				context,
			);

			const done: SubmissionRecord = {
				...queuedDone,
				status: "done",
				entry: await storage.mintId<EntryId>(),
			};
			const unanswered: SubmissionRecord = {
				...queuedFailed,
				status: "unanswered",
				reason: "closed",
				detail: { retryable: false },
			};
			await commitWrites(
				storage,
				[
					{ type: "submission", value: done },
					{ type: "submission", value: unanswered },
				],
				context,
			);
			expect(await storage.submission(doneId, context)).toEqual(done);
			expect(await storage.submissionByRequest(rootId, "passive-done", context)).toEqual(done);
			expect(await storage.submission(failedId, context)).toEqual(unanswered);
			expect(await storage.submissionByRequest(rootId, "passive-failed", context)).toEqual(unanswered);
		}),

		createCase(options, "stores continue submissions, which have no entry and are never queued", async (storage) => {
			const rootId = await createRoot(storage);
			const doneId = await storage.mintId<SubmissionId>();
			const failedId = await storage.mintId<SubmissionId>();
			const placedDone: SubmissionRecord = {
				id: doneId,
				conversationId: rootId,
				requestId: "continue-done",
				type: "continue",
				status: "placed",
			};
			const placedFailed: SubmissionRecord = {
				id: failedId,
				conversationId: rootId,
				requestId: "continue-failed",
				type: "continue",
				status: "placed",
			};
			await commitWrites(
				storage,
				[
					{ type: "submission", value: placedDone },
					{ type: "submission", value: placedFailed },
				],
				context,
			);
			expect(await storage.submission(doneId, context)).toEqual(placedDone);
			expect((await storage.scanSubmissions({ status: "placed" }, 10, undefined, context)).items).toEqual([
				placedDone,
				placedFailed,
			]);

			const done: SubmissionRecord = { ...placedDone, status: "done", answer: await storage.mintId<EntryId>() };
			const unanswered: SubmissionRecord = { ...placedFailed, status: "unanswered", reason: "nothing_to_answer" };
			await commitWrites(
				storage,
				[
					{ type: "submission", value: done },
					{ type: "submission", value: unanswered },
				],
				context,
			);
			expect(await storage.submission(doneId, context)).toEqual(done);
			expect(await storage.submissionByRequest(rootId, "continue-done", context)).toEqual(done);
			expect(await storage.submission(failedId, context)).toEqual(unanswered);
			expect(await storage.submissionByRequest(rootId, "continue-failed", context)).toEqual(unanswered);
		}),
	];
}
