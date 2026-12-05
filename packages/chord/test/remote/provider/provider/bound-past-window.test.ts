// A hold's first bound past the window (decision "Answers go past the window") at the provider.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, obj, remote, whileFollowed } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { defineFacet } from "../../../../src/host/index.ts";
import type { Message } from "../../../../src/link/internal.ts";
import { Hold } from "../../../../src/remote/provider/hold.ts";
import { ProviderSide } from "../../../../src/remote/provider/provider.ts";
import { constant } from "../../../../src/state/index.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import { EDITOR, forEachCodec, Notes, rawLinked, serveNotes, transported, wireNames } from "../../../support/links.ts";
import { expectCollected, instancesOf } from "../../../support/observation.ts";
import { addNote } from "../../../support/test-contracts.ts";
import { hold, notesHold, notesServer, serveGrid, slowConsumer, statesOf, windowed } from "./provider-test-support.ts";

const holds = instancesOf(Hold, "start");

/** A remote feed per id: a followed member, its id, and a plain one from a document a test changes. */
const Feed = remote("app.feed", {
	version: 1,
	params: { id: int() },
	hostAddress: () => Server(),
	state: { items: whileFollowed(int()), title: int() },
});

const TitleDoc = defineDocument("title", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });

const FEED = wireNames(Feed);

/** A counter every object of `CounterA` and `CounterB` reads (Opus's round-1 case: two objects over one source). */
const Counter = local("app.counter", {
	version: 1,
	params: {},
	members: { n: obj({ n: int() }) },
});

const CounterDoc = defineDocument("counter", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });

const CounterA = remote("app.counter-a", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { n: obj({ n: int() }) },
});

const CounterB = remote("app.counter-b", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { n: obj({ n: int() }) },
});

const COUNTER = wireNames(CounterA);

/** A server serving the counter and both views of it, and a raw consumer that acknowledges nothing; `set` sets it. */
async function counterServer() {
	let set: ((n: number) => Promise<unknown>) | undefined;
	const linked = await rawLinked(
		(h) => {
			h.serve(Counter, (_, self) => {
				const doc = self.document(CounterDoc);
				set = (n) =>
					doc.change((draft) => {
						draft.n = n;
					}, context);
				return { n: doc };
			});
			h.serve(CounterA, (_params, _principal, self) => ({ n: self.get(Counter, {}).n }));
			h.serve(CounterB, (_params, _principal, self) => ({ n: self.get(Counter, {}).n }));
		},
		{ ack: false },
	);
	// The counter's object is made by its first reader: the test sets it once A is held.
	return { ...linked, set: (n: number) => set!(n) };
}

/** A server serving `Feed` and a raw consumer that acknowledges nothing by itself; `titles` sets each feed's title. */
async function feedServer() {
	const titles = new Map<number, (n: number) => Promise<unknown>>();
	const linked = await rawLinked(
		(h) =>
			h.serve(Feed, ({ id }, _principal, self) => {
				const doc = self.document(TitleDoc);
				titles.set(id, (n) =>
					doc.change((draft) => {
						draft.n = n;
					}, context),
				);
				return { items: constant(id), title: self.derive([doc], ([{ n }]) => n) };
			}),
		{ ack: false },
	);
	return { ...linked, titles };
}

forEachCodec(() => {
	describe('a hold\'s first bound past the window (decision "Answers go past the window")', () => {
		it("answers holds that bind in five turns without an ack: every bound in one round trip, the window counting them", async () => {
			const { server, peer } = await slowConsumer();
			for (const id of [1, 2, 3, 4, 5]) {
				hold(peer, id, Notes, { session: `S${id}` });
				// The peer acknowledges nothing: before answers went past the window, the third waited for an ack.
				expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([id]);
			}
			// A push waits until fewer than two of the five are unacknowledged.
			await addNote(server, "S1", "a");
			for (const _ of [1, 2, 3]) peer.ack();
			await transported();
			expect(windowed(peer)).toEqual([]);
			peer.ack();
			await transported();
			expect(windowed(peer)).toEqual(["state"]);
		});

		it("answers the holds that bind in one turn with one bound", async () => {
			const { peer } = await notesServer();
			for (const [id, session] of ["S1", "S2", "S3"].entries()) {
				hold(peer, 10 + id, Notes, { session });
				await peer.next("bound");
			}
			// The objects are live: each new hold binds in the turn it arrives in, all three in one turn.
			for (const [id, session] of ["S1", "S2", "S3"].entries()) hold(peer, id, Notes, { session });
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([0, 1, 2]);
			await transported();
			expect(windowed(peer)).toEqual([]);
		});

		it("schedules one answer microtask per turn, however often holds come and go in it (Astra's round-6 case)", async () => {
			const { peer } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			const answer = ProviderSide.prototype.answer;
			const enqueue = globalThis.queueMicrotask;
			let queued = 0;
			let inside = false;
			ProviderSide.prototype.answer = function (this: ProviderSide, held: Hold) {
				inside = true;
				try {
					return answer.call(this, held);
				} finally {
					inside = false;
				}
			};
			globalThis.queueMicrotask = (callback) => {
				if (inside) queued++;
				enqueue(callback);
			};
			try {
				// On a live object, in one turn: three holds each released at once, then a fourth.
				for (const id of [1, 2, 3]) {
					peer.send(notesHold(id));
					peer.send({ kind: "release", hold: id });
				}
				peer.send(notesHold(4));
				await transported();
				expect(
					peer.received
						.filter((message) => message.kind === "bound")
						.map(({ holds }) => holds.map(({ hold }) => hold)),
				).toEqual([[4]]);
				expect(queued).toBe(1);
			} finally {
				ProviderSide.prototype.answer = answer;
				globalThis.queueMicrotask = enqueue;
			}
		});

		it("answers a hold that binds while the window is full at once, after the waiting state; the window counts both", async () => {
			const { server, peer } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			await addNote(server, "S1", "a");
			await addNote(server, "S1", "b");
			hold(peer, 1, Notes, { session: "S1" });
			await transported();
			// The window's two slots: the first bound and a's state. Hold 1's bound goes past them, after b's waiting ops.
			expect(windowed(peer)).toEqual(["state", "state", "bound"]);
			const [, waited] = statesOf(peer);
			expect(waited!.holds.map(({ hold, members }) => [hold, EDITOR.named(members).count])).toEqual([
				[0, [["r", 2]]],
			]);
			const bound = peer.received.find(({ kind }) => kind === "bound") as Extract<Message, { kind: "bound" }>;
			expect(bound.holds.map(({ hold }) => hold)).toEqual([1]);
			expect(EDITOR.named(bound.holds[0]!.members).count).toBe(2);
			// Four in flight: a push waits until fewer than two are unacknowledged.
			await addNote(server, "S1", "c");
			peer.ack();
			peer.ack();
			await transported();
			expect(statesOf(peer)).toHaveLength(2);
			peer.ack();
			await transported();
			expect(statesOf(peer)).toHaveLength(3);
		});

		it("sends a first bound after the waiting state of the commit it shows: no commit torn across two holds", async () => {
			const { server, peer, set } = await counterServer();
			hold(peer, 0, CounterA, {});
			await peer.next("bound");
			await set(1);
			// The window is full (A's bound, its state of 1); A's ops of 2 wait.
			await peer.next("state");
			await set(2);
			await transported();
			expect(windowed(peer)).toEqual([]);
			hold(peer, 1, CounterB, {});
			await transported();
			// A's 2 first, then B's snapshot of 2: the consumer never shows B at 2 while A shows 1.
			expect(windowed(peer)).toEqual(["state", "bound"]);
			const [waited] = statesOf(peer);
			expect(waited!.holds.map(({ hold }) => hold)).toEqual([0]);
			// A's member encoder interns the path on its second use: `n` set to 2.
			expect(COUNTER.named(waited!.holds[0]!.members).n).toEqual([
				["#", 0, ["n"]],
				["s", 0, 2],
			]);
			const bound = peer.received.find(({ kind }) => kind === "bound") as Extract<Message, { kind: "bound" }>;
			expect(COUNTER.named(bound.holds[0]!.members).n).toEqual({ n: 2 });
			await server.close(context);
		});

		it("binds a hold a relay marked a rebinding as a push: under the window, its bound at the next slot", async () => {
			const { server, peer } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			await addNote(server, "S1", "a");
			await peer.next("state");
			// The window is full. A relay's re-hold of a hold that had its first bound downstream (ERNDL-1477): no answer.
			peer.send({ ...notesHold(1), rebind: true });
			await transported();
			expect(windowed(peer)).toEqual([]);
			peer.ack();
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([1]);
		});

		it("lets a rebinding that waits take turns with waiting state: the state first, the rebinding at the next slot", async () => {
			const { server, peer } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			await addNote(server, "S1", "a");
			await addNote(server, "S1", "b");
			peer.send({ ...notesHold(1), rebind: true });
			await transported();
			expect(windowed(peer)).toEqual(["state"]);
			peer.ack();
			await transported();
			expect(windowed(peer)).toEqual(["state", "state"]);
			await addNote(server, "S1", "c");
			peer.ack();
			await transported();
			// Hold 1's snapshot is taken now, with every commit so far.
			const bound = peer.received.findLast(({ kind }) => kind === "bound") as Extract<Message, { kind: "bound" }>;
			expect(bound.holds.map(({ hold }) => hold)).toEqual([1]);
			expect(EDITOR.named(bound.holds[0]!.members).count).toBe(3);
		});

		it("gives waiting state, waiting rebindings and waiting state successive slots (Astra's round-4 control)", async () => {
			const { peer, server } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			await addNote(server, "S1", "a");
			await peer.next("state");
			await addNote(server, "S1", "b");
			peer.send({ ...notesHold(1), rebind: true });
			await transported();
			expect(windowed(peer)).toEqual([]);
			peer.ack();
			await transported();
			// State first: it waited before the rebinding.
			expect(EDITOR.named((await peer.next("state")).holds[0]!.members).count).toEqual([["r", 2]]);
			await addNote(server, "S1", "c");
			peer.send({ ...notesHold(2), rebind: true });
			await transported();
			expect(windowed(peer)).toEqual([]);
			peer.ack();
			await transported();
			// Then the waiting rebindings, both in one bound, with every commit so far.
			const binding = await peer.next("bound");
			expect(binding.holds.map(({ hold, members }) => [hold, EDITOR.named(members).count])).toEqual([
				[1, 3],
				[2, 3],
			]);
			peer.send({ ...notesHold(3), rebind: true });
			await transported();
			peer.ack();
			await transported();
			// Then the state waiting since; the new rebinding waits for the next slot.
			expect(windowed(peer)).toEqual(["state"]);
			const state = await peer.next("state");
			expect(state.holds.map(({ hold, members }) => [hold, EDITOR.named(members).count])).toEqual([[0, [["r", 3]]]]);
		});

		it("never starves a waiting rebinding while acks arrive, state and a new rebinding joining in the ack's turn (Astra's round-5 case)", async () => {
			const { peer, server } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			await addNote(server, "S1", "a");
			await peer.next("state");
			await addNote(server, "S1", "b");
			peer.send({ ...notesHold(1), rebind: true });
			await transported();
			peer.ack();
			// The state had the contested slot: the rebindings have the next one.
			await peer.next("state");
			await addNote(server, "S1", "c");
			// No yield between the new rebinding and the ack.
			peer.send({ ...notesHold(2), rebind: true });
			peer.ack();
			await transported();
			expect(windowed(peer)).toEqual(["bound"]);
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([1, 2]);
		});

		it("lets a follow's first rows wait under the window like any state: no answer past it", async () => {
			const { peer } = await feedServer();
			// Two holds in two turns: two bounds fill the window.
			for (const id of [0, 1]) {
				hold(peer, id, Feed, { id });
				await peer.next("bound");
			}
			peer.send({ kind: "follow", hold: 0, members: [FEED.state.items!], n: 1 });
			await transported();
			expect(windowed(peer)).toEqual([]);
			peer.ack();
			const state = await peer.next("state");
			expect(state.holds[0]).toMatchObject({ hold: 0, fresh: [{ member: FEED.state.items, n: 1 }] });
			expect(FEED.named(state.holds[0]!.members)).toEqual({ items: [["r", 0]] });
		});

		it("keeps rebindings under the window: a reload's restarted objects wait for a slot, then share one bound", async () => {
			const { server, peer } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			hold(peer, 1, Notes, { session: "S2" });
			await peer.next("bound");
			const facet = defineFacet<TestPrincipal>((h) => {
				serveNotes(h);
				serveGrid(h);
			});
			await server.reload([{ name: "@test/app", facet }], context);
			await transported();
			await transported();
			// Live again, both: pushes, so their bounds wait for the window.
			expect(peer.kinds()).toEqual(["hello", "loading", "loading"]);
			peer.ack();
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([0, 1]);
		});

		it("sends nothing for a hold released in the turn it binds, and keeps nothing of it (GC)", async () => {
			const { peer } = await notesServer();
			hold(peer, 9, Notes, { session: "S1" });
			await peer.next("bound");
			const made = holds.length;
			hold(peer, 0, Notes, { session: "S1" });
			peer.send({ kind: "release", hold: 0 });
			await transported();
			expect(windowed(peer)).toEqual([]);
			expect(holds.length).toBe(made + 1);
			await expectCollected(...holds.slice(made));
		});
	});
});
