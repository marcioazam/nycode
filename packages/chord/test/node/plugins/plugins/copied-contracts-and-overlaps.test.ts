// Copied contracts, removed plugins, readers kept current, overlapping builds and replaced directories (ERNDL-1292).

import { EventEmitter } from "node:events";
import type * as Fs from "node:fs";
import { rmSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { local, str } from "../../../../src/contracts/index.ts";
import { createHost } from "../../../../src/host/index.ts";
import type { RolloutStep } from "../../../../src/node/plugins/index.ts";
import { PluginWatcher } from "../../../../src/node/plugins/sources/watcher.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import { HOST_PACKAGES, tempRoot, writeFiles, writePlugin } from "../support.ts";
import {
	component,
	failedNames,
	noHosts,
	readerComponent,
	recordingSteps,
	reportOf,
	showsOf,
} from "./plugins-test-support.ts";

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

/** Holds the next read of `path` (a real path) until `reads.resume` resolves. */
function holdRead(path: string): void {
	reads.path = path;
	reads.reached = Promise.withResolvers();
	reads.resume = Promise.withResolvers();
}

describe("copied contracts and removed plugins (ERNDL-1292, D98 Q3, D60 Q-13)", () => {
	/** The polls plugin's contract file: a contract of version `version` and data labelled `label`. */
	const pollsContract = (version: number, label: string) =>
		[
			'import { int, local } from "@nycode/chord";',
			`export const Tally = local("polls.tally", { version: ${version}, params: {}, members: { votes: int() } });`,
			`export const PollsInfo = { name: "polls.poll", label: ${JSON.stringify(label)} };`,
		].join("\n");
	const Shown = local("c.shown", { version: 1, params: {}, members: { label: str() } });

	/** A facet serving `Shown`, labelled with the polls data's label and its contract's version (from its copy). */
	const showsPolls = [
		'import { constant, defineFacet, local, str } from "@nycode/chord";',
		'import { PollsInfo, Tally } from "../polls/contract.ts";',
		'const Shown = local("c.shown", { version: 1, params: {}, members: { label: str() } });',
		'export default defineFacet((host) => host.serve(Shown, () => ({ label: constant(PollsInfo.label + " v" + Tally.version) })));',
	].join("\n");

	it("matches a copied contract by name across two importers' copies; one apply of it rebuilds both", async () => {
		const a = await tempRoot();
		await writePlugin(a, "polls", "@a/polls", { "contract.ts": pollsContract(1, "first") });
		// Each importer inlines its own copy of the contract: the server of the contract and its user share no object.
		await writePlugin(a, "counter", "@a/counter", {
			"worker.ts": [
				'import { constant, defineFacet } from "@nycode/chord";',
				'import { Tally } from "../polls/contract.ts";',
				"export default defineFacet((host) => host.serve(Tally, () => ({ votes: constant(Tally.version * 10) })));",
			].join("\n"),
		});
		await writePlugin(a, "shower", "@a/shower", {
			"worker.ts": [
				'import { defineFacet, local, str } from "@nycode/chord";',
				'import { PollsInfo, Tally } from "../polls/contract.ts";',
				'const Shown = local("c.shown", { version: 1, params: {}, members: { label: str() } });',
				"export default defineFacet((host) => host.serve(Shown, (_, self) => ({",
				'  label: self.derive([self.get(Tally, {}).votes], ([votes]) => PollsInfo.label + " " + votes),',
				"})));",
			].join("\n"),
		});
		const { plugins } = await component(a);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		const copies = (await plugins.scripts("worker", context)).map(({ built }) =>
			built.kind === "script" ? built.copied.map((file) => file.slice(file.lastIndexOf("/") + 1)) : [],
		);
		expect(copies).toEqual([["contract.ts"], ["contract.ts"]]);
		const shown = await host.get(Shown, {}, context);
		expect(shown.label.value).toBe("first 10");
		await writeFile(join(a, "polls", "contract.ts"), pollsContract(2, "second"));
		await waitFor(() => expect(plugins.state.value.dirty).toEqual(["@a/counter", "@a/polls", "@a/shower"]));
		const rolled = await plugins.apply([plugins.step("worker", host)], context);
		expect(reportOf(rolled.steps[0]!.hosts).plugins.changed).toEqual(["@a/counter", "@a/shower"]);
		expect(failedNames(reportOf(rolled.steps[0]!.hosts))).toEqual([]);
		// The old attempt of the reader serves until its successor's request of the new contract binds (a restart).
		await waitFor(() => expect(shown.label.value).toBe("second 20"));
		await host.close(context);
		plugins.close();
	});

	it("builds again what copied a removed plugin's file, unnamed: it fails naming the file, keeps its facet, stays dirty", async () => {
		const a = await tempRoot();
		await writePlugin(a, "polls", "@a/polls", { "contract.ts": pollsContract(1, "first") });
		await writePlugin(a, "near", "@a/near", { "server.ts": showsPolls });
		const { plugins } = await component(a);
		const server = createHost({ onError: () => {} });
		await plugins.load(server, { kind: "server", core: [], modules: HOST_PACKAGES }, context);
		const steps = [plugins.step("server", server)];
		// The plugin goes by its package.json: its contract file stays, so no file the reader read changes and only the
		// readers rule builds and marks it (it is not named, and no event of its own comes).
		rmSync(join(a, "polls", "package.json"));
		const built = await plugins.build(["@a/polls"], context);
		expect(built.removed).toEqual(["@a/polls"]);
		expect(built.facets.map((facet) => [facet.plugin, facet.kind === "failed" ? facet.errors : []])).toEqual([
			["@a/near", ['server.ts:2:34: "../polls/contract.ts": not a file of a plugin in this root']],
		]);
		const rolled = await plugins.rollout(steps, built, context);
		expect(rolled.steps.map(({ hosts }) => failedNames(reportOf(hosts)))).toEqual([["@a/near"]]);
		expect((await server.get(Shown, {}, context)).label.value).toBe("first v1");
		expect(plugins.state.value.dirty).toEqual(["@a/near"]);
		// The plugin returns: the next apply builds its reader again, and its mark clears.
		await writePlugin(a, "polls", "@a/polls", { "contract.ts": pollsContract(2, "back") });
		await waitFor(() => expect(plugins.state.value.set).toBe(true));
		const back = await plugins.apply(steps, context);
		expect(back.steps.map(({ hosts }) => reportOf(hosts).plugins.changed)).toEqual([["@a/near"]]);
		expect((await server.get(Shown, {}, context)).label.value).toBe("back v2");
		expect(plugins.state.value.dirty).toEqual([]);
		await server.close(context);
		plugins.close();
	});
});

/** A worker facet showing the polls plugin's copied contract file (not evaluated: the steps here have no hosts). */
const readerOf = (dir: string) => `import { title } from "../${dir}/contract.ts";\nexport default title;`;
const reader = readerOf("polls");
/** A contract file whose `title` is `text`. */
const titled = (text: string) => `export const title = ${JSON.stringify(text)};`;
/** A step of `worker` facets with no running hosts (a workers step with no sessions). */

describe("what keeps a copied file's readers current (ERNDL-1292 round 1, D113)", () => {
	it("keeps a failed reader dirty where no host reported its failure (a step without running hosts)", async () => {
		const a = await tempRoot();
		const polls = await writePlugin(a, "polls", "@a/polls", { "contract.ts": titled("VALUE_FIRST") });
		await writePlugin(a, "reader", "@a/reader", { "worker.ts": reader });
		const { plugins } = await readerComponent(a);
		await plugins.scripts("worker", context);
		rmSync(join(polls, "package.json"));
		const built = await plugins.build(["@a/polls"], context);
		expect(built.facets.map(({ plugin, kind }) => [plugin, kind])).toEqual([["@a/reader", "failed"]]);
		const rolled = await plugins.rollout([noHosts], built, context);
		expect(rolled.steps).toEqual([{ name: "workers", hosts: [] }]);
		expect(plugins.state.value.dirty).toEqual(["@a/reader"]);
		plugins.close();
	});

	it("keeps a save of a file a build reads for the first time, made before the build ends: the next apply takes it", async () => {
		const a = await tempRoot();
		const polls = await writePlugin(a, "polls", "@a/polls", { "contract.ts": titled("VALUE_FIRST") });
		const dir = await writePlugin(a, "reader", "@a/reader", { "worker.ts": 'export default "no contract yet";' });
		const { plugins, shows } = await readerComponent(a);
		await plugins.scripts("worker", context);
		await writeFile(join(dir, "worker.ts"), reader);
		await waitFor(() => expect(plugins.state.value.dirty).toEqual(["@a/reader"]));
		holdRead(join(await realpath(polls), "contract.ts"));
		try {
			const first = plugins.apply([noHosts], context);
			await reads.reached.promise;
			// Saved after the build read the contract, before it said what it read.
			await writeFile(join(polls, "contract.ts"), titled("VALUE_SECOND"));
			await waitFor(() => expect(plugins.state.value.dirty).toContain("@a/polls"));
			const next = plugins.apply([noHosts], context);
			reads.resume.resolve();
			await Promise.all([first, next]);
		} finally {
			reads.resume.resolve();
		}
		expect(shows()).toBe("VALUE_SECOND");
		expect(plugins.state.value.dirty).toEqual([]);
		plugins.close();
	});
});

describe("builds that overlap, discoveries during builds, replaced directories (ERNDL-1292 round 2, D122)", () => {
	it("marks a first-use build that copied a file of a plugin a discovery during it removed", async () => {
		const a = await tempRoot();
		const polls = await writePlugin(a, "polls", "@a/polls", { "contract.ts": titled("VALUE_OLD") });
		const dir = await writePlugin(a, "reader", "@a/reader", { "worker.ts": reader });
		const { plugins, shows } = await readerComponent(a);
		holdRead(join(await realpath(dir), "worker.ts"));
		try {
			const loading = plugins.scripts("worker", context);
			await reads.reached.promise;
			await rm(join(polls, "package.json"));
			await waitFor(() => expect(plugins.state.value.install).toContain("@a/polls"));
			const applying = plugins.apply([noHosts], context);
			await waitFor(() => expect(plugins.discovery.plugins.map(({ name }) => name)).not.toContain("@a/polls"));
			reads.resume.resolve();
			await Promise.all([loading, applying]);
		} finally {
			reads.resume.resolve();
		}
		// Built against the discovery that still had polls: its copy is of a plugin the app no longer has.
		expect(shows()).toBe("VALUE_OLD");
		expect(plugins.state.value.dirty).toEqual(["@a/reader"]);
		await plugins.apply([noHosts], context);
		expect(shows()).toBe('worker.ts:1:23: "../polls/contract.ts": not a file of a plugin in this root');
		expect(plugins.state.value.dirty).toEqual(["@a/reader"]);
		plugins.close();
	});

	it("never lets a late first-use build replace the record of a newer build of the same facet", async () => {
		const a = await tempRoot();
		const old = await writePlugin(a, "old", "@a/old", { "contract.ts": titled("VALUE_OLD") });
		const fresh = await writePlugin(a, "new", "@a/new", { "contract.ts": titled("VALUE_NEW") });
		const dir = await writePlugin(a, "reader", "@a/reader", { "worker.ts": readerOf("old") });
		const { plugins, shows } = await readerComponent(a);
		const newContract = join(await realpath(fresh), "contract.ts");
		const registered = Promise.withResolvers<void>();
		const real = PluginWatcher.prototype.built;
		const spy = vi.spyOn(PluginWatcher.prototype, "built").mockImplementation(function (
			this: PluginWatcher,
			built,
			since,
		) {
			real.call(this, built, since);
			if (built?.kind === "script" && built.copied.includes(newContract)) registered.resolve();
		});
		holdRead(join(await realpath(old), "contract.ts"));
		try {
			const loading = plugins.scripts("worker", context);
			await reads.reached.promise;
			await writeFile(join(dir, "worker.ts"), readerOf("new"));
			await waitFor(() => expect(plugins.state.value.dirty).toContain("@a/reader"));
			const applying = plugins.apply([noHosts], context);
			await registered.promise;
			reads.resume.resolve();
			await Promise.all([applying, loading]);
		} finally {
			reads.resume.resolve();
			spy.mockRestore();
		}
		expect(shows()).toBe("VALUE_NEW");
		expect(plugins.state.value.dirty).toEqual([]);
		await writeFile(join(fresh, "contract.ts"), titled("VALUE_NEWER"));
		await waitFor(() => expect(plugins.state.value.dirty).toEqual(["@a/new", "@a/reader"]));
		await plugins.apply([noHosts], context);
		expect(shows()).toBe("VALUE_NEWER");
		plugins.close();
	});

	it("never lets a late build of a plugin discovery forgot record what it read", async () => {
		const a = await tempRoot();
		const polls = await writePlugin(a, "polls", "@a/polls", { "contract.ts": titled("VALUE_OLD") });
		const dir = await writePlugin(a, "reader", "@a/reader", { "worker.ts": reader });
		const { plugins } = await readerComponent(a);
		holdRead(join(await realpath(polls), "contract.ts"));
		try {
			const loading = plugins.scripts("worker", context);
			await reads.reached.promise;
			await rm(join(dir, "package.json"));
			await waitFor(() => expect(plugins.state.value.install).toContain("@a/reader"));
			const applying = plugins.apply([noHosts], context);
			await waitFor(() => expect(plugins.discovery.plugins.map(({ name }) => name)).not.toContain("@a/reader"));
			reads.resume.resolve();
			await Promise.all([loading, applying]);
		} finally {
			reads.resume.resolve();
		}
		expect(plugins.current("worker")).toEqual([]);
		await writeFile(join(polls, "contract.ts"), titled("VALUE_NEW"));
		await waitFor(() => expect(plugins.state.value.dirty).toContain("@a/polls"));
		await plugins.apply([noHosts], context);
		expect(plugins.state.value.dirty).toEqual([]);
		plugins.close();
	});

	it("gives a new reader's failed first build a retry mark: the plugin it lacked appears, the next apply builds it", async () => {
		const a = await tempRoot();
		// A directory that is no plugin yet: no package.json.
		await writeFiles(join(a, "polls"), { "contract.ts": titled("VALUE_LOOSE") });
		const { plugins, shows } = await readerComponent(a);
		await plugins.scripts("worker", context);
		await writePlugin(a, "reader", "@a/reader", { "worker.ts": reader });
		await waitFor(() => expect(plugins.state.value.set).toBe(true));
		await plugins.apply([noHosts], context);
		expect(shows()).toBe('worker.ts:1:23: "../polls/contract.ts": not a file of a plugin in this root');
		expect(plugins.state.value.dirty).toEqual(["@a/reader"]);
		await writePlugin(a, "polls", "@a/polls", { "contract.ts": titled("VALUE_PLUGIN") });
		await waitFor(() => expect(plugins.state.value.set).toBe(true));
		await plugins.apply([noHosts], context);
		expect(shows()).toBe("VALUE_PLUGIN");
		expect(plugins.state.value.dirty).toEqual([]);
		plugins.close();
	});

	it("never lets apply ship its build of a facet a worker's first use built anew meanwhile, nor leave it clean", async () => {
		const a = await tempRoot();
		const polls = await writePlugin(a, "polls", "@a/polls", { "contract.ts": titled("VALUE_FIRST") });
		const dir = await writePlugin(a, "reader", "@a/reader", { "worker.ts": 'export default "unrelated";' });
		const { plugins, shows } = await readerComponent(a);
		const steps: readonly RolloutStep[] = [noHosts, { ...noHosts, name: "servers", kinds: ["server"] }];
		// The server started; no worker yet, so no worker facet was built.
		await plugins.scripts("server", context);
		await writeFile(join(dir, "worker.ts"), reader);
		await waitFor(() => expect(plugins.state.value.dirty).toContain("@a/reader"));
		holdRead(join(await realpath(polls), "contract.ts"));
		try {
			const applying = plugins.apply(steps, context);
			await reads.reached.promise;
			await writeFile(join(polls, "contract.ts"), titled("VALUE_SECOND"));
			await waitFor(() => expect(plugins.state.value.dirty).toContain("@a/polls"));
			// The first worker: its build of the reader is newer than the apply's.
			await plugins.scripts("worker", context);
			expect(shows()).toBe("VALUE_SECOND");
			reads.resume.resolve();
			await applying;
		} finally {
			reads.resume.resolve();
		}
		expect(shows()).toBe("VALUE_SECOND");
		expect(plugins.state.value.dirty).toContain("@a/reader");
		await plugins.apply(steps, context);
		expect(shows()).toBe("VALUE_SECOND");
		expect(plugins.state.value.dirty).toEqual([]);
		plugins.close();
	});

	it("ships a plugin's facet a newer build left alone and leaves out the one it replaced, keeping the plugin dirty", async () => {
		const b = await tempRoot();
		const dir = await writePlugin(b, "reader", "@b/reader", {
			"server.ts": 'export default "VALUE_FIRST";',
			"worker.ts": 'export default "VALUE_OLD";',
		});
		const { plugins } = await component(b);
		const { steps, shipped } = recordingSteps();
		await plugins.scripts("server", context);
		await writeFile(join(dir, "server.ts"), 'export default "VALUE_NEW_SERVER";');
		await waitFor(() => expect(plugins.state.value.dirty).toContain("@b/reader"));
		holdRead(join(await realpath(dir), "worker.ts"));
		try {
			const applying = plugins.apply(steps, context);
			await reads.reached.promise;
			await writeFile(join(dir, "worker.ts"), 'export default "VALUE_NEW_WORKER";');
			// The first worker: its build of the reader's worker facet is newer than the apply's.
			await plugins.scripts("worker", context);
			reads.resume.resolve();
			await applying;
		} finally {
			reads.resume.resolve();
		}
		expect(shipped).toEqual([["server"], ["server"]]);
		expect([showsOf(plugins, "server"), showsOf(plugins, "worker")]).toEqual([
			"VALUE_NEW_SERVER",
			"VALUE_NEW_WORKER",
		]);
		expect(plugins.state.value.dirty).toEqual(["@b/reader"]);
		await plugins.apply(steps, context);
		expect(plugins.state.value.dirty).toEqual([]);
		plugins.close();
	});

	it("gives a newly discovered plugin whose every facet a newer, unshipped build replaced a retry mark", async () => {
		const a = await tempRoot();
		const stage = await tempRoot();
		const dir = await writePlugin(stage, "reader", "@b/reader", {
			"server.ts": 'export default "VALUE_SERVER";',
			"worker.ts": 'export default "VALUE_WORKER";',
		});
		const { plugins } = await component(a);
		const { steps, shipped } = recordingSteps();
		// Both sets exist: a new plugin's scripts reach them only through a rollout.
		await plugins.scripts("server", context);
		await plugins.scripts("worker", context);
		await rename(dir, join(a, "reader"));
		await waitFor(() => expect(plugins.state.value.set).toBe(true));
		expect(plugins.state.value.dirty).toEqual([]);
		holdRead(join(await realpath(a), "reader", "worker.ts"));
		try {
			const applying = plugins.apply(steps, context);
			await reads.reached.promise;
			// A newer build of both facets, never rolled out.
			const newer = await plugins.build(["@b/reader"], context);
			expect(newer.facets.map(({ kind }) => kind)).toEqual(["script", "script"]);
			reads.resume.resolve();
			await applying;
		} finally {
			reads.resume.resolve();
		}
		expect(shipped).toEqual([[], []]);
		expect(plugins.state.value.dirty).toEqual(["@b/reader"]);
		await plugins.apply(steps, context);
		expect([showsOf(plugins, "server"), showsOf(plugins, "worker")]).toEqual(["VALUE_SERVER", "VALUE_WORKER"]);
		expect(plugins.state.value.dirty).toEqual([]);
		plugins.close();
	});

	it("gives that retry mark also when a step stops the rollout after the facets were left out", async () => {
		const a = await tempRoot();
		const stage = await tempRoot();
		const dir = await writePlugin(stage, "reader", "@b/reader", {
			"server.ts": 'export default "VALUE_SERVER";',
			"worker.ts": 'export default "VALUE_WORKER";',
		});
		const { plugins } = await component(a);
		const { steps, shipped } = recordingSteps();
		// Both sets exist: a new plugin's scripts reach them only through a rollout.
		await plugins.scripts("server", context);
		await plugins.scripts("worker", context);
		await rename(dir, join(a, "reader"));
		await waitFor(() => expect(plugins.state.value.set).toBe(true));
		expect(plugins.state.value.dirty).toEqual([]);
		holdRead(join(await realpath(a), "reader", "worker.ts"));
		try {
			const stopping: RolloutStep = {
				...steps[1]!,
				reload: async (built, ctx) => {
					await steps[1]!.reload(built, ctx);
					throw new Error("worker step unavailable");
				},
			};
			const applying = plugins.apply([steps[0]!, stopping], context);
			await reads.reached.promise;
			// A newer build of both facets, never rolled out.
			const newer = await plugins.build(["@b/reader"], context);
			expect(newer.facets.map(({ kind }) => kind)).toEqual(["script", "script"]);
			reads.resume.resolve();
			expect((await applying).stopped?.step).toBe("worker");
		} finally {
			reads.resume.resolve();
		}
		expect(shipped).toEqual([[], []]);
		expect(plugins.state.value.dirty).toEqual(["@b/reader"]);
		await plugins.apply(steps, context);
		expect([showsOf(plugins, "server"), showsOf(plugins, "worker")]).toEqual(["VALUE_SERVER", "VALUE_WORKER"]);
		expect(plugins.state.value.dirty).toEqual([]);
		plugins.close();
	});

	it("retires the records and builds of a facet whose file went, keeping its plugin's other facets'", async () => {
		const a = await tempRoot();
		const polls = await writePlugin(a, "polls", "@a/polls", { "contract.ts": titled("VALUE_FIRST") });
		const dir = await writePlugin(a, "reader", "@a/reader", {
			"server.ts": 'export default "unrelated";',
			"worker.ts": reader,
		});
		const { plugins } = await readerComponent(a);
		const steps: readonly RolloutStep[] = [noHosts, { ...noHosts, name: "servers", kinds: ["server"] }];
		holdRead(join(await realpath(polls), "contract.ts"));
		try {
			const loading = plugins.scripts("worker", context);
			await reads.reached.promise;
			await rm(join(dir, "worker.ts"));
			await waitFor(() => expect(plugins.state.value.set).toBe(true));
			const applying = plugins.apply(steps, context);
			await waitFor(() =>
				expect(plugins.discovery.plugins.find(({ name }) => name === "@a/reader")?.facets.worker).toBeUndefined(),
			);
			reads.resume.resolve();
			await Promise.all([loading, applying]);
		} finally {
			reads.resume.resolve();
		}
		expect(plugins.current("worker")).toEqual([]);
		expect(plugins.state.value.dirty).toEqual([]);
		// No discovered facet reads polls now: its next edit rebuilds nothing else.
		await writeFile(join(polls, "contract.ts"), titled("VALUE_SECOND"));
		await waitFor(() => expect(plugins.state.value.dirty).toContain("@a/polls"));
		expect(plugins.state.value.dirty).toEqual(["@a/polls"]);
		const built = await plugins.build(plugins.state.value.dirty, context);
		expect(built.facets.map(({ plugin, facet }) => `${plugin}/${facet}`)).toEqual([]);
		plugins.close();
	});

	it("rebuilds the readers of a plugin directory replaced in place (moved aside, another moved in)", async () => {
		const a = await tempRoot();
		const stage = await tempRoot();
		const polls = await writePlugin(a, "polls", "@a/polls", { "contract.ts": titled("VALUE_FIRST") });
		const next = await writePlugin(stage, "next", "@a/polls", { "contract.ts": titled("VALUE_SECOND") });
		await writePlugin(a, "reader", "@a/reader", { "worker.ts": reader });
		const { plugins, shows } = await readerComponent(a);
		await plugins.scripts("worker", context);
		expect(shows()).toBe("VALUE_FIRST");
		await rename(polls, join(stage, "old"));
		await rename(next, polls);
		await waitFor(() => expect(plugins.state.value.dirty).toContain("@a/reader"));
		await plugins.apply([noHosts], context);
		expect(shows()).toBe("VALUE_SECOND");
		expect(plugins.state.value.dirty).toEqual([]);
		plugins.close();
	});
});
