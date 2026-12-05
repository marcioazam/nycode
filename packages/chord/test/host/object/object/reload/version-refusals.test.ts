// Static per-provider version refusals, restarts, and failed successors.

import { describe, expect, it, vi } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../../src/context/index.ts";
import {
	bool,
	evolve,
	int,
	local,
	method,
	obj,
	queries,
	remote,
	type Static,
	str,
} from "../../../../../src/contracts/index.ts";
import { broken } from "../../../../../src/data/index.ts";
import {
	allow,
	type Ctx,
	createHost,
	defineFacet,
	type FacetHost,
	type HostError,
	type Reference,
	type StoreSelf,
} from "../../../../../src/host/index.ts";
import { ChordObject } from "../../../../../src/host/object/object.ts";
import { memoryLinkPair } from "../../../../../src/link/index.ts";
import { constant } from "../../../../../src/state/index.ts";
import { defineTable, query } from "../../../../../src/store/index.ts";
import { SERVER_ADDRESS, Server, type TestPrincipal } from "../../../../support/hosts.ts";
import { linked, RawPeer, statesOf, testCodec, tickLabel, transported } from "../../../../support/links.ts";
import { delivered, expectCollected, flushed, instancesOf } from "../../../../support/observation.ts";
import { memoryStore } from "../../../../support/stores.ts";
import { waitFor } from "../../../../waiting/wait-for.ts";

describe("a refused older consumer waits unbound as before slice 15 (review round 2, Opus)", () => {
	it("is reported unbound_long, is no holder and keeps nothing lingering, on its host and over a link", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: 0 });
		try {
			const V1 = remote("test.refused-old", {
				version: 1,
				params: {},
				hostAddress: Server,
				state: { s: str(), old: str() },
			});
			const V2 = evolve(V1, (e) => e.removeState("old"));
			const { server, client, errors } = await linked((h) =>
				h.serve(V2, () => ({ s: constant("s") }), { accepts: { 1: { state: { old: "refuse" } } } }),
			);
			const local = server.hold(V1, {}, context);
			const remoteRef = client.hold(V1, {}, context);
			await vi.advanceTimersByTimeAsync(6_500);
			expect([local.state.value.kind, remoteRef.state.value.kind]).toEqual(["failed", "failed"]);
			expect(errors.server.map((error) => error.kind)).toEqual(["unbound_long", "unbound_long"]);
			// No holder: nobody is listed, so the object keeps nothing lingering for them.
			const presence = await Promise.all(
				[V1, V2].map(async (Type) => (await server.references(Type).watch(context)).value),
			);
			expect(presence).toEqual([[], []]);
			await client.close(context);
			await server.close(context);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("refusals are static per provider and version (final review, Astra and Sol)", () => {
	const held = instancesOf(ChordObject, "hold");
	const FinalGate = local("test.finalgate", {
		version: 1,
		params: { id: str() },
		members: { mode: str(), set: method(str()) },
	});
	const V1 = remote("test.final4", {
			version: 1,
			params: { id: str() },
			hostAddress: () => Server(),
			events: { e: str() },
			ticks: { listener: { gives: ["e"] } },
		}),
		V2 = evolve(V1, (e) => e.event("e", obj({ v: str() }))),
		V3 = evolve(V2, (e) => e.addState("n", int()));
	const setup = (h: FacetHost<TestPrincipal>) => {
		h.serve(FinalGate, (_, self) => {
			const mode = self.writable("e");
			return {
				mode: self.derive([mode], ([v]) => v),
				set: async (v: string) => {
					mode.set(v);
					return null;
				},
			};
		});
		h.serve(V2, (_p, _who, _data, self) => ({ e: () => self.events() }), {
			accepts: { 1: { events: { e: "refuse" } } },
			linger: 60_000,
			admit: (params, _who, self) =>
				self.derive([self.get(FinalGate, { id: params.id }).mode], ([v]) =>
					allow({ granted: v === "none" ? [] : (["listener"] as const) }),
				),
		});
	};
	it("a refused hold arriving during linger waits for a publication, whatever the gate says (static refusals)", async () => {
		const { server, client } = await linked(setup);
		try {
			const params = { id: "A" },
				gate = await server.get(FinalGate, params, context),
				curr = await server.get(V2, params, context);
			curr.release();
			expect(server.activity.value.lingering).toBe(1);
			const old = server.hold(V1, params, context);
			await waitFor(() => expect(old.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } }));
			// Refused, it holds nothing: the object lingers on, its timer running.
			expect(server.activity.value.lingering).toBe(1);
			await gate.set("none", context);
			await delivered();
			await delivered();
			// Refusals are static ((B)): the grant going changes nothing for it.
			expect(old.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		} finally {
			await client.close(context);
			await server.close(context);
		}
	});
	it("a decision on A does not make an unrelated unsupported wire version of B flap", async () => {
		const { server, client } = await linked(setup);
		try {
			const wrong = client.hold(V3, { id: "B" }, context);
			await waitFor(() => expect(wrong.state.value.kind).toBe("failed"));
			const frames = statesOf(await wrong.state.watch(context));
			await delivered();
			const at = frames.length;
			const p = { id: "A" },
				gate = await server.get(FinalGate, p, context),
				a = server.hold(V1, p, context);
			await waitFor(() => expect(a.state.value.kind).toBe("failed"));
			await gate.set("none", context);
			await delivered();
			await delivered();
			expect(frames.slice(at)).toEqual([]);
		} finally {
			await client.close(context);
			await server.close(context);
		}
	});

	it("a link closing on the presence departure cannot leave a released hold in the refused set", async () => {
		const V1 = remote("test.closer", { version: 1, params: {}, hostAddress: Server, state: { x: str() } }),
			V2 = evolve(V1, (e) => e.removeState("x")),
			Watcher = remote("test.watcher4", { version: 1, params: {}, hostAddress: Server, state: { count: int() } });
		const server = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const watcher = {
			name: "watch",
			facet: defineFacet((h) =>
				h.serve(Watcher, (_, _p, self) => ({ count: self.derive([h.references(V1)], ([refs]) => refs.length) })),
			),
		};
		const one = { name: "test", facet: defineFacet((h) => h.serve(V1, () => ({ x: constant("old") }))) };
		const two = {
			name: "test",
			facet: defineFacet((h) => h.serve(V2, () => ({}), { accepts: { 1: { state: { x: "refuse" } } } })),
		};
		let armed = false;
		try {
			await server.load([watcher, one], context);
			const [a, b] = memoryLinkPair();
			const codec = testCodec();
			server.accept(
				{
					send(bytes) {
						const m = codec.decode(bytes);
						if (armed && m.kind === "state" && m.holds.some((h) => h.hold === 0)) a.close();
						else a.send(bytes);
					},
					close: () => a.close(),
					onClose: (fn) => a.onClose(fn),
					onMessage: (fn) => a.onMessage(fn),
				},
				{ principal: { kind: "owner" }, codec },
				context,
			);
			const peer = new RawPeer(b);
			for (const [id, type] of [Watcher, V1].entries()) {
				peer.send({
					kind: "hold",
					hold: id,
					type: type.name,
					version: type.version,
					fingerprint: type.fingerprint,
					address: SERVER_ADDRESS,
					params: "{}",
				});
				await peer.next("bound");
				await transported();
			}
			const obj = held.at(-1)!.deref()!;
			expect(obj.served.contract.name).toBe(V1.name);
			armed = true;
			await server.reload([watcher, two], context);
			await transported();
			expect(peer.closed).toBe(true);
			expect(obj.state.kind).toBe("ended");
		} finally {
			await server.close(context);
		}
	});

	it("an unbound waiter does not keep a removed provider object", async () => {
		const V1 = local("test.gcrefused", { version: 1, params: { id: str() }, members: { x: str() } });
		const V2 = evolve(V1, (e) => e.removeState("x"));
		const host = createHost({ onError: () => {} });
		let waiting: Reference<typeof V1> | undefined;
		try {
			await host.load(
				[
					{
						name: "test",
						facet: defineFacet((h) => h.serve(V2, () => ({}), { accepts: { 1: { state: { x: "refuse" } } } })),
					},
				],
				context,
			);
			const ref = host.hold(V1, { id: "a" }, context);
			waiting = ref;
			await waitFor(() => expect(ref.state.value.kind).toBe("failed"));
			// The object its hold was refused by, made for it.
			const object = held.at(-1)!;
			await host.reload([], context);
			await delivered();
			await flushed();
			// Collected while its refused waiter still waits: the waiter keeps nothing of it.
			let retained = false;
			try {
				await expectCollected(object);
			} catch {
				retained = true;
			}
			ref.release();
			await flushed();
			await expectCollected(object);
			expect(retained).toBe(false);
		} finally {
			waiting?.release();
			await host.close(context);
		}
	});
	it("a quiet placement into a new loading object announces loading to the wire", async () => {
		const one = remote("test.quiet4", { version: 1, params: {}, hostAddress: Server, state: { x: str() } }),
			two = evolve(one, (e) => e.removeState("x"));
		const { server, client } = await linked((h) =>
			h.serve(two, () => ({}), { accepts: { 1: { state: { x: "refuse" } } } }),
		);
		const opening = Promise.withResolvers<void>();
		try {
			const local = server.hold(one, {}, context),
				peer = client.hold(one, {}, context);
			await waitFor(() => expect([local.state.value.kind, peer.state.value.kind]).toEqual(["failed", "failed"]));
			await server.reload([], context);
			const p = server.reload(
				[
					{
						name: "test",
						facet: defineFacet((h) =>
							h.serve(one, (_, _p, self) => {
								self.open(
									async () => {
										await opening.promise;
										return 0;
									},
									() => {},
								);
								return { x: constant("now") };
							}),
						),
					},
				],
				context,
			);
			await delivered();
			await delivered();
			const states = [local.state.value.kind, peer.state.value.kind];
			opening.resolve();
			await p;
			await waitFor(() => expect([local.state.value.kind, peer.state.value.kind]).toEqual(["live", "live"]));
			expect(states).toEqual(["loading", "loading"]);
		} finally {
			opening.resolve();
			await client.close(context);
			await server.close(context);
		}
	});
	// Refused waiters are placed only at their own object's next decision or at publication.

	it("an object's new grant does not reset another request's unbound_long deadline", async () => {
		const Change = local("test.reconsider.change", {
			version: 1,
			params: {},
			members: { value: bool(), change: method() },
		});
		const V1 = remote("test.reconsider", {
			version: 1,
			params: { id: str() },
			hostAddress: () => Server(),
			events: { e: str() },
			ticks: { select: { label: tickLabel("select") } },
		});
		const V2 = evolve(V1, (e) => e.event("e", obj({ x: str() })));
		const V3 = evolve(V2, (e) => e.addState("title", str()));
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: 0 });
		const errors: HostError[] = [];
		const host = createHost({
			address: Server(),
			principal: { kind: "server" },
			onError: (error) => errors.push(error),
		});
		try {
			await host.load(
				[
					{
						name: "test",
						facet: defineFacet((h) => {
							h.serve(Change, (_, self) => {
								const value = self.writable(false);
								return {
									value: self.derive([value], ([v]) => v),
									change: async () => {
										value.set(true);
										return null;
									},
								};
							});
							h.serve(V2, (_, _principal, _admitted, self) => ({ e: self.events() }), {
								admit: ({ id }, _principal, self) =>
									self.derive([self.get(Change, {}).value], ([v]) =>
										allow({ granted: id === "a" && v ? (["select"] as const) : [] }),
									),
								accepts: { 1: { events: { e: "refuse" } } },
							});
						}),
					},
				],
				context,
			);
			const a = host.hold(V1, { id: "a" }, context);
			const b = host.hold(V3, { id: "b" }, context);
			await flushed();
			expect([a.state.value.kind, b.state.value.kind]).toEqual(["failed", "failed"]);
			await vi.advanceTimersByTimeAsync(4000);
			await (await host.get(Change, {}, context)).change(context);
			await vi.advanceTimersByTimeAsync(1001);
			expect(errors).toContainEqual(
				expect.objectContaining({
					kind: "unbound_long",
					since: 0,
					error: expect.objectContaining({ message: expect.stringMatching(/v3/) }),
				}),
			);
		} finally {
			await host.close(context);
			vi.useRealTimers();
		}
	});

	it("a wire waiter placed quietly on a newly served object gets the loading transition", async () => {
		const V1 = remote("test.quiet-replacement", {
			version: 1,
			params: {},
			hostAddress: Server,
			events: { e: str() },
		});
		const V2 = evolve(V1, (e) => e.event("e", obj({ x: str() })));
		const { client, server } = await linked((h) =>
			h.serve(V2, (_, _p, self) => ({ e: self.events() }), { accepts: { 1: { events: { e: "refuse" } } } }),
		);
		const gate = Promise.withResolvers<void>();
		const opened = Promise.withResolvers<void>();
		try {
			const local = server.hold(V1, {}, context);
			const peer = client.hold(V1, {}, context);
			await waitFor(async () =>
				expect(await (() => [local.state.value.kind, peer.state.value.kind])()).toEqual(["failed", "failed"]),
			);
			await server.reload([], context);
			await server.reload(
				[
					{
						name: "@test/notes",
						facet: defineFacet((h) =>
							h.serve(V1, (_, _p, self) => {
								self.open(
									async () => {
										opened.resolve();
										await gate.promise;
									},
									() => {},
								);
								return { e: self.events() };
							}),
						),
					},
				],
				context,
			);
			await opened.promise;
			await flushed();
			expect([local.state.value.kind, peer.state.value.kind]).toEqual(["loading", "loading"]);
		} finally {
			gate.resolve();
			await client.close(context);
			await server.close(context);
		}
	});
});

describe("a restart's old attempt and the versions it refuses (final check, Astra 1 and 2, Sol)", () => {
	/** v2 removed v1's `gone`: its provider maps it for v1 or refuses it (and so v1). */
	const V1 = local("test.restart-refusal", {
		version: 1,
		params: {},
		members: { x: str(), gone: str(), work: method(undefined, str()) },
	});
	const V2 = evolve(V1, (e) => e.removeState("gone"));
	/** A v2 provider showing `text` as `x`, v1's `gone` as `gone` says; `work` waits for `gate`, then runs `then`. */
	const provider = (
		text: string,
		gone: "refuse" | "map",
		gate: Promise<void>,
		then: (ctx: Ctx) => Promise<string> = async () => "ok",
	) =>
		defineFacet((h) =>
			h.serve(
				V2,
				() => ({
					x: constant(text),
					work: async (ctx) => {
						await gate;
						return then(ctx);
					},
				}),
				{ accepts: { 1: { state: { gone: gone === "refuse" ? "refuse" : () => "mapped" } } } },
			),
		);

	it("a getter old work makes in the drain uses the old attempt that serves its version (Astra 1)", async () => {
		const gate = Promise.withResolvers<void>();
		const readsV1 = async (ctx: Ctx) => (await ctx.get(V1, {})).x.value;
		const host = createHost({ onError: () => {} });
		try {
			await host.load([{ name: "test", facet: provider("old", "map", gate.promise, readsV1) }], context);
			const working = (await host.get(V2, {}, context)).work(context);
			await flushed();
			// The successor refuses v1; the old attempt, still draining, maps it.
			await host.reload([{ name: "test", facet: provider("new", "refuse", gate.promise) }], context);
			gate.resolve();
			expect(await working).toBe("old");
		} finally {
			gate.resolve();
			await host.close(context);
		}
	});

	it("a version the old attempt refuses reads nothing of it while the successor that serves it waits (Astra 2, Sol)", async () => {
		const gate = Promise.withResolvers<void>();
		const host = createHost({ onError: () => {} });
		try {
			await host.load([{ name: "test", facet: provider("old", "refuse", gate.promise) }], context);
			const working = (await host.get(V2, {}, context)).work(context);
			await flushed();
			const ref = host.hold(V1, {}, context);
			expect(ref.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
			// The successor maps v1; the drain keeps the old attempt open, which refuses v1 every member.
			await host.reload([{ name: "test", facet: provider("new", "map", gate.promise) }], context);
			expect(ref.state.value.kind).toBe("loading");
			expect(() => ref.x.value).toThrow(expect.objectContaining({ code: "not_ready" }));
			gate.resolve();
			await working;
			await waitFor(() => expect(ref.x.value).toBe("new"));
		} finally {
			gate.resolve();
			await host.close(context);
		}
	});

	it("a version the old attempt refuses pages no named query of it while the successor that serves it waits (Astra, Sol)", async () => {
		const Rows = defineTable("test-rows", { version: 1, columns: { id: str() }, key: ["id"] });
		const All = obj({});
		const Q1 = local("test.restart-refusal-query", {
			version: 1,
			params: {},
			members: { refused: str(), rows: queries(str(), { all: All }), put: method(), drain: method() },
		});
		const Q2 = evolve(Q1, (e) => e.removeState("refused"));
		const gate = Promise.withResolvers<void>();
		const running = Promise.withResolvers<void>();
		/** The members both versions share: `rows` maps each row to `text`; `drain` waits for `gate`. */
		const members = (self: StoreSelf, text: string) => {
			const table = self.table(Rows);
			return {
				rows: self.queries(table, { map: () => text }, { all: (_: Static<typeof All>) => query(Rows) }),
				put: async (ctx: Context) => {
					await self.tx(async (tx) => tx.put(table, { id: "row" }), ctx);
					return null;
				},
				drain: async () => {
					running.resolve();
					await gate.promise;
					return null;
				},
			};
		};
		const v2 = defineFacet((h) =>
			h.serve(Q2, (_, self) => members(self, "old"), { accepts: { 1: { state: { refused: "refuse" } } } }),
		);
		const v1 = defineFacet((h) =>
			h.serve(Q1, (_, self) => ({ ...members(self, "new"), refused: constant("present") })),
		);
		const store = await memoryStore();
		const host = createHost({ store, onError: () => {} });
		try {
			await host.load([{ name: "test", facet: v2 }], context);
			const current = await host.get(Q2, {}, context);
			await current.put(context);
			const ref = host.hold(Q1, {}, context);
			const working = current.drain(context);
			await running.promise;
			// The successor serves v1; the draining old attempt, which refuses it, pages nothing for it.
			await host.reload([{ name: "test", facet: v1 }], context);
			expect(ref.state.value.kind).toBe("loading");
			expect(() => ref.rows.all.page({}, 1, context)).toThrow(expect.objectContaining({ code: "not_ready" }));
			gate.resolve();
			await working;
			await waitFor(() => expect(ref.state.value.kind).toBe("live"));
			expect((await ref.rows.all.page({}, 1, context)).items).toEqual(["new"]);
		} finally {
			gate.resolve();
			await host.close(context);
			await store.close(context);
		}
	});
});

describe("a failed successor and the versions it refuses (final check, Astra)", () => {
	const V1 = remote("test.failed-refusal", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { s: str(), x: str() },
	});
	const V2 = evolve(V1, (e) => e.removeState("x"));
	/** v2 refusing v1 (its `x`), whose objects fail opening their native. */
	const failing = defineFacet<TestPrincipal>((h) =>
		h.serve(
			V2,
			(_p, _principal, self) => {
				self.open(
					async () => {
						throw broken(new Error("open failed"));
					},
					() => {},
				);
				return { s: constant("new") };
			},
			{ accepts: { 1: { state: { x: "refuse" } } } },
		),
	);

	for (const where of ["on its host", "over a link"] as const) {
		it(`an existing holder of a version a failing successor refuses waits as a fresh one does (${where})`, async () => {
			const { server, client } = await linked((h) => h.serve(V1, () => ({ s: constant("old"), x: constant("x") })));
			const holder = where === "on its host" ? server : client;
			const existing = await holder.get(V1, {}, context);
			await server.reload([{ name: "@test/app", facet: failing }], context);
			await waitFor(() => expect(existing.state.value.kind).toBe("failed"));
			const fresh = holder.hold(V1, {}, context);
			await waitFor(() => expect(fresh.state.value.kind).toBe("failed"));
			// The failure is no answer for v1: both wait for a provider that serves it, and nobody is listed.
			for (const ref of [existing, fresh]) {
				expect(ref.state.value).toMatchObject({ cause: { kind: "waiting", error: { code: "contract_mismatch" } } });
			}
			expect((await server.references(V1).watch(context)).value).toEqual([]);
			await client.close(context);
			await server.close(context);
		});
	}
});
