// Tests of a route's admission (slice 14 §2.3; test list 15): nothing is resolved or forwarded before the first allow,
// so a denied hold starts no host; an allow binds; a denial releases the principal's holds upstream and rejects their
// calls `forbidden/revoked`; the fence after a denial (the hold forwarded again under its id only after the `pong` of a
// `ping`, everything of the released hold dropped before it; a denial before the `pong`; the link lost before it;
// three in a row); one decision per principal and address (two principals on one address, several holds sharing one,
// released with the last); a failed source; `RouteHandle.retry`; a hold behind the route's own route (`invalid/cycle`).

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../src/context/index.ts";
import { local, str } from "../../../src/contracts/index.ts";
import { Decision } from "../../../src/host/admission/admission.ts";
import {
	type Admission,
	allow,
	createHost,
	defineFacet,
	deny,
	type FacetHost,
	type Host,
} from "../../../src/host/index.ts";
import { memoryLinkPair } from "../../../src/link/index.ts";
import { constant, type Writable } from "../../../src/state/index.ts";
import { type Batch, Source } from "../../../src/state/internal.ts";
import type { Watchable } from "../../../src/watch.ts";
import { Session, type TestPrincipal } from "../../support/hosts.ts";
import {
	forEachCodec,
	grantOf,
	NOTES_GRANTED,
	PlacedNotes,
	RawPeer,
	rawWorkers,
	relayed,
	serveNotes,
	statesOf,
	testCodec,
	transported,
} from "../../support/links.ts";
import { expectCollected, instancesOf, rejection } from "../../support/observation.ts";
import { Gate, gated, holdPlaced, rawTab, serveGate, told } from "./route-admission-fixtures.ts";

/** Every decision declared while this file runs, weakly. */
const decisions = instancesOf(Decision, "declare");

/** A client connected to `server` as `principal`. */
async function tabOf(server: Host<TestPrincipal>, principal: TestPrincipal): Promise<Host<TestPrincipal>> {
	const tab = createHost<TestPrincipal>({ onError: () => {} });
	await tab.load([], context);
	const [a, b] = memoryLinkPair();
	server.accept(a, { principal, codec: testCodec() }, context);
	tab.connect(b, { principal: { kind: "server" }, codec: testCodec() }, context);
	return tab;
}

describe("before the first allow", () => {
	it("nothing is resolved or forwarded: a denied hold starts no host; an allow later binds it", async () => {
		const { tab, server, workers, resolves, set, errors } = await gated();
		const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
		expect(notes.state.value.kind).toBe("loading");
		await transported();
		expect(notes.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "denied", error: { code: "forbidden", message: "no access" } },
		});
		expect(told(await rejection(tab.get(PlacedNotes, { session: "S1" }, context)))).toEqual({
			code: "forbidden",
			message: "no access",
		});
		expect([resolves, workers.size]).toEqual([[], 0]);
		await set("yes");
		await transported();
		expect([notes.state.value.kind, notes.count.value]).toEqual(["live", 0]);
		expect(resolves).toEqual(["session|S1"]);
		expect([errors.server, errors.tab, errors.worker]).toEqual([[], [], []]);
		await server.close(context);
	});

	it("RouteHandle.retry resolves nothing while every hold of the address is denied or undecided", async () => {
		const { tab, server, route, resolves, set } = await gated();
		const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
		route.retry(Session({ id: "S1" }));
		await transported();
		route.retry(Session({ id: "S1" }));
		await transported();
		expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(resolves).toEqual([]);
		await set("yes");
		await transported();
		expect(resolves).toEqual(["session|S1"]);
		await server.close(context);
	});

	it("an admission holding a type placed behind its own route fails the hold invalid/cycle; a throwing admit breaks it", async () => {
		const cyclic = await relayed({
			admit: (_principal, address, self) => {
				const behind = self.get(PlacedNotes, { session: address.params.id });
				return self.derive([behind.count], () => allow(null));
			},
		});
		const notes = cyclic.tab.hold(PlacedNotes, { session: "S1" }, context);
		await transported();
		expect(notes.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "broken", error: { code: "invalid", reason: "cycle" } },
		});
		expect(cyclic.resolves).toEqual([]);
		await cyclic.server.close(context);

		const throwing = await relayed({
			admit: () => {
				throw new Error("admit threw");
			},
		});
		const broken = throwing.tab.hold(PlacedNotes, { session: "S1" }, context);
		await transported();
		expect(broken.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		expect((broken.state.value as { cause: { error: Error } }).cause.error.message).toContain("admit threw");
		expect(throwing.resolves).toEqual([]);
		await throwing.server.close(context);
	});
});

describe("a decision that changes while it is settled", () => {
	/** A decision that allows when first read and is denied by a commit queued in that very read. */
	class DeniedAfterItsRead extends Source {
		#decision: Admission<null> = allow(null);
		#queued = false;

		get value(): Admission<null> {
			if (!this.#queued) {
				this.#queued = true;
				queueMicrotask(() =>
					this.batch.within(() => {
						this.#decision = deny("withdrawn");
						this.changed();
					}, context),
				);
			}
			return this.#decision;
		}

		deliver(): void {}
	}

	it("is not answered with what the settle read before: a denial between the read and its continuation starts nothing", async () => {
		let source: DeniedAfterItsRead | undefined;
		const relay = await relayed({
			admit: () => {
				// The server is a `ChordHost`: its batch is what its sources commit in.
				source ??= new DeniedAfterItsRead((relay.server as unknown as { readonly batch: Batch }).batch);
				return source as unknown as Watchable<Admission<null>>;
			},
		});
		const notes = relay.tab.hold(PlacedNotes, { session: "S1" }, context);
		await transported();
		expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect([relay.resolves, relay.workers.size]).toEqual([[], 0]);
		await relay.server.close(context);
	});

	// The same through an ordinary source that changes `turns` microtasks after `admit` ran: whichever step of the
	// settle the denial meets, the hold ends denied and holds nothing at a host.
	for (let turns = 0; turns < 8; turns++) {
		it(`ends denied whenever the denial arrives: ${turns} turns into the settle`, async () => {
			const Open = local("test.open", { version: 1, params: {}, members: { open: str() } });
			let flag: Writable<string> | undefined;
			const relay = await relayed({
				server: (h) =>
					h.serve(Open, (_, self) => {
						const open = self.writable("yes");
						flag = open;
						return { open: self.derive([open], ([value]) => value) };
					}),
				admit: (_principal, _address, self) => {
					let remaining = turns;
					const flip = (): void => {
						if (remaining-- > 0) queueMicrotask(flip);
						else flag?.set("no");
					};
					queueMicrotask(flip);
					return self.derive([self.get(Open, {}).open], ([open]) =>
						open === "yes" ? allow(null) : deny("closed"),
					);
				},
			});
			const notes = relay.tab.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
			expect(relay.workers.get("session|S1")?.activity.value.references ?? 0).toBe(0);
			await relay.server.close(context);
		});
	}
});

describe("a denial", () => {
	it("unbinds the principal's holds: released at the worker, replicas dropped, calls in flight forbidden/revoked", async () => {
		const { tab, server, workers, set } = await gated();
		await set("yes");
		const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
		const worker = workers.get("session|S1")!;
		expect(worker.activity.value.references).toBe(1);
		const waiting = rejection(notes.wait(context));
		await transported();
		await set("no");
		expect(told(await waiting)).toMatchObject({ code: "forbidden", reason: "revoked" });
		await transported();
		expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(told(await rejection((async () => notes.count.value)()))).toEqual({
			code: "forbidden",
			message: "no access",
		});
		expect([grantOf(notes), notes.add]).toEqual([[], undefined]);
		expect(worker.activity.value.references).toBe(0);
		// Allowed again: `loading` at once, not "no access" until the hold is bound; then forwarded behind the fence (the
		// worker answers the `ping`), under the tab's hold.
		const states = statesOf(await notes.state.watch(context));
		await set("yes");
		await transported();
		expect(states).toEqual(["loading", "live"]);
		expect([notes.state.value.kind, notes.count.value]).toEqual(["live", 0]);
		expect(worker.activity.value.references).toBe(1);
		await server.close(context);
	});

	it("is per principal and address: another principal's holds on the address stay bound", async () => {
		const { tab, server, workers, set } = await gated();
		await set("yes");
		await set("yes", "guest");
		const guest = await tabOf(server, { kind: "guest", session: "S1" });
		const owners = await tab.get(PlacedNotes, { session: "S1" }, context);
		const guests = await guest.get(PlacedNotes, { session: "S1" }, context);
		expect([grantOf(owners), grantOf(guests)]).toEqual([NOTES_GRANTED, []]);
		await set("no", "guest");
		await transported();
		expect(guests.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(owners.state.value.kind).toBe("live");
		expect(workers.get("session|S1")!.activity.value.references).toBe(1);
		await server.close(context);
	});
});

describe("one decision per principal and address", () => {
	it("is shared by its holds and released with the last (GC)", async () => {
		const { tab, server, set } = await gated();
		await set("yes");
		const second = await tabOf(server, { kind: "owner" });
		const before = decisions.length;
		const a = await tab.get(PlacedNotes, { session: "S1" }, context);
		const b = await second.get(PlacedNotes, { session: "S1" }, context);
		// Two holds of one principal on one address: one decision of the route (and one of its object's admission,
		// slice 15). Another address: another of each.
		expect(decisions.length - before).toBe(2);
		const other = await tab.get(PlacedNotes, { session: "S2" }, context);
		expect(decisions.length - before).toBe(4);
		a.release();
		await transported();
		// Still held by the second tab: denied with it.
		await set("no");
		await transported();
		expect(b.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		b.release();
		other.release();
		await transported();
		await expectCollected(...decisions.slice(before));
		await server.close(context);
	});

	it("does not collide decisions when address params and principalKey contain newlines (S04R2-1)", async () => {
		type User = { readonly kind: "user"; readonly id: string };
		const resolves: string[] = [];
		const admitted: [string, string][] = [];
		const server = createHost<User>({
			principal: { kind: "user", id: "server" },
			principalKey: (p) => p.id,
			onError: () => {},
		});
		const workers: Host<User>[] = [];
		server.route(
			Session,
			{
				authorize: () => true,
				admit: (principal, address, self) => {
					admitted.push([address.key, principal.id]);
					const ok = address.key === "session|a" && principal.id === "x\ny";
					return self.derive([], () => (ok ? allow(null) : deny("denied")));
				},
				resolve: async (address) => {
					resolves.push(address.key);
					const [a, b] = memoryLinkPair();
					const worker = createHost<User>({
						address,
						principal: { kind: "user", id: "worker" },
						onError: () => {},
					});
					workers.push(worker);
					worker.connect(
						b,
						{ principal: { kind: "user", id: "server" }, codec: testCodec(), trusted: true },
						context,
					);
					await worker.load(
						[
							{
								name: "@test/worker",
								facet: defineFacet<User>((facet) =>
									facet.serve(
										PlacedNotes,
										(_params, _principal, _admitted, self) => ({
											notes: self.derive([], () => []),
											count: self.derive([], () => 0),
											add: async () => 0,
											fail: async () => null,
											wait: async () => null,
											echo: async ({ data }) => data,
										}),
										{ admit: () => constant(allow({ granted: [] })) },
									),
								),
							},
						],
						context,
					);
					return { link: a, principal: { kind: "user", id: "worker" }, codec: testCodec(), trusted: true };
				},
			},
			context,
		);
		await server.load([], context);
		const connect = async (principal: User) => {
			const client = createHost<User>({ onError: () => {} });
			await client.load([], context);
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal, codec: testCodec() }, context);
			client.connect(b, { principal: { kind: "user", id: "server" }, codec: testCodec() }, context);
			return client;
		};
		const victim = await connect({ kind: "user", id: "x\ny" });
		const attacker = await connect({ kind: "user", id: "y" });
		const allowed = await victim.get(PlacedNotes, { session: "a" }, context);
		expect(allowed.state.value.kind).toBe("live");
		// With naive `${address.key}\n${principalKey}`, ("session|a", "x\ny") and ("session|a\nx", "y") collide.
		const denied = attacker.hold(PlacedNotes, { session: "a\nx" }, context);
		await transported();
		expect(admitted).toEqual([
			["session|a", "x\ny"],
			["session|a\nx", "y"],
		]);
		expect(denied.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(resolves).toEqual(["session|a"]);
		await Promise.all([
			victim.close(context),
			attacker.close(context),
			server.close(context),
			...workers.map((w) => w.close(context)),
		]);
	});

	// From the review of the hold-memory pass (2026-11-25): a decision's follows of its references end where a wait
	// under its context would, after the listeners of that context's own signal. Ended before them, the hold below
	// stayed `loading`.
	it("is still told of a reference that fails in a listener of its route's aborted context: the waiting hold shows it", async () => {
		const stopping = withCancel(context);
		const Health = local("test.health", { version: 1, params: {}, members: { status: str() } });
		let fail = (): void => {
			throw new Error("the monitor is not followed yet");
		};
		const resolving = Promise.withResolvers<void>();
		const cleaned = Promise.withResolvers<void>();
		const relay = await relayed({
			context: stopping.context,
			server: (facet) =>
				facet.serve(Health, (_, self) => ({
					status: self.follow(async (observer) => {
						fail = () => observer.end({ kind: "failed", error: new Error("the monitor stopped") });
						return { value: "ok", detach() {} };
					}),
				})),
			admit: (_principal, _address, self) => {
				self.get(Health, {});
				return constant(allow(null));
			},
			// A resolver that stops the monitor when its context is aborted, and goes on cleaning up.
			resolve: async (_address, _worker, ctx) => {
				ctx.abortSignal!.addEventListener("abort", fail, { once: true });
				resolving.resolve();
				await cleaned.promise;
				throw new Error("the resolver stopped");
			},
		});
		const hold = relay.tab.hold(PlacedNotes, { session: "S1" }, context);
		await resolving.promise;
		expect(hold.state.value.kind).toBe("loading");
		stopping.cancel();
		await transported();
		expect(hold.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		cleaned.resolve();
		hold.release();
		await relay.server.close(context);
		await relay.tab.close(context);
	});

	it("a failed source leaves bound holds alone and fails new ones waiting; it heals with the source", async () => {
		const { tab, server, set } = await gated();
		await set("yes");
		const bound = await tab.get(PlacedNotes, { session: "S1" }, context);
		await set("throw");
		await transported();
		expect(bound.state.value.kind).toBe("live");
		const second = await tabOf(server, { kind: "owner" });
		const late = second.hold(PlacedNotes, { session: "S1" }, context);
		await transported();
		expect(late.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect((late.state.value as { cause: { error: Error } }).cause.error.message).toContain("the gate threw");
		await set("yes");
		await transported();
		expect([bound.state.value.kind, late.state.value.kind]).toEqual(["live", "live"]);
		await server.close(context);
	});

	it("a source that fails again, and again, still leaves the holds forwarded under the last allow alone", async () => {
		const { tab, server, workers, set } = await gated();
		await set("yes");
		const bound = await tab.get(PlacedNotes, { session: "S1" }, context);
		await set("throw");
		await transported();
		// The source changes for another principal: this one's decision is read again, and throws again.
		await set("no", "guest");
		await set("yes", "guest");
		await transported();
		expect(bound.state.value.kind).toBe("live");
		expect(workers.get("session|S1")!.activity.value.references).toBe(1);
		// A denial is what takes them back.
		await set("no");
		await transported();
		expect(bound.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		await server.close(context);
	});

	it("a new link of the address holds nothing while the source is failed: forwarded holds wait until it recovers (fail closed)", async () => {
		const raw: RawPeer[] = [];
		const { tab, server, set } = await gated({ resolve: rawWorkers(raw) });
		await set("yes");
		const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
		await transported();
		await set("throw");
		await transported();
		// Still held on its link: left alone.
		expect(raw[0]!.kinds().filter((kind) => kind === "release")).toEqual([]);
		raw[0]!.close();
		await transported();
		// A new link is new work at the address's host: nothing is resolved without an allow that can be read.
		expect(raw.length).toBe(1);
		expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect((notes.state.value as { cause: { error: Error } }).cause.error.message).toContain("the gate threw");
		await set("yes");
		await transported();
		// The source is back with its allow: resolved, and held once.
		expect(raw[1]?.kinds()).toEqual(["hello", "hold"]);
		expect(notes.state.value.kind).toBe("loading");
		await server.close(context);
	});

	it("a source that fails while the address's link is down takes the forwarded holds back; one that only loads does not", async () => {
		const pending = Promise.withResolvers<void>();
		const raw: RawPeer[] = [];
		const workers = rawWorkers(raw);
		const { tab, server, set } = await gated({
			resolve: async (address) => {
				if (raw.length > 0) await pending.promise;
				return workers(address);
			},
		});
		await set("yes");
		const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
		await transported();
		// The link drops under an allow: the hold waits for the next link, which is being resolved.
		raw[0]!.close();
		await transported();
		expect(notes.state.value.kind).toBe("loading");
		// The source fails before that link is there: the link, once made, holds nothing.
		await set("throw");
		await transported();
		expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		pending.resolve();
		await transported();
		expect(raw[1]!.kinds()).toEqual(["hello"]);
		await set("yes");
		await transported();
		expect(raw[1]!.kinds()).toEqual(["hello", "hold"]);
		await server.close(context);
	});
});

forEachCodec(() => {
	describe('a first bound filtered at the relay (decision "Answers go past the window")', () => {
		it("spends a hold's first answer even when the relay forwards it empty: every readmission after is a rebinding (Astra's round-8 case)", async () => {
			const codec = testCodec();
			// The worker's first bound of hold 17 is held back at the relay's end of the route link until the test lets it
			// in; every upstream hold of 17 is recorded with its origin and mark.
			let held: (() => void) | undefined;
			const upstream: (readonly [number | undefined, boolean])[] = [];
			const relay = await gated({
				resolve: async (_address, made) => {
					const resolved = made();
					const listen = resolved.link.onMessage.bind(resolved.link);
					const send = resolved.link.send.bind(resolved.link);
					resolved.link.send = (bytes) => {
						const message = codec.decode(bytes);
						if (message.kind === "hold" && message.hold === 17) {
							upstream.push([message.origin, message.rebind === true]);
						}
						send(bytes);
					};
					resolved.link.onMessage = (listener) =>
						listen((bytes) => {
							const message = codec.decode(bytes);
							if (message.kind === "bound" && message.holds.some(({ hold }) => hold === 17)) {
								held = () => listener(bytes);
							} else {
								listener(bytes);
							}
						});
					return resolved;
				},
			});
			// A guest's hold keeps the route's link to the worker.
			await relay.set("yes", "guest");
			const guest = rawTab(relay.server, { kind: "guest", session: "S1" });
			holdPlaced(guest, 0);
			await guest.next("bound");
			await relay.set("yes");
			const [a, b] = memoryLinkPair();
			relay.server.accept(a, { principal: { kind: "owner" }, codec }, context);
			// One hold of the tab, no call and no ack.
			const tab = new RawPeer(b, { ack: false });
			holdPlaced(tab, 17);
			for (let round = 0; round < 5; round++) {
				await transported();
				// A rebinding may wait for the tab's acks at the worker: nothing in flight then.
				if (held === undefined) break;
				// Denied while the first bound travels; it arrives filtered, then the route admits the tab again.
				if (round < 4) await relay.set("no");
				const deliver = held;
				held = undefined;
				deliver();
				await transported();
				if (round < 4) await relay.set("yes");
			}
			expect(relay.resolves).toEqual(["session|S1"]);
			// The first upstream hold is unmarked; every re-hold after its first bound was forwarded (empty) is a rebinding.
			// The first hold and the re-holds of two allows: a third allow found the rebinding waiting for the tab's acks.
			expect(upstream).toHaveLength(3);
			expect(upstream[0]).toEqual([upstream[0]![0], false]);
			expect(upstream.slice(1).every(([, rebind]) => rebind)).toBe(true);
			// Two slots of the window plus one first answer past it, at most, for one client hold.
			expect(tab.received.filter(({ kind }) => kind === "bound").length).toBeLessThanOrEqual(3);
			// The tab's acks open the worker's window: the rebinding that waited brings hold 17's value.
			for (const message of tab.received) {
				if (message.kind === "bound" || message.kind === "state") tab.ack(message.origin);
			}
			await transported();
			held!();
			await transported();
			const last = tab.received.filter((message) => message.kind === "bound").at(-1);
			expect(last?.kind === "bound" && last.holds.map(({ hold }) => hold)).toEqual([17]);
			await relay.server.close(context);
		});
	});
});

describe("across reloads (test 21)", () => {
	/** The server's facet again, as a new value: a reload restarts the gate's store. */
	const again = (setup: (facet: FacetHost<TestPrincipal>) => void = serveGate) => [
		{ name: "@test/server", facet: defineFacet<TestPrincipal>(setup) },
	];

	it("the source's plugin reloaded to an equal allow: no resolve, no new upstream hold, the call across it completes", async () => {
		const { tab, server, workers, resolves, set } = await gated();
		await set("yes");
		const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
		const worker = workers.get("session|S1")!;
		const adding = notes.add ? notes.add({ text: "x" }, context) : undefined;
		await server.reload(again(), context);
		await transported();
		expect(await adding).toBe(1);
		expect([notes.state.value.kind, notes.count.value]).toEqual(["live", 1]);
		expect([resolves, worker.activity.value.references]).toEqual([["session|S1"], 1]);
		await server.close(context);
	});

	it("the source removed leaves bound holds alone and fails new ones; restored, its new store decides again", async () => {
		const { tab, server, set } = await gated();
		await set("yes");
		const bound = await tab.get(PlacedNotes, { session: "S1" }, context);
		await server.reload(
			again(() => {}),
			context,
		);
		await transported();
		expect(bound.state.value.kind).toBe("live");
		const second = await tabOf(server, { kind: "owner" });
		const late = second.hold(PlacedNotes, { session: "S1" }, context);
		await transported();
		expect(late.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		await server.reload(again(), context);
		await transported();
		// A new store object: its modes start over, so the principal is denied until allowed again (the fence).
		expect([bound.state.value, late.state.value]).toMatchObject([
			{ kind: "failed", cause: { kind: "denied" } },
			{ kind: "failed", cause: { kind: "denied" } },
		]);
		const gate = await server.get(Gate, {}, context);
		await gate.set({ who: "owner", mode: "yes" }, context);
		await transported();
		expect([bound.state.value.kind, late.state.value.kind]).toEqual(["live", "live"]);
		await server.close(context);
	});

	it("the source reloaded while a resolve is pending: the hold binds once the link is there", async () => {
		const pending = Promise.withResolvers<void>();
		const { tab, server, resolves, set } = await gated({
			resolve: async (_address, worker) => {
				await pending.promise;
				return worker();
			},
		});
		await set("yes");
		const notes = tab.hold(PlacedNotes, { session: "S1" }, context);
		await transported();
		await server.reload(again(), context);
		await transported();
		expect(notes.state.value.kind).toBe("loading");
		pending.resolve();
		await transported();
		expect(notes.state.value.kind).toBe("live");
		// One resolve, not one per decision change.
		expect(resolves).toEqual(["session|S1"]);
		await server.close(context);
	});

	it("an object behind the route reloaded is an ordinary rebind: no decision is asked, nothing resolved", async () => {
		const { tab, server, workers, resolves, set } = await gated();
		await set("yes");
		const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
		const before = decisions.length;
		const worker = workers.get("session|S1")!;
		await worker.reload(
			[{ name: "@test/worker", facet: defineFacet<TestPrincipal>((h) => serveNotes(h, PlacedNotes)) }],
			context,
		);
		await transported();
		// The route's decision is not asked again; the object's own admission runs in its new attempt (slice 15).
		expect([notes.state.value.kind, decisions.length - before, resolves]).toEqual(["live", 1, ["session|S1"]]);
		await server.close(context);
	});
});
