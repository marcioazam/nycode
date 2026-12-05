// Reload: the fate of each object, readiness and the old attempt while it drains.

import { describe, expect, it, vi } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../../src/context/index.ts";
import { int, local, method, obj, str } from "../../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../../src/documents/index.ts";
import {
	createHost,
	defineFacet,
	type FacetHost,
	type HostError,
	type StoreSelf,
	untilAborted,
} from "../../../../../src/host/index.ts";
import { ChordObject } from "../../../../../src/host/object/object.ts";
import { defineRegistry } from "../../../../../src/registries/index.ts";
import { constant } from "../../../../../src/state/index.ts";
import { loaded } from "../../../../support/hosts.ts";
import {
	changesOf,
	delivered,
	failures,
	fakeTimers,
	flushed,
	instancesOf,
	rejection,
	valuesOf,
} from "../../../../support/observation.ts";
import { waitFor } from "../../../../waiting/wait-for.ts";
import { COUNTER, Pure, reloadApp, servePure } from "../object-test-support.ts";

describe('reload: fates (decision "Reload restarts every affected object")', () => {
	it("restarts a live object: its documents kept, new code for new calls", async () => {
		const { host } = await loaded((h) => servePure(h, "v1", 1));
		const pure = await host.get(Pure, {}, context);
		await pure.bump(context);
		const objects = instancesOf(ChordObject, "reloadFate");
		const report = await reloadApp(host, (h) => servePure(h, "v2", 10));
		expect(report.objects).toEqual([{ object: "app.pure", kind: "restarted" }]);
		expect(objects).toHaveLength(1);
		await flushed();
		expect(pure.state.value).toEqual({ kind: "live" });
		expect(pure.label.value).toBe("v2");
		expect(await pure.bump(context)).toBe(11);
		await host.close(context);
	});

	it("shows the old attempt live while it drains, closes its natives with reason reload, then opens the new ones", async () => {
		const closes: string[] = [];
		const serve = (h: FacetHost, label: string, gates: Promise<void>[] = []) =>
			h.serve(Pure, (_, self) => {
				const doc = self.document(defineDocument("pure", COUNTER));
				self.open(
					async () => label,
					(value, reason) => void closes.push(`${value} ${reason.kind}`),
				);
				return {
					n: self.derive([doc], ([d]) => d.n),
					label: constant(label),
					bump: async (ctx: Context) => {
						await gates.shift();
						await doc.change((draft) => {
							draft.n += 1;
						}, ctx);
						closes.push(`bump done on ${label}`);
						return doc.value.n;
					},
				};
			});
		const gate = Promise.withResolvers<void>();
		const { host } = await loaded((h) => serve(h, "v1", [gate.promise]));
		const pure = await host.get(Pure, {}, context);
		const running = pure.bump(context);
		await flushed();
		const report = await reloadApp(host, (h) => serve(h, "v2"));
		expect(report.objects).toEqual([{ object: "app.pure", kind: "restarted" }]);
		// The old attempt binds this reference's version: it sees it live while it drains (rule 5).
		expect(pure.state.value).toEqual({ kind: "live" });
		// A new call waits at the gate until the new attempt is live.
		const waiting = pure.bump(context);
		await flushed();
		expect(closes).toEqual([]);
		gate.resolve();
		expect(await running).toBe(1);
		expect(await waiting).toBe(2);
		expect(closes).toEqual(["bump done on v1", "v1 reload", "bump done on v2"]);
		expect(pure.label.value).toBe("v2");
		await host.close(context);
	});

	it("ends the objects of a removed type: its holders wait not_served, and bind again when it is served again", async () => {
		const { host, errors } = await loaded((h) => servePure(h, "v1", 1));
		const pure = host.hold(Pure, {}, context);
		await flushed();
		await pure.bump(context);
		const label = await pure.label.watch(context);
		const frames = changesOf(label);
		const report = await host.reload([], context);
		expect(report).toEqual({
			plugins: { added: [], changed: [], removed: ["@test/app"] },
			failed: [],
			objects: [{ object: "app.pure", kind: "ended" }],
		});
		expect(pure.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { code: "unavailable", message: "app.pure is not served here" } },
		});
		// The member keeps its last value while waiting.
		expect(pure.label.value).toBe("v1");
		await host.reload([{ name: "@test/app", facet: defineFacet((h) => servePure(h, "v2", 1)) }], context);
		await flushed();
		expect(pure.state.value).toEqual({ kind: "live" });
		// A new object: in-memory documents went with the old one.
		expect(pure.n.value).toBe(0);
		await delivered();
		// The removal's failure once, then the new object's value, whole.
		expect(valuesOf(frames)).toEqual([{ failed: "app.pure is not served here" }, "v2"]);
		expect(failures(errors)).toEqual([]);
		await host.close(context);
	});

	it("a live local dependent of a removed type keeps its last value; served again, its derive heals (one frame)", async () => {
		const Panel = local("app.panel", { version: 1, params: {}, members: { text: str() } });
		const panel = defineFacet((h) =>
			h.serve(Panel, (_, self) => {
				const pure = self.get(Pure, {});
				return { text: self.derive([pure.label], ([label]) => `panel ${label}`) };
			}),
		);
		const host = createHost({ onError: () => {} });
		await host.load(
			[
				{ name: "@test/app", facet: defineFacet((h) => servePure(h, "v1", 1)) },
				{ name: "@test/panel", facet: panel },
			],
			context,
		);
		const view = await host.get(Panel, {}, context);
		const text = changesOf(await view.text.watch(context));
		await host.reload([{ name: "@test/panel", facet: panel }], context);
		expect(view.state.value).toEqual({ kind: "live" });
		expect(view.text.value).toBe("panel v1");
		await host.reload(
			[
				{ name: "@test/app", facet: defineFacet((h) => servePure(h, "v2", 1)) },
				{ name: "@test/panel", facet: panel },
			],
			context,
		);
		await flushed();
		expect(view.text.value).toBe("panel v2");
		await delivered();
		expect(valuesOf(text)).toEqual(["panel v2"]);
		await host.close(context);
	});

	it("retries a failed object on the new code", async () => {
		const { host } = await loaded((h) =>
			h.serve(Pure, () => {
				throw new Error("bug");
			}),
		);
		const pure = host.hold(Pure, {}, context);
		await flushed();
		expect(pure.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		const report = await reloadApp(host, (h) => servePure(h, "fixed", 1));
		expect(report.objects).toEqual([{ object: "app.pure", kind: "retried" }]);
		await flushed();
		expect(pure.state.value).toEqual({ kind: "live" });
		expect(pure.label.value).toBe("fixed");
		await host.close(context);
	});

	it("reports a restart parked whose new factory needs a missing dependency; it goes live once that is served", async () => {
		const Dep = local("app.dep", { version: 1, params: {}, members: { name: str() } });
		const { host } = await loaded((h) => servePure(h, "v1", 1));
		const pure = await host.get(Pure, {}, context);
		const needsDep = (h: FacetHost) =>
			h.serve(Pure, (_, self) => {
				const dep = self.get(Dep, {});
				return {
					n: constant(0),
					label: self.derive([dep.name], ([name]) => `with ${name}`),
					bump: async () => 0,
				};
			});
		const report = await reloadApp(host, needsDep);
		expect(report.objects).toEqual([
			{
				object: "app.pure",
				kind: "parked",
				cause: { kind: "waiting", error: expect.objectContaining({ message: expect.stringContaining("app.dep") }) },
			},
		]);
		expect(pure.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect(await rejection(pure.bump(context))).toMatchObject({ code: "unavailable" });
		await host.reload(
			[
				{ name: "@test/app", facet: defineFacet(needsDep) },
				{ name: "@test/dep", facet: defineFacet((h) => h.serve(Dep, () => ({ name: constant("dep") }))) },
			],
			context,
		);
		await flushed();
		expect(pure.state.value).toEqual({ kind: "live" });
		expect(pure.label.value).toBe("with dep");
		await host.close(context);
	});
});

describe("reload: a restart's readiness while the old attempt drains", () => {
	it("shows a failed request while it lasts: a request that recovers shows the object live again, new calls wait", async () => {
		const Flaky = local("app.flaky", { version: 1, params: { id: int() }, members: { name: str() } });
		let failing = true;
		const flaky = defineFacet((h) =>
			h.serve(Flaky, (_, self) => {
				self.open(
					async () => {
						if (failing) throw new Error("flaky is down");
						return null;
					},
					() => {},
				);
				return { name: constant("flaky") };
			}),
		);
		const gate = Promise.withResolvers<void>();
		const gates = [gate.promise];
		const host = createHost({ onError: () => {} });
		await host.load(
			[
				{ name: "@test/app", facet: defineFacet((h) => servePure(h, "v1", 1, gates)) },
				{ name: "@test/flaky", facet: flaky },
			],
			context,
		);
		const pure = await host.get(Pure, {}, context);
		const down = host.hold(Flaky, { id: 1 }, context);
		await waitFor(() => expect(down.state.value.kind).toBe("failed"));
		const running = pure.bump(context);
		await flushed();
		const needsFlaky = (h: FacetHost) =>
			h.serve(Pure, (_, self) => {
				self.get(Flaky, { id: 1 });
				return { n: constant(0), label: constant("v2"), bump: async () => 2 };
			});
		await host.reload(
			[
				{ name: "@test/app", facet: defineFacet(needsFlaky) },
				{ name: "@test/flaky", facet: flaky },
			],
			context,
		);
		// The successor's request failed: holders see it while it lasts (old work still runs on the old attempt).
		expect(pure.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		failing = false;
		down.retry();
		await waitFor(() => expect(down.state.value.kind).toBe("live"));
		// Recovered during the drain: the old attempt is shown again, and a new call waits for the new code.
		expect(pure.state.value).toEqual({ kind: "live" });
		const next = pure.bump(context);
		gate.resolve();
		expect(await running).toBe(1);
		expect(await next).toBe(2);
		expect(pure.label.value).toBe("v2");
		down.release();
		await host.close(context);
	});
});

describe("reload: a restart's old attempt (rules 1-4)", () => {
	it("lets a running call finish on the old attempt's handles; a new call waits at the gate for the new code", async () => {
		const gate = Promise.withResolvers<void>();
		const { host } = await loaded((h) => servePure(h, "v1", 1, [gate.promise]));
		const pure = await host.get(Pure, {}, context);
		const old = pure.bump(context);
		await flushed();
		await reloadApp(host, (h) => servePure(h, "v2", 10));
		// The old call commits through its old handle after the commit.
		gate.resolve();
		expect(await old).toBe(1);
		expect(await pure.bump(context)).toBe(11);
		await host.close(context);
	});

	it("old work writes a document whose version the reload raises; the new code migrates what it wrote", async () => {
		const V1 = defineDocument("doc", COUNTER);
		const V2 = defineDocument("doc", {
			schema: obj({ n: int(), unit: str() }),
			version: 2,
			initial: () => ({ n: 0, unit: "" }),
			migrate: (old) => ({ n: old.n as number, unit: "pcs" }),
		});
		const gate = Promise.withResolvers<void>();
		const serve = (h: FacetHost, definition: typeof V1 | typeof V2, gates: Promise<void>[]) =>
			h.serve(Pure, (_, self) => {
				const doc = self.document(definition as typeof V1);
				return {
					n: self.derive([doc], ([d]) => d.n),
					label: self.derive([doc], ([d]) => JSON.stringify(d)),
					bump: async (ctx: Context) => {
						await gates.shift();
						await doc.change((draft) => {
							draft.n += 1;
						}, ctx);
						return doc.value.n;
					},
				};
			});
		const { host } = await loaded((h) => serve(h, V1, [Promise.resolve(), gate.promise]));
		const pure = await host.get(Pure, {}, context);
		await pure.bump(context);
		const old = pure.bump(context);
		await flushed();
		await reloadApp(host, (h) => serve(h, V2, []));
		await flushed();
		// The new factory has not run: the old attempt's documents are as the old code declared them.
		expect(pure.label.value).toBe('{"n":1}');
		gate.resolve();
		expect(await old).toBe(2);
		await flushed();
		expect(pure.label.value).toBe('{"n":2,"unit":"pcs"}');
		expect(await pure.bump(context)).toBe(3);
		await host.close(context);
	});

	it("binds the new attempt's requests before releasing the old one's: a dependency held only by it never ends", async () => {
		const Dep = local("app.dep", {
			version: 1,
			params: { id: int() },
			members: { n: int(), set: method(obj({ n: int() })) },
		});
		const dep = defineFacet((h) =>
			h.serve(Dep, (_, self) => {
				const doc = self.document(defineDocument("dep", COUNTER));
				return {
					n: self.derive([doc], ([d]) => d.n),
					set: async ({ n }: { n: number }, ctx: Context) => {
						await doc.change((draft) => {
							draft.n = n;
						}, ctx);
						return null;
					},
				};
			}),
		);
		const app = (label: string) =>
			defineFacet((h) =>
				h.serve(Pure, (_, self) => {
					const held = self.get(Dep, { id: 1 });
					return {
						n: self.derive([held.n], ([n]) => n),
						label: constant(label),
						bump: async (ctx: Context) => {
							await held.set({ n: 7 }, ctx);
							return 7;
						},
					};
				}),
			);
		const host = createHost({ onError: () => {} });
		await host.load(
			[
				{ name: "@test/app", facet: app("v1") },
				{ name: "@test/dep", facet: dep },
			],
			context,
		);
		const pure = await host.get(Pure, {}, context);
		await pure.bump(context);
		await host.reload(
			[
				{ name: "@test/app", facet: app("v2") },
				{ name: "@test/dep", facet: dep },
			],
			context,
		);
		await flushed();
		// The dependency's in-memory document is still there: its object never ended in between.
		expect(pure.label.value).toBe("v2");
		expect(pure.n.value).toBe(7);
		await host.close(context);
	});

	it("re-binds members by name (one frame from the last value) and rebuilds internal derives", async () => {
		const { host } = await loaded((h) => servePure(h, "v1", 1));
		const pure = await host.get(Pure, {}, context);
		const label = changesOf(await pure.label.watch(context));
		const n = changesOf(await pure.n.watch(context));
		await pure.bump(context);
		await reloadApp(host, (h) => servePure(h, "v2", 1));
		await delivered();
		expect(label).toEqual([{ kind: "value", value: "v2", ops: [["r", "v2"]], retired: false }]);
		// Its derive over the same document gave the same value: no frame besides the commit's.
		expect(valuesOf(n)).toEqual([1]);
		await host.close(context);
	});

	it("stops its routines at once; their calls drain before the new ones start", async () => {
		const events: string[] = [];
		const release = Promise.withResolvers<void>();
		const serve = (h: FacetHost, label: string) =>
			h.serve(Pure, (_, self) => {
				self.onLive(async (ctx) => {
					events.push(`${label} started`);
					await untilAborted(ctx);
					if (label === "v1") await release.promise;
					events.push(`${label} stopped`);
				});
				return { n: constant(0), label: constant(label), bump: async () => 0 };
			});
		const { host } = await loaded((h) => serve(h, "v1"));
		await host.get(Pure, {}, context);
		await flushed();
		await reloadApp(host, (h) => serve(h, "v2"));
		await flushed();
		expect(events).toEqual(["v1 started"]);
		release.resolve();
		await flushed();
		expect(events).toEqual(["v1 started", "v1 stopped", "v2 started"]);
		await host.close(context);
	});

	it("starts a writable at its new initial value and replaces the contributions in one batch", async () => {
		const Tools = defineRegistry<string[], string[]>("app.tools", { version: 1 });
		const compositions: string[][] = [];
		const registry = defineFacet((h) =>
			h.serve(Tools, {
				compose: (table) => {
					const value = table.flatMap((entry) => entry.value);
					compositions.push(value);
					return value;
				},
			}),
		);
		const app = (tool: string) =>
			defineFacet((h) =>
				h.serve(Pure, (_, own) => {
					const tools = own.writable([tool]);
					(own as unknown as StoreSelf).contribute(Tools, tools);
					return { n: constant(0), label: constant(tool), bump: async () => tools.value.length };
				}),
			);
		const host = createHost({ onError: () => {} });
		await host.load(
			[
				{ name: "@test/app", facet: app("a") },
				{ name: "@test/tools", facet: registry },
			],
			context,
		);
		const tools = await host.registry(Tools, context);
		expect(tools.value).toEqual(["a"]);
		compositions.length = 0;
		await host.reload(
			[
				{ name: "@test/app", facet: app("b") },
				{ name: "@test/tools", facet: registry },
			],
			context,
		);
		await flushed();
		expect(tools.value).toEqual(["b"]);
		// One composition with the new table, never one without a contribution in between.
		expect(compositions).toEqual([["b"]]);
		await host.close(context);
	});
});

describe("reload: a stuck routine call past the drain", () => {
	fakeTimers();

	it("an old routine call stuck past the reload drain bound: drain_timeout, the old attempt sealed, its commit refused", async () => {
		const stuck = Promise.withResolvers<void>();
		let late: Promise<unknown> | undefined;
		const errors: HostError[] = [];
		const serve = (h: FacetHost, label: string) =>
			h.serve(Pure, (_, self) => {
				const doc = self.document(defineDocument("pure", COUNTER));
				self.onLive(async (ctx) => {
					if (label !== "v1") return;
					await stuck.promise;
					late = rejection(
						self.tx(async (tx) => {
							(await tx.draft(doc)).n = 99;
						}, ctx),
					);
				});
				return { n: self.derive([doc], ([d]) => d.n), label: constant(label), bump: async () => 0 };
			});
		const host = createHost({ closeTimeout: 1_000, onError: (error) => errors.push(error) });
		await host.load([{ name: "@test/app", facet: defineFacet((h) => serve(h, "v1")) }], context);
		const pure = await host.get(Pure, {}, context);
		await reloadApp(host, (h) => serve(h, "v2"));
		await vi.advanceTimersByTimeAsync(1_000);
		expect(errors.map(({ kind }) => kind)).toContain("drain_timeout");
		stuck.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(await late).toMatchObject({ code: "released" });
		expect(pure.n.value).toBe(0);
		await host.close(context);
	});
});
