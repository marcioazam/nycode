// The sweep's directory tracking and descriptor bounds: subtrees made, removed and replaced, listings held,
// unreadable or never started, links never listed through, and reads bounded with descriptors exhausted (D172).

import { execFile } from "node:child_process";
import type * as Fs from "node:fs";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { realpath, writeFile } from "node:fs/promises";
import type * as Path from "node:path";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../../../../../src/context/index.ts";
import { discoverPlugins } from "../../../../../src/node/plugins/index.ts";
import { contentHash } from "../../../../../src/node/plugins/scripts/base-inputs.ts";
import { waitFor } from "../../../../waiting/wait-for.ts";
import { KINDS, tempRoot, writePlugin } from "../../support.ts";
import { builtFrom, quiet, selfHolds } from "./helpers.ts";
import type * as MockFs from "./mock-fs.ts";
import { deaf, hold, holdAnswer, io, opens, reads, statGate } from "./mock-fs.ts";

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

describe("the sweep's own mechanics (D154, D172; ERNDL-1294 rounds 3 and 4)", () => {
	it("reads an edited base file once per sweep for its comparison and its plugin readers; one it had no descriptor for is read again (Astra 4, round 4)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const api = join(await realpath(await tempRoot()), "api.ts");
			await writeFile(api, "export const v = 1;");
			await writePlugin(root, "a", "@test/a", { "server.ts": "export default 1;" });
			const { watcher, unread } = quiet([root], [api]);
			try {
				watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
				await builtFrom(watcher, "@test/a", "server", [join(root, "a", "server.ts"), api]);
				await watcher.sweep(context);
				expect([watcher.value, await watcher.changedBaseNow()]).toMatchObject([{ dirty: [] }, []]);
				await writeFile(api, "export const v = 2;");
				// No descriptor for it: nothing changes, the sweep reports it.
				reads.unavailable.add(api);
				await watcher.sweep(context);
				expect([watcher.value, await watcher.changedBaseNow()]).toMatchObject([{ dirty: [] }, []]);
				expect(unread.map(({ paths }) => paths)).toEqual([[api]]);
				reads.unavailable.delete(api);
				const before = opens(api);
				await watcher.sweep(context);
				expect(opens(api) - before).toBe(1);
				expect([watcher.value, await watcher.changedBaseNow()]).toMatchObject([{ dirty: ["@test/a"] }, [api]]);
			} finally {
				reads.unavailable.clear();
				watcher.close();
			}
		});
	});

	it("names new base files it had no descriptor for once they can be read, and reports them in one report per sweep (Astra 4, round 4)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const { watcher, unread } = quiet([], [dir]);
			const files = ["x.ts", "y.ts", "z.ts"].map((name) => join(dir, name));
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				for (const file of files) {
					reads.unavailable.add(file);
					writeFileSync(file, "new");
				}
				expect(await watcher.changedBase(context)).toEqual([]);
				expect(unread.map(({ paths }) => paths)).toEqual([files]);
				reads.unavailable.clear();
				expect(await watcher.changedBase(context)).toEqual(files);
				expect(unread).toHaveLength(1);
			} finally {
				reads.unavailable.clear();
				watcher.close();
			}
		});
	});

	it.skipIf(process.platform !== "linux").each(["close", "abort"])(
		"ends the sweep's reads at the %s: reads waiting for a descriptor are dropped, those open closed (Astra 5, round 4)",
		async (how) => {
			await deaf(async () => {
				const dir = await realpath(await tempRoot());
				const files = Array.from({ length: 32 }, (_, index) => join(dir, `${index}.ts`));
				for (const file of files) writeFileSync(file, "old");
				const { watcher } = quiet([], [dir]);
				const releases = files.map((file) => hold(file, 1)[0]!);
				const opened = () => files.reduce((sum, file) => sum + opens(file), 0);
				const controller = new AbortController();
				try {
					for (const file of files) writeFileSync(file, "new");
					const answer = watcher.changedBase(withAbortSignal(controller.signal, context)).then(
						() => "settled",
						() => "settled",
					);
					// Eight reads open (held), the other 24 waiting for a descriptor.
					await waitFor(() => expect(opened()).toBe(8));
					if (how === "close") watcher.close();
					else controller.abort(new Error("cancel Apply"));
					expect(
						await Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve("held"), 150))]),
					).toBe("settled");
					for (const release of releases) release();
					await waitFor(() => expect(files.filter(selfHolds)).toEqual([]));
					expect(opened()).toBe(8);
				} finally {
					for (const release of releases) release();
					for (const file of files) reads.waiting.delete(file);
					watcher.close();
				}
			});
		},
	);

	it("drops an addition removed again with no event: its event's comparison, then the sweep (Astra 1, round 5)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const file = join(dir, "new.ts");
			const { watcher } = quiet([], [dir]);
			try {
				writeFileSync(file, "new");
				// Its add event's comparison, its unlink event lost.
				watcher.mark(file);
				expect(await watcher.changedBaseNow()).toEqual([file]);
				rmSync(file);
				expect(await watcher.changedBase(context)).toEqual([]);
			} finally {
				watcher.close();
			}
		});
	});

	it("drops an addition a cancelled sweep compared, removed again before the next (Astra 1, round 5)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const [held, fresh] = [join(dir, "held.ts"), join(dir, "new.ts")];
			writeFileSync(held, "v1");
			const { watcher } = quiet([], [dir]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				writeFileSync(fresh, "added");
				const [release] = hold(held, 1);
				const controller = new AbortController();
				const answer = watcher.changedBase(withAbortSignal(controller.signal, context));
				// The new file's comparison finished (base set), the recorded one's read held: the caller leaves.
				await waitFor(() => expect(watcher.value).toMatchObject({ base: [fresh] }));
				controller.abort(new Error("cancel Apply"));
				await expect(answer).rejects.toThrow("cancel Apply");
				rmSync(fresh);
				release!();
				expect(await watcher.changedBase(context)).toEqual([]);
			} finally {
				watcher.close();
			}
		});
	});

	it("tracks a new subtree with the listing its comparison used: a save there after it is named by the next sweep (Astra 2, round 5)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const sub = join(dir, "sub");
			const [a, b] = [join(sub, "a.ts"), join(sub, "b.ts")];
			const { watcher } = quiet([], [dir]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				mkdirSync(sub);
				writeFileSync(a, "new A");
				const [release] = hold(a, 1);
				const before = opens(a);
				const first = watcher.changedBase(context);
				await waitFor(() => expect(opens(a)).toBe(before + 1));
				writeFileSync(b, "new B");
				release!();
				expect(await first).toEqual([a]);
				expect(await watcher.changedBase(context)).toEqual([a, b]);
			} finally {
				watcher.close();
			}
		});
	});

	it("tracks a new subtree it could not list unlisted, reports it, and lists it at the next sweep (Astra 2, round 5)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const sub = join(dir, "sub");
			const file = join(sub, "a.ts");
			const { watcher, unread } = quiet([], [dir]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				mkdirSync(sub);
				writeFileSync(file, "fresh");
				reads.unavailable.add(sub);
				expect(await watcher.changedBase(context)).toEqual([]);
				expect(unread.map(({ paths }) => paths)).toEqual([[sub]]);
				reads.unavailable.delete(sub);
				expect(await watcher.changedBase(context)).toEqual([file]);
			} finally {
				reads.unavailable.clear();
				watcher.close();
			}
		});
	});

	it("tracks a directory its start's walk could not list unlisted: the next sweep lists it (Astra 2, round 5)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const sub = join(dir, "sub");
			const file = join(sub, "a.ts");
			mkdirSync(sub);
			writeFileSync(file, "there");
			reads.unavailable.add(sub);
			const { watcher } = quiet([], [dir]);
			reads.unavailable.delete(sub);
			try {
				// Its start's inventory could not list it either: the file is new to the watcher.
				expect(await watcher.changedBase(context)).toEqual([file]);
			} finally {
				reads.unavailable.clear();
				watcher.close();
			}
		});
	});

	it("sees a file replaced by a directory of the same name, and the files in it (Astra 1, round 6)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const feature = join(dir, "feature");
			const file = join(feature, "index.ts");
			writeFileSync(feature, "marker");
			const { watcher } = quiet([], [dir]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				rmSync(feature);
				mkdirSync(feature);
				writeFileSync(file, "added");
				expect([await watcher.changedBase(context), await watcher.changedBase(context)]).toEqual([[file], [file]]);
			} finally {
				watcher.close();
			}
		});
	});

	it("leaves a directory gone before it could be listed out of its parent's listing: made again, it is new (Astra 2, round 6)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const feature = join(dir, "feature");
			const file = join(feature, "index.ts");
			const { watcher } = quiet([], [dir]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				mkdirSync(feature);
				const [release] = hold(feature, 1);
				const first = watcher.changedBase(context);
				await waitFor(() => expect(reads.lists.get(feature)).toBe(1));
				rmSync(feature, { recursive: true });
				release!();
				expect(await first).toEqual([]);
				mkdirSync(feature);
				writeFileSync(file, "new");
				expect([await watcher.changedBase(context), await watcher.changedBase(context)]).toEqual([[file], [file]]);
			} finally {
				reads.waiting.delete(feature);
				watcher.close();
			}
		});
	});

	it("leaves a directory gone before it could be listed out of a new parent's listing too (Astra 2, round 6)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const feature = join(dir, "outer", "feature");
			const file = join(feature, "index.ts");
			const { watcher } = quiet([], [dir]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				mkdirSync(feature, { recursive: true });
				const [release] = hold(feature, 1);
				const first = watcher.changedBase(context);
				await waitFor(() => expect(reads.lists.get(feature)).toBe(1));
				rmSync(feature, { recursive: true });
				release!();
				expect(await first).toEqual([]);
				mkdirSync(feature);
				writeFileSync(file, "new");
				expect(await watcher.changedBase(context)).toEqual([file]);
			} finally {
				reads.waiting.delete(feature);
				watcher.close();
			}
		});
	});

	it("never lists through a link: a tracked directory replaced by a link into node_modules is gone (Astra 3, round 6)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const [feature, dependency] = [join(dir, "feature"), join(dir, "node_modules", "dependency")];
			mkdirSync(dependency, { recursive: true });
			writeFileSync(join(dependency, "index.ts"), "installed");
			mkdirSync(feature);
			const { watcher } = quiet([], [dir]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				rmSync(feature, { recursive: true });
				symlinkSync(dependency, feature, "dir");
				reads.opens.clear();
				reads.lists.clear();
				expect(await watcher.changedBase(context)).toEqual([]);
				expect([opens(join(feature, "index.ts")), reads.lists.get(feature) ?? 0]).toEqual([0, 0]);
			} finally {
				watcher.close();
			}
		});
	});

	it("starts no listing once closed while a directory's check was under way (Astra 5, round 6)", async () => {
		const dir = await realpath(await tempRoot());
		const { watcher } = quiet([], [dir]);
		const gate = statGate(dir);
		try {
			reads.lists.clear();
			const answer = watcher.changedBase(context).then(
				() => "settled",
				() => "settled",
			);
			await gate.entered;
			watcher.close();
			expect(await answer).toBe("settled");
			gate.release();
			// Long past the identity read's end: a listing that went on would have started by then.
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(reads.lists.get(dir) ?? 0).toBe(0);
		} finally {
			gate.release();
		}
	});

	it("keeps a directory's listing when a second tree's own hold comes (a base directory inside a plugin root; Fable, round 6)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const lib = join(root, "lib");
			mkdirSync(lib);
			writeFileSync(join(lib, "a.ts"), "export const a = 1;");
			const { watcher } = quiet([root], [lib]);
			try {
				await watcher.sweep(context);
				expect(watcher.value).toMatchObject({ set: false, dirty: [], base: [] });
			} finally {
				watcher.close();
			}
		});
	});

	it("leaves a tracked directory gone between its parent's listing and its own out of the parent's listing (Astra 2, round 7)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const feature = join(dir, "feature");
			const file = join(feature, "index.ts");
			mkdirSync(feature);
			const { watcher } = quiet([], [dir]);
			const parent = holdAnswer(dir);
			const [child] = hold(feature, 1);
			try {
				const first = watcher.changedBase(context);
				await waitFor(() => expect([reads.lists.get(dir), reads.lists.get(feature)]).toEqual([1, 1]));
				rmSync(feature, { recursive: true });
				parent();
				child!();
				expect(await first).toEqual([]);
				mkdirSync(feature);
				writeFileSync(file, "export const x = 1;");
				expect([await watcher.changedBase(context), await watcher.changedBase(context)]).toEqual([[file], [file]]);
			} finally {
				parent();
				child!();
				reads.answered.delete(dir);
				reads.waiting.delete(feature);
				watcher.close();
			}
		});
	});

	it.each([
		["an unchanged file read 3 bytes at a time is unchanged", "abcdefghijk", "abcdefghijk", []],
		["bytes appended before the apply are read past a short read", "abc", "abcdefghijk", ["file"]],
	])("ends a file's read at a read of nothing, not a short one: %s (Astra 1, round 7)", async (_name, before, now, named) => {
		await deaf(async () => {
			const file = join(await realpath(await tempRoot()), "feature.ts");
			writeFileSync(file, before);
			const { watcher } = quiet([], [file]);
			try {
				writeFileSync(file, now);
				reads.partial.add(file);
				expect(await watcher.changedBase(context)).toEqual(named.map(() => file));
			} finally {
				reads.partial.clear();
				watcher.close();
			}
		});
	});

	it.each([
		"close",
		"abort",
	])("starts no first listing step once the sweep's %s came before its turn (Astra 5, round 7)", async (how) => {
		const dir = await realpath(await tempRoot());
		const { watcher } = quiet([], [dir]);
		const controller = new AbortController();
		try {
			io.counts.clear();
			reads.lists.clear();
			const answer = watcher.changedBase(withAbortSignal(controller.signal, context)).catch(() => undefined);
			if (how === "close") watcher.close();
			else controller.abort(new Error("cancel Apply"));
			await answer;
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect([io.counts.get(dir) ?? 0, reads.lists.get(dir) ?? 0]).toEqual([0, 0]);
		} finally {
			watcher.close();
		}
	});

	it("keeps a tracked directory replaced by a file of its name in its parent's listing: one change, not one per sweep (Astra 2, round 7)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const extra = join(root, "extra");
			mkdirSync(extra);
			const { watcher } = quiet([root], []);
			try {
				watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
				rmSync(extra, { recursive: true });
				writeFileSync(extra, "a file now");
				await watcher.sweep(context);
				expect(watcher.value).toMatchObject({ set: true });
				watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
				await watcher.sweep(context);
				expect(watcher.value).toMatchObject({ set: false });
			} finally {
				watcher.close();
			}
		});
	});

	it("leaves a child it knows is gone out of what was seen of a parent it could not list (Astra 1, round 8)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const sub = join(dir, "sub");
			const file = join(sub, "new.ts");
			mkdirSync(sub);
			const { watcher, unread } = quiet([], [dir]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				rmSync(sub, { recursive: true });
				reads.unavailable.add(dir);
				expect(await watcher.changedBase(context)).toEqual([]);
				expect(unread.map(({ paths }) => paths)).toEqual([[dir]]);
				reads.unavailable.delete(dir);
				mkdirSync(sub);
				writeFileSync(file, "new");
				expect([await watcher.changedBase(context), await watcher.changedBase(context)]).toEqual([[file], [file]]);
			} finally {
				reads.unavailable.clear();
				watcher.close();
			}
		});
	});

	it("never reads base paths given under node_modules or .git (Astra 4, round 5)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const [installed, git] = [join(dir, "node_modules", "pkg"), join(dir, ".git")];
			mkdirSync(installed, { recursive: true });
			mkdirSync(git);
			writeFileSync(join(installed, "start.ts"), "a");
			writeFileSync(join(git, "private.js"), "b");
			reads.opens.clear();
			const { watcher } = quiet([], [installed, join(git, "private.js")]);
			try {
				expect(await watcher.changedBase(context)).toEqual([]);
				expect([watcher.tracked, [...reads.opens.keys()].filter((path) => path.startsWith(dir))]).toEqual([0, []]);
			} finally {
				watcher.close();
			}
		});
	});

	it("takes each package.json's hash from discovery: knowing a discovery reads no file (Astra 2, round 4)", async () => {
		const root = await realpath(await tempRoot());
		const plugin = await writePlugin(root, "a", "@test/a", { "server.ts": "export default 1;" });
		const manifest = join(plugin, "package.json");
		const { watcher } = quiet([root], []);
		try {
			const discovery = await discoverPlugins([root], { kinds: KINDS }, context);
			expect(discovery.plugins[0]!.manifest).toBe(contentHash(readFileSync(manifest)));
			reads.syncOpens.clear();
			const before = opens(manifest);
			watcher.know(discovery, watcher.discoverySnapshot());
			expect([reads.syncOpens.get(manifest) ?? 0, opens(manifest) - before]).toEqual([0, 0]);
		} finally {
			watcher.close();
		}
	});

	it.skipIf(process.platform !== "linux")(
		"reads with a few descriptors at once: 512 new files at a low descriptor limit are not changes; descriptors exhausted elsewhere are reported, not changes (Astra 6)",
		async () => {
			const dir = await realpath(await tempRoot());
			const script = join(dir, "fds.ts");
			const watcherModule = fileURLToPath(
				new URL("../../../../../src/node/plugins/sources/watcher.ts", import.meta.url),
			);
			const state = fileURLToPath(new URL("../../../../../src/state/internal.ts", import.meta.url));
			const contextModule = fileURLToPath(new URL("../../../../../src/context/index.ts", import.meta.url));
			await writeFile(
				script,
				[
					'import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from "node:fs";',
					'import { join } from "node:path";',
					`import { PluginWatcher } from ${JSON.stringify(watcherModule)};`,
					`import { Batch } from ${JSON.stringify(state)};`,
					`import { BACKGROUND_CONTEXT as context } from ${JSON.stringify(contextModule)};`,
					`const base = join(${JSON.stringify(dir)}, "base");`,
					"mkdirSync(base);",
					'for (let index = 0; index < 512; index++) writeFileSync(join(base, index + ".ts"), "same");',
					"const unread = [];",
					"const watcher = new PluginWatcher({ base: [base], roots: [], kinds: [], failed: () => {}, compareFailed: (paths, error) => unread.push([paths.length, error.code]) }, new Batch(() => {}, undefined));",
					"const first = await watcher.changedBase(context);",
					// Every descriptor taken elsewhere in the process, then a real edit: nothing read, no change, reported
					// (by the sweep, and by its event's comparison if that comes first).
					'const edited = openSync(join(base, "0.ts"), "r+");',
					"const taken = [];",
					'try { for (;;) taken.push(openSync("/dev/null", "r")); } catch {}',
					'writeSync(edited, "other", 0);',
					// A directory made needs no descriptor; listing the base directory then finds none.
					'mkdirSync(join(base, "made"));',
					"const exhausted = await watcher.changedBase(context);",
					"for (const fd of [...taken, edited]) closeSync(fd);",
					"const after = await watcher.changedBase(context);",
					"watcher.close();",
					"console.log(JSON.stringify({ first: first.length, exhausted: exhausted.length, unread, after: after.map((path) => path.slice(base.length + 1)) }));",
				].join("\n"),
			);
			const { stdout } = await promisify(execFile)(
				"bash",
				[
					"-c",
					`ulimit -n 256 && ${JSON.stringify(process.execPath)} --conditions=source --experimental-strip-types --no-warnings ${JSON.stringify(script)}`,
				],
				{ timeout: 30_000 },
			);
			const { unread, ...answers } = JSON.parse(stdout.trim());
			expect(answers).toEqual({ first: 0, exhausted: 0, after: ["0.ts"] });
			// The sweep's one report names every path it could not read (the 512 files and the directory); its event's
			// comparison, if that came first, its own (the edited file).
			const sizes = unread.map(([paths]: [number, string]) => paths).sort((a: number, b: number) => a - b);
			expect([[513], [1, 513]]).toContainEqual(sizes);
			expect(unread.every(([, code]: [number, string]) => code === "EMFILE")).toBe(true);
		},
	);
});
