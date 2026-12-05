// A route's resolve under each codec: failures and re-resolves (slice 10 R2), `host.close` during a resolve, route
// declarations, a route's context and resolve's `opened`; split from `route.test.ts` for the 800-line limit.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, createContextKey, withContextValue } from "../../../src/context/index.ts";
import { hostKind, method, remote, str } from "../../../src/contracts/index.ts";
import { createHost, defineFacet, type Host } from "../../../src/host/index.ts";
import { memoryLinkPair } from "../../../src/link/index.ts";
import { Server, Session, type TestPrincipal } from "../../support/hosts.ts";
import { forEachCodec, PlacedNotes, relayed, serveNotes, transported } from "../../support/links.ts";
import { fakeTimers, flushed } from "../../support/observation.ts";
import { addNote } from "../../support/test-contracts.ts";
import { telling } from "./route-fixtures.ts";

/** Advances fake time by `ms`, then lets links and promises settle. */
async function elapse(ms: number): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
	await transported();
}

forEachCodec(() => {
	describe("resolve failures and re-resolves (no timer, slice 10 R2)", () => {
		fakeTimers();

		it("a rejected resolve fails its holders waiting with its error, is reported, and runs no timer (race 2)", async () => {
			let attempts = 0;
			const { tab, server, errors } = await relayed({
				resolve: async () => {
					attempts++;
					throw new Error("no worker");
				},
			});
			// One relayed from the tab, one the server's own.
			const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
			const own = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			for (const ref of [notes, own]) {
				expect(ref.state.value).toMatchObject({
					kind: "failed",
					cause: { kind: "waiting", error: { code: "unavailable", message: "session|S1: no worker" } },
				});
			}
			expect(errors.server).toMatchObject([{ kind: "resolve_failed", address: "session|S1" }]);
			await elapse(120_000);
			expect(attempts).toBe(1);
		});

		it("a new hold resolves a failed address again; the earlier holders bind on its link without a re-hold (Q1)", async () => {
			let fail = true;
			const { tab, resolves } = await relayed({
				resolve: async (_address, worker) => {
					if (fail) throw new Error("no worker");
					return worker();
				},
			});
			const first = tab.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(first.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
			fail = false;
			const second = tab.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(resolves).toEqual(["session|S1"]);
			expect([first.state.value, second.state.value]).toEqual([{ kind: "live" }, { kind: "live" }]);
		});

		it("RouteHandle.retry resolves a failed address now; a retry of an address nobody holds keeps nothing", async () => {
			let fail = true;
			const { tab, route, resolves } = await relayed({
				resolve: async (_address, worker) => {
					if (fail) throw new Error("no worker");
					return worker();
				},
			});
			const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			fail = false;
			route.retry(Session({ id: "S1" }));
			route.retry(Session({ id: "S9" }));
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
			expect(resolves).toEqual(["session|S1"]);
		});

		// ERNDL-1293 round 2 (Astra M2): the resolve settled its holders after the report, undoing a suspension the
		// host's `onError` had made.
		it("settles before it reports: an onError that suspends the address on resolve_failed leaves every holder suspended", async () => {
			let reports = 0;
			const server = createHost<TestPrincipal>({
				address: Server(),
				principal: { kind: "server" },
				onError: (error) => {
					if (error.kind !== "resolve_failed") return;
					reports++;
					route.suspend(Session({ id: "S1" }));
				},
			});
			const route = server.route(
				Session,
				{
					authorize: () => true,
					resolve: async () => {
						throw new Error("start failed");
					},
				},
				context,
			);
			await server.load([], context);
			const first = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			const second = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			for (const ref of [first, second]) {
				expect(ref.state.value).toMatchObject({
					kind: "failed",
					cause: { kind: "waiting", error: { message: "session|S1: suspended" } },
				});
			}
			expect(reports).toBe(1);
			await server.close(context);
		});

		it("a returned link closed already fails the holders", async () => {
			const { tab } = await relayed({
				resolve: async (address) => {
					const [a, b] = memoryLinkPair();
					b.close();
					await flushed();
					return { link: a, principal: { kind: "worker", session: address.params.id } };
				},
			});
			const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(notes.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting", error: { message: "session|S1: the link closed before its handshake" } },
			});
		});

		it("a link closing before its handshake fails its holders: no re-resolve loop over a worker dying at start", async () => {
			let attempts = 0;
			const { tab } = await relayed({
				resolve: async (address) => {
					attempts++;
					const [a, b] = memoryLinkPair();
					setTimeout(() => b.close(), 10);
					return { link: a, principal: { kind: "worker", session: address.params.id } };
				},
			});
			const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
			await elapse(10);
			expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
			await elapse(120_000);
			expect(attempts).toBe(1);
		});

		it("a dropped link that completed its handshake resolves again at once, once (race 6)", async () => {
			const { tab, resolves, routeLinks, workers } = await relayed();
			const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
			const first = workers.get("session|S1")!;
			routeLinks[0]!.close();
			await transported();
			expect(resolves).toEqual(["session|S1", "session|S1"]);
			expect(workers.get("session|S1")).not.toBe(first);
			expect(notes.state.value).toEqual({ kind: "live" });
			await addNote(workers.get("session|S1")!, "S1", "fresh");
			await transported();
			expect(notes.notes.value).toEqual([{ text: "fresh" }]);
		});

		it("a link whose peer never greets closes after 30 s of silence and fails its holders", async () => {
			// The heartbeat's timer too, before the hosts start it.
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: 0 });
			let attempts = 0;
			const { tab } = await relayed({
				resolve: async (address) => {
					attempts++;
					// Its other end is never read: no hello, no close.
					const [a] = memoryLinkPair();
					return { link: a, principal: { kind: "worker", session: address.params.id } };
				},
			});
			const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
			await elapse(29_000);
			expect(notes.state.value).toEqual({ kind: "loading" });
			// The heartbeat checks every 1.5 s: the silent link closes within it.
			await elapse(2_500);
			expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
			await elapse(120_000);
			expect(attempts).toBe(1);
		});

		it("an address without holds is not resolved again after its link drops", async () => {
			const { tab, resolves, routeLinks } = await relayed();
			const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
			notes.release();
			await transported();
			routeLinks[0]!.close();
			await elapse(60_000);
			expect(resolves).toEqual(["session|S1"]);
		});

		it("a resolve whose holds were all released meanwhile finishes and its link is kept (race 3)", async () => {
			let finish: () => void = () => {};
			const { tab, resolves, routeLinks, server } = await relayed({
				resolve: async (_address, worker) => {
					await new Promise<void>((resolve) => {
						finish = resolve;
					});
					return worker();
				},
			});
			const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			notes.release();
			await transported();
			finish();
			await transported();
			expect(resolves).toEqual(["session|S1"]);
			let closed = false;
			routeLinks[0]!.onClose(() => {
				closed = true;
			});
			await elapse(60_000);
			expect(closed).toBe(false);
			// The kept link serves the next hold without a resolve.
			await tab.get(PlacedNotes, { session: "S1" }, context);
			expect(resolves).toEqual(["session|S1"]);
			await server.close(context);
			expect(closed).toBe(true);
		});
	});
});

forEachCodec(() => {
	describe("host.close during a resolve (race 7)", () => {
		it("aborts the resolve's context and refuses a link returned afterwards: `refused`, then the close", async () => {
			let routing: AbortSignal | undefined;
			let finish: () => void = () => {};
			const seen: string[] = [];
			const { tab, server, routeLinks } = await relayed({
				resolve: async (_address, worker, context) => {
					routing = context.abortSignal;
					await new Promise<void>((resolve) => {
						finish = resolve;
					});
					return telling(worker(), seen);
				},
			});
			tab.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(routing?.aborted).toBe(false);
			await server.close(context);
			expect(routing?.aborted).toBe(true);
			finish();
			await transported();
			expect(seen).toEqual(["refused", "closed"]);
			let closed = false;
			routeLinks[0]!.onClose(() => {
				closed = true;
			});
			expect(closed).toBe(true);
		});
	});

	describe("declaring routes", () => {
		it("is done before load, once per kind", async () => {
			const host = createHost<TestPrincipal>({ onError: () => {} });
			const options = { authorize: () => true, resolve: () => new Promise<never>(() => {}) };
			host.route(Session, options, context);
			expect(() => host.route(Session, options, context)).toThrow("route: session is routed already");
			await host.load([], context);
			expect(() => host.route(hostKind("other"), options, context)).toThrow(
				"route: routes are declared before load",
			);
		});
	});

	describe("a route's context", () => {
		it("is the parent of its resolves and of the work arriving on its links", async () => {
			const App = createContextKey<string>("app");
			const Who = remote("app.who", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				methods: { app: method(undefined, str()) },
			});
			const resolved: (string | undefined)[] = [];
			let worker: Host<TestPrincipal> | undefined;
			const server = createHost<TestPrincipal>({
				address: Server(),
				principal: { kind: "server" },
				onError: () => {},
			});
			server.route(
				Session,
				{
					authorize: () => true,
					resolve: async (address, routing) => {
						resolved.push(routing.value(App));
						const [a, b] = memoryLinkPair();
						worker = createHost<TestPrincipal>({
							address,
							principal: { kind: "worker", session: "S1" },
							onError: () => {},
						});
						worker.connect(b, { principal: { kind: "server" } }, context);
						await worker.load(
							[
								{
									name: "@test/worker",
									facet: defineFacet<TestPrincipal>((h) => void serveNotes(h, PlacedNotes)),
								},
							],
							context,
						);
						return { link: a, principal: { kind: "worker", session: "S1" } };
					},
				},
				withContextValue(App, "the app's", context),
			);
			const facet = defineFacet<TestPrincipal>((h) =>
				h.serve(Who, () => ({ app: async (ctx) => ctx.value(App) ?? "none" })),
			);
			await server.load([{ name: "@test/server", facet }], context);
			server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			await transported();
			// The worker's call reaches the server over the route link: its handler runs under the route's context.
			const who = await worker!.get(Who, {}, context);
			expect(await who.app(context)).toBe("the app's");
			expect(resolved).toEqual(["the app's"]);
		});
	});

	describe("resolve's `opened`", () => {
		it("is told the peer's incarnation at the handshake, before the peer's first call is handled; never for a link closed before it", async () => {
			const Who = remote("app.who", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				methods: { incarnation: method(undefined, str()) },
			});
			const events: string[] = [];
			let worker: Host<TestPrincipal> | undefined;
			const server = createHost<TestPrincipal>({
				address: Server(),
				principal: { kind: "server" },
				onError: () => {},
			});
			server.route(
				Session,
				{
					authorize: () => true,
					resolve: async (address) => {
						const [a, b] = memoryLinkPair();
						const principal = { kind: "worker", session: address.params.id } as const;
						const opened = (incarnation: string) => void events.push(`opened ${incarnation}`);
						if (address.params.id === "dead") {
							b.close();
							return { link: a, principal, opened };
						}
						worker = createHost<TestPrincipal>({ address, principal, onError: () => {} });
						worker.connect(b, { principal: { kind: "server" } }, context);
						await worker.load([], context);
						// Its first call, made before the server has the link: it goes out with the handshake.
						void worker
							.get(Who, {}, context)
							.then(async (who) => events.push(`answered ${await who.incarnation(context)}`));
						return { link: a, principal, opened };
					},
				},
				context,
			);
			const facet = defineFacet<TestPrincipal>((h) =>
				h.serve(Who, () => ({
					incarnation: async (ctx) => {
						events.push(`handled ${ctx.incarnation}`);
						return ctx.incarnation;
					},
				})),
			);
			await server.load([{ name: "@test/server", facet }], context);
			server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			await transported();
			const incarnation = worker!.incarnation;
			expect(events).toEqual([`opened ${incarnation}`, `handled ${incarnation}`, `answered ${incarnation}`]);
			server.hold(PlacedNotes, { session: "dead" }, context);
			await transported();
			expect(events).toHaveLength(3);
		});
	});
});
