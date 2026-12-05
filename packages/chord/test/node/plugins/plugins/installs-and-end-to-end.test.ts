// Installs through the component, app API and required roots, moved/removed plugins, GC, end to end and fix round 1.

import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../../../../src/context/index.ts";
import { local, str } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet, type Host } from "../../../../src/host/index.ts";
import type { ChordHost } from "../../../../src/host/internal.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { createPlugins, type PluginError } from "../../../../src/node/plugins/index.ts";
import { transported } from "../../../support/links.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	flushed,
	rejection,
	settledHeap,
	valuesOf,
} from "../../../support/observation.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import { jsLiteral } from "../../js-literal.ts";
import {
	gitRepository,
	HOST_PACKAGES,
	kindsOf,
	settleFileEvents,
	tempRoot,
	writeFiles,
	writePackage,
	writePlugin,
} from "../support.ts";
import { component, failedNames, Index, itemPlugin, Notes, reportOf, Worker } from "./plugins-test-support.ts";

describe("installs through the component", () => {
	it("clears the plugin's install mark and dirties it", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		const tools = await tempRoot();
		await writeFiles(tools, { "npm.mjs": "process.exit(0);" });
		const reported: unknown[] = [];
		const plugins = createPlugins(
			{
				roots: [root],
				kinds: kindsOf(HOST_PACKAGES),
				install: { npmCommand: [process.execPath, join(tools, "npm.mjs")] },
				onError: (error) => reported.push(error),
			},
			context,
		);
		await settleFileEvents();
		await plugins.build([], context);
		await writeFile(
			join(root, "a", "package.json"),
			JSON.stringify({ name: "@test/a", type: "module", dependencies: {} }),
		);
		await waitFor(() => expect(plugins.state.value).toMatchObject({ install: ["@test/a"] }));
		await plugins.installDependencies("@test/a", context);
		expect(plugins.state.value).toMatchObject({ install: [], dirty: ["@test/a"] });
		expect(reported).toEqual([]);
		plugins.close();
	});
});

describe("the app's API, required roots and installs (slice 12 §1, §5)", () => {
	it("checks plugins' imports against the app's API, and its required root makes load reject", async () => {
		const app = await tempRoot();
		const user = await tempRoot();
		const facet = (version: string) =>
			`import { defineFacet } from "@acme/app/${version}";\nexport default defineFacet(() => {});`;
		await writePlugin(app, "core", "@test/core", { "worker.ts": facet("v3") });
		await writePlugin(app, "old", "@test/old", { "worker.ts": facet("v1") });
		await writePlugin(user, "mine", "@test/mine", { "worker.ts": facet("v1") });
		const modules = { "@acme/app/v3": { defineFacet } };
		const plugins = createPlugins(
			{
				roots: [{ path: app, required: true }, user],
				api: { name: "@acme/app", versions: ["v3"] },
				kinds: kindsOf(modules),
				onError: () => {},
			},
			context,
		);
		const host = createHost({ onError: () => {} });
		const error = await rejection(plugins.load(host, { kind: "worker", core: [], modules }, context));
		expect(error).toMatchObject({ name: "PluginError" });
		expect((error as PluginError).required.map(({ plugin }) => plugin)).toEqual(["@test/old"]);
		expect((error as PluginError).failed.map(({ plugin }) => plugin).sort()).toEqual(["@test/mine", "@test/old"]);
		expect(String((error as PluginError).required[0]!.error)).toContain(
			'"@acme/app/v1": @acme/app/v1 is not available: this app provides v3',
		);
		await host.close(context);
		plugins.close();
	});

	it("rejects load when a required root is missing, holds a broken package or loses a name to an earlier root (Opus M3)", async () => {
		const facet = 'import { defineFacet } from "@nycode/chord";\nexport default defineFacet(() => {});';
		const broken = await tempRoot();
		await writePlugin(broken, "core", "@app/core", { "server.ts": facet });
		await writeFile(join(broken, "core", "package.json"), "{ not json");
		const user = await tempRoot();
		const app = await tempRoot();
		await writePlugin(user, "core", "@app/core", { "server.ts": facet });
		await writePlugin(app, "core", "@app/core", { "server.ts": facet });
		const cases = [
			{ roots: [{ path: broken, required: true }], problem: /package\.json: / },
			{ roots: [{ path: join(broken, "missing"), required: true }], problem: /the required root does not exist/ },
			{ roots: [user, { path: app, required: true }], problem: /plugin "@app\/core" is in .* already/ },
		];
		for (const { roots, problem } of cases) {
			const plugins = createPlugins({ roots, kinds: kindsOf(HOST_PACKAGES), onError: () => {} }, context);
			const host = createHost({ onError: () => {} });
			const error = await rejection(
				plugins.load(host, { kind: "server", core: [], modules: HOST_PACKAGES }, context),
			);
			expect(error).toMatchObject({ name: "PluginError" });
			expect((error as PluginError).problems.map(({ error: why }) => why)).toEqual([expect.stringMatching(problem)]);
			await host.close(context);
			plugins.close();
		}
	});

	it("installs a plugin into one of its roots and marks set; refuses a directory that is no root", async () => {
		const root = await tempRoot();
		const repository = await gitRepository(
			"hello",
			{ "package.json": JSON.stringify({ name: "@bob/hello" }), "worker.ts": "export default { setup: () => {} };" },
			"v1",
		);
		const tools = await tempRoot();
		await writeFiles(tools, { "npm.mjs": "process.exit(0);" });
		const plugins = createPlugins(
			{
				roots: [root],
				kinds: kindsOf(HOST_PACKAGES),
				install: { npmCommand: [process.execPath, join(tools, "npm.mjs")] },
				onError: () => {},
			},
			context,
		);
		await plugins.build([], context);
		expect(await plugins.installPlugin({ kind: "git", git: repository.url, ref: "v1" }, root, context)).toEqual([
			"@bob/hello",
		]);
		expect(plugins.state.value).toMatchObject({ set: true });
		const built = await plugins.build([], context);
		expect(Object.keys(built.plugins)).toEqual(["@bob/hello"]);
		expect(
			await rejection(plugins.installPlugin({ kind: "git", git: repository.url, ref: "v1" }, tools, context)),
		).toMatchObject({
			message: `plugins.installPlugin: ${tools} is not one of the roots`,
		});
		plugins.close();
	});
});

describe("plugins whose files move, and removed plugins (slice 12 fix round 2, Sol)", () => {
	it("rebuilds a single-file plugin that gains a same-named directory (the directory wins) without being named", async () => {
		const root = await tempRoot();
		const facet = (label: string) =>
			[
				'import { constant, defineFacet, local, str } from "@nycode/chord";',
				'const Item = local("test.hello", { version: 1, params: {}, members: { label: str() } });',
				`export default defineFacet((host) => host.serve(Item, () => ({ label: constant(${jsLiteral(label)}) })));`,
			].join("\n");
		await writeFiles(root, { "hello.worker.ts": facet("from a file") });
		const { plugins } = await component(root);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		const Hello = local("test.hello", { version: 1, params: {}, members: { label: str() } });
		expect((await host.get(Hello, {}, context)).label.value).toBe("from a file");
		await writePlugin(root, "hello", "hello", { "worker.ts": facet("from a directory") });
		await waitFor(() => expect(plugins.state.value.set).toBe(true));
		const built = await plugins.build([], context);
		expect(Object.keys(built.plugins)).toEqual(["hello"]);
		await plugins.rollout([plugins.step("worker", host)], built, context);
		expect((await host.get(Hello, {}, context)).label.value).toBe("from a directory");
		await host.close(context);
		plugins.close();
	});

	it("forgets what a removed plugin's builds read: a change there no longer dirties it", async () => {
		const root = await tempRoot();
		await writePlugin(root, "contracts", "@test/contracts", { "contract.ts": "export const c = 1;" });
		await writePlugin(root, "user", "@test/user", {
			"worker.ts": 'import { c } from "../contracts/contract.ts";\nexport default { setup: () => c };',
		});
		const { plugins } = await component(root);
		await plugins.build(["@test/user"], context);
		await rm(join(root, "user"), { recursive: true });
		await waitFor(() => expect(plugins.state.value).toMatchObject({ set: true }));
		// The removal rolled out (no host here): its mark clears.
		await plugins.rollout([], await plugins.build([], context), context);
		expect(plugins.state.value.dirty).toEqual([]);
		await writeFile(join(root, "contracts", "contract.ts"), "export const c = 2;");
		await waitFor(() => expect(plugins.state.value.dirty).toContain("@test/contracts"));
		expect(plugins.state.value.dirty).not.toContain("@test/user");
		plugins.close();
	});
});

describe("GC", () => {
	it("collects old facets over 200 reloads; the heap stays flat after warm-up", async () => {
		const root = await tempRoot();
		const made: WeakRef<object>[] = [];
		const probe = { made: (closure: object) => void made.push(new WeakRef(closure)) };
		const source = (label: string) =>
			[
				'import { constant, defineFacet, local, str } from "@nycode/chord";',
				'import { made } from "@test/probe";',
				'const Item = local("test.gc", { version: 1, params: {}, members: { label: str() } });',
				// A closure per evaluation, which only this evaluation's code holds.
				`const state = { label: ${JSON.stringify(label)}, big: new Array(10_000).fill(${JSON.stringify(label)}) };`,
				"made(state);",
				"export default defineFacet((host) => host.serve(Item, () => ({ label: constant(state.label) })));",
			].join("\n");
		await writePlugin(root, "gc", "@test/gc", { "worker.ts": source("a") });
		const modules = { ...HOST_PACKAGES, "@test/probe": probe };
		const plugins = createPlugins({ roots: [root], kinds: kindsOf(modules), onError: () => {} }, context);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules }, context);
		const first = await plugins.build(["@test/gc"], context);
		await writeFiles(join(root, "gc"), { "worker.ts": source("b") });
		const second = await plugins.build(["@test/gc"], context);
		const reload = async (count: number) => {
			for (let i = 0; i < count; i++) await plugins.reload(host, i % 2 === 0 ? second : first, context);
		};
		await reload(20);
		const warm = await settledHeap();
		await reload(200);
		const after = await settledHeap();
		expect(after - warm).toBeLessThan(2 * 1024 * 1024);
		await expectCollected(...made.slice(0, made.length - 2));
		await host.close(context);
		plugins.close();
	});
});

describe("end to end: a server and a worker", () => {
	it("loads plugin directories, rolls an edit out (server, then worker), and keeps a broken edit old on both", async () => {
		type P = { readonly kind: "server" } | { readonly kind: "worker" };
		const root = await tempRoot(["contracts", "notes"]);
		const { plugins } = await component(root);
		const [up, down] = memoryLinkPair();
		const worker = createHost<P>({ address: Worker(), principal: { kind: "worker" }, onError: () => {} });
		worker.connect(up, { principal: { kind: "server" } }, context);
		const server = createHost<P>({ principal: { kind: "server" }, onError: () => {} });
		server.route(
			Worker,
			{ authorize: () => true, resolve: async () => ({ link: down, principal: { kind: "worker" } }) },
			context,
		);
		await plugins.load(worker, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		await plugins.load(server, { kind: "server", core: [], modules: HOST_PACKAGES }, context);
		const notes = await server.get(Notes, {}, context);
		const index = await server.get(Index, {}, context);
		expect([notes.label.value, index.label.value]).toEqual(["v1", "v1"]);
		await notes.add(context);
		const frames = changesOf(await notes.label.watch(context));
		const steps = [plugins.step("server", server as Host<P>), plugins.step("worker", worker as Host<P>)];

		await writeFile(join(root, "notes", "label.ts"), 'export const label = "v2";\n');
		await waitFor(() => expect(plugins.state.value).toMatchObject({ dirty: ["@test/notes"] }));
		const rolled = await plugins.rollout(steps, await plugins.build(plugins.state.value.dirty, context), context);
		expect(
			rolled.steps.map(({ name, hosts }) => [name, reportOf(hosts).plugins.changed, reportOf(hosts).objects]),
		).toEqual([
			["server", ["@test/notes"], [{ object: "test.index", kind: "restarted" }]],
			["worker", ["@test/notes"], [{ object: "test.notes", kind: "restarted" }]],
		]);
		await transported();
		await delivered();
		expect(valuesOf(frames)).toEqual(["v2"]);
		expect([notes.label.value, notes.count.value, index.label.value]).toEqual(["v2", 1, "v2"]);
		expect(plugins.state.value).toMatchObject({ dirty: [] });

		await writeFile(join(root, "notes", "label.ts"), "export const label = ;\n");
		await waitFor(() => expect(plugins.state.value).toMatchObject({ dirty: ["@test/notes"] }));
		const broken = await plugins.rollout(steps, await plugins.build(plugins.state.value.dirty, context), context);
		expect(broken.steps.map(({ name, hosts }) => [name, failedNames(reportOf(hosts))])).toEqual([
			["server", ["@test/notes"]],
			["worker", ["@test/notes"]],
		]);
		await transported();
		expect([notes.label.value, index.label.value, notes.state.value]).toEqual(["v2", "v2", { kind: "live" }]);
		expect(plugins.state.value).toMatchObject({ dirty: ["@test/notes"] });
		await server.close(context);
		await worker.close(context);
		plugins.close();
	});
});

describe("fix round 1", () => {
	it("serializes reloads of one host: two started together keep both changes (Astra, Sol, Opus S1)", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		await itemPlugin(root, "b", "b1");
		const { plugins } = await component(root);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		await itemPlugin(root, "a", "a2");
		const builtA = await plugins.build(["@test/a"], context);
		await itemPlugin(root, "b", "b2");
		const builtB = await plugins.build(["@test/b"], context);
		const reports = await Promise.all([plugins.reload(host, builtA, context), plugins.reload(host, builtB, context)]);
		expect(reports.map(({ plugins: { changed } }) => changed)).toEqual([["@test/a"], ["@test/b"]]);
		const label = async (dir: string) =>
			(await host.get(local(`test.${dir}`, { version: 1, params: {}, members: { label: str() } }), {}, context))
				.label.value;
		expect([await label("a"), await label("b")]).toEqual(["a2", "b2"]);
		await host.close(context);
		plugins.close();
	});

	it("applies the removals of the build it was given, never a later discovery's (Astra)", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		await itemPlugin(root, "b", "b1");
		const { plugins } = await component(root);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		await itemPlugin(root, "a", "a2");
		const first = await plugins.build(["@test/a"], context);
		await rm(join(root, "b"), { recursive: true });
		await waitFor(() => expect(plugins.state.value).toMatchObject({ set: true }));
		const later = await plugins.build([], context);
		expect([first.removed, later.removed]).toEqual([[], ["@test/b"]]);
		const report = await plugins.reload(host, first, context);
		expect(report.plugins).toEqual({ added: [], changed: ["@test/a"], removed: [] });
		expect((await plugins.reload(host, later, context)).plugins.removed).toEqual(["@test/b"]);
		await host.close(context);
		plugins.close();
	});

	it("adopts what a reload committed when its wait aborts after the commit: a later reload keeps it (Astra)", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		await itemPlugin(root, "b", "b1");
		const { plugins } = await component(root);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		const Item = local("test.a", { version: 1, params: {}, members: { label: str() } });
		const item = await host.get(Item, {}, context);
		await itemPlugin(root, "a", "a2");
		const first = await plugins.build(["@test/a"], context);
		// The abort lands right after the reload's commit (its publication batch), while it waits for its report.
		const { batch } = host as ChordHost;
		const commit = batch.commit.bind(batch);
		const controller = new AbortController();
		const aborting = withAbortSignal(controller.signal, context);
		const hook = vi.spyOn(batch, "commit").mockImplementation((adopt, ctx) => {
			commit(adopt, ctx);
			if (ctx === aborting) controller.abort();
		});
		expect(await rejection(plugins.reload(host, first, aborting))).toMatchObject({
			code: "aborted",
			details: { committed: { added: [], changed: ["@test/a"], removed: [], failed: [] } },
		});
		hook.mockRestore();
		// Restarted: the new attempt goes live once the old one ended.
		await flushed();
		expect(item.label.value).toBe("a2");
		await itemPlugin(root, "b", "b2");
		await plugins.reload(host, await plugins.build(["@test/b"], context), context);
		await flushed();
		expect(item.label.value).toBe("a2");
		await host.close(context);
		plugins.close();
	});

	it("leaves a plugin out of a host whose kind its rebuilt facets no longer have (Opus recheck R1)", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		const { plugins } = await component(root);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		// The plugin keeps a server facet only.
		await rm(join(root, "a", "worker.ts"));
		await writeFiles(join(root, "a"), {
			"server.ts": 'import { defineFacet } from "@nycode/chord";\nexport default defineFacet(() => {});',
		});
		await waitFor(() => expect(plugins.state.value).toMatchObject({ set: true }));
		const built = await plugins.build(["@test/a"], context);
		expect(built.removed).toEqual([]);
		expect((await plugins.reload(host, built, context)).plugins).toEqual({
			added: [],
			changed: [],
			removed: ["@test/a"],
		});
		await host.close(context);
		plugins.close();
	});

	it("reloads a structured clone of a build as the build itself: it is plain data (Astra)", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		const { plugins } = await component(root);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		const item = await host.get(local("test.a", { version: 1, params: {}, members: { label: str() } }), {}, context);
		await itemPlugin(root, "a", "a2");
		await waitFor(() => expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] }));
		const built = await plugins.build(["@test/a"], context);
		expect((await plugins.reload(host, structuredClone(built), context)).plugins.changed).toEqual(["@test/a"]);
		await flushed();
		expect(item.label.value).toBe("a2");
		// The marks clear only through the build object itself (a copy carries no snapshot).
		const result = await plugins.rollout([plugins.step("worker", host)], structuredClone(built), context);
		expect(result.stopped).toBeUndefined();
		expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] });
		await host.close(context);
		plugins.close();
	});

	it("reads a changed package.json again at the next build: a new dependency is accepted (Astra, Sol)", async () => {
		const root = await tempRoot();
		const tools = await tempRoot();
		await writeFiles(tools, { "npm.mjs": "process.exit(0);" });
		const dir = await writePlugin(root, "a", "@test/a", {
			"worker.ts": 'import { label } from "./helper.ts";\nexport default { setup: () => {}, label };',
			"helper.ts": 'export const label = "old";',
		});
		await settleFileEvents();
		const plugins = createPlugins(
			{
				roots: [root],
				kinds: kindsOf(HOST_PACKAGES),
				install: { npmCommand: [process.execPath, join(tools, "npm.mjs")] },
				onError: () => {},
			},
			context,
		);
		await settleFileEvents();
		expect((await plugins.build([], context)).facets.map(({ kind }) => kind)).toEqual(["script"]);
		await writeFiles(dir, {
			"package.json": JSON.stringify({ name: "@test/a", type: "module", dependencies: { "new-dep": "1.0.0" } }),
		});
		await waitFor(() => expect(plugins.state.value).toMatchObject({ install: ["@test/a"] }));
		await writePackage(dir, "new-dep", { "index.js": 'exports.label = "new";' });
		await writeFiles(dir, { "helper.ts": 'export { label } from "new-dep";' });
		await plugins.installDependencies("@test/a", context);
		expect(plugins.state.value).toMatchObject({ set: false });
		const built = await plugins.build(["@test/a"], context);
		expect(built.facets).toEqual([expect.objectContaining({ kind: "script", plugin: "@test/a" })]);
		expect(plugins.discovery.plugins[0]!.dependencies).toEqual(["new-dep"]);
		plugins.close();
	});
});

describe("the reload queues and garbage collection", () => {
	it("lets a rejected new facet go once its report is dropped, the kept old one live (Sol)", async () => {
		const root = await tempRoot();
		const made: WeakRef<object>[] = [];
		const probe = { made: (value: object) => made.push(new WeakRef(value)) };
		const source = (bad: boolean) =>
			[
				'import { constant, defineFacet, int, local } from "@nycode/chord";',
				'import { made } from "@test/probe";',
				`const state = { bad: ${bad}, big: new Array(10000).fill("payload") };`,
				"made(state);",
				'const Type = local("test.failed-gc", { version: 1, params: {}, members: { n: int() } });',
				"export default defineFacet((h) => {",
				'\tif (state.bad) throw new Error("bad setup");',
				"\th.serve(Type, () => ({ n: constant(state.big.length) }));",
				"});",
			].join("\n");
		const dir = await writePlugin(root, "failed", "@test/failed", { "worker.ts": source(false) });
		const modules = { ...HOST_PACKAGES, "@test/probe": probe };
		const plugins = createPlugins({ roots: [root], kinds: kindsOf(modules), onError: () => {} }, context);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules }, context);
		await writeFiles(dir, { "worker.ts": source(true) });
		const built = await plugins.build(["@test/failed"], context);
		// The report (its failure's error holds the new facet's closure) is dropped here; the queues must not keep it.
		expect((await plugins.reload(host, built, context)).failed.map(({ plugin }) => plugin)).toEqual(["@test/failed"]);
		await expectCollected(made[1]!);
		expect(made[0]!.deref()).toBeDefined();
		await host.close(context);
		plugins.close();
	});
});
