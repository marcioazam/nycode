// An apply's sweep and its base answer: chord.plugins changes, linked packages, installed roots and node_modules.

import { EventEmitter } from "node:events";
import type * as Fs from "node:fs";
import { mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { createPlugins } from "../../../../src/node/plugins/index.ts";
import type { PluginWatcher } from "../../../../src/node/plugins/sources/watcher.ts";
import { tempRoot, writePlugin } from "../support.ts";
import { noPages } from "./plugins-test-support.ts";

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

describe("an apply's sweep and its base answer (rounds 5 to 8, D185, D191)", () => {
	it("ships the plugin a package's chord.plugins selects after it changed to another existing folder (Astra 3, round 5)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const pack = join(root, "pack");
			await writePlugin(pack, "one", "@test/one", { "web.ts": "export default 1;" });
			await writePlugin(pack, "two", "@test/two", { "web.ts": "export default 2;" });
			const listing = (folder: string) => JSON.stringify({ name: "@test/pack", chord: { plugins: [folder] } });
			writeFileSync(join(pack, "package.json"), listing("one"));
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name);
			try {
				expect(await names()).toEqual(["@test/one"]);
				writeFileSync(join(pack, "package.json"), listing("two"));
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/two"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("discovers a plugin whose invalid package.json was repaired in place (Astra 3, round 5)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" });
			writeFileSync(join(dir, "package.json"), "{");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			try {
				expect(await plugins.scripts("web", context)).toEqual([]);
				writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@test/p", type: "module" }));
				await plugins.apply([noPages], context);
				expect((await plugins.scripts("web", context)).map(({ plugin }) => plugin.name)).toEqual(["@test/p"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("ships the plugin a package linked into a root selects after its chord.plugins changed (Astra 4, round 6)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const pack = join(await realpath(await tempRoot()), "package");
			await writePlugin(pack, "one", "@test/one", { "web.ts": "export default 1;" });
			await writePlugin(pack, "two", "@test/two", { "web.ts": "export default 2;" });
			const listing = (folder: string) => JSON.stringify({ name: "@test/pack", chord: { plugins: [folder] } });
			writeFileSync(join(pack, "package.json"), listing("one"));
			symlinkSync(pack, join(root, "p"), "dir");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name);
			try {
				expect(await names()).toEqual(["@test/one"]);
				writeFileSync(join(pack, "package.json"), listing("two"));
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/two"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("discovers a plugin linked into a root whose invalid package.json was repaired (Astra 4, round 6)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(await realpath(await tempRoot()), "p", "@test/p", {
				"web.ts": "export default 1;",
			});
			symlinkSync(dir, join(root, "p"), "dir");
			writeFileSync(join(dir, "package.json"), "{");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			try {
				expect(await plugins.scripts("web", context)).toEqual([]);
				writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@test/p", type: "module" }));
				await plugins.apply([noPages], context);
				expect((await plugins.scripts("web", context)).map(({ plugin }) => plugin.name)).toEqual(["@test/p"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("ships a linked plugin again once its missing package.json is back (Astra 3, round 7)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(await realpath(await tempRoot()), "p", "@test/p", {
				"web.ts": "export default 1;",
			});
			const manifest = join(dir, "package.json");
			symlinkSync(dir, join(root, "p"), "dir");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name);
			try {
				expect(await names()).toEqual(["@test/p"]);
				rmSync(manifest);
				await plugins.apply([noPages], context);
				expect(await names()).toEqual([]);
				writeFileSync(manifest, JSON.stringify({ name: "@test/p", type: "module" }));
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/p"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("ships a linked plugin whose directory went and came back with its package.json (D185)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const outside = await realpath(await tempRoot());
			const dir = await writePlugin(outside, "p", "@test/p", { "web.ts": "export default 1;" });
			symlinkSync(dir, join(root, "p"), "dir");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name);
			try {
				expect(await names()).toEqual(["@test/p"]);
				rmSync(dir, { recursive: true });
				await plugins.apply([noPages], context);
				expect(await names()).toEqual([]);
				// The link leads nowhere meanwhile; its directory comes back whole.
				await plugins.apply([noPages], context);
				await writePlugin(outside, "p", "@test/p", { "web.ts": "export default 2;" });
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/p"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("keeps the package.json of a plugin two roots link to as the earlier root's, an installed later root's duplicate aside (Astra 4, round 7)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const root = join(dir, "myplugins");
			const installed = join(dir, "shipped", "plugins");
			const plugin = await writePlugin(dir, "p", "@test/p", { "web.ts": "export default 1;" });
			for (const each of [root, installed]) {
				mkdirSync(each, { recursive: true });
				symlinkSync(plugin, join(each, "p"), "dir");
			}
			const plugins = createPlugins(
				{
					roots: [root, { path: installed, installed: true }],
					kinds: { web: { platform: "browser", hostPackages: [] } },
					onError: () => {},
				},
				context,
			);
			const shipped = async () =>
				(await plugins.scripts("web", context)).map(({ plugin }) => [plugin.name, plugin.root]);
			try {
				expect(await shipped()).toEqual([["@test/p", root]]);
				writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "@test/renamed", type: "module" }));
				await plugins.apply([noPages], context);
				expect(await shipped()).toEqual([["@test/renamed", root]]);
			} finally {
				plugins.close();
			}
		});
	});

	it("ships the plugin a root's link names after the link was unlinked and made again to another package (Astra 2, round 8)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const outside = await realpath(await tempRoot());
			symlinkSync(join(outside, "one"), join(root, "p"), "dir");
			const valid = await writePlugin(outside, "valid", "@test/valid", { "web.ts": "export default 1;" });
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name);
			try {
				expect(await names()).toEqual([]);
				unlinkSync(join(root, "p"));
				symlinkSync(valid, join(root, "p"), "dir");
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/valid"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("ships again a plugin a linked package lists in chord.plugins once its folder is back (Astra 3, round 8)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const pack = join(await realpath(await tempRoot()), "package");
			await writePlugin(pack, "sub", "@test/p", { "web.ts": "export default 1;" });
			writeFileSync(join(pack, "package.json"), JSON.stringify({ name: "@test/pack", chord: { plugins: ["sub"] } }));
			symlinkSync(pack, join(root, "pack"), "dir");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name);
			try {
				expect(await names()).toEqual(["@test/p"]);
				rmSync(join(pack, "sub"), { recursive: true });
				await plugins.apply([noPages], context);
				expect(await names()).toEqual([]);
				await writePlugin(pack, "sub", "@test/p", { "web.ts": "export default 2;" });
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/p"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("ships again the plugin of a linked checkout (no package.json at its top) once the checkout is back (Astra 3, round 8)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const checkout = join(await realpath(await tempRoot()), "checkout");
			await writePlugin(checkout, "sub", "@test/p", { "web.ts": "export default 1;" });
			symlinkSync(checkout, join(root, "checkout"), "dir");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name);
			try {
				expect(await names()).toEqual(["@test/p"]);
				rmSync(checkout, { recursive: true });
				await plugins.apply([noPages], context);
				expect(await names()).toEqual([]);
				await writePlugin(checkout, "sub", "@test/p", { "web.ts": "export default 2;" });
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/p"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("ships a plugin a linked package's chord.plugins glob gains, nothing else changed (D191)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const pack = join(await realpath(await tempRoot()), "package");
			await writePlugin(join(pack, "plugins"), "one", "@test/one", { "web.ts": "export default 1;" });
			writeFileSync(
				join(pack, "package.json"),
				JSON.stringify({ name: "@test/pack", chord: { plugins: ["plugins/*"] } }),
			);
			symlinkSync(pack, join(root, "pack"), "dir");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name);
			try {
				expect(await names()).toEqual(["@test/one"]);
				await writePlugin(join(pack, "plugins"), "two", "@test/two", { "web.ts": "export default 2;" });
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/one", "@test/two"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("asks for an install for a package.json edited with no event (D191)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" });
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			try {
				await plugins.scripts("web", context);
				writeFileSync(
					join(dir, "package.json"),
					JSON.stringify({ name: "@test/p", type: "module", dependencies: { marked: "1.0.0" } }),
				);
				await plugins.apply([noPages], context);
				expect(plugins.state.value).toMatchObject({ install: ["@test/p"] });
			} finally {
				plugins.close();
			}
		});
	});

	it("reads nothing of an installed root at an apply: it is listed once (D191, D26, D210)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const installed = join(dir, "shipped", "plugins");
			const root = join(dir, "plugins");
			await writePlugin(installed, "builtin", "@test/builtin", { "web.ts": "export default 1;" });
			await writePlugin(root, "p", "@test/p", { "web.ts": "export default 2;" });
			const plugins = createPlugins(
				{
					roots: [{ path: installed, installed: true }, root],
					kinds: { web: { platform: "browser", hostPackages: [] } },
					onError: () => {},
				},
				context,
			);
			try {
				expect((await plugins.scripts("web", context)).map(({ plugin }) => plugin.name)).toEqual([
					"@test/builtin",
					"@test/p",
				]);
				io.touched.length = 0;
				await plugins.apply([noPages], context);
				expect(io.touched.filter((path) => path.startsWith(installed))).toEqual([]);
				expect(io.touched.some((path) => path.startsWith(root))).toBe(true);
			} finally {
				plugins.close();
			}
		});
	});

	it("reads nothing under node_modules at an apply: a root's plugin linked into node_modules (Astra 4, round 5)", async () => {
		await deaf(async () => {
			const dir = await realpath(await tempRoot());
			const root = join(dir, "plugins");
			const target = await writePlugin(join(dir, "node_modules"), "p", "@test/p", { "web.ts": "export default 1;" });
			mkdirSync(root);
			symlinkSync(target, join(root, "p"), "dir");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			try {
				expect((await plugins.scripts("web", context))[0]!.built.kind).toBe("script");
				reads.opens.clear();
				await plugins.apply([noPages], context);
				expect([...reads.opens.keys()].filter((path) => path.startsWith(join(dir, "node_modules")))).toEqual([]);
			} finally {
				plugins.close();
			}
		});
	});

	it("reads a plugin file that is also a new base source once per apply (Astra 6, round 5)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const plugins = createPlugins(
				{
					roots: [root],
					base: [root],
					kinds: { web: { platform: "browser", hostPackages: [] } },
					onError: () => {},
				},
				context,
			);
			try {
				const dir = await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" });
				const file = join(dir, "web.ts");
				await plugins.scripts("web", context);
				reads.opens.clear();
				expect((await plugins.apply([noPages], context)).restartNeeded).toContain(file);
				expect(reads.opens.get(file)).toBe(1);
			} finally {
				plugins.close();
			}
		});
	});

	it("holds nothing from a discovery that ends after the close: a linked plugin's tree is not watched (Astra 5, round 5)", async () => {
		const root = await realpath(await tempRoot());
		// Linked from outside the root: a discovery that knows it watches its directory as a tree of its own.
		const dir = await writePlugin(await realpath(await tempRoot()), "p", "@test/p", {
			"web.ts": "export default 1;",
		});
		symlinkSync(dir, join(root, "p"), "dir");
		const plugins = createPlugins(
			{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
			context,
		);
		// The component's marks are its watcher's.
		const watcher = plugins.state as unknown as PluginWatcher;
		holdRead(join(dir, "package.json"));
		try {
			const applied = plugins.apply([noPages], context).then(
				() => "settled",
				() => "settled",
			);
			await reads.reached.promise;
			plugins.close();
			expect(watcher.tracked).toBe(0);
			reads.resume.resolve();
			expect(await applied).toBe("settled");
			expect(watcher.tracked).toBe(0);
		} finally {
			reads.resume.resolve();
			plugins.close();
		}
	});
});
