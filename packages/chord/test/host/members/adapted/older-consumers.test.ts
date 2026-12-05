// An older consumer of a provider's accepted version: reads, lifetime, mappings per instance and member.

import { describe, expect, it } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { evolve, int, keyed, local, method, obj, str } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { AdaptedMembers } from "../../../../src/host/members/adapted.ts";
import { constant } from "../../../../src/state/index.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	flushed,
	instancesOf,
	metered,
	rejection,
	valuesOf,
} from "../../../support/observation.ts";
import { NotesV1, NotesV2, serveV2 } from "./adapted-test-support.ts";

describe("an older consumer of a provider's accepted version", () => {
	it("reads state mapped, with diffs per commit; its calls are mapped forwards and their results back", async () => {
		const { telemetry, counts } = await metered();
		const host = createHost({ telemetry, onError: () => {} });
		await host.load([{ name: "@test/app", facet: defineFacet((h) => serveV2(h)) }], context);
		const old = await host.get(NotesV1, {}, context);
		const items = changesOf(await old.items.watch(context));
		expect(await old.add({ text: "a" }, context)).toBe(1);
		expect(await old.add({ text: "b" }, context)).toBe(2);
		await delivered();
		expect(items).toEqual([
			{ kind: "value", value: ["a"], ops: [["p", [], 0, 0, ["a"]]], retired: false },
			{ kind: "value", value: ["a", "b"], ops: [["p", [], 1, 0, ["b"]]], retired: false },
		]);
		// Once for the watch's first value, then once per commit: never per consumer or per read.
		expect(counts()["chord.contract.adapts"]).toBe(3);
		expect(old.items.value).toEqual(["a", "b"]);
		expect(counts()["chord.contract.adapts"]).toBe(3);
		await host.close(context);
	});

	it("calls the provider's replacement of a removed method; a refused one fails contract_mismatch", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@test/app", facet: defineFacet((h) => serveV2(h)) }], context);
		const old = await host.get(NotesV1, {}, context);
		expect(await old.clear(context)).toBeNull();
		await host.close(context);
	});

	it("is refused a binding whose member the provider refuses: it waits contract_mismatch", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@test/app", facet: defineFacet((h) => serveV2(h, true)) }], context);
		const old = host.hold(NotesV1, {}, context);
		await flushed();
		expect(old.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { code: "contract_mismatch" } },
		});
		expect(await rejection(old.clear(context))).toMatchObject({ code: "contract_mismatch" });
		await host.close(context);
	});

	it("reads keyed members mapped per key: get, watch and a factory's at(key)", async () => {
		const View = local("app.view", { version: 1, params: { key: str() }, members: { title: str() } });
		const host = createHost({ onError: () => {} });
		await host.load(
			[
				{ name: "@test/app", facet: defineFacet((h) => serveV2(h)) },
				{
					name: "@test/view",
					facet: defineFacet((h) =>
						h.serve(View, ({ key }, self) => {
							const note = self.get(NotesV1, {}).notes.at(key);
							return { title: self.derive([note], ([value]) => value.title) };
						}),
					),
				},
			],
			context,
		);
		const old = await host.get(NotesV1, {}, context);
		await old.add({ text: "a" }, context);
		expect(await old.notes.get("a", context)).toEqual({ title: "a" });
		const watch = (await old.notes.watch("a", context))!;
		expect(watch.value).toEqual({ title: "a" });
		const view = await host.get(View, { key: "a" }, context);
		expect(view.title.value).toBe("a");
		await host.close(context);
	});
});

describe("adapted members' lifetime (fix round 1)", () => {
	const adapted = instancesOf(AdaptedMembers, "member");

	it("drops an older version's adapted members when its last consumer leaves, while the object lives on", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@test/app", facet: defineFacet((h) => serveV2(h)) }], context);
		const current = await host.get(NotesV2, {}, context);
		const from = adapted.length;
		const old = await host.get(NotesV1, {}, context);
		expect(old.items.value).toEqual([]);
		expect(adapted.length).toBeGreaterThan(from);
		// The older version's: those of the version shown stay while the object lives (the mappings read them).
		const older = adapted.slice(from).filter((ref) => ref.deref()?.version === 1);
		expect(older.length).toBeGreaterThan(0);
		old.release();
		await flushed();
		await expectCollected(...older);
		expect(current.state.value).toEqual({ kind: "live" });
		await host.close(context);
	});
});

describe('an older consumer keeps nothing of its instance\'s mapping (decision "References are the only indirection")', () => {
	const mappings = instancesOf(AdaptedMembers, "member");

	it("lets an ended instance's mapping derives go while the older reference waits with an open watch", async () => {
		const M1 = local("app.mapped.gc", { version: 1, params: {}, members: { n: int() } });
		const M2 = evolve(M1, (e) => e.state("n", obj({ value: int() })));
		const facet = defineFacet((h) =>
			h.serve(M2, () => ({ n: constant({ value: 4 }) }), { accepts: { 1: { state: { n: (v) => v.value } } } }),
		);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/mapped", facet }], context);
		const from = mappings.length;
		const old = await host.get(M1, {}, context);
		const calls = changesOf(await old.n.watch(context));
		const used = mappings.slice(from);
		expect(used.length).toBeGreaterThan(0);
		await host.reload([], context);
		await delivered();
		// Its last mapped value and the failure once; the instance's mapping went with it.
		expect([old.n.value, valuesOf(calls)]).toEqual([4, [{ failed: "app.mapped.gc is not served here" }]]);
		await expectCollected(...used);
		old.release();
		await host.close(context);
	});
});

describe("an instance's mapping detaches only what it made (final review)", () => {
	it("keeps an unchanged member, the instance's own derive, when the last older reference leaves (Astra)", async () => {
		const D1 = local("app.shared-derive", { version: 1, params: {}, members: { n: int(), set: method(int()) } });
		const D2 = evolve(D1, (e) => e.addState("extra", int()));
		const Counter = defineDocument("counter", { version: 1, schema: obj({ n: int() }), initial: () => ({ n: 1 }) });
		const facet = defineFacet((h) =>
			h.serve(
				D2,
				(_, self) => {
					const counter = self.document(Counter);
					const set = async (n: number, ctx: Context) => {
						await counter.change((draft) => {
							draft.n = n;
						}, ctx);
						return null;
					};
					return { n: self.derive([counter], ([c]) => c.n * 2), extra: constant(0), set };
				},
				{ accepts: { 1: {} } },
			),
		);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/derive", facet }], context);
		const newer = await host.get(D2, {}, context);
		const older = await host.get(D1, {}, context);
		// v1 reads `n` unchanged: the instance's own derive, not a mapping.
		expect(older.n.value).toBe(2);
		const calls = changesOf(await newer.n.watch(context));
		older.release();
		await newer.set(3, context);
		await delivered();
		expect([newer.n.value, valuesOf(calls)]).toEqual([6, [6]]);
		newer.release();
		await host.close(context);
	});
});

describe("keyed mappings per member (final review)", () => {
	it("maps one document exposed as two keyed members through each member's own mapping (Astra)", async () => {
		const K1 = local("app.keyed-alias", {
			version: 1,
			params: {},
			members: { first: keyed(int()), second: keyed(int()), set: method(int()) },
		});
		const K2 = evolve(K1, (e) => e.keyed("first", obj({ n: int() })).keyed("second", obj({ n: int() })));
		const Rows = defineDocument("rows", {
			version: 1,
			schema: obj({ n: int() }),
			initial: () => ({ n: 0 }),
			keyed: true,
		});
		const facet = defineFacet((h) =>
			h.serve(
				K2,
				(_, self) => {
					const rows = self.document(Rows);
					const set = async (n: number, ctx: Context) => {
						await rows.change(
							"a",
							(draft) => {
								draft.n = n;
							},
							ctx,
						);
						return null;
					};
					return { first: rows, second: rows, set };
				},
				{ accepts: { 1: { keyed: { first: (value) => value.n, second: (value) => value.n * 10 } } } },
			),
		);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/keyed-alias", facet }], context);
		const ref = await host.get(K1, {}, context);
		await ref.set(5, context);
		const first = (await ref.first.watch("a", context))!;
		const second = (await ref.second.watch("a", context))!;
		expect({ first: first.value, second: second.value, read: await ref.second.get("a", context) }).toEqual({
			first: 5,
			second: 50,
			read: 50,
		});
		await first.stop();
		await second.stop();
		ref.release();
		await host.close(context);
	});
});
