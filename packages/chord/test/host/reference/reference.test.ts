import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
	BACKGROUND_CONTEXT,
	type Context,
	BACKGROUND_CONTEXT as context,
	withAbortSignal,
} from "../../../src/context/index.ts";
import { int, local, method, obj, remote, str } from "../../../src/contracts/index.ts";
import { broken, type ChordError } from "../../../src/data/index.ts";
import { defineDocument } from "../../../src/documents/index.ts";
import { allow, createHost, defineFacet, type Reference, type RefState, type Self } from "../../../src/host/index.ts";
import { jsonPart } from "../../../src/link/internal.ts";
import { RemoteObject } from "../../../src/remote/consumer/remote-object.ts";
import { constant } from "../../../src/state/index.ts";
import type { NativeWatchable, Watchable } from "../../../src/watch.ts";
import { loaded, Server } from "../../support/hosts.ts";
import { bindHold, bindNext, EDITOR, Notes, rawProvider, statesOf, tickLabel } from "../../support/links.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	flushed,
	framesOf,
	instancesOf,
	rejection,
	settledHeap,
	valuesOf,
} from "../../support/observation.ts";
import { waitLive } from "../../support/test-contracts.ts";
import { Counter } from "./reference-fixtures.ts";

/** Every remote object bound while this file runs, weakly. */
const remoteObjects = instancesOf(RemoteObject, "hold");

const Doc = defineDocument("doc", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });

const Viewer = local("app.viewer", { version: 1, params: { id: int() }, members: { n: int() } });

/** A counter: one document, exposed, and a method that increments it. */
function serveCounter(self: Self) {
	const doc = self.document(Doc);
	return {
		doc,
		bump: async (ctx: typeof context) => {
			await doc.change((draft) => {
				draft.n++;
			}, ctx);
			return null;
		},
	};
}

describe("references", () => {
	it("are hydrated when got; their state members are watchables", async () => {
		const { host } = await loaded((h) => h.serve(Counter, (_, self) => serveCounter(self)));
		const counter = await host.get(Counter, {}, context);
		expect(counter.doc.value).toEqual({ n: 0 });
		const frames = framesOf(await counter.doc.watch(context));
		await counter.bump(context);
		await delivered();
		expect(frames).toEqual([[{ n: 1 }, [["s", ["n"], 1]]]]);
		expect(counter.doc.value).toEqual({ n: 1 });
	});

	it("throw released on every use after release, which is idempotent", async () => {
		const { host } = await loaded((h) => h.serve(Counter, (_, self) => serveCounter(self)));
		const counter = await host.get(Counter, {}, context);
		counter.release();
		counter.release();
		const released = { code: "released", message: "app.counter: released" };
		expect(() => counter.doc.value).toThrow("app.counter: released");
		expect(await rejection(counter.doc.watch(context))).toEqual(released);
		expect(await rejection(counter.bump(context))).toEqual(released);
	});

	it("end their watches when released, while other references keep the object", async () => {
		const { host } = await loaded((h) => h.serve(Counter, (_, self) => serveCounter(self)));
		const first = await host.get(Counter, {}, context);
		const second = await host.get(Counter, {}, context);
		const one = await first.doc.watch(context);
		const two = await second.doc.watch(context);
		first.release();
		expect(await one.closed).toEqual({ kind: "ended" });
		const frames = framesOf(two);
		await second.bump(context);
		await delivered();
		expect(frames.map(([value]) => value)).toEqual([{ n: 1 }]);
	});

	it("declared with self.get keep their object alive and are released when the declaring object ends", async () => {
		const Inner = local("app.inner", { version: 1, params: { id: int() }, members: { n: int() } });
		const inner = vi.fn(() => ({ n: constant(1) }));
		const { host } = await loaded((h) => {
			h.serve(Inner, inner);
			h.serve(Viewer, ({ id }, self) => ({ n: self.get(Inner, { id }).n }));
		});
		const viewer = await host.get(Viewer, { id: 1 }, context);
		const direct = await host.get(Inner, { id: 1 }, context);
		direct.release();
		expect(viewer.n.value).toBe(1);
		expect(inner).toHaveBeenCalledTimes(1);
		viewer.release();
		// The viewer's teardown releases its reference in the background.
		await flushed();
		await host.get(Inner, { id: 1 }, context);
		expect(inner).toHaveBeenCalledTimes(2);
	});
});

describe("cycles (Q5)", () => {
	const A = local("a", { version: 1, params: { n: int() }, members: { v: str() } });
	const B = local("b", { version: 1, params: { n: int() }, members: { v: str() } });
	const C = local("c", { version: 1, params: { n: int() }, members: { v: str() } });

	it("fail a two-object cycle with invalid/cycle and keep nothing", async () => {
		const factories = { a: vi.fn(), b: vi.fn() };
		const { host } = await loaded((h) => {
			h.serve(A, ({ n }, self) => {
				factories.a();
				return { v: self.get(B, { n }).v };
			});
			h.serve(B, ({ n }, self) => {
				factories.b();
				return { v: self.get(A, { n }).v };
			});
		});
		expect(await rejection(host.get(A, { n: 1 }, context))).toEqual({
			code: "invalid",
			reason: "cycle",
			message: "dependency cycle: a(1) → b(1) → a(1)",
		});
		await expect(host.get(A, { n: 1 }, context)).rejects.toThrow("dependency cycle");
		expect([factories.a.mock.calls.length, factories.b.mock.calls.length]).toEqual([2, 2]);
	});

	it("fail a three-object cycle", async () => {
		const { host } = await loaded((h) => {
			h.serve(A, ({ n }, self) => ({ v: self.get(B, { n }).v }));
			h.serve(B, ({ n }, self) => ({ v: self.get(C, { n }).v }));
			h.serve(C, ({ n }, self) => ({ v: self.get(A, { n }).v }));
		});
		expect(await rejection(host.get(A, { n: 1 }, context))).toMatchObject({
			message: "dependency cycle: a(1) → b(1) → c(1) → a(1)",
		});
	});

	it("fail an object that gets itself", async () => {
		const { host } = await loaded((h) => h.serve(A, ({ n }, self) => ({ v: self.get(A, { n }).v })));
		expect(await rejection(host.get(A, { n: 1 }, context))).toMatchObject({
			message: "dependency cycle: a(1) → a(1)",
		});
	});
});

describe("GC", () => {
	// AbortSignal.any keeps cleanup entries per call while its sources live before Node 24.16.0 (nodejs/node#62367): a
	// call's signal is linked to its reference and its attempt only until it settles.
	it.each([
		["without a caller's signal", () => context],
		["with a long-lived caller's signal", () => withAbortSignal(new AbortController().signal, context)],
	])("10,000 calls on one reference retain flat memory, %s", async (_case, caller) => {
		const { host } = await loaded((h) => h.serve(Counter, (_, self) => serveCounter(self)));
		const counter = await host.get(Counter, {}, context);
		const calls = caller();
		const run = async () => {
			for (let i = 0; i < 10_000; i++) await counter.bump(calls);
		};
		await run();
		const before = await settledHeap();
		await run();
		// The leak retained about 350 B per call; a document commit itself retains nothing.
		expect((await settledHeap()) - before).toBeLessThan(500_000);
	});

	it("a released reference keeps neither its contract nor its object", async () => {
		const objects: WeakRef<object>[] = [];
		const { host } = await loaded((h) =>
			h.serve(Viewer, ({ id }, self) => {
				objects.push(new WeakRef(self));
				return { n: constant(id) };
			}),
		);
		const { reference, contract } = await (async () => {
			// The caller's own declaration, equal to the served one.
			const Same = local("app.viewer", { version: 1, params: { id: int() }, members: { n: int() } });
			const reference = await host.get(Same, { id: 1 }, context);
			await reference.n.watch(context);
			reference.release();
			return { reference, contract: new WeakRef(Same) };
		})();
		await expectCollected(contract, ...objects);
		expect(() => reference.n.value).toThrow("app.viewer: released");
	});

	it("a released reference whose state was read keeps no host", async () => {
		const { reference, host } = await (async () => {
			const { host } = await loaded((h) => h.serve(Viewer, ({ id }) => ({ n: constant(id) })));
			const reference = await host.get(Viewer, { id: 1 }, context);
			expect(reference.state.value).toEqual({ kind: "live" });
			await (await reference.state.watch(context)).stop();
			reference.release();
			return { reference, host: new WeakRef(host) };
		})();
		await expectCollected(host);
		expect(reference.state.value).toMatchObject({ kind: "ended", error: { code: "released" } });
	});

	it("a released reference whose state was read after a failure keeps neither the failure's error nor the host", async () => {
		const { reference, refs } = await (async () => {
			const { host } = await loaded((h) =>
				h.serve(Viewer, (_, self) => {
					self.open(
						async () => {
							throw broken(new Error("no configuration"));
						},
						() => {},
					);
					return { n: constant(1) };
				}),
			);
			const reference = host.hold(Viewer, { id: 1 }, context);
			await flushed();
			const state = reference.state.value;
			if (state.kind !== "failed") throw new Error("expected a failure");
			const refs = [new WeakRef(state.cause.error), new WeakRef(host)];
			reference.release();
			return { reference, refs };
		})();
		await expectCollected(...refs);
		expect(reference.state.value).toMatchObject({ kind: "ended", error: { code: "released" } });
	});

	it("a hold released while it waits unbound keeps nothing: the reference and its contract leave the index and its clock", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([], context);
		const refs = (() => {
			const Same = local("app.viewer", { version: 1, params: { id: int() }, members: { n: int() } });
			const reference = host.hold(Same, { id: 1 }, context);
			reference.release();
			return [new WeakRef(reference), new WeakRef(Same)];
		})();
		await expectCollected(...refs);
		expect(host).toBeDefined();
	});

	it("a released hold keeps neither its object, nor its state's watches, nor a remote object without a link", async () => {
		const objects: WeakRef<object>[] = [];
		const { host } = await loaded((h) =>
			h.serve(Viewer, ({ id }, self) => {
				objects.push(new WeakRef(self));
				self.open(
					() => new Promise(() => {}),
					() => {},
				);
				return { n: constant(id) };
			}),
		);
		const client = createHost({ onError: () => {} });
		await client.load([], context);
		const { refs, held } = await (async () => {
			const made = remoteObjects.length;
			const local = host.hold(Viewer, { id: 1 }, context);
			const remote = client.hold(Notes, { session: "S1" }, context);
			const watches = [await local.state.watch(context), await remote.state.watch(context)];
			// A member watch waiting for the first value, and a parked call: both rejected by the release.
			const waits = [local.n.watch(context).catch(() => {}), remote.wait(context).catch(() => {})];
			local.release();
			remote.release();
			await Promise.all(waits);
			const refs = [...watches.map((watch) => new WeakRef(watch)), ...remoteObjects.slice(made)];
			return { refs, held: [local, remote] };
		})();
		await expectCollected(...objects, ...refs);
		expect(held).toHaveLength(2);
	});
});

describe("release", () => {
	it("rejects the calls made through the reference with released and aborts their handlers' contexts", async () => {
		const Slow = local("app.slow", { version: 1, params: {}, members: { wait: method() } });
		const aborted: unknown[] = [];
		const { host } = await loaded((h) =>
			h.serve(Slow, () => ({
				wait: (ctx) =>
					new Promise((resolve) =>
						ctx.abortSignal?.addEventListener("abort", () => {
							aborted.push(ctx.abortSignal?.reason);
							resolve(null);
						}),
					),
			})),
		);
		const first = await host.get(Slow, {}, context);
		const second = await host.get(Slow, {}, context);
		const pending = first.wait(context);
		const other = second.wait(context);
		first.release();
		expect(await rejection(pending)).toEqual({ code: "released", message: "app.slow: released" });
		expect(aborted).toHaveLength(1);
		second.release();
		await other.catch(() => {});
		expect(aborted).toHaveLength(2);
	});

	it("reads, watches and calls after the object ended carry the end's reason; the holder's own release has none", async () => {
		const Ended = local("app.ended", { version: 1, params: {}, members: { n: int(), m: method() } });
		const { host } = await loaded((h) => h.serve(Ended, () => ({ n: constant(1), m: async () => null })));
		const ended = await host.get(Ended, {}, context);
		const released = await host.get(Ended, {}, context);
		released.release();
		await host.close(context);
		const reasonOf = (error: unknown) => {
			const { code, reason } = error as ChordError;
			return `${code}/${reason}`;
		};
		const thrown = (read: () => unknown) => {
			try {
				read();
				return "no throw";
			} catch (error) {
				return reasonOf(error);
			}
		};
		expect([
			thrown(() => ended.n.value),
			reasonOf(await ended.n.watch(context).catch((error: unknown) => error)),
			reasonOf(await ended.m(context).catch((error: unknown) => error)),
		]).toEqual(["released/ended", "released/ended", "released/ended"]);
		expect(thrown(() => released.n.value)).toBe("released/undefined");
	});
});

describe("remote references", () => {
	it("have the plain members always and the grantable ones while granted; granted is empty before live, released after", async () => {
		const Two = remote("app.two", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { n: int(), m: int() },
			methods: { bump: method() },
			ticks: { counter: { gives: ["n", "bump"] }, export: { label: tickLabel("export") } },
		});
		const Holder = local("app.holder", { version: 1, params: {}, members: { n: int() } });
		const seen: unknown[] = [];
		const owner = { kind: "owner" } as const;
		const host = createHost<typeof owner>({ address: Server(), principal: owner, onError: () => {} });
		const facet = defineFacet<typeof owner>((h) => {
			h.serve(Two, () => ({ n: () => constant(0), m: constant(1), bump: async () => null }), {
				admit: () => constant(allow({ granted: ["export"] })),
			});
			h.serve(Holder, (_, self) => {
				const two = self.get(Two, {});
				seen.push(Object.keys(two).sort());
				// In a factory the dependency is not bound yet: every member is there, nothing granted (slice 15 §1.4).
				seen.push([typeof two.n, typeof two.bump, [...two.granted]]);
				return { n: constant(1) };
			});
		});
		await host.load([{ name: "@test/app", facet }], context);
		expect(seen).toEqual([
			["bump", "granted", "m", "n", "release", "retry", "state"],
			["object", "function", []],
		]);
		const two = await host.get(Two, {}, context);
		expect([two.n, two.bump, [...two.granted], two.m.value]).toEqual([undefined, undefined, ["export"], 1]);
		two.release();
		expect(() => two.granted).toThrow("app.two: released");
		expect(() => two.n).toThrow("app.two: released");
	});
});

describe('a binding moved by a retry alone (decision "References share one wire hold")', () => {
	it("keeps its reference, member handles, state watch and member watch; the sibling it leaves stays failed", async () => {
		const { client, peer } = await rawProvider({ limits: { part: 64 } });
		const a = client.hold(Notes, { session: "S1" }, context);
		const b = client.hold(Notes, { session: "S1" }, context);
		const hold = await bindNext(peer);
		await waitLive(a);
		const member = a.count;
		const states = statesOf(await a.state.watch(context));
		const counts = changesOf(await a.count.watch(context));
		const ops = jsonPart([["r", [{ text: "x".repeat(100) }]]]);
		peer.send({
			kind: "state",
			holds: [{ hold, members: [{ member: EDITOR.state.notes!, ops }], failed: [], retired: [], fresh: [] }],
		});
		await delivered();
		a.retry();
		const { hold: own } = await peer.next("hold");
		bindHold(peer, own, [{ text: "a" }]);
		await waitLive(a);
		await delivered();
		expect([a.count, a.count.value, b.state.value.kind]).toEqual([member, 1, "failed"]);
		expect(states.map((state) => state.replace(/:.*/, ""))).toEqual(["failed", "loading", "live"]);
		expect(valuesOf(counts)).toEqual([{ failed: expect.stringContaining("over the wire limit") }, 1]);
		a.release();
		b.release();
	});
});

describe("remote reference types (slice 15 §1.4)", () => {
	const Two = remote("app.two", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { n: int(), m: int() },
		methods: { bump: method(), read: method() },
		ticks: { counter: { gives: ["n", "bump"] }, export: { label: tickLabel("export") } },
	});

	it("have the plain members, the grantable ones optional, and granted", () => {
		type Ref = Reference<typeof Two>;
		expectTypeOf<Ref["m"]["value"]>().toEqualTypeOf<number>();
		expectTypeOf<Ref["n"]>().toEqualTypeOf<Watchable<number> | undefined>();
		expectTypeOf<Ref["bump"]>().toEqualTypeOf<((ctx: Context) => Promise<null>) | undefined>();
		expectTypeOf<Ref["read"]>().toEqualTypeOf<(ctx: Context) => Promise<null>>();
		expectTypeOf<Ref["granted"]>().toEqualTypeOf<ReadonlySet<"counter" | "export" | "n" | "bump">>();
		expectTypeOf<keyof Ref>().toEqualTypeOf<
			"n" | "m" | "bump" | "read" | "granted" | "release" | "retry" | "state"
		>();
		expectTypeOf<Reference<typeof Counter>>().not.toHaveProperty("granted");
		expectTypeOf<Ref["state"]>().toEqualTypeOf<NativeWatchable<RefState>>();
		expectTypeOf<Ref["retry"]>().toEqualTypeOf<() => void>();
	});

	it("refuse a call of a grantable method without a check", () => {
		const call = (ref: Reference<typeof Two>) => {
			// @ts-expect-error: `bump` may not be granted
			void ref.bump(BACKGROUND_CONTEXT);
			if (ref.bump !== undefined) void ref.bump(BACKGROUND_CONTEXT);
			void ref.read(BACKGROUND_CONTEXT);
		};
		expectTypeOf(call).toBeFunction();
	});
});
