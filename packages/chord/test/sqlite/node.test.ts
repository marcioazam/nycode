// Tests of the Node SQLite driver (`@nycode/chord/sqlite/node`): serial execution, read-only snapshots, transaction
// outcomes, remote-mount pragma selection, incremental auto-vacuum, and corrupt database quarantine.

import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statfsSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SqliteExecutor } from "../../src/sqlite/index.ts";
import { NodeSqliteDatabase, openNodeSqliteDatabase } from "../../src/sqlite/node.ts";
import { RUN_CHANGES, runChanges } from "./fake-durable-object-storage.ts";

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return { ...actual, statfsSync: vi.fn(actual.statfsSync) };
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("Node SQLite driver", () => {
	it("configures connection defaults and accepts explicit settings", async () => {
		for (const options of [{}, { busyTimeoutMs: 123, walAutoCheckpointPages: 0 }]) {
			const database = await openNodeSqliteDatabase(":memory:", options);
			try {
				expect(await database.get("PRAGMA busy_timeout")).toEqual({ timeout: options.busyTimeoutMs ?? 5_000 });
				expect(await database.get("PRAGMA wal_autocheckpoint")).toEqual({
					wal_autocheckpoint: options.walAutoCheckpointPages ?? 1_000,
				});
				expect(await database.get("PRAGMA synchronous")).toEqual({ synchronous: 1 });
			} finally {
				await database.close();
			}
		}
	});

	it("keeps the most recently used prepared statements and prepares evicted ones again", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
		try {
			for (let i = 0; i < 300; i++) await database.get(`SELECT ${i} AS n`);
			const prepared = prepare.mock.calls.length;
			expect(await database.get("SELECT 299 AS n")).toEqual({ n: 299 });
			expect(prepare.mock.calls.length).toBe(prepared);
			expect(await database.get("SELECT 0 AS n")).toEqual({ n: 0 });
			expect(prepare.mock.calls.length).toBe(prepared + 1);
		} finally {
			prepare.mockRestore();
			await database.close();
		}
	});

	it("reports the rows a statement changed, without index writes", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		try {
			expect(await runChanges(database)).toEqual(RUN_CHANGES);
			const inTransaction = await database.transaction((handle) =>
				handle.runCounted("INSERT INTO changes_probe VALUES (?, ?, ?)", "t", "t/1", 1),
			);
			expect(inTransaction).toBe(1);
		} finally {
			await database.close();
		}
	});

	it("commits work done through the transaction handle and closes idempotently", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		await database.transaction(async (transaction) => {
			await transaction.exec("CREATE TABLE async_probe (value INTEGER)");
			await transaction.run("INSERT INTO async_probe (value) VALUES (?)", 1);
		});
		expect(await database.get("SELECT value FROM async_probe")).toEqual({ value: 1 });
		await database.close();
		await database.close();
	});

	it("serializes concurrent transactions", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		await database.exec("CREATE TABLE transaction_queue (value INTEGER)");
		let markFirstStarted!: () => void;
		const firstStarted = new Promise<void>((resolve) => {
			markFirstStarted = resolve;
		});
		let releaseFirst!: () => void;
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		const first = database.transaction(async (transaction) => {
			await transaction.exec("INSERT INTO transaction_queue (value) VALUES (1)");
			markFirstStarted();
			await firstGate;
		});
		await firstStarted;

		let secondStarted = false;
		const second = database.transaction(async (transaction) => {
			secondStarted = true;
			await transaction.exec("INSERT INTO transaction_queue (value) VALUES (2)");
		});
		await Promise.resolve();
		expect(secondStarted).toBe(false);

		releaseFirst();
		await Promise.all([first, second]);
		expect(await database.all("SELECT value FROM transaction_queue ORDER BY value")).toEqual([
			{ value: 1 },
			{ value: 2 },
		]);
		await database.close();
	});

	it("runs operations in call order whether they start immediately or wait", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		await database.exec("CREATE TABLE call_order (value INTEGER)");
		// Operations called during a transaction must neither see its uncommitted rows nor join its rollback.
		const transaction = database.transaction(async (handle) => {
			await handle.run("INSERT INTO call_order (value) VALUES (?)", 1);
			await Promise.resolve();
			throw new Error("roll back");
		});
		const beforeWrite = database.all("SELECT value FROM call_order ORDER BY value");
		const write = database.run("INSERT INTO call_order (value) VALUES (?)", 2);
		const afterWrite = database.all("SELECT value FROM call_order ORDER BY value");
		await expect(transaction).rejects.toThrow("roll back");
		await write;
		expect(await beforeWrite).toEqual([]);
		expect(await afterWrite).toEqual([{ value: 2 }]);

		await database.close();
	});

	it("queues ordinary operations behind an active transaction", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		await database.exec("CREATE TABLE operation_queue (value INTEGER)");
		let markTransactionStarted!: () => void;
		const transactionStarted = new Promise<void>((resolve) => {
			markTransactionStarted = resolve;
		});
		let releaseTransaction!: () => void;
		const transactionGate = new Promise<void>((resolve) => {
			releaseTransaction = resolve;
		});
		const pending = database.transaction(async (transaction) => {
			await transaction.exec("INSERT INTO operation_queue (value) VALUES (1)");
			markTransactionStarted();
			await transactionGate;
		});
		await transactionStarted;

		let writeSettled = false;
		const write = database.exec("INSERT INTO operation_queue (value) VALUES (2)").finally(() => {
			writeSettled = true;
		});
		let readSettled = false;
		const read = database.all("SELECT value FROM operation_queue ORDER BY value").finally(() => {
			readSettled = true;
		});
		await Promise.resolve();
		expect(writeSettled).toBe(false);
		expect(readSettled).toBe(false);

		releaseTransaction();
		await pending;
		await write;
		await expect(read).resolves.toEqual([{ value: 1 }, { value: 2 }]);
		await database.close();
	});

	it("queues database calls made synchronously by a transaction that started immediately", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		await database.exec("CREATE TABLE barrier_probe (value INTEGER)");
		let outside!: Promise<void>;
		const transaction = database.transaction(async (handle) => {
			// Misuse: this call must wait for the transaction instead of joining it.
			outside = database.run("INSERT INTO barrier_probe (value) VALUES (?)", 2);
			await handle.run("INSERT INTO barrier_probe (value) VALUES (?)", 1);
			await Promise.resolve();
			throw new Error("roll back");
		});
		await expect(transaction).rejects.toThrow("roll back");
		await outside;
		expect(await database.all("SELECT value FROM barrier_probe")).toEqual([{ value: 2 }]);
		await database.close();
	});

	it("rejects a transaction handle used after its transaction settles", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		await database.exec("CREATE TABLE stale_probe (value INTEGER)");
		let handle!: SqliteExecutor;
		await database.transaction(async (transaction) => {
			handle = transaction;
			await transaction.run("INSERT INTO stale_probe (value) VALUES (?)", 1);
		});
		const stale = "SQLite transaction handle is no longer active";
		await expect(handle.exec("INSERT INTO stale_probe (value) VALUES (2)")).rejects.toThrow(stale);
		await expect(handle.run("INSERT INTO stale_probe (value) VALUES (?)", 3)).rejects.toThrow(stale);
		expect(await database.all("SELECT value FROM stale_probe")).toEqual([{ value: 1 }]);
		await database.close();
	});

	it("does not preserve the callback error when rollback itself fails", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		await database.exec("CREATE TABLE rollback_probe (value INTEGER)");
		await expect(
			database.transaction(async (transaction) => {
				await transaction.exec("INSERT INTO rollback_probe (value) VALUES (1)");
				await transaction.exec("COMMIT");
				throw new Error("rejected after an escaped commit");
			}),
		).rejects.toThrow(AggregateError);
		expect(await database.get("SELECT value FROM rollback_probe")).toEqual({ value: 1 });
		await database.close();
	});
});

describe("read-only connections", () => {
	it("read a file another connection writes, in deferred transactions, and never write it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "chord-sqlite-"));
		const file = join(dir, "data.sqlite");
		try {
			const writer = await openNodeSqliteDatabase(file);
			await writer.exec("CREATE TABLE probe (value INTEGER)");
			await writer.run("INSERT INTO probe VALUES (1)");
			const reader = await openNodeSqliteDatabase(file, { mode: "read-only" });
			const exec = vi.spyOn(DatabaseSync.prototype, "exec");
			// One snapshot per transaction: a write committed meanwhile shows in the next one.
			expect(
				await reader.transaction(async (tx) => {
					const before = await tx.all("SELECT value FROM probe");
					await writer.run("INSERT INTO probe VALUES (2)");
					return [before, await tx.all("SELECT value FROM probe")];
				}),
			).toEqual([[{ value: 1 }], [{ value: 1 }]]);
			expect(exec.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN", "COMMIT"]);
			expect(await reader.all("SELECT value FROM probe")).toEqual([{ value: 1 }, { value: 2 }]);
			await expect(reader.run("INSERT INTO probe VALUES (3)")).rejects.toThrow(/readonly/);
			exec.mockRestore();
			await reader.close();
			await writer.close();
			await expect(openNodeSqliteDatabase(join(dir, "missing.sqlite"), { mode: "read-only" })).rejects.toThrow();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the outcome of a transaction (slice 6b D4)", () => {
	/** A facade on `:memory:` whose next `statement` throws (and a `ROLLBACK` still rolls back). */
	function faulty(statement?: "BEGIN IMMEDIATE" | "COMMIT" | "ROLLBACK") {
		const database = new DatabaseSync(":memory:");
		const exec = database.exec.bind(database);
		let failing = statement;
		database.exec = (sql: string): void => {
			if (sql !== failing) {
				exec(sql);
				return;
			}
			failing = undefined;
			if (sql === "ROLLBACK") exec(sql);
			throw new Error(`${sql} failed`);
		};
		return new NodeSqliteDatabase(database);
	}

	it("rejects with the callback's own error after a rollback: the caller knows it never committed", async () => {
		const database = faulty();
		const own = new Error("refused");
		await database.exec("CREATE TABLE t (n INTEGER)");
		const outcome = database.transaction(async (handle) => {
			await handle.run("INSERT INTO t VALUES (1)");
			throw own;
		});
		await expect(outcome).rejects.toBe(own);
		expect(await database.all("SELECT n FROM t")).toEqual([]);
	});

	it.each(["BEGIN IMMEDIATE", "COMMIT"] as const)("rejects with another error when %s fails", async (statement) => {
		const database = faulty(statement);
		const outcome = database.transaction(async () => 1);
		await expect(outcome).rejects.toThrow(`${statement} failed`);
	});

	it("rejects with an AggregateError, not the callback's error, when its ROLLBACK fails", async () => {
		const database = faulty("ROLLBACK");
		const own = new Error("refused");
		const error = await database.transaction(async () => Promise.reject(own)).catch((thrown: unknown) => thrown);
		expect(error).toBeInstanceOf(AggregateError);
		expect(error).not.toBe(own);
	});
});

describe("filesystem pragma selection and incremental auto-vacuum", () => {
	it("enables incremental auto-vacuum and WAL+NORMAL on new and zero-byte local files", async () => {
		const dir = mkdtempSync(join(tmpdir(), "chord-sqlite-local-"));
		try {
			vi.spyOn(process, "platform", "get").mockReturnValue("linux");
			vi.mocked(statfsSync).mockReturnValue({ type: 0xef53 } as ReturnType<typeof statfsSync>);

			const freshFile = join(dir, "fresh.sqlite");
			const fresh = await openNodeSqliteDatabase(freshFile);
			await fresh.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, payload BLOB)");
			expect(await fresh.get("PRAGMA auto_vacuum")).toEqual({ auto_vacuum: 2 });
			expect(await fresh.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
			expect(await fresh.get("PRAGMA synchronous")).toEqual({ synchronous: 1 });
			await fresh.close();

			const zeroByteFile = join(dir, "precreated.sqlite");
			writeFileSync(zeroByteFile, "");
			const precreated = await openNodeSqliteDatabase(zeroByteFile);
			await precreated.exec("CREATE TABLE items (id INTEGER PRIMARY KEY)");
			expect(await precreated.get("PRAGMA auto_vacuum")).toEqual({ auto_vacuum: 2 });
			await precreated.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it.each([
		["NFS", 0x6969],
		["SMB", 0x517b],
		["CIFS", 0xff534d42],
		["SMB2", 0xfe534d42],
		["FUSE", 0x65735546],
		["9P", 0x01021997],
	] as const)("uses DELETE journal mode and EXTRA synchronous on %s mounts", async (label, fsType) => {
		const dir = mkdtempSync(join(tmpdir(), "chord-sqlite-remote-"));
		try {
			vi.spyOn(process, "platform", "get").mockReturnValue("linux");
			vi.mocked(statfsSync).mockReturnValue({ type: fsType } as ReturnType<typeof statfsSync>);

			const file = join(dir, `${label}.sqlite`);
			const database = await openNodeSqliteDatabase(file);
			await database.exec("CREATE TABLE remote_probe (id INTEGER PRIMARY KEY)");
			expect(await database.get("PRAGMA auto_vacuum")).toEqual({ auto_vacuum: 2 });
			expect(await database.get("PRAGMA journal_mode")).toEqual({ journal_mode: "delete" });
			expect(await database.get("PRAGMA synchronous")).toEqual({ synchronous: 3 });
			await database.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("falls back to WAL+NORMAL when statfsSync throws or on non-Linux platforms", async () => {
		const dir = mkdtempSync(join(tmpdir(), "chord-sqlite-fallback-"));
		try {
			vi.spyOn(process, "platform", "get").mockReturnValue("linux");
			vi.mocked(statfsSync).mockImplementation(() => {
				throw Object.assign(new Error("ENOSYS"), { code: "ENOSYS" });
			});
			const first = await openNodeSqliteDatabase(join(dir, "throws.sqlite"));
			expect(await first.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
			expect(await first.get("PRAGMA synchronous")).toEqual({ synchronous: 1 });
			await first.close();

			vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
			vi.mocked(statfsSync).mockReturnValue({ type: 0x6969 } as ReturnType<typeof statfsSync>);
			const second = await openNodeSqliteDatabase(join(dir, "darwin.sqlite"));
			expect(await second.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
			expect(await second.get("PRAGMA synchronous")).toEqual({ synchronous: 1 });
			await second.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("integrity check and quarantine recovery", () => {
	it("quarantines non-database or truncated files with their WAL/SHM sidecars and opens a clean database", async () => {
		const dir = mkdtempSync(join(tmpdir(), "chord-sqlite-quarantine-"));
		try {
			const file = join(dir, "broken.sqlite");
			writeFileSync(file, "not a sqlite database header", { mode: 0o600 });
			chmodSync(file, 0o600);
			writeFileSync(`${file}-wal`, "stale-wal-bytes");
			writeFileSync(`${file}-shm`, "stale-shm-bytes");

			const recovered = await openNodeSqliteDatabase(file);
			await recovered.exec("CREATE TABLE recovered (value INTEGER)");
			await recovered.run("INSERT INTO recovered VALUES (?)", 42);
			expect(await recovered.get("SELECT value FROM recovered")).toEqual({ value: 42 });
			expect(await recovered.get("PRAGMA auto_vacuum")).toEqual({ auto_vacuum: 2 });
			await recovered.close();

			if (process.platform !== "win32") {
				expect(statSync(file).mode & 0o777).toBe(0o600);
			}
			const entries = readdirSync(dir);
			const corruptMain = entries.find((name) => /^broken\.sqlite\.corrupt\.\d+$/.test(name));
			expect(corruptMain).toBeDefined();
			expect(readFileSync(join(dir, corruptMain!), "utf8")).toBe("not a sqlite database header");
			expect(readFileSync(join(dir, `${corruptMain!}-wal`), "utf8")).toBe("stale-wal-bytes");
			expect(readFileSync(join(dir, `${corruptMain!}-shm`), "utf8")).toBe("stale-shm-bytes");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("quarantines an existing database whose quick_check(1) detects B-tree page corruption", async () => {
		const dir = mkdtempSync(join(tmpdir(), "chord-sqlite-btree-"));
		try {
			const file = join(dir, "damaged.sqlite");
			const raw = new DatabaseSync(file);
			raw.exec("PRAGMA journal_mode = DELETE; CREATE TABLE items (payload BLOB);");
			raw.exec("INSERT INTO items VALUES (randomblob(8192));");
			raw.close();

			const bytes = readFileSync(file);
			bytes.fill(0xff, 4096, 4096 + 64);
			writeFileSync(file, bytes);

			const recovered = await openNodeSqliteDatabase(file);
			expect(await recovered.all("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([]);
			await recovered.exec("CREATE TABLE fresh (id INTEGER PRIMARY KEY)");
			await recovered.run("INSERT INTO fresh VALUES (7)");
			expect(await recovered.get("SELECT id FROM fresh")).toEqual({ id: 7 });
			await recovered.close();

			const quarantined = readdirSync(dir).filter((name) => name.startsWith("damaged.sqlite.corrupt."));
			expect(quarantined).toHaveLength(1);
			expect(existsSync(join(dir, quarantined[0]!))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("quarantines a file with a valid 100-byte SQLite header but malformed schema page (SQLITE_CORRUPT)", async () => {
		const dir = mkdtempSync(join(tmpdir(), "chord-sqlite-schema-corrupt-"));
		try {
			const file = join(dir, "malformed.sqlite");
			const raw = new DatabaseSync(file);
			raw.exec("PRAGMA journal_mode = DELETE; CREATE TABLE items (id INTEGER PRIMARY KEY);");
			raw.close();

			const bytes = readFileSync(file);
			// Keep the 100-byte file header intact, corrupt the sqlite_master B-tree header right after byte 100.
			bytes.fill(0xff, 100, 256);
			writeFileSync(file, bytes);

			const recovered = await openNodeSqliteDatabase(file);
			await recovered.exec("CREATE TABLE clean (id INTEGER PRIMARY KEY)");
			expect(await recovered.all("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([
				{ name: "clean" },
			]);
			await recovered.close();

			const quarantined = readdirSync(dir).filter((name) => name.startsWith("malformed.sqlite.corrupt."));
			expect(quarantined).toHaveLength(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
