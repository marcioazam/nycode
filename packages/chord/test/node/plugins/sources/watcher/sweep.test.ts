// The sweep: every save before an apply counts, whatever events came (D136), and the sweep's file comparisons:
// readers with older bytes, aborted sweeps consuming nothing, queries and their endings at the close (D154).

import type * as Fs from "node:fs";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { chmod, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import type * as Path from "node:path";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../../../../../src/context/index.ts";
import { discoverPlugins } from "../../../../../src/node/plugins/index.ts";
import { contentHash } from "../../../../../src/node/plugins/scripts/base-inputs.ts";
import { PluginWatcher } from "../../../../../src/node/plugins/sources/watcher.ts";
import { Batch } from "../../../../../src/state/internal.ts";
import { waitFor } from "../../../../waiting/wait-for.ts";
import { makePipe } from "../../../pipes.ts";
import { KINDS, settleFileEvents, tempRoot, writeFiles, writePlugin } from "../../support.ts";
import { builtFrom, quiet } from "./helpers.ts";
import type * as MockFs from "./mock-fs.ts";
import { deaf, hold, io, opens, statGate } from "./mock-fs.ts";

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

describe("the sweep: every save before an apply counts, whatever events came (D136)", () => {
	/**
	 * A watcher of `roots` and the base directory `base` that cannot watch: a directory without access in the base
	 * directory makes the first watch fail (`watch_failed`), so only its sweeps see changes. Its failures, and `unlock`
	 * (the directory's access back, for the cleanup).
	 */
	async function blind(roots: readonly string[], base: string) {
		await mkdir(join(base, "locked"));
		await chmod(join(base, "locked"), 0o000);
		const failures: unknown[] = [];
		const watcher = new PluginWatcher(
			{ roots, base: [base], kinds: KINDS, failed: (error) => failures.push(error), compareFailed: () => {} },
			new Batch(() => {}, undefined),
		);
		return { watcher, failures, unlock: () => chmod(join(base, "locked"), 0o700) };
	}

	it("names a base file saved with no event-loop turn before the answer", async () => {
		const base = await realpath(await tempRoot());
		const file = join(base, "core.ts");
		await writeFiles(base, { "core.ts": "export const a = 1;\n" });
		const watcher = new PluginWatcher(
			{ roots: [], base: [base], kinds: KINDS, failed: () => {}, compareFailed: () => {} },
			new Batch(() => {}, undefined),
		);
		await settleFileEvents();
		writeFileSync(file, "export const a = 2;\n");
		expect(await watcher.changedBase(context)).toEqual([file]);
		watcher.close();
	});

	it.skipIf(process.getuid?.() === 0)(
		"with watching failed: a base edit, a source file new in a base directory, a plugin edit and a new facet file are all seen",
		async () => {
			const base = await realpath(await tempRoot());
			const root = await realpath(await tempRoot());
			await writeFiles(base, { "core.ts": "v1" });
			const plugin = await writePlugin(root, "a", "@test/a", { "server.ts": "export default 1;" });
			const { watcher, failures, unlock } = await blind([root], base);
			try {
				expect(failures).toHaveLength(1);
				watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
				await builtFrom(watcher, "@test/a", "server", [join(plugin, "server.ts")]);
				await watcher.sweep(context);
				expect(await watcher.changedBase(context)).toEqual([]);
				expect(watcher.value).toMatchObject({ dirty: [], set: false, base: [] });
				await writeFile(join(base, "core.ts"), "v2");
				await writeFile(join(base, "added.ts"), "export {};");
				await writeFile(join(plugin, "server.ts"), "export default 2;");
				await writeFile(join(plugin, "worker.ts"), "export default 3;");
				await writeFile(
					join(plugin, "package.json"),
					JSON.stringify({ name: "@test/a", type: "module", dependencies: { x: "1.0.0" } }),
				);
				await new Promise((resolve) => setTimeout(resolve, 200));
				// No event came: nothing marked until the sweep.
				expect(watcher.value).toMatchObject({ dirty: [], set: false, base: [] });
				await watcher.sweep(context);
				// The package.json edit is discovery's: every build discovers again (D191; plugins: "asks for an install for a
				// package.json edited with no event").
				expect(watcher.value).toMatchObject({ dirty: ["@test/a"], install: [], set: true });
				expect(await watcher.changedBase(context)).toEqual([join(base, "added.ts"), join(base, "core.ts")]);
				expect(watcher.value).toMatchObject({ base: [join(base, "added.ts"), join(base, "core.ts")] });
			} finally {
				watcher.close();
				await unlock();
			}
		},
	);

	it.skipIf(process.getuid?.() === 0)(
		"rebuilds nothing for a plugin file saved with the bytes its build read; other bytes are found at once",
		async () => {
			const root = await realpath(await tempRoot());
			const plugin = await writePlugin(root, "a", "@test/a", { "server.ts": "export default 1;" });
			// Blind: an event would mark the plugin whatever its bytes; this is the sweep's rule alone.
			const { watcher, unlock } = await blind([root], await realpath(await tempRoot()));
			watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
			await builtFrom(watcher, "@test/a", "server", [join(plugin, "server.ts")]);
			// Rewritten with the same bytes right after its build: its bytes are compared, not marked.
			writeFileSync(join(plugin, "server.ts"), "export default 1;");
			await watcher.sweep(context);
			expect(watcher.value).toMatchObject({ dirty: [] });
			// The same size, other bytes, right away: found by its bytes, whatever its timestamps say.
			writeFileSync(join(plugin, "server.ts"), "export default 2;");
			await watcher.sweep(context);
			expect(watcher.value).toMatchObject({ dirty: ["@test/a"] });
			watcher.close();
			await unlock();
		},
	);

	it("lets go of the fingerprints of paths no longer tracked: a forgotten facet's files, an unwatched tree's directories", async () => {
		const root = await realpath(await tempRoot());
		const linked = await realpath(await tempRoot());
		const files: Record<string, string> = { "server.ts": "export default 1;" };
		for (let index = 0; index < 50; index++) files[`part${index}.ts`] = `export const v = ${index};`;
		const plugin = await writePlugin(linked, "a", "@test/a", files);
		await mkdir(join(plugin, "nested", "deeper"), { recursive: true });
		await symlink(plugin, join(root, "a"), "dir");
		const watcher = new PluginWatcher(
			{ roots: [root], base: [], kinds: KINDS, failed: () => {}, compareFailed: () => {} },
			new Batch(() => {}, undefined),
		);
		const empty = watcher.tracked;
		watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
		await builtFrom(
			watcher,
			"@test/a",
			"server",
			Object.keys(files).map((name) => join(plugin, name)),
		);
		// The facet's 51 files, the linked tree's three directories.
		expect(watcher.tracked).toBe(empty + 51 + 3);
		await rm(join(root, "a"));
		watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
		expect(watcher.tracked).toBe(empty);
		watcher.close();
	});
});

describe("the sweep's own mechanics (D154, D172; ERNDL-1294 rounds 3 and 4)", () => {
	it("marks the reader whose bytes are older when another reader of the file was built from newer ones (Opus M2, Astra 2)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const a = await writePlugin(root, "a", "@test/a", { "server.ts": "export default 1;" });
			await writePlugin(root, "b", "@test/b", { "server.ts": "export default 1;" });
			const shared = join(a, "shared.ts");
			await writeFile(shared, "export const v = 1;");
			const { watcher } = quiet([root], []);
			try {
				watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
				await builtFrom(watcher, "@test/a", "server", [join(a, "server.ts"), shared]);
				await builtFrom(watcher, "@test/b", "server", [join(root, "b", "server.ts"), shared]);
				await watcher.sweep(context);
				watcher.applied(["@test/a", "@test/b"], watcher.snapshot(["@test/a", "@test/b"]));
				expect(watcher.value).toMatchObject({ dirty: [] });
				// Saved, then b alone rebuilt from the new bytes: a still runs the old ones.
				await writeFile(shared, "export const v = 2;");
				await builtFrom(watcher, "@test/b", "server", [join(root, "b", "server.ts"), shared]);
				await watcher.sweep(context);
				expect(watcher.value).toMatchObject({ dirty: expect.arrayContaining(["@test/a"]) });
			} finally {
				watcher.close();
			}
		});
	});

	it("marks nothing for a base file a plugin uses that is rewritten with the same bytes (Fable, round 3)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const base = await realpath(await tempRoot());
			const api = join(base, "api.ts");
			await writeFile(api, "export const v = 1;");
			await writePlugin(root, "a", "@test/a", { "server.ts": "export default 1;" });
			const { watcher } = quiet([root], [api]);
			try {
				watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
				await builtFrom(watcher, "@test/a", "server", [join(root, "a", "server.ts"), api]);
				await watcher.sweep(context);
				await writeFile(api, "export const v = 1;");
				await watcher.sweep(context);
				expect(watcher.value).toMatchObject({ dirty: [], base: [] });
			} finally {
				watcher.close();
			}
		});
	});

	it("an aborted sweep consumes nothing: a base edit is found next time (Opus M1, Astra 1)", async () => {
		await deaf(async () => {
			const base = await realpath(await tempRoot());
			const root = await realpath(await tempRoot());
			const file = join(base, "core.ts");
			await writeFiles(base, { "core.ts": "v1" });
			const { watcher } = quiet([root], [file]);
			try {
				await watcher.sweep(context);
				expect(await watcher.changedBaseNow()).toEqual([]);
				await writeFile(file, "v2");
				// The listing of the root is held; the caller leaves before anything is marked.
				const gate = statGate(root);
				const controller = new AbortController();
				const sweeping = watcher.sweep(withAbortSignal(controller.signal, context));
				await gate.entered;
				await new Promise((resolve) => setTimeout(resolve, 50));
				controller.abort(new Error("cancel Apply"));
				await expect(sweeping).rejects.toThrow("cancel Apply");
				gate.release();
				expect(await watcher.changedBase(context)).toEqual([file]);
			} finally {
				watcher.close();
			}
		});
	});

	it("a query beside a sweep that has not marked yet still names the save (Astra 1)", async () => {
		await deaf(async () => {
			const base = await realpath(await tempRoot());
			const root = await realpath(await tempRoot());
			const file = join(base, "core.ts");
			await writeFiles(base, { "core.ts": "v1" });
			const { watcher } = quiet([root], [file]);
			try {
				await watcher.sweep(context);
				await writeFile(file, "v2");
				const gate = statGate(root);
				const sweeping = watcher.sweep(context);
				await gate.entered;
				expect(await watcher.changedBase(context)).toEqual([file]);
				gate.release();
				await sweeping;
				expect(await watcher.changedBase(context)).toEqual([file]);
			} finally {
				watcher.close();
			}
		});
	});

	it("notices a base directory that went and came back (Astra 4)", async () => {
		await deaf(async () => {
			const dir = join(await realpath(await tempRoot()), "base");
			mkdirSync(dir);
			const { watcher } = quiet([], [dir]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				rmSync(dir, { recursive: true });
				expect(await watcher.changedBase(context)).toEqual([]);
				mkdirSync(dir);
				writeFileSync(join(dir, "new.ts"), "added");
				expect(await watcher.changedBase(context)).toEqual([join(dir, "new.ts")]);
			} finally {
				watcher.close();
			}
		});
	});

	it.skipIf(process.platform !== "linux")(
		"takes a pipe put where an empty base file was for a change, also with no writer (Astra 8)",
		async () => {
			const dir = await realpath(await tempRoot());
			const file = join(dir, "empty.ts");
			writeFileSync(file, "");
			const { watcher } = quiet([], [file]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				rmSync(file);
				makePipe(file);
				expect(await watcher.changedBase(context)).toEqual([file]);
			} finally {
				watcher.close();
			}
		},
	);

	it("leaves nothing registered on its close per answer (Astra 7)", async () => {
		const dir = await realpath(await tempRoot());
		const file = join(dir, "f.ts");
		writeFileSync(file, "old");
		const { watcher } = quiet([], [file]);
		const live = new Set<unknown>();
		const add = vi.spyOn(AbortSignal.prototype, "addEventListener").mockImplementation(function (
			this: AbortSignal,
			...args: Parameters<AbortSignal["addEventListener"]>
		) {
			live.add(args[1]);
			return EventTarget.prototype.addEventListener.apply(this, args);
		});
		const remove = vi.spyOn(AbortSignal.prototype, "removeEventListener").mockImplementation(function (
			this: AbortSignal,
			...args: Parameters<AbortSignal["removeEventListener"]>
		) {
			live.delete(args[1]);
			return EventTarget.prototype.removeEventListener.apply(this, args);
		});
		try {
			for (let round = 0; round < 32; round++) {
				writeFileSync(file, String(round));
				expect(await watcher.changedBase(context)).toEqual([file]);
			}
			expect(live.size).toBe(0);
		} finally {
			add.mockRestore();
			remove.mockRestore();
			watcher.close();
		}
	});

	it("lets go of every fingerprint at the close; a closed watcher answers what it knew, reading nothing (Astra 7)", async () => {
		const dir = await realpath(await tempRoot());
		const file = join(dir, "f.ts");
		writeFileSync(file, "abc");
		const { watcher } = quiet([], [dir]);
		expect(watcher.tracked).toBe(2);
		writeFileSync(file, "abcd");
		expect(await watcher.changedBase(context)).toEqual([file]);
		watcher.close();
		io.counts.clear();
		expect(await watcher.changedBase(context)).toEqual([file]);
		expect([watcher.tracked, io.counts.get(file) ?? 0]).toEqual([0, 0]);
	});

	it("holds nothing from a discovery it learns after its close: a linked plugin's tree is not watched (Astra 5, round 5)", async () => {
		const root = await realpath(await tempRoot());
		const dir = await writePlugin(await realpath(await tempRoot()), "p", "@test/p", { "web.ts": "" });
		symlinkSync(dir, join(root, "p"), "dir");
		const discovery = await discoverPlugins([root], { kinds: KINDS }, context);
		const { watcher } = quiet([root], []);
		const seen = watcher.discoverySnapshot();
		watcher.close();
		watcher.know(discovery, seen);
		expect(watcher.tracked).toBe(0);
	});

	it("the close ends a query held in its sweep: it rejects with the close's reason (Astra 5; round 2)", async () => {
		const dir = await realpath(await tempRoot());
		const file = join(dir, "f.ts");
		writeFileSync(file, "v1");
		const { watcher } = quiet([], [file]);
		const [release] = hold(file, 1);
		const before = opens(file);
		try {
			const answer = watcher.changedBase(context).then(
				(files) => ({ files }),
				(error: Error) => ({ error: error.message }),
			);
			await waitFor(() => expect(opens(file)).toBe(before + 1));
			watcher.close();
			const settled = await Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve("held"), 150))]);
			expect(settled).toEqual({ error: "plugins: the watcher closed" });
		} finally {
			release!();
		}
	});

	it("the close ends a query's wait for comparisons after its sweep: it answers what they found (round 2)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const file = join(dir, "f.ts");
			writeFileSync(file, "v1");
			const { watcher } = quiet([], [file]);
			// The sweep's read, then an event's comparison queued behind it, held at its open.
			const [sweepRead, eventRead] = hold(file, 2);
			const before = opens(file);
			try {
				writeFileSync(file, "v2");
				const answer = watcher.changedBase(context).then(
					(files) => ({ files }),
					(error: Error) => ({ error: error.message }),
				);
				await waitFor(() => expect(opens(file)).toBe(before + 1));
				watcher.mark(file);
				sweepRead!();
				// The sweep's comparison found the edit and the sweep ended; the event's comparison is held at its read.
				await waitFor(() => expect(opens(file)).toBe(before + 2));
				await new Promise((resolve) => setTimeout(resolve, 50));
				watcher.close();
				const settled = await Promise.race([
					answer,
					new Promise((resolve) => setTimeout(() => resolve("held"), 150)),
				]);
				expect(settled).toEqual({ files: [file] });
			} finally {
				eventRead!();
			}
		});
	});

	it("clears a base file reverted with no event: the sweep's read decides both ways (Astra 1, round 4)", async () => {
		await deaf(async () => {
			const file = join(await realpath(await tempRoot()), "api.ts");
			writeFileSync(file, "old");
			const { watcher } = quiet([], [file]);
			try {
				writeFileSync(file, "changed");
				expect(await watcher.changedBase(context)).toEqual([file]);
				writeFileSync(file, "old");
				expect(await watcher.changedBase(context)).toEqual([]);
			} finally {
				watcher.close();
			}
		});
	});

	it("marks a plugin file saved during its build, after the build read it, with no event (Opus, round 4)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const plugin = await writePlugin(root, "a", "@test/a", { "server.ts": "export default 1;" });
			const file = join(plugin, "server.ts");
			const { watcher } = quiet([root], []);
			try {
				watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
				// The build starts and reads the first bytes; the save comes before it ends, however long after its start.
				const since = watcher.building();
				const read = contentHash(await readFile(file));
				await writeFile(file, "export default 2;");
				watcher.built(
					{
						kind: "script",
						plugin: "@test/a",
						facet: "server",
						source: "",
						digest: "",
						inputs: [{ file, hash: read }],
						copied: [],
						assets: [],
					},
					since,
				);
				watcher.applied(["@test/a"], watcher.snapshot(["@test/a"]));
				expect(watcher.value).toMatchObject({ dirty: [] });
				await watcher.sweep(context);
				expect(watcher.value).toMatchObject({ dirty: ["@test/a"] });
			} finally {
				watcher.close();
			}
		});
	});
});
