// JsonlStorage publication order, append and flush failures, and recovery across reclaim.

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import { describe, expect, it } from "vitest";
import { err, FileError, type Result } from "../../../src/env/index.ts";
import { NodeExecutionEnv } from "../../../src/env/node.ts";
import { idFromNumber } from "../../../src/ids.ts";
import { JsonlStorage } from "../../../src/storage/jsonl/index.ts";
import { openNodeJsonlStorage } from "../../../src/storage/jsonl/node.ts";
import { commitWrites } from "../../../src/testing/storage/commit-writes.ts";
import type { ConversationId, DocumentId, EntryId, TaskId } from "../../../src/types.ts";
import { ROOT_CONVERSATION_ID } from "../../../src/types.ts";
import { createRoot, pendingTask, terminalTask } from "../storage-fixtures.ts";
import {
	context,
	type Failure,
	fileExists,
	InstrumentedEnv,
	openStorage,
	openStorages,
	readLines,
	sessionDocument,
	tempDirectory,
} from "./jsonl-test-support.ts";

describe("JsonlStorage publication and failures", () => {
	it("opens through the Node adapter", async () => {
		const storage = await openNodeJsonlStorage(await tempDirectory(), context);
		openStorages.add(storage);
		await createRoot(storage);
		expect(await storage.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
	});

	it("publishes every commit before reclaiming current-only document and terminal-task sidecars", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const taskId = await storage.mintId<TaskId<JsonValue>>();
		const documentId = await storage.mintId<DocumentId>();
		await commitWrites(storage, [{ type: "task", value: pendingTask(taskId) }], context);
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: sessionDocument(documentId),
					content: { kind: "base", version: 1, value: { count: 0 } },
				},
			],
			context,
		);
		await commitWrites(
			storage,
			[{ type: "document.change", id: documentId, content: { kind: "delta", version: 1, ops: [] } }],
			context,
		);
		await commitWrites(
			storage,
			[
				{
					type: "document.change",
					id: documentId,
					content: { kind: "base", version: 1, value: { count: 1 } },
				},
			],
			context,
		);
		expect(await readLines(join(directory, `task-${taskId}.jsonl`))).toHaveLength(1);
		expect(await readLines(join(directory, `doc-${documentId}.jsonl`))).toHaveLength(1);

		await commitWrites(storage, [{ type: "document.retire", id: documentId }], context);
		await commitWrites(storage, [{ type: "task", value: terminalTask(taskId) }], context);

		expect(await readLines(join(directory, "main.jsonl"))).toHaveLength(7);
		expect(await fileExists(join(directory, `task-${taskId}.jsonl`))).toBe(false);
		expect(await fileExists(join(directory, `doc-${documentId}.jsonl`))).toBe(false);
		const markerTypes = (await readLines(join(directory, "main.jsonl"))).map(
			(line) => (JSON.parse(line) as { readonly type: string }).type,
		);
		expect(markerTypes).toEqual(["commit", "commit", "commit", "commit", "commit", "commit", "commit"]);
	});

	it("orders multiple live-task replacements in one sidecar by commit ordinal", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const taskId = await storage.mintId<TaskId<JsonValue>>();
		await commitWrites(
			storage,
			[
				{ type: "task", value: pendingTask(taskId, "first") },
				{ type: "task", value: pendingTask(taskId, "second") },
			],
			context,
		);
		expect(await readLines(join(directory, `task-${taskId}.jsonl`))).toHaveLength(2);

		const reopened = await openStorage(directory);
		expect(await reopened.task(taskId, context)).toEqual(pendingTask(taskId, "second"));
	});

	it("removes a complete-plus-torn unconfirmed multi-record sidecar append", async () => {
		const directory = await tempDirectory();
		const env = new InstrumentedEnv({ cwd: directory });
		const storage = await openStorage(directory, env);
		await createRoot(storage);
		const taskId = await storage.mintId<TaskId<JsonValue>>();
		env.fail({ operation: "append", call: 1, mode: "short" });
		await expect(
			commitWrites(
				storage,
				[
					{ type: "task", value: pendingTask(taskId, "first") },
					{ type: "task", value: pendingTask(taskId, `second-${"x".repeat(512)}`) },
				],
				context,
			),
		).rejects.toThrow("poisoned");
		const partial = await readFile(join(directory, `task-${taskId}.jsonl`));
		expect(partial.at(-1)).not.toBe(0x0a);
		expect([...partial].filter((byte) => byte === 0x0a)).toHaveLength(1);

		const reopened = await openStorage(directory);
		expect(await reopened.task(taskId, context)).toBeUndefined();
		expect((await stat(join(directory, `task-${taskId}.jsonl`))).size).toBe(0);
	});

	it("poisons the storage when an append fails after its batches applied, before a waiting read goes on (review)", async () => {
		const directory = await tempDirectory();
		const gate = Promise.withResolvers<void>();
		class FailingJoin extends NodeExecutionEnv {
			fail = false;
			override async joinPath(parts: string[], callContext: Context): Promise<Result<string, FileError>> {
				if (!this.fail) return super.joinPath(parts, callContext);
				await gate.promise;
				return err(new FileError("unknown", "injected path resolution failure"));
			}
		}
		const fs = new FailingJoin({ cwd: directory });
		const storage = await JsonlStorage.open(directory, fs, context);
		fs.fail = true;
		const conversationId = idFromNumber<ConversationId>(100);
		const committing = storage.commit(
			[
				[{ type: "conversation", value: { id: conversationId } }],
				[
					{
						type: "document.create",
						record: { id: idFromNumber<DocumentId>(101), kind: "state", scope: { kind: "session" } },
						content: { kind: "base", version: 1, value: {} },
					},
				],
			],
			() => {},
			context,
		);
		// Started while the batches are in memory and the append waits.
		const read = storage.conversation(conversationId, context);
		gate.resolve();
		await expect(committing).rejects.toThrow("poisoned");
		await expect(read).rejects.toThrow("poisoned");
		await storage.close(context);
		const reopened = await openStorage(directory);
		expect(await reopened.conversation(conversationId, context)).toBeUndefined();
		await reopened.close(context);
	});

	it("serializes the complete candidate before I/O and leaves preparation failures usable", async () => {
		const directory = await tempDirectory();
		const env = new InstrumentedEnv({ cwd: directory });
		const storage = await openStorage(directory, env);
		await createRoot(storage);
		env.clear();
		const id = await storage.mintId<EntryId>();
		// A BigInt passes the in-memory checks; encoding the marker (`JSON.stringify`) refuses it before any I/O.
		const rejection = commitWrites(
			storage,
			[
				{
					type: "entry",
					value: {
						id,
						conversationId: ROOT_CONVERSATION_ID,
						kind: "bad",
						data: 1n as unknown as JsonValue,
					},
				},
			],
			context,
		);
		await expect(rejection).rejects.toBeInstanceOf(TypeError);
		await expect(rejection).rejects.toThrow("serialize a BigInt");
		expect(env.operations).toEqual([]);
		expect(await storage.entry(id, context)).toBeUndefined();
		expect(
			await commitWrites(
				storage,
				[{ type: "entry", value: { id, conversationId: ROOT_CONVERSATION_ID, kind: "good" } }],
				context,
			),
		).toBe(2);
	});

	for (const failure of [
		{ operation: "append", call: 1, mode: "before" },
		{ operation: "append", call: 1, mode: "after" },
		{ operation: "append", call: 1, mode: "short" },
		{ operation: "append", call: 2, mode: "before" },
		{ operation: "append", call: 2, mode: "after" },
		{ operation: "append", call: 3, mode: "before" },
		{ operation: "append", call: 3, mode: "short" },
		{ operation: "append", call: 3, mode: "after" },
	] as const satisfies readonly Failure[]) {
		it(`poisons after ${failure.mode} failure at append ${failure.call} and recovers only confirmed state`, async () => {
			const directory = await tempDirectory();
			const env = new InstrumentedEnv({ cwd: directory });
			const storage = await openStorage(directory, env);
			await createRoot(storage);
			const firstId = await storage.mintId<DocumentId>();
			const secondId = await storage.mintId<DocumentId>();
			env.fail(failure);
			await expect(
				commitWrites(
					storage,
					[
						{
							type: "document.create",
							record: sessionDocument(firstId, "first"),
							content: { kind: "base", version: 1, value: { text: "α" } },
						},
						{
							type: "document.create",
							record: sessionDocument(secondId, "second"),
							content: { kind: "base", version: 1, value: { text: "β" } },
						},
					],
					context,
				),
			).rejects.toThrow("poisoned");
			await expect(storage.document(firstId, "current", context)).rejects.toThrow("poisoned");

			const reopened = await openStorage(directory);
			const markerSurvived = failure.call === 3 && failure.mode === "after";
			expect(await reopened.document(firstId, "current", context)).toEqual(
				markerSurvived ? expect.objectContaining({ value: { text: "α" } }) : undefined,
			);
			expect(await reopened.document(secondId, "current", context)).toEqual(
				markerSurvived ? expect.objectContaining({ value: { text: "β" } }) : undefined,
			);
		});
	}

	for (const failure of [
		{ operation: "flush", call: 1, mode: "before" },
		{ operation: "flush", call: 1, mode: "after" },
		{ operation: "flush", call: 2, mode: "before" },
		{ operation: "flush", call: 2, mode: "after" },
	] as const satisfies readonly Failure[]) {
		it(`poisons after ${failure.mode} failure at flush ${failure.call} and never writes a marker`, async () => {
			const directory = await tempDirectory();
			const env = new InstrumentedEnv({ cwd: directory });
			const storage = await openStorage(directory, env, { fsync: true });
			await createRoot(storage);
			const firstId = await storage.mintId<DocumentId>();
			const secondId = await storage.mintId<DocumentId>();
			env.fail(failure);
			await expect(
				commitWrites(
					storage,
					[
						{
							type: "document.create",
							record: sessionDocument(firstId, "flush.first"),
							content: { kind: "base", version: 1, value: {} },
						},
						{
							type: "document.create",
							record: sessionDocument(secondId, "flush.second"),
							content: { kind: "base", version: 1, value: {} },
						},
					],
					context,
				),
			).rejects.toThrow("poisoned");
			const reopened = await openStorage(directory);
			expect(await reopened.document(firstId, "current", context)).toBeUndefined();
			expect(await reopened.document(secondId, "current", context)).toBeUndefined();
		});
	}

	it("puts a new store's directories and main.jsonl on disk at its first writable open with fsync", async () => {
		const base = await tempDirectory();
		const directory = join(base, "a", "b", "store");
		const env = new InstrumentedEnv({ cwd: base });
		await openStorage(directory, env, { fsync: true });
		// Without these flushes the directories the open made, and main.jsonl, had their names only in memory; a
		// reclamation could then destroy records on the strength of markers in a file a power loss removes.
		expect(env.flushedDirs).toEqual([join(base, "a", "b"), join(base, "a"), base, directory]);
		expect(env.operations.slice(-2)).toEqual(["append:main.jsonl", "flushDir"]);
		expect(await readdir(directory)).toContain("main.jsonl");
		// Again: nothing made, only the storage directory itself flushed.
		env.flushedDirs.length = 0;
		await openStorage(directory, env, { fsync: true });
		expect(env.flushedDirs).toEqual([directory]);
	});

	it("poisons when the directory flush fails and never writes a marker for the new sidecar", async () => {
		const directory = await tempDirectory();
		const failing = new (class extends InstrumentedEnv {
			failDir = false;
			override async flushDir(path: string, flushContext: Context): Promise<Result<void, FileError>> {
				if (this.failDir) return err(new FileError("unknown", "injected directory flush failure", path));
				return super.flushDir(path, flushContext);
			}
		})({ cwd: directory });
		const storage = await openStorage(directory, failing, { fsync: true });
		await createRoot(storage);
		const id = await storage.mintId<DocumentId>();
		failing.failDir = true;
		await expect(
			commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: sessionDocument(id, "dir.flush"),
						content: { kind: "base", version: 1, value: {} },
					},
				],
				context,
			),
		).rejects.toThrow("poisoned");
		const reopened = await openStorage(directory);
		expect(await reopened.document(id, "current", context)).toBeUndefined();
	});

	it("orders publication flushes exactly and flushes main only to authorize reclamation", async () => {
		for (const fsync of [false, true]) {
			const directory = await tempDirectory();
			const env = new InstrumentedEnv({ cwd: directory });
			const storage = await openStorage(directory, env, { fsync });
			await createRoot(storage);
			const firstId = await storage.mintId<DocumentId>();
			const secondId = await storage.mintId<DocumentId>();
			env.clear();
			await commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: sessionDocument(secondId, "second"),
						content: { kind: "base", version: 1, value: {} },
					},
					{
						type: "document.create",
						record: sessionDocument(firstId, "first"),
						content: { kind: "base", version: 1, value: {} },
					},
				],
				context,
			);
			// New sidecars: their names flushed with the directory before the marker (#12683).
			const expected = [
				`append:doc-${secondId}.jsonl`,
				`append:doc-${firstId}.jsonl`,
				...(fsync ? [`flush:doc-${secondId}.jsonl`, `flush:doc-${firstId}.jsonl`, "flushDir"] : []),
				"append:main.jsonl",
			];
			expect(env.operations).toEqual(expected);

			env.clear();
			await commitWrites(
				storage,
				[
					{
						type: "document.change",
						id: firstId,
						content: { kind: "base", version: 1, value: { checkpoint: true } },
					},
				],
				context,
			);
			expect(env.operations).toEqual([
				`append:doc-${firstId}.jsonl`,
				...(fsync ? [`flush:doc-${firstId}.jsonl`] : []),
				"append:main.jsonl",
				...(fsync ? ["flush:main.jsonl"] : []),
				`write:doc-${firstId}.jsonl.reclaim`,
				...(fsync ? [`flush:doc-${firstId}.jsonl.reclaim`] : []),
				`rename:doc-${firstId}.jsonl.reclaim->doc-${firstId}.jsonl`,
			]);

			// The first append after the rename flushes the directory before its marker: the renamed name may not be on
			// disk yet, and the marker would confirm records only the new file holds (#12683).
			env.clear();
			await commitWrites(
				storage,
				[{ type: "document.change", id: firstId, content: { kind: "delta", version: 1, ops: [] } }],
				context,
			);
			expect(env.operations).toEqual([
				`append:doc-${firstId}.jsonl`,
				...(fsync ? [`flush:doc-${firstId}.jsonl`, "flushDir"] : []),
				"append:main.jsonl",
			]);
			// Then not again.
			env.clear();
			await commitWrites(
				storage,
				[{ type: "document.change", id: firstId, content: { kind: "delta", version: 1, ops: [] } }],
				context,
			);
			expect(env.operations).toEqual([
				`append:doc-${firstId}.jsonl`,
				...(fsync ? [`flush:doc-${firstId}.jsonl`] : []),
				"append:main.jsonl",
			]);

			env.clear();
			await commitWrites(
				storage,
				[
					{
						type: "entry",
						value: {
							id: await storage.mintId<EntryId>(),
							conversationId: ROOT_CONVERSATION_ID,
							kind: "main-only",
						},
					},
				],
				context,
			);
			expect(env.operations).toEqual(["append:main.jsonl"]);

			const taskId = await storage.mintId<TaskId<JsonValue>>();
			await commitWrites(storage, [{ type: "task", value: pendingTask(taskId) }], context);
			env.clear();
			await commitWrites(storage, [{ type: "task", value: terminalTask(taskId) }], context);
			expect(env.operations).toEqual([
				"append:main.jsonl",
				...(fsync ? ["flush:main.jsonl"] : []),
				`remove:task-${taskId}.jsonl`,
			]);
		}
	});

	for (const failure of [
		{ operation: "write", call: 1, mode: "before" },
		{ operation: "write", call: 1, mode: "short" },
		{ operation: "write", call: 1, mode: "after" },
		{ operation: "rename", call: 1, mode: "before" },
		{ operation: "rename", call: 1, mode: "after" },
	] as const satisfies readonly Failure[]) {
		it(`recovers a committed base across reclaim ${failure.operation} ${failure.mode}`, async () => {
			const directory = await tempDirectory();
			const env = new InstrumentedEnv({ cwd: directory });
			const storage = await openStorage(directory, env);
			await createRoot(storage);
			const id = await storage.mintId<DocumentId>();
			await commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: sessionDocument(id),
						content: { kind: "base", version: 1, value: { count: 0 } },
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
						content: { kind: "delta", version: 1, ops: [["s", ["count"], 1]] },
					},
				],
				context,
			);

			env.fail(failure);
			await expect(
				commitWrites(
					storage,
					[
						{
							type: "document.change",
							id,
							content: { kind: "base", version: 1, value: { count: 2 } },
						},
					],
					context,
				),
			).resolves.toBe(4);
			expect((await storage.document(id, "current", context))?.value).toEqual({ count: 2 });
			await storage.close(context);

			const reopened = await openStorage(directory);
			expect((await reopened.document(id, "current", context))?.value).toEqual({ count: 2 });
			expect(await readLines(join(directory, `doc-${id}.jsonl`))).toHaveLength(1);
			expect((await readdir(directory)).filter((name) => name.endsWith(".reclaim"))).toEqual([]);
		});
	}

	for (const mode of ["before", "after"] as const) {
		it(`recovers document-retirement reclamation across remove ${mode}`, async () => {
			const directory = await tempDirectory();
			const env = new InstrumentedEnv({ cwd: directory });
			const storage = await openStorage(directory, env);
			await createRoot(storage);
			const taskId = await storage.mintId<TaskId<JsonValue>>();
			const id = await storage.mintId<DocumentId>();
			await commitWrites(
				storage,
				[
					{ type: "task", value: pendingTask(taskId) },
					{
						type: "document.create",
						record: { id, kind: "task.document", scope: { kind: "task", taskId } },
						content: { kind: "base", version: 1, value: { count: 1 } },
					},
				],
				context,
			);
			env.fail({ operation: "remove", call: 1, mode });
			await expect(commitWrites(storage, [{ type: "document.retire", id }], context)).resolves.toBe(3);
			expect(await storage.document(id, "current", context)).toBeUndefined();
			await storage.close(context);

			const reopened = await openStorage(directory);
			expect(await reopened.document(id, "current", context)).toBeUndefined();
			expect(await reopened.task(taskId, context)).toEqual(pendingTask(taskId));
			expect(await fileExists(join(directory, `doc-${id}.jsonl`))).toBe(false);
			expect((await readdir(directory)).filter((name) => name.endsWith(".reclaim"))).toEqual([]);
		});
	}
});
