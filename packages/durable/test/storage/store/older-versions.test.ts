// StoreStorage compatibility with data written by older versions (table upgrades and legacy document addresses).

import {
	applyBatch,
	type ChordStore,
	importStore,
	openStore,
	type StagedWrite,
	type Step,
	type Store,
	StoreOwnerTables,
	sqliteBackend,
} from "@nycode/chord";
import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { SqliteValue } from "@nycode/chord/sqlite";
import { openNodeSqliteDatabase } from "@nycode/chord/sqlite/node";
import { describe, expect, it } from "vitest";
import { idFromNumber } from "../../../src/ids.ts";
import { StoreStorage } from "../../../src/storage/store/index.ts";
import { SubmissionsV1, submissionRow, TasksV1, taskRow } from "../../../src/storage/store/tables.ts";
import type { Storage } from "../../../src/storage/types.ts";
import { commitWrites } from "../../../src/testing/storage/commit-writes.ts";
import type { DocumentId, Seq, SubmissionId, SubmissionRecord, TaskId, TaskRecord } from "../../../src/types.ts";
import { ROOT_CONVERSATION_ID } from "../../../src/types.ts";

const context = BACKGROUND_CONTEXT;

async function memoryStore() {
	return openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
}

/** A store on `:memory:` with an outbox from its first commit, and Durable's storage in it. */
async function recorded() {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context, {
		outbox: true,
	});
	const storage = await StoreStorage.open(store, "harness", context);
	await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
	return { store, storage };
}

/** Rewindable history, a retired latest document, a create-plus-retire and a change-plus-retire. */
async function history(storage: Storage): Promise<{ readonly rewindable: DocumentId; readonly seqs: Seq[] }> {
	const scope = { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } as const;
	const rewindable = await storage.mintId<DocumentId>();
	const latest = await storage.mintId<DocumentId>();
	const empty = await storage.mintId<DocumentId>();
	const seqs: Seq[] = [];
	const base = (n: number) => ({ kind: "base", version: 1, value: { n } }) as const;
	seqs.push(
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: { id: rewindable, kind: "r", scope, history: "rewindable", fork: "asOf" },
					content: base(0),
				},
				{
					type: "document.create",
					record: { id: latest, kind: "l", scope, history: "latest", fork: "current" },
					content: base(0),
				},
			],
			context,
		),
	);
	seqs.push(
		await commitWrites(
			storage,
			[{ type: "document.change", id: rewindable, content: { kind: "delta", version: 1, ops: [["s", ["n"], 1]] } }],
			context,
		),
	);
	seqs.push(
		await commitWrites(
			storage,
			[
				{ type: "document.change", id: latest, content: { kind: "delta", version: 1, ops: [["s", ["n"], 2]] } },
				{ type: "document.retire", id: latest },
				{ type: "document.create", record: { id: empty, kind: "e", scope: { kind: "session" } }, content: base(3) },
				{ type: "document.retire", id: empty },
			],
			context,
		),
	);
	return { rewindable, seqs };
}

describe("data older versions wrote", () => {
	it("version 2 of tasks and submissions turns version 1's JSON-encoded kind and request ID into plain text", async () => {
		const store = (await memoryStore()) as ChordStore;
		const task = {
			id: idFromNumber<TaskId<JsonValue>>(2),
			conversationId: ROOT_CONVERSATION_ID,
			kind: "nycode.tool",
			version: 1,
			input: null,
			state: { status: "pending", checkpoint: { phase: "run" } },
			background: false,
			abortRequested: false,
		} satisfies TaskRecord<JsonValue, JsonValue, JsonValue>;
		const submission = (id: number, requestId?: string): SubmissionRecord => ({
			id: idFromNumber<SubmissionId>(id),
			conversationId: ROOT_CONVERSATION_ID,
			...(requestId === undefined ? {} : { requestId }),
			type: "input",
			status: "queued",
		});
		// The tables at version 1, with rows as version 1 wrote them.
		const claimant = { label: "version 1" };
		const declared = new StoreOwnerTables(store, "harness", claimant);
		const tasks = declared.declare(TasksV1);
		const submissions = declared.declare(SubmissionsV1);
		await declared.prepare(context);
		const rows = [
			{ table: tasks, row: { ...taskRow(task), kind: '"nycode.tool"' } },
			{ table: submissions, row: { ...submissionRow(submission(3, "owner:1")), request_id: '"owner:1"' } },
			{ table: submissions, row: submissionRow(submission(4)) },
		];
		const fence = { admit: () => true, adopt: () => {} };
		const staged = rows.map(({ table, row }) => {
			const encoded = table.encode(row);
			return { order: "write", apply: async (step: Step) => [await table.put(step, encoded)] } as const;
		});
		await store.commit(staged, fence, context);
		store.claims.release(claimant);

		const storage = await StoreStorage.open(store, "harness", context);
		await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
		expect((await storage.scanTasks({ kind: "nycode.tool" }, 10, undefined, context)).items).toEqual([task]);
		expect(await storage.submissionByRequest(ROOT_CONVERSATION_ID, "owner:1", context)).toEqual(
			submission(3, "owner:1"),
		);
		const stored = await store.read(
			(executor) =>
				Promise.all([
					executor.all('SELECT kind FROM "harness:tasks"'),
					executor.all('SELECT request_id FROM "harness:submissions" ORDER BY id'),
				]),
			context,
		);
		expect(stored).toEqual([[{ kind: "nycode.tool" }], [{ request_id: "owner:1" }, { request_id: "" }]]);
		await store.close(context);
	});

	it("JSON-encoded document addresses are rewritten at open without a commit, in the store and in an imported copy", async () => {
		const store = (await memoryStore()) as ChordStore;
		const storage = await StoreStorage.open(store, "harness", context);
		await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
		const { rewindable, seqs } = await history(storage);
		const keyed = await storage.mintId<DocumentId>();
		const quoted = await storage.mintId<DocumentId>();
		const session = { kind: "session" } as const;
		const base = { kind: "base", version: 1, value: { n: 1 } } as const;
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: { id: keyed, kind: "nycode.cache", key: "c12", scope: session },
					content: base,
				},
				// A kind that starts with a quote, as an encoded one does: the record in `meta` tells them apart.
				{ type: "document.create", record: { id: quoted, kind: '"q', key: '"k"', scope: session }, content: base },
			],
			context,
		);
		const scope = { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } as const;
		const reads = async (from: Storage) => ({
			keyed: await from.findDocument({ kind: "nycode.cache", key: "c12", scope: session }, "current", context),
			quoted: await from.findDocument({ kind: '"q', key: '"k"', scope: session }, "current", context),
			latest: await from.findDocument({ kind: "r", scope }, "current", context),
			at: await from.document(rewindable, seqs[0]!, context),
			scan: await from.scanDocuments({ scope, at: seqs[1]!, kind: "l" }, 10, undefined, context),
			retired: await from.scanDocuments({ scope: session, at: seqs[2]!, kind: "e" }, 10, undefined, context),
		});
		const expected = await reads(storage);
		expect(expected.keyed?.id).toBe(keyed);
		expect(expected.quoted?.id).toBe(quoted);
		expect(expected.scan.items).toHaveLength(1);
		await storage.close(context);
		await encodeAddresses(store);
		expect(await addresses(store)).toContainEqual({ kind: '"nycode.cache"', key: '"c12"' });
		const parts = [];
		for await (const part of store.export(context)) parts.push(part);

		const seq = store.lastSeq;
		const plain = [
			{ kind: "r", key: "" },
			{ kind: "l", key: "" },
			{ kind: "e", key: "" },
			{ kind: "nycode.cache", key: "c12" },
			{ kind: '"q', key: '"k"' },
		];
		for (let open = 0; open < 2; open++) {
			const reopened = await StoreStorage.open(store, "harness", context);
			expect(await addresses(store)).toEqual(plain);
			expect(await reads(reopened)).toEqual(expected);
			await reopened.close(context);
		}
		// A layout change of this copy: it takes no seq, so it records nothing a replica would replay.
		expect(store.lastSeq).toBe(seq);
		await store.close(context);

		const copy = await importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), parts, context);
		const imported = await StoreStorage.open(copy, "harness", context);
		expect(await reads(imported)).toEqual(expected);
		await copy.close(context);
	});

	it("a copy rewrites its own addresses, so the commits its source made since still replay into it", async () => {
		const { store, storage } = await recorded();
		await history(storage);
		await storage.close(context);
		await encodeAddresses(store);
		const parts = [];
		for await (const part of store.export(context)) parts.push(part);
		const replica = await importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), parts, context);
		// The source opens (rewriting its addresses) and commits; the copy opens (rewriting its own) and closes.
		const source = await StoreStorage.open(store, "harness", context);
		const id = await source.mintId<DocumentId>();
		await commitWrites(
			source,
			[
				{
					type: "document.create",
					record: { id, kind: "later", scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { n: 1 } },
				},
			],
			context,
		);
		await source.close(context);
		await (await StoreStorage.open(replica, "harness", context)).close(context);
		await applyBatch(replica, await store.outbox!.read(replica.lastSeq, 1_000, context), context);
		const exported = async (from: Store) => {
			const all = [];
			for await (const part of from.export(context)) all.push(part);
			return all;
		};
		expect(await exported(replica)).toEqual(await exported(store));
		await replica.close(context);
		await store.close(context);
	});

	it("an identity an older version kept that this one refuses fails the open and rewrites nothing", async () => {
		const store = (await memoryStore()) as ChordStore;
		const storage = await StoreStorage.open(store, "harness", context);
		const id = await storage.mintId<DocumentId>();
		const record = { id, kind: "lone", scope: { kind: "session" } } as const;
		await commitWrites(
			storage,
			[{ type: "document.create", record, content: { kind: "base", version: 1, value: {} } }],
			context,
		);
		await storage.close(context);
		// What an older version wrote for the kind "lone.\ud800": JSON escapes the surrogate in both columns.
		const kind = JSON.stringify("lone.\ud800");
		const legacy = "UPDATE chord_documents SET kind = ?, meta = json_set(meta, '$.kind', json(?)) WHERE id = ?";
		await rawWrite(store, legacy, kind, kind, id);
		const before = await addresses(store);
		// Twice: the failed open released its claims.
		for (let open = 0; open < 2; open++) {
			await expect(StoreStorage.open(store, "harness", context)).rejects.toThrow(
				`document ${id} cannot be migrated: Document kind "lone.\\ud800" contains a lone surrogate or NUL`,
			);
		}
		expect(await addresses(store)).toEqual(before);
		await store.close(context);
	});
});

/** Lays out the addresses of `store`'s documents as older versions did: kind and key JSON string literals, a singleton's key `""`. */
function encodeAddresses(store: ChordStore): Promise<void> {
	return rawWrite(
		store,
		`UPDATE chord_documents
			SET kind = json_quote(kind), key = CASE key WHEN '' THEN '' ELSE json_quote(key) END WHERE owner = 'harness'`,
	);
}

/** Commits one raw statement in `store`, as a layout an older version left. */
async function rawWrite(store: ChordStore, sql: string, ...params: SqliteValue[]): Promise<void> {
	const write: StagedWrite = {
		order: "write",
		apply: async (step) => {
			await step.run(sql, ...params);
			return [];
		},
	};
	await store.commit([write], { admit: () => true, adopt: () => {} }, context);
}

/** The address columns of `store`'s documents, by id. */
function addresses(store: ChordStore): Promise<unknown[]> {
	return store.read((executor) => executor.all("SELECT kind, key FROM chord_documents ORDER BY id"), context);
}
