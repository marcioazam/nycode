// Remote bodies, upload cost, bounded memory, host pieces, directory remote and FlushScheduler.

import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ChordStore, Store } from "../../../src/store/store.ts";
import {
	decodeBatch,
	encodeBatch,
	FileSyncStateStore,
	FlushScheduler,
	HistoryUnavailableError,
	LOG_START,
	pullSession,
	remoteHead,
	type SyncFileSystem,
	uploadSession,
} from "../../../src/sync/index.ts";
import { nodeFiles } from "../node-files.ts";
import {
	commitAll,
	context,
	countingFiles,
	device,
	directories,
	entry,
	MemoryState,
	type Rows,
	reads,
	recordingFiles,
	remote,
	SESSION,
	seedBatches,
	sessionStore,
	slot,
	tracked,
} from "./sync-test-support.ts";

describe("remote bodies", () => {
	it("closes a body's file at its end, and on return() also before the first read", async () => {
		const { files, readers } = countingFiles();
		const store = await remote(files);
		const source = tracked(await sessionStore());
		await commitAll(source, seedBatches().slice(0, 2));
		await uploadSession({ sessionId: SESSION, device: "laptop", source, store, state: new MemoryState(), context });

		const read = (await store.getBatch(SESSION, LOG_START, context))!;
		let commits = 0;
		for await (const _ of decodeBatch(read)) commits++;
		expect(commits).toBeGreaterThan(0);
		expect(readers).toEqual({ opened: 1, closed: 1 });

		const unread = (await store.getBatch(SESSION, LOG_START, context))!;
		expect(readers).toEqual({ opened: 2, closed: 1 });
		await unread[Symbol.asyncIterator]().return!();
		await unread[Symbol.asyncIterator]().return!();
		expect(readers).toEqual({ opened: 2, closed: 2 });
		expect(await unread[Symbol.asyncIterator]().next()).toEqual({ done: true, value: undefined });
	});

	it("closes a body a pull read and then refused", async () => {
		const { files, readers } = countingFiles();
		const store = await remote(files);
		const laptop = device("laptop", store);
		await laptop.commit(seedBatches().slice(0, 2));
		await laptop.upload();
		const replica = device("replica", store);
		await replica.pull();
		// An archive slot after the replica's head: a full state, which does not apply on top of its store.
		const head = remoteHead(await store.list(SESSION, context));
		await store.putBatch(SESSION, head, head + 1, "laptop", encodeBatch([]), context, { archive: true });

		await expect(replica.pull()).rejects.toThrow(HistoryUnavailableError);
		expect(readers.opened).toBeGreaterThan(1);
		expect(readers.closed).toBe(readers.opened);
	});
});

// Each test moves megabytes through gzip and SQLite: about 2 s on a CI runner, over 5 s when the suite loads it.
describe("upload cost", () => {
	/** Counts the reads of `store`'s outbox from now on. */
	function countReads(store: Store): { count: number } {
		const reads = { count: 0 };
		const outbox = store.outbox!;
		const read = outbox.read.bind(outbox);
		outbox.read = (after, limit, ctx) => {
			reads.count++;
			return read(after, limit, ctx);
		};
		return reads;
	}

	it("reads a small batch once and encodes each commit once, also over several pages", async () => {
		// Reviewers (Opus, Fable, 2026-11-27): each commit was stringified up to five times and the outbox read twice.
		const small = device("laptop", await remote());
		await small.commit(seedBatches().slice(0, 5));
		const reads = countReads(await small.store());
		await small.upload();
		// The batch's read (its lines in hand, no second read for the body), the fingerprint's, the one finding nothing left.
		expect(reads.count).toBe(3);

		const many = device("laptop", await remote());
		const commits = 250;
		await many.commit(Array.from({ length: commits }, (_, i) => entry(i)));
		const stringify = vi.spyOn(JSON, "stringify");
		try {
			await many.upload();
			// Each commit encoded once (the range's read is the body's), plus the slot and head files and the
			// fingerprint's line. Reading the range again for the body held each batch twice (apps/p3/bench/backup.ts).
			expect(stringify.mock.calls.length).toBeLessThanOrEqual(commits + 10);
		} finally {
			stringify.mockRestore();
		}
	});

	it("reads at most ten large commits before it knows their size", async () => {
		// A first read of 100 commits of 256 KiB held about 200 MiB for a moment (apps/p3/bench/backup.ts).
		const big = device("laptop", await remote());
		await big.commit(Array.from({ length: 40 }, (_, n) => [{ id: `big${n}`, n, pad: "x".repeat(256 * 1024) }]));
		const store = await big.store();
		const outbox = store.outbox!;
		const read = outbox.read.bind(outbox);
		const limits: number[] = [];
		outbox.read = (after, limit, ctx) => {
			limits.push(limit);
			return read(after, limit, ctx);
		};
		expect(await big.upload()).toEqual({ type: "uploaded", head: store.lastSeq });
		expect(Math.max(...limits)).toBeLessThanOrEqual(10);
	});
});

describe("bounded memory", { timeout: 30_000 }, () => {
	/** Rows of `size` characters each, one per commit: about `count * size` bytes of history. */
	function bigBatches(count: number, size: number): Rows[] {
		return Array.from({ length: count }, (_, index) => [{ id: `big${index}`, n: index, pad: "x".repeat(size) }]);
	}

	it("ends a batch at BATCH_BYTES, so a large history uploads in several slots", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		// 24 commits of ~1 MB: about three batches of BATCH_BYTES (8 MB).
		await laptop.commit(bigBatches(24, 1024 * 1024));
		expect(await laptop.upload()).toEqual({ type: "uploaded", head: (await laptop.store()).lastSeq });
		const slots = (await store.list(SESSION, context)).batches;
		expect(slots.length).toBeGreaterThanOrEqual(3);
		for (const [index, slot] of slots.entries()) if (index > 0) expect(slot.after).toBe(slots[index - 1]!.to);
		const replica = device("replica", store);
		await replica.pull();
		expect(await reads(await replica.store())).toEqual(await reads(await laptop.store()));
	});

	it("applies a large batch in chunks of APPLY_BYTES, and a pull stopped between them resumes", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		// 6 commits of ~1 MB in one batch: about two apply chunks of APPLY_BYTES (4 MB).
		await laptop.commit(bigBatches(6, 1024 * 1024));
		await laptop.upload();
		expect((await store.list(SESSION, context)).batches).toHaveLength(1);
		const viewer = device("viewer", store);
		const local = tracked(await sessionStore());
		const chord = local as ChordStore;
		let applied = 0;
		const apply = chord.replay.bind(chord);
		chord.replay = ((...args: Parameters<ChordStore["replay"]>) => {
			if (++applied === 2) return Promise.reject(new Error("power cut"));
			return apply(...args);
		}) as ChordStore["replay"];
		const pull = () =>
			pullSession({
				sessionId: SESSION,
				store,
				local: { kind: "store", store: local },
				state: viewer.state,
				context,
			});
		await expect(pull()).rejects.toThrow("power cut");
		const midway = local.lastSeq;
		expect(midway).toBeGreaterThan(0);
		expect(midway).toBeLessThan((await laptop.store()).lastSeq);
		await pull();
		// The first chunk was applied, the second refused, then the resumed pull applied the rest in more chunks.
		expect(applied).toBeGreaterThanOrEqual(3);
		expect(await reads(local)).toEqual(await reads(await laptop.store()));
	});
});

describe("host pieces", () => {
	it("lists sessions and keeps the last metadata written", async () => {
		const store = await remote();
		expect(await store.sessions(undefined, context)).toEqual({ sessions: [], cursor: "", more: false });
		const laptop = device("laptop", store);
		await laptop.commit([entry(1)], "s2");
		await laptop.upload("s2");
		await store.putMeta("s1", { title: "first" }, context);
		await store.putMeta("s1", { title: "renamed", origin: "laptop" }, context);
		expect((await store.sessions(undefined, context)).sessions).toEqual([
			{ id: "s1", head: LOG_START, meta: { title: "renamed", origin: "laptop" } },
			{ id: "s2", head: (await laptop.store("s2")).lastSeq, meta: undefined },
		]);
		expect(await store.getMeta("s1", context)).toEqual({ title: "renamed", origin: "laptop" });
		expect(await store.getMeta("s2", context)).toBeUndefined();
	});

	it("refuses session IDs that leave the root", async () => {
		const store = await remote();
		for (const id of ["..", "../x", "a/b", "", ".hidden"]) {
			await expect(store.list(id, context)).rejects.toThrow("Invalid session ID");
		}
	});

	it("keeps sync state in files", async () => {
		const directory = await mkdtemp(join(tmpdir(), "chord-sync-state-"));
		directories.push(directory);
		const state = new FileSyncStateStore(nodeFiles, join(directory, "sync"));
		expect(await state.get(SESSION, context)).toBeUndefined();
		await state.set(SESSION, { syncedHead: 3, syncedHash: "ab", pulling: 7 }, context);
		expect(await state.get(SESSION, context)).toEqual({ syncedHead: 3, syncedHash: "ab", pulling: 7 });
		await state.set(SESSION, {}, context);
		expect(await state.get(SESSION, context)).toEqual({});
		await state.delete(SESSION, context);
		expect(await state.get(SESSION, context)).toBeUndefined();
	});

	it("reads a state file it cannot read as lost; flushes a new one before renaming it into place, its directory after", async () => {
		const directory = await mkdtemp(join(tmpdir(), "chord-sync-state-"));
		directories.push(directory);
		const operations: string[] = [];
		const files: SyncFileSystem = {
			...nodeFiles,
			flushFile: (path, ctx) => {
				operations.push("flush");
				return nodeFiles.flushFile(path, ctx);
			},
			renameFile: (source, destination, ctx) => {
				operations.push("rename");
				return nodeFiles.renameFile(source, destination, ctx);
			},
			flushDir: (path, ctx) => {
				operations.push("flushDir");
				return nodeFiles.flushDir(path, ctx);
			},
		};
		const state = new FileSyncStateStore(files, directory);
		// Reviewers' reproduction (Opus, 2026-11-27): an empty file, as a power loss after the rename leaves one, made
		// every get throw, so every upload of the session failed for good.
		for (const torn of ["", '{"syncedHead":', "[]", '{"syncedHead":"3"}', '{"pulling":-1}', '{"syncedHash":3}']) {
			await writeFile(join(directory, `${SESSION}.json`), torn);
			expect(await state.get(SESSION, context)).toBeUndefined();
		}
		await state.set(SESSION, { syncedHead: 3 }, context);
		expect(operations).toEqual(["flush", "rename", "flushDir"]);
		expect(await state.get(SESSION, context)).toEqual({ syncedHead: 3 });
	});
});

describe("the directory remote", () => {
	/** A body of a few bytes: these tests look at slots, not at what they hold. */
	async function* bytes(): AsyncGenerator<Uint8Array> {
		yield new Uint8Array([1, 2, 3]);
	}

	it("creates a slot once when two uploads of a session race for it", async () => {
		const store = await remote();
		const [laptop, desktop] = await Promise.all([
			store.putBatch(SESSION, 0, 5, "laptop", bytes(), context),
			store.putBatch(SESSION, 0, 7, "desktop", bytes(), context),
		]);
		expect(laptop).toEqual({ type: "created" });
		expect(desktop).toEqual({ type: "exists", to: 5, device: "laptop" });
		expect((await store.list(SESSION, context)).batches).toEqual([slot(0, 5, "laptop")]);
	});

	it("finds the head from its file, also when the file is behind or missing", async () => {
		const store = await remote();
		await store.putBatch(SESSION, 0, 5, "laptop", bytes(), context);
		await store.putBatch(SESSION, 5, 9, "laptop", bytes(), context);
		expect(await store.putBatch(SESSION, 3, 12, "laptop", bytes(), context)).toEqual({ type: "not_head", head: 9 });
		const root = directories.at(-1)!;
		const head = join(root, SESSION, "head.json");
		// Written after each slot: where the history ends.
		expect(JSON.parse(await readFile(head, "utf8"))).toEqual({ head: 9 });
		// A crash between a slot and the head file: the file names the slot before.
		await writeFile(head, JSON.stringify({ head: 5 }));
		expect(await store.putBatch(SESSION, 3, 12, "laptop", bytes(), context)).toEqual({ type: "not_head", head: 9 });
		// A directory written before head files.
		await rm(head);
		expect((await store.sessions(undefined, context)).sessions.map((session) => session.head)).toEqual([9]);
		expect(await store.putBatch(SESSION, 9, 12, "laptop", bytes(), context)).toEqual({ type: "created" });
	});

	it("keeps the last of two descriptions written at once, whole", async () => {
		const store = await remote();
		// Reviewers' reproduction (Astra, Fable, 2026-11-27): both appended into one temporary file, one call failed and
		// meta.json held both objects glued together, which getMeta could not parse.
		await Promise.all([
			store.putMeta(SESSION, { title: "a".repeat(10) }, context),
			store.putMeta(SESSION, { title: "b".repeat(10) }, context),
		]);
		// Written one at a time, in call order: the last call's description wins.
		expect(await store.getMeta(SESSION, context)).toEqual({ title: "b".repeat(10) });
		expect((await store.sessions(undefined, context)).sessions.map((session) => session.id)).toEqual([SESSION]);
	});

	it("flushes every file before its rename and its directory after; makes a session's directories once", async () => {
		const operations: string[] = [];
		const store = await remote(recordingFiles(operations));
		const slot = (after: number) => String(after).padStart(16, "0");
		/** A file's flush, its rename, its directory's flush. */
		const written = (directory: string, name: string) => [
			`flushFile ${join(directory, `${name}.tmp`)}`,
			`rename ${join(directory, name)}`,
			`flushDir ${directory}`,
		];
		await store.putBatch(SESSION, 0, 5, "laptop", bytes(), context);
		expect(operations).toEqual([
			`createDir ${join(SESSION, "slots")}`,
			`createDir ${join(SESSION, "batches")}`,
			// The directories' names, then the session's: before anything is answered created.
			`flushDir ${SESSION}`,
			"flushDir .",
			...written(join(SESSION, "batches"), `${slot(0)}.batch`),
			...written(join(SESSION, "slots"), `${slot(0)}.json`),
			...written(SESSION, "head.json"),
		]);
		operations.length = 0;
		await store.putBatch(SESSION, 5, 9, "laptop", bytes(), context);
		expect(operations).toEqual([
			...written(join(SESSION, "batches"), `${slot(5)}.batch`),
			...written(join(SESSION, "slots"), `${slot(5)}.json`),
			...written(SESSION, "head.json"),
		]);
	});

	it("makes a session's directories again after a crash before their names were flushed", async () => {
		const operations: string[] = [];
		const recording = recordingFiles(operations);
		let crashed = false;
		const store = await remote({
			...recording,
			flushDir: (path, ctx) => {
				if (crashed) return recording.flushDir(path, ctx);
				crashed = true;
				return Promise.resolve({ ok: false, error: new Error("crashed") });
			},
		});
		await expect(store.putBatch(SESSION, 0, 5, "laptop", bytes(), context)).rejects.toThrow("crashed");
		// The directories exist, the head file does not: their names may not be on disk.
		operations.length = 0;
		expect(await store.putBatch(SESSION, 0, 5, "laptop", bytes(), context)).toEqual({ type: "created" });
		expect(operations.slice(0, 4)).toEqual([
			`createDir ${join(SESSION, "slots")}`,
			`createDir ${join(SESSION, "batches")}`,
			`flushDir ${SESSION}`,
			"flushDir .",
		]);
	});

	it("makes a session's snapshots directory at a snapshot, also in a session written without one", async () => {
		const operations: string[] = [];
		const store = await remote(recordingFiles(operations));
		await store.putBatch(SESSION, 0, 5, "laptop", bytes(), context);
		// A session whose directories were made before this one was made with them (2026-11-27 to this change).
		await rm(join(directories.at(-1)!, SESSION, "snapshots"), { recursive: true, force: true });
		operations.length = 0;
		await store.putSnapshot(SESSION, 5, bytes(), context);
		expect(operations).toEqual([
			`createDir ${join(SESSION, "snapshots")}`,
			`flushDir ${SESSION}`,
			`flushFile ${join(SESSION, "snapshots", `${"5".padStart(16, "0")}.batch.tmp`)}`,
			`rename ${join(SESSION, "snapshots", `${"5".padStart(16, "0")}.batch`)}`,
			`flushDir ${join(SESSION, "snapshots")}`,
		]);
		expect((await store.list(SESSION, context)).snapshots).toEqual([5]);
	});

	it("never makes its root or a session's directory: a write into a missing one fails", async () => {
		const store = await remote();
		const root = directories.at(-1)!;
		await store.putBatch(SESSION, 0, 5, "laptop", bytes(), context);
		// The root gone, as a drive unplugged: nothing is written below where it was mounted.
		await rm(root, { recursive: true, force: true });
		await expect(store.putBatch("session-2", 0, 5, "laptop", bytes(), context)).rejects.toMatchObject({
			code: "not_found",
		});
		await expect(store.putMeta("session-3", { title: "t" }, context)).rejects.toMatchObject({ code: "not_found" });
		await expect(store.putSnapshot(SESSION, 5, bytes(), context)).rejects.toMatchObject({ code: "not_found" });
		expect(existsSync(root)).toBe(false);
	});

	it("writes a description before the session's first slot", async () => {
		const operations: string[] = [];
		const store = await remote(recordingFiles(operations));
		await store.putMeta(SESSION, { title: "first" }, context);
		expect(await store.getMeta(SESSION, context)).toEqual({ title: "first" });
		expect(operations).toEqual([
			`createDir ${join(SESSION, "slots")}`,
			`createDir ${join(SESSION, "batches")}`,
			`flushDir ${SESSION}`,
			"flushDir .",
			`flushFile ${join(SESSION, "meta.json.tmp")}`,
			`rename ${join(SESSION, "meta.json")}`,
			`flushDir ${SESSION}`,
		]);
	});
});

describe("FlushScheduler", () => {
	function clock() {
		let now = 0;
		const timers: { at: number; callback: () => void; armed: boolean }[] = [];
		return {
			now: () => now,
			setTimer: (callback: () => void, delayMs: number) => {
				const timer = { at: now + delayMs, callback, armed: true };
				timers.push(timer);
				return () => {
					timer.armed = false;
				};
			},
			/** Fire due timers at their own times, letting each callback's promises settle before the next. */
			async advance(ms: number) {
				const end = now + ms;
				while (true) {
					const next = timers.filter((item) => item.armed && item.at <= end).sort((a, b) => a.at - b.at)[0];
					if (next === undefined) break;
					now = next.at;
					next.armed = false;
					next.callback();
					await new Promise((resolve) => setTimeout(resolve, 0));
				}
				now = end;
			},
		};
	}

	it("flushes some time after a commit, sooner after an urgent one, once per window", async () => {
		const time = clock();
		const flushes: number[] = [];
		const scheduler = new FlushScheduler({
			...time,
			flush: async () => void flushes.push(time.now()),
			onError: (error) => {
				throw error;
			},
		});
		scheduler.notify(false);
		scheduler.notify(false);
		await time.advance(4000);
		expect(flushes).toEqual([]);
		scheduler.notify(true);
		await time.advance(200);
		expect(flushes).toEqual([4200]);
		await time.advance(5000);
		expect(flushes).toEqual([4200]);
		await scheduler.close();
		expect(flushes).toEqual([4200, 9200]);
	});

	it("keeps the urgency of commits that arrived during a flush", async () => {
		const time = clock();
		let release: () => void = () => {};
		const flushes: number[] = [];
		const scheduler = new FlushScheduler({
			...time,
			flush: () => {
				flushes.push(time.now());
				return new Promise<void>((resolve) => {
					release = resolve;
				});
			},
			onError: (error) => {
				throw error;
			},
		});
		scheduler.notify(false);
		await time.advance(5000);
		scheduler.notify(false);
		scheduler.notify(true);
		release();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await time.advance(200);
		expect(flushes).toEqual([5000, 5200]);
	});

	it("retries a failed flush with backoff until it succeeds, without another commit", async () => {
		const time = clock();
		const attempts: number[] = [];
		const errors: unknown[] = [];
		const scheduler = new FlushScheduler({
			...time,
			flush: async () => {
				attempts.push(time.now());
				if (attempts.length < 3) throw new Error("offline");
			},
			onError: (error) => errors.push(error),
		});
		scheduler.notify(true);
		await time.advance(5000);
		expect(attempts).toEqual([200, 1200, 3200]);
		expect(errors).toHaveLength(2);
		await time.advance(60_000);
		expect(attempts).toHaveLength(3);
	});

	it("keeps backing off while commits keep coming, until a flush succeeds", async () => {
		const time = clock();
		const attempts: number[] = [];
		let online = false;
		const scheduler = new FlushScheduler({
			...time,
			flush: async () => {
				attempts.push(time.now());
				if (!online) throw new Error("offline");
			},
			onError: () => {},
		});
		// Reviewer's reproduction (Fable, 2026-11-27): an urgent commit every 100 ms made 300 attempts in a minute.
		for (let at = 0; at < 60_000; at += 100) {
			scheduler.notify(true);
			await time.advance(100);
		}
		// The first after 200 ms, then 1, 2, 4, 8 and 16 seconds after each failure (32 more would pass the minute).
		expect(attempts).toEqual([200, 1200, 3200, 7200, 15_200, 31_200]);
		online = true;
		await time.advance(60_000);
		// The retry succeeded; commits flush at their own delays again.
		const flushed = attempts.length;
		scheduler.notify(true);
		await time.advance(200);
		expect(attempts).toHaveLength(flushed + 1);
	});
});
