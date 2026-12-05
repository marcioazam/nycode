// Relayed ids and origins, parts, window, upstream call window, drops, releases and GC.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { local, str } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { type Link, memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart } from "../../../../src/link/internal.ts";
import type * as Values from "../../../../src/link/protocol/values.ts";
import { Server, Session, type TestPrincipal } from "../../../support/hosts.ts";
import {
	EDITOR,
	forEachCodec,
	grantOf,
	NOTES_GRANTED,
	Notes,
	PlacedNotes,
	RawPeer,
	rawWorkers,
	relayed,
	serveNotes,
	testCodec,
	transported,
} from "../../../support/links.ts";
import { expectCollected, fakeTimers, rejection } from "../../../support/observation.ts";
import { addNote } from "../../../support/test-contracts.ts";
import {
	add,
	answersOf,
	bindPlaced,
	callsOf,
	countState,
	holdPlaced,
	originOf,
	pausable,
	READER,
	rawRelay,
	rawTab,
	relayedHolds,
	wait,
	wireChord,
	workerAt,
} from "./relay-test-support.ts";

/** How often a part was parsed in this file, by anyone. */
const parses = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../../../src/link/protocol/values.ts", async (importOriginal) => {
	const original = await importOriginal<typeof Values>();
	return {
		...original,
		parsePart: (part: string | Uint8Array) => {
			parses.count++;
			return original.parsePart(part);
		},
		parsePayload: (part: string | Uint8Array, segments: readonly Uint8Array[] | undefined) => {
			parses.count++;
			return original.parsePayload(part, segments);
		},
	};
});

forEachCodec(() => {
	describe("ids and origins", () => {
		it("keep the downstream ids upstream, under the downstream link's origin; answers come back by it", async () => {
			const { raw, workers } = await rawRelay();
			holdPlaced(raw, 7);
			const worker = await workerAt(workers);
			const held = await worker.next("hold");
			expect(held).toMatchObject({ hold: 7, origin: 1 });
			bindPlaced(worker, held, 3);
			const bound = await raw.next("bound");
			expect(bound.origin).toBeUndefined();
			expect(bound.holds[0]).toMatchObject({ hold: 7, granted: EDITOR.granted });
			raw.send({ kind: "call", call: 5, hold: 7, method: add, args: jsonPart({ text: "x" }) });
			// Calls are forwarded at once, with the same id.
			expect(await worker.next("call")).toMatchObject({ origin: 1, call: 5, hold: 7, method: add });
			worker.send({ kind: "result", origin: 1, call: 5, value: "1" });
			const result = await raw.next("result");
			expect(result).toMatchObject({ kind: "result", call: 5 });
			expect(result.origin).toBeUndefined();
			raw.send({ kind: "retry", hold: 7, hops: 5 });
			// Forwarded with its budget as it is: a relay visits no object.
			expect(await worker.next("retry")).toEqual({ kind: "retry", origin: 1, hold: 7, hops: 5 });
		});

		it("forward a call's old-work flag from a trusted downstream link only (a page cannot claim old work)", async () => {
			const { raw, server, workers } = await rawRelay();
			holdPlaced(raw, 0);
			const worker = await workerAt(workers);
			bindPlaced(worker, await worker.next("hold"));
			await raw.next("bound");
			raw.send({ kind: "call", call: 0, hold: 0, method: wait, old: true });
			expect((await worker.next("call")).old).toBeUndefined();
			const trusted = rawTab(server, undefined, true);
			holdPlaced(trusted, 0);
			bindPlaced(worker, await worker.next("hold"));
			await trusted.next("bound");
			trusted.send({ kind: "call", call: 0, hold: 0, method: wait, old: true });
			expect(await worker.next("call")).toMatchObject({ call: 0, origin: 2, old: true });
		});

		it("give each downstream link its own origin, never reused", async () => {
			const { raw, server, workers } = await rawRelay();
			holdPlaced(raw, 0);
			const worker = await workerAt(workers);
			const one = await worker.next("hold");
			const other = rawTab(server);
			holdPlaced(other, 0);
			const two = await worker.next("hold");
			expect([one.origin, two.origin]).toEqual([1, 2]);
			other.close();
			await transported();
			holdPlaced(rawTab(server), 0);
			expect((await worker.next("hold")).origin).toBe(3);
		});

		it("drop entries, notices and replies for holds of the origin relayed over another link", async () => {
			const { raw, workers } = await rawRelay();
			holdPlaced(raw, 0, "S1");
			holdPlaced(raw, 1, "S2");
			const one = await workerAt(workers, 0);
			const x = await one.next("hold");
			const two = await workerAt(workers, 1);
			const y = await two.next("hold");
			expect([x.origin, y.origin]).toEqual([1, 1]);
			bindPlaced(one, x);
			await raw.next("bound");
			raw.send({ kind: "call", call: 0, hold: 0, method: wait });
			await one.next("call");
			// Worker two speaks for worker one's hold of the same tab origin.
			two.send(countState([x], 9));
			two.send({ kind: "loading", origin: 1, hold: 0 });
			two.send({ kind: "result", origin: 1, call: 0 });
			two.send({
				kind: "gone",
				origin: 1,
				hold: 0,
				error: { kind: "chord", error: { code: "unavailable", message: "forged" } },
			});
			bindPlaced(two, x);
			await transported();
			// Its windowed messages, left with no entry, are forwarded empty (as events are): the tab's acks, in order,
			// return to it.
			expect(raw.received.filter(({ kind }) => kind !== "hello")).toEqual([
				{ kind: "state", holds: [] },
				{ kind: "bound", holds: [] },
			]);
			raw.received.splice(0);
			expect(two.kinds().filter((kind) => kind === "ack")).toEqual(["ack", "ack"]);
			// A message with its own hold and the other's: only its own entry is forwarded.
			bindPlaced(two, y);
			await raw.next("bound");
			two.send({ kind: "state", origin: 1, holds: [...countState([x], 9).holds, ...countState([y], 3).holds] });
			const state = await raw.next("state");
			expect(state.holds.map(({ hold }) => hold)).toEqual([1]);
			one.send({ kind: "result", origin: 1, call: 0 });
			expect(await raw.next("result")).toMatchObject({ call: 0 });
		});

		it("ignore answers for an origin from a link it relayed nothing to", async () => {
			const { raw, server, workers } = await rawRelay();
			holdPlaced(raw, 0);
			const worker = await workerAt(workers);
			const held = await worker.next("hold");
			// Another tab speaks for the first tab's origin on its own link.
			const other = rawTab(server);
			await transported();
			bindPlaced(other, held);
			await transported();
			expect(raw.kinds()).toEqual(["hello"]);
			bindPlaced(worker, held);
			await raw.next("bound");
		});
	});

	describe("parts at a relay", () => {
		it("are never parsed: params, snapshots, ops, arguments and results travel as they came", async () => {
			const { raw, workers } = await rawRelay();
			await transported();
			const before = parses.count;
			holdPlaced(raw, 0);
			const worker = await workerAt(workers);
			const held = await worker.next("hold");
			bindPlaced(worker, held, 1);
			await raw.next("bound");
			worker.send(countState([held], 2));
			await raw.next("state");
			raw.send({ kind: "call", call: 0, hold: 0, method: add, args: jsonPart({ text: "x" }) });
			await worker.next("call");
			worker.send({ kind: "result", origin: held.origin, call: 0, value: "2" });
			await raw.next("result");
			expect(parses.count).toBe(before);
		});
	});

	describe("the window through a relay", () => {
		it("forwards every bound and state at once and relays each ack to its worker", async () => {
			const workers: RawPeer[] = [];
			const relay = await relayed({ resolve: rawWorkers(workers, { ack: false }) });
			const [a, b] = memoryLinkPair();
			relay.server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const tab = new RawPeer(b, { ack: false });
			holdPlaced(tab, 0);
			const worker = await workerAt(workers);
			const held = await worker.next("hold");
			bindPlaced(worker, held);
			for (const count of [1, 2, 3]) worker.send(countState([held], count));
			await transported();
			// The relay holds nothing back: the worker's window for this origin is the limit.
			expect(tab.kinds()).toEqual(["hello", "bound", "state", "state", "state"]);
			expect(worker.kinds().filter((kind) => kind === "ack")).toEqual([]);
			tab.ack();
			tab.ack();
			await transported();
			expect(worker.received.filter(({ kind }) => kind === "ack")).toEqual([
				{ kind: "ack", origin: held.origin },
				{ kind: "ack", origin: held.origin },
			]);
		});

		it("acknowledges to the right worker in order: two workers sharing one tab", async () => {
			const workers: RawPeer[] = [];
			const relay = await relayed({ resolve: rawWorkers(workers, { ack: false }) });
			const [a, b] = memoryLinkPair();
			relay.server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const tab = new RawPeer(b, { ack: false });
			holdPlaced(tab, 0, "S1");
			const one = await workerAt(workers, 0);
			const x = await one.next("hold");
			holdPlaced(tab, 1, "S2");
			const two = await workerAt(workers, 1);
			const y = await two.next("hold");
			bindPlaced(one, x);
			await transported();
			bindPlaced(two, y);
			await transported();
			tab.ack();
			await transported();
			expect(one.kinds().filter((kind) => kind === "ack")).toEqual(["ack"]);
			expect(two.kinds().filter((kind) => kind === "ack")).toEqual([]);
			tab.ack();
			await transported();
			expect(two.kinds().filter((kind) => kind === "ack")).toEqual(["ack"]);
		});

		it("never tears a commit: a slow tab's states fold at the worker, a derive over two holds sees both at one moment (race 21)", async () => {
			const Pair = local("app.pair", { version: 1, params: {}, members: { pair: str() } });
			const relay = await relayed();
			const seen: string[] = [];
			const tab = createHost<TestPrincipal>({ onError: () => {} });
			const [a, b] = memoryLinkPair();
			relay.server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const slow = pausable(b);
			tab.connect(slow.link, { principal: { kind: "server" }, codec: testCodec() }, context);
			await tab.load(
				[
					{
						name: "@test/pair",
						facet: defineFacet<TestPrincipal>((h) =>
							h.serve(Pair, (_, self) => {
								const one = self.get(PlacedNotes, { session: "S1" });
								const two = self.get(PlacedNotes, { session: "S1" });
								return {
									pair: self.derive([one.count, two.count], ([x, y]) => {
										seen.push(`${x}/${y}`);
										return `${x}/${y}`;
									}),
								};
							}),
						),
					},
				],
				context,
			);
			const view = await tab.get(Pair, {}, context);
			const watch = await view.pair.watch(context);
			watch.start(async () => {});
			const worker = relay.workers.get("session|S1")!;
			slow.pause();
			slow.kinds.length = 0;
			for (const text of ["a", "b", "c", "d", "e"]) await addNote(worker, "S1", text);
			await transported();
			// Two states in the tab origin's window at the worker, the other commits folded there.
			expect(slow.kinds).toEqual(["state", "state"]);
			slow.resume();
			await transported();
			await transported();
			expect(view.pair.value).toBe("5/5");
			expect(slow.kinds).toEqual(["state", "state", "state"]);
			expect(seen.every((pair) => pair.split("/")[0] === pair.split("/")[1])).toBe(true);
			expect(relay.errors.server).toEqual([]);
		});
	});

	describe('relayed calls in the upstream window (decision "Call windows only for untrusted links")', () => {
		/** A raw tab holding `PlacedNotes` S1 bound through the relay at a raw worker announcing 2 calls; `ack` as `rawTab`. */
		async function bound(options: { readonly trusted?: boolean; readonly ack?: boolean } = {}) {
			const workers: RawPeer[] = [];
			const relay = await relayed({ resolve: rawWorkers(workers, { calls: 2 }) });
			const raw = rawTab(relay.server, undefined, options.trusted, options.ack);
			holdPlaced(raw, 0);
			const worker = await workerAt(workers);
			const held = await worker.next("hold");
			bindPlaced(worker, held);
			await raw.next("bound");
			if (options.ack === false) raw.ack();
			return { ...relay, raw, workers, worker, held };
		}

		/** Sends calls `ids` of hold `hold` from the raw tab. */
		function callFrom(raw: RawPeer, ids: readonly number[], hold = 0): void {
			for (const call of ids) raw.send({ kind: "call", call, hold, method: wait });
		}

		it("wait per upstream window: the worker's 2 of five calls, the rest in order as answers free slots", async () => {
			const { raw, worker, held } = await bound();
			callFrom(raw, [0, 1, 2, 3, 4]);
			await transported();
			expect(callsOf(worker)).toEqual([0, 1]);
			worker.send({ kind: "result", ...originOf(held), call: 0 });
			worker.send({ kind: "error", ...originOf(held), call: 1, error: wireChord("unavailable", "no") });
			await transported();
			expect(callsOf(worker)).toEqual([0, 1, 2, 3]);
			expect(answersOf(raw)).toEqual([
				[0, "ok"],
				[1, "no"],
			]);
			expect(raw.closed).toBe(false);
		});

		it("wait per upstream window from a trusted downstream link too: none announced to the tab, 2 upstream", async () => {
			const { raw, worker } = await bound({ trusted: true });
			expect(raw.received.find(({ kind }) => kind === "hello")).not.toHaveProperty("calls");
			callFrom(
				raw,
				Array.from({ length: 20 }, (_, call) => call),
			);
			await transported();
			expect(callsOf(worker)).toEqual([0, 1]);
			expect(raw.closed).toBe(false);
		});

		it("abort: a waiting call leaves the queue unsent; a forwarded one is aborted upstream and frees its slot", async () => {
			const { raw, worker, held } = await bound();
			callFrom(raw, [0, 1, 2, 3]);
			await transported();
			raw.send({ kind: "abort", call: 2 });
			raw.send({ kind: "abort", call: 0 });
			await transported();
			expect(callsOf(worker)).toEqual([0, 1, 3]);
			expect(worker.received.filter(({ kind }) => kind === "abort")).toEqual([
				{ kind: "abort", ...originOf(held), call: 0 },
			]);
		});

		it("release: the hold's waiting calls go unsent, its forwarded ones free their slots for the origin's others", async () => {
			const { raw, worker, held } = await bound();
			holdPlaced(raw, 1);
			const other = await worker.next("hold");
			bindPlaced(worker, other);
			await raw.next("bound");
			callFrom(raw, [0, 1]);
			callFrom(raw, [2], 1);
			callFrom(raw, [3]);
			await transported();
			expect(callsOf(worker)).toEqual([0, 1]);
			raw.send({ kind: "release", hold: 0 });
			await transported();
			expect(worker.received.filter(({ kind }) => kind === "release")).toEqual([
				{ kind: "release", ...originOf(held), hold: 0 },
			]);
			expect(callsOf(worker)).toEqual([0, 1, 2]);
			// The release first: the upstream counts the released hold's forwarded calls until it arrives.
			const order = worker.received.flatMap((message) =>
				message.kind === "release" ? ["release"] : message.kind === "call" ? [`call ${message.call}`] : [],
			);
			expect(order).toEqual(["call 0", "call 1", "release", "call 2"]);
		});

		it("a downstream close: waiting calls never go, the worker gets one closed", async () => {
			const { raw, worker, held } = await bound();
			callFrom(raw, [0, 1, 2]);
			await transported();
			raw.close();
			await transported();
			expect(callsOf(worker)).toEqual([0, 1]);
			const ends = worker.received.filter(({ kind }) => ["release", "abort", "closed"].includes(kind));
			expect(ends).toEqual([{ kind: "closed", origin: held.origin }]);
		});

		it("an upstream drop: forwarded and waiting calls fail unavailable, none sent on the next link", async () => {
			const { raw, workers, worker } = await bound();
			callFrom(raw, [0, 1, 2, 3]);
			await transported();
			worker.close();
			await transported();
			expect(answersOf(raw).map(([call]) => call)).toEqual([0, 1, 2, 3]);
			expect(raw.received.filter(({ kind }) => kind === "loading")).toHaveLength(1);
			const next = await workerAt(workers, 1);
			bindPlaced(next, await next.next("hold"));
			await raw.next("bound");
			await transported();
			expect(callsOf(next)).toEqual([]);
		});

		it("loading: the waiting calls are rejected unavailable, the forwarded ones kept; a bound of another grant gets none of them", async () => {
			const { raw, worker, held } = await bound();
			callFrom(raw, [0, 1, 2, 3]);
			await transported();
			worker.send({ kind: "loading", ...originOf(held), hold: held.hold });
			await transported();
			expect(answersOf(raw)).toEqual([
				[2, "hold 0: rebinding"],
				[3, "hold 0: rebinding"],
			]);
			expect(raw.received.filter(({ kind }) => kind === "loading")).toHaveLength(1);
			bindPlaced(worker, held, 0, READER);
			worker.send({ kind: "result", ...originOf(held), call: 0 });
			await transported();
			expect(callsOf(worker)).toEqual([0, 1]);
			expect(answersOf(raw).at(-1)).toEqual([0, "ok"]);
		});

		it("a call crossing the loading notice, still waiting when the new bound's ack passes: rejected before the ack goes up", async () => {
			const { raw, worker, held } = await bound({ ack: false });
			callFrom(raw, [0, 1]);
			await transported();
			worker.send({ kind: "loading", ...originOf(held), hold: held.hold });
			await transported();
			// The tab had not learnt of the loading when it called: the old indexes.
			callFrom(raw, [2]);
			await transported();
			bindPlaced(worker, held, 0, READER);
			await raw.next("bound");
			await transported();
			expect(answersOf(raw)).toEqual([]);
			const acks = worker.received.filter(({ kind }) => kind === "ack").length;
			raw.ack();
			await transported();
			expect(answersOf(raw)).toEqual([[2, "hold 0: rebound"]]);
			expect(worker.received.filter(({ kind }) => kind === "ack")).toHaveLength(acks + 1);
			// Made with the new binding: it waits and goes as a slot frees.
			callFrom(raw, [3]);
			worker.send({ kind: "result", ...originOf(held), call: 0 });
			await transported();
			expect(callsOf(worker)).toEqual([0, 1, 3]);
		});

		it("failed and gone: the waiting calls are rejected with their cause", async () => {
			const { raw, worker, held } = await bound();
			holdPlaced(raw, 1);
			const other = await worker.next("hold");
			bindPlaced(worker, other);
			await raw.next("bound");
			callFrom(raw, [0, 1]);
			callFrom(raw, [2]);
			callFrom(raw, [3], 1);
			await transported();
			const cause = { kind: "waiting" as const, error: wireChord("unavailable", "parked") };
			worker.send({ kind: "failed", ...originOf(held), hold: held.hold, cause });
			worker.send({ kind: "gone", ...originOf(other), hold: other.hold, error: wireChord("unavailable", "ended") });
			await transported();
			expect(answersOf(raw)).toEqual([
				[2, "parked"],
				[3, "ended"],
			]);
			expect(callsOf(worker)).toEqual([0, 1]);
		});

		it("failed { denied }: the waiting calls are rejected forbidden/revoked, as calls in flight are (slice 14 §2.3)", async () => {
			const { raw, worker, held } = await bound();
			callFrom(raw, [0, 1, 2]);
			await transported();
			const cause = { kind: "denied" as const, error: wireChord("forbidden", "no access") };
			worker.send({ kind: "failed", ...originOf(held), hold: held.hold, cause });
			await transported();
			// Call 2 waited for the worker's window: access was withdrawn under it too.
			const answer = raw.received.find((message) => message.kind === "error" && message.call === 2);
			expect(answer).toMatchObject({
				error: { error: { code: "forbidden", reason: "revoked", message: "hold 0: no access" } },
			});
			expect(callsOf(worker)).toEqual([0, 1]);
		});
	});

	describe("an upstream drop", () => {
		fakeTimers();

		it("sends loading downstream, fails relayed calls unavailable, holds again with the same id and forwards the new bound, another grant allowed (race 12)", async () => {
			const { tab, workers, errors } = await rawRelay();
			const got = tab.get(PlacedNotes, { session: "S1" }, context);
			const first = await workerAt(workers);
			const held = await first.next("hold");
			bindPlaced(first, held, 1);
			const notes = await got;
			expect(grantOf(notes)).toEqual(NOTES_GRANTED);
			const call = notes.wait(context);
			await first.next("call");
			first.close();
			expect(await rejection(call)).toMatchObject({ code: "unavailable" });
			await transported();
			// The link had completed its handshake: its address resolves again at once (no timer, slice 10 R2).
			expect(notes.state.value).toEqual({ kind: "loading" });
			const second = await workerAt(workers, 1);
			const again = await second.next("hold");
			expect(again).toMatchObject({ hold: held.hold, origin: held.origin });
			bindPlaced(second, again, 4, READER);
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
			expect(grantOf(notes)).toEqual([]);
			expect(notes.count.value).toBe(4);
			expect(errors.tab).toEqual([]);
		});

		it("answers a call that crossed the loading notice unavailable (race 13)", async () => {
			// The address's next resolve never settles: the relayed hold has no upstream link when the call arrives.
			const workers: RawPeer[] = [];
			const resolve = rawWorkers(workers);
			const relay = await relayed({
				resolve: (address) => (workers.length === 0 ? resolve(address) : new Promise<never>(() => {})),
			});
			const raw = rawTab(relay.server);
			holdPlaced(raw, 0);
			const worker = await workerAt(workers);
			bindPlaced(worker, await worker.next("hold"));
			await raw.next("bound");
			worker.close();
			await transported();
			raw.send({ kind: "call", call: 0, hold: 0, method: wait });
			expect(await raw.next("loading")).toEqual({ kind: "loading", hold: 0 });
			expect((await raw.next("error")).error).toMatchObject({ error: { code: "unavailable" } });
		});
	});

	describe("a parent link that is down (audit)", () => {
		it("holds a hold arriving meanwhile on the parent path: it waits loading and binds on the next parent link", async () => {
			// The middle host relays its tab's holds to its parent, which reaches it over a route: origins arrive only on
			// parent and route links (decision "Origins only from relays").
			const middle = createHost<TestPrincipal>({
				address: Session({ id: "M" }),
				principal: { kind: "worker", session: "M" },
				onError: () => {},
			});
			await middle.load([], context);
			const server = createHost<TestPrincipal>({
				address: Server(),
				principal: { kind: "server" },
				onError: () => {},
			});
			const links: Link[] = [];
			let gate = Promise.resolve();
			server.route(
				Session,
				{
					authorize: () => true,
					resolve: async () => {
						await gate;
						const [a, b] = memoryLinkPair();
						middle.connect(b, { principal: { kind: "server" }, codec: testCodec() }, context);
						links.push(a);
						return { link: a, principal: { kind: "worker", session: "M" }, codec: testCodec() };
					},
				},
				context,
			);
			await server.load(
				[{ name: "@test/app", facet: defineFacet<TestPrincipal>((h) => void serveNotes(h)) }],
				context,
			);
			// The server holds something at the middle's address: its route link exists while it does.
			const anchor = server.hold(PlacedNotes, { session: "M" }, context);
			await transported();
			// The next resolve waits: the middle's parent path is down meanwhile.
			let admit: () => void = () => {};
			gate = new Promise<void>((resolve) => {
				admit = resolve;
			});
			links[0]!.close();
			await transported();
			const tab = createHost<TestPrincipal>({ onError: () => {} });
			await tab.load([], context);
			const [a, b] = memoryLinkPair();
			middle.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			tab.connect(b, { principal: { kind: "server" }, codec: testCodec() }, context);
			const notes = tab.hold(Notes, { session: "S1" }, context);
			await transported();
			expect(notes.state.value).toEqual({ kind: "loading" });
			admit();
			await transported();
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
			anchor.release();
		});
	});

	describe("a downstream release", () => {
		it("before the upstream hold was sent drops it; after, releases it upstream; messages crossing it are dropped (race 14)", async () => {
			let finish: () => void = () => {};
			const workers: RawPeer[] = [];
			const make = rawWorkers(workers);
			const { server } = await relayed({
				resolve: async (address) => {
					await new Promise<void>((resolve) => {
						finish = resolve;
					});
					return make(address);
				},
			});
			const raw = rawTab(server);
			holdPlaced(raw, 0);
			await transported();
			raw.send({ kind: "release", hold: 0 });
			holdPlaced(raw, 1);
			await transported();
			finish();
			const worker = await workerAt(workers);
			const sent = await worker.next("hold");
			expect(sent.hold).toBe(1);
			await transported();
			expect(worker.kinds()).toEqual(["hello"]);
			raw.send({ kind: "release", hold: 1 });
			expect(await worker.next("release")).toEqual({ kind: "release", origin: sent.origin, hold: 1 });
			bindPlaced(worker, sent);
			worker.send(countState([sent], 1));
			await transported();
			// The origin held nothing more: its record went and the worker was told `closed` (decision "Origins only from
			// relays"); what crossed it is dropped (Q1).
			expect(raw.kinds()).toEqual(["hello"]);
			expect(worker.received.filter(({ kind }) => kind === "closed")).toEqual([
				{ kind: "closed", origin: sent.origin },
			]);
		});
	});

	describe("a downstream drop", () => {
		it("closes its origin upstream: one closed per worker, no release or cancel (race 15)", async () => {
			const { raw, workers } = await rawRelay();
			holdPlaced(raw, 0, "S1");
			holdPlaced(raw, 1, "S2");
			const one = await workerAt(workers, 0);
			const held = await one.next("hold");
			const two = await workerAt(workers, 1);
			await two.next("hold");
			bindPlaced(one, held);
			await raw.next("bound");
			raw.send({ kind: "call", call: 0, hold: 0, method: wait });
			await one.next("call");
			raw.close();
			await transported();
			for (const worker of [one, two]) {
				const ends = worker.received.filter(({ kind }) => ["release", "abort", "closed"].includes(kind));
				expect(ends).toEqual([{ kind: "closed", origin: held.origin }]);
			}
		});
	});

	describe("gone from upstream", () => {
		it("is forwarded and the relayed hold forgotten (race 16)", async () => {
			const { tab, workers } = await rawRelay();
			const got = tab.get(PlacedNotes, { session: "S1" }, context);
			const worker = await workerAt(workers);
			const held = await worker.next("hold");
			bindPlaced(worker, held);
			const notes = await got;
			const watch = await notes.count.watch(context);
			worker.send({
				kind: "gone",
				...originOf(held),
				hold: held.hold,
				error: { kind: "chord", error: { code: "unavailable", message: "revoked" } },
			});
			expect(await watch.closed).toEqual({ kind: "ended" });
			expect(() => notes.count.value).toThrow("revoked");
			// A state crossing the gone reaches the tab, which ignores it; nothing closes.
			worker.send(countState([held], 9));
			await transported();
			expect(worker.closed).toBe(false);
		});
	});

	describe("GC at a relay", () => {
		it("a released relayed hold and a closed downstream link keep no relay state", async () => {
			const { refs, server } = await (async () => {
				const { raw, workers, server } = await rawRelay();
				const made = relayedHolds.length;
				holdPlaced(raw, 0);
				holdPlaced(raw, 1);
				const worker = await workerAt(workers);
				const one = await worker.next("hold");
				bindPlaced(worker, one);
				await raw.next("bound");
				raw.send({ kind: "call", call: 0, hold: 0, method: wait });
				await worker.next("call");
				raw.send({ kind: "release", hold: 0 });
				raw.close();
				await transported();
				return { refs: relayedHolds.slice(made), server };
			})();
			expect(refs).toHaveLength(2);
			await expectCollected(...refs);
			expect(server).toBeDefined();
		});
	});
});
