// JsonlStorage reclamation, sidecar tails, and validation of confirmed records.

import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@nycode/chord/json";
import { describe, expect, it } from "vitest";
import { NodeExecutionEnv } from "../../../src/env/node.ts";
import { JsonlStorage } from "../../../src/storage/jsonl/index.ts";
import { commitWrites } from "../../../src/testing/storage/commit-writes.ts";
import type { ConversationId, DocumentId, TaskId } from "../../../src/types.ts";
import { ROOT_CONVERSATION_ID } from "../../../src/types.ts";
import { createRoot, pendingTask, terminalTask } from "../storage-fixtures.ts";
import {
	context,
	fileExists,
	InstrumentedEnv,
	openStorage,
	readLines,
	sessionDocument,
	tempDirectory,
} from "./jsonl-test-support.ts";

describe("JsonlStorage reclamation and validation", () => {
	for (const mode of ["before", "after"] as const) {
		it(`defers reclamation after authorizing-main flush ${mode} failure`, async () => {
			const directory = await tempDirectory();
			const env = new InstrumentedEnv({ cwd: directory });
			const storage = await openStorage(directory, env, { fsync: true });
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
			env.fail({ operation: "flush", call: 2, mode });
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
			).resolves.toBe(3);
			expect(env.operations).toEqual([
				`append:doc-${id}.jsonl`,
				`flush:doc-${id}.jsonl`,
				"append:main.jsonl",
				"flush:main.jsonl",
			]);
			expect((await storage.document(id, "current", context))?.value).toEqual({ count: 2 });
			expect(await readLines(join(directory, `doc-${id}.jsonl`))).toHaveLength(2);
			await storage.close(context);

			const recoveryEnv = new InstrumentedEnv({ cwd: directory });
			recoveryEnv.fail({ operation: "flush", call: 1, mode });
			const deferred = await openStorage(directory, recoveryEnv, { fsync: true });
			expect((await deferred.document(id, "current", context))?.value).toEqual({ count: 2 });
			// The open makes sure of main.jsonl, then flushes the directory once, so the names it listed are on disk (#12683).
			expect(recoveryEnv.operations).toEqual(["append:main.jsonl", "flushDir", "flush:main.jsonl"]);
			expect(await readLines(join(directory, `doc-${id}.jsonl`))).toHaveLength(2);
			await deferred.close(context);

			const reclaimed = await openStorage(directory, new NodeExecutionEnv({ cwd: directory }), { fsync: true });
			expect((await reclaimed.document(id, "current", context))?.value).toEqual({ count: 2 });
			expect(await readLines(join(directory, `doc-${id}.jsonl`))).toHaveLength(1);
		});
	}

	for (const mode of ["before", "after"] as const) {
		it(`keeps a committed base usable after reclaim-temp flush ${mode} failure`, async () => {
			const directory = await tempDirectory();
			const env = new InstrumentedEnv({ cwd: directory });
			const storage = await openStorage(directory, env, { fsync: true });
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
			env.fail({ operation: "flush", call: 3, mode });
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
			).resolves.toBe(3);
			env.clear();
			await commitWrites(
				storage,
				[
					{
						type: "document.change",
						id,
						content: { kind: "delta", version: 1, ops: [["s", ["count"], 3]] },
					},
				],
				context,
			);
			await storage.close(context);

			const reopened = await openStorage(directory, new NodeExecutionEnv({ cwd: directory }), { fsync: true });
			expect((await reopened.document(id, "current", context))?.value).toEqual({ count: 3 });
			expect(await readLines(join(directory, `doc-${id}.jsonl`))).toHaveLength(2);
		});
	}

	for (const mode of ["before", "after"] as const) {
		it(`recovers terminal-task reclamation across remove ${mode}`, async () => {
			const directory = await tempDirectory();
			const env = new InstrumentedEnv({ cwd: directory });
			const storage = await openStorage(directory, env);
			await createRoot(storage);
			const id = await storage.mintId<TaskId<JsonValue>>();
			await commitWrites(storage, [{ type: "task", value: pendingTask(id) }], context);
			env.fail({ operation: "remove", call: 1, mode });
			await expect(commitWrites(storage, [{ type: "task", value: terminalTask(id) }], context)).resolves.toBe(3);
			expect(await storage.task(id, context)).toEqual(terminalTask(id));
			await storage.close(context);

			const reopened = await openStorage(directory);
			expect(await reopened.task(id, context)).toEqual(terminalTask(id));
			expect(await fileExists(join(directory, `task-${id}.jsonl`))).toBe(false);
			expect((await readdir(directory)).filter((name) => name.endsWith(".reclaim"))).toEqual([]);
		});
	}

	it("appends later deltas to the replacement sidecar after a current-only base", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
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
					content: { kind: "base", version: 1, value: { count: 10 } },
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
					content: { kind: "delta", version: 1, ops: [["s", ["count"], 11]] },
				},
			],
			context,
		);
		expect(await readLines(join(directory, `doc-${id}.jsonl`))).toHaveLength(2);
		const reopened = await openStorage(directory);
		expect((await reopened.document(id, "current", context))?.value).toEqual({ count: 11 });
	});

	it("never reclaims rewindable document history, including after a base and retirement", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const id = await storage.mintId<DocumentId>();
		const record = {
			id,
			kind: "rewindable",
			scope: { kind: "conversation" as const, conversationId: ROOT_CONVERSATION_ID },
			history: "rewindable" as const,
			fork: "asOf" as const,
		};
		const createdAt = await commitWrites(
			storage,
			[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 0 } } }],
			context,
		);
		const changedAt = await commitWrites(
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
		await commitWrites(
			storage,
			[
				{
					type: "document.change",
					id,
					content: { kind: "base", version: 1, value: { count: 2 } },
				},
			],
			context,
		);
		await commitWrites(storage, [{ type: "document.retire", id }], context);

		expect(await readLines(join(directory, `doc-${id}.jsonl`))).toHaveLength(3);
		const reopened = await openStorage(directory);
		expect((await reopened.document(id, createdAt, context))?.value).toEqual({ count: 0 });
		expect((await reopened.document(id, changedAt, context))?.value).toEqual({ count: 1 });
		expect(await reopened.document(id, "current", context)).toBeUndefined();
		expect(await readLines(join(directory, `doc-${id}.jsonl`))).toHaveLength(3);
	});

	it("reclaims retired task-, session-, and latest-conversation document sidecars", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const taskId = await storage.mintId<TaskId<JsonValue>>();
		const sessionId = await storage.mintId<DocumentId>();
		const latestId = await storage.mintId<DocumentId>();
		const taskDocumentId = await storage.mintId<DocumentId>();
		const createdAt = await commitWrites(
			storage,
			[
				{ type: "task", value: pendingTask(taskId) },
				{
					type: "document.create",
					record: sessionDocument(sessionId, "session"),
					content: { kind: "base", version: 1, value: {} },
				},
				{
					type: "document.create",
					record: {
						id: latestId,
						kind: "latest",
						scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
						history: "latest",
						fork: "current",
					},
					content: { kind: "base", version: 1, value: {} },
				},
				{
					type: "document.create",
					record: { id: taskDocumentId, kind: "task", scope: { kind: "task", taskId } },
					content: { kind: "base", version: 1, value: {} },
				},
			],
			context,
		);
		const retiredAt = await commitWrites(
			storage,
			[
				{ type: "document.retire", id: sessionId },
				{ type: "document.retire", id: latestId },
				{ type: "document.retire", id: taskDocumentId },
				{ type: "task", value: terminalTask(taskId) },
			],
			context,
		);
		for (const file of [
			`doc-${sessionId}.jsonl`,
			`doc-${latestId}.jsonl`,
			`doc-${taskDocumentId}.jsonl`,
			`task-${taskId}.jsonl`,
		]) {
			expect(await fileExists(join(directory, file))).toBe(false);
		}

		const reopened = await openStorage(directory);
		expect(await reopened.task(taskId, context)).toEqual(terminalTask(taskId));
		expect(await reopened.document(sessionId, "current", context)).toBeUndefined();
		expect(await reopened.document(latestId, "current", context)).toBeUndefined();
		expect(await reopened.document(taskDocumentId, "current", context)).toBeUndefined();
		expect(
			await reopened.findDocument({ kind: "session", scope: { kind: "session" } }, createdAt, context),
		).toMatchObject({ id: sessionId, createdAt, retiredAt });
		expect(
			await reopened.findDocument({ kind: "session", scope: { kind: "session" } }, retiredAt, context),
		).toBeUndefined();
	});

	it("truncates torn UTF-8 tails at exact byte offsets and reuses the unconfirmed sequence", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const documentId = await storage.mintId<DocumentId>();
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: sessionDocument(documentId),
					content: { kind: "base", version: 1, value: { text: "kept" } },
				},
			],
			context,
		);
		const sidecarPath = join(directory, `doc-${documentId}.jsonl`);
		const mainPath = join(directory, "main.jsonl");
		const sidecarSize = (await stat(sidecarPath)).size;
		const mainSize = (await stat(mainPath)).size;
		const torn = new TextEncoder().encode('{"text":"€');
		await writeFile(sidecarPath, torn.subarray(0, torn.length - 1), { flag: "a" });
		await writeFile(mainPath, torn.subarray(0, torn.length - 1), { flag: "a" });

		const reopened = await openStorage(directory);
		expect((await stat(sidecarPath)).size).toBe(sidecarSize);
		expect((await stat(mainPath)).size).toBe(mainSize);
		expect(
			await commitWrites(
				reopened,
				[{ type: "document.change", id: documentId, content: { kind: "delta", version: 1, ops: [] } }],
				context,
			),
		).toBe(3);
	});

	it("removes complete unconfirmed sidecar tails without resurrecting terminal tasks", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const taskId = await storage.mintId<TaskId<JsonValue>>();
		await commitWrites(storage, [{ type: "task", value: pendingTask(taskId) }], context);
		await commitWrites(storage, [{ type: "task", value: terminalTask(taskId) }], context);
		const sidecarPath = join(directory, `task-${taskId}.jsonl`);
		expect(await fileExists(sidecarPath)).toBe(false);
		await writeFile(
			sidecarPath,
			`${JSON.stringify({
				format: 1,
				type: "record",
				seq: 4,
				ordinal: 0,
				payload: { type: "task", value: pendingTask(taskId, "stale") },
			})}\n`,
			{ flag: "a" },
		);

		const reopened = await openStorage(directory);
		expect(await fileExists(sidecarPath)).toBe(false);
		expect(await reopened.task(taskId, context)).toEqual(terminalTask(taskId));
		const next = await reopened.mintId<ConversationId>();
		expect(await commitWrites(reopened, [{ type: "conversation", value: { id: next } }], context)).toBe(4);
	});

	it("fails open when confirmed sidecar data is missing", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const documentId = await storage.mintId<DocumentId>();
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: sessionDocument(documentId),
					content: { kind: "base", version: 1, value: {} },
				},
			],
			context,
		);
		await writeFile(join(directory, `doc-${documentId}.jsonl`), "");
		await expect(JsonlStorage.open(directory, new NodeExecutionEnv({ cwd: directory }), context)).rejects.toThrow(
			"Missing confirmed sidecar record",
		);
	});

	it("rejects a confirmed record after an unconfirmed sidecar record", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const documentId = await storage.mintId<DocumentId>();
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
			[
				{
					type: "document.change",
					id: documentId,
					content: { kind: "delta", version: 1, ops: [["s", ["count"], 1]] },
				},
			],
			context,
		);
		const path = join(directory, `doc-${documentId}.jsonl`);
		const [first, second] = await readLines(path);
		const unconfirmed = JSON.stringify({
			format: 1,
			type: "record",
			seq: 2,
			ordinal: 999,
			payload: { type: "document", id: documentId, content: { kind: "delta", version: 1, ops: [] } },
		});
		await writeFile(path, `${first}\n${unconfirmed}\n${second}\n`);
		await expect(JsonlStorage.open(directory, new NodeExecutionEnv({ cwd: directory }), context)).rejects.toThrow(
			"Confirmed record follows an unconfirmed tail",
		);
	});

	it("rejects non-increasing main commit sequences", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const path = join(directory, "main.jsonl");
		await writeFile(path, await readFile(path), { flag: "a" });

		await expect(JsonlStorage.open(directory, new NodeExecutionEnv({ cwd: directory }), context)).rejects.toThrow(
			"Commit sequence does not strictly increase",
		);
	});

	it("rejects structurally invalid confirmed document content", async () => {
		const directory = await tempDirectory();
		const storage = await openStorage(directory);
		await createRoot(storage);
		const documentId = await storage.mintId<DocumentId>();
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: sessionDocument(documentId),
					content: { kind: "base", version: 1, value: {} },
				},
			],
			context,
		);
		const path = join(directory, `doc-${documentId}.jsonl`);
		const record = JSON.parse((await readFile(path, "utf8")).trim()) as {
			payload: { content: Record<string, unknown> };
		};
		delete record.payload.content.value;
		await writeFile(path, `${JSON.stringify(record)}\n`);

		await expect(JsonlStorage.open(directory, new NodeExecutionEnv({ cwd: directory }), context)).rejects.toThrow(
			"Invalid document content",
		);
	});

	it("rejects malformed complete main and sidecar lines", async () => {
		const mainDirectory = await tempDirectory();
		const mainStorage = await openStorage(mainDirectory);
		await createRoot(mainStorage);
		await writeFile(join(mainDirectory, "main.jsonl"), "{bad}\n", { flag: "a" });
		await expect(
			JsonlStorage.open(mainDirectory, new NodeExecutionEnv({ cwd: mainDirectory }), context),
		).rejects.toThrow("Malformed complete main.jsonl");

		const sidecarDirectory = await tempDirectory();
		const sidecarStorage = await openStorage(sidecarDirectory);
		await createRoot(sidecarStorage);
		await writeFile(join(sidecarDirectory, "doc-99.jsonl"), "{bad}\n");
		await expect(
			JsonlStorage.open(sidecarDirectory, new NodeExecutionEnv({ cwd: sidecarDirectory }), context),
		).rejects.toThrow("Malformed complete doc-99.jsonl");
	});
});
