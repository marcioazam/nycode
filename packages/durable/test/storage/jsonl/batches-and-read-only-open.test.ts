// JsonlStorage batches and read-only open.

import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import { describe, expect, it } from "vitest";
import type { FileError, Result } from "../../../src/env/index.ts";
import { NodeExecutionEnv } from "../../../src/env/node.ts";
import { JsonlStorage, JsonlStorageReadOnlyError } from "../../../src/storage/jsonl/index.ts";
import type { StorageWrite } from "../../../src/storage/types.ts";
import { commitWrites } from "../../../src/testing/storage/commit-writes.ts";
import type { DocumentId, EntryId, TaskId } from "../../../src/types.ts";
import { ROOT_CONVERSATION_ID } from "../../../src/types.ts";
import { createRoot, pendingTask, terminalTask } from "../storage-fixtures.ts";
import {
	context,
	directoryBytes,
	fileExists,
	InstrumentedEnv,
	openStorage,
	openStorages,
	sessionDocument,
	tempDirectory,
} from "./jsonl-test-support.ts";

describe("JsonlStorage batches", () => {
	it("appends a batch's markers in one write and recovers a shorter prefix from a torn one", async () => {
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
					content: { kind: "base", version: 1, value: { n: 0 } },
				},
			],
			context,
		);
		const mainPath = join(directory, "main.jsonl");
		const before = (await readFile(mainPath, "utf8")).length;
		const entries = [
			await storage.mintId<EntryId>(),
			await storage.mintId<EntryId>(),
			await storage.mintId<EntryId>(),
		];
		const batches: StorageWrite[][] = entries.map((id, index) => [
			{ type: "entry", value: { id, conversationId: ROOT_CONVERSATION_ID, kind: "note" } },
			{
				type: "document.change",
				id: documentId,
				content: { kind: "delta", version: 1, ops: [["s", ["n"], index + 1]] },
			},
		]);
		// Reads wait for the append: a read started while it runs sees every batch durable.
		const result = storage.commit(batches, () => {}, context);
		const read = storage.entry(entries[2]!, context);
		expect(await result).toEqual({ kind: "stored", stored: 3 });
		expect(await read).toBeDefined();
		const main = await readFile(mainPath, "utf8");
		const markers = main
			.slice(before)
			.split("\n")
			.filter((line) => line.length > 0);
		expect(markers).toHaveLength(3);
		await storage.close(context);
		openStorages.delete(storage);

		// Torn inside the last marker: the two complete ones survive, and the third's sidecar record is unconfirmed.
		const tornAt = main.length - Math.floor(markers[2]!.length / 2);
		await writeFile(mainPath, main.slice(0, tornAt));
		const reopened = await openStorage(directory);
		expect(await reopened.entry(entries[0]!, context)).toBeDefined();
		expect(await reopened.entry(entries[1]!, context)).toBeDefined();
		expect(await reopened.entry(entries[2]!, context)).toBeUndefined();
		expect((await reopened.document(documentId, "current", context))?.value).toEqual({ n: 2 });
		const seq = await commitWrites(
			reopened,
			[{ type: "document.change", id: documentId, content: { kind: "delta", version: 1, ops: [["s", ["n"], 9]] } }],
			context,
		);
		expect(seq).toBe(5);
		const again = await openStorage(directory);
		expect((await again.document(documentId, "current", context))?.value).toEqual({ n: 9 });
	});
});

// #11939: a viewer opens a directory another process drives without repairing or reclaiming anything.
describe("JsonlStorage read-only open", () => {
	it("skips torn lines, unconfirmed tails, and due reclamation in memory without writing", async () => {
		const directory = await tempDirectory();
		const env = new InstrumentedEnv({ cwd: directory });
		const storage = await openStorage(directory, env);
		await createRoot(storage);
		const liveId = await storage.mintId<TaskId<JsonValue>>();
		const endedId = await storage.mintId<TaskId<JsonValue>>();
		await commitWrites(
			storage,
			[
				{ type: "task", value: pendingTask(liveId) },
				{ type: "task", value: pendingTask(endedId) },
			],
			context,
		);
		// The terminal task's sidecar stays behind: its reclamation is due at the next writable open.
		env.fail({ operation: "remove", call: 1, mode: "before" });
		await commitWrites(storage, [{ type: "task", value: terminalTask(endedId) }], context);
		env.clear();
		expect(await fileExists(join(directory, `task-${endedId}.jsonl`))).toBe(true);
		const unconfirmed = JSON.stringify({
			format: 1,
			type: "record",
			seq: 4,
			ordinal: 0,
			payload: { type: "task", value: pendingTask(liveId, "unconfirmed") },
		});
		await writeFile(join(directory, `task-${liveId}.jsonl`), `${unconfirmed}\n{"format":1`, { flag: "a" });
		await writeFile(join(directory, "main.jsonl"), '{"format":1,"type":"commit"', { flag: "a" });
		await writeFile(join(directory, `task-${liveId}.jsonl.reclaim`), "leftover");
		const before = await directoryBytes(directory);

		const viewer = await openStorage(directory, new NodeExecutionEnv({ cwd: directory }), { readOnly: true });
		expect(await viewer.task(liveId, context)).toEqual(pendingTask(liveId));
		expect(await viewer.task(endedId, context)).toEqual(terminalTask(endedId));
		await expect(
			commitWrites(viewer, [{ type: "task", value: pendingTask(liveId, "next") }], context),
		).rejects.toBeInstanceOf(JsonlStorageReadOnlyError);
		expect(await directoryBytes(directory)).toEqual(before);

		// A writable open still repairs the same files.
		await openStorage(directory);
		expect(await directoryBytes(directory)).not.toEqual(before);
		expect(await fileExists(join(directory, `task-${endedId}.jsonl`))).toBe(false);
		expect(await fileExists(join(directory, `task-${liveId}.jsonl.reclaim`))).toBe(false);
	});

	it("keeps a torn-only main file", async () => {
		const directory = await tempDirectory();
		const torn = '{"format":1,"type":"commit"';
		await writeFile(join(directory, "main.jsonl"), torn);
		const viewer = await openStorage(directory, new NodeExecutionEnv({ cwd: directory }), { readOnly: true });
		expect(await viewer.conversation(ROOT_CONVERSATION_ID, context)).toBeUndefined();
		expect((await stat(join(directory, "main.jsonl"))).size).toBe(Buffer.byteLength(torn));
	});

	it("creates no missing directory", async () => {
		const directory = join(await tempDirectory(), "missing");
		await expect(
			JsonlStorage.open(directory, new NodeExecutionEnv({ cwd: directory }), context, { readOnly: true }),
		).rejects.toThrow("directory listing");
		expect(await fileExists(directory)).toBe(false);
	});

	it("retries a recovery that raced a writer's commit, and fails on corruption at once", async () => {
		const directory = await tempDirectory();
		const writer = await openStorage(directory);
		await createRoot(writer);
		const taskId = await writer.mintId<TaskId<JsonValue>>();
		await commitWrites(writer, [{ type: "task", value: pendingTask(taskId) }], context);

		// The writer ends the task between the viewer's read of main.jsonl and of the task's sidecar, so the sidecar the
		// viewer's markers need is reclaimed when it reads it.
		const env = new RacingEnv(directory, `task-${taskId}.jsonl`, () =>
			commitWrites(writer, [{ type: "task", value: terminalTask(taskId) }], context),
		);
		const viewer = await openStorage(directory, env, { readOnly: true });
		expect(await viewer.task(taskId, context)).toEqual(terminalTask(taskId));
		expect(env.mainReads).toBe(2);

		// Missing confirmed data while main.jsonl stays the same is corruption: no retry.
		const brokenId = await writer.mintId<TaskId<JsonValue>>();
		await commitWrites(writer, [{ type: "task", value: pendingTask(brokenId) }], context);
		await writeFile(join(directory, `task-${brokenId}.jsonl`), "");
		const counting = new RacingEnv(directory, "none", async () => {});
		await expect(JsonlStorage.open(directory, counting, context, { readOnly: true })).rejects.toThrow(
			"Missing confirmed sidecar record",
		);
		expect(counting.mainReads).toBe(1);
	});
});

/** Runs `race` once, right before the first read of `file`, and counts reads of main.jsonl. */
class RacingEnv extends NodeExecutionEnv {
	mainReads = 0;
	private readonly file: string;
	private race: (() => Promise<unknown>) | undefined;

	constructor(directory: string, file: string, race: () => Promise<unknown>) {
		super({ cwd: directory });
		this.file = file;
		this.race = race;
	}

	override async readBinaryFile(path: string, readContext: Context): Promise<Result<Uint8Array, FileError>> {
		if (basename(path) === "main.jsonl") this.mainReads++;
		if (basename(path) === this.file && this.race !== undefined) {
			const race = this.race;
			this.race = undefined;
			await race();
		}
		return super.readBinaryFile(path, readContext);
	}
}
