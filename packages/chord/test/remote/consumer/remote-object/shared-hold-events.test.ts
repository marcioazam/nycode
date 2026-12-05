// References sharing one wire hold: events, cancellation, admission, cost, telemetry and GC.

import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "../../../../src/context/index.ts";
import { hostKind, int, method, remote, str } from "../../../../src/contracts/index.ts";
import type { ChordError } from "../../../../src/data/index.ts";
import { createHost, defineFacet, type FacetHost, type Host, type Reference } from "../../../../src/host/index.ts";
import { resolveWatchable } from "../../../../src/host/reference/reference/member-handles.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart } from "../../../../src/link/internal.ts";
import { RemoteObject } from "../../../../src/remote/consumer/remote-object.ts";
import { Path } from "../../../../src/remote/path.ts";
import { constant } from "../../../../src/state/index.ts";
import { Server, Session, type TestPrincipal } from "../../../support/hosts.ts";
import {
	bindHold,
	bindNext,
	EDITOR,
	linked,
	Notes,
	PlacedNotes,
	RawPeer,
	rawParent,
	rawProvider,
	relayed,
	serveNotes,
	statesOf,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import { delivered, expectCollected, instancesOf, rejection } from "../../../support/observation.ts";
import { MATCH_PLAYER, Match, waitLive } from "../../../support/test-contracts.ts";
import { bindPanel, opened, Panel, setX, taken } from "./remote-object-test-support.ts";

describe('references sharing one wire hold (decision "References share one wire hold")', () => {
	describe("events", () => {
		const PLAYER = wireNames(Match, MATCH_PLAYER);

		/** An `event` message of `Match`'s paddle for `hold` with `y`. */
		const paddle = (peer: RawPeer, hold: number, ...ys: number[]): void =>
			peer.send({
				kind: "event",
				events: ys.map((y) => ({ hold, member: PLAYER.events.paddle!, at: 1, value: jsonPart({ y }) })),
			});

		/** `Match` bound as a player over a raw provider: two references to it. */
		const match = async () => {
			const { client, peer } = await rawProvider();
			const a = client.hold(Match, { id: 1 }, context) as unknown as Reference<typeof Match>;
			const { hold } = await peer.next("hold");
			const members = [{ member: PLAYER.state.score!, value: jsonPart(0) }];
			peer.send({ kind: "bound", holds: [{ hold, granted: PLAYER.granted, members, failed: [] }] });
			await waitLive(a);
			return { client, peer, hold, a };
		};

		it("a subscription survives its reference's retry alone after too_large/part: the private hold's events reach it", async () => {
			const { client, peer } = await rawProvider({ limits: { part: 64 } });
			const a1 = client.hold(Match, { id: 1 }, context) as unknown as Reference<typeof Match>;
			const a2 = client.hold(Match, { id: 1 }, context) as unknown as Reference<typeof Match>;
			const { hold } = await peer.next("hold");
			const bound = (id: number): void =>
				peer.send({
					kind: "bound",
					holds: [
						{
							hold: id,
							granted: PLAYER.granted,
							members: [{ member: PLAYER.state.score!, value: jsonPart(0) }],
							failed: [],
						},
					],
				});
			bound(hold);
			await waitLive(a1);
			const heard: string[] = [];
			await a1.paddle!.on(({ value }) => void heard.push(`a1:${value.y}`), context);
			await a2.paddle!.on(({ value }) => void heard.push(`a2:${value.y}`), context);
			const ops = jsonPart([["r", "x".repeat(100)]]);
			peer.send({
				kind: "state",
				holds: [{ hold, members: [{ member: PLAYER.state.score!, ops }], failed: [], retired: [], fresh: [] }],
			});
			await delivered();
			await peer.next("release");
			a1.retry();
			const { hold: own } = await peer.next("hold");
			bound(own);
			await waitLive(a1);
			paddle(peer, own, 1);
			paddle(peer, hold, 2);
			await delivered();
			expect([heard, a2.state.value.kind]).toEqual([["a1:1"], "failed"]);
		});

		for (const terminal of ["gone", "the host's close", "revocation"] as const) {
			it(`${terminal} ends every reference sharing the hold once: its watches, event subscriptions and running calls`, async () => {
				const client = createHost<TestPrincipal>({
					revokedBy: (principal) => (principal.kind === "guest" ? [principal.session] : []),
					onError: () => {},
				});
				await client.load([], context);
				const peer = await rawParent(client);
				// Two references of a guest's scope (revocation ends a revoked principal's, never the host's own).
				const refs: Reference<typeof Match>[] = [];
				const ready = Promise.withResolvers<void>();
				const scope = client
					.root(
						async (ctx) => {
							for (let n = 0; n < 2; n++)
								refs.push((await ctx.get(Match, { id: 1 })) as Reference<typeof Match>);
							ready.resolve();
							await new Promise(() => {});
						},
						context,
						{ principal: { kind: "guest", session: "S1" } },
					)
					.catch(() => {});
				const { hold } = await peer.next("hold");
				const members = [{ member: PLAYER.state.score!, value: jsonPart(0) }];
				peer.send({ kind: "bound", holds: [{ hold, granted: PLAYER.granted, members, failed: [] }] });
				await ready.promise;
				const states = await Promise.all(refs.map(async (ref) => statesOf(await ref.state.watch(context))));
				const watches = await Promise.all(refs.map((ref) => ref.score.watch(context)));
				const heard: string[] = [];
				// Taken while granted: an ended reference's members throw when read.
				const paddles = refs.map((ref) => ref.paddle!);
				for (const [index, member] of paddles.entries()) {
					await member.on(({ value }) => void heard.push(`${index}:${value.y}`), context);
				}
				const calls = refs.map((ref) => rejection(ref.bump!(context)));
				await peer.next("call");
				await peer.next("call");
				paddle(peer, hold, 1);
				await delivered();
				expect(heard).toEqual(["0:1", "1:1"]);
				if (terminal === "gone") {
					const error = { kind: "chord", error: { code: "released", reason: "ended", message: "ended" } } as const;
					peer.send({ kind: "gone", hold, error });
					await delivered();
				} else if (terminal === "revocation") {
					client.revoke("S1", context);
				} else {
					await client.close(context);
				}
				const code = terminal === "revocation" ? "forbidden" : "released";
				// Ended once each: no other state on the way, their state watches ended with it.
				expect([refs.map((ref) => ref.state.value.kind), states]).toEqual([
					["ended", "ended"],
					[[], []],
				]);
				expect(await Promise.all(watches.map((watch) => watch.closed))).toEqual([
					{ kind: "ended" },
					{ kind: "ended" },
				]);
				// The host's close closes its links first: running calls see the link drop.
				const called = terminal === "the host's close" ? "unavailable" : code;
				expect((await Promise.all(calls)).map((error) => (error as ChordError).code)).toEqual([called, called]);
				// Their subscriptions ended: a new one is refused, and nothing more reaches the old listeners.
				expect(await rejection(paddles[0]!.on(() => {}, context))).toMatchObject({ code });
				if (!peer.closed) paddle(peer, hold, 2);
				await delivered();
				expect(heard).toEqual(["0:1", "1:1"]);
				await client.close(context);
				await scope;
			});
		}

		it("two references subscribed to one member each get every event once; stopping one leaves the other's", async () => {
			const { client, peer, hold, a } = await match();
			const b = client.hold(Match, { id: 1 }, context) as unknown as Reference<typeof Match>;
			const seen: string[] = [];
			const stopA = await a.paddle!.on(({ value }) => void seen.push(`a${value.y}`), context);
			await b.paddle!.on(({ value }) => void seen.push(`b${value.y}`), context);
			paddle(peer, hold, 1);
			await delivered();
			stopA.stop();
			paddle(peer, hold, 2);
			await delivered();
			expect(seen).toEqual(["a1", "b1", "b2"]);
		});

		it("an event in transit when a reference joins reaches it; one queued for the host's flush before it bound does not", async () => {
			const { client, peer, hold, a } = await match();
			const seen: string[] = [];
			// In transit: sent before B joins, delivered after.
			paddle(peer, hold, 1);
			const b = client.hold(Match, { id: 1 }, context) as unknown as Reference<typeof Match>;
			await b.paddle!.on(({ value }) => void seen.push(`b${value.y}`), context);
			await delivered();
			expect(seen).toEqual(["b1"]);
			// Queued for the flush: C joins in A's listener of the first of two entries; it gets neither.
			let c: Reference<typeof Match> | undefined;
			await a.paddle!.on(({ value }) => {
				if (value.y !== 2 || c !== undefined) return;
				c = client.hold(Match, { id: 1 }, context) as unknown as Reference<typeof Match>;
				void c.paddle!.on(({ value: later }) => void seen.push(`c${later.y}`), context);
			}, context);
			paddle(peer, hold, 2, 3);
			await delivered();
			paddle(peer, hold, 4);
			await delivered();
			expect(seen).toEqual(["b1", "b2", "b3", "b4", "c4"]);
		});

		it("a binding's event cutoff stays when another binding joins", async () => {
			const { client, peer, hold, a } = await match();
			const seen: number[] = [];
			await a.paddle!.on(({ value }) => void seen.push(value.y), context);
			paddle(peer, hold, 1);
			client.hold(Match, { id: 1 }, context);
			await delivered();
			expect(seen).toEqual([1]);
		});
	});

	describe("cancellation (accepted difference 4)", () => {
		it("a non-final release: the caller gets released, the provider's handler aborted, a sibling's call survives; the last release: released", async () => {
			let probe: ReturnType<typeof serveNotes> | undefined;
			const { client } = await linked((h) => {
				probe = serveNotes(h);
			});
			const a = (await client.get(Notes, { session: "S1" }, context)) as Reference<typeof Notes>;
			const b = (await client.get(Notes, { session: "S1" }, context)) as Reference<typeof Notes>;
			const aCall = rejection(a.wait(context));
			const bCall = rejection(b.wait(context));
			await transported();
			expect(probe!.waits).toHaveLength(2);
			a.release();
			expect(await aCall).toMatchObject({ code: "released" });
			await transported();
			expect(probe!.waits.map((ctx) => (ctx.abortSignal?.reason as ChordError | undefined)?.code)).toEqual([
				"aborted",
				undefined,
			]);
			b.release();
			expect(await bCall).toMatchObject({ code: "released" });
			await transported();
			expect((probe!.waits[1]!.abortSignal?.reason as ChordError).code).toBe("released");
		});

		/** A waiter placed on a session's worker: `wait(tag)` records its tag, resolves when its context aborts. */
		const Waiter = remote("app.waiter", {
			version: 1,
			params: { session: str() },
			hostAddress: ({ session }) => Session({ id: session }),
			state: { n: int() },
			methods: { wait: method(str()) },
		});

		/** Serves `Waiter`, recording each call's tag in `seen`. */
		const serveWaiter = (h: FacetHost<TestPrincipal>, seen: string[]): void =>
			h.serve(Waiter, () => ({
				n: constant(0),
				wait: async (tag, ctx) => {
					seen.push(tag);
					await new Promise((resolve) => ctx.abortSignal?.addEventListener("abort", resolve));
					return null;
				},
			}));

		it("through a relay with an upstream window of 1 (A1 running, A2 and B1 queued there): the worker sees A1 and B1, never A2", async () => {
			const seen: string[] = [];
			const { tab } = await relayed({ workerCallWindow: 1, worker: (h) => serveWaiter(h, seen) });
			const a = (await tab.get(Waiter, { session: "S1" }, context)) as Reference<typeof Waiter>;
			const b = (await tab.get(Waiter, { session: "S1" }, context)) as Reference<typeof Waiter>;
			const calls = [rejection(a.wait("A1", context)), rejection(a.wait("A2", context))];
			const sibling = rejection(b.wait("B1", context));
			await transported();
			expect(seen).toEqual(["A1"]);
			a.release();
			await Promise.all(calls);
			await transported();
			expect(seen).toEqual(["A1", "B1"]);
			b.release();
			expect(await sibling).toMatchObject({ code: "released" });
		});

		it("through two relays with upstream windows 2 and 1, owners interleaved: the provider never sees the released owner's queued call", async () => {
			const Deep = hostKind("deep");
			const DeepWaiter = remote("app.deep-waiter", {
				version: 1,
				params: {},
				hostAddress: () => Deep(),
				state: { n: int() },
				methods: { wait: method(str()) },
			});
			const seen: string[] = [];
			const provider = createHost<TestPrincipal>({
				address: Deep(),
				principal: { kind: "server" },
				callWindow: 1,
				onError: () => {},
			});
			await provider.load(
				[
					{
						name: "@test/deep",
						facet: defineFacet<TestPrincipal>((h) =>
							h.serve(DeepWaiter, () => ({
								n: constant(0),
								wait: async (tag, ctx) => {
									seen.push(tag);
									await new Promise((resolve) => ctx.abortSignal?.addEventListener("abort", resolve));
									return null;
								},
							})),
						),
					},
				],
				context,
			);
			/** A relay host routing `Deep` to `upstream`, with `callWindow` on the links it accepts. */
			const relay = async (upstream: Host<TestPrincipal>, callWindow: number) => {
				const host = createHost<TestPrincipal>({
					address: Server(),
					principal: { kind: "server" },
					callWindow,
					onError: () => {},
				});
				host.route(
					Deep,
					{
						authorize: () => true,
						resolve: async () => {
							const [near, far] = memoryLinkPair();
							// The upstream takes the relay as its parent: a child link carries no origins.
							upstream.connect(far, { principal: { kind: "server" }, codec: testCodec() }, context);
							return { link: near, principal: { kind: "server" } as const, codec: testCodec() };
						},
					},
					context,
				);
				await host.load([], context);
				return host;
			};
			const inner = await relay(provider, 2);
			const outer = await relay(inner, 2);
			const tab = createHost<TestPrincipal>({ onError: () => {} });
			await tab.load([], context);
			const [near, far] = memoryLinkPair();
			outer.accept(far, { principal: { kind: "owner" }, codec: testCodec() }, context);
			tab.connect(near, { principal: { kind: "server" }, codec: testCodec() }, context);
			const a = (await tab.get(DeepWaiter, {}, context)) as Reference<typeof DeepWaiter>;
			const b = (await tab.get(DeepWaiter, {}, context)) as Reference<typeof DeepWaiter>;
			// The tab's window (2) sends A1 and A2, the outer relay forwards both (2), the inner one runs A1 (1) and queues
			// A2; B1 and B2 wait in the tab.
			const calls = [
				rejection(a.wait("A1", context)),
				rejection(a.wait("A2", context)),
				rejection(b.wait("B1", context)),
				rejection(b.wait("B2", context)),
			];
			for (let i = 0; i < 6; i++) await transported();
			expect(seen).toEqual(["A1"]);
			// abort(A2) first drops A2 at the inner relay; abort(A1) then frees the provider's slot for B1. Oldest first,
			// that slot would send A2.
			a.release();
			for (let i = 0; i < 6; i++) await transported();
			expect(seen).toEqual(["A1", "B1"]);
			b.release();
			expect((await Promise.all(calls)).map((error) => (error as ChordError).code)).toEqual([
				"released",
				"released",
				"released",
				"released",
			]);
			for (let i = 0; i < 6; i++) await transported();
			expect(seen).toEqual(["A1", "B1"]);
			// Downstream first: a relay closing before its consumer would resolve its route again for it.
			for (const host of [tab, outer, inner, provider]) await host.close(context);
		});
	});

	describe("admission (accepted difference 2)", () => {
		it("a relay's authorize turned false after A is held: B joins with no hold upstream and no authorization", async () => {
			let allowed = true;
			let asked = 0;
			const { tab, server } = await relayed({
				authorize: () => {
					asked++;
					return allowed;
				},
			});
			const a = await tab.get(PlacedNotes, { session: "S1" }, context);
			await transported();
			const holds = server.activity.value.references;
			allowed = false;
			const before = asked;
			const b = await tab.get(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect([asked - before, b.state.value.kind, server.activity.value.references]).toEqual([0, "live", holds]);
			expect(a.state.value.kind).toBe("live");
		});
	});

	describe("cost", () => {
		it("two references, one hold: one encode per commit", async () => {
			const telemetry = new InMemoryTelemetryContext();
			const { client } = await linked((h) => void serveNotes(h), { telemetry });
			const a = (await client.get(Notes, { session: "S1" }, context)) as Reference<typeof Notes>;
			const b = (await client.get(Notes, { session: "S1" }, context)) as Reference<typeof Notes>;
			await transported();
			const encodes = () =>
				telemetry
					.getMetrics()
					.filter(({ name }) => name === "chord.link.encodes")
					.reduce((sum, { value }) => sum + (value as number), 0);
			const before = encodes();
			await a.add!({ text: "x" }, context);
			await b.add!({ text: "y" }, context);
			await transported();
			expect(encodes() - before).toBe(2);
			expect([a.count.value, b.count.value]).toEqual([2, 2]);
		});
	});

	describe("telemetry", () => {
		it("the shared hold is a root linked to its first getter; a joining getter links to it while open; an untraced first getter gives a root without a link", async () => {
			const telemetry = new InMemoryTelemetryContext();
			const { client, peer } = await rawProvider({ telemetry });
			await telemetry.startSpan({ name: "first" }, async (span) => {
				client.hold(Notes, { session: "S1" }, withTelemetry(span, context));
			});
			await telemetry.startSpan({ name: "second" }, async (span) => {
				client.hold(Notes, { session: "S1" }, withTelemetry(span, context));
			});
			client.hold(Notes, { session: "S2" }, context);
			await telemetry.startSpan({ name: "third" }, async (span) => {
				client.hold(Notes, { session: "S2" }, withTelemetry(span, context));
			});
			await bindNext(peer);
			await bindNext(peer);
			await delivered();
			const spans = telemetry.getSpans();
			const named = (name: string) => spans.filter((span) => span.name === name);
			const [s1, s2] = named("chord.hold");
			const [first, second, third] = ["first", "second", "third"].map((name) => named(name)[0]!);
			expect([s1!.parentId, s2!.parentId]).toEqual([null, null]);
			expect(s1!.links.map(({ context: carrier }) => carrier)).toEqual([first!.context]);
			expect(s2!.links).toEqual([]);
			expect(second!.links.map(({ context: carrier }) => carrier)).toEqual([s1!.context]);
			expect(third!.links.map(({ context: carrier }) => carrier)).toEqual([s2!.context]);
		});

		it("a re-hold is a fresh root linked to the first hold's, also when the first getter was untraced; the NOOP adapter records none", async () => {
			const telemetry = new InMemoryTelemetryContext();
			const { client, peer } = await rawProvider({ telemetry });
			const held = client.hold(Notes, { session: "S1" }, context);
			await bindNext(peer);
			await waitLive(held);
			peer.close();
			await transported();
			await bindNext(await rawParent(client));
			await delivered();
			const [first, again] = telemetry.getSpans().filter((span) => span.name === "chord.hold");
			expect([first!.parentId, again!.parentId, again!.links.map(({ context: carrier }) => carrier)]).toEqual([
				null,
				null,
				[first!.context],
			]);
			// Without an adapter (NOOP) no hold span is made, whatever the getter's context: its hold carries no carrier.
			const untraced = await rawProvider();
			await telemetry.startSpan({ name: "getter" }, async (span) => {
				untraced.client.hold(Notes, { session: "S1" }, withTelemetry(span, context));
			});
			expect((await untraced.peer.next("hold")).trace).toBeUndefined();
		});
	});

	describe("GC", () => {
		const objects = instancesOf(RemoteObject, "attach");
		const paths = instancesOf(Path, "attach");

		it("no remote object stays after its last release while the path lives; a released reference kept by the app keeps none", async () => {
			const { server, client } = await linked((h) => void serveNotes(h));
			const { kept, refs } = await (async () => {
				const made = objects.length;
				const a = await client.get(Notes, { session: "S1" }, context);
				const b = await client.get(Notes, { session: "S1" }, context);
				const refs = objects.slice(made);
				expect(refs).toHaveLength(1);
				a.release();
				b.release();
				await transported();
				return { kept: [a, b], refs };
			})();
			await expectCollected(...refs);
			expect([kept, server, client]).toBeDefined();
		});

		it("a released reference (its calls cancelled, its watches) is not kept by a live sibling, its object or its link", async () => {
			let probe: ReturnType<typeof serveNotes> | undefined;
			const { server, client } = await linked((h) => {
				probe = serveNotes(h);
			});
			const b = (await client.get(Notes, { session: "S1" }, context)) as Reference<typeof Notes>;
			const refs = await (async () => {
				const a = (await client.get(Notes, { session: "S1" }, context)) as Reference<typeof Notes>;
				const call = rejection(a.wait(context));
				(await a.count.watch(context)).start(async () => {});
				await transported();
				const refs = [new WeakRef(a), new WeakRef(resolveWatchable(a.count)!)];
				a.release();
				await call;
				return refs;
			})();
			await transported();
			await expectCollected(...refs);
			expect([b.state.value.kind, probe, server]).toEqual(["live", probe, server]);
		});

		it("a released joiner with queued calls and unseen members is kept by no queue, call record or sibling", async () => {
			const client = createHost<TestPrincipal>({ onError: () => {} });
			await client.load([], context);
			const [near, far] = memoryLinkPair();
			client.connect(near, { principal: { kind: "server" }, codec: testCodec() }, context);
			const peer = new RawPeer(far, { calls: 1 });
			await peer.next("hello");
			const b = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
			const { hold } = await peer.next("hold");
			bindPanel(peer, hold, "wide", { x: 7, y: 1 });
			await waitLive(b);
			setX(peer, hold, undefined);
			await delivered();
			// B's call takes the window's one slot: A's calls wait in its queue.
			const sibling = b.poke!("B1", context);
			const refs = await (async () => {
				const a = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
				expect(await opened(a.x)).toEqual({ rejected: "x threw" });
				const queued = [rejection(a.poke!("A1", context)), rejection(a.poke!("A2", context))];
				const refs = [new WeakRef(a), new WeakRef(resolveWatchable(a.x)!)];
				a.release();
				await Promise.all(queued);
				return refs;
			})();
			await transported();
			await expectCollected(...refs);
			const { call } = await peer.next("call");
			peer.send({ kind: "result", call, value: jsonPart(1) });
			expect([await sibling, b.state.value.kind, taken(peer, "call")]).toEqual([1, "live", 0]);
		});

		it("after a retry alone, the old object keeps neither the moved binding nor the private object's forked replicas", async () => {
			const { client, peer } = await rawProvider({ limits: { part: 64 } });
			const kept = client.hold(Notes, { session: "S1" }, context);
			const refs = await (async () => {
				const moved = client.hold(Notes, { session: "S1" }, context);
				const hold = await bindNext(peer);
				await waitLive(moved);
				const ops = jsonPart([["r", [{ text: "x".repeat(100) }]]]);
				peer.send({
					kind: "state",
					holds: [{ hold, members: [{ member: EDITOR.state.notes!, ops }], failed: [], retired: [], fresh: [] }],
				});
				await delivered();
				await peer.next("release");
				moved.retry();
				bindHold(peer, (await peer.next("hold")).hold);
				await waitLive(moved);
				const own = objects.at(-1)!.deref()!;
				const refs = [new WeakRef(moved), new WeakRef(own), new WeakRef(own.member("count"))];
				moved.release();
				return refs;
			})();
			await transported();
			await expectCollected(...refs);
			expect(kept.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		});

		it("a route path dropped after its last holder takes its sharing table", async () => {
			const { server, routeLinks } = await relayed();
			const refs = await (async () => {
				const made = paths.length;
				const notes = await server.get(PlacedNotes, { session: "S1" }, context);
				const refs = paths.slice(made);
				notes.release();
				await transported();
				return refs;
			})();
			for (const link of routeLinks) link.close();
			await transported();
			await expectCollected(...refs);
			expect(server).toBeDefined();
		});
	});
});
