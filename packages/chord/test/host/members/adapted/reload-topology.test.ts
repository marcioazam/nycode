// Reload: adapted members follow the provider's topology, one coherent frame, removals, keyed members.

import { describe, expect, it } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { evolve, int, keyed, local, method, obj } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { changesOf, delivered, flushed, valuesOf } from "../../../support/observation.ts";

describe("reload: adapted members follow the provider's topology (fix round 1)", () => {
	it("rebuilds a changed-member adapter as a whole-state adapter when a later version removes it", async () => {
		const V1 = local("astra.adapt", { version: 1, params: {}, members: { n: int() } });
		const V2 = evolve(V1, (e) => e.state("n", obj({ value: int() })));
		const V3 = evolve(V2, (e) => e.removeState("n").addState("m", int()));
		const host = createHost({ onError: () => {} });
		const first = defineFacet((h) =>
			h.serve(V2, () => ({ n: constant({ value: 5 }) }), { accepts: { 1: { state: { n: (n) => n.value } } } }),
		);
		const second = defineFacet((h) =>
			h.serve(V3, () => ({ m: constant(9) }), { accepts: { 1: { state: { n: (s) => s.m } } } }),
		);
		await host.load([{ name: "@astra/adapt", facet: first }], context);
		const old = await host.get(V1, {}, context);
		expect(old.n.value).toBe(5);
		await host.reload([{ name: "@astra/adapt", facet: second }], context);
		await flushed();
		let actual: unknown;
		try {
			actual = old.n.value;
		} catch (error) {
			actual = error;
		}
		old.release();
		await host.close(context);
		expect(actual).toBe(9);
	});

	it("maps existing local watches when the consumer's current version becomes an accepted older one", async () => {
		const V1 = local("sol.state", { version: 1, params: {}, members: { x: int() } });
		const V2 = evolve(V1, (e) => e.state("x", obj({ n: int() })));
		const host = createHost({ onError: () => {} });
		try {
			await host.load(
				[{ name: "@sol/state", facet: defineFacet((h) => h.serve(V1, () => ({ x: constant(1) }))) }],
				context,
			);
			const old = await host.get(V1, {}, context);
			const calls = changesOf(await old.x.watch(context));
			await host.reload(
				[
					{
						name: "@sol/state",
						facet: defineFacet((h) =>
							h.serve(V2, () => ({ x: constant({ n: 7 }) }), {
								accepts: { 1: { state: { x: (value) => value.n } } },
							}),
						),
					},
				],
				context,
			);
			(await host.get(V2, {}, context)).release();
			await delivered();
			expect(valuesOf(calls)).toEqual([7]);
		} finally {
			await host.close(context);
		}
	});

	it("rebuilds an existing adapted member's dependencies when a later provider removes that member", async () => {
		const V1 = local("sol.removed-member", { version: 1, params: {}, members: { x: int() } });
		const V2 = evolve(V1, (e) => e.state("x", obj({ n: int() })));
		const V3 = evolve(V2, (e) => e.removeState("x").addState("y", int()));
		const host = createHost({ onError: () => {} });
		try {
			await host.load(
				[
					{
						name: "@sol/state",
						facet: defineFacet((h) =>
							h.serve(V2, () => ({ x: constant({ n: 2 }) }), {
								accepts: { 1: { state: { x: (value) => value.n } } },
							}),
						),
					},
				],
				context,
			);
			const old = await host.get(V1, {}, context);
			expect(old.x.value).toBe(2);
			await host.reload(
				[
					{
						name: "@sol/state",
						facet: defineFacet((h) =>
							h.serve(V3, () => ({ y: constant(7) }), {
								accepts: {
									1: { state: { x: (state) => state.y } },
									2: { state: { x: (state) => ({ n: state.y }) } },
								},
							}),
						),
					},
				],
				context,
			);
			(await host.get(V3, {}, context)).release();
			expect(old.state.value.kind).toBe("live");
			expect(old.x.value).toBe(7);
		} finally {
			await host.close(context);
		}
	});
});

describe("reload: adapted members publish one coherent frame (fix round 1)", () => {
	it("does not publish the new mapping applied to the old attempt's state", async () => {
		const V1 = local("astra.atomic", { version: 1, params: {}, members: { n: int() } });
		const V2 = evolve(V1, (e) => e.state("n", int()));
		const facet = (n: number, factor: number) =>
			defineFacet((h) =>
				h.serve(V2, () => ({ n: constant(n) }), { accepts: { 1: { state: { n: (v) => v * factor } } } }),
			);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@astra/atomic", facet: facet(2, 2) }], context);
		const old = await host.get(V1, {}, context);
		const watch = await old.n.watch(context);
		const changes = changesOf(watch);
		await delivered();
		expect(old.n.value).toBe(4);
		await host.reload([{ name: "@astra/atomic", facet: facet(3, 3) }], context);
		await flushed();
		await delivered();
		const values = changes.map((call) => (call.kind === "value" ? call.value : "failed"));
		await watch.stop();
		old.release();
		await host.close(context);
		expect(values).toEqual([9]);
	});

	it("never computes a new accepted-version mapping over the old provider shape", async () => {
		const V1 = local("sol.mapping-publication", { version: 1, params: {}, members: { x: int() } });
		const V2 = evolve(V1, (e) => e.state("x", obj({ n: int() })));
		const V3 = evolve(V2, (e) => e.state("x", obj({ wrapped: obj({ n: int() }) })));
		const host = createHost({ onError: () => {} });
		try {
			await host.load(
				[
					{
						name: "@sol/state",
						facet: defineFacet((h) =>
							h.serve(V2, () => ({ x: constant({ n: 2 }) }), {
								accepts: { 1: { state: { x: (value) => value.n } } },
							}),
						),
					},
				],
				context,
			);
			const old = await host.get(V1, {}, context);
			const calls = changesOf(await old.x.watch(context));
			await host.reload(
				[
					{
						name: "@sol/state",
						facet: defineFacet((h) =>
							h.serve(V3, () => ({ x: constant({ wrapped: { n: 7 } }) }), {
								accepts: {
									1: { state: { x: (value) => value.wrapped.n } },
									2: { state: { x: (value) => value.wrapped } },
								},
							}),
						),
					},
				],
				context,
			);
			(await host.get(V3, {}, context)).release();
			await delivered();
			expect(valuesOf(calls)).toEqual([7]);
		} finally {
			await host.close(context);
		}
	});
});

describe("reload: an older consumer across a removal (fix round 1)", () => {
	it("keeps an older watch open and heals it after the type is served again", async () => {
		const V1 = local("sol.older-removal", { version: 1, params: {}, members: { x: int() } });
		const V2 = evolve(V1, (e) => e.state("x", obj({ n: int() })));
		const facet = (n: number) =>
			defineFacet((h) =>
				h.serve(V2, () => ({ x: constant({ n }) }), { accepts: { 1: { state: { x: (value) => value.n } } } }),
			);
		const host = createHost({ onError: () => {} });
		try {
			await host.load([{ name: "@sol/older", facet: facet(1) }], context);
			const old = await host.get(V1, {}, context);
			const watch = await old.x.watch(context);
			const calls = changesOf(watch);
			await host.reload([], context);
			await host.reload([{ name: "@sol/older", facet: facet(7) }], context);
			(await host.get(V2, {}, context)).release();
			await delivered();
			// The removal's failure once, then the re-served value, whole.
			expect(valuesOf(calls)).toEqual([{ failed: "sol.older-removal is not served here" }, 7]);
		} finally {
			await host.close(context);
		}
	});
});

describe("reload: keyed members of an older version follow the provider (fix round 1)", () => {
	it("updates an open old-version watch when only its mapping changes", async () => {
		const V1 = local("astra.keyed", { version: 1, params: {}, members: { rows: keyed(int()), set: method(int()) } });
		const V2 = evolve(V1, (e) => e.keyed("rows", obj({ n: int() })));
		const Rows = defineDocument("rows", {
			version: 1,
			schema: obj({ n: int() }),
			initial: () => ({ n: 0 }),
			keyed: true,
		});
		const facet = (factor: number) =>
			defineFacet((h) =>
				h.serve(
					V2,
					(_, self) => {
						const rows = self.document(Rows);
						return {
							rows,
							set: async (n, ctx) => {
								await rows.change(
									"a",
									(draft) => {
										draft.n = n;
									},
									ctx,
								);
								return null;
							},
						};
					},
					{ accepts: { 1: { keyed: { rows: (current) => current.n * factor } } } },
				),
			);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@astra/keyed", facet: facet(2) }], context);
		const old = await host.get(V1, {}, context);
		await old.set(3, context);
		const watch = (await old.rows.watch("a", context))!;
		expect(watch.value).toBe(6);
		watch.start(async () => {});
		await host.reload([{ name: "@astra/keyed", facet: facet(4) }], context);
		await flushed();
		await old.set(5, context);
		await delivered();
		const actual = watch.value;
		const fresh = await old.rows.get("a", context);
		await watch.stop();
		old.release();
		await host.close(context);
		expect({ actual, fresh }).toEqual({ actual: 20, fresh: 20 });
	});

	it("updates mappings of an existing older watch and factory pin", async () => {
		const V1 = local("sol.keyed", {
			version: 1,
			params: {},
			members: { entries: keyed(obj({ old: int() })), set: method(int()) },
		});
		const V2 = evolve(V1, (e) => e.keyed("entries", obj({ n: int() })));
		const V3 = evolve(V2, (e) => e.keyed("entries", obj({ n: int() })));
		const Doc = defineDocument("entries", {
			version: 1,
			schema: obj({ n: int() }),
			keyed: true,
			initial: () => ({ n: 0 }),
		});
		const View = local("sol.keyed.view", { version: 1, params: {}, members: { old: int() } });
		const view = defineFacet((h) =>
			h.serve(View, (_, self) => {
				const pin = self.get(V1, {}).entries.at("k");
				return { old: self.derive([pin], ([value]) => value.old) };
			}),
		);
		const host = createHost({ onError: () => {} });
		try {
			await host.load(
				[
					{
						name: "@sol/keyed",
						facet: defineFacet((h) =>
							h.serve(
								V2,
								(_, self) => {
									const entries = self.document(Doc);
									return {
										entries,
										set: async (n: number, ctx: Context) => {
											await entries.change(
												"k",
												(draft) => {
													draft.n = n;
												},
												ctx,
											);
											return null;
										},
									};
								},
								{ accepts: { 1: { keyed: { entries: (value) => ({ old: value.n }) } } } },
							),
						),
					},
					{ name: "@sol/view", facet: view },
				],
				context,
			);
			const old = await host.get(V1, {}, context);
			const reader = await host.get(View, {}, context);
			await old.set(1, context);
			const watch = (await old.entries.watch("k", context))!;
			const calls = changesOf(watch);
			await host.reload(
				[
					{
						name: "@sol/keyed",
						facet: defineFacet((h) =>
							h.serve(
								V3,
								(_, self) => {
									const entries = self.document(Doc);
									return {
										entries,
										set: async (n: number, ctx: Context) => {
											await entries.change(
												"k",
												(draft) => {
													draft.n = n;
												},
												ctx,
											);
											return null;
										},
									};
								},
								{
									accepts: {
										1: { keyed: { entries: (value) => ({ old: value.n * 10 }) } },
										2: { keyed: { entries: (value) => value } },
									},
								},
							),
						),
					},
					{ name: "@sol/view", facet: view },
				],
				context,
			);
			(await host.get(V3, {}, context)).release();
			await old.set(2, context);
			await delivered();
			expect(valuesOf(calls).at(-1)).toEqual({ old: 20 });
			expect(reader.old.value).toBe(20);
		} finally {
			await host.close(context);
		}
	});
});
