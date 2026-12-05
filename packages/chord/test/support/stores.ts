// Stores, faulty databases, table handles and archive tables shared by chord's tests.

import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "../../src/context/index.ts";
import { bool, int, obj, opt, str } from "../../src/contracts/index.ts";
import type { ChordError } from "../../src/data/index.ts";
import type { JsonValue } from "../../src/json.ts";
import { NodeSqliteDatabase, openNodeSqliteDatabase } from "../../src/sqlite/node.ts";
import type { ArchivePart } from "../../src/store/archive/archive.ts";
import { sqliteBackend } from "../../src/store/backend.ts";
import { json } from "../../src/store/columns/json-column.ts";
import type { StagedWrite } from "../../src/store/commit-step/step.ts";
import { changeDocument, createDocument, retireDocument } from "../../src/store/engine.ts";
import { type ChordStore, openStore, type Store } from "../../src/store/store.ts";
import { defineTable, type TableDefinition } from "../../src/store/tables/table.ts";
import { TableChanges } from "../../src/store/tables/table-changes.ts";
import { evolveTable } from "../../src/store/tables/table-evolve.ts";
import { TableHandle, type TableOwner } from "../../src/store/tables/table-handle.ts";
import { prepareTables } from "../../src/store/tables/table-migration.ts";
import { compileCounting, listCounting, visitCounting } from "../sqlite/fake-durable-object-storage.ts";

/** A store on a fresh SQLite `:memory:` database, as Chord's layers see it. */
export async function memoryStore(options?: { readonly outbox?: boolean }): Promise<ChordStore> {
	const db = await openNodeSqliteDatabase(":memory:");
	return await openStore(sqliteBackend(db), BACKGROUND_CONTEXT, options);
}

/**
 * A store on a `:memory:` facade counting the `SELECT`s SQLite compiles (`sqlite/fake-durable-object-storage.ts`'
 * `compileCounting`; needs `COUNTS_COMPILES`): a read run again that compiles was prepared again.
 */
export async function compileCountingStore(options?: {
	readonly outbox?: boolean;
}): Promise<{ readonly store: ChordStore; compiles(): number }> {
	const { db, compiles } = compileCounting();
	return { store: await openStore(sqliteBackend(db), BACKGROUND_CONTEXT, options), compiles };
}

/**
 * A store on a `:memory:` facade counting the list values its reads bind (`sqlite/fake-durable-object-storage.ts`'
 * `listCounting`): a read naming n values binds n at every page.
 */
export async function listCountingStore(): Promise<{ readonly store: ChordStore; listed(): number }> {
	const { db, listed } = listCounting();
	return { store: await openStore(sqliteBackend(db), BACKGROUND_CONTEXT), listed };
}

/**
 * A store on a `:memory:` facade counting the rows its reads' own-table loops reach
 * (`sqlite/fake-durable-object-storage.ts`' `visitCounting`): a page that seeks to its cursor reaches its rows, one
 * that tests the cursor row by row every row before it again.
 */
export async function visitCountingStore(): Promise<{ readonly store: ChordStore; visits(): number }> {
	const { db, visits } = visitCounting();
	return { store: await openStore(sqliteBackend(db), BACKGROUND_CONTEXT), visits };
}

/** A statement of the Node facade's transactions a test can make fail. */
export type TransactionStatement = "BEGIN IMMEDIATE" | "COMMIT" | "ROLLBACK";

/**
 * A Node SQLite facade on `:memory:` whose next `statement` throws, once per `fail` (the D4 matrix: a failed
 * `BEGIN`, `COMMIT` or `ROLLBACK`, as the real facade sees one).
 */
export function faultyDatabase(): { readonly db: NodeSqliteDatabase; fail(statement: TransactionStatement): void } {
	const database = new DatabaseSync(":memory:");
	const failing = new Set<string>();
	const exec = database.exec.bind(database);
	database.exec = (sql: string): void => {
		if (!failing.delete(sql)) {
			exec(sql);
			return;
		}
		// A failed `ROLLBACK` here still rolls back, so the database stays usable for the rest of the test.
		if (sql === "ROLLBACK") exec(sql);
		throw new Error(`injected: ${sql} failed`);
	};
	return { db: new NodeSqliteDatabase(database), fail: (statement) => void failing.add(statement) };
}

/** A store over `faultyDatabase()`, and its `fail`. */
export async function faultyStore(options?: {
	readonly outbox?: boolean;
}): Promise<{ readonly store: ChordStore; fail(statement: TransactionStatement): void }> {
	const { db, fail } = faultyDatabase();
	return { store: await openStore(sqliteBackend(db), BACKGROUND_CONTEXT, options), fail };
}

/**
 * Holds `store`'s next commit step inside its backend transaction, after its admission: `entered` resolves there,
 * `release()` lets it finish; later commits run as usual.
 */
export function holdNextCommit(store: ChordStore): { readonly entered: Promise<void>; release(): void } {
	const gate = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	const commit = store.commit.bind(store);
	store.commit = (writes, fence, ctx) => {
		store.commit = commit;
		const held: StagedWrite = {
			order: "write",
			apply: async () => {
				entered.resolve();
				await gate.promise;
				return [{ kind: "dropIndex", table: "x", name: "y" }];
			},
		};
		return commit([...writes, held], fence, ctx);
	};
	return { entered: entered.promise, release: () => gate.resolve() };
}

/** The owner of a test's table handles: its failures collected. */
export function tableOwner(failures: ChordError[] = []): TableOwner & { readonly failures: ChordError[] } {
	return {
		label: "app.store",
		scope: {},
		assertLive: () => {},
		fail: (error) => void failures.push(error),
		failures,
	};
}

/** Creates `definition` (and its indexes) in `store` as `app.store:<name>` and returns a handle to it. */
export async function tableIn(
	store: ChordStore,
	definition: TableDefinition,
	owner = tableOwner(),
): Promise<TableHandle> {
	const table = `app.store:${definition.name}`;
	const fence = { admit: () => true, adopt: () => {} };
	await prepareTables([{ definition, table }], store, fence, "app.store", BACKGROUND_CONTEXT);
	return new TableHandle(definition, table, store, owner);
}

/** The tables of `archiveStore`: edits (v1 with an index; v2 adds `done`) and notes, whose v2 migration crashed. */
export const ArchiveTables = (() => {
	const EditsV1 = defineTable("edits", {
		version: 1,
		columns: {
			id: str(),
			path: str(),
			at: int(),
			note: opt(str()),
			meta: opt(json(obj({ a: int() }), { version: 1 })),
		},
		key: ["id"],
		indexes: { by_path: ["path", "at"] },
	});
	const EditsV2 = evolveTable(EditsV1, (t) => t.add("done", bool({ default: false })));
	const NotesV1 = defineTable("notes", { version: 1, columns: { id: int(), text: str() }, key: ["id"] });
	const NotesV2 = evolveTable(NotesV1, (t) =>
		t.rows((row) => {
			if (row.id === 120) throw new Error("crash");
			return { text: `${row.text}!` };
		}),
	);
	return { EditsV1, EditsV2, NotesV1, NotesV2 };
})();

/**
 * A store holding a bit of everything an archive carries: `app.store:edits` at version 2 with 150 rows (two
 * export pages; some written at version 1, `NULL` and `json(...)` cells, an index), `app.store:notes` left
 * `migrating` at version 2 after one committed chunk, and documents: a singleton, keyed ones with deltas after their
 * base, and a retired one. On a fresh `:memory:` store opened with `options`, or on `on` as it was opened (`options`
 * then do nothing).
 */
export async function archiveStore(options?: { readonly outbox?: boolean }, on?: ChordStore): Promise<ChordStore> {
	const { EditsV1, EditsV2, NotesV1, NotesV2 } = ArchiveTables;
	const store = on ?? (await memoryStore(options));
	const fence = { admit: () => true, adopt: () => {} };
	const edits = await tableAt(store, "app.store:edits", EditsV1);
	const notes = await tableAt(store, "app.store:notes", NotesV1);
	const staged: StagedWrite[] = [];
	const editChanges = new TableChanges(edits, staged);
	for (let i = 0; i < 150; i++) {
		editChanges.put({
			id: `e${String(i).padStart(3, "0")}`,
			path: `p/${i % 4}`,
			at: i,
			...(i % 2 === 0 ? { note: `n${i}` } : {}),
			...(i % 3 === 0 ? { meta: { a: i } } : {}),
		});
	}
	const noteChanges = new TableChanges(notes, staged);
	for (let i = 0; i < 150; i++) noteChanges.put({ id: i, text: `t${i}` });
	await store.commit(staged, fence, BACKGROUND_CONTEXT);
	await prepareTables([{ definition: EditsV2, table: "app.store:edits" }], store, fence, "app", BACKGROUND_CONTEXT);
	await prepareTables(
		[{ definition: NotesV2, table: "app.store:notes" }],
		store,
		fence,
		"app",
		BACKGROUND_CONTEXT,
	).catch(() => {});
	const address = { namespace: "chord", owner: "app.store", kind: "memo" };
	const base = (value: JsonValue) => ({ version: 1, fingerprint: "f1", value });
	let ids: readonly number[] = [];
	const created = {
		admit: () => true,
		adopt: (_: number, created: readonly number[]) => {
			ids = created;
		},
	};
	await store.commit(
		["", "a", "b", "gone"].map((key) =>
			createDocument({ ...address, key }, base({ title: key }), JSON.stringify({ title: key })),
		),
		created,
		BACKGROUND_CONTEXT,
	);
	const [, a, b, gone] = ids;
	const delta = (title: string) => ({ kind: "delta", version: 1, ops: [["s", ["title"], title]] }) as const;
	await store.commit(
		[changeDocument(a!, 1, delta("a2"), JSON.stringify(delta("a2").ops)), retireDocument(gone!, 1)],
		fence,
		BACKGROUND_CONTEXT,
	);
	await store.commit([changeDocument(a!, 2, delta("a3"), JSON.stringify(delta("a3").ops))], fence, BACKGROUND_CONTEXT);
	await store.commit([changeDocument(b!, 1, delta("b2"), JSON.stringify(delta("b2").ops))], fence, BACKGROUND_CONTEXT);
	return store;
}

/** `definition` prepared as `table` in `store`, and a handle to it. */
async function tableAt(store: ChordStore, table: string, definition: TableDefinition): Promise<TableHandle> {
	await prepareTables(
		[{ definition, table }],
		store,
		{ admit: () => true, adopt: () => {} },
		"app",
		BACKGROUND_CONTEXT,
	);
	return new TableHandle(definition, table, store, tableOwner());
}

/** Every part of `store`'s export. */
export async function exported(store: Store): Promise<ArchivePart[]> {
	const parts: ArchivePart[] = [];
	for await (const part of store.export(BACKGROUND_CONTEXT)) parts.push(part);
	return parts;
}
