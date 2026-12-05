// Reload: what a reference's last values become through removals, refusals, releases and parked restarts.

import { describe, expect, it } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { evolve, int, keyed, local, method, obj } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { createHost, defineFacet, type Host } from "../../../../src/host/index.ts";
import { AdaptedMembers } from "../../../../src/host/members/adapted.ts";
import { constant } from "../../../../src/state/index.ts";
import { changesOf, delivered, expectCollected, flushed, instancesOf, valuesOf } from "../../../support/observation.ts";

describe("reload: references keep their last values through a removal, a refusal and an end while they wait (fix round 3)", () => {
	const V1 = local("app.waiting", {
		version: 1,
		params: { id: int() },
		members: { rows: keyed(int()), set: method(int()) },
	});
	const V2 = evolve(V1, (e) => e.keyed("rows", obj({ n: int() })));
	const Rows = defineDocument("rows", {
		version: 1,
		schema: obj({ n: int() }),
		initial: () => ({ n: 0 }),
		keyed: true,
	});
	const keyMappings = instancesOf(AdaptedMembers, "key");

	/** Serves `V2`, `set` writing row "a"; mapping v1's rows times `factor`, or refusing v1 without one. */
	const rows = (factor?: number) =>
		defineFacet((h) =>
			h.serve(
				V2,
				(_, self) => {
					const docs = self.document(Rows);
					const set = async (n: number, ctx: Context) => {
						await docs.change(
							"a",
							(draft) => {
								draft.n = n;
							},
							ctx,
						);
						return null;
					};
					return { rows: docs, set };
				},
				factor === undefined ? {} : { accepts: { 1: { keyed: { rows: (current) => current.n * factor } } } },
			),
		);

	/** A v1 reference to object `id` with row "a" at 3 and an open, started watch of it. */
	async function watched(host: Host, id: number) {
		const old = await host.get(V1, { id }, context);
		await old.set(3, context);
		const watch = (await old.rows.watch("a", context))!;
		const calls = changesOf(watch);
		let closed = false;
		void watch.closed.then(() => {
			closed = true;
		});
		return { old, watch, calls, closed: () => closed };
	}

	it("keeps an older keyed watch when the refusal idles its object, which ends (Astra)", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/rows", facet: rows(2) }], context);
		const { old, watch, closed } = await watched(host, 1);
		expect(watch.value).toBe(6);
		// v1 refused: its only holder waits, so the object (with params) ends; its pinned keys wait too.
		await host.reload([{ name: "@app/rows", facet: rows() }], context);
		await flushed();
		expect(old.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		await host.reload([{ name: "@app/rows", facet: rows(4) }], context);
		await old.set(5, context);
		await delivered();
		expect({ closed: closed(), watch: watch.value, get: await old.rows.get("a", context) }).toEqual({
			closed: false,
			watch: 20,
			get: 20,
		});
		old.release();
		await host.close(context);
	});

	it("keeps an older keyed watch through a refusal and then a removal of its type (Sol)", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/rows", facet: rows(2) }], context);
		const { old, calls, closed } = await watched(host, 1);
		const current = await host.get(V2, { id: 1 }, context);
		await host.reload([{ name: "@app/rows", facet: rows() }], context);
		await delivered();
		expect(old.state.value.kind).toBe("failed");
		current.release();
		await host.reload([], context);
		await host.reload([{ name: "@app/rows", facet: rows(4) }], context);
		await old.set(3, context);
		await delivered();
		expect([closed(), valuesOf(calls).at(-1)]).toEqual([false, 12]);
		old.release();
		await host.close(context);
	});

	it("keeps no removed instance's mappings while its keyed watch stays open (Sol)", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/rows", facet: rows(2) }], context);
		const from = keyMappings.length;
		const { old, watch } = await watched(host, 1);
		const removed = keyMappings.slice(from);
		expect(removed.length).toBeGreaterThan(0);
		await host.reload([], context);
		await host.reload([{ name: "@app/rows", facet: rows(4) }], context);
		await old.set(3, context);
		await delivered();
		expect(watch.value).toBe(12);
		// The watch is still open: what it follows now is the re-served object's instance.
		await expectCollected(...removed);
		old.release();
		await host.close(context);
	});

	it("reads an older member never read before at its last mapped value after a refusal (Astra)", async () => {
		const State1 = local("app.waiting.state", { version: 1, params: {}, members: { n: int() } });
		const State2 = evolve(State1, (e) => e.state("n", obj({ value: int() })));
		const serve = (value: number, accepts: boolean) =>
			defineFacet((h) =>
				h.serve(
					State2,
					() => ({ n: constant({ value }) }),
					accepts ? { accepts: { 1: { state: { n: (v) => v.value } } } } : {},
				),
			);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/state", facet: serve(4, true) }], context);
		const old = await host.get(State1, {}, context);
		await host.reload([{ name: "@app/state", facet: serve(9, false) }], context);
		await flushed();
		expect(old.n.value).toBe(4);
		old.release();
		await host.close(context);
	});

	it("follows a newer consumer through two rollbacks, its last value kept while refused (Sol)", async () => {
		const X1 = local("app.waiting.rollback", { version: 1, params: {}, members: { x: int() } });
		const X2 = evolve(X1, (e) => e.state("x", obj({ n: int() })));
		const v1 = (n: number) => defineFacet((h) => h.serve(X1, () => ({ x: constant(n) })));
		const v2 = (n: number) =>
			defineFacet((h) =>
				h.serve(X2, () => ({ x: constant({ n }) }), { accepts: { 1: { state: { x: (value) => value.n } } } }),
			);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/rollback", facet: v2(1) }], context);
		const held = await host.get(X2, {}, context);
		const calls = changesOf(await held.x.watch(context));
		for (const [back, ahead] of [
			[2, 3],
			[4, 5],
		]) {
			// A v1 provider cannot serve the v2 consumer: it waits with its source, then takes it back.
			await host.reload([{ name: "@app/rollback", facet: v1(back!) }], context);
			await delivered();
			expect(held.state.value.kind).toBe("failed");
			await host.reload([{ name: "@app/rollback", facet: v2(ahead!) }], context);
			(await host.get(X2, {}, context)).release();
			await delivered();
		}
		// Each refusal's failure once, then each return's value, whole.
		const refused = { failed: "app.waiting.rollback v2 is not served here" };
		expect([held.x.value, valuesOf(calls)]).toEqual([{ n: 5 }, [refused, { n: 3 }, refused, { n: 5 }]]);
		held.release();
		await host.close(context);
	});
});

describe("reload: a released reference's last values go with it while another version waits (fix round 4)", () => {
	it("drops a removed version's mapped value when its last request leaves while another version waits (Astra)", async () => {
		const H1 = local("app.waiting.versions", {
			version: 1,
			params: { id: int() },
			members: { n: obj({ mapped: int() }) },
		});
		const H2 = evolve(H1, (e) => e.state("n", obj({ raw: int() })));
		const facet = defineFacet((h) =>
			h.serve(H2, () => ({ n: constant({ raw: 7 }) }), {
				accepts: { 1: { state: { n: (v) => ({ mapped: v.raw }) } } },
			}),
		);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/versions", facet }], context);
		const older = await host.get(H1, { id: 1 }, context);
		const newer = await host.get(H2, { id: 1 }, context);
		const mapped = new WeakRef(older.n.value);
		// Both versions wait with their last values; v1's reference is released, v2's stays.
		await host.reload([], context);
		older.release();
		await flushed();
		await expectCollected(mapped);
		newer.release();
		await host.close(context);
	});

	it("drops a refused version's snapshot when its last request leaves while an older one waits (Sol)", async () => {
		const G1 = local("app.waiting.chain", { version: 1, params: {}, members: { x: obj({ n: int() }) } });
		const G2 = evolve(G1, (e) => e.state("x", obj({ n: int() })));
		const G3 = evolve(G2, (e) => e.state("x", obj({ n: int() })));
		const serve = (contract: typeof G1 | typeof G2 | typeof G3, n: number) =>
			defineFacet((h) => h.serve(contract as typeof G3, () => ({ x: constant({ n }) })));
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/chain", facet: serve(G1, 1) }], context);
		const first = await host.get(G1, {}, context);
		await host.reload([{ name: "@app/chain", facet: serve(G2, 2) }], context);
		const second = await host.get(G2, {}, context);
		const snapshot = new WeakRef(second.x.value);
		// v3 accepts neither: both wait; v2's last request leaves, v1's stays.
		await host.reload([{ name: "@app/chain", facet: serve(G3, 3) }], context);
		(await host.get(G3, {}, context)).release();
		second.release();
		await delivered();
		expect(first.state.value.kind).toBe("failed");
		await expectCollected(snapshot);
		first.release();
		await host.close(context);
	});
});

describe("reload: stopping a keyed watch drops its pin and last value while its reference waits (fix round 4)", () => {
	it("drops a stopped key's document while its reference still waits (Sol)", async () => {
		const K1 = local("app.waiting.key", {
			version: 1,
			params: {},
			members: { rows: keyed(obj({ n: int() })), extra: int(), set: method(int()) },
		});
		const K2 = evolve(K1, (e) => e.state("extra", int()));
		const Doc = defineDocument("rows", {
			version: 1,
			schema: obj({ n: int() }),
			initial: () => ({ n: 1 }),
			keyed: true,
		});
		const facet = defineFacet((h) =>
			h.serve(
				K2,
				(_, self) => {
					const rows = self.document(Doc);
					const set = async (n: number, ctx: Context) => {
						await rows.change(
							"k",
							(draft) => {
								draft.n = n;
							},
							ctx,
						);
						return null;
					};
					return { rows, extra: constant(0), set };
				},
				{ accepts: { 1: { state: { extra: (value) => value } } } },
			),
		);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/key", facet }], context);
		const ref = await host.get(K1, {}, context);
		await ref.set(3, context);
		// A watch of the key while the type is removed (the reference waits, its key with its last value), then
		// stopped; the watch itself goes out of scope here.
		const watched = async () => {
			const watch = (await ref.rows.watch("k", context))!;
			watch.start(async () => {});
			const value = new WeakRef(watch.value);
			await host.reload([], context);
			await watch.stop();
			return value;
		};
		const document = await watched();
		expect(ref.state.value.kind).toBe("failed");
		await expectCollected(document);
		ref.release();
		await host.close(context);
	});
});

describe("reload: a reference that never had values reads none during a parked restart (fix round 4)", () => {
	it("has a newer reference read nothing during a parked restart, its watch waiting, then the new instance's values (Sol)", async () => {
		const N1 = local("app.unshown", { version: 1, params: {}, members: { x: int() } });
		const N2 = evolve(N1, (e) => e.state("x", obj({ n: int() })));
		const Missing = local("app.unshown.missing", { version: 1, params: {}, members: {} });
		const v2 = defineFacet((h) =>
			h.serve(
				N2,
				(_, self) => {
					self.get(Missing, {});
					return { x: constant({ n: 7 }) };
				},
				{ accepts: { 1: { state: { x: (value) => value.n } } } },
			),
		);
		const host = createHost({ onError: () => {} });
		await host.load(
			[{ name: "@app/unshown", facet: defineFacet((h) => h.serve(N1, () => ({ x: constant(1) }))) }],
			context,
		);
		const old = await host.get(N1, {}, context);
		await host.reload([{ name: "@app/unshown", facet: v2 }], context);
		const newer = host.hold(N2, {}, context);
		expect(newer.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		// The restart parks: the shown values are v1's; a v2 reference never had values, never v1's shape: its read throws
		// the parked restart's failure.
		expect(old.x.value).toBe(1);
		expect(() => newer.x.value).toThrow(expect.objectContaining({ code: "unavailable" }));
		// A watch waits for its first values through the failure (Opus G3).
		const waiting = newer.x.watch(context);
		await host.reload(
			[
				{ name: "@app/unshown", facet: v2 },
				{ name: "@app/missing", facet: defineFacet((h) => h.serve(Missing, () => ({}))) },
			],
			context,
		);
		await delivered();
		expect(newer.state.value).toEqual({ kind: "live" });
		expect([newer.x.value, old.x.value]).toEqual([{ n: 7 }, 7]);
		expect([(await waiting).value, (await newer.x.watch(context)).value]).toEqual([{ n: 7 }, { n: 7 }]);
		newer.release();
		old.release();
		await host.close(context);
	});
});

describe("reload: a reference reads its last value while its version's return parks (fix round 5)", () => {
	it("reads the last value its surviving watch shows after v2 to v1 to a parked v2 (Sol)", async () => {
		const R1 = local("app.return", { version: 1, params: {}, members: { x: int() } });
		const R2 = evolve(R1, (e) => e.state("x", obj({ n: int() })));
		const Missing = local("app.return.missing", { version: 1, params: {}, members: {} });
		const host = createHost({ onError: () => {} });
		await host.load(
			[{ name: "@app/return", facet: defineFacet((h) => h.serve(R2, () => ({ x: constant({ n: 7 }) }))) }],
			context,
		);
		const ref = await host.get(R2, {}, context);
		const watch = await ref.x.watch(context);
		watch.start(async () => {});
		// A v1 provider cannot serve v2: the reference waits with its last value.
		await host.reload(
			[{ name: "@app/return", facet: defineFacet((h) => h.serve(R1, () => ({ x: constant(1) }))) }],
			context,
		);
		expect(ref.x.value).toEqual({ n: 7 });
		// v2 is served again but its restart parks: the sources taken back are v2's own, shown before.
		const parked = defineFacet((h) =>
			h.serve(R2, (_, self) => {
				self.get(Missing, {});
				return { x: constant({ n: 9 }) };
			}),
		);
		await host.reload([{ name: "@app/return", facet: parked }], context);
		await delivered();
		expect([watch.value, ref.x.value, (await ref.x.watch(context)).value]).toEqual([{ n: 7 }, { n: 7 }, { n: 7 }]);
		ref.release();
		await host.close(context);
	});
});

describe("reload: one rule for reads and watches across a new object (fix round 6)", () => {
	const Type = local("app.successor", { version: 1, params: {}, members: { x: int() } });
	const Missing = local("app.successor.missing", { version: 1, params: {}, members: {} });

	it("reads the last value its watch shows while the re-served object parks (Sol)", async () => {
		const host = createHost({ onError: () => {} });
		await host.load(
			[{ name: "@app/successor", facet: defineFacet((h) => h.serve(Type, () => ({ x: constant(7) }))) }],
			context,
		);
		const ref = await host.get(Type, {}, context);
		const watch = await ref.x.watch(context);
		watch.start(async () => {});
		await host.reload([], context);
		expect(ref.x.value).toBe(7);
		// Re-served: a new object, which parks before any instance of it went live: the reference keeps its last value.
		const parked = defineFacet((h) =>
			h.serve(Type, (_, self) => {
				self.get(Missing, {});
				return { x: constant(9) };
			}),
		);
		await host.reload([{ name: "@app/successor", facet: parked }], context);
		await delivered();
		expect(ref.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect([watch.value, ref.x.value]).toEqual([7, 7]);
		ref.release();
		await host.close(context);
	});

	it("opens a new watch at its last value while the re-served object's native opens (Sol)", async () => {
		const gate = Promise.withResolvers<number>();
		const host = createHost({ onError: () => {} });
		await host.load(
			[{ name: "@app/successor", facet: defineFacet((h) => h.serve(Type, () => ({ x: constant(7) }))) }],
			context,
		);
		const ref = await host.get(Type, {}, context);
		await host.reload([], context);
		const opening = defineFacet((h) =>
			h.serve(Type, (_, self) => {
				self.open(
					async () => gate.promise,
					() => {},
				);
				return { x: constant(9) };
			}),
		);
		const reloading = host.reload([{ name: "@app/successor", facet: opening }], context);
		await delivered();
		expect(ref.state.value.kind).toBe("loading");
		expect(ref.x.value).toBe(7);
		// At once, not after hydration: the source of its version exists.
		const watch = await ref.x.watch(context);
		expect(watch.value).toBe(7);
		const calls = changesOf(watch);
		gate.resolve(1);
		await reloading;
		await delivered();
		expect(valuesOf(calls).at(-1)).toBe(9);
		ref.release();
		await host.close(context);
	});
});

describe("reload: an older version only a pending provider maps has no values yet (fix round 7)", () => {
	const A1 = local("app.pending.accept", { version: 1, params: {}, members: { x: int() } });
	const A2 = evolve(A1, (e) => e.state("x", obj({ n: int() })));
	const A3 = evolve(A2, (e) => e.state("x", obj({ wrapped: obj({ n: int() }) })));

	/** v2 shown (no accepts for v1), a reload to v3 (accepting v1 and v2) gated on a native; a new v1 hold, loading. */
	async function pending() {
		const gate = Promise.withResolvers<number>();
		const host = createHost({ onError: () => {} });
		await host.load(
			[{ name: "@app/accept", facet: defineFacet((h) => h.serve(A2, () => ({ x: constant({ n: 2 }) }))) }],
			context,
		);
		const v3 = defineFacet((h) =>
			h.serve(
				A3,
				(_, self) => {
					self.open(
						async () => gate.promise,
						() => {},
					);
					return { x: constant({ wrapped: { n: 7 } }) };
				},
				{
					accepts: {
						1: { state: { x: (value) => value.wrapped.n } },
						2: { state: { x: (value) => value.wrapped } },
					},
				},
			),
		);
		const reloading = host.reload([{ name: "@app/accept", facet: v3 }], context);
		await delivered();
		return { host, ref: host.hold(A1, {}, context), gate, reloading };
	}

	it("reads not_ready rather than asking the shown provider for a mapping it lacks (Sol)", async () => {
		const { host, ref, gate, reloading } = await pending();
		expect(ref.state.value.kind).toBe("loading");
		expect(() => ref.x.value).toThrow(expect.objectContaining({ code: "not_ready" }));
		gate.resolve(1);
		await reloading;
		await delivered();
		expect(ref.x.value).toBe(7);
		ref.release();
		await host.close(context);
	});

	it("opens a watch once the accepting provider is live, not before (Sol)", async () => {
		const { host, ref, gate, reloading } = await pending();
		let opened = false;
		const opening = ref.x.watch(context).then((watch) => {
			opened = true;
			return watch;
		});
		await delivered();
		expect(opened).toBe(false);
		gate.resolve(1);
		await reloading;
		expect((await opening).value).toBe(7);
		ref.release();
		await host.close(context);
	});
});
