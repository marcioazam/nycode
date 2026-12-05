// Discovery following the sweep's rules (D207, D210) and current sets (slice 10 D11).

import { EventEmitter, getEventListeners } from "node:events";
import type * as Fs from "node:fs";
import { mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../../../../src/context/index.ts";
import {
	createPlugins,
	type KindDefinition,
	type PluginRoot,
	type PluginsError,
	type RolloutStep,
} from "../../../../src/node/plugins/index.ts";
import type * as Build from "../../../../src/node/plugins/scripts/build.ts";
import type { PluginWatcher } from "../../../../src/node/plugins/sources/watcher.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import { tempRoot, writePlugin } from "../support.ts";
import { component, itemPlugin } from "./plugins-test-support.ts";

/**
 * The next read of a file held after its bytes arrived until `resume` resolves (`reached` says it got there): a save
 * or a discovery made during a build, between its read of a file and its end (`holdRead`); `counts` counts the reads
 * of each path, `opens` the opens (the watcher's content reads).
 */
const reads = vi.hoisted(() => ({
	path: "",
	reached: Promise.withResolvers<void>(),
	resume: Promise.withResolvers<void>(),
	counts: new Map<string, number>(),
	opens: new Map<string, number>(),
}));

/**
 * `deaf` makes `fs.watch` deliver nothing (every event lost: only an apply's sweep sees changes); an lstat, stat or
 * open of a path in `gates` waits until the test releases it (`statGate`); `touched` lists the paths every stat, lstat,
 * realpath, readdir, open and readFile named; a call in `unavailable` (`"<call> <path>"`, `"readFile /x/package.json"`)
 * finds no descriptor (EMFILE).
 */
const io = vi.hoisted(() => ({
	deaf: false,
	gates: new Map<string, { readonly entered: () => void; readonly wait: Promise<void> }>(),
	touched: [] as string[],
	unavailable: new Set<string>(),
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof Fs>();
	return {
		...actual,
		watch: (...args: Parameters<typeof Fs.watch>) =>
			io.deaf ? Object.assign(new EventEmitter(), { close() {} }) : actual.watch(...args),
	};
});

vi.mock("node:fs/promises", async (importOriginal) => {
	const original = await importOriginal<typeof FsPromises>();
	const looked = async (path: string, call: string) => {
		io.touched.push(path);
		if (io.unavailable.has(`${call} ${path}`)) throw Object.assign(new Error(`EMFILE: ${path}`), { code: "EMFILE" });
		const gate = io.gates.get(path);
		if (gate === undefined) return;
		gate.entered();
		await gate.wait;
	};
	return {
		...original,
		stat: async (path: string, ...rest: [Parameters<typeof original.stat>[1]?]) => {
			await looked(path, "stat");
			return original.stat(path, ...rest);
		},
		lstat: async (path: string, ...rest: [Parameters<typeof original.lstat>[1]?]) => {
			await looked(path, "lstat");
			return original.lstat(path, ...rest);
		},
		open: async (...args: Parameters<typeof FsPromises.open>) => {
			reads.opens.set(String(args[0]), (reads.opens.get(String(args[0])) ?? 0) + 1);
			await looked(String(args[0]), "open");
			return original.open(...args);
		},
		readdir: async (...args: Parameters<typeof FsPromises.readdir>) => {
			await looked(String(args[0]), "readdir");
			return original.readdir(...args);
		},
		realpath: async (...args: Parameters<typeof FsPromises.realpath>) => {
			await looked(String(args[0]), "realpath");
			return original.realpath(...args);
		},
		readFile: async (...args: Parameters<typeof FsPromises.readFile>) => {
			await looked(String(args[0]), "readFile");
			const bytes = await original.readFile(...args);
			reads.counts.set(String(args[0]), (reads.counts.get(String(args[0])) ?? 0) + 1);
			if (args[0] === reads.path) {
				reads.path = "";
				reads.reached.resolve();
				await reads.resume.promise;
			}
			return bytes;
		},
	};
});

/** Holds the stats of `path` (a sweep's look) until `release`; `entered` resolves once one is held. */
function statGate(path: string): { readonly entered: Promise<void>; release(): void } {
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

/** Runs `test` with `fs.watch` delivering nothing. */
async function deaf(test: () => Promise<void>): Promise<void> {
	io.deaf = true;
	try {
		await test();
	} finally {
		io.deaf = false;
	}
}

/** Holds the next read of `path` (a real path) until `reads.resume` resolves. */
function holdRead(path: string): void {
	reads.path = path;
	reads.reached = Promise.withResolvers();
	reads.resume = Promise.withResolvers();
}

/** How many facets were built in this file, by anyone; `fail` makes the next build reject (esbuild's service lost). */
const builds = vi.hoisted(() => ({ count: 0, fail: false }));

vi.mock("../../../../src/node/plugins/scripts/build.ts", async (importOriginal) => {
	const original = await importOriginal<typeof Build>();
	return {
		...original,
		buildFacet: (...args: Parameters<typeof Build.buildFacet>) => {
			builds.count++;
			if (builds.fail) {
				builds.fail = false;
				return Promise.reject(new Error("the build service is gone"));
			}
			return original.buildFacet(...args);
		},
	};
});

describe("discovery follows the sweep's rules (D207, D210; ERNDL-1294 round 10)", () => {
	const WEB = { web: { platform: "browser", hostPackages: [] } } as const;
	const noPages: RolloutStep = { name: "web", kinds: ["web"], reload: async () => ({ hosts: [] }) };

	/** The component over `roots` (web facets only), what it reported, and the names its web set ships. */
	const over = (roots: readonly PluginRoot[], kinds: Readonly<Record<string, KindDefinition>> = WEB) => {
		const reported: PluginsError[] = [];
		const plugins = createPlugins({ roots, kinds, onError: (error) => reported.push(error) }, context);
		const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name);
		return { plugins, reported, names };
	};

	/** The paths of the `compare_failed` reports among `reported`. */
	const unread = (reported: readonly PluginsError[]) =>
		reported.flatMap((error) => (error.kind === "compare_failed" ? [error.paths] : []));

	it("keeps a root's last complete listing when its discovery finds no descriptor, reporting the path once (Astra T114)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const manifest = join(
				await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" }),
				"package.json",
			);
			const gone = await writePlugin(root, "q", "@test/q", { "web.ts": "export default 2;" });
			const { plugins, reported, names } = over([root]);
			try {
				expect(await names()).toEqual(["@test/p", "@test/q"]);
				// `q` went too, but the root's listing has no answer: it keeps its last complete one, whole.
				rmSync(gone, { recursive: true });
				io.unavailable.add(`readFile ${manifest}`);
				const during = await plugins.apply([noPages], context);
				expect(during.stopped).toBeUndefined();
				expect(await names()).toEqual(["@test/p", "@test/q"]);
				expect(unread(reported)).toEqual([[manifest]]);
				io.unavailable.clear();
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/p"]);
				expect(unread(reported)).toEqual([[manifest]]);
			} finally {
				io.unavailable.clear();
				plugins.close();
			}
		});
	});

	it("keeps the set mark when a root's listing found no descriptor, until a discovery reads every root (Astra, round 10)", async () => {
		const dir = await realpath(await tempRoot());
		const [shipped, user] = [join(dir, "shipped"), join(dir, "user")];
		await writePlugin(shipped, "core", "core", { "web.ts": "export default 0;" });
		mkdirSync(user);
		const { plugins, reported, names } = over([{ path: shipped, required: true, installed: true }, user]);
		try {
			expect(await names()).toEqual(["core"]);
			writeFileSync(join(user, "draft.web.ts"), "export default 1;");
			await waitFor(() => expect(plugins.state.value.set).toBe(true));
			io.unavailable.add(`readdir ${user}`);
			await plugins.apply([noPages], context);
			expect(unread(reported)).toContainEqual([user]);
			expect(await names()).toEqual(["core"]);
			expect(plugins.state.value.set).toBe(true);
			io.unavailable.clear();
			await plugins.apply([noPages], context);
			expect(await names()).toEqual(["core", "draft"]);
			expect(plugins.state.value.set).toBe(false);
		} finally {
			io.unavailable.clear();
			plugins.close();
		}
	});

	it("takes no call that found no descriptor for a missing entry: a stat, a real path (D207)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" });
			const { plugins, reported, names } = over([root]);
			try {
				expect(await names()).toEqual(["@test/p"]);
				for (const call of [`stat ${dir}`, `realpath ${root}`]) {
					io.unavailable.add(call);
					await plugins.apply([noPages], context);
					io.unavailable.clear();
					expect(await names()).toEqual(["@test/p"]);
				}
				expect(unread(reported)).toEqual([[dir], [root]]);
			} finally {
				io.unavailable.clear();
				plugins.close();
			}
		});
	});

	it("fails a first discovery whose installed root found no descriptor, and lists it whole at the next use (Astra T356)", async () => {
		await deaf(async () => {
			const installed = join(await realpath(await tempRoot()), "shipped");
			const manifest = join(
				await writePlugin(installed, "p", "@test/p", { "web.ts": "export default 1;" }),
				"package.json",
			);
			const { plugins, names } = over([{ path: installed, installed: true }]);
			try {
				io.unavailable.add(`readFile ${manifest}`);
				await expect(names()).rejects.toMatchObject({ code: "EMFILE" });
				io.unavailable.clear();
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/p"]);
			} finally {
				io.unavailable.clear();
				plugins.close();
			}
		});
	});

	for (const linkedFirst of [true, false]) {
		it(`rebuilds a plugin another root wins, its files unchanged: ${linkedFirst ? "the first root loses it" : "the first root gains it"} (Astra T158)`, async () => {
			await deaf(async () => {
				const dir = await realpath(await tempRoot());
				const [own, user] = [join(dir, "own"), join(dir, "user")];
				const shared = await writePlugin(dir, "p", "@test/p", { "web.ts": 'export default "v1";' });
				mkdirSync(own);
				mkdirSync(user);
				symlinkSync(shared, join(user, "p"), "dir");
				if (linkedFirst) symlinkSync(shared, join(own, "p"), "dir");
				const { plugins } = over([{ path: own, required: true }, user]);
				const shipped = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin);
				try {
					expect((await shipped())[0]).toMatchObject({ root: linkedFirst ? own : user, required: linkedFirst });
					if (linkedFirst) unlinkSync(join(own, "p"));
					else symlinkSync(shared, join(own, "p"), "dir");
					const rolled = await plugins.apply([noPages], context);
					expect(rolled.stopped).toBeUndefined();
					expect((await shipped())[0]).toMatchObject({
						dir: shared,
						root: linkedFirst ? user : own,
						required: !linkedFirst,
					});
					writeFileSync(join(shared, "web.ts"), 'export default "v2";');
					await plugins.apply([noPages], context);
					const built = (await plugins.scripts("web", context))[0]!.built;
					expect(built.kind === "script" && built.source.includes('"v2"')).toBe(true);
				} finally {
					plugins.close();
				}
			});
		});
	}

	it("lets go of what a plugin's facet held once an installed root wins it (D207)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const [user, installed] = [join(dir, "user"), join(dir, "shipped")];
			const shipped = await writePlugin(installed, "p", "@test/p", { "web.ts": 'export default "v1";' });
			mkdirSync(user);
			symlinkSync(shipped, join(user, "p"), "dir");
			const { plugins } = over([user, { path: installed, installed: true }]);
			// The component's marks are its watcher's.
			const watcher = plugins.state as unknown as PluginWatcher;
			const file = join(shipped, "web.ts");
			try {
				await plugins.scripts("web", context);
				unlinkSync(join(user, "p"));
				await plugins.apply([noPages], context);
				expect((await plugins.scripts("web", context))[0]!.plugin.root).toBe(installed);
				const held = watcher.tracked;
				reads.opens.clear();
				await plugins.apply([noPages], context);
				expect(reads.opens.get(file)).toBeUndefined();
				expect(watcher.tracked).toBe(held);
			} finally {
				plugins.close();
			}
		});
	});

	it("drops the install mark of a directory plugin replaced by a single-file plugin of its name (Astra T99)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "p", { "web.ts": "export default 1;" });
			const { plugins } = over([root]);
			try {
				await plugins.scripts("web", context);
				writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", dependencies: { marked: "1.0.0" } }));
				await plugins.apply([noPages], context);
				expect(plugins.state.value).toMatchObject({ install: ["p"] });
				rmSync(dir, { recursive: true });
				writeFileSync(join(root, "p.web.ts"), 'export default "single";');
				await plugins.apply([noPages], context);
				expect((await plugins.scripts("web", context))[0]!.plugin.layout).toBe("file");
				expect(plugins.state.value).toMatchObject({ install: [] });
			} finally {
				plugins.close();
			}
		});
	});

	it("takes a descriptor of the watcher's limiter for every discovery call: none while eight are held (Astra T256)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const base = await realpath(await tempRoot());
			await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" });
			const files = Array.from({ length: 8 }, (_, index) => join(base, `${index}.ts`));
			for (const file of files) writeFileSync(file, "x");
			const plugins = createPlugins({ roots: [root], base: files, kinds: WEB, onError: () => {} }, context);
			const gates = files.map(statGate);
			try {
				await plugins.scripts("web", context);
				const answer = plugins.changedBase(context);
				await Promise.all(gates.map(({ entered }) => entered));
				io.touched.length = 0;
				const built = plugins.build([], context);
				await new Promise((resolve) => setTimeout(resolve, 120));
				expect(io.touched.filter((path) => path.startsWith(root))).toEqual([]);
				for (const gate of gates) gate.release();
				await Promise.all([answer, built]);
				expect(io.touched.some((path) => path.startsWith(root))).toBe(true);
			} finally {
				for (const gate of gates) gate.release();
				plugins.close();
			}
		});
	});

	it("settles an apply closed during its discovery, and starts no discovery call after the close (Astra T374)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" });
			await writePlugin(root, "q", "@test/q", { "web.ts": "export default 2;" });
			const { plugins } = over([root]);
			try {
				await plugins.scripts("web", context);
				holdRead(join(dir, "package.json"));
				const applied = plugins.apply([noPages], context).then(
					() => "resolved",
					() => "rejected",
				);
				await reads.reached.promise;
				plugins.close();
				expect(await applied).toBe("rejected");
				io.touched.length = 0;
				reads.resume.resolve();
				await new Promise((resolve) => setTimeout(resolve, 50));
				expect(io.touched).toEqual([]);
			} finally {
				reads.resume.resolve();
				plugins.close();
			}
		});
	});

	it("settles a build closed during its discovery, a reload's as an apply's, and starts no discovery call after (D207)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" });
			await writePlugin(root, "q", "@test/q", { "web.ts": "export default 2;" });
			const { plugins } = over([root]);
			try {
				await plugins.scripts("web", context);
				holdRead(join(dir, "package.json"));
				const built = plugins.build([], context).then(
					() => "resolved",
					() => "rejected",
				);
				await reads.reached.promise;
				plugins.close();
				expect(await built).toBe("rejected");
				io.touched.length = 0;
				reads.resume.resolve();
				await new Promise((resolve) => setTimeout(resolve, 50));
				expect(io.touched).toEqual([]);
			} finally {
				reads.resume.resolve();
				plugins.close();
			}
		});
	});

	it("lists the roots once for first uses of several kinds at once (Astra T297)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;", "worker.ts": "" });
			const { plugins } = over([root], {
				web: { platform: "browser", hostPackages: [] },
				worker: { platform: "node", hostPackages: [] },
			});
			try {
				holdRead(join(dir, "package.json"));
				io.touched.length = 0;
				const web = plugins.scripts("web", context);
				await reads.reached.promise;
				const worker = plugins.scripts("worker", context);
				reads.resume.resolve();
				await Promise.all([web, worker]);
				// One discovery: one listing and one real path of the root.
				expect(io.touched.filter((path) => path === root)).toHaveLength(2);
			} finally {
				reads.resume.resolve();
				plugins.close();
			}
		});
	});

	it("compares two discoveries by name in linear work: no scan of the earlier plugins per plugin (Astra T403)", async () => {
		const counts: number[] = [];
		await deaf(async () => {
			for (const size of [16, 32]) {
				const root = await realpath(await tempRoot());
				for (let index = 0; index < size; index++) await writePlugin(root, `p${index}`, `@test/p${index}`, {});
				const { plugins } = over([root]);
				try {
					await plugins.scripts("web", context);
					let count = 0;
					for (const plugin of plugins.discovery.plugins) {
						const { name } = plugin;
						Object.defineProperty(plugin, "name", {
							get: () => {
								count++;
								return name;
							},
						});
					}
					expect((await plugins.build([], context)).facets).toEqual([]);
					counts.push(count);
				} finally {
					plugins.close();
				}
			}
		});
		// One read of each earlier plugin's name per build.
		expect(counts).toEqual([16, 32]);
	});
});

describe("current sets (slice 10 D11)", () => {
	it("scripts(kind): built on first use; a build changes no set; a rollout applies it right before a step of its kind", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		await writePlugin(root, "b", "@test/b", { "server.ts": "export default { setup: () => {} };" });
		const { plugins } = await component(root);
		const digests = async () =>
			(await plugins.scripts("worker", context)).map(({ plugin, built }) => [
				plugin.name,
				built.kind === "script" ? built.digest.slice(0, 8) : built.kind,
			]);
		const first = await digests();
		expect(first.map(([name]) => name)).toEqual(["@test/a"]);
		await itemPlugin(root, "a", "a2");
		const built = await plugins.build(["@test/a"], context);
		expect(await digests()).toEqual(first);
		const rejecting: RolloutStep = {
			name: "server",
			kinds: ["server"],
			reload: async () => {
				throw new Error("closed");
			},
		};
		const shipped: RolloutStep = { name: "workers", kinds: ["worker"], reload: async () => ({ hosts: [] }) };
		await plugins.rollout([rejecting, shipped], built, context);
		expect(await digests()).toEqual(first);
		await plugins.rollout([shipped], built, context);
		expect(await digests()).not.toEqual(first);
		plugins.close();
	});

	it("first uses at once share one making: each facet is built once, not once per caller (Astra S4)", async () => {
		const root = await tempRoot();
		for (const dir of ["a", "b", "c"]) await itemPlugin(root, dir, dir);
		const { plugins } = await component(root);
		const before = builds.count;
		// A server's start resuming eight working sessions: each worker's start asks for the worker set at once.
		const sets = await Promise.all(Array.from({ length: 8 }, () => plugins.scripts("worker", context)));
		expect(builds.count - before).toBe(3);
		for (const set of sets) expect(set.map(({ built }) => built)).toEqual(sets[0]!.map(({ built }) => built));
		plugins.close();
	});

	it("forgets a first making that failed: the next use makes the set again", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a");
		const { plugins } = await component(root);
		builds.fail = true;
		await expect(plugins.scripts("worker", context)).rejects.toThrow("the build service is gone");
		expect((await plugins.scripts("worker", context)).map(({ plugin }) => plugin.name)).toEqual(["@test/a"]);
		plugins.close();
	});

	// Opus S5 and Astra S1, review round 3 of ERNDL-954: the making ran in the first caller's context, so one start going
	// away failed every start waiting for the same first build, and a waiter going away kept its abort listener.
	it("a first use going away fails only its own wait, first or second, and leaves no abort listener", async () => {
		for (const first of [true, false]) {
			const root = await tempRoot();
			await itemPlugin(root, "a", "a");
			const { plugins } = await component(root);
			const gone = new AbortController();
			const staying = new AbortController();
			const waiting = withAbortSignal(gone.signal, context);
			const healthy = withAbortSignal(staying.signal, context);
			const [one, two] = first
				? [plugins.scripts("worker", waiting), plugins.scripts("worker", healthy)]
				: [plugins.scripts("worker", healthy), plugins.scripts("worker", waiting)];
			gone.abort(new Error("the hold ended"));
			const [left, stayed] = first ? [one, two] : [two, one];
			await expect(left).rejects.toThrow("the hold ended");
			expect((await stayed).map(({ plugin }) => plugin.name)).toEqual(["@test/a"]);
			expect(getEventListeners(staying.signal, "abort")).toEqual([]);
			plugins.close();
		}
	});

	it("a close aborts a first making under way", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a");
		const { plugins } = await component(root);
		const making = plugins.scripts("worker", context);
		plugins.close();
		await expect(making).rejects.toThrow("plugins: the component closed");
	});

	// Astra S2, review round 4 of ERNDL-954: with discovery and the builds done already, the making had nothing left to
	// check its abort at, and published the current set after the close.
	it("a close aborts a first making whose builds are done, and publishes no current set", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a");
		const { plugins } = await component(root);
		await plugins.build([], context);
		const making = plugins.scripts("worker", context);
		plugins.close();
		await expect(making).rejects.toThrow("plugins: the component closed");
		expect(plugins.current("worker")).toBeUndefined();
	});
});
