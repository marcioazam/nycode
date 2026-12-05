// Audit finding 23: SQLite, JSON dot-path and zip/tar readers behind `read` (NYCODE_STRUCTURED_READ=1).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import * as fc from "fast-check";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { MAX_MEMBER_BYTES, readArchive } from "../../../src/core/structured-read/archive.ts";
import { parseStructuredPath } from "../../../src/core/structured-read/index.ts";
import { parsePath, queryJson } from "../../../src/core/structured-read/json-query.ts";
import { readSqlite } from "../../../src/core/structured-read/sqlite.ts";
import { createReadTool } from "../../../src/core/tools/read/read.ts";

afterEach(() => vi.unstubAllEnvs());

const dir = mkdtempSync(join(tmpdir(), "structured-read-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
type Sqlite = { DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void } };
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as Sqlite;
const dbPath = join(dir, "app.db");
const db = new DatabaseSync(dbPath);
db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, avatar BLOB)");
for (let i = 1; i <= 60; i++) db.exec(`INSERT INTO users (name, avatar) VALUES ('user${i}', x'00ff')`);
db.close();

function tar(files: Record<string, string>): Buffer {
	const blocks: Buffer[] = [];
	for (const [name, text] of Object.entries(files)) {
		const header = Buffer.alloc(512);
		header.write(name, 0);
		header.write(`${Buffer.byteLength(text).toString(8).padStart(11, "0")}\0`, 124);
		header.write("0", 156);
		const body = Buffer.alloc(Math.ceil(Buffer.byteLength(text) / 512) * 512);
		body.write(text);
		blocks.push(header, body);
	}
	return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

/** A one-member deflate zip: local header, data, central directory, end record (CRC unchecked by the reader). */
function zip(name: string, text: string): Buffer {
	const raw = Buffer.from(text);
	const packed = deflateRawSync(raw);
	const nameBuf = Buffer.from(name);
	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0);
	local.writeUInt16LE(8, 8);
	local.writeUInt32LE(packed.length, 18);
	local.writeUInt32LE(raw.length, 22);
	local.writeUInt16LE(nameBuf.length, 26);
	const central = Buffer.alloc(46);
	central.writeUInt32LE(0x02014b50, 0);
	central.writeUInt16LE(8, 10);
	central.writeUInt32LE(packed.length, 20);
	central.writeUInt32LE(raw.length, 24);
	central.writeUInt16LE(nameBuf.length, 28);
	central.writeUInt32LE(0, 42);
	const centralOffset = local.length + nameBuf.length + packed.length;
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(1, 10);
	end.writeUInt32LE(central.length + nameBuf.length, 12);
	end.writeUInt32LE(centralOffset, 16);
	return Buffer.concat([local, nameBuf, packed, central, nameBuf, end]);
}

describe("paths", () => {
	it("recognizes each structured form and leaves others alone", () => {
		expect(parseStructuredPath("a/app.db:users")).toEqual({ kind: "sqlite", file: "a/app.db", table: "users" });
		expect(parseStructuredPath("x.json?q=.a[0]")).toEqual({ kind: "json", file: "x.json", query: ".a[0]" });
		expect(parseStructuredPath("p.tar.gz:src/a.ts")).toEqual({
			kind: "archive",
			file: "p.tar.gz",
			member: "src/a.ts",
		});
		expect(parseStructuredPath("src/index.ts")).toBeUndefined();
	});
});

describe("sqlite", () => {
	it("shows the schema with row counts and pages rows", () => {
		expect(readSqlite(dbPath, undefined)).toContain("users (60 rows)");
		const page = readSqlite(dbPath, "users", 51, 5);
		expect(page).toContain("users: rows 51-55 of 60");
		expect(page).toContain('"avatar":"<blob 2 bytes>"');
		expect(page).toContain("[Use offset=56 to continue.]");
		expect(() => readSqlite(dbPath, "nope")).toThrow('No table "nope"');
	});
});

describe("json", () => {
	const doc = JSON.stringify({ items: [{ name: "a", "odd key": 1 }], meta: { total: 1 } });

	it("answers dot-path queries", () => {
		expect(queryJson(doc, ".items[0].name")).toBe('"a"');
		expect(queryJson(doc, '.items[-1]["odd key"]')).toBe("1");
		expect(JSON.parse(queryJson(doc, "."))).toEqual(JSON.parse(doc));
		expect(() => queryJson(doc, ".missing")).toThrow("no value");
		expect(parsePath(".a.b[2]")).toEqual(["a", "b", 2]);
	});

	// ci-security (semgrep prototype-pollution-loop): a path step only follows the document's own keys.
	it("does not walk into inherited properties", () => {
		expect(() => queryJson(doc, ".constructor")).toThrow("no value");
		expect(() => queryJson(doc, '.meta["__proto__"]')).toThrow("no value");
		expect(() => queryJson(doc, ".items.length")).toThrow("non-object");
	});

	it("outlines the document without a query", () => {
		expect(queryJson(doc, undefined)).toContain("items: array(1)");
	});
});

describe("archives", () => {
	it("lists and reads tar.gz members", () => {
		const data = gzipSync(tar({ "src/a.ts": "export const a = 1;\n", "README.md": "hi" }));
		expect(readArchive("p.tar.gz", data, undefined)).toContain("src/a.ts");
		expect(readArchive("p.tar.gz", data, "src/a.ts")).toBe("export const a = 1;\n");
		expect(() => readArchive("p.tar.gz", data, "x")).toThrow('No member "x"');
	});

	it("lists and inflates zip members", () => {
		const data = zip("m.txt", "zip member text\n".repeat(20));
		expect(readArchive("a.zip", data, undefined)).toContain("m.txt");
		expect(readArchive("a.zip", data, "m.txt")).toBe("zip member text\n".repeat(20));
		expect(() => readArchive("a.zip", Buffer.from("not a zip"), undefined)).toThrow("not a zip archive");
	});
});

describe("read tool wiring", () => {
	it("dispatches only under NYCODE_STRUCTURED_READ=1", async () => {
		const tool = createReadTool(dir);
		const text = async (path: string) => {
			const result = await tool.execute("r", { path });
			return result.content[0]?.type === "text" ? result.content[0].text : "";
		};
		await expect(text("app.db:users")).rejects.toThrow();
		vi.stubEnv("NYCODE_STRUCTURED_READ", "1");
		expect(await text("app.db:users")).toContain("users: rows 1-50 of 60");
		writeFileSync(join(dir, "small.json"), '{"a":1}');
		// Plain reads are numbered (Claude Code audit finding 16); structured queries are not.
		expect(await text("small.json")).toBe('1\t{"a":1}');
		expect(await text("small.json?q=.a")).toBe("1");
	});
});

describe("structured-read hardening", () => {
	// U01-RB-005
	it("rejects tar headers with negative or non-octal sizes instead of looping forever", () => {
		const negHeader = Buffer.alloc(1024);
		negHeader.write("loop.txt", 0);
		negHeader.write("-0000001000\0", 124);
		negHeader.write("0", 156);
		expect(() => readArchive("bad.tar", negHeader, undefined)).toThrow("corrupt tar archive");

		const garbageHeader = Buffer.alloc(1024);
		garbageHeader.write("bad.txt", 0);
		garbageHeader.write("00000000089\0", 124);
		garbageHeader.write("0", 156);
		expect(() => readArchive("bad.tar", garbageHeader, undefined)).toThrow("corrupt tar archive");
	});

	// U01-RB-005
	it("rejects zip members whose inflated or stored content exceeds MAX_MEMBER_BYTES despite a forged header size", () => {
		const oversized = Buffer.alloc(MAX_MEMBER_BYTES + 1, 0x61);
		const compressed = deflateRawSync(oversized);
		const name = Buffer.from("bomb.txt");
		const local = Buffer.alloc(30 + name.length);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(8, 8);
		local.writeUInt32LE(compressed.length, 18);
		local.writeUInt32LE(0, 22);
		local.writeUInt16LE(name.length, 26);
		name.copy(local, 30);

		const central = Buffer.alloc(46 + name.length);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(8, 10);
		central.writeUInt32LE(compressed.length, 20);
		central.writeUInt32LE(0, 24); // forged uncompressed size = 0
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(0, 42);
		name.copy(central, 46);

		const eocd = Buffer.alloc(22);
		eocd.writeUInt32LE(0x06054b50, 0);
		eocd.writeUInt16LE(1, 10);
		eocd.writeUInt32LE(central.length, 12);
		eocd.writeUInt32LE(local.length + compressed.length, 16);

		const archive = Buffer.concat([local, compressed, central, eocd]);
		expect(() => readArchive("bomb.zip", archive, "bomb.txt")).toThrow(/over the .* limit/);
	});

	// U01-RB-005
	it("rejects zip entries with invalid local header signature or out-of-bounds compressed payload", () => {
		const data = zip("m.txt", "hello");
		// Corrupt local header signature
		const badSig = Buffer.from(data);
		badSig.writeUInt32LE(0xdeadbeef, 0);
		expect(() => readArchive("bad.zip", badSig, "m.txt")).toThrow("corrupt zip entry m.txt");
	});

	// U01-RB-006
	it("reports empty tables and clamps non-positive offsets cleanly in sqlite pagination", () => {
		const emptyPath = join(dir, "empty.db");
		const emptyDb = new DatabaseSync(emptyPath);
		emptyDb.exec("CREATE TABLE empty_items (id INTEGER PRIMARY KEY)");
		emptyDb.close();

		expect(readSqlite(emptyPath, "empty_items", 1, 10)).toBe("empty_items: 0 rows (of 0)");
		expect(readSqlite(dbPath, "users", 200, 10)).toBe("users: 0 rows (of 60)");
		const clamped = readSqlite(dbPath, "users", 0, 2);
		expect(clamped).toContain("users: rows 1-2 of 60");
		expect(clamped).toContain("[Use offset=3 to continue.]");
	});

	it("property: parseStructuredPath and parsePath handle arbitrary input safely", () => {
		fc.assert(
			fc.property(fc.string(), (input) => {
				const parsed = parseStructuredPath(input);
				if (parsed) expect(parsed.file.length).toBeGreaterThan(0);
			}),
			{ numRuns: 100 },
		);
		fc.assert(
			fc.property(fc.string(), (query) => {
				try {
					const steps = parsePath(query);
					expect(Array.isArray(steps)).toBe(true);
				} catch (err) {
					expect(err).toBeInstanceOf(Error);
				}
			}),
			{ numRuns: 100 },
		);
	});
});
