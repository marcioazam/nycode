// Base code compared with what the running bases read: rewrites with the same bytes ignored, directories moved
// away and back, reads held and serialized, the changed files named for a restart, and the marks as a JSON
// watchable (p3 step 0a, ERNDL-1315).

import type * as Fs from "node:fs";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { chmod, mkdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import type * as Path from "node:path";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../../../../../src/context/index.ts";
import { createPlugins, type PluginRoot } from "../../../../../src/node/plugins/index.ts";
import { type PluginsState, PluginWatcher } from "../../../../../src/node/plugins/sources/watcher.ts";
import { Batch } from "../../../../../src/state/internal.ts";
import { changesOf, delivered } from "../../../../support/observation.ts";
import { waitFor } from "../../../../waiting/wait-for.ts";
import { makePipe } from "../../../pipes.ts";
import { KINDS, settleFileEvents, tempRoot, writeFiles, writePlugin } from "../../support.ts";
import { hashOf, inotifyWatches, selfHolds, watched } from "./helpers.ts";
import type * as MockFs from "./mock-fs.ts";
import { deaf, hold, opens, reads } from "./mock-fs.ts";

vi.mock("node:path", async (importOriginal) => {
	const { pathMock } = await vi.importActual<typeof MockFs>("./mock-fs.ts");
	return pathMock(await importOriginal<typeof Path>());
});

vi.mock("node:fs", async (importOriginal) => {
	const { fsMock } = await vi.importActual<typeof MockFs>("./mock-fs.ts");
	return fsMock(await importOriginal<typeof Fs>());
});

vi.mock("node:fs/promises", async (importOriginal) => {
	const { fsPromisesMock } = await vi.importActual<typeof MockFs>("./mock-fs.ts");
	return fsPromisesMock(await importOriginal<typeof FsPromises>());
});

describe("base code compared with what the running bases read (p3 step 0a)", () => {
	/** A watcher of a base directory holding `files` (the server's own code, hashed at its start), and no roots. */
	async function based(files: Readonly<Record<string, string>>) {
		const base = await realpath(await tempRoot());
		await writeFiles(base, files);
		const watcher = new PluginWatcher(
			{ roots: [], base: [base], kinds: KINDS, failed: () => {}, compareFailed: () => {} },
			new Batch(() => {}, undefined),
		);
		await settleFileEvents();
		return { base, watcher };
	}

	/** Waits until the watcher's `base` mark names `files`. */
	async function baseIs(watcher: PluginWatcher, files: readonly string[]): Promise<void> {
		await waitFor(() => expect(watcher.value).toMatchObject({ base: files }));
		await settleFileEvents();
	}

	/** Lets the watch events and the comparisons of the last writes run. */
	async function settled(): Promise<void> {
		await new Promise((resolve) => setTimeout(resolve, 200));
	}

	it("ignores a rewrite with the same bytes; marks a change and clears at its revert", async () => {
		const { base, watcher } = await based({ "core.ts": "export const a = 1;\n" });
		await writeFile(join(base, "core.ts"), "export const a = 1;\n");
		await settled();
		expect(watcher.value).toMatchObject({ base: [] });
		await writeFile(join(base, "core.ts"), "export const a = 2;\n");
		await baseIs(watcher, [join(base, "core.ts")]);
		await writeFile(join(base, "core.ts"), "export const a = 1;\n");
		await baseIs(watcher, []);
		watcher.close();
	});

	it("takes the latest of a burst of writes: a change and its quick revert leave no mark", async () => {
		const { base, watcher } = await based({ "core.ts": "v1" });
		for (let round = 0; round < 20; round++) {
			await writeFile(join(base, "core.ts"), `v${round + 2}`);
			watcher.mark(join(base, "core.ts"));
		}
		await writeFile(join(base, "core.ts"), "v1");
		watcher.mark(join(base, "core.ts"));
		await settled();
		expect(watcher.value).toMatchObject({ base: [] });
		watcher.close();
	});

	it("ignores a swap file; marks a new source file and clears once it is removed", async () => {
		const { base, watcher } = await based({ "core.ts": "" });
		await writeFile(join(base, ".core.ts.swp"), "swap");
		await writeFile(join(base, "notes.md"), "notes");
		await settled();
		expect(watcher.value).toMatchObject({ base: [] });
		await writeFile(join(base, "extra.ts"), "export {};");
		await baseIs(watcher, [join(base, "extra.ts")]);
		await rm(join(base, "extra.ts"));
		await baseIs(watcher, []);
		watcher.close();
	});

	it("finds an edit made between a base build and its watch, with no later event", async () => {
		const { base, watcher } = await based({});
		const elsewhere = await realpath(await tempRoot());
		await writeFiles(elsewhere, { "entry.ts": "edited after the build" });
		watcher.recordBase(new Map([[join(elsewhere, "entry.ts"), hashOf("as built")]]));
		await baseIs(watcher, [join(elsewhere, "entry.ts")]);
		expect(base).not.toBe(elsewhere);
		watcher.close();
	});

	it("watches a base directory removed and recreated, and compares its files", async () => {
		const parent = await realpath(await tempRoot());
		const base = join(parent, "app");
		await writeFiles(base, { "core.ts": "v1", "sub/inner.ts": "inner" });
		const watcher = new PluginWatcher(
			{ roots: [], base: [base], kinds: KINDS, failed: () => {}, compareFailed: () => {} },
			new Batch(() => {}, undefined),
		);
		await settleFileEvents();
		await rename(base, join(parent, "moved"));
		await baseIs(watcher, [join(base, "core.ts"), join(base, "sub", "inner.ts")]);
		await rename(join(parent, "moved"), base);
		await baseIs(watcher, []);
		// Watched again: an edit after it came back is seen, in a subdirectory too.
		await writeFile(join(base, "sub", "inner.ts"), "edited");
		await baseIs(watcher, [join(base, "sub", "inner.ts")]);
		await writeFile(join(base, "sub", "inner.ts"), "inner");
		await baseIs(watcher, []);
		// A subdirectory removed and made again with its file.
		await rm(join(base, "sub"), { recursive: true });
		await baseIs(watcher, [join(base, "sub", "inner.ts")]);
		await mkdir(join(base, "sub"));
		await writeFile(join(base, "sub", "inner.ts"), "inner");
		await baseIs(watcher, []);
		watcher.close();
	});

	it("follows an ancestor of a recorded file moved away and its subtree made again: edit, revert", async () => {
		const { watcher } = await based({});
		const root = await realpath(await tempRoot());
		const file = join(root, "parent", "child", "entry.ts");
		await writeFiles(join(root, "parent", "child"), { "entry.ts": "v1" });
		watcher.recordBase(new Map([[file, hashOf("v1")]]));
		await settled();
		expect(watcher.value).toMatchObject({ base: [] });
		await rename(join(root, "parent"), join(root, "moved"));
		await baseIs(watcher, [file]);
		await writeFiles(join(root, "parent", "child"), { "entry.ts": "v2" });
		await settled();
		expect(watcher.value).toMatchObject({ base: [file] });
		await writeFile(file, "v1");
		await baseIs(watcher, []);
		await writeFile(file, "v3");
		await baseIs(watcher, [file]);
		await writeFile(file, "v1");
		await baseIs(watcher, []);
		watcher.close();
	});

	it("renews the watch of an ancestor removed and made again while the recorded directory is missing", async () => {
		const { watcher } = await based({});
		const root = await realpath(await tempRoot());
		await mkdir(join(root, "a"));
		const file = join(root, "a", "b", "x.ts");
		watcher.recordBase(new Map([[file, hashOf("as built")]]));
		await baseIs(watcher, [file]);
		rmSync(join(root, "a"), { recursive: true });
		mkdirSync(join(root, "a"));
		await settled();
		await writeFiles(join(root, "a", "b"), { "x.ts": "as built" });
		await baseIs(watcher, []);
		await writeFile(file, "edited");
		await baseIs(watcher, [file]);
		watcher.close();
	});

	it.skipIf(process.platform !== "linux")(
		"reads one path in order: a second comparison waits for the first, held at its open, and decides",
		async () => {
			const { watcher } = await based({});
			const root = await realpath(await tempRoot());
			const file = join(root, "held.ts");
			await writeFile(file, "other bytes");
			const [first, second] = hold(file, 2);
			// The first comparison is held at its read; a second one is queued behind it, not reading beside it.
			void watcher.recordBase(new Map([[file, hashOf("as built")]]));
			watcher.mark(file);
			await waitFor(() => expect(opens(file)).toBe(1));
			await settled();
			expect(opens(file)).toBe(1);
			// The first read gets other bytes: marked.
			first!();
			await baseIs(watcher, [file]);
			// Only now does the second read open the file, and it decides: the recorded bytes.
			await waitFor(() => expect(opens(file)).toBe(2));
			await writeFile(file, "as built");
			second!();
			await baseIs(watcher, []);
			watcher.close();
		},
	);

	it.skipIf(process.platform !== "linux")(
		"renews nothing for a burst of attribute changes on an ancestor, and renews at its rename",
		async () => {
			const { watcher } = await based({});
			const root = await realpath(await tempRoot());
			await mkdir(join(root, "ancestor", "dir"), { recursive: true });
			const file = join(root, "ancestor", "dir", "held.ts");
			await writeFile(file, "as built");
			await watcher.recordBase(new Map([[file, hashOf("as built")]]));
			await settled();
			expect(watcher.value).toMatchObject({ base: [] });
			const before = opens(file);
			for (let round = 0; round < 20; round++) {
				await chmod(join(root, "ancestor"), round % 2 === 0 ? 0o700 : 0o755);
				await chmod(join(root, "ancestor", "dir"), round % 2 === 0 ? 0o700 : 0o755);
			}
			await settled();
			// A renewal would compare the file again.
			expect(opens(file)).toBe(before);
			await rename(join(root, "ancestor"), join(root, "moved"));
			await baseIs(watcher, [file]);
			await rename(join(root, "moved"), join(root, "ancestor"));
			await baseIs(watcher, []);
			watcher.close();
		},
	);

	it("keeps a file two bases read with different bytes marked whatever it holds", async () => {
		const { watcher } = await based({});
		const elsewhere = await realpath(await tempRoot());
		const file = join(elsewhere, "shared.ts");
		await writeFiles(elsewhere, { "shared.ts": "first" });
		watcher.recordBase(new Map([[file, hashOf("first")]]));
		watcher.recordBase(new Map([[file, hashOf("second")]]));
		await baseIs(watcher, [file]);
		await writeFile(file, "second");
		await settled();
		expect(watcher.value).toMatchObject({ base: [file] });
		watcher.close();
	});
});

describe('base changes named for a restart (decision "A base change answers restart needed")', () => {
	/** A watcher of the base directory `base` (none: no base directory) and the roots `roots`. */
	function bare(roots: readonly PluginRoot[] = [], base: readonly string[] = []): PluginWatcher {
		return new PluginWatcher(
			{ roots, base, kinds: KINDS, failed: () => {}, compareFailed: () => {} },
			new Batch(() => {}, undefined),
		);
	}

	it("names the files that differ, after the comparisons under way; clears at the revert", async () => {
		const dir = await realpath(await tempRoot());
		await writeFiles(dir, { "main.ts": "v1", "dep.ts": "d1" });
		const watcher = bare();
		await watcher.recordBase(
			new Map([
				[join(dir, "main.ts"), hashOf("v1")],
				[join(dir, "dep.ts"), hashOf("d1")],
			]),
		);
		expect(await watcher.changedBase(context)).toEqual([]);
		await writeFile(join(dir, "dep.ts"), "d2");
		// Asked right after the save: the comparison its event starts (or `mark`'s) is waited for, also by the answer of
		// an apply whose own sweep came first.
		watcher.mark(join(dir, "dep.ts"));
		expect(await watcher.changedBaseNow()).toEqual([join(dir, "dep.ts")]);
		expect(await watcher.changedBase(context)).toEqual([join(dir, "dep.ts")]);
		expect(watcher.value).toMatchObject({ base: [join(dir, "dep.ts")] });
		await writeFile(join(dir, "dep.ts"), "d1");
		watcher.mark(join(dir, "dep.ts"));
		expect(await watcher.changedBaseNow()).toEqual([]);
		expect(await watcher.changedBase(context)).toEqual([]);
		watcher.close();
	});

	it.skipIf(process.platform !== "linux")(
		"waits for a comparison held on a read, and ends at its context's abort; rejects an aborted caller at once",
		async () => {
			const dir = await realpath(await tempRoot());
			const file = join(dir, "main.ts");
			await writeFiles(dir, { "main.ts": "v1" });
			const watcher = bare();
			await watcher.recordBase(new Map([[file, hashOf("v1")]]));
			const [read] = hold(file, 1);
			await writeFile(file, "v2");
			watcher.mark(file);
			await waitFor(() => expect(reads.waiting.get(file)).toEqual([]));
			const controller = new AbortController();
			const aborted = watcher.changedBase(withAbortSignal(controller.signal, context));
			controller.abort(new Error("cancel Apply"));
			await expect(aborted).rejects.toThrow("cancel Apply");
			// An already aborted caller, on the way without a comparison to wait for too (Astra, round 2, must 4).
			await expect(bare().changedBase(withAbortSignal(controller.signal, context))).rejects.toThrow("cancel Apply");
			const waiting = watcher.changedBase(context);
			read!();
			expect(await waiting).toEqual([file]);
			watcher.close();
		},
	);

	it("ends a wait for a comparison under way at the close, answering what it knows (Astra, round 2, must 3)", async () => {
		const dir = await realpath(await tempRoot());
		const file = join(dir, "main.ts");
		await writeFiles(dir, { "main.ts": "v1" });
		const watcher = bare();
		await watcher.recordBase(new Map([[file, hashOf("v1")]]));
		const [read] = hold(file, 1);
		watcher.mark(file);
		await waitFor(() => expect(reads.waiting.get(file)).toEqual([]));
		await writeFile(file, "v2");
		const answer = watcher.changedBaseNow();
		watcher.close();
		expect(await answer).toEqual([]);
		// What the comparison reads after the close is dropped.
		read!();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(watcher.value).toMatchObject({ base: [] });
	});

	it.skipIf(process.platform !== "linux")(
		"reads a pipe put where a base file was without waiting for a writer: it differs, no read held (Astra, round 2, must 3)",
		async () => {
			const dir = await realpath(await tempRoot());
			const file = join(dir, "main.ts");
			await writeFiles(dir, { "main.ts": "v1" });
			const watcher = bare();
			await watcher.recordBase(new Map([[file, hashOf("v1")]]));
			makePipe(join(dir, "main.pipe"));
			await rename(join(dir, "main.pipe"), file);
			expect(await watcher.changedBase(context)).toEqual([file]);
			expect(selfHolds(file)).toBe(false);
			watcher.close();
		},
	);

	it("names a source file new in a base directory, also once a later base's record names it (Astra 7, round 1)", async () => {
		const dir = await realpath(await tempRoot());
		const watcher = bare([], [dir]);
		await settleFileEvents();
		const file = join(dir, "new.ts");
		await writeFile(file, "hi");
		await waitFor(() => expect(watcher.value).toMatchObject({ base: [file] }));
		await watcher.recordBase(new Map([[file, hashOf("hi")]]));
		expect(watcher.value).toMatchObject({ base: [file] });
		expect(await watcher.changedBase(context)).toEqual([file]);
		watcher.close();
	});

	it("marks both for a file a base read and a plugin owns: the plugin is dirty, the file named", async () => {
		const { root, watcher } = await watched();
		const file = join(root, "a", "own.ts");
		await watcher.recordBase(new Map([[file, hashOf("")]]));
		await writeFile(file, "export const own = 1;");
		watcher.mark(file);
		expect(watcher.value).toMatchObject({ dirty: ["@test/a"] });
		expect(await watcher.changedBase(context)).toEqual([file]);
		watcher.close();
	});

	it.skipIf(process.platform !== "linux")(
		"never watches a root marked installed (an app's shipped plugins, D210); another root is watched",
		async () => {
			const installed = join(await realpath(await tempRoot()), "shipped", "plugins");
			await writePlugin(installed, "a", "@test/a", { "worker.ts": "" });
			const before = inotifyWatches();
			const watcher = bare([{ path: installed, installed: true }]);
			expect(inotifyWatches()).toBe(before);
			watcher.close();
			const own = await realpath(await tempRoot());
			await writePlugin(own, "a", "@test/a", { "worker.ts": "" });
			const watching = bare([own]);
			expect(inotifyWatches()).toBeGreaterThan(before);
			watching.close();
		},
	);

	it("an installed root's plugin linked from outside is built, its target never watched (Astra 8, round 1)", async () => {
		const dir = await realpath(await tempRoot());
		const root = join(dir, "shipped", "plugins");
		await mkdir(root, { recursive: true });
		const external = await writePlugin(dir, "dev-note", "@test/note", { "web.ts": "export default {};" });
		await symlink(external, join(root, "note"), "dir");
		const plugins = createPlugins(
			{
				roots: [{ path: root, installed: true }],
				kinds: { web: { platform: "browser", hostPackages: [] } },
				onError: () => {},
			},
			context,
		);
		try {
			expect((await plugins.scripts("web", context))[0]?.built.kind).toBe("script");
			await writeFile(join(external, "web.ts"), "export default { v: 2 };");
			await new Promise((resolve) => setTimeout(resolve, 250));
			expect(plugins.state.value).toMatchObject({ dirty: [], set: false });
		} finally {
			plugins.close();
		}
	});
});

describe("the marks name the changed base files, kept from comparisons (ERNDL-1315)", () => {
	/** A watcher of the base paths `base` (files or directories) and no roots, whose `fs.watch` delivers nothing. */
	function unwatched(base: readonly string[] = []): PluginWatcher {
		return new PluginWatcher(
			{ roots: [], base, kinds: KINDS, failed: () => {}, compareFailed: () => {} },
			new Batch(() => {}, undefined),
		);
	}

	/** The marks as `PluginsState` (the watcher is a JSON source; `Plugins.state` gives it this type the same way). */
	const marks = (watcher: PluginWatcher) => watcher.value as unknown as PluginsState;

	it("names an edited base file and publishes it to a watch; a second one joins it, in order", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const [second, first] = [join(dir, "a.ts"), join(dir, "b.ts")];
			await writeFiles(dir, { "a.ts": "a1", "b.ts": "b1" });
			const watcher = unwatched();
			try {
				await watcher.recordBase(
					new Map([
						[first, hashOf("b1")],
						[second, hashOf("a1")],
					]),
				);
				const changes = changesOf(await watcher.watch(context));
				expect(marks(watcher).base).toEqual([]);
				// Each save's event (`mark`) starts its comparison; the list is what the comparisons found.
				await writeFile(first, "b2");
				watcher.mark(first);
				await watcher.changedBaseNow();
				await delivered();
				expect(changes.at(-1)).toMatchObject({ kind: "value", value: { base: [first] } });
				await writeFile(second, "a2");
				watcher.mark(second);
				await watcher.changedBaseNow();
				await delivered();
				expect(changes.at(-1)).toMatchObject({ kind: "value", value: { base: [second, first] } });
			} finally {
				watcher.close();
			}
		});
	});

	it("names a file once that is new in a base directory and differs from a record; a reason gained or lost keeps the list unpublished (round 1)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const file = join(dir, "new.ts");
			const watcher = unwatched([dir]);
			try {
				writeFileSync(file, "v1");
				watcher.mark(file);
				expect(await watcher.changedBaseNow()).toEqual([file]);
				const before = marks(watcher).base;
				const changes = changesOf(await watcher.watch(context));
				// A page base read other bytes of it: it is new and it differs (Astra's repro).
				await watcher.recordBase(new Map([[file, hashOf("v0")]]));
				expect(marks(watcher).base).toBe(before);
				expect(await watcher.changedBase(context)).toBe(before);
				// Saved with the bytes the page read: no longer differing, still new.
				writeFileSync(file, "v0");
				watcher.mark(file);
				await watcher.changedBaseNow();
				// Saved again: differing again, still new (Opus's repro).
				writeFileSync(file, "v2");
				watcher.mark(file);
				await watcher.changedBaseNow();
				await delivered();
				expect({ sameArray: marks(watcher).base === before, calls: changes.length }).toEqual({
					sameArray: true,
					calls: 0,
				});
				expect(before).toEqual([file]);
				// Another file new there changes the list: built again, the first (in both sets) still named once.
				const other = join(dir, "other.ts");
				writeFileSync(other, "o1");
				watcher.mark(other);
				await watcher.changedBaseNow();
				await delivered();
				expect(changes).toHaveLength(1);
				expect(changes.at(-1)).toMatchObject({ kind: "value", value: { base: [file, other] } });
			} finally {
				watcher.close();
			}
		});
	});

	it("keeps a file reverted with no event named until the next sweep, which clears it and publishes the empty list", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const file = join(dir, "main.ts");
			await writeFiles(dir, { "main.ts": "v1" });
			const watcher = unwatched();
			try {
				await watcher.recordBase(new Map([[file, hashOf("v1")]]));
				await writeFile(file, "v2");
				watcher.mark(file);
				await watcher.changedBaseNow();
				const changes = changesOf(await watcher.watch(context));
				await writeFile(file, "v1");
				await new Promise((resolve) => setTimeout(resolve, 100));
				expect(marks(watcher).base).toEqual([file]);
				expect(changes).toEqual([]);
				expect(await watcher.changedBase(context)).toEqual([]);
				await delivered();
				expect(changes.at(-1)).toMatchObject({ kind: "value", value: { base: [] } });
			} finally {
				watcher.close();
			}
		});
	});

	it("reads nothing for a follower: the list stays as the comparisons left it until a sweep finds the edit", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const file = join(dir, "core.ts");
			await writeFiles(dir, { "core.ts": "v1" });
			const watcher = unwatched([dir]);
			try {
				// Every read of the file and listing of its directory, synchronous ones included.
				const counts = () => ({
					opens: opens(file),
					syncOpens: reads.syncOpens.get(file),
					lists: reads.lists.get(dir),
					syncLists: reads.syncLists.get(dir),
				});
				const before = counts();
				const changes = changesOf(await watcher.watch(context));
				await writeFile(file, "v2");
				for (let look = 0; look < 10; look++) expect(marks(watcher).base).toEqual([]);
				await new Promise((resolve) => setTimeout(resolve, 100));
				expect(counts()).toEqual(before);
				expect(changes).toEqual([]);
				// The sweep reads the file once, for its comparison, and lists its directory once; the follower gets what it
				// found. Its cost is stated, not counted after it: the publication can run before `changedBase` returns.
				expect(await watcher.changedBase(context)).toEqual([file]);
				const swept = { ...before, opens: before.opens + 1, lists: (before.lists ?? 0) + 1 };
				expect(counts()).toEqual(swept);
				await delivered();
				expect(changes.at(-1)).toMatchObject({ kind: "value", value: { base: [file] } });
				// The publication to the follower, and its reads of the marks, read nothing either (round 1).
				for (let look = 0; look < 10; look++) expect(marks(watcher).base).toEqual([file]);
				await new Promise((resolve) => setTimeout(resolve, 100));
				expect(counts()).toEqual(swept);
			} finally {
				watcher.close();
			}
		});
	});

	it("keeps the list's identity while only plugin marks change, and publishes nothing for a comparison that changes no file", async () => {
		await deaf(async () => {
			const { root, base, watcher } = await watched();
			const file = join(base, "core.ts");
			try {
				writeFileSync(file, "v1");
				watcher.mark(file);
				await watcher.changedBaseNow();
				const before = marks(watcher);
				expect(before.base).toEqual([file]);
				watcher.mark(join(root, "a", "own.ts"));
				const after = marks(watcher);
				expect(after).not.toBe(before);
				expect(after.dirty).toEqual(["@test/a"]);
				expect(after.base).toBe(before.base);
				// The answer is the same array.
				expect(await watcher.changedBase(context)).toBe(before.base);
				const changes = changesOf(await watcher.watch(context));
				// A save of the same bytes: its comparison finds what it knew.
				writeFileSync(file, "v1");
				watcher.mark(file);
				await watcher.changedBaseNow();
				await delivered();
				expect(changes).toEqual([]);
				expect(marks(watcher)).toBe(after);
			} finally {
				watcher.close();
			}
		});
	});
});
