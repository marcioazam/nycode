import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "../../../src/context/index.ts";
import { int, remote } from "../../../src/contracts/index.ts";
import { createHost, type Reference } from "../../../src/host/index.ts";
import { jsonPart } from "../../../src/link/internal.ts";
import { Server, Session, type TestPrincipal } from "../../support/hosts.ts";
import {
	bindHold,
	EDITOR,
	forEachCodec,
	grantOf,
	NOTES_GRANTED,
	PlacedNotes,
	type RawPeer,
	type Resolved,
	rawWorkers,
	relayed,
	transported,
} from "../../support/links.ts";
import { expectCollected, rejection } from "../../support/observation.ts";
import { addNote } from "../../support/test-contracts.ts";

forEachCodec(() => {
	describe("route admission", () => {
		it("runs one resolve per address, shared by the holds that wait for it (race 1)", async () => {
			const { tab, resolves, workers } = await relayed();
			const [one, two] = await Promise.all([
				tab.get(PlacedNotes, { session: "S1" }, context),
				tab.get(PlacedNotes, { session: "S1" }, context),
			]);
			expect(resolves).toEqual(["session|S1"]);
			await addNote(workers.get("session|S1")!, "S1", "a");
			await transported();
			expect(one.notes.value).toEqual([{ text: "a" }]);
			expect(two.notes.value).toEqual([{ text: "a" }]);
			await tab.get(PlacedNotes, { session: "S2" }, context);
			expect(resolves).toEqual(["session|S1", "session|S2"]);
		});

		it("authorizes every hold with its principal: a refusal is broken forbidden, other principals still resolve (race 4)", async () => {
			const authorize = (principal: TestPrincipal, address: { readonly key: string }) =>
				principal.kind === "owner" ||
				(principal.kind === "guest" && address.key === `session|${principal.session}`);
			const guest = await relayed({ tab: { kind: "guest", session: "S1" }, authorize });
			expect(await rejection(guest.tab.get(PlacedNotes, { session: "S2" }, context))).toEqual({
				code: "forbidden",
				message: "session|S2: not authorized",
			});
			expect(guest.resolves).toEqual([]);
			expect(grantOf(await guest.tab.get(PlacedNotes, { session: "S1" }, context))).toEqual([]);
			const owner = await relayed({ authorize });
			expect(grantOf(await owner.tab.get(PlacedNotes, { session: "S2" }, context))).toEqual(NOTES_GRANTED);
		});

		it("ref.retry() holds a refused hold again: authorize admitting it later, over a link and on this host (audit)", async () => {
			let admit = false;
			const { tab, server } = await relayed({ authorize: () => admit });
			const overLink = tab.hold(PlacedNotes, { session: "S1" }, context);
			const here = server.hold(PlacedNotes, { session: "S2" }, context);
			await transported();
			for (const ref of [overLink, here]) {
				expect(ref.state.value).toMatchObject({
					kind: "failed",
					cause: { kind: "broken", error: { code: "forbidden" } },
				});
			}
			admit = true;
			overLink.retry();
			here.retry();
			await transported();
			expect(overLink.state.value).toEqual({ kind: "live" });
			expect(here.state.value).toEqual({ kind: "live" });
		});

		it("ref.retry() of a reference refused on this host after host.close ends it released, nothing resolved (audit)", async () => {
			let admit = false;
			const { server, resolves } = await relayed({ authorize: () => admit });
			const ref = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(ref.state.value).toMatchObject({ kind: "failed", cause: { error: { code: "forbidden" } } });
			await server.close(context);
			admit = true;
			ref.retry();
			await transported();
			expect(ref.state.value).toMatchObject({ kind: "ended", error: { code: "released", reason: "closed" } });
			expect(resolves).toEqual([]);
		});

		it("fails a hold broken with what authorize throws", async () => {
			const { tab } = await relayed({
				authorize: () => {
					throw new Error("authorize threw");
				},
			});
			expect(await rejection(tab.get(PlacedNotes, { session: "S1" }, context))).toMatchObject({
				message: "app.placed-notes: authorize threw",
			});
		});

		it("fails a hold broken invalid/host_address for an address whose params do not fit the kind", async () => {
			const Misplaced = remote("app.misplaced", {
				version: 1,
				params: { n: int() },
				// An address of the right kind with params of the wrong type, as a buggy `hostAddress` could compute.
				hostAddress: ({ n }) => ({ kind: "session", params: { id: n }, key: "" }) as never,
				state: { n: int() },
			});
			const { tab, resolves } = await relayed();
			expect(await rejection(tab.get(Misplaced, { n: 1 }, context))).toMatchObject({
				code: "invalid",
				reason: "host_address",
			});
			expect(resolves).toEqual([]);
		});
	});

	describe("GC", () => {
		it("a failed or suspended address keeps no route state once its holders are released", async () => {
			const { refs, server } = await (async () => {
				const refs: WeakRef<object>[] = [];
				const { tab, server, route, routeLinks, workers, errors } = await relayed({
					authorize: (_principal, address) => {
						refs.push(new WeakRef(address));
						return true;
					},
					resolve: async (address, worker) => {
						if (address.params.id === "failed") throw new Error("no worker");
						return worker();
					},
				});
				const failed = tab.hold(PlacedNotes, { session: "failed" }, context);
				const held = await tab.get(PlacedNotes, { session: "held" }, context);
				route.suspend(Session({ id: "held" }));
				routeLinks[0]!.close();
				await transported();
				for (const ref of [failed, held]) ref.release();
				await transported();
				// The reported error's stack keeps the test's `resolve` frame (and its address) alive, the worker host its
				// own address: not the route's.
				errors.server.length = 0;
				routeLinks.length = 0;
				workers.clear();
				return { refs, server };
			})();
			await expectCollected(...refs);
			expect(server).toBeDefined();
		});

		it("a closed route link and its released references keep no route state", async () => {
			const { refs, tab } = await (async () => {
				const { tab, routeLinks, workers } = await relayed();
				const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
				const refs = [new WeakRef(notes), new WeakRef(workers.get("session|S1")!), new WeakRef(routeLinks[0]!)];
				notes.release();
				await transported();
				routeLinks[0]!.close();
				workers.clear();
				routeLinks.length = 0;
				await transported();
				return { refs, tab };
			})();
			await expectCollected(...refs);
			expect(tab).toBeDefined();
		});

		it("a refused address keeps no route state once its holders are released", async () => {
			const { refs, server } = await (async () => {
				const refs: WeakRef<object>[] = [];
				const gate = Promise.withResolvers<void>();
				const { server, route, routeLinks, workers } = await relayed({
					authorize: (_principal, address) => {
						refs.push(new WeakRef(address));
						return true;
					},
					resolve: async (_address, worker) => {
						await gate.promise;
						return worker();
					},
				});
				const notes = server.hold(PlacedNotes, { session: "S1" }, context);
				await transported();
				route.suspend(Session({ id: "S1" }));
				gate.resolve();
				await transported();
				expect(notes.state.value).toMatchObject({ kind: "failed" });
				notes.release();
				await transported();
				routeLinks.length = 0;
				workers.clear();
				return { refs, server };
			})();
			await expectCollected(...refs);
			expect(server).toBeDefined();
		});

		it("a rejection after a lifted suspension with nobody holding the address keeps no route state", async () => {
			const { refs, server } = await (async () => {
				const refs: WeakRef<object>[] = [];
				const gate = Promise.withResolvers<void>();
				const { server, route, errors } = await relayed({
					authorize: (_principal, address) => {
						refs.push(new WeakRef(address));
						return true;
					},
					resolve: async () => {
						await gate.promise;
						throw new Error("no worker");
					},
				});
				const notes = server.hold(PlacedNotes, { session: "S1" }, context);
				await transported();
				route.suspend(Session({ id: "S1" }));
				notes.release();
				gate.resolve();
				await transported();
				expect(errors.server).toEqual([]);
				return { refs, server };
			})();
			await expectCollected(...refs);
			expect(server).toBeDefined();
		});

		it("a link refused after a suspension the last release lifted keeps no route state", async () => {
			const { refs, server } = await (async () => {
				const refs: WeakRef<object>[] = [];
				const gate = Promise.withResolvers<void>();
				const { server, route, routeLinks, workers } = await relayed({
					authorize: (_principal, address) => {
						refs.push(new WeakRef(address));
						return true;
					},
					resolve: async (_address, made) => {
						await gate.promise;
						return made();
					},
				});
				const notes = server.hold(PlacedNotes, { session: "S1" }, context);
				await transported();
				route.suspend(Session({ id: "S1" }));
				notes.release();
				gate.resolve();
				await transported();
				routeLinks.length = 0;
				workers.clear();
				return { refs, server };
			})();
			await expectCollected(...refs);
			expect(server).toBeDefined();
		});

		it("holds released while their resolve never settles are not kept", async () => {
			const { refs, server } = await (async () => {
				const { tab, server } = await relayed({ resolve: () => new Promise<never>(() => {}) });
				const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
				await transported();
				notes.release();
				await transported();
				return { refs: [new WeakRef(notes)], server };
			})();
			await expectCollected(...refs);
			expect(server).toBeDefined();
		});
	});
});

// ERNDL-1296 round 4 (D176): the workers component's resolve of a failed address throws its failure synchronously, so
// that no rejection unwinds for a rollout's recovery to land in. The route must treat that throw exactly as a
// rejection: each case runs both ways with the same expectations.
describe("a resolve that throws synchronously is handled as its rejection (D176)", () => {
	type Body = (address: { readonly key: string }, made: () => Resolved) => Resolved;
	/** A resolve running `body`: its throw synchronous (`throws`), or as the returned promise's rejection (`rejects`). */
	const ending =
		(how: "throws" | "rejects", body: Body) =>
		(address: { readonly key: string }, made: () => Resolved): Promise<Resolved> =>
			how === "throws" ? Promise.resolve(body(address, made)) : Promise.resolve().then(() => body(address, made));

	for (const how of ["throws", "rejects"] as const) {
		it(`${how}: fails its holders waiting with its error, reports resolve_failed, ends its span failed`, async () => {
			const telemetry = new InMemoryTelemetryContext();
			const { tab, server, errors } = await relayed({
				telemetry: { server: telemetry },
				resolve: ending(how, () => {
					throw new Error("no worker");
				}),
			});
			// One relayed from the tab, then one the server's own: a new hold of a failed address resolves it again.
			const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			const own = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			for (const ref of [notes, own]) {
				expect(ref.state.value).toMatchObject({
					kind: "failed",
					cause: { kind: "waiting", error: { code: "unavailable", message: "session|S1: no worker" } },
				});
			}
			const failed = { kind: "resolve_failed", address: "session|S1" };
			expect(errors.server).toMatchObject([failed, failed]);
			const spans = telemetry.getSpans().filter(({ name }) => name === "chord.resolve");
			const span = ["failed", { status: "error", error: { name: "resolve_failed", message: "no worker" } }];
			expect(spans.map(({ attributes, status }) => [attributes.outcome, status])).toEqual([span, span]);
			await server.close(context);
		});

		it(`${how}: settles before it reports: an onError that suspends the address leaves its holders suspended`, async () => {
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
					resolve: (address) =>
						ending(how, () => {
							throw new Error("start failed");
						})(address, () => {
							throw new Error("unused");
						}),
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

		it(`${how}: a suspension made while it runs serves nobody: not reported, the holders wait suspended until retry`, async () => {
			let attempts = 0;
			const relay: { route?: Awaited<ReturnType<typeof relayed>>["route"] } = {};
			const { server, route, errors } = await relayed({
				resolve: ending(how, (_address, made) => {
					if (attempts++ > 0) return made();
					relay.route!.suspend(Session({ id: "S1" }));
					throw new Error("the worker died before its link");
				}),
			});
			relay.route = route;
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(errors.server).toEqual([]);
			expect(notes.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting", error: { code: "unavailable", message: "session|S1: suspended" } },
			});
			route.retry(Session({ id: "S1" }));
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
			await server.close(context);
		});

		it(`${how}: a suspension lifted while it runs resolves again: nothing reported, the holder binds the next link`, async () => {
			let attempts = 0;
			const relay: { route?: Awaited<ReturnType<typeof relayed>>["route"] } = {};
			const { server, route, resolves, errors } = await relayed({
				resolve: ending(how, (_address, made) => {
					if (attempts++ > 0) return made();
					relay.route!.suspend(Session({ id: "S1" }));
					relay.route!.retry(Session({ id: "S1" }));
					throw new Error("the worker died before its link");
				}),
			});
			relay.route = route;
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect([attempts, resolves, errors.server]).toEqual([2, ["session|S1"], []]);
			expect(notes.state.value).toEqual({ kind: "live" });
			await server.close(context);
		});
	}
});

describe("resolve spans (slice 9)", () => {
	it("marks a resolve that rejected failed (`resolve_failed`), a root linked to the hold that started it", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const { tab } = await relayed({
			telemetry: { tab: telemetry, server: telemetry },
			resolve: async () => {
				throw new Error("no worker");
			},
		});
		await telemetry.startSpan({ name: "request" }, async (span) => {
			await rejection(tab.get(PlacedNotes, { session: "S1" }, withTelemetry(span, context), { readyTimeout: 50 }));
		});
		const spans = telemetry.getSpans();
		const resolve = spans.find(({ name }) => name === "chord.resolve")!;
		const relay = spans.find(({ name }) => name === "chord.relay")!;
		expect(resolve.parentId).toBeNull();
		expect(resolve.attributes).toEqual({
			"chord.host": "server",
			kind: "session",
			address: "session|S1",
			outcome: "failed",
		});
		expect(resolve.status).toEqual({ status: "error", error: { name: "resolve_failed", message: "no worker" } });
		expect(resolve.links.map(({ context: carrier }) => carrier)).toEqual([relay.context]);
		expect(relay.links.map(({ context: carrier }) => carrier)).toEqual([resolve.context]);
		expect(relay.status).toEqual({
			status: "error",
			error: { name: "relay_failed", message: "session|S1: no worker" },
		});
	});

	// ERNDL-1293: a refused link is a stop, not a failure.
	it("marks a resolve the route refused `refused`, not an error: a link or a rejection while its address is still suspended (the rejection's message kept), a link once the host closes", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const gates = {
			S1: Promise.withResolvers<void>(),
			S2: Promise.withResolvers<void>(),
			S3: Promise.withResolvers<void>(),
		};
		const { server, route } = await relayed({
			telemetry: { server: telemetry },
			resolve: async (address, made) => {
				const id = address.params.id as "S1" | "S2" | "S3";
				await gates[id].promise;
				if (id === "S3") throw new Error("no worker");
				return made();
			},
		});
		for (const session of ["S1", "S2", "S3"]) server.hold(PlacedNotes, { session }, context);
		await transported();
		route.suspend(Session({ id: "S1" }));
		route.suspend(Session({ id: "S3" }));
		gates.S1.resolve();
		gates.S3.resolve();
		await transported();
		await server.close(context);
		gates.S2.resolve();
		await transported();
		const resolves = telemetry.getSpans().filter(({ name }) => name === "chord.resolve");
		expect(
			resolves
				.map(({ attributes, status }) => [attributes.address, attributes.outcome, attributes.error, status])
				.sort(),
		).toEqual([
			["session|S1", "refused", undefined, { status: "ok" }],
			["session|S2", "refused", undefined, { status: "ok" }],
			["session|S3", "refused", "no worker", { status: "ok" }],
		]);
	});
});

describe('routes and references sharing one wire hold (decision "References share one wire hold")', () => {
	const S1 = { session: "S1" };

	it("a reference joining a hold whose resolve failed resolves the address again: both live on one hold", async () => {
		const fail = { now: true };
		let resolves = 0;
		const { server, workers } = await relayed({
			resolve: async (_address, made) => {
				resolves++;
				if (fail.now) throw new Error("no worker");
				return made();
			},
		});
		const a = server.hold(PlacedNotes, S1, context);
		await transported();
		expect(a.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		fail.now = false;
		const b = await server.get(PlacedNotes, S1, context);
		await transported();
		expect([a.state.value.kind, b.state.value.kind, resolves]).toEqual(["live", "live", 2]);
		expect(workers.get("session|S1")!.activity.value.references).toBe(1);
		await server.close(context);
	});

	it("a suspended address: a held reference stays loading, a new one holds on its own and fails unavailable", async () => {
		const gate = Promise.withResolvers<void>();
		const { server, route, workers, resolves } = await relayed({
			resolve: async (_address, made) => {
				await gate.promise;
				return made();
			},
		});
		const a = server.hold(PlacedNotes, S1, context);
		await transported();
		route.suspend(Session({ id: "S1" }));
		const b = server.hold(PlacedNotes, S1, context);
		expect([a.state.value, b.state.value]).toMatchObject([
			{ kind: "loading" },
			{
				kind: "failed",
				cause: { kind: "waiting", error: { code: "unavailable", message: "session|S1: suspended" } },
			},
		]);
		gate.resolve();
		await transported();
		// The running resolve's link is refused (ERNDL-1293): both wait suspended until a retry links them, each on its
		// own hold.
		expect([a.state.value, b.state.value]).toMatchObject([
			{ kind: "failed", cause: { error: { message: "session|S1: suspended" } } },
			{ kind: "failed", cause: { error: { message: "session|S1: suspended" } } },
		]);
		route.retry(Session({ id: "S1" }));
		await transported();
		expect(resolves).toEqual(["session|S1", "session|S1"]);
		expect([a.state.value.kind, b.state.value.kind]).toEqual(["live", "live"]);
		expect(workers.get("session|S1")!.activity.value.references).toBe(2);
		await server.close(context);
	});

	it("a resolver re-entering for the same key finds the stored object: one hold; its own reference released there is not the last", async () => {
		const inner: Reference<typeof PlacedNotes>[] = [];
		const { server, workers } = await relayed({
			resolve: async (_address, made) => {
				const joined = server.hold(PlacedNotes, S1, context);
				inner.push(joined);
				if (inner.length === 1) joined.release();
				return made();
			},
		});
		const a = await server.get(PlacedNotes, S1, context);
		await transported();
		expect([a.state.value.kind, inner[0]!.state.value.kind]).toEqual(["live", "ended"]);
		expect(workers.get("session|S1")!.activity.value.references).toBe(1);
		await server.close(context);
	});

	it("a resolver that fails after re-entering fails both references waiting; the next request resolves again", async () => {
		const inner: Reference<typeof PlacedNotes>[] = [];
		const fail = { now: true };
		const { server, workers } = await relayed({
			resolve: async (_address, made) => {
				if (inner.length === 0) inner.push(server.hold(PlacedNotes, S1, context));
				if (fail.now) throw new Error("no worker");
				return made();
			},
		});
		const a = server.hold(PlacedNotes, S1, context);
		await transported();
		const failed = { kind: "failed", cause: { kind: "waiting", error: { message: "session|S1: no worker" } } };
		expect([a.state.value, inner[0]!.state.value]).toMatchObject([failed, failed]);
		fail.now = false;
		await server.get(PlacedNotes, S1, context);
		expect([a.state.value.kind, inner[0]!.state.value.kind]).toEqual(["live", "live"]);
		expect(workers.get("session|S1")!.activity.value.references).toBe(1);
		await server.close(context);
	});

	it("too_large/part: A1 retrying alone re-enters the resolver, which finds C's new entry; A2 and C release in any order", async () => {
		const peers: RawPeer[] = [];
		const workers = rawWorkers(peers, { limits: { part: 64 } });
		const reentered: Reference<typeof PlacedNotes>[] = [];
		const step = { reenter: false, fail: false };
		const { server } = await relayed({
			resolve: async (address) => {
				if (step.reenter) reentered.push(server.hold(PlacedNotes, S1, context));
				if (step.fail) throw new Error("no worker");
				return workers(address);
			},
		});
		const a1 = server.hold(PlacedNotes, S1, context);
		const a2 = server.hold(PlacedNotes, S1, context);
		await transported();
		const peer = peers[0]!;
		const { hold } = await peer.next("hold");
		bindHold(peer, hold);
		await transported();
		const ops = jsonPart([["r", "x".repeat(100)]]);
		peer.send({
			kind: "state",
			holds: [{ hold, members: [{ member: EDITOR.state.notes!, ops }], failed: [], retired: [], fresh: [] }],
		});
		await transported();
		expect([a1.state.value, a2.state.value]).toMatchObject([
			{ kind: "failed", cause: { kind: "broken", error: { code: "too_large" } } },
			{ kind: "failed", cause: { kind: "broken", error: { code: "too_large" } } },
		]);
		const c = server.hold(PlacedNotes, S1, context);
		const { hold: owned } = await peer.next("hold");
		bindHold(peer, owned);
		await transported();
		// The link drops and the address fails to resolve: C waits unlinked, so A1's placement resolves it again.
		step.fail = true;
		peer.close();
		await transported();
		expect(c.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		step.fail = false;
		step.reenter = true;
		a1.retry();
		await transported();
		const next = peers.at(-1)!;
		const holds = [await next.next("hold"), await next.next("hold")];
		for (const { hold: each } of holds) bindHold(next, each);
		await transported();
		expect([a1.state.value.kind, a2.state.value.kind, c.state.value.kind, reentered[0]!.state.value.kind]).toEqual([
			"live",
			"failed",
			"live",
			"live",
		]);
		// Two holds on the new link: C's re-hold (the re-entered reference joined it) and A1's private one.
		a2.release();
		c.release();
		await transported();
		expect(next.kinds().filter((kind) => kind === "release")).toEqual([]);
		reentered[0]!.release();
		a1.release();
		await transported();
		expect(next.kinds().filter((kind) => kind === "release")).toEqual(["release", "release"]);
		await server.close(context);
	});
});
