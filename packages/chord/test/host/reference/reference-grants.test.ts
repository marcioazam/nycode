// A reference's binding and grant: released while it binds, its grant while it waits, its own binding's grant, and
// its followed member (ERNDL-1242); split from `reference.test.ts` for the 800-line limit.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../src/context/index.ts";
import {
	arr,
	event,
	evolve,
	int,
	local,
	method,
	nul,
	obj,
	remote,
	str,
	whileFollowed,
} from "../../../src/contracts/index.ts";
import { allow, createHost, defineFacet, type FacetHost } from "../../../src/host/index.ts";
import { ChordObject } from "../../../src/host/object/object.ts";
import { Binding } from "../../../src/host/reference/reference.ts";
import { constant } from "../../../src/state/index.ts";
import type { Source } from "../../../src/state/internal.ts";
import { Read } from "../../../src/store/reads/read.ts";
import { loaded, Server, type TestPrincipal } from "../../support/hosts.ts";
import { linked, tickLabel } from "../../support/links.ts";
import { expectCollected, flushed, until } from "../../support/observation.ts";
import { Desk, desk, waitLive } from "../../support/test-contracts.ts";
import { waitFor } from "../../waiting/wait-for.ts";
import { Store as FollowedStore, followedWorld, serveFollowed } from "../fixtures/worlds/followed.ts";

describe("a binding released while it binds (fix round 5)", () => {
	it("ends cleanly when its object's hold releases it at once, keeping nothing (Sol)", async () => {
		const Type = local("app.reentrant", { version: 1, params: {}, members: { x: int() } });
		const facet = defineFacet((h) => h.serve(Type, () => ({ x: constant(1) })));
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/reentrant", facet }], context);
		let ref = await host.get(Type, {}, context);
		const released = new WeakRef(ref);
		// The type is removed: the reference waits, with its last values.
		await host.reload([], context);
		const bind = Binding.prototype.bind;
		const failures: unknown[] = [];
		const binding = vi.spyOn(Binding.prototype, "bind").mockImplementation(function (this: Binding, target) {
			try {
				bind.call(this, target);
			} catch (error) {
				failures.push(error);
				throw error;
			}
		});
		// `ChordObject.hold` lets a presence derive release a holder synchronously: the binding ends inside its bind.
		const hold = ChordObject.prototype.hold;
		const holding = vi.spyOn(ChordObject.prototype, "hold").mockImplementation(function (this: ChordObject, holder) {
			hold.call(this, holder);
			ref.release();
		});
		try {
			await host.reload([{ name: "@app/reentrant", facet }], context);
			expect(holding).toHaveBeenCalledOnce();
		} finally {
			holding.mockRestore();
			binding.mockRestore();
		}
		expect(failures).toEqual([]);
		expect(ref.state.value.kind).toBe("ended");
		ref = undefined as never;
		await expectCollected(released);
		await host.close(context);
	});
});

describe("a reference's grant while it waits (review round 1, Astra 5)", () => {
	const Board = remote("test.waiting-board", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { title: str(), history: arr(str()) },
		ticks: { historian: { gives: ["history"] } },
	});
	/** The board's plugin, granting every holder `granted`. */
	const serving = (granted: "historian"[]) =>
		defineFacet((h) =>
			h.serve(Board, () => ({ title: constant("t"), history: () => constant(["a"]) }), {
				admit: () => constant(allow({ granted })),
			}),
		);

	it("keeps its last grant and its members while its provider is removed; a new binding replaces the grant", async () => {
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		await host.load([{ name: "@test/board", facet: serving(["historian"]) }], context);
		const board = await host.get(Board, {}, context);
		expect(board.history?.value).toEqual(["a"]);
		await host.reload([], context);
		await flushed();
		expect(board.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		// Waiting, it keeps its grant with its values: `history` is still there, with its last value.
		expect([...board.granted]).toEqual(["historian", "history"]);
		expect(board.history?.value).toEqual(["a"]);
		await host.reload([{ name: "@test/board", facet: serving([]) }], context);
		await waitLive(board);
		expect([board.granted.size, board.history]).toEqual([0, undefined]);
		await host.close(context);
	});
});

describe("a reference's grant (review round 2, Sol 1 and 4)", () => {
	it("a first denial removes the grantable members it showed while it loaded", async () => {
		const { client, server, admit } = await desk();
		await admit("none");
		const held = client.hold(Desk, {}, context);
		// Loading: every grantable member is there, its calls park until the binding decides.
		expect(held.write).toBeDefined();
		await waitFor(async () =>
			expect(await (() => held.state.value)()).toMatchObject({ kind: "failed", cause: { kind: "denied" } }),
		);
		expect([[...held.granted], held.write]).toEqual([[], undefined]);
		await client.close(context);
		await server.close(context);
	});

	it("an older consumer on the same host is granted only the names its version declares", async () => {
		const V1 = remote("test.versions", {
			version: 1,
			params: {},
			hostAddress: Server,
			methods: { first: method() },
			ticks: { one: { gives: ["first"] } },
		});
		const V2 = evolve(V1, (e) => e.addMethod("second", nul(), nul()).addTick("two", { gives: ["second"] }));
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet((h) =>
			h.serve(V2, () => ({ first: async () => null, second: async () => null }), {
				admit: () => constant(allow({ granted: ["one", "two"] })),
				accepts: { 1: {} },
			}),
		);
		await host.load([{ name: "test", facet }], context);
		const older = await host.get(V1, {}, context);
		expect([...older.granted]).toEqual(["one", "first"]);
		await host.close(context);
	});

	it("an older consumer on the same host reads renamed and split ticks back; a current one's grant is the target's set (D153 Q1)", async () => {
		const V1 = remote("test.versions-ticks", {
			version: 1,
			params: {},
			hostAddress: Server,
			methods: { a: method(), c: method(), e: method() },
			ticks: { ace: { gives: ["a", "c", "e"] }, export: {} },
		});
		const V2 = evolve(V1, (e) =>
			e.renameTick("export", "download").splitTick("ace", { ac: { gives: ["a", "c"] }, only_e: { gives: ["e"] } }),
		);
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const run = async () => null;
		const granted = { value: ["ac", "only_e", "download"] as ("ac" | "only_e" | "download")[] };
		const facet = defineFacet((h) =>
			h.serve(V2, () => ({ a: run, c: run, e: run }), {
				admit: () => constant(allow({ granted: granted.value })),
				accepts: { 1: {} },
			}),
		);
		await host.load([{ name: "test", facet }], context);
		const [current, other, older] = [
			await host.get(V2, {}, context),
			await host.get(V2, {}, context),
			await host.get(V1, {}, context),
		];
		expect([[...current.granted].sort(), [...older.granted].sort()]).toEqual([
			["a", "ac", "c", "download", "e", "only_e"],
			["a", "ace", "c", "e", "export"],
		]);
		expect([current.granted === other.granted, older.granted === current.granted]).toEqual([true, false]);
		current.release();
		other.release();
		older.release();
		// Granted only part of the split: the older version has no `ace`, but the members granted by name.
		granted.value = ["ac"];
		const narrow = await host.get(V1, {}, context);
		expect([...narrow.granted].sort()).toEqual(["a", "c"]);
		await host.close(context);
	});

	// Found by the review of round 2 (Opus S1): decision 10's restart half. An older consumer that binds while a
	// restart's old attempt drains a call reads its names back through that attempt's history (`grantedFor` through the
	// instance shown); through the live attempt alone it would get the current version's names. It binds once the
	// successor's admission ran (review of round 3: a signal, not a count of turns).
	it("an older consumer bound while a restart's old attempt drains reads renamed ticks back through it", async () => {
		const V1 = remote("test.restart-ticks", {
			version: 1,
			params: {},
			hostAddress: Server,
			state: { list: arr(str()) },
			methods: { wait: method() },
			ticks: { read: { gives: ["list"] }, export: {} },
		});
		const V2 = evolve(V1, (e) => e.renameTick("export", "download"));
		const gate = Promise.withResolvers<null>();
		const admitting = Promise.withResolvers<void>();
		const facet = (successor: boolean) =>
			defineFacet((h) =>
				h.serve(V2, () => ({ list: () => constant(["a"]), wait: () => gate.promise }), {
					// The successor's admission runs while the old attempt drains (design §6: only its factory waits for the
					// teardown); staging records the derive without running it, so this signals the successor's own attempt.
					admit: (_params, _principal, self) =>
						self.derive([], () => {
							if (successor) admitting.resolve();
							return allow({ granted: ["read", "download"] });
						}),
					accepts: { 1: {} },
				}),
			);
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		await host.load([{ name: "test", facet: facet(false) }], context);
		const current = await host.get(V2, {}, context);
		const running = current.wait(context);
		const reloading = host.reload([{ name: "test", facet: facet(true) }], context);
		await admitting.promise;
		const older = await host.get(V1, {}, context);
		expect([...older.granted].sort()).toEqual(["export", "list", "read"]);
		gate.resolve(null);
		await running;
		await reloading;
		older.release();
		current.release();
		await host.close(context);
	});

	it("keeps its last grant while a replacement provider loads; the grant it binds live with replaces it", async () => {
		const Counter = remote("test.counter", {
			version: 1,
			params: {},
			hostAddress: Server,
			state: { number: str() },
			ticks: { counting: { gives: ["number"] } },
		});
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const granting = defineFacet((h) =>
			h.serve(Counter, () => ({ number: () => constant("one") }), {
				admit: () => constant(allow({ granted: ["counting"] })),
			}),
		);
		// The replacement grants nothing, and opens a native that waits for the gate.
		const replacement = defineFacet((h) =>
			h.serve(
				Counter,
				(_params, _principal, _admitted, self) => {
					self.open(
						async () => {
							started.resolve();
							await gate.promise;
						},
						() => {},
					);
					return { number: () => constant("two") };
				},
				{ admit: () => constant(allow({})) },
			),
		);
		await host.load([{ name: "test", facet: granting }], context);
		const ref = await host.get(Counter, {}, context);
		await host.reload([], context);
		expect([...ref.granted]).toEqual(["counting", "number"]);
		await host.reload([{ name: "test", facet: replacement }], context);
		await started.promise;
		expect([ref.state.value.kind, [...ref.granted], ref.number?.value]).toEqual([
			"loading",
			["counting", "number"],
			"one",
		]);
		gate.resolve();
		await waitFor(async () => expect(await (() => ref.state.value.kind)()).toBe("live"));
		expect([[...ref.granted], ref.number]).toEqual([[], undefined]);
		await host.close(context);
	});
});

describe("a reference's grant is its own binding's (review round 2, granttest F4)", () => {
	const Flagged = remote("test.flagged", {
		version: 1,
		params: {},
		hostAddress: Server,
		state: { s0: str() },
		ticks: { f0: { label: tickLabel("f0") }, reader: { gives: ["s0"] } },
	});
	const serveFlagged = (h: FacetHost<TestPrincipal>): void =>
		h.serve(Flagged, () => ({ s0: () => constant("s0") }), {
			admit: () => constant(allow({ granted: ["f0", "reader"] })),
		});

	it("one made while its link is down joins the shared hold without its grant (F4a)", async () => {
		const { server, client, links } = await linked(serveFlagged);
		const first = client.hold(Flagged, {}, context);
		await waitLive(first);
		expect([...first.granted]).toEqual(["f0", "reader", "s0"]);
		links[1].close();
		await waitFor(async () => expect(await (() => first.state.value.kind)()).toBe("loading"));
		const second = client.hold(Flagged, {}, context);
		expect([second.state.value.kind, [...second.granted]]).toEqual(["loading", []]);
		await client.close(context);
		await server.close(context);
	});

	it("one on the provider's host refused at its version has none of the object's grant (F4b)", async () => {
		const Tick = obj({ y: int() });
		const V1 = remote("test.ticks", {
			version: 1,
			params: {},
			hostAddress: Server,
			state: { s1: str() },
			events: { e0: Tick },
			ticks: { reader: { gives: ["s1"] } },
		});
		const V2 = evolve(V1, (e) => e.event("e0", obj({ y: str() })));
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet((h) =>
			h.serve(V2, (_p, _principal, _admitted, self) => ({ s1: () => constant("s1"), e0: self.events() }), {
				admit: () => constant(allow({ granted: ["reader"] })),
				accepts: { 1: { events: { e0: "refuse" } } },
			}),
		);
		await host.load([{ name: "test", facet }], context);
		const current = await host.get(V2, {}, context);
		const older = host.hold(V1, {}, context);
		await waitFor(async () =>
			expect(await (() => older.state.value)()).toMatchObject({ kind: "failed", cause: { kind: "waiting" } }),
		);
		expect([[...current.granted], [...older.granted]]).toEqual([["reader", "s1"], []]);
		await host.close(context);
	});
});

describe("a reference's followed member (ERNDL-1242)", () => {
	const Panel = local("app.panel", { version: 1, params: {}, members: { shown: whileFollowed(int()), plain: int() } });

	it("has a value only while something follows it through the reference, even over a value the object always has", async () => {
		const { host } = await loaded((h) => h.serve(Panel, () => ({ shown: constant(1), plain: constant(2) })));
		const panel = await host.get(Panel, {}, context);
		expect(panel.plain.value).toBe(2);
		expect(() => panel.shown.value).toThrow("shown: a followed member has a value only while something follows it");
		const watch = await panel.shown.watch(context);
		expect([watch.value, panel.shown.value]).toEqual([1, 1]);
		await watch.stop();
		expect(() => panel.shown.value).toThrow("a followed member has a value only while something follows it");
		await host.close(context);
	});

	it("marks the derives over it when following gives it a value: a derive that found none computes, without a write", async () => {
		const Outer = local("app.outer", { version: 1, params: {}, members: { next: whileFollowed(int()) } });
		const { host } = await loaded((h) => {
			h.serve(Panel, () => ({ shown: constant(7), plain: constant(2) }));
			h.serve(Outer, (_params, self) => ({ next: self.derive([self.get(Panel, {}).shown], ([n]) => n + 1) }));
		});
		const outer = await host.get(Outer, {}, context);
		const watch = await outer.next.watch(context);
		expect(watch.value).toBe(8);
		await watch.stop();
		// Unfollowed, the derive lost its input again: the next watch computes anew.
		expect((await outer.next.watch(context)).value).toBe(8);
		await host.close(context);
	});

	it("keeps no last value of a failed member once nothing follows it", async () => {
		const Failing = local("app.failing", {
			version: 1,
			params: {},
			members: { shown: whileFollowed(int()), fail: method() },
		});
		const { host } = await loaded((h) =>
			h.serve(Failing, (_params, self) => {
				const failing = self.writable(false);
				return {
					shown: self.derive([failing], ([fails]) => {
						if (fails) throw new Error("shown failed");
						return 1;
					}),
					fail: async () => {
						failing.set(true);
						return null;
					},
				};
			}),
		);
		const failing = await host.get(Failing, {}, context);
		const watch = await failing.shown.watch(context);
		expect(watch.value).toBe(1);
		await failing.fail(context);
		await watch.stop();
		// Followed again, its watch has no last good value to open at: it rejects with the failure.
		await expect(failing.shown.watch(context)).rejects.toThrow("shown failed");
		await host.close(context);
	});

	it("becoming followed by a reload keeps an older reference's member followed: its value stays and follows writes", async () => {
		const V1 = remote("app.older", { version: 1, params: {}, hostAddress: () => Server(), state: { n: int() } });
		const V2 = evolve(V1, (e) => e.state("n", whileFollowed(int())));
		const world = await followedWorld();
		const provider = {
			name: "@test/followed",
			facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)),
		};
		await world.server.reload(
			[
				provider,
				{
					name: "@test/older",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(V1, (_params, _principal, self) => ({
							n: self.count(self.get(FollowedStore, {}).notes.of, { board: "b" }),
						})),
					),
				},
			],
			context,
		);
		const store = await world.server.get(FollowedStore, {}, context);
		await store.add({ board: "b", id: 1, author: "x" }, context);
		const older = await world.server.get(V1, {}, context);
		await flushed();
		expect(older.n.value).toBe(1);
		await world.server.reload(
			[
				provider,
				{
					name: "@test/older",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(
							V2,
							(_params, _principal, self) => ({
								n: self.count(self.get(FollowedStore, {}).notes.of, { board: "b" }),
							}),
							{
								accepts: { 1: { state: { n: (n) => n } } },
							},
						),
					),
				},
			],
			context,
		);
		await flushed();
		expect(older.n.value).toBe(1);
		await store.add({ board: "b", id: 2, author: "x" }, context);
		await flushed();
		expect(older.n.value).toBe(2);
		await world.close();
	});

	it.each([
		["shows it loading", "state"],
		["holds a dependent's plain derive back", "dependent"],
		["lets go of the member when its getter is cancelled", "cancel"],
	] as const)("of an older contract, while its first read is held, %s", async (_case, mode) => {
		const V1 = local("app.implied", { version: 1, params: {}, members: { n: int() } });
		const V2 = evolve(V1, (e) => e.state("n", whileFollowed(int())));
		// With params: not an object of the host's life (one with empty params would hold V1 from the start).
		const Summary = local("app.summary", { version: 1, params: { s: str() }, members: { n: int() } });
		const world = await followedWorld();
		const sources: { n?: unknown } = {};
		await world.server.reload(
			[
				{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) },
				{
					name: "@test/implied",
					facet: defineFacet<TestPrincipal>((h) => {
						h.serve(
							V2,
							(_params, self) => {
								const n = self.count(self.get(FollowedStore, {}).notes.of, { board: "b" });
								sources.n = n;
								return { n };
							},
							{ accepts: { 1: { state: { n: (n) => n } } } },
						);
						h.serve(Summary, (_params, self) => ({ n: self.derive([self.get(V1, {}).n], ([n]) => n + 1) }));
					}),
				},
			],
			context,
		);
		await world.server.get(FollowedStore, {}, context);
		// A holder of the current version: the object is live, its count paused.
		const current = await world.server.get(V2, {}, context);
		const entered = Promise.withResolvers<void>();
		const held = Promise.withResolvers<void>();
		const fetch = Read.prototype.fetch;
		Read.prototype.fetch = async function (...args) {
			const run = await fetch.apply(this, args);
			entered.resolve();
			await held.promise;
			return run;
		};
		try {
			if (mode === "state") {
				const older = world.server.hold(V1, {}, context);
				await entered.promise;
				await flushed();
				expect(older.state.value.kind).toBe("loading");
				held.resolve();
				await until(() => older.state.value.kind === "live");
				expect(older.n.value).toBe(0);
				older.release();
			} else if (mode === "dependent") {
				let seen = "waiting";
				const getting = world.server.get(Summary, { s: "1" }, context).then((summary) => {
					seen = String(summary.n.value);
				});
				await entered.promise;
				await flushed();
				expect(seen).toBe("waiting");
				held.resolve();
				await getting;
				expect(seen).toBe("1");
			} else {
				const cancel = withCancel(context);
				const getting = world.server.get(V1, {}, cancel.context).catch(() => undefined);
				await entered.promise;
				cancel.cancel();
				await getting;
				await flushed();
				expect((sources.n as Source).followers).toBe(0);
			}
		} finally {
			held.resolve();
			Read.prototype.fetch = fetch;
			await flushed();
			current.release();
			await world.close();
		}
	});

	it.each([
		["before", "before"],
		["after", "after"],
	] as const)("of an older contract gets its events once hydrated, its listener taken %s it is live", async (_case, when) => {
		const V1 = local("app.pinged", { version: 1, params: {}, members: { n: int(), ping: event(int()) } });
		const V2 = evolve(V1, (e) => e.state("n", whileFollowed(int())));
		const world = await followedWorld();
		let emitter: { emit(value: number): void } | undefined;
		await world.server.reload(
			[
				{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) },
				{
					name: "@test/pinged",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(
							V2,
							(_params, self) => {
								const ping = self.events<number>();
								emitter = ping;
								return { n: self.count(self.get(FollowedStore, {}).notes.of, { board: "b" }), ping };
							},
							{ accepts: { 1: { state: { n: (n) => n } } } },
						),
					),
				},
			],
			context,
		);
		await world.server.get(FollowedStore, {}, context);
		const current = await world.server.get(V2, {}, context);
		const entered = Promise.withResolvers<void>();
		const held = Promise.withResolvers<void>();
		const fetch = Read.prototype.fetch;
		Read.prototype.fetch = async function (...args) {
			const run = await fetch.apply(this, args);
			entered.resolve();
			await held.promise;
			return run;
		};
		try {
			const older = world.server.hold(V1, {}, context);
			await entered.promise;
			expect(older.state.value.kind).toBe("loading");
			const seen: number[] = [];
			const control: number[] = [];
			await current.ping.on(({ value }) => {
				control.push(value);
			}, context);
			const listen = () =>
				older.ping.on(({ value }) => {
					seen.push(value);
				}, context);
			if (when === "before") await listen();
			// Before it is live: no event of its binding.
			emitter!.emit(1);
			await flushed();
			held.resolve();
			await until(() => older.state.value.kind === "live");
			if (when === "after") await listen();
			emitter!.emit(2);
			await flushed();
			expect([control, seen]).toEqual([[1, 2], [2]]);
			older.release();
		} finally {
			held.resolve();
			Read.prototype.fetch = fetch;
			current.release();
			await world.close();
		}
	});

	it("of an older contract that has it plain is followed for the reference's life: hydrated once it has a value", async () => {
		const V1 = remote("app.older", { version: 1, params: {}, hostAddress: () => Server(), state: { n: int() } });
		const V2 = evolve(V1, (e) => e.state("n", whileFollowed(int())));
		const world = await followedWorld();
		const counter = defineFacet<TestPrincipal>((h) =>
			h.serve(
				V2,
				(_params, _principal, self) => ({ n: self.count(self.get(FollowedStore, {}).notes.of, { board: "b" }) }),
				{
					accepts: { 1: { state: { n: (n) => n } } },
				},
			),
		);
		await world.server.reload(
			[
				{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) },
				{ name: "@test/older", facet: counter },
			],
			context,
		);
		await (await world.server.get(FollowedStore, {}, context)).add({ board: "b", id: 1, author: "x" }, context);
		// A holder of the current version first: the object is live and its count paused (nothing follows it).
		const current = await world.server.get(V2, {}, context);
		await flushed();
		expect(() => current.n.value).toThrow("a followed member has a value only while something follows it");
		// The older version has it plain: its reference is hydrated once the count ran for it, and it stays followed.
		const older = await world.server.get(V1, {}, context);
		expect(older.n.value).toBe(1);
		await (await world.server.get(FollowedStore, {}, context)).add({ board: "b", id: 2, author: "x" }, context);
		await flushed();
		expect(older.n.value).toBe(2);
		await world.close();
	});
});
