// The file system mocks of the watcher tests (watch, reads, listings and stats held, failed or counted) and the
// helpers acting on their state. A watcher's test file installs them with `vi.mock(...)` blocks whose factories load
// this module through `vi.importActual` (import order cannot be relied on: biome sorts this import last).

import { EventEmitter } from "node:events";
import type * as Fs from "node:fs";
import type * as FsPromises from "node:fs/promises";
import type * as Path from "node:path";

/** The path comparisons against directory `from` (`relative(from, …)`), counted while `from` is set (Astra, ERNDL-1305). */
export const comparisons = { from: "", count: 0 };

/**
 * Reads the watcher makes held at their open: each `open` of a path in `gates` waits for the next gate the test
 * releases (`hold`), so a test acts while a comparison's read is under way; `opens` counts the opens of each path; an
 * open or a listing (also a synchronous one) of a path in `unavailable` finds no descriptor (`EMFILE`, as when the
 * process is out of them elsewhere); `syncOpens` counts synchronous opens, `syncLists` synchronous listings, `lists`
 * the asynchronous listings of each path (a listing of a path `hold` holds waits too, at its start; one `holdAnswer`
 * holds, once it has its answer); a read of a path in `partial` gives at most 3 bytes at a time.
 */
export const reads = {
	gates: new Map<string, (() => void)[]>(),
	waiting: new Map<string, Promise<void>[]>(),
	opens: new Map<string, number>(),
	unavailable: new Set<string>(),
	syncOpens: new Map<string, number>(),
	syncLists: new Map<string, number>(),
	lists: new Map<string, number>(),
	partial: new Set<string>(),
	answered: new Map<string, Promise<void>[]>(),
};

/**
 * The file system as the sweep's tests need it: `deaf` makes `fs.watch` deliver nothing (a watch that works and never
 * reports, as when every event is lost); a stat or lstat of a path in `stats.gates` waits until the test releases it
 * (`statGate`); `stats.counts` counts the stats of each path.
 */
export const io = {
	deaf: false,
	gates: new Map<string, { readonly entered: () => void; readonly wait: Promise<void> }>(),
	counts: new Map<string, number>(),
};

/** The body of the `vi.mock("node:path")` factory: the real module whose `relative` counts the comparisons. */
export function pathMock(original: typeof Path) {
	return {
		...original,
		relative: (from: string, to: string) => {
			if (from === comparisons.from) comparisons.count++;
			return original.relative(from, to);
		},
	};
}

/** The body of the `vi.mock("node:fs")` factory: `watch` deaf on demand, synchronous opens and listings counted. */
export function fsMock(actual: typeof Fs): typeof Fs {
	// Cast: the deaf watch is a bare emitter, not a completed FSWatcher; a watch that only ever closes is enough.
	return {
		...actual,
		watch: (...args: Parameters<typeof Fs.watch>) =>
			io.deaf ? Object.assign(new EventEmitter(), { close() {} }) : actual.watch(...args),
		readdirSync: (...args: Parameters<typeof Fs.readdirSync>) => {
			const path = String(args[0]);
			reads.syncLists.set(path, (reads.syncLists.get(path) ?? 0) + 1);
			if (reads.unavailable.has(path))
				throw Object.assign(new Error("test: no descriptor to spare"), { code: "EMFILE" });
			return actual.readdirSync(...args);
		},
		openSync: (...args: Parameters<typeof Fs.openSync>) => {
			const path = String(args[0]);
			reads.syncOpens.set(path, (reads.syncOpens.get(path) ?? 0) + 1);
			return actual.openSync(...args);
		},
	} as typeof Fs;
}

/** The body of the `vi.mock("node:fs/promises")` factory: opens, listings and stats counted, held and failed. */
export function fsPromisesMock(actual: typeof FsPromises) {
	const looked = async (path: string) => {
		io.counts.set(path, (io.counts.get(path) ?? 0) + 1);
		const gate = io.gates.get(path);
		if (gate === undefined) return;
		gate.entered();
		await gate.wait;
	};
	return {
		...actual,
		open: async (path: string, ...rest: [number?]) => {
			reads.opens.set(path, (reads.opens.get(path) ?? 0) + 1);
			const queued = reads.waiting.get(path);
			const gate = queued?.shift();
			if (gate !== undefined) await gate;
			if (reads.unavailable.has(path))
				throw Object.assign(new Error("test: no descriptor to spare"), { code: "EMFILE" });
			const handle = await actual.open(path, ...rest);
			if (reads.partial.has(path)) {
				const read = handle.read.bind(handle) as (...args: unknown[]) => ReturnType<typeof handle.read>;
				// A read gives at most 3 bytes, whatever it asks for (as a read may: only 0 is the end).
				handle.read = ((buffer: Buffer, offset: number, length: number, position: null) =>
					read(buffer, offset, Math.min(length, 3), position)) as typeof handle.read;
			}
			return handle;
		},
		readdir: async (path: string, ...rest: [{ withFileTypes: true }]) => {
			reads.lists.set(path, (reads.lists.get(path) ?? 0) + 1);
			const gate = reads.waiting.get(path)?.shift();
			if (gate !== undefined) await gate;
			if (reads.unavailable.has(path))
				throw Object.assign(new Error("test: no descriptor to spare"), { code: "EMFILE" });
			const listed = await actual.readdir(path, ...rest);
			const after = reads.answered.get(path)?.shift();
			if (after !== undefined) await after;
			return listed;
		},
		stat: async (path: string, ...rest: [Parameters<typeof actual.stat>[1]?]) => {
			await looked(path);
			return actual.stat(path, ...rest);
		},
		lstat: async (path: string, ...rest: [Parameters<typeof actual.lstat>[1]?]) => {
			await looked(path);
			return actual.lstat(path, ...rest);
		},
	};
}

/** Holds the stats of `path` (a sweep's look) until `release`; `entered` resolves once one is held. */
export function statGate(path: string): { readonly entered: Promise<void>; release(): void } {
	const entered = Promise.withResolvers<void>();
	const released = Promise.withResolvers<void>();
	io.gates.set(path, { entered: entered.resolve, wait: released.promise });
	return {
		entered: entered.promise,
		release: () => {
			io.gates.delete(path);
			released.resolve();
		},
	};
}

/** Runs `test` with `fs.watch` delivering nothing: only the sweep sees changes. */
export async function deaf(test: () => Promise<void>): Promise<void> {
	io.deaf = true;
	try {
		await test();
	} finally {
		io.deaf = false;
	}
}

/** Holds the next `count` reads of `path` at their open; the returned functions release them in order. */
export function hold(path: string, count: number): (() => void)[] {
	const releases: (() => void)[] = [];
	const gates: Promise<void>[] = [];
	for (let index = 0; index < count; index++) {
		const gate = Promise.withResolvers<void>();
		gates.push(gate.promise);
		releases.push(gate.resolve);
	}
	reads.waiting.set(path, gates);
	return releases;
}

/** Holds the next listing of `path` once it has its answer; the returned function releases it. */
export function holdAnswer(path: string): () => void {
	const gate = Promise.withResolvers<void>();
	reads.answered.set(path, [gate.promise]);
	return gate.resolve;
}

/** How many reads of `path` the watcher opened. */
export function opens(path: string): number {
	return reads.opens.get(path) ?? 0;
}
