// Answers through a relay past the window and relayed answers after state (decisions "Answers go past the window" and "A call's answer follows its state").

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, remote, str } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart } from "../../../../src/link/internal.ts";
import { RelayedCall } from "../../../../src/remote/provider/relay.ts";
import { constant } from "../../../../src/state/index.ts";
import { SERVER_ADDRESS, Session, type TestPrincipal } from "../../../support/hosts.ts";
import {
	EDITOR,
	forEachCodec,
	Notes,
	PlacedNotes,
	partValue,
	RawPeer,
	rawWorkers,
	relayed,
	serveNotes,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import { addNote } from "../../../support/test-contracts.ts";
import {
	add,
	bindPlaced,
	holdFeed,
	holdNotes,
	holdPlaced,
	originOf,
	PlacedFeed,
	rawTab,
	wait,
	workerAt,
} from "./relay-test-support.ts";

forEachCodec(() => {
	describe('answers through a relay (decision "Answers go past the window")', () => {
		it("answers a deep link's holds, their followed rows in the first bounds, the server's and a worker's: the tab acks nothing", async () => {
			const relay = await relayed({
				server: (h) => void serveNotes(h),
				worker: (h) => h.serve(PlacedFeed, ({ id }) => ({ items: constant(id) })),
			});
			const [a, b] = memoryLinkPair();
			relay.server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const tab = new RawPeer(b, { ack: false });
			// The page's holds, in one turn: three served by the server, four by session S1's worker through it, each feed
			// naming its followed member in its hold (ERNDL-1476).
			for (const [hold, session] of ["S1", "S2", "S3"].entries()) holdNotes(tab, hold, session);
			for (const id of [0, 1, 2, 3]) holdFeed(tab, 10 + id, id);
			const items = wireNames(PlacedFeed).state.items!;
			const rows = new Map<number, unknown>();
			while (rows.size < 7) {
				for (const { hold, members } of (await tab.next("bound")).holds) {
					rows.set(hold, partValue(members.find(({ member }) => member === items)?.value ?? "null"));
				}
			}
			// Every hold answered past the window, each feed's value in its bound: one round trip, no ack.
			expect([...rows].filter(([hold]) => hold >= 10).sort(([x], [y]) => x - y)).toEqual(
				[0, 1, 2, 3].map((id) => [10 + id, id]),
			);
			await transported();
			expect(tab.kinds()).toEqual(["hello"]);
			expect(relay.errors).toEqual({ tab: [], server: [], worker: [] });
		});

		it("forwards a worker's first bound after the relay's own waiting state: no commit of the relay torn across a tab's holds (Astra's round-6 case)", async () => {
			// A view on the worker that shows the server's notes count: one commit of the server, seen through two holds.
			const View = remote("test.worker-view", {
				version: 1,
				params: {},
				hostAddress: () => Session({ id: "S1" }),
				state: { count: int() },
			});
			const relay = await relayed({
				server: (h) => void serveNotes(h),
				worker: (h) =>
					h.serve(View, (_params, _principal, self) => ({ count: self.get(Notes, { session: "S1" }).count })),
			});
			const tab = rawTab(relay.server, undefined, false, false);
			holdNotes(tab, 0, "S1");
			await tab.next("bound");
			await addNote(relay.server, "S1", "a");
			// The relay's own window for the tab: its bound and this state.
			await tab.next("state");
			// The worker's window for the tab's origin full too: the view's bound can only come as a first answer.
			for (const id of [8, 9]) {
				holdPlaced(tab, id);
				await tab.next("bound");
			}
			await addNote(relay.server, "S1", "b");
			await transported();
			expect(tab.kinds()).not.toContain("state");
			tab.send({
				kind: "hold",
				hold: 1,
				type: View.name,
				version: View.version,
				fingerprint: View.fingerprint,
				params: jsonPart({}),
				address: { kind: "session", params: { id: "S1" } },
			});
			await transported();
			// The relay's waiting count of 2 first, then the view's snapshot of 2.
			const trace = tab.received.flatMap((message) =>
				message.kind === "state"
					? [["state", EDITOR.named(message.holds[0]!.members).count]]
					: message.kind === "bound"
						? [["bound", wireNames(View).named(message.holds[0]!.members).count]]
						: [],
			);
			expect(trace).toEqual([
				["state", [["r", 2]]],
				["bound", 2],
			]);
			await relay.server.close(context);
		});

		it("forwards a rebinding's bound without the relay's waiting state: only a downstream's first answer flushes it", async () => {
			const workers: RawPeer[] = [];
			const relay = await relayed({
				server: (h) => void serveNotes(h),
				resolve: rawWorkers(workers, { ack: false }),
			});
			const tab = rawTab(relay.server, undefined, false, false);
			holdNotes(tab, 0, "S1");
			await tab.next("bound");
			await addNote(relay.server, "S1", "a");
			await tab.next("state");
			// The relay's window full, its next commit waits.
			await addNote(relay.server, "S1", "b");
			await transported();
			tab.received.splice(0);
			// A hold a relay behind the tab marked a rebinding (its downstream had its answer), then a first one.
			tab.send({
				kind: "hold",
				hold: 1,
				type: PlacedNotes.name,
				version: PlacedNotes.version,
				fingerprint: PlacedNotes.fingerprint,
				params: jsonPart({ session: "S1" }),
				address: { kind: "session", params: { id: "S1" } },
				rebind: true,
			});
			const worker = await workerAt(workers);
			const rebound = await worker.next("hold");
			expect(rebound.rebind).toBe(true);
			bindPlaced(worker, rebound);
			await transported();
			expect(tab.kinds()).toEqual(["bound"]);
			tab.received.splice(0);
			holdPlaced(tab, 2);
			const first = await worker.next("hold");
			expect(first.rebind).toBeUndefined();
			bindPlaced(worker, first);
			await transported();
			expect(tab.kinds()).toEqual(["state", "bound"]);
			await relay.server.close(context);
		});

		it("forwards a first bound its downstream released meanwhile empty: the ack credits its sender, no other provider's push passes its window (Astra's round-7 case)", async () => {
			// tab -> A (a worker relaying to its parent) -> B (the server, serving Notes and relaying to worker C). B and C
			// both serve the tab's one origin at A, so B's senders FIFO for it holds B's own messages and C's.
			const a = createHost<TestPrincipal>({
				address: Session({ id: "S1" }),
				principal: { kind: "worker", session: "S1" },
				onError: () => {},
			});
			await a.load(
				[{ name: "@test/a", facet: defineFacet<TestPrincipal>((h) => void serveNotes(h, PlacedNotes)) }],
				context,
			);
			const codec = testCodec();
			let held: Uint8Array | undefined;
			let deliver: ((bytes: Uint8Array) => void) | undefined;
			const relay = await relayed({
				server: (h) => void serveNotes(h),
				resolve: async (address, made) => {
					if (address.params.id !== "S1") return made();
					// B's route to S1 is A: B's messages to A for hold 10 are held back until the test delivers them.
					const [toA, fromB] = memoryLinkPair();
					a.connect(fromB, { principal: { kind: "server" }, codec }, context);
					const send = toA.send.bind(toA);
					deliver = send;
					toA.send = (bytes) => {
						const message = codec.decode(bytes);
						if (message.kind === "bound" && message.holds.some(({ hold }) => hold === 10)) held = bytes;
						else send(bytes);
					};
					return { link: toA, principal: { kind: "worker", session: "S1" }, codec };
				},
			});
			// The A-B link, made by a hold of B's own.
			await relay.tab.get(PlacedNotes, { session: "S1" }, context);
			const tab = rawTab(a, undefined, false, false);
			// B's two messages for the tab's origin, unacknowledged: its window full.
			for (const id of [0, 1]) {
				holdNotes(tab, id, "S1");
				await tab.next("bound");
			}
			// C's two: its window full too.
			for (const id of [8, 9]) {
				holdPlaced(tab, id, "S2");
				await tab.next("bound");
			}
			// C's first bound for hold 10 goes past its window; the tab releases the hold while it travels.
			holdPlaced(tab, 10, "S2");
			await transported();
			expect(held).toBeDefined();
			tab.send({ kind: "release", hold: 10 });
			await transported();
			deliver!(held!);
			await transported();
			// B's next commit is a push: with its two messages unacknowledged it waits for the tab's first ack.
			await addNote(relay.server, "S1", "one");
			await transported();
			expect(
				tab.received
					.filter(({ kind }) => kind === "state")
					.flatMap((message) => (message.kind === "state" ? message.holds.map(({ hold }) => hold) : [])),
			).toEqual([]);
			// The released hold's bound came forwarded empty: its sender stays in A's FIFO, credited by the tab's ack in
			// order.
			expect(tab.received.filter(({ kind }) => kind === "bound")).toEqual([{ kind: "bound", holds: [] }]);
			tab.ack();
			await transported();
			expect((await tab.next("state")).holds.map(({ hold }) => hold)).toEqual([0, 1]);
			await relay.server.close(context);
			await a.close(context);
		});

		it("rejects the waiting calls of a group's holds in one pass when its bound is acknowledged (Astra's round-6 case)", async () => {
			const relay = await relayed();
			const tab = rawTab(relay.server, undefined, false, false);
			holdPlaced(tab, 0);
			await tab.next("bound");
			tab.ack();
			for (const call of [0, 1, 2, 3]) tab.send({ kind: "call", hold: 0, call, method: wait });
			await transported();
			for (const id of [1, 2, 3, 4]) holdPlaced(tab, id);
			expect((await tab.next("bound")).holds.map(({ hold }) => hold)).toEqual([1, 2, 3, 4]);
			// Counts the entries of every map of relayed calls iterated while the ack is handled.
			const iterate = Map.prototype[Symbol.iterator];
			const values = Map.prototype.values;
			let visits = 0;
			const counting = function (this: Map<unknown, unknown>) {
				if (values.call(this).next().value instanceof RelayedCall) visits += this.size;
			};
			Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
				counting.call(this);
				return iterate.call(this);
			};
			Map.prototype.values = function (this: Map<unknown, unknown>) {
				counting.call(this);
				return values.call(this);
			};
			try {
				tab.ack();
				await transported();
			} finally {
				Map.prototype[Symbol.iterator] = iterate;
				Map.prototype.values = values;
			}
			// One pass over the four outstanding calls, not one per hold of the group.
			expect(visits).toBeLessThanOrEqual(4);
			await relay.server.close(context);
		});

		it("spends no replacement's first answer on a stale bound: the id held anew on another worker still gets the waiting state first (Astra's round-9 case)", async () => {
			const codec = testCodec();
			// A view on each worker that shows the server's notes count: one commit of the server, seen through two holds.
			const View = remote("test.site-view", {
				version: 1,
				params: { site: str() },
				hostAddress: ({ site }) => Session({ id: site }),
				state: { count: int() },
			});
			// Every worker's bound naming hold 2 is held back at the relay until the test lets it in, by the worker's site.
			const held = new Map<string, () => void>();
			const relay = await relayed({
				server: (h) => void serveNotes(h),
				worker: (h) =>
					h.serve(View, (_params, _principal, self) => ({ count: self.get(Notes, { session: "S1" }).count })),
				resolve: async (address, made) => {
					const resolved = made();
					const listen = resolved.link.onMessage.bind(resolved.link);
					resolved.link.onMessage = (listener) =>
						listen((bytes) => {
							const message = codec.decode(bytes);
							if (message.kind === "bound" && message.holds.some(({ hold }) => hold === 2)) {
								held.set(String(address.params.id), () => listener(bytes));
							} else {
								listener(bytes);
							}
						});
					return resolved;
				},
			});
			const tab = rawTab(relay.server, undefined, false, false);
			holdNotes(tab, 0, "S1");
			await tab.next("bound");
			// A hold on S1's worker keeps its link open after hold 2 is released there.
			holdPlaced(tab, 1, "S1");
			await tab.next("bound");
			await addNote(relay.server, "S1", "a");
			// The relay's own window for the tab full: the next commit's state waits.
			await tab.next("state");
			await addNote(relay.server, "S1", "b");
			await transported();
			const view = (site: string) =>
				tab.send({
					kind: "hold",
					hold: 2,
					type: View.name,
					version: View.version,
					fingerprint: View.fingerprint,
					params: jsonPart({ site }),
					address: { kind: "session", params: { id: site } },
				});
			// Hold 2 on S1's worker; released while its first bound travels, the id held anew on S2's worker.
			view("S1");
			await transported();
			expect(held.has("S1")).toBe(true);
			tab.send({ kind: "release", hold: 2 });
			view("S2");
			await transported();
			expect(held.has("S2")).toBe(true);
			// S1's bound answers the released hold: forwarded empty, it spends nothing of the hold now on S2.
			held.get("S1")!();
			await transported();
			expect((await tab.next("bound")).holds).toEqual([]);
			// S2's bound is the new hold's first answer: after the relay's waiting state, which carries the count it shows.
			held.get("S2")!();
			await transported();
			const trace = tab.received.flatMap((message) =>
				message.kind === "state"
					? [["state", EDITOR.named(message.holds[0]!.members).count]]
					: message.kind === "bound"
						? [["bound", wireNames(View).named(message.holds[0]!.members).count]]
						: [],
			);
			expect(trace).toEqual([
				["state", [["r", 2]]],
				["bound", 2],
			]);
			await relay.server.close(context);
		});
	});

	describe("a relayed answer after the relay's own state (decision \"A call's answer follows its state\")", () => {
		it("forwards a worker's result after the state the relay's own objects keep waiting for the tab; every ack reaches its sender", async () => {
			const workers: RawPeer[] = [];
			const relay = await relayed({
				server: (h) => void serveNotes(h),
				resolve: rawWorkers(workers, { ack: false }),
			});
			const [a, b] = memoryLinkPair();
			relay.server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const tab = new RawPeer(b, { ack: false });
			const { name: type, version, fingerprint } = Notes;
			const params = jsonPart({ session: "S1" });
			tab.send({ kind: "hold", hold: 0, type, version, fingerprint, params, address: SERVER_ADDRESS });
			await tab.next("bound");
			holdPlaced(tab, 1);
			const worker = await workerAt(workers);
			const held = await worker.next("hold");
			bindPlaced(worker, held);
			await tab.next("bound");
			// The relay's own window for the tab: its bound and this state; the next commit waits.
			await addNote(relay.server, "S1", "a");
			await addNote(relay.server, "S1", "b");
			tab.send({ kind: "call", call: 0, hold: 1, method: add, args: jsonPart({ text: "x" }) });
			const forwarded = await worker.next("call");
			worker.send({ kind: "result", ...originOf(held), call: forwarded.call, value: jsonPart(1) });
			await transported();
			expect(tab.kinds()).toEqual(["hello", "state", "state", "result"]);
			const waited = tab.received.filter((message) => message.kind === "state").at(-1)!;
			expect(waited.holds.map(({ hold, members }) => [hold, EDITOR.named(members).count])).toEqual([
				[0, [["r", 2]]],
			]);
			// Four messages in flight to the tab, one of them the worker's: its ack goes to the worker, the others free the
			// relay's own window (the state past it included).
			for (const _ of [0, 1, 2, 3]) tab.ack();
			await transported();
			expect(worker.kinds().filter((kind) => kind === "ack")).toEqual(["ack"]);
			for (const text of ["c", "d", "e"]) await addNote(relay.server, "S1", text);
			await transported();
			expect(tab.kinds().filter((kind) => kind === "state")).toHaveLength(4);
		});
	});
});
