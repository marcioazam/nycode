// An apply's sweep and its base answer: saves, closes during sweeps/builds, renames and hash-of-parsed-bytes.

import { EventEmitter } from "node:events";
import type * as Fs from "node:fs";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../../../../src/context/index.ts";
import { createPlugins, type RolloutStep } from "../../../../src/node/plugins/index.ts";
import type { PluginWatcher } from "../../../../src/node/plugins/sources/watcher.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import { HOST_PACKAGES, kindsOf, settleFileEvents, tempRoot, writePlugin } from "../support.ts";
import { component, itemPlugin, itemSource, noHosts, noPages, shows, webOf } from "./plugins-test-support.ts";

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

describe("an apply's sweep and its base answer (D136, D172; ERNDL-1294 rounds 2 to 4)", () => {
	it("builds a plugin file saved just before the apply, with no event-loop turn between (Astra, round 2, must 1)", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		const { plugins } = await component(root);
		await plugins.scripts("worker", context);
		await plugins.apply([noHosts], context);
		writeFileSync(join(root, "a", "worker.ts"), itemSource("a", "a2"));
		const rolled = await plugins.apply([noHosts], context);
		expect(rolled.stopped).toBeUndefined();
		expect(shows(plugins, "@test/a", "a2")).toBe(true);
		plugins.close();
	});

	it("answers a base file saved just before the apply, with no event-loop turn between", async () => {
		const root = await tempRoot();
		const base = await realpath(await tempRoot());
		const file = join(base, "api.ts");
		await writeFile(file, "export const v = 1;");
		await settleFileEvents();
		const plugins = createPlugins(
			{ roots: [root], base: [base], kinds: kindsOf(HOST_PACKAGES), onError: () => {} },
			context,
		);
		await settleFileEvents();
		expect((await plugins.apply([noHosts], context)).restartNeeded).toEqual([]);
		writeFileSync(file, "export const v = 2;");
		expect((await plugins.apply([noHosts], context)).restartNeeded).toEqual([file]);
		plugins.close();
	});

	it("answers once its rollout ran, also when its caller aborted during the last step (round 2, should 1)", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		const { plugins } = await component(root);
		const controller = new AbortController();
		const leaving: RolloutStep = {
			name: "workers",
			kinds: ["worker"],
			reload: async () => {
				controller.abort(new Error("the caller left"));
				return { hosts: [] };
			},
		};
		const rolled = await plugins.apply([leaving], withAbortSignal(controller.signal, context));
		expect(rolled).toMatchObject({ stopped: undefined, restartNeeded: [] });
		plugins.close();
	});

	it("ships no edit of a plugin an installed root links to (D26, D210; Astra, round 3, must 3)", async () => {
		await deaf(async () => {
			const dir = await tempRoot();
			const root = join(dir, "shipped", "plugins");
			mkdirSync(root, { recursive: true });
			const outside = await writePlugin(dir, "dev", "@test/p", { "web.ts": 'export default "old_123";' });
			symlinkSync(outside, join(root, "p"), "dir");
			const plugins = createPlugins(
				{
					roots: [{ path: root, installed: true }],
					kinds: { web: { platform: "browser", hostPackages: [] } },
					onError: () => {},
				},
				context,
			);
			try {
				expect(await webOf(plugins)).toContain("old_123");
				writeFileSync(join(outside, "web.ts"), 'export default "new_456";');
				await plugins.apply([noPages], context);
				expect(await webOf(plugins)).toContain("old_123");
			} finally {
				plugins.close();
			}
		});
	});

	it("rebuilds a facet whose shared input another facet already read anew (Astra, round 3, must 2)", async () => {
		await deaf(async () => {
			const root = await tempRoot();
			const dir = await writePlugin(root, "a", "@test/a", {
				"web.ts": 'export { v as default } from "./common.ts";',
				"worker.ts": 'export { v as default } from "./common.ts";',
				"common.ts": 'export const v = "old_123";',
			});
			const plugins = createPlugins(
				{
					roots: [root],
					kinds: {
						web: { platform: "browser", hostPackages: [] },
						worker: { platform: "node", hostPackages: [] },
					},
					onError: () => {},
				},
				context,
			);
			try {
				expect(await webOf(plugins)).toContain("old_123");
				writeFileSync(join(dir, "common.ts"), 'export const v = "new_456";');
				const worker = (await plugins.scripts("worker", context))[0]!.built;
				expect(worker.kind === "script" && worker.source).toContain("new_456");
				await plugins.apply([{ ...noPages, kinds: ["web", "worker"] }], context);
				expect(await webOf(plugins)).toContain("new_456");
			} finally {
				plugins.close();
			}
		});
	});

	it("rediscovers a root's plugin link renamed over by another of the same name (Astra, round 3, must 4)", async () => {
		await deaf(async () => {
			const root = await tempRoot();
			const outside = await tempRoot();
			const one = await writePlugin(outside, "one", "@test/a", { "web.ts": 'export default "old_123";' });
			const two = await writePlugin(outside, "two", "@test/a", { "web.ts": 'export default "new_456";' });
			symlinkSync(one, join(root, "plugin"), "dir");
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			try {
				expect(await webOf(plugins)).toContain("old_123");
				symlinkSync(two, join(outside, "link"), "dir");
				renameSync(join(outside, "link"), join(root, "plugin"));
				await plugins.apply([noPages], context);
				expect(await webOf(plugins)).toContain("new_456");
			} finally {
				plugins.close();
			}
		});
	});

	it("runs no rollout step once closed while its build ran (Astra, round 3, must 5)", async () => {
		const root = await realpath(await tempRoot());
		const dir = await writePlugin(root, "a", "@test/a", { "web.ts": "export default 1;" });
		const plugins = createPlugins(
			{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
			context,
		);
		await plugins.scripts("web", context);
		await writeFile(join(dir, "web.ts"), "export default 2;");
		let ran = 0;
		const counting: RolloutStep = {
			...noPages,
			reload: async () => {
				ran++;
				return { hosts: [] };
			},
		};
		holdRead(join(dir, "web.ts"));
		try {
			const applied = plugins.apply([counting], context).then(
				() => "settled",
				() => "settled",
			);
			await reads.reached.promise;
			plugins.close();
			reads.resume.resolve();
			expect(await applied).toBe("settled");
			expect(ran).toBe(0);
		} finally {
			reads.resume.resolve();
			plugins.close();
		}
	});

	it("runs no rollout step once closed while its sweep looked (Astra, round 3, must 5)", async () => {
		const root = await realpath(await tempRoot());
		await writePlugin(root, "a", "@test/a", { "web.ts": "export default 1;" });
		const plugins = createPlugins(
			{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
			context,
		);
		await plugins.scripts("web", context);
		const gate = statGate(root);
		let ran = 0;
		const counting: RolloutStep = {
			...noPages,
			reload: async () => {
				ran++;
				return { hosts: [] };
			},
		};
		try {
			const applied = plugins.apply([counting], context).then(
				() => "settled",
				() => "settled",
			);
			await gate.entered;
			plugins.close();
			expect(await Promise.race([applied, new Promise((resolve) => setTimeout(() => resolve("held"), 150))])).toBe(
				"settled",
			);
			gate.release();
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(ran).toBe(0);
		} finally {
			gate.release();
			plugins.close();
		}
	});

	it("rebuilds at the next apply a file saved during a slow first build, after the build read it (Opus, Astra 3, round 4)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "@test/p", {
				"web.ts": 'export { v as default } from "./data.ts";',
				"data.ts": 'export const v = "old_123";',
			});
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			holdRead(join(dir, "data.ts"));
			try {
				const first = webOf(plugins);
				await reads.reached.promise;
				writeFileSync(join(dir, "data.ts"), 'export const v = "new_456";');
				reads.resume.resolve();
				expect(await first).toContain("old_123");
				await plugins.apply([noPages], context);
				expect(await webOf(plugins)).toContain("new_456");
			} finally {
				reads.resume.resolve();
				plugins.close();
			}
		});
	});

	it("ships a plugin renamed in its package.json after another plugin came (Astra 2, round 4)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" });
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			const names = async () => (await plugins.scripts("web", context)).map(({ plugin }) => plugin.name).sort();
			try {
				expect(await names()).toEqual(["@test/p"]);
				await writePlugin(root, "q", "@test/q", { "web.ts": "export default 2;" });
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/p", "@test/q"]);
				writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@test/renamed", type: "module" }));
				await plugins.apply([noPages], context);
				expect(await names()).toEqual(["@test/q", "@test/renamed"]);
			} finally {
				plugins.close();
			}
		});
	});

	it("takes a package.json saved while discovery read it for a change: the hash is of the bytes parsed (Astra 2, round 4)", async () => {
		await deaf(async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "p", "@test/p", { "web.ts": "export default 1;" });
			const plugins = createPlugins(
				{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
				context,
			);
			holdRead(join(dir, "package.json"));
			try {
				const first = plugins.scripts("web", context);
				await reads.reached.promise;
				writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@test/renamed", type: "module" }));
				reads.resume.resolve();
				expect((await first)[0]!.plugin.name).toBe("@test/p");
				await plugins.apply([noPages], context);
				expect((await plugins.scripts("web", context))[0]!.plugin.name).toBe("@test/renamed");
			} finally {
				reads.resume.resolve();
				plugins.close();
			}
		});
	});

	it("starts no build once closed while its discovery ran (round 4)", async () => {
		const root = await realpath(await tempRoot());
		await writePlugin(root, "a", "@test/a", { "web.ts": "export default 1;" });
		const plugins = createPlugins(
			{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
			context,
		);
		await plugins.scripts("web", context);
		const added = await writePlugin(root, "b", "@test/b", { "web.ts": "export default 2;" });
		await waitFor(() => expect(plugins.state.value).toMatchObject({ set: true }));
		holdRead(join(added, "package.json"));
		try {
			const applied = plugins.apply([noPages], context).then(
				() => "settled",
				() => "settled",
			);
			await reads.reached.promise;
			plugins.close();
			reads.resume.resolve();
			expect(await applied).toBe("settled");
			expect(reads.counts.get(join(added, "web.ts")) ?? 0).toBe(0);
		} finally {
			reads.resume.resolve();
			plugins.close();
		}
	});

	it("registers nothing from a build that ends after the close (Astra 6, round 4)", async () => {
		const root = await realpath(await tempRoot());
		const dir = await writePlugin(root, "p", "@test/p", {
			"web.ts": 'export { v as default } from "./data.ts";',
			"data.ts": "export const v = 1;",
		});
		const plugins = createPlugins(
			{ roots: [root], kinds: { web: { platform: "browser", hostPackages: [] } }, onError: () => {} },
			context,
		);
		// The component's marks are its watcher's.
		const watcher = plugins.state as unknown as PluginWatcher;
		holdRead(join(dir, "data.ts"));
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
