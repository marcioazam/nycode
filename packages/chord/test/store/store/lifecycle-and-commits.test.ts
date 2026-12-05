// Opening a store, the commit step, refusals and unknown outcomes, the id allocator, one host per store, close, settled, onCommitted.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../src/context/index.ts";
import { isChordError } from "../../../src/data/index.ts";
import { openNodeSqliteDatabase } from "../../../src/sqlite/node.ts";
import { Batch } from "../../../src/state/internal.ts";
import { importStore } from "../../../src/store/archive/import.ts";
import { sqliteBackend } from "../../../src/store/backend.ts";
import type { StagedWrite } from "../../../src/store/commit-step/step.ts";
import { changeDocument, createDocument, findDocument, retireDocument } from "../../../src/store/engine.ts";
import { openStore, type Store } from "../../../src/store/store.ts";
import { metered, rejection } from "../../support/observation.ts";
import { exported, faultyStore, holdNextCommit } from "../../support/stores.ts";
import { ADDRESS, BASE, BROKEN, created, memoryStore, recording, storePath } from "./store-test-support.ts";

describe("opening", () => {
	it("creates a new store at seq 0 without an outbox, and reopens a file at its last seq and ids", async () => {
		const path = await storePath();
		const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
		expect([store.lastSeq, store.outbox]).toEqual([0, undefined]);
		expect(await created(store)).toBe(2);
		await store.close(context);
		const reopened = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
		expect(reopened.lastSeq).toBe(1);
		const { adopted, fence } = recording();
		await reopened.commit([createDocument({ ...ADDRESS, key: "b" }, BASE, "{}")], fence, context);
		expect(adopted).toEqual([[2, [3]]]);
		await reopened.close(context);
	});

	it("migrates a store of schema 2 to 3: its records kept, a host column and its index added", async () => {
		const path = await storePath();
		const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
		await created(store);
		await store.close(context);
		// The store as schema 2 left it.
		const db = await openNodeSqliteDatabase(path);
		await db.exec("DROP INDEX chord_documents_host");
		await db.exec("ALTER TABLE chord_documents DROP COLUMN host");
		await db.exec("UPDATE chord_store_schema SET version = 2");
		await db.close();
		const migrated = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
		const record = await migrated.read((executor) => findDocument(executor, ADDRESS), context);
		expect(record).toMatchObject({ id: 2, owner: "app.store" });
		expect(record?.host).toBeUndefined();
		const { fence } = recording();
		await migrated.commit([createDocument({ ...ADDRESS, key: "s", host: "session|S1" }, BASE, "{}")], fence, context);
		const hosted = await migrated.read((executor) => findDocument(executor, { ...ADDRESS, key: "s" }), context);
		expect(hosted?.host).toBe("session|S1");
		await migrated.close(context);
	});

	it("refuses a database that is not UTF-8, closing the backend (rule 12)", async () => {
		const db = await openNodeSqliteDatabase(":memory:");
		await db.exec('PRAGMA encoding = "UTF-16le"');
		await expect(openStore(sqliteBackend(db), context)).rejects.toThrow("not UTF-8");
		await expect(db.get("SELECT 1")).rejects.toThrow();
	});
});

describe("the commit step", () => {
	it("assigns one seq per commit, applies retirements before creations, and adopts before the next step", async () => {
		const store = await memoryStore();
		const id = await created(store);
		const events: string[] = [];
		const fence = (name: string) => ({
			admit: () => true,
			adopt: (seq: number, ids: readonly number[]) => void events.push(`${name} ${seq} ${ids}`),
		});
		const first = store.commit(
			[createDocument(ADDRESS, BASE, "{}"), retireDocument(id, 1)],
			fence("recreate"),
			context,
		);
		const second = store.commit(
			[changeDocument(3, 1, { kind: "delta", version: 1, ops: [["s", ["n"], 1]] }, '[["s",["n"],1]]')],
			fence("change"),
			context,
		);
		expect(await Promise.all([first, second])).toEqual([2, 3]);
		expect(events).toEqual(["recreate 2 3", "change 3 "]);
		expect(store.lastSeq).toBe(3);
	});

	it("rejects a commit its fence refuses at the entry released, writing nothing; an empty commit takes no seq", async () => {
		const store = await memoryStore();
		const refused = store.commit(
			[createDocument(ADDRESS, BASE, "{}")],
			{ admit: () => false, adopt: () => {} },
			context,
		);
		expect(await rejection(refused)).toMatchObject({ code: "released" });
		const { adopted, fence } = recording();
		expect(await store.commit([], fence, context)).toBe(0);
		expect(adopted).toEqual([[0, []]]);
		expect(await created(store)).toBe(2);
	});

	it("numbers up to Number.MAX_SAFE_INTEGER after an import near it, then fails storage_failed: no seq repeats", async () => {
		const [manifest, ...rest] = await exported(await memoryStore());
		const parts = [{ ...manifest!, lastSeq: Number.MAX_SAFE_INTEGER - 1 }, ...rest];
		const store = await importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), parts, context);
		expect(await created(store)).toBe(2);
		expect(store.lastSeq).toBe(Number.MAX_SAFE_INTEGER);
		const refused = store.commit([createDocument({ ...ADDRESS, key: "b" }, BASE, "{}")], recording().fence, context);
		expect(await rejection(refused)).toMatchObject({ code: "unavailable", reason: "storage_failed" });
		expect(store.lastSeq).toBe(Number.MAX_SAFE_INTEGER);
		expect(await rejection(store.read(async () => null, context))).toMatchObject({ reason: "storage_failed" });
	});

	it("counts one commit and three statements for a delta, four with an outbox (cost guard)", async () => {
		for (const [outbox, statements] of [
			[false, 3],
			[true, 4],
		] as const) {
			const store = await memoryStore({ outbox });
			const id = await created(store);
			const telemetry = await metered();
			const ops = [["s", ["n"], 1]] as const;
			await store.commit(
				[changeDocument(id, 1, { kind: "delta", version: 1, ops }, JSON.stringify(ops))],
				recording().fence,
				telemetry.context,
			);
			expect(telemetry.counts()).toEqual({ "chord.store.commits": 1, "chord.store.statements": statements });
		}
	});
});

describe("refusals and unknown outcomes (D4)", () => {
	it("a step whose own code throws is refused: the commit rejects with that error, nothing is adopted, the store goes on", async () => {
		const store = await memoryStore();
		const told: unknown[] = [];
		store.attach({ failed: (error) => told.push(error), batch: new Batch(() => {}, undefined) });
		const { adopted, fence } = recording();
		const error = await rejection(store.commit([BROKEN], fence, context));
		expect(String(error)).toContain("no such table");
		expect(isChordError(error)).toBe(false);
		expect([adopted, told, store.lastSeq]).toEqual([[], [], 0]);
		expect(await created(store)).toBe(2);
		expect(store.lastSeq).toBe(1);
	});

	it.each([
		["BEGIN IMMEDIATE", undefined],
		["COMMIT", undefined],
		["ROLLBACK", BROKEN],
	] as const)("a failed %s is an unknown outcome: the store stops storage_failed, its host told once", async (at, write) => {
		const { store, fail } = await faultyStore();
		const told: unknown[] = [];
		store.attach({ failed: (error) => told.push(error), batch: new Batch(() => {}, undefined) });
		fail(at);
		const writes = write === undefined ? [createDocument(ADDRESS, BASE, "{}")] : [write];
		expect(await rejection(store.commit(writes, recording().fence, context))).toMatchObject({
			code: "unavailable",
			reason: "storage_failed",
		});
		expect(
			await rejection(store.commit([createDocument(ADDRESS, BASE, "{}")], recording().fence, context)),
		).toMatchObject({
			reason: "storage_failed",
		});
		expect(await rejection(store.read(async () => 1, context))).toMatchObject({ reason: "storage_failed" });
		expect(told.length).toBe(1);
		await store.close(context);
		await store.close(context);
	});

	it("an adopt that throws stops the store, an empty commit's too; a conditional update on another revision is refused", async () => {
		const store = await memoryStore();
		const id = await created(store);
		const throwing = {
			admit: () => true,
			adopt: () => {
				throw new Error("adopt threw");
			},
		};
		expect(await rejection(store.commit([retireDocument(id, 1)], throwing, context))).toMatchObject({
			reason: "storage_failed",
		});
		const empty = await memoryStore();
		expect(await rejection(empty.commit([], throwing, context))).toMatchObject({ reason: "storage_failed" });
		expect(await rejection(empty.read(async () => 1, context))).toMatchObject({ reason: "storage_failed" });
		const other = await memoryStore();
		const otherId = await created(other);
		const stale = changeDocument(otherId, 7, { kind: "delta", version: 1, ops: [] }, "[]");
		expect(String(await rejection(other.commit([stale], recording().fence, context)))).toContain(
			"not live at revision 7",
		);
		expect(other.lastSeq).toBe(1);
		expect(await other.read(async () => 1, context)).toBe(1);
	});

	it("spare a read whose context was aborted (aborted), and reject a read that settles after the stop", async () => {
		const { store, fail } = await faultyStore();
		const cancel = withCancel(context);
		cancel.cancel();
		const failing = store.read(() => Promise.reject(new Error("backend")), cancel.context);
		expect(await rejection(failing)).toMatchObject({ code: "aborted" });
		const gate = Promise.withResolvers<number>();
		const late = store.read(() => gate.promise, context);
		fail("COMMIT");
		await rejection(store.commit([createDocument(ADDRESS, BASE, "{}")], recording().fence, context));
		gate.resolve(1);
		expect(await rejection(late)).toMatchObject({ reason: "storage_failed" });
	});

	it("runs a read transaction's queries on one state, guarded as a read", async () => {
		const store = await memoryStore();
		await created(store);
		const counts = await store.readTransaction(
			async (executor) => [
				await executor.get("SELECT count(*) AS n FROM chord_documents"),
				await executor.get("SELECT 1 AS one"),
			],
			context,
		);
		expect(counts).toEqual([{ n: 1 }, { one: 1 }]);
		expect(await rejection(store.readTransaction(() => Promise.reject(new Error("backend")), context))).toMatchObject(
			{
				reason: "storage_failed",
			},
		);
	});
});

describe("the id allocator (D3)", () => {
	/** A staged write raising the allocator above `id`, as an adapter's explicit id does. */
	const raising = (id: number): StagedWrite => ({
		order: "write",
		apply: async (step) => {
			step.ids.raise(id);
			return [];
		},
	});

	it("starts at 2, takes a creation's id as it applies, and gives a mint during a running step the next one", async () => {
		const store = await memoryStore({ outbox: true });
		const held = holdNextCommit(store);
		const commit = store.commit([createDocument(ADDRESS, BASE, "{}")], recording().fence, context);
		await held.entered;
		expect(store.mintId()).toBe(3);
		held.release();
		await commit;
		expect(store.mintId()).toBe(4);
		const [first] = await store.outbox!.read(0, 10, context);
		expect([first!.nextId, (first!.writes[0] as { record: { id: number } }).record.id]).toEqual([4, 2]);
		expect(store.nextId).toBe(4);
	});

	it("leaves a refused step's ids unused and keeps the raised value", async () => {
		const store = await memoryStore();
		await rejection(store.commit([createDocument(ADDRESS, BASE, "{}"), BROKEN], recording().fence, context));
		expect(await created(store)).toBe(3);
	});

	it("saturates at Number.MAX_SAFE_INTEGER across reopen: mints and Chord creations are refused, the store goes on", async () => {
		const path = await storePath();
		const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
		await store.commit([raising(Number.MAX_SAFE_INTEGER)], recording().fence, context);
		expect(store.nextId).toBe(Number.MAX_SAFE_INTEGER);
		await store.close(context);
		const reopened = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
		expect(reopened.nextId).toBe(Number.MAX_SAFE_INTEGER);
		expect(() => reopened.mintId()).toThrow("ID space is exhausted");
		const refused = reopened.commit([createDocument(ADDRESS, BASE, "{}")], recording().fence, context);
		expect(String(await rejection(refused))).toContain("ID space is exhausted");
		expect(await reopened.read(async () => 1, context)).toBe(1);
		await reopened.close(context);
	});
});

describe("one host per store (rule 7)", () => {
	it("refuses a second attachment until the first detaches", async () => {
		const store = await memoryStore();
		const attachment = { failed: () => {}, batch: new Batch(() => {}, undefined) };
		store.attach(attachment);
		expect(store.batch).toBe(attachment.batch);
		expect(() => store.attach(attachment)).toThrow("already attached");
		store.detach();
		expect(store.batch).toBeUndefined();
		store.attach(attachment);
	});
});

describe("close", () => {
	it("waits for the running step, rejects queued commits and later reads released, and closes the backend", async () => {
		const store = await memoryStore();
		const gate = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		const create = createDocument(ADDRESS, BASE, "{}");
		const held: StagedWrite = {
			order: "create",
			apply: async (step) => {
				entered.resolve();
				await gate.promise;
				return create.apply(step);
			},
		};
		const running = store.commit([held], recording().fence, context);
		await entered.promise;
		const queued = store.commit([createDocument({ ...ADDRESS, key: "q" }, BASE, "{}")], recording().fence, context);
		const closed = (store as Store).close(context);
		gate.resolve();
		expect(await running).toBe(1);
		expect(await rejection(queued)).toMatchObject({ code: "released" });
		await closed;
		expect(await rejection(store.read(async () => 1, context))).toMatchObject({ code: "released" });
	});
});

describe("settled", () => {
	const create = (key: string) => createDocument({ ...ADDRESS, key }, BASE, "{}");

	it("resolves once the commits queued before it were adopted or rejected", async () => {
		const store = await memoryStore();
		const events: string[] = [];
		const fence = (name: string, admit = true) => ({
			admit: () => admit,
			adopt: () => void events.push(`adopt ${name}`),
		});
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], fence("a"), context);
		await held.entered;
		const queued = store.commit([create("b")], fence("b"), context);
		const refused = rejection(store.commit([create("c")], fence("c", false), context));
		const settled = store.settled().then(() => events.push("settled"));
		await Promise.resolve();
		expect(events).toEqual([]);
		held.release();
		await settled;
		expect(events).toEqual(["adopt a", "adopt b", "settled"]);
		expect(await Promise.all([running, queued])).toEqual([1, 2]);
		expect(await refused).toMatchObject({ code: "released" });
	});

	it("does not wait for a commit queued after the call; resolves on a closed store", async () => {
		const store = await memoryStore();
		const before = store.settled();
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		await before;
		held.release();
		await running;
		await (store as Store).close(context);
		await store.settled();
	});
});

describe("onCommitted", () => {
	it("announces the new lastSeq after commits are durable, once per microtask, never inside a commit", async () => {
		const store = await memoryStore();
		const seen: number[] = [];
		let inside = false;
		const remove = store.onCommitted(
			(seq) => {
				expect(inside).toBe(false);
				seen.push(seq);
			},
			(error) => {
				throw error;
			},
		);
		const { fence } = recording();
		inside = true;
		const first = store.commit([createDocument(ADDRESS, BASE, "{}")], fence, context);
		inside = false;
		await first;
		await Promise.resolve();
		expect(seen).toEqual([store.lastSeq]);
		// Several commits before the announcement runs: one call, with the last seq.
		await store.commit([createDocument({ ...ADDRESS, key: "b" }, BASE, "{}")], fence, context);
		await store.commit([createDocument({ ...ADDRESS, key: "c" }, BASE, "{}")], fence, context);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(seen.at(-1)).toBe(store.lastSeq);
		remove();
		await store.commit([createDocument({ ...ADDRESS, key: "d" }, BASE, "{}")], fence, context);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(seen.at(-1)).toBe(store.lastSeq - 1);
	});

	it("announces a series and a refused commit not at all", async () => {
		const store = await memoryStore();
		const seen: number[] = [];
		store.onCommitted(
			(seq) => void seen.push(seq),
			(error) => {
				throw error;
			},
		);
		await store.commitSeries(
			[{ check: async () => {}, writes: [createDocument(ADDRESS, BASE, "{}")] }],
			() => {},
			context,
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(seen).toEqual([store.lastSeq]);
		const before = seen.length;
		await expect(store.commit([BROKEN], recording().fence, context)).rejects.toThrow();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(seen.length).toBe(before);
	});

	it("removes a listener that throws and hands its error to onError; the commit stands", async () => {
		const store = await memoryStore();
		const errors: unknown[] = [];
		let calls = 0;
		store.onCommitted(
			() => {
				calls++;
				throw new Error("listener");
			},
			(error) => void errors.push(error),
		);
		const { fence } = recording();
		await store.commit([createDocument(ADDRESS, BASE, "{}")], fence, context);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await store.commit([createDocument({ ...ADDRESS, key: "b" }, BASE, "{}")], fence, context);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls).toBe(1);
		expect(errors).toHaveLength(1);
		expect(store.lastSeq).toBe(2);
	});
});
