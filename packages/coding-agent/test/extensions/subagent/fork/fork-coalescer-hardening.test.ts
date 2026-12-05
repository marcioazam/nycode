import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_COALESCE_DEBOUNCE_MS,
	NotificationCoalescer,
	resolveCoalesceDebounceMs,
} from "../../../../src/extensions/subagent/fork/coalescer.ts";
import { readForkSnapshot, writeForkSnapshot } from "../../../../src/extensions/subagent/fork/fork-snapshot.ts";

const createdDirs: string[] = [];
const savedTmpdir = process.env.TMPDIR;

function freshTmp(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

afterEach(() => {
	vi.useRealTimers();
	if (savedTmpdir === undefined) delete process.env.TMPDIR;
	else process.env.TMPDIR = savedTmpdir;
	for (const dir of createdDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("fork/fork-snapshot.ts hardening (U02-EXT35-002, U02-EXT35-003)", () => {
	it("rejects manifests whose sessionFileSnapshotPath escapes the snapshot directory or is a symlink", () => {
		const outer = freshTmp("nycode-fork-sec-");
		const secret = join(outer, "secret.jsonl");
		writeFileSync(secret, '{"secret":true}\n', "utf-8");

		const snapDir = freshTmp("nycode-fork-snap-");
		const escapeManifest = join(snapDir, "manifest-escape.json");
		writeFileSync(
			escapeManifest,
			JSON.stringify({
				version: 1,
				sessionFileSnapshotPath: secret,
				systemPrompt: "sys",
				activeTools: [],
			}),
			"utf-8",
		);
		expect(() => readForkSnapshot(escapeManifest)).toThrow(/escapes snapshot directory/);

		const relEscapeManifest = join(snapDir, "manifest-rel.json");
		writeFileSync(
			relEscapeManifest,
			JSON.stringify({
				version: 1,
				sessionFileSnapshotPath: "../outside.jsonl",
				systemPrompt: "sys",
				activeTools: [],
			}),
			"utf-8",
		);
		expect(() => readForkSnapshot(relEscapeManifest)).toThrow(/escapes snapshot directory/);

		const symlinkPath = join(snapDir, "session-link.jsonl");
		symlinkSync(secret, symlinkPath);
		const symlinkManifest = join(snapDir, "manifest-sym.json");
		writeFileSync(
			symlinkManifest,
			JSON.stringify({
				version: 1,
				sessionFileSnapshotPath: symlinkPath,
				systemPrompt: "sys",
				activeTools: [],
			}),
			"utf-8",
		);
		expect(() => readForkSnapshot(symlinkManifest)).toThrow(/must not be a symlink/);

		const emptyPathManifest = join(snapDir, "manifest-empty.json");
		writeFileSync(
			emptyPathManifest,
			JSON.stringify({
				version: 1,
				sessionFileSnapshotPath: "   ",
				systemPrompt: "sys",
				activeTools: [],
			}),
			"utf-8",
		);
		expect(() => readForkSnapshot(emptyPathManifest)).toThrow(/Invalid fork snapshot manifest/);
	});

	it("cleans up the ephemeral snapshot directory when writeForkSnapshot throws mid-write", () => {
		const sandboxTmp = freshTmp("nycode-fork-leak-");
		process.env.TMPDIR = sandboxTmp;

		expect(() =>
			writeForkSnapshot(
				{
					cwd: "/tmp/proj",
					getSystemPrompt: () => {
						throw new Error("prompt exploded");
					},
					sessionManager: {
						getHeader: () => null,
						getBranch: () => [],
					},
				},
				"tc-1",
			),
		).toThrow("prompt exploded");

		expect(existsSync(sandboxTmp)).toBe(true);
		expect(readdirSync(sandboxTmp)).toEqual([]);
	});
});

describe("fork/coalescer.ts hardening (U02-EXT35-012)", () => {
	it("flushes immediately when the final sibling finishes with immediate: true even with earlier buffered items", () => {
		vi.useFakeTimers();
		const batches: string[][] = [];
		const coalescer = new NotificationCoalescer({
			debounceMs: 500,
			maxWaitMs: 1500,
			onFlush: (items) => batches.push(items.map((item) => item.id)),
		});

		coalescer.enqueue({ id: "bg-1", agent: "a", state: "done", content: "one", triggerTurn: true });
		expect(batches).toEqual([]);
		coalescer.enqueue(
			{ id: "bg-2", agent: "b", state: "done", content: "two", triggerTurn: true },
			{ immediate: true },
		);
		expect(batches).toEqual([["bg-1", "bg-2"]]);
	});

	it("clamps NaN, negative, and overflowing timer values in NotificationCoalescer and resolveCoalesceDebounceMs", () => {
		vi.useFakeTimers();
		const batches: number[] = [];
		const coalescer = new NotificationCoalescer({
			debounceMs: Number.NaN,
			maxWaitMs: Number.POSITIVE_INFINITY,
			onFlush: (items) => batches.push(items.length),
		});

		coalescer.enqueue({ id: "bg-1", agent: "a", state: "done", content: "one", triggerTurn: true });
		vi.advanceTimersByTime(DEFAULT_COALESCE_DEBOUNCE_MS - 1);
		expect(batches).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(batches).toEqual([1]);

		expect(resolveCoalesceDebounceMs({ NYCODE_SUBAGENT_COALESCE_MS: "99999999999999" })).toBe(2_147_483_647);
	});

	it("property: resolveCoalesceDebounceMs always returns an integer within Node setTimeout bounds", () => {
		fc.assert(
			fc.property(fc.option(fc.string({ maxLength: 40 }), { nil: undefined }), (raw) => {
				const value = resolveCoalesceDebounceMs(raw === undefined ? {} : { NYCODE_SUBAGENT_COALESCE_MS: raw });
				expect(Number.isInteger(value)).toBe(true);
				expect(value).toBeGreaterThanOrEqual(0);
				expect(value).toBeLessThanOrEqual(2_147_483_647);
			}),
			{ numRuns: 50 },
		);
	});
});
