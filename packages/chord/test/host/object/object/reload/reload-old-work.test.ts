// Reload: old work finishing on old code, the drain bound, GC and handover.

import { describe, expect, it, vi } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context, withoutAbortSignal } from "../../../../../src/context/index.ts";
import { arr, evolve, int, local, method, obj, str } from "../../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../../src/documents/index.ts";
import { type Ctx, createHost, defineFacet, type Host, type Reference } from "../../../../../src/host/index.ts";
import { Attempt } from "../../../../../src/host/object/attempt.ts";
import { ChordObject } from "../../../../../src/host/object/object.ts";
import { defineJob } from "../../../../../src/jobs/index.ts";
import { defineRegistry } from "../../../../../src/registries/index.ts";
import { constant } from "../../../../../src/state/index.ts";
import { query } from "../../../../../src/store/queries/query.ts";
import { defineTable } from "../../../../../src/store/tables/table.ts";
import { loaded } from "../../../../support/hosts.ts";
import {
	delivered,
	expectCollected,
	fakeTimers,
	flushed,
	instancesOf,
	rejection,
} from "../../../../support/observation.ts";
import { memoryStore } from "../../../../support/stores.ts";
import { Dependent, Pure, reloadApp, servePure } from "../object-test-support.ts";

/** The provider of the old-work shapes: `work` reaches back into the plugin after its gate; `x` answers at once. */
const Provider = local("app.provider", {
	version: 1,
	params: {},
	members: { work: method(undefined, str()), x: method(undefined, str()) },
});

/** `Provider` raised by a reload: a new member, `accepts` keeping version 1. */
const ProviderV2 = evolve(Provider, (e) => e.addState("extra", str()));

/** `Dependent` raised by a reload: a new member, `accepts` keeping version 1. */
const DependentV2 = evolve(Dependent, (e) => e.addState("extra", str()));

/** A third object the shapes create or chain through: it holds the provider. */
const Third = local("app.third", { version: 1, params: { id: str() }, members: { ping: method(undefined, str()) } });

/** How a shape's plugin behaves: what `work` does after its gate, what `ping` does, which contracts the reload raises. */
type Shape = {
	readonly work: (ctx: Ctx, code: string) => Promise<string>;
	readonly ping?: (provider: Reference<typeof Provider>, ctx: Ctx, code: string) => Promise<string>;
	readonly slow?: (provider: Reference<typeof Provider>, ctx: Ctx, code: string) => Promise<string>;
	readonly raise?: "provider" | "both";
};

/** The shape's plugin at `code` (`v1`, then `v2` for the reload); `work` and `slow` first await `gates.shift()`. */
function shapePlugin(code: string, shape: Shape, gates: Promise<void>[]) {
	const raised = code !== "v1";
	const P = raised && shape.raise !== undefined ? ProviderV2 : Provider;
	const D = raised && shape.raise === "both" ? DependentV2 : Dependent;
	const extra = P === ProviderV2 ? { extra: constant("x") } : {};
	return defineFacet((h) => {
		h.serve(
			P as typeof Provider,
			() => ({
				...extra,
				work: async (ctx: Ctx) => {
					await gates.shift();
					return shape.work(ctx, code);
				},
				x: async () => `${code} x`,
			}),
			P === ProviderV2 ? { accepts: { 1: {} } } : {},
		);
		h.serve(
			D as typeof Dependent,
			(_, self) => {
				const provider = self.get(P as typeof Provider, {});
				return {
					...(D === DependentV2 ? { extra: constant("x") } : {}),
					ping: async (ctx: Ctx) => (shape.ping === undefined ? `${code} ping` : shape.ping(provider, ctx, code)),
					slow: async (ctx: Ctx) => {
						await gates.shift();
						return shape.slow === undefined ? `${code} slow` : shape.slow(provider, ctx, code);
					},
				};
			},
			D === DependentV2 ? { accepts: { 1: {} } } : {},
		);
		h.serve(Third, (_, self) => {
			self.get(P as typeof Provider, {});
			return { ping: async () => `${code} third` };
		});
	});
}

/**
 * Loads the shape, starts the provider's `work` (held at a gate), reloads to `v2` and opens the gate: resolves with
 * `work`'s answer (or its error's message) and how long it took after the gate opened.
 */
async function runShape(shape: Shape, options: { readonly before?: (host: Host) => Promise<void> } = {}) {
	const gates: Promise<void>[] = [];
	const gate = Promise.withResolvers<void>();
	const host = createHost({ onError: () => {} });
	await host.load([{ name: "@test/app", facet: shapePlugin("v1", shape, gates) }], context);
	const provider = await host.get(Provider, {}, context);
	await host.get(Dependent, {}, context);
	await options.before?.(host);
	gates.push(gate.promise);
	const work = provider.work(context).catch((error: Error) => `rejected: ${error.message}`);
	await flushed();
	await host.reload([{ name: "@test/app", facet: shapePlugin("v2", shape, gates) }], context);
	const opened = performance.now();
	gate.resolve();
	const answer = await work;
	const took = performance.now() - opened;
	await host.close(context);
	return { answer, took };
}

describe('reload: old work finishes on old code (decision "Reload restarts every affected object")', () => {
	it("a provider's running call reaches its dependent through ctx.get while both restart: no stall", async () => {
		const { answer, took } = await runShape({
			work: async (ctx, code) => `${code} work -> ${await (await ctx.get(Dependent, {})).ping(ctx)}`,
		});
		// The dependent's new attempt binds the provider's open old attempt (rule 5) and goes live.
		expect(answer).toBe("v1 work -> v2 ping");
		expect(took).toBeLessThan(1_000);
	});

	it("a chain of three: the work reaches an object whose new attempt needs the dependent, which needs the provider", async () => {
		const { answer } = await runShape({
			work: async (ctx, code) => `${code} work -> ${await (await ctx.get(Third, { id: "a" })).ping(ctx)}`,
		});
		expect(answer).toBe("v1 work -> v2 third");
	});

	it("re-entry: work → dependent → the provider again runs on the provider's old attempt", async () => {
		const { answer } = await runShape({
			work: async (ctx, code) => `${code} work -> ${await (await ctx.get(Dependent, {})).ping(ctx)}`,
			ping: async (provider, ctx, code) => `${code} ping -> ${await provider.x(ctx)}`,
		});
		expect(answer).toBe("v1 work -> v2 ping -> v1 x");
	});

	it("self re-entry: work → ctx.get of its own object runs on its old attempt", async () => {
		const { answer } = await runShape({
			work: async (ctx, code) => `${code} work -> ${await (await ctx.get(Provider, {})).x(ctx)}`,
		});
		expect(answer).toBe("v1 work -> v1 x");
	});

	it("mutual drains: the provider's call reaches the dependent while the dependent's call reaches the provider", async () => {
		const gates: Promise<void>[] = [];
		const shape: Shape = {
			work: async (ctx, code) => `${code} work -> ${await (await ctx.get(Dependent, {})).ping(ctx)}`,
			slow: async (provider, ctx, code) => `${code} slow -> ${await provider.x(ctx)}`,
		};
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@test/app", facet: shapePlugin("v1", shape, gates) }], context);
		const provider = await host.get(Provider, {}, context);
		const dependent = await host.get(Dependent, {}, context);
		const first = Promise.withResolvers<void>();
		const second = Promise.withResolvers<void>();
		gates.push(first.promise, second.promise);
		const work = provider.work(context);
		const slow = dependent.slow(context);
		await flushed();
		await host.reload([{ name: "@test/app", facet: shapePlugin("v2", shape, gates) }], context);
		second.resolve();
		first.resolve();
		expect(await slow).toBe("v1 slow -> v1 x");
		expect(await work).toMatch(/^v1 work -> v[12] ping$/);
		await host.close(context);
	});

	it("the reload raises the provider's version and the dependent's new code needs it: the work runs on the dependent's old attempt", async () => {
		const { answer, took } = await runShape({
			raise: "provider",
			work: async (ctx, code) => `${code} work -> ${await (await ctx.get(Dependent, {})).ping(ctx)}`,
		});
		// The dependent's successor waits for the provider's: its old attempt stays open for old work (rule 3).
		expect(answer).toBe("v1 work -> v1 ping");
		expect(took).toBeLessThan(1_000);
	});

	it("both versions raised (with accepts): old work's getter at the old version binds the dependent's open old attempt", async () => {
		const { answer } = await runShape({
			raise: "both",
			work: async (ctx, code) => `${code} work -> ${await (await ctx.get(Dependent, {})).ping(ctx)}`,
		});
		expect(answer).toBe("v1 work -> v1 ping");
	});

	it("old work asking for a version the new code dropped, with no old attempt serving it, fails at once", async () => {
		const Dropped = local("app.dropped", { version: 1, params: {}, members: { ping: method(undefined, str()) } });
		const Raised = local("app.dropped", {
			version: 2,
			params: {},
			members: { ping: method(undefined, str()), n: int() },
		});
		const app = (code: string, gate: Promise<void>) =>
			defineFacet((h) => {
				h.serve(Provider, () => ({
					work: async (ctx: Ctx) => {
						await gate;
						return (await ctx.get(Dropped, {})).ping(ctx);
					},
					x: async () => code,
				}));
				if (code === "v1") h.serve(Dropped, () => ({ ping: async () => "v1 ping" }));
				else h.serve(Raised, () => ({ ping: async () => "v2 ping", n: constant(0) }));
			});
		const gate = Promise.withResolvers<void>();
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@test/app", facet: app("v1", gate.promise) }], context);
		const provider = await host.get(Provider, {}, context);
		const work = rejection(provider.work(context));
		await flushed();
		await host.reload([{ name: "@test/app", facet: app("v2", gate.promise) }], context);
		const opened = performance.now();
		gate.resolve();
		// No object of the dropped version is open: old work never waits for a code update (rule 2).
		expect(await work).toMatchObject({ code: "contract_mismatch" });
		expect(performance.now() - opened).toBeLessThan(1_000);
		await host.close(context);
	});

	it("old work creating an object that did not exist: it starts on the new code and binds the provider's open old attempt", async () => {
		const { answer } = await runShape({
			work: async (ctx, code) => `${code} work -> ${await (await ctx.get(Third, { id: "fresh" })).ping(ctx)}`,
		});
		expect(answer).toBe("v1 work -> v2 third");
	});

	it("a root given the method's ctx (without its signal) is old work; one without it is new work", async () => {
		let host: Host | undefined;
		const viaRoot = (scope: (ctx: Ctx) => Context): Shape => ({
			work: async (ctx, code) => {
				const answer = await host!.root(async (root) => (await root.get(Provider, {})).x(root), scope(ctx));
				return `${code} work -> ${answer}`;
			},
		});
		const run = async (shape: Shape) => {
			const gates: Promise<void>[] = [];
			const gate = Promise.withResolvers<void>();
			host = createHost({ reloadDrainTimeout: 300, onError: () => {} });
			await host.load([{ name: "@test/app", facet: shapePlugin("v1", shape, gates) }], context);
			const provider = await host.get(Provider, {}, context);
			gates.push(gate.promise);
			const work = provider.work(context).catch((error: Error) => `rejected: ${error.message}`);
			await flushed();
			await host.reload([{ name: "@test/app", facet: shapePlugin("v2", shape, gates) }], context);
			gate.resolve();
			const answer = await work;
			await host.close(context);
			return answer;
		};
		expect(await run(viaRoot((ctx) => withoutAbortSignal(ctx)))).toBe("v1 work -> v1 x");
		// Without the ctx the root's call is new work: it waits for the provider's new attempt, which waits for this
		// call's drain, until the reload drain bound cuts the call.
		expect(await run(viaRoot(() => context))).toMatch(/^rejected: .*replaced by a reload/);
	});

	it("a call routed to an old attempt after its drain began joins the drain: it is not cut at the seal", async () => {
		const gates: Promise<void>[] = [];
		const long = Promise.withResolvers<void>();
		const shape: Shape = {
			raise: "provider",
			work: async (ctx, code) => `${code} work -> ${await (await ctx.get(Dependent, {})).slow(ctx)}`,
		};
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@test/app", facet: shapePlugin("v1", shape, gates) }], context);
		const provider = await host.get(Provider, {}, context);
		await host.get(Dependent, {}, context);
		const gate = Promise.withResolvers<void>();
		gates.push(gate.promise, long.promise);
		const work = provider.work(context);
		await flushed();
		await host.reload([{ name: "@test/app", facet: shapePlugin("v2", shape, gates) }], context);
		gate.resolve();
		// The dependent's old attempt runs the routed `slow` while its successor waits for the provider's.
		await new Promise((resolve) => setTimeout(resolve, 50));
		long.resolve();
		expect(await work).toBe("v1 work -> v1 slow");
		await host.close(context);
	});

	it("old work starts a job, writes documents and tables and reads a live query on the old code; the new factory runs after", async () => {
		const store = await memoryStore();
		const opened: string[] = [];
		const latch = Promise.withResolvers<void>();
		const Notes1 = defineDocument("notes", {
			schema: obj({ list: arr(str()) }),
			version: 1,
			initial: () => ({ list: [] }),
			persist: true,
			checkpointWhen: () => true,
		});
		const Notes2 = defineDocument("notes", {
			schema: obj({ list: arr(str()), count: int() }),
			version: 2,
			initial: () => ({ list: [], count: 0 }),
			migrate: (old) => ({ list: old.list as string[], count: (old.list as string[]).length }),
			persist: true,
			checkpointWhen: () => true,
		});
		const Job1 = defineJob("app.job", { version: 1, args: obj({ text: str() }), result: str() });
		const Job2 = defineJob("app.job", {
			version: 2,
			args: obj({ text: str(), priority: int() }),
			result: str(),
			accepts: { 1: { args: (old: { text: string }) => ({ ...old, priority: 0 }), result: (result) => result } },
		});
		const Items = defineTable("items", { version: 1, columns: { id: int(), text: str() }, key: ["id"] });
		const Store = local("app.store", {
			version: 1,
			params: {},
			members: {
				rows: arr(obj({ id: int(), text: str() })),
				work: method(undefined, str()),
				read: method(undefined, str()),
			},
		});
		const v1 = defineFacet((h) =>
			h.serve(Store, (_, self) => {
				self.open(
					async () => void opened.push("v1"),
					() => {},
				);
				const notes = self.document(Notes1);
				const job = self.job(Job1, { run: async ({ text }) => `v1 ran ${text}` });
				const items = self.table(Items);
				const rows = self.query(
					items,
					query(Items).orderBy((item) => item.id, "desc"),
					10,
				);
				return {
					rows,
					work: async (ctx: Ctx) => {
						await latch.promise;
						await notes.change((draft) => void draft.list.push("old"), ctx);
						await self.tx(async (tx) => tx.put(items, { id: 1, text: "old" }), ctx);
						const outcome = await (await job.start({ text: "a" }, ctx)).outcome(ctx);
						const result = outcome.kind === "done" ? outcome.result : outcome.error.kind;
						return `v1: ${notes.value.list.join(",")} | ${JSON.stringify(rows.value)} | ${result}`;
					},
					read: async () => `v1: ${JSON.stringify(notes.value)}`,
				};
			}),
		);
		const v2 = defineFacet((h) =>
			h.serve(Store, (_, self) => {
				self.open(
					async () => void opened.push("v2"),
					() => {},
				);
				const notes = self.document(Notes2);
				self.job(Job2, { run: async ({ text, priority }) => `v2 ran ${text} ${priority}` });
				const items = self.table(Items);
				return {
					rows: self.query(
						items,
						query(Items).orderBy((item) => item.id, "desc"),
						10,
					),
					work: async () => "v2",
					read: async () => `v2: ${JSON.stringify(notes.value)}`,
				};
			}),
		);
		const host = createHost({ store, onError: () => {} });
		await host.load([{ name: "@test/app", facet: v1 }], context);
		const reference = await host.get(Store, {}, context);
		const working = reference.work(context);
		await flushed();
		await host.reload([{ name: "@test/app", facet: v2 }], context);
		await flushed();
		expect(opened).toEqual(["v1"]);
		latch.resolve();
		expect(await working).toBe('v1: old | [{"id":1,"text":"old"}] | v1 ran a');
		expect(await reference.read(context)).toBe('v2: {"list":["old"],"count":1}');
		expect(opened).toEqual(["v1", "v2"]);
		await host.close(context);
		await store.close(context);
	});
});

describe("reload: the reload drain bound", () => {
	fakeTimers();

	it("cuts a call still running at reloadDrainTimeout (released), reports drain_timeout, then the new code serves", async () => {
		const stuck = Promise.withResolvers<void>();
		const { host, errors } = await loaded((h) => servePure(h, "v1", 1, [stuck.promise]), {
			reloadDrainTimeout: 2_000,
		});
		const pure = await host.get(Pure, {}, context);
		const old = rejection(pure.bump(context));
		await vi.advanceTimersByTimeAsync(0);
		await reloadApp(host, (h) => servePure(h, "v2", 10));
		await vi.advanceTimersByTimeAsync(1_999);
		expect(errors.map(({ kind }) => kind)).not.toContain("drain_timeout");
		await vi.advanceTimersByTimeAsync(1);
		expect(errors.map(({ kind }) => kind)).toContain("drain_timeout");
		expect(await old).toMatchObject({ code: "released" });
		await vi.advanceTimersByTimeAsync(0);
		expect(pure.label.value).toBe("v2");
		stuck.resolve();
		await host.close(context);
	});

	it("is at most closeTimeout", () => {
		const host = createHost({ closeTimeout: 1_000, reloadDrainTimeout: 5_000, onError: () => {} });
		expect((host as unknown as { readonly timeouts: { readonly reload: number } }).timeouts.reload).toBe(1_000);
	});
});

describe("reload: GC", () => {
	const attempts = instancesOf(Attempt, "activate");

	it("collects a restart's old attempt and its closures once it ended", async () => {
		const gate = Promise.withResolvers<void>();
		const { host } = await loaded((h) => servePure(h, "v1", 1, [gate.promise]));
		const pure = await host.get(Pure, {}, context);
		const old = pure.bump(context);
		const from = attempts.length - 1;
		await reloadApp(host, (h) => servePure(h, "v2", 1));
		gate.resolve();
		await old;
		await flushed();
		await expectCollected(attempts[from]!);
		expect(pure.state.value).toEqual({ kind: "live" });
		await host.close(context);
	});

	it("collects a removed type's objects, its provider, its registry entries and the old facet's code", async () => {
		const Names = defineRegistry<string, string[]>("app.names", { version: 1 });
		const objects = instancesOf(ChordObject, "remove");
		const host = createHost({ onError: () => {} });
		/** Loads the plugin; only the host keeps its facet. */
		const load = (): [WeakRef<object>, Promise<unknown>] => {
			const made = defineFacet((h, self) => {
				servePure(h, "v1", 1);
				h.serve(Names, { compose: (table) => table.map(({ value }) => value) });
				self.contribute(Names, "x");
			});
			return [new WeakRef(made), host.load([{ name: "@test/app", facet: made }], context)];
		};
		const [facet, loading] = load();
		await loading;
		await host.get(Pure, {}, context).then((pure) => pure.release());
		await host.reload([], context);
		await flushed();
		expect(objects).toHaveLength(1);
		await expectCollected(objects[0]!, facet);
		await host.close(context);
	});
});

describe("reload: a parked attempt's handover (fix round 1)", () => {
	it("keeps a dependency held only by a parked attempt alive through reload", async () => {
		const A = local("astra.a", { version: 1, params: {}, members: {} });
		const Dep = local("astra.dep", { version: 1, params: { id: int() }, members: {} });
		const Missing = local("astra.missing", { version: 1, params: {}, members: {} });
		let opens = 0;
		let closes = 0;
		const host = createHost({ onError: () => {} });
		const depFacet = defineFacet((h) =>
			h.serve(Dep, (_, self) => {
				self.open(
					async () => {
						opens++;
					},
					() => {
						closes++;
					},
				);
				return {};
			}),
		);
		const aFacet = () =>
			defineFacet((h) =>
				h.serve(A, (_, self) => {
					self.get(Dep, { id: 1 });
					self.get(Missing, {});
					return {};
				}),
			);
		await host.load(
			[
				{ name: "@astra/dep", facet: depFacet },
				{ name: "@astra/a", facet: aFacet() },
			],
			context,
		);
		await flushed();
		expect(opens).toBe(1);
		await host.reload(
			[
				{ name: "@astra/dep", facet: depFacet },
				{ name: "@astra/a", facet: aFacet() },
			],
			context,
		);
		await flushed();
		const counts = { opens, closes };
		await host.close(context);
		expect(counts).toEqual({ opens: 1, closes: 0 });
	});

	it("binds replacement requests before releasing the parked predecessor's", async () => {
		const A = local("sol.parked", { version: 1, params: {}, members: {} });
		const B = local("sol.native", { version: 1, params: { id: int() }, members: {} });
		const Missing = local("sol.missing", { version: 1, params: {}, members: {} });
		let opens = 0;
		let closes = 0;
		const b = defineFacet((h) =>
			h.serve(B, (_, self) => {
				self.open(
					async () => ++opens,
					() => {
						closes++;
					},
				);
				return {};
			}),
		);
		const a = () =>
			defineFacet((h) =>
				h.serve(A, (_, self) => {
					self.get(B, { id: 1 });
					self.get(Missing, {});
					return {};
				}),
			);
		const host = createHost({ onError: () => {} });
		try {
			await host.load(
				[
					{ name: "@sol/b", facet: b },
					{ name: "@sol/a", facet: a() },
				],
				context,
			);
			expect({ opens, closes }).toEqual({ opens: 1, closes: 0 });
			await host.reload(
				[
					{ name: "@sol/b", facet: b },
					{ name: "@sol/a", facet: a() },
				],
				context,
			);
			await delivered();
			expect({ opens, closes }).toEqual({ opens: 1, closes: 0 });
		} finally {
			await host.close(context);
		}
	});
});

describe("reload: two reloads in a row", () => {
	it("the second does not wait for the first's old call, which finishes on its old code; the last code serves", async () => {
		const gate = Promise.withResolvers<void>();
		const { host, errors } = await loaded((h) => servePure(h, "v1", 1, [gate.promise]), { closeTimeout: 60_000 });
		const pure = await host.get(Pure, {}, context);
		const old = pure.bump(context);
		await flushed();
		await reloadApp(host, (h) => servePure(h, "v2", 10));
		let resolved = false;
		const second = reloadApp(host, (h) => servePure(h, "v3", 100)).then(() => {
			resolved = true;
		});
		await flushed();
		// Its report does not wait for the old attempt's drain: resolved within a few turns.
		expect(resolved).toBe(true);
		await second;
		// The old attempt still runs v1's call: the reference sees it live meanwhile.
		expect(pure.label.value).toBe("v1");
		gate.resolve();
		expect(await old).toBe(1);
		expect(await pure.bump(context)).toBe(101);
		expect(pure.label.value).toBe("v3");
		expect(errors).toEqual([]);
		await host.close(context);
	});
});
