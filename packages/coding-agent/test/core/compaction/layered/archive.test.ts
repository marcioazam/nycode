import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type ArchiveRecord,
	materializeBlock,
	readArchive,
	recordArchive,
	searchArchive,
} from "../../../../src/core/compaction/layered/archive.ts";

type WriteSyncHook = (
	realWriteSync: typeof fs.writeSync,
	fd: number,
	buffer: NodeJS.ArrayBufferView,
	offset?: number | null,
	length?: number | null,
	position?: number | null,
) => number;

const writeSyncOverride = vi.hoisted((): { current: WriteSyncHook | undefined } => ({ current: undefined }));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof fs>();
	const writeSync = (
		fd: number,
		data: NodeJS.ArrayBufferView | string,
		offsetOrPosition?: number | null,
		lengthOrEncoding?: number | BufferEncoding | null,
		position?: number | null,
	): number => {
		if (typeof data === "string") {
			const enc = typeof lengthOrEncoding === "string" ? lengthOrEncoding : null;
			return actual.writeSync(fd, data, offsetOrPosition ?? null, enc);
		}
		const length = typeof lengthOrEncoding === "number" ? lengthOrEncoding : null;
		if (writeSyncOverride.current) {
			return writeSyncOverride.current(
				actual.writeSync,
				fd,
				data,
				offsetOrPosition ?? null,
				length,
				position ?? null,
			);
		}
		return actual.writeSync(fd, data, offsetOrPosition ?? null, length, position ?? null);
	};
	return { ...actual, writeSync };
});

const dirs: string[] = [];
afterEach(() => {
	writeSyncOverride.current = undefined;
	vi.restoreAllMocks();
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

describe("compaction archive security and durability", () => {
	it("rejects path-traversal foldId in readArchive and materializeBlock (U01-CMP-001)", () => {
		const dir = makeTempDir("archive-traversal-");
		const archiveFile = path.join(dir, "session.archive.ndjson");
		const messages = [{ role: "user" as const, text: "hello" }];
		const sha256 = createHash("sha256").update(JSON.stringify(messages)).digest("hex");
		const malicious: ArchiveRecord = {
			foldId: "../../escaped",
			at: 1,
			tokensBefore: 10,
			sha256,
			messages,
		};
		fs.writeFileSync(archiveFile, `${JSON.stringify(malicious)}\n`, "utf8");

		expect(readArchive(archiveFile)).toEqual([]);

		const outDir = path.join(dir, "blocks");
		expect(() => materializeBlock(malicious, outDir)).toThrow(/foldId/i);
		expect(fs.existsSync(path.join(dir, "escaped.md"))).toBe(false);
	});

	it("refuses to follow symlinks in materializeBlock (U01-CMP-001)", () => {
		const dir = makeTempDir("archive-symlink-");
		const outDir = path.join(dir, "blocks");
		fs.mkdirSync(outDir, { recursive: true });
		const victim = path.join(dir, "victim.txt");
		fs.writeFileSync(victim, "untouched", "utf8");
		fs.symlinkSync(victim, path.join(outDir, "b1-abc123.md"));

		const record: ArchiveRecord = {
			foldId: "b1-abc123",
			at: 1,
			tokensBefore: 10,
			sha256: "unused",
			messages: [{ role: "user", text: "payload" }],
		};

		expect(() => materializeBlock(record, outDir)).toThrow();
		expect(fs.readFileSync(victim, "utf8")).toBe("untouched");
	});

	it("loops on short writeSync and reports unknown when writeSync makes no progress (U01-CMP-002)", () => {
		const dir = makeTempDir("archive-short-write-");
		const archiveFile = path.join(dir, "session.archive.ndjson");

		let calls = 0;
		writeSyncOverride.current = (realWriteSync, fd, data, offset, length, position) => {
			calls++;
			if (data instanceof Uint8Array && calls === 1) {
				const start = offset ?? 0;
				const sliceLen = Math.min(8, data.byteLength - start);
				return realWriteSync(fd, data, start, sliceLen);
			}
			return realWriteSync(fd, data, offset, length, position);
		};

		const confirmed = recordArchive(
			archiveFile,
			[{ role: "user", content: [{ type: "text", text: "short write test" }], timestamp: 1 }],
			100,
			1,
		);
		expect(confirmed.kind).toBe("confirmed");
		expect(calls).toBeGreaterThanOrEqual(2);
		expect(readArchive(archiveFile)).toHaveLength(1);

		writeSyncOverride.current = () => 0;
		const stalled = recordArchive(
			archiveFile,
			[{ role: "user", content: [{ type: "text", text: "stalled write" }], timestamp: 2 }],
			100,
			2,
		);
		expect(stalled.kind).toBe("unknown");
	});

	it("does not split UTF-16 surrogate pairs in searchArchive snippets (U01-CMP-009)", () => {
		const prefix = `😀${"b".repeat(119)}`;
		const suffix = `${"c".repeat(273)}😀${"d".repeat(20)}`;
		const record: ArchiveRecord = {
			foldId: "b1-emoji",
			at: 1,
			tokensBefore: 100,
			sha256: "unused",
			messages: [{ role: "user", text: `${prefix}needle${suffix}` }],
		};

		const [hit] = searchArchive([record], "needle");
		expect(hit).toBeDefined();
		if (!hit) return;
		expect(hit.snippet.isWellFormed()).toBe(true);
	});
});
