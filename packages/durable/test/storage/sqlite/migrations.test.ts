import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import type { SqliteDatabase } from "@nycode/chord/sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { idFromNumber } from "../../../src/ids.ts";
import {
	applySqliteMigrations,
	CURRENT_SQLITE_SCHEMA_VERSION,
	SQLITE_MIGRATIONS,
	type SqliteMigration,
} from "../../../src/storage/sqlite/index.ts";
import { openNodeSqliteDatabase, openNodeSqliteStorage } from "../../../src/storage/sqlite/node.ts";
import {
	applySqliteMigrationsForSchema,
	createSqliteMigrations,
} from "../../../src/storage/sqlite/schema/migrations.ts";
import { createSqliteSchema } from "../../../src/storage/sqlite/schema/schema.ts";
import { commitWrites } from "../../../src/testing/storage/commit-writes.ts";
import { type EntryId, ROOT_CONVERSATION_ID } from "../../../src/types.ts";

const directories = new Set<string>();

async function databasePath(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "nycode-durable-migrations-"));
	directories.add(directory);
	return join(directory, "storage.sqlite");
}

/** A database under the prefix `app_` at version 2, which kept indexed strings as JSON string literals. */
async function version2Database() {
	const path = await databasePath();
	const database = await openNodeSqliteDatabase(path);
	const schema = createSqliteSchema("app_");
	await applySqliteMigrationsForSchema(database, schema, createSqliteMigrations(schema).slice(0, 2));
	return { path, database };
}

/** A pending task record of `kind`. */
function pendingTask(id: number, kind: string) {
	const state = { status: "pending", checkpoint: { phase: "run" } };
	return { id, conversationId: 1, kind, version: 1, input: null, background: false, abortRequested: false, state };
}

/** Inserts `task` into a version 2 database as version 2 wrote it. */
function insertTask(
	database: Awaited<ReturnType<typeof openNodeSqliteDatabase>>,
	task: ReturnType<typeof pendingTask>,
) {
	return database.run(
		`INSERT INTO app_tasks (id, conversation_id, kind, status, abort_requested, background, record)
			VALUES (?, 1, ?, 'pending', 0, 0, ?)`,
		task.id,
		JSON.stringify(task.kind),
		JSON.stringify(task),
	);
}

afterEach(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
	directories.clear();
});

describe("durable SQLite migrations", () => {
	it("creates the current schema and can be applied repeatedly", async () => {
		const database = await openNodeSqliteDatabase(await databasePath());
		try {
			await applySqliteMigrations(database);
			await applySqliteMigrations(database);
			expect(await database.get("SELECT version FROM durable_schema WHERE singleton = 1")).toEqual({
				version: CURRENT_SQLITE_SCHEMA_VERSION,
			});
			expect(await database.get("SELECT next_id, next_seq FROM durable_metadata WHERE singleton = 1")).toEqual({
				next_id: "2",
				next_seq: 1,
			});
		} finally {
			await database.close();
		}
	});

	it("migrates a version 1 database to store sleeping tasks, keeping its tasks and indexes", async () => {
		const path = await databasePath();
		const database = await openNodeSqliteDatabase(path);
		await applySqliteMigrations(database, SQLITE_MIGRATIONS.slice(0, 1));
		const waiting = {
			id: 5,
			conversationId: 1,
			kind: "test.task",
			version: 1,
			input: null,
			background: false,
			abortRequested: false,
			state: { status: "waiting", checkpoint: { phase: "run" }, on: [], policy: "allSettled" },
		};
		await database.run(
			`INSERT INTO tasks (id, conversation_id, kind, status, abort_requested, background, record) VALUES (5, 1, '"test.task"', 'waiting', 0, 0, ?)`,
			JSON.stringify(waiting),
		);
		await expect(
			database.run(
				`INSERT INTO tasks (id, conversation_id, kind, status, abort_requested, background, record) VALUES (6, 1, '"test.task"', 'sleeping', 0, 0, '{}')`,
			),
		).rejects.toThrow();
		await database.close();

		const storage = await openNodeSqliteStorage(path);
		await storage.close(BACKGROUND_CONTEXT);
		const migrated = await openNodeSqliteDatabase(path);
		try {
			expect(await migrated.get("SELECT version FROM durable_schema WHERE singleton = 1")).toEqual({
				version: CURRENT_SQLITE_SCHEMA_VERSION,
			});
			expect(await migrated.get("SELECT kind, status, record FROM tasks WHERE id = 5")).toEqual({
				kind: "test.task",
				status: "waiting",
				record: JSON.stringify(waiting),
			});
			await migrated.run(
				"INSERT INTO tasks (id, conversation_id, kind, status, abort_requested, background, record) VALUES (6, 1, 'test.task', 'sleeping', 0, 0, '{}')",
			);
			const indexes = await migrated.all<{ name: string }>(
				"SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'tasks' ORDER BY name",
			);
			expect(indexes.map(({ name }) => name)).toEqual([
				"tasks_by_abort_requested",
				"tasks_by_background",
				"tasks_by_conversation",
				"tasks_by_kind",
				"tasks_by_status",
			]);
			expect(await migrated.get("SELECT count(*) AS count FROM sqlite_schema WHERE name = 'tasks_v2'")).toEqual({
				count: 0,
			});
		} finally {
			await migrated.close();
		}
	});

	it("migrates a version 2 database's JSON-encoded indexed strings to plain text, under its table prefix", async () => {
		const { path, database } = await version2Database();
		const task = pendingTask(2, "nycode.tool");
		await insertTask(database, task);
		const submission = { id: 3, conversationId: 1, requestId: "owner:1", type: "input", status: "queued" };
		await database.run(
			`INSERT INTO app_submissions (id, conversation_id, request_id, status, record) VALUES (3, 1, '"owner:1"', 'queued', ?)`,
			JSON.stringify(submission),
		);
		await database.run(
			`INSERT INTO app_submissions (id, conversation_id, request_id, status, record) VALUES (4, 1, NULL, 'queued', ?)`,
			JSON.stringify({ ...submission, id: 4, requestId: undefined }),
		);
		const singleton = { id: 5, kind: "nycode.live", scope: { kind: "session" }, createdAt: 1 };
		const member = { id: 6, kind: "nycode.cache", key: "c12", scope: { kind: "session" }, createdAt: 1 };
		for (const [record, family, key] of [
			[singleton, 0, '""'],
			[member, 1, '"c12"'],
		] as const) {
			await database.run(
				`INSERT INTO app_documents (id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record)
					VALUES (?, ?, ?, ?, 'session', 0, 1, NULL, ?)`,
				record.id,
				JSON.stringify(record.kind),
				family,
				key,
				JSON.stringify(record),
			);
		}
		await database.close();

		const storage = await openNodeSqliteStorage(path, { prefix: "app_" });
		try {
			expect(await storage.scanTasks({ kind: "nycode.tool" }, 10, undefined, BACKGROUND_CONTEXT)).toEqual({
				items: [task],
			});
			expect(await storage.submissionByRequest(ROOT_CONVERSATION_ID, "owner:1", BACKGROUND_CONTEXT)).toEqual(
				submission,
			);
			const session = { kind: "session" } as const;
			expect(
				await storage.findDocument({ kind: "nycode.live", scope: session }, "current", BACKGROUND_CONTEXT),
			).toEqual(singleton);
			expect(
				await storage.findDocument(
					{ kind: "nycode.cache", key: "c12", scope: session },
					"current",
					BACKGROUND_CONTEXT,
				),
			).toEqual(member);
		} finally {
			await storage.close(BACKGROUND_CONTEXT);
		}
		const migrated = await openNodeSqliteDatabase(path);
		try {
			expect(await migrated.all("SELECT kind FROM app_tasks")).toEqual([{ kind: "nycode.tool" }]);
			expect(await migrated.all("SELECT request_id FROM app_submissions ORDER BY id")).toEqual([
				{ request_id: "owner:1" },
				{ request_id: null },
			]);
			expect(await migrated.all("SELECT kind, key_value FROM app_documents ORDER BY id")).toEqual([
				{ kind: "nycode.live", key_value: "" },
				{ kind: "nycode.cache", key_value: "c12" },
			]);
		} finally {
			await migrated.close();
		}
	});

	it("refuses version 3 for an encoded lone surrogate or NUL, changing nothing; an escaped backslash migrates", async () => {
		for (const kind of ["lone.\ud800", "nul.\0"]) {
			const { path, database } = await version2Database();
			await insertTask(database, pendingTask(2, kind));
			await database.close();
			await expect(openNodeSqliteStorage(path, { prefix: "app_" })).rejects.toThrow("a lone surrogate or NUL");
			const unchanged = await openNodeSqliteDatabase(path);
			expect(await unchanged.get("SELECT version FROM app_durable_schema")).toEqual({ version: 2 });
			expect(await unchanged.all("SELECT kind FROM app_tasks")).toEqual([{ kind: JSON.stringify(kind) }]);
			await unchanged.close();
		}
		// A backslash before "ud800" is text, not an escape.
		const { path, database } = await version2Database();
		const task = pendingTask(2, "a\\ud800");
		await insertTask(database, task);
		await database.close();
		const storage = await openNodeSqliteStorage(path, { prefix: "app_" });
		expect((await storage.scanTasks({ kind: task.kind }, 10, undefined, BACKGROUND_CONTEXT)).items).toEqual([task]);
		await storage.close(BACKGROUND_CONTEXT);
	});

	it("rejects a database newer than the portable core", async () => {
		const path = await databasePath();
		const database = await openNodeSqliteDatabase(path);
		await applySqliteMigrations(database);
		await database.run(
			"UPDATE durable_schema SET version = ? WHERE singleton = 1",
			CURRENT_SQLITE_SCHEMA_VERSION + 1,
		);
		await database.close();

		await expect(openNodeSqliteStorage(path)).rejects.toThrow("is newer than supported version");
	});

	it("rolls a failed migration back and preserves stored data for a successful retry", async () => {
		const path = await databasePath();
		const storage = await openNodeSqliteStorage(path);
		await commitWrites(
			storage,
			[
				{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
				{
					type: "entry",
					value: {
						id: idFromNumber<EntryId>(2),
						conversationId: ROOT_CONVERSATION_ID,
						kind: "retained",
						data: { retained: true },
					},
				},
			],
			BACKGROUND_CONTEXT,
		);
		await storage.close(BACKGROUND_CONTEXT);

		const database = await openNodeSqliteDatabase(path);
		const nextVersion = CURRENT_SQLITE_SCHEMA_VERSION + 1;
		const failedMigrations: readonly SqliteMigration[] = [
			...SQLITE_MIGRATIONS,
			{
				version: nextVersion,
				statements: ["CREATE TABLE migration_probe (value TEXT) STRICT", "THIS IS NOT SQL"],
			},
		];
		await expect(applySqliteMigrations(database, failedMigrations)).rejects.toThrow();
		expect(await database.get("SELECT version FROM durable_schema WHERE singleton = 1")).toEqual({
			version: CURRENT_SQLITE_SCHEMA_VERSION,
		});
		expect(
			await database.get(
				"SELECT count(*) AS count FROM sqlite_schema WHERE type = 'table' AND name = 'migration_probe'",
			),
		).toEqual({ count: 0 });

		const successfulMigrations: readonly SqliteMigration[] = [
			...SQLITE_MIGRATIONS,
			{ version: nextVersion, statements: ["CREATE TABLE migration_probe (value TEXT) STRICT"] },
		];
		await applySqliteMigrations(database, successfulMigrations);
		expect(await database.get("SELECT version FROM durable_schema WHERE singleton = 1")).toEqual({
			version: nextVersion,
		});
		expect(await database.get("SELECT record, commit_seq FROM entries WHERE id = 2")).toEqual({
			record: JSON.stringify({
				id: 2,
				conversationId: ROOT_CONVERSATION_ID,
				kind: "retained",
				data: { retained: true },
			}),
			commit_seq: 1,
		});
		expect(await database.get("SELECT next_id, next_seq FROM durable_metadata WHERE singleton = 1")).toEqual({
			next_id: "3",
			next_seq: 2,
		});
		await database.close();
	});

	it("matches the committed DDL baseline and enforces additive-only schema evolution", async () => {
		async function dumpCanonicalDdl(database: SqliteDatabase): Promise<string> {
			const rows = await database.all<{ sql: string }>(
				"SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name ASC",
			);
			return `${rows.map((row) => `${row.sql.replace(/\r\n/g, "\n").trim()};`).join("\n\n")}\n`;
		}

		type ColumnInfo = { name: string; type: string; notnull: number; dflt_value: string | null; pk: number };

		function inspectSchemaTables(ddl: string): Map<string, Map<string, ColumnInfo>> {
			const mem = new DatabaseSync(":memory:");
			try {
				mem.exec(ddl);
				const tables = mem
					.prepare(
						"SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
					)
					.all() as Array<{ name: string }>;
				const byTable = new Map<string, Map<string, ColumnInfo>>();
				for (const { name } of tables) {
					const escaped = name.replaceAll('"', '""');
					const cols = mem.prepare(`PRAGMA table_info("${escaped}")`).all() as ColumnInfo[];
					byTable.set(name, new Map(cols.map((col) => [col.name, col])));
				}
				return byTable;
			} finally {
				mem.close();
			}
		}

		function assertAdditiveSqliteSchema(baseDdl: string, headDdl: string): void {
			const baseTables = inspectSchemaTables(baseDdl);
			const headTables = inspectSchemaTables(headDdl);
			for (const [tableName, baseCols] of baseTables) {
				const headCols = headTables.get(tableName);
				if (!headCols) throw new Error(`Dropped SQLite table: ${tableName}`);
				for (const [colName, baseCol] of baseCols) {
					const headCol = headCols.get(colName);
					if (!headCol) throw new Error(`Dropped SQLite column: ${tableName}.${colName}`);
					if (headCol.type.toUpperCase() !== baseCol.type.toUpperCase()) {
						throw new Error(
							`Changed SQLite column type on ${tableName}.${colName}: ${baseCol.type} -> ${headCol.type}`,
						);
					}
					if (baseCol.notnull === 0 && headCol.notnull === 1 && headCol.dflt_value === null) {
						throw new Error(`Tightened nullable column ${tableName}.${colName} to NOT NULL without DEFAULT`);
					}
				}
				for (const [colName, headCol] of headCols) {
					if (!baseCols.has(colName) && headCol.notnull === 1 && headCol.dflt_value === null && headCol.pk === 0) {
						throw new Error(`Added NOT NULL column ${tableName}.${colName} without DEFAULT`);
					}
				}
			}
		}

		const v1Db = await openNodeSqliteDatabase(await databasePath());
		await applySqliteMigrations(v1Db, SQLITE_MIGRATIONS.slice(0, 1));
		const v1Ddl = await dumpCanonicalDdl(v1Db);
		await v1Db.close();

		const headDb = await openNodeSqliteDatabase(await databasePath());
		await applySqliteMigrations(headDb);
		const headDdl = await dumpCanonicalDdl(headDb);
		await headDb.close();

		const baselinePath = join(dirname(fileURLToPath(import.meta.url)), "schema-baseline.sql");
		const committedBaseline = (await readFile(baselinePath, "utf8")).replace(/\r\n/g, "\n");
		expect(headDdl).toBe(committedBaseline);

		// Real v1 -> v2 migration is additive.
		expect(() => assertAdditiveSqliteSchema(v1Ddl, headDdl)).not.toThrow();

		// Negative controls: dropped table, dropped column, altered type, non-defaulted NOT NULL addition.
		expect(() =>
			assertAdditiveSqliteSchema(
				"CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT) STRICT;",
				"CREATE TABLE other (id INTEGER PRIMARY KEY) STRICT;",
			),
		).toThrow("Dropped SQLite table: items");
		expect(() =>
			assertAdditiveSqliteSchema(
				"CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT) STRICT;",
				"CREATE TABLE items (id INTEGER PRIMARY KEY) STRICT;",
			),
		).toThrow("Dropped SQLite column: items.label");
		expect(() =>
			assertAdditiveSqliteSchema(
				"CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT) STRICT;",
				"CREATE TABLE items (id INTEGER PRIMARY KEY, label INTEGER) STRICT;",
			),
		).toThrow("Changed SQLite column type on items.label");
		expect(() =>
			assertAdditiveSqliteSchema(
				"CREATE TABLE items (id INTEGER PRIMARY KEY) STRICT;",
				"CREATE TABLE items (id INTEGER PRIMARY KEY, required_col TEXT NOT NULL) STRICT;",
			),
		).toThrow("Added NOT NULL column items.required_col without DEFAULT");
	});
});
