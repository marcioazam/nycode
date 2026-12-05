// The store for adapters (slice 6b §2.1): an owner's tables declared and claimed, prepared, written in a step with the
// seq stamped, and read by key and by compiled queries; the `json(...)` helpers.

import { afterEach, describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { int, obj, str } from "../../../src/contracts/index.ts";
import { json } from "../../../src/store/columns/json-column.ts";
import type { StagedWrite } from "../../../src/store/commit-step/step.ts";
import { OwnerTable, StoreOwnerTables } from "../../../src/store/owners/adapter.ts";
import type { ChordStore } from "../../../src/store/store.ts";
import { defineTable } from "../../../src/store/tables/table.ts";
import { memoryStore } from "../../support/stores.ts";

const Entries = defineTable("entries", {
	version: 1,
	columns: { id: str(), seq: int(), meta: json(obj({ a: int() }), { version: 1 }) },
	key: ["id"],
});

const Cells = defineTable("cells", {
	version: 1,
	columns: { id: str(), body: json(obj({ a: int() }), { version: 2, migrate: () => ({ a: 0 }) }) },
	key: ["id"],
});

const claimant = { label: "adapter" };

let store: ChordStore;
afterEach(async () => {
	await store?.close(context);
});

/** `Entries` declared and prepared under `adapter.owner`. */
async function prepared(): Promise<{ tables: StoreOwnerTables; entries: OwnerTable }> {
	store = await memoryStore();
	const tables = new StoreOwnerTables(store, "adapter.owner", claimant);
	const entries = tables.declare(Entries);
	await tables.prepare(context);
	return { tables, entries };
}

/** Commits one staged write that puts `row` (stamping `stamp`), and the write as recorded. */
async function put(entries: OwnerTable, row: unknown, stamp?: string): Promise<unknown> {
	let recorded: unknown;
	const write: StagedWrite = {
		order: "write",
		apply: async (step) => {
			const done = await entries.put(step, entries.encode(row), stamp);
			recorded = done;
			return [done];
		},
	};
	await store.commit([write], { admit: () => true, adopt: () => {} }, context);
	return recorded;
}

describe("StoreOwnerTables", () => {
	it("refuses an owner name that is not a restricted name", async () => {
		store = await memoryStore();
		expect(() => new StoreOwnerTables(store, "Not Valid", claimant)).toThrow();
	});

	it("declares a table under its SQL name and claims it: a second claimant is refused", async () => {
		store = await memoryStore();
		const tables = new StoreOwnerTables(store, "adapter.owner", claimant);
		expect(tables.declare(Entries).sql.table).toBe("adapter.owner:entries");
		const other = new StoreOwnerTables(store, "adapter.owner", { label: "other" });
		expect(() => other.declare(Entries)).toThrow(/adapter.owner:entries/);
	});

	it("prepares its tables: they exist at the definition's version", async () => {
		await prepared();
		expect(store.tableVersion("adapter.owner:entries")).toBe(1);
	});
});

describe("OwnerTable", () => {
	it("puts a row and reads it back by key, decoded", async () => {
		const { entries } = await prepared();
		await put(entries, { id: "a", seq: 0, meta: { a: 1 } });
		const row = await store.read((executor) => entries.get(executor, ["a"], context), context);
		expect(row).toEqual({ id: "a", seq: 0, meta: { a: 1 } });
		expect(await store.read((executor) => entries.get(executor, ["zz"], context), context)).toBeUndefined();
	});

	it("records the put as written, and stamps a column with the step's seq in the row and in the record", async () => {
		const { entries } = await prepared();
		const plain = await put(entries, { id: "a", seq: 7, meta: { a: 1 } });
		expect(plain).toMatchObject({
			kind: "put",
			table: "adapter.owner:entries",
			version: 1,
			row: { id: "a", seq: 7 },
		});
		const stamped = await put(entries, { id: "b", seq: 7, meta: { a: 2 } }, "seq");
		expect(stamped).toMatchObject({ kind: "put", row: { id: "b", seq: store.lastSeq } });
		const row = await store.read((executor) => entries.get(executor, ["b"], context), context);
		expect(row).toMatchObject({ id: "b", seq: store.lastSeq });
	});

	it("refuses a row that is not the table's at staging", async () => {
		const { entries } = await prepared();
		expect(() => entries.encode({ id: 1 })).toThrow();
	});

	it("selects rows by a where and an order, up to a limit", async () => {
		const { entries } = await prepared();
		for (const id of ["a", "b", "c"]) await put(entries, { id, seq: id.charCodeAt(0), meta: { a: 0 } });
		const order = { columns: ["seq"], direction: "desc" } as const;
		const rows = await store.read(
			(executor) => entries.select(executor, { gte: ["seq", 98] }, order, 5, context),
			context,
		);
		expect(rows.map((row) => row.id)).toEqual(["c", "b"]);
		const limited = await store.read((executor) => entries.select(executor, undefined, order, 1, context), context);
		expect(limited.map((row) => row.id)).toEqual(["c"]);
	});

	it("prepares reads that bind their values: a limit parameter, a literal 1, a key lookup", async () => {
		const { entries } = await prepared();
		const order = { columns: ["seq"], direction: "asc" } as const;
		expect(entries.prepare(["id"], { eq: ["id", "x"] }, order)).toMatch(/LIMIT \+\?$/);
		const first = entries.prepareFirst(["id"], undefined, order);
		expect(first).toMatch(/LIMIT 1$/);
		const sql = entries.prepareGet(["seq"]);
		await put(entries, { id: "a", seq: 3, meta: { a: 1 } });
		expect(await store.read((executor) => executor.get(sql, "a"), context)).toEqual({ seq: 3 });
	});

	it("reports a json column's version and refuses a column that is not json", async () => {
		const { entries } = await prepared();
		expect(entries.jsonVersion("meta")).toBe(1);
		expect(() => entries.jsonVersion("seq")).toThrow(/no json/);
		expect(() => entries.reader("seq")).toThrow(/no json/);
	});

	it("reads a json cell: parsed as is at version 1, through the column at a newer one", async () => {
		const { entries } = await prepared();
		expect(entries.reader("meta")('{"a":1}', 1, context)).toEqual({ a: 1 });
		const cells = new OwnerTable(Cells, "adapter.owner:cells");
		expect(cells.jsonVersion("body")).toBe(2);
		const read = cells.reader("body");
		expect(read('{"a":5}', 2, context)).toEqual({ a: 5 });
		expect(read('{"old":true}', 1, context)).toEqual({ a: 0 });
		expect(() => read('{"a":5}', 3, context)).toThrow(/newer than 2/);
	});
});
