// Reload: keyed members and sources of an older version, refusals, rollbacks, reads while removed or parked.

import { describe, expect, it } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { evolve, int, keyed, local, method, obj } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { AdaptedMembers } from "../../../../src/host/members/adapted.ts";
import { constant } from "../../../../src/state/index.ts";
import { changesOf, delivered, expectCollected, flushed, instancesOf, valuesOf } from "../../../support/observation.ts";

describe("reload: keyed members unchanged at a consumer's version follow a later mapping (fix round 1)", () => {
	const RowsV1 = local("app.rows", {
		version: 1,
		params: {},
		members: { rows: keyed(obj({ n: int() })), set: method(int()) },
	});
	/** v2 adds a member: `rows` is unchanged for v1 consumers. */
	const RowsV2 = evolve(RowsV1, (e) => e.addState("extra", int()));
	/** v3 changes `rows` (same shape): v1 and v2 consumers read it mapped. */
	const RowsV3 = evolve(RowsV2, (e) => e.keyed("rows", obj({ n: int() })));
	const Rows = defineDocument("rows", {
		version: 1,
		schema: obj({ n: int() }),
		initial: () => ({ n: 0 }),
		keyed: true,
	});
	const View = local("app.rows.view", { version: 1, params: {}, members: { n: int() } });
	const ten = (value: { readonly n: number }) => ({ n: value.n * 10 });

	/** Serves `contract` with its keyed rows, `set` writing row "k", and `accepts`. */
	function rows(contract: typeof RowsV1 | typeof RowsV2 | typeof RowsV3, accepts: object) {
		return defineFacet((h) =>
			h.serve(
				contract as typeof RowsV3,
				(_, self) => {
					const docs = self.document(Rows);
					const set = async (n: number, ctx: Context) => {
						await docs.change(
							"k",
							(draft) => {
								draft.n = n;
							},
							ctx,
						);
						return null;
					};
					return (contract === RowsV1 ? { rows: docs, set } : { rows: docs, set, extra: constant(0) }) as never;
				},
				{ accepts } as never,
			),
		);
	}

	/** A v1 consumer's factory pin of row "k". */
	const view = defineFacet((h) =>
		h.serve(View, (_, self) => {
			const pin = self.get(RowsV1, {}).rows.at("k");
			return { n: self.derive([pin], ([value]) => value.n) };
		}),
	);

	/** Loads `first`, watches and pins row "k" as a v1 consumer, reloads to `second`, sets 2 and reads all three. */
	async function across(first: ReturnType<typeof rows>, second: ReturnType<typeof rows>) {
		const host = createHost({ onError: () => {} });
		await host.load(
			[
				{ name: "@app/rows", facet: first },
				{ name: "@app/view", facet: view },
			],
			context,
		);
		const old = await host.get(RowsV1, {}, context);
		const reader = await host.get(View, {}, context);
		await old.set(1, context);
		const watch = (await old.rows.watch("k", context))!;
		watch.start(async () => {});
		await host.reload(
			[
				{ name: "@app/rows", facet: second },
				{ name: "@app/view", facet: view },
			],
			context,
		);
		await flushed();
		await old.set(2, context);
		await delivered();
		const result = { watch: watch.value, get: await old.rows.get("k", context), pin: reader.n.value };
		await watch.stop();
		old.release();
		reader.release();
		await host.close(context);
		return result;
	}

	it("re-maps a key watched and pinned at the provider's current version once a later provider maps it", async () => {
		const result = await across(
			rows(RowsV1, {}),
			rows(RowsV3, { 1: { keyed: { rows: ten } }, 2: { keyed: { rows: ten } } }),
		);
		expect(result).toEqual({ watch: { n: 20 }, get: { n: 20 }, pin: 20 });
	});

	it("re-maps a key of an older version its provider left unchanged once a later provider maps it", async () => {
		const result = await across(
			rows(RowsV2, { 1: {} }),
			rows(RowsV3, { 1: { keyed: { rows: ten } }, 2: { keyed: { rows: ten } } }),
		);
		expect(result).toEqual({ watch: { n: 20 }, get: { n: 20 }, pin: 20 });
	});
});

describe("reload: keyed sources of an older version through a removal (fix round 2)", () => {
	const V1 = local("app.keyed.removal", {
		version: 1,
		params: {},
		members: { rows: keyed(int()), set: method(int()) },
	});
	const V2 = evolve(V1, (e) => e.keyed("rows", obj({ n: int() })));
	const Rows = defineDocument("rows", {
		version: 1,
		schema: obj({ n: int() }),
		initial: () => ({ n: 0 }),
		keyed: true,
	});
	const View = local("app.keyed.removal.view", { version: 1, params: {}, members: { n: int() } });
	const keyMappings = instancesOf(AdaptedMembers, "key");

	/** Serves `V2`, mapping its rows to v1 times `factor`; `set` writes row "a". */
	const rows = (factor: number) =>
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
				{ accepts: { 1: { keyed: { rows: (current) => current.n * factor } } } },
			),
		);

	/** A v1 consumer's factory pin of row "a". */
	const view = defineFacet((h) =>
		h.serve(View, (_, self) => {
			const pin = self.get(V1, {}).rows.at("a");
			return { n: self.derive([pin], ([value]) => value) };
		}),
	);

	it("re-maps an open older keyed watch and a factory pin through the re-served provider (Astra, Sol)", async () => {
		const host = createHost({ onError: () => {} });
		await host.load(
			[
				{ name: "@app/rows", facet: rows(2) },
				{ name: "@app/view", facet: view },
			],
			context,
		);
		const old = await host.get(V1, {}, context);
		const reader = await host.get(View, {}, context);
		await old.set(3, context);
		const watch = (await old.rows.watch("a", context))!;
		const calls = changesOf(watch);
		expect([watch.value, reader.n.value]).toEqual([6, 6]);
		await host.reload([{ name: "@app/view", facet: view }], context);
		await flushed();
		// Frozen while the type is gone: the last mapped value.
		expect(watch.value).toBe(6);
		await host.reload(
			[
				{ name: "@app/rows", facet: rows(4) },
				{ name: "@app/view", facet: view },
			],
			context,
		);
		await flushed();
		await old.set(5, context);
		await delivered();
		expect({ watch: watch.value, get: await old.rows.get("a", context), pin: reader.n.value }).toEqual({
			watch: 20,
			get: 20,
			pin: 20,
		});
		expect(valuesOf(calls).at(-1)).toBe(20);
		await watch.stop();
		old.release();
		reader.release();
		await host.close(context);
	});

	it("keeps no removed instance's mappings once the reference moved, its watch open (decision: references only)", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/rows", facet: rows(2) }], context);
		const from = keyMappings.length;
		const old = await host.get(V1, {}, context);
		await old.set(3, context);
		const watch = (await old.rows.watch("a", context))!;
		watch.start(async () => {});
		// The removed instance's mapping of the key: nothing of it outlives it through the reference.
		const removed = keyMappings.slice(from);
		expect(removed.length).toBeGreaterThan(0);
		await host.reload([], context);
		await host.reload([{ name: "@app/rows", facet: rows(4) }], context);
		// The re-served object's documents start over (no store here).
		await old.set(3, context);
		await delivered();
		expect(watch.value).toBe(12);
		await expectCollected(...removed);
		await watch.stop();
		old.release();
		await host.close(context);
	});
});

describe("reload: a version refusal keeps the waiting reference's last values (fix round 2)", () => {
	const V1 = local("app.version.return", { version: 1, params: {}, members: { n: int() } });
	const V2 = evolve(V1, (e) => e.state("n", obj({ value: int() })));
	const accepted = (value: number) =>
		defineFacet((h) =>
			h.serve(V2, () => ({ n: constant({ value }) }), { accepts: { 1: { state: { n: (v) => v.value } } } }),
		);
	const refused = defineFacet((h) => h.serve(V2, () => ({ n: constant({ value: 2 }) })));

	it("keeps an older watch open while its version is refused and heals it when it is accepted again (Astra)", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/version", facet: accepted(4) }], context);
		const old = await host.get(V1, {}, context);
		const watch = await old.n.watch(context);
		const calls = changesOf(watch);
		let closed = false;
		void watch.closed.then(() => {
			closed = true;
		});
		await host.reload([{ name: "@app/version", facet: refused }], context);
		await delivered();
		expect(old.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		// Its last mapped value, read directly too.
		expect([watch.value, old.n.value]).toEqual([4, 4]);
		await host.reload([{ name: "@app/version", facet: accepted(9) }], context);
		await delivered();
		expect({ closed, watch: watch.value, read: old.n.value, last: valuesOf(calls).at(-1) }).toEqual({
			closed: false,
			watch: 9,
			read: 9,
			last: 9,
		});
		old.release();
		await host.close(context);
	});

	it("heals a watch of the previous current version once a later provider accepts it (Sol)", async () => {
		const host = createHost({ onError: () => {} });
		await host.load(
			[{ name: "@app/version", facet: defineFacet((h) => h.serve(V1, () => ({ n: constant(1) }))) }],
			context,
		);
		const old = await host.get(V1, {}, context);
		const calls = changesOf(await old.n.watch(context));
		await host.reload([{ name: "@app/version", facet: refused }], context);
		(await host.get(V2, {}, context)).release();
		expect(old.state.value.kind).toBe("failed");
		await host.reload([{ name: "@app/version", facet: accepted(3) }], context);
		(await host.get(V2, {}, context)).release();
		await delivered();
		expect(old.state.value.kind).toBe("live");
		expect(valuesOf(calls).at(-1)).toBe(3);
		old.release();
		await host.close(context);
	});
});

describe("reload: watches of one version across a rollback (fix round 2)", () => {
	it("keeps both generations of v1 watches after v1 to v2 to v1 to v2 (Sol)", async () => {
		const V1 = local("app.rollback", { version: 1, params: {}, members: { x: int() } });
		const V2 = evolve(V1, (e) => e.state("x", obj({ n: int() })));
		const v1 = (n: number) => defineFacet((h) => h.serve(V1, () => ({ x: constant(n) })));
		const v2 = (n: number) =>
			defineFacet((h) =>
				h.serve(V2, () => ({ x: constant({ n }) }), { accepts: { 1: { state: { x: (value) => value.n } } } }),
			);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/rollback", facet: v1(1) }], context);
		const first = await host.get(V1, {}, context);
		const firstCalls = changesOf(await first.x.watch(context));
		await host.reload([{ name: "@app/rollback", facet: v2(2) }], context);
		(await host.get(V2, {}, context)).release();
		await host.reload([{ name: "@app/rollback", facet: v1(3) }], context);
		const second = await host.get(V1, {}, context);
		const secondCalls = changesOf(await second.x.watch(context));
		await host.reload([{ name: "@app/rollback", facet: v2(4) }], context);
		(await host.get(V2, {}, context)).release();
		await delivered();
		expect(valuesOf(firstCalls)).toEqual([2, 3, 4]);
		expect(valuesOf(secondCalls)).toEqual([4]);
		expect(second.x.value).toBe(4);
		first.release();
		second.release();
		await host.close(context);
	});
});

describe("reload: an older consumer's reads while its type is removed (fix round 2)", () => {
	const V1 = local("app.removed.value", { version: 1, params: {}, members: { n: int(), gone: int() } });
	const V2 = evolve(V1, (e) => e.state("n", obj({ value: int() })).removeState("gone"));
	const facet = defineFacet((h) =>
		h.serve(V2, () => ({ n: constant({ value: 5 }) }), {
			accepts: { 1: { state: { n: (v) => v.value, gone: (state) => state.n.value + 1 } } },
		}),
	);

	it("reads its last mapped value, not the provider's raw shape, a member read before or not (Astra)", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/removed", facet }], context);
		const old = await host.get(V1, {}, context);
		expect(old.n.value).toBe(5);
		await host.reload([], context);
		// `gone` was never read before the removal: the current version has no such member.
		expect({ n: old.n.value, gone: old.gone.value }).toEqual({ n: 5, gone: 6 });
		old.release();
		await host.close(context);
	});
});

describe("reload: an older consumer's first read during a parked restart (fix round 2)", () => {
	it("maps with the provider whose attempt is shown until the new one goes live (Sol)", async () => {
		const V1 = local("app.lazy", { version: 1, params: {}, members: { x: int() } });
		const V2 = evolve(V1, (e) => e.state("x", obj({ n: int() })));
		const Missing = local("app.lazy.missing", { version: 1, params: {}, members: {} });
		const host = createHost({ onError: () => {} });
		await host.load(
			[{ name: "@app/lazy", facet: defineFacet((h) => h.serve(V1, () => ({ x: constant(1) }))) }],
			context,
		);
		const old = await host.get(V1, {}, context);
		// Nothing read before the reload: the first read comes while the new attempt parks on a missing dependency.
		const v2 = defineFacet((h) =>
			h.serve(
				V2,
				(_, self) => {
					self.get(Missing, {});
					return { x: constant({ n: 7 }) };
				},
				{ accepts: { 1: { state: { x: (value) => value.n } } } },
			),
		);
		await host.reload([{ name: "@app/lazy", facet: v2 }], context);
		await delivered();
		expect(old.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect(old.x.value).toBe(1);
		const calls = changesOf(await old.x.watch(context));
		await host.reload(
			[
				{ name: "@app/lazy", facet: v2 },
				{ name: "@app/missing", facet: defineFacet((h) => h.serve(Missing, () => ({}))) },
			],
			context,
		);
		await delivered();
		expect(old.state.value).toEqual({ kind: "live" });
		expect([old.x.value, valuesOf(calls).at(-1)]).toEqual([7, 7]);
		old.release();
		await host.close(context);
	});
});
