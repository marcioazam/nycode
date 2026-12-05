// Per plugin at startup and reload, rollout and apply.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../../../../src/context/index.ts";
import { local, str } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet, type ReloadReport } from "../../../../src/host/index.ts";
import type { RolloutHost, RolloutStep } from "../../../../src/node/plugins/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { rejection } from "../../../support/observation.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import { HOST_PACKAGES, settleFileEvents, tempRoot, writeFiles, writePlugin } from "../support.ts";
import { component, failedNames, Item, itemPlugin, itemSource } from "./plugins-test-support.ts";

describe("per plugin at startup", () => {
	it("leaves out a plugin whose build fails, whose evaluation throws or whose setup throws; loads the others and core", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "good", "good");
		await writePlugin(root, "syntax", "@test/syntax", { "worker.ts": "export default {" });
		await writePlugin(root, "throws", "@test/throws", {
			"worker.ts": 'throw new Error("at import");\nexport default {};',
		});
		await writePlugin(root, "setup", "@test/setup", {
			"worker.ts":
				'import { defineFacet } from "@nycode/chord";\nexport default defineFacet(() => { throw new Error("in setup"); });',
		});
		const { plugins } = await component(root);
		const host = createHost({ onError: () => {} });
		const core = defineFacet((h) => h.serve(Item, () => ({ label: constant("core") })));
		const report = await plugins.load(
			host,
			{ kind: "worker", core: [{ name: "@app/core", facet: core }], modules: HOST_PACKAGES },
			context,
		);
		expect(report.failed.map(({ plugin, error }) => [plugin, (error as Error).message])).toEqual([
			[
				"@test/syntax",
				expect.stringMatching(/^plugin "@test\/syntax": its worker facet failed to build:\nworker\.ts:1:/),
			],
			["@test/throws", "at import"],
			["@test/setup", 'plugin "@test/setup": in setup'],
		]);
		const Good = local("test.good", { version: 1, params: {}, members: { label: str() } });
		expect((await host.get(Good, {}, context)).label.value).toBe("good");
		expect((await host.get(Item, {}, context)).label.value).toBe("core");
		await host.close(context);
		plugins.close();
	});
});

describe("per plugin at reload", () => {
	/** A host loaded with plugins `a`, `b` and `c` (worker facets), and the component. */
	async function loaded() {
		const root = await tempRoot();
		for (const dir of ["a", "b", "c"]) await itemPlugin(root, dir, `${dir}1`);
		const { plugins } = await component(root);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		const label = async (dir: string) =>
			(await host.get(local(`test.${dir}`, { version: 1, params: {}, members: { label: str() } }), {}, context))
				.label.value;
		return { root, plugins, host, label };
	}

	it("rebuilds one plugin of three: only it changes; the others are passed as the same facets, untouched", async () => {
		const { root, plugins, host, label } = await loaded();
		await itemPlugin(root, "b", "b2");
		const built = await plugins.build(["@test/b"], context);
		expect(built.facets.map(({ plugin, facet }) => [plugin, facet])).toEqual([["@test/b", "worker"]]);
		const report = await plugins.reload(host, built, context);
		expect(report.plugins).toEqual({ added: [], changed: ["@test/b"], removed: [] });
		expect(report.objects).toEqual([{ object: "test.b", kind: "restarted" }]);
		expect([await label("a"), await label("b"), await label("c")]).toEqual(["a1", "b2", "c1"]);
		// Built again unchanged: the same digest, nothing reloaded.
		const again = await plugins.reload(host, await plugins.build(["@test/b"], context), context);
		expect(again.plugins).toEqual({ added: [], changed: [], removed: [] });
		await host.close(context);
		plugins.close();
	});

	it("keeps the loaded facet of a plugin whose build fails or whose evaluation throws; the others apply", async () => {
		const { root, plugins, host, label } = await loaded();
		await writeFiles(join(root, "a"), { "worker.ts": "export default {" });
		await writeFiles(join(root, "b"), { "worker.ts": 'throw new Error("at import");\nexport default {};' });
		await itemPlugin(root, "c", "c2");
		const report = await plugins.reload(
			host,
			await plugins.build(["@test/a", "@test/b", "@test/c"], context),
			context,
		);
		expect(report.plugins).toEqual({ added: [], changed: ["@test/c"], removed: [] });
		expect(failedNames(report)).toEqual(["@test/a", "@test/b"]);
		expect([await label("a"), await label("b"), await label("c")]).toEqual(["a1", "b1", "c2"]);
		await host.close(context);
		plugins.close();
	});

	it("adds a plugin discovered since, removes one no longer there; an added plugin that fails is left out", async () => {
		const { root, plugins, host, label } = await loaded();
		await itemPlugin(root, "d", "d1");
		await writePlugin(root, "e", "@test/e", { "worker.ts": "export default {" });
		await rm(join(root, "c"), { recursive: true });
		await waitFor(() => expect(plugins.state.value).toMatchObject({ set: true }));
		const built = await plugins.build([], context);
		expect(built.removed).toEqual(["@test/c"]);
		const report = await plugins.reload(host, built, context);
		expect(report.plugins).toEqual({ added: ["@test/d"], changed: [], removed: ["@test/c"] });
		expect(failedNames(report)).toEqual(["@test/e"]);
		expect(await label("d")).toBe("d1");
		await host.close(context);
		plugins.close();
	});

	it("discovers again for a named plugin the watcher has not reported yet: removed, or new", async () => {
		const { root, plugins, host } = await loaded();
		// Built in the same tick as the change, before any file event can arrive: the watcher has marked nothing yet.
		rmSync(join(root, "c"), { recursive: true });
		const removed = await plugins.build(["@test/c"], context);
		expect(removed.removed).toEqual(["@test/c"]);
		expect(Object.keys(removed.plugins)).toEqual([]);
		expect((await plugins.reload(host, removed, context)).plugins.removed).toEqual(["@test/c"]);
		await settleFileEvents();
		mkdirSync(join(root, "f"));
		writeFileSync(join(root, "f", "package.json"), JSON.stringify({ name: "@test/f", type: "module" }));
		writeFileSync(join(root, "f", "worker.ts"), itemSource("f", "f1"));
		const added = await plugins.build(["@test/f"], context);
		expect(Object.keys(added.plugins)).toEqual(["@test/f"]);
		expect((await plugins.reload(host, added, context)).plugins.added).toEqual(["@test/f"]);
		await host.close(context);
		plugins.close();
	});

	it("keeps a consumer edited together with a provider whose new build fails (the closure rule through builds)", async () => {
		const root = await tempRoot();
		const provider = (version: number) =>
			[
				'import { constant, defineFacet, local, int } from "@nycode/chord";',
				`export const P = local("test.provider", { version: ${version}, params: {}, members: { n: int() } });`,
				`export default defineFacet((host) => host.serve(P, () => ({ n: constant(${version}) })));`,
			].join("\n");
		const consumer = (version: number) =>
			[
				'import { defineFacet, local, int, str } from "@nycode/chord";',
				`const P = local("test.provider", { version: ${version}, params: {}, members: { n: int() } });`,
				'const C = local("test.consumer", { version: 1, params: {}, members: { label: str() } });',
				`export default defineFacet((host) => host.serve(C, (_, self) => ({ label: self.derive([self.get(P, {}).n], ([n]) => "v${version} " + n) })));`,
			].join("\n");
		await writePlugin(root, "provider", "@test/provider", { "worker.ts": provider(1) });
		await writePlugin(root, "consumer", "@test/consumer", { "worker.ts": consumer(1) });
		const { plugins } = await component(root);
		const host = createHost({ onError: () => {} });
		await plugins.load(host, { kind: "worker", core: [], modules: HOST_PACKAGES }, context);
		const C = local("test.consumer", { version: 1, params: {}, members: { label: str() } });
		const shown = await host.get(C, {}, context);
		await writeFiles(join(root, "provider"), { "worker.ts": `${provider(2)}\nexport const broken = ;` });
		await writeFiles(join(root, "consumer"), { "worker.ts": consumer(2) });
		const report = await plugins.reload(
			host,
			await plugins.build(["@test/provider", "@test/consumer"], context),
			context,
		);
		expect(failedNames(report)).toEqual(["@test/provider", "@test/consumer"]);
		expect((report.failed[1]!.error as Error).message).toBe(
			'plugin "@test/consumer": needs test.provider v2, which plugin "@test/provider" serves on its old code',
		);
		expect(shown.label.value).toBe("v1 1");
		await host.close(context);
		plugins.close();
	});
});

describe("rollout", () => {
	/** A step recording its name into `order`, answering `report` for one host (or `hosts`), or rejecting with `error`. */
	const step = (
		name: string,
		order: string[],
		outcome: { report?: ReloadReport; hosts?: readonly RolloutHost[]; error?: Error },
		kinds: readonly string[] = ["worker"],
	): RolloutStep => ({
		name,
		kinds,
		reload: async () => {
			order.push(name);
			if (outcome.error !== undefined) throw outcome.error;
			return { hosts: outcome.hosts ?? [{ kind: "reloaded", host: name, report: outcome.report! }] };
		},
	});
	const report = (failed: readonly string[]): ReloadReport => ({
		plugins: { added: [], changed: [], removed: [] },
		failed: failed.map((plugin) => ({ plugin, error: new Error("x") })),
		objects: [],
	});

	it("runs the steps in order, clears the marks of plugins applied on every step, keeps a plugin failed on any", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		await itemPlugin(root, "b", "b1");
		const { plugins } = await component(root);
		await plugins.build([], context);
		await writeFile(join(root, "a", "worker.ts"), "// a\n");
		await writeFile(join(root, "b", "worker.ts"), "// b\n");
		await waitFor(() => expect(plugins.state.value).toMatchObject({ dirty: ["@test/a", "@test/b"] }));
		const built = await plugins.build(["@test/a", "@test/b"], context);
		const order: string[] = [];
		const result = await plugins.rollout(
			[step("server", order, { report: report([]) }), step("worker", order, { report: report(["@test/b"]) })],
			built,
			context,
		);
		expect([order, result.stopped, result.steps.map(({ name }) => name)]).toEqual([
			["server", "worker"],
			undefined,
			["server", "worker"],
		]);
		expect(plugins.state.value).toMatchObject({ dirty: ["@test/b"] });
		plugins.close();
	});

	it("counts a host's error as the step's built plugins failing there; a host stopped cleanly dirties nothing (D12)", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		await itemPlugin(root, "b", "b1");
		const { plugins } = await component(root);
		await plugins.build([], context);
		await writeFile(join(root, "a", "worker.ts"), "// a\n");
		await waitFor(() => expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] }));
		const stopped: RolloutHost[] = [{ kind: "stopped", host: "session|S1" }];
		await plugins.rollout(
			[step("workers", [], { hosts: stopped })],
			await plugins.build(["@test/a"], context),
			context,
		);
		expect(plugins.state.value).toMatchObject({ dirty: [] });
		await writeFile(join(root, "a", "worker.ts"), "// a again\n");
		await waitFor(() => expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] }));
		const crashed: RolloutHost[] = [
			{ kind: "reloaded", host: "session|S1", report: report([]) },
			{ kind: "failed", host: "session|S2", error: new Error("crashed") },
		];
		const result = await plugins.rollout(
			[step("workers", [], { hosts: crashed })],
			await plugins.build(["@test/a"], context),
			context,
		);
		expect(result.steps).toEqual([{ name: "workers", hosts: crashed }]);
		expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] });
		plugins.close();
	});

	it("keeps dirty a plugin whose built kind no step shipped", async () => {
		const root = await tempRoot();
		await writePlugin(root, "a", "@test/a", { "worker.ts": "export default { setup: () => {} };", "server.ts": "" });
		const { plugins } = await component(root);
		await plugins.build([], context);
		await writeFile(join(root, "a", "worker.ts"), "export default { setup: () => {} }; // edited\n");
		await waitFor(() => expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] }));
		const built = await plugins.build(["@test/a"], context);
		await plugins.rollout([step("worker", [], { report: report([]) })], built, context);
		expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] });
		await plugins.rollout(
			[step("worker", [], { report: report([]) }), step("server", [], { report: report([]) }, ["server"])],
			built,
			context,
		);
		expect(plugins.state.value).toMatchObject({ dirty: [] });
		plugins.close();
	});

	it("stops at a step that rejects, clearing no mark; a change during the build keeps its mark", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		const { plugins } = await component(root);
		await plugins.build([], context);
		await writeFile(join(root, "a", "worker.ts"), "// 1\n");
		await waitFor(() => expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] }));
		const built = await plugins.build(["@test/a"], context);
		const order: string[] = [];
		const stopped = await plugins.rollout(
			[step("server", order, { error: new Error("closed") }), step("worker", order, { report: report([]) })],
			built,
			context,
		);
		expect([order, stopped.stopped?.step, (stopped.stopped?.error as Error).message]).toEqual([
			["server"],
			"server",
			"closed",
		]);
		expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] });
		// Saved again after the build: applied, the mark stays (the build did not include the new content).
		const later = await plugins.build(["@test/a"], context);
		await writeFile(join(root, "a", "worker.ts"), "// 2\n");
		await waitFor(async () => {
			await plugins.rollout([step("server", [], { report: report([]) })], later, context);
			expect(plugins.state.value).toMatchObject({ dirty: ["@test/a"] });
		});
		plugins.close();
	});
});

describe("apply (round 2 of the perf pass, ERNDL-1060)", () => {
	/** A step that waits for `held` once it began (`began` resolves), then reloads no host. */
	const heldStep = (began: () => void, held: Promise<void>): RolloutStep => ({
		name: "held",
		kinds: ["worker"],
		reload: async () => {
			began();
			await held;
			return { hosts: [] };
		},
	});

	it("builds and rolls out one apply at a time: a call starts its build once the previous apply ended", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		const { plugins } = await component(root);
		const began = Promise.withResolvers<void>();
		const held = Promise.withResolvers<void>();
		const first = plugins.apply([heldStep(began.resolve, held.promise)], context);
		await began.promise;
		const build = vi.spyOn(plugins, "build");
		const second = plugins.apply([], context);
		await new Promise((resolve) => setImmediate(resolve));
		expect(build).not.toHaveBeenCalled();
		held.resolve();
		expect((await first).stopped).toBeUndefined();
		expect((await second).stopped).toBeUndefined();
		expect(build).toHaveBeenCalledTimes(1);
		plugins.close();
	});

	it("lets a queued caller stop waiting (Astra): its apply builds nothing, the next one waits for the first", async () => {
		const root = await tempRoot();
		await itemPlugin(root, "a", "a1");
		const { plugins } = await component(root);
		const began = Promise.withResolvers<void>();
		const held = Promise.withResolvers<void>();
		const first = plugins.apply([heldStep(began.resolve, held.promise)], context);
		await began.promise;
		const build = vi.spyOn(plugins, "build");
		const controller = new AbortController();
		const second = plugins.apply([], withAbortSignal(controller.signal, context));
		controller.abort(new Error("the caller left"));
		expect(await rejection(second)).toMatchObject({ message: "the caller left" });
		const third = plugins.apply([], context);
		await new Promise((resolve) => setImmediate(resolve));
		expect(build).not.toHaveBeenCalled();
		held.resolve();
		await first;
		expect((await third).stopped).toBeUndefined();
		expect(build).toHaveBeenCalledTimes(1);
		plugins.close();
	});
});
