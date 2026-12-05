// The window, answers after state, origins and GC of the window at the provider.

import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, obj, remote } from "../../../../src/contracts/index.ts";
import { PendingOps } from "../../../../src/delta/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import type { Ctx } from "../../../../src/host/index.ts";
import type { Message } from "../../../../src/link/internal.ts";
import { constant } from "../../../../src/state/index.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import { EDITOR, forEachCodec, Notes, partValue, rawLinked, serveNotes, transported } from "../../../support/links.ts";
import { expectCollected } from "../../../support/observation.ts";
import { addNote } from "../../../support/test-contracts.ts";
import {
	add,
	call,
	fail,
	GRID,
	Grid,
	HALVES,
	Halves,
	hold,
	notesServer,
	slowConsumer,
	statesOf,
	wait,
	windowed,
} from "./provider-test-support.ts";

forEachCodec(() => {
	describe("the window at the provider", () => {
		it("holds at most two unacknowledged bound and state messages; what waits goes out folded, encoded once", async () => {
			const { server, peer, counts } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			for (const text of ["a", "b", "c", "d"]) await addNote(server, "S1", text);
			await transported();
			expect(windowed(peer)).toEqual(["state"]);
			const before = counts()["chord.link.encodes"] ?? 0;
			peer.ack();
			await transported();
			const [, pending] = peer.received.filter(({ kind }) => kind === "state") as Extract<
				Message,
				{ kind: "state" }
			>[];
			// Three commits waited: one message, one entry, `count`'s three replacements folded into the last.
			expect(EDITOR.named(pending!.holds[0]!.members).count).toEqual([["r", 4]]);
			expect(counts()["chord.link.encodes"]! - before).toBe(1);
			expect(windowed(peer)).toEqual(["state", "state"]);
			await addNote(server, "S1", "e");
			await transported();
			expect(windowed(peer)).toEqual(["state", "state"]);
		});

		it("ignores acks that cross nothing: they never open the window past two (race 18)", async () => {
			const { server, peer } = await slowConsumer();
			for (const _ of [0, 1, 2]) peer.ack();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			for (const text of ["a", "b", "c"]) await addNote(server, "S1", text);
			await transported();
			expect(windowed(peer)).toEqual(["state"]);
		});

		it("overflows past 10,000 pending ops to a replacement with the current value (race 23)", async () => {
			const { server, peer } = await slowConsumer();
			hold(peer, 0, Grid, {});
			await peer.next("bound");
			// Calls on the owner's object from the server itself: an answer over the link would send the waiting state first.
			const fills = async (ctx: Ctx<TestPrincipal>) => {
				const grid = await ctx.get(Grid, {});
				for (const value of [1, 2, 3]) await grid.fill({ n: 6_000, value }, ctx);
			};
			await server.root(fills, context, { principal: { kind: "owner" } });
			// The first fill took the second slot; the next two overflowed the queue.
			peer.ack();
			await transported();
			const states = peer.received.filter(({ kind }) => kind === "state") as Extract<Message, { kind: "state" }>[];
			const last = GRID.named(states.at(-1)!.holds[0]!.members).grid as [string, { cells: object }][];
			expect(last[0]![0]).toBe("r");
			expect(Object.keys(last[0]![1].cells)).toHaveLength(6_000);
		});
	});

	describe('an answer after its state (decision "A call\'s answer follows its state")', () => {
		it("sends the waiting state before a result when the window is full: one message, every hold, past the window", async () => {
			const { server, peer } = await slowConsumer();
			// Bound in two turns: two `bound` messages, the window's two slots.
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			hold(peer, 1, Notes, { session: "S2" });
			await peer.next("bound");
			await addNote(server, "S2", "a");
			await addNote(server, "S2", "b");
			call(peer, 0, 0, add, { text: "c" });
			await transported();
			// The two bindings fill the window: both commits and the call's own wait, then go before its result.
			expect(peer.kinds()).toEqual(["hello", "state", "result"]);
			const { holds } = statesOf(peer)[0]!;
			expect(holds.map(({ hold, members }) => [hold, EDITOR.named(members).count])).toEqual([
				[1, [["r", 2]]],
				[0, [["r", 1]]],
			]);
			expect(partValue((await peer.next("result")).value!)).toBe(1);
		});

		it("acknowledges every message once, in order, those past the window too: the window opens after their acks", async () => {
			const { server, peer } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			await addNote(server, "S1", "a");
			await addNote(server, "S1", "b");
			call(peer, 0, 0, add, { text: "c" });
			await peer.next("result");
			await addNote(server, "S1", "d");
			await transported();
			// Three in flight (the bound, a state, the state past the window): the first ack leaves the window full.
			expect(windowed(peer)).toEqual(["state", "state"]);
			peer.ack();
			await transported();
			expect(windowed(peer)).toEqual(["state", "state"]);
			peer.ack();
			await transported();
			expect(windowed(peer)).toEqual(["state", "state", "state"]);
			for (const _ of [0, 1]) peer.ack();
			// Acks crossing nothing are ignored: two slots, not more.
			for (const _ of [0, 1]) peer.ack();
			for (const text of ["e", "f", "g"]) await addNote(server, "S1", text);
			await transported();
			expect(windowed(peer)).toEqual(["state", "state", "state", "state", "state"]);
		});

		it("sends nothing more when nothing waits: a full window, an answer of a call that changed nothing", async () => {
			const { server, peer } = await slowConsumer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			await addNote(server, "S1", "a");
			call(peer, 0, 0, fail, { how: "chord" });
			await transported();
			expect(peer.kinds()).toEqual(["hello", "state", "error"]);
		});

		it("costs nothing on the common path: a call's commit goes out once, at its commit, never again with its answer", async () => {
			const telemetry = new InMemoryTelemetryContext();
			const { peer } = await rawLinked((h) => void serveNotes(h), { telemetry });
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			for (const [id, text] of ["a", "b", "c"].entries()) {
				call(peer, id, 0, add, { text });
				await peer.next("result");
			}
			await transported();
			const states = telemetry.getMetrics().filter(({ name }) => name === "chord.link.state_messages");
			expect(states.reduce((sum, { value }) => sum + value, 0)).toBe(3);
			expect(peer.kinds()).toEqual(["hello", "state", "state", "state"]);
		});
	});

	describe("origins at the provider (a relay's: on its parent link)", () => {
		it("key holds and calls by (origin, id): the same ids on two origins are two holds; answers carry the origin", async () => {
			const { peer } = await slowConsumer("parent");
			hold(peer, 0, Notes, { session: "S1" });
			hold(peer, 0, Notes, { session: "S2" }, {}, 3);
			const [own, relayed] = [await peer.next("bound"), await peer.next("bound")];
			expect(own.origin).toBeUndefined();
			expect(relayed.origin).toBe(3);
			call(peer, 0, 0, add, { text: "a" });
			call(peer, 0, 0, add, { text: "b" }, 3);
			const results = [await peer.next("result"), await peer.next("result")];
			expect(results.map(({ origin, call }) => ({ origin, call }))).toEqual([
				{ origin: undefined, call: 0 },
				{ origin: 3, call: 0 },
			]);
		});

		it("keep a window per origin: a stalled origin folds its commits, another keeps receiving each", async () => {
			const { server, peer } = await slowConsumer("parent");
			hold(peer, 0, Notes, { session: "S1" });
			hold(peer, 0, Notes, { session: "S1" }, {}, 1);
			await peer.next("bound");
			await peer.next("bound");
			for (const text of ["a", "b", "c", "d"]) {
				await addNote(server, "S1", text);
				// Only origin 0 acknowledges.
				peer.ack();
			}
			await transported();
			const states = statesOf(peer);
			expect(states.filter(({ origin }) => origin === undefined)).toHaveLength(4);
			// Origin 1: its bound and one state fill its window; three commits wait, folded into its next state.
			expect(states.filter(({ origin }) => origin === 1)).toHaveLength(1);
			peer.ack(1);
			peer.ack(1);
			await transported();
			const folded = statesOf(peer)
				.filter(({ origin }) => origin === 1)
				.at(-1)!;
			expect(EDITOR.named(folded.holds[0]!.members).count).toEqual([["r", 4]]);
		});

		it("count calls per origin against N: 8 on each of two origins run, one more on one closes the link", async () => {
			const { peer, errors } = await notesServer({ kind: "owner" }, "parent", { callWindow: 8 });
			hold(peer, 0, Notes, { session: "S1" });
			hold(peer, 0, Notes, { session: "S1" }, {}, 1);
			await peer.next("bound");
			await peer.next("bound");
			for (let id = 0; id < 8; id++) {
				call(peer, id, 0, wait);
				call(peer, id, 0, wait, undefined, 1);
			}
			await transported();
			expect(peer.closed).toBe(false);
			call(peer, 8, 0, wait, undefined, 1);
			await transported();
			expect(peer.closed).toBe(true);
			expect(errors).toMatchObject([{ kind: "protocol_error", error: { message: "call 8: more than 8 calls" } }]);
		});

		it("ignore a call on a hold they do not know before counting it (Q1)", async () => {
			const { peer, errors } = await notesServer({ kind: "owner" }, "parent");
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			for (let id = 0; id < 256; id++) call(peer, id, 0, wait);
			call(peer, 256, 9, wait);
			call(peer, 257, 0, wait, undefined, 4);
			await transported();
			expect(peer.closed).toBe(false);
			expect(errors).toEqual([]);
		});

		it("closed releases the origin's holds and aborts its calls; another origin keeps its own", async () => {
			const { peer, probe, server } = await notesServer({ kind: "owner" }, "parent");
			hold(peer, 0, Notes, { session: "S1" });
			hold(peer, 0, Notes, { session: "S2" }, {}, 2);
			await peer.next("bound");
			await peer.next("bound");
			call(peer, 0, 0, wait, undefined, 2);
			await transported();
			const [waiting] = probe.waits;
			peer.send({ kind: "closed", origin: 2 });
			await transported();
			expect(waiting!.abortSignal?.aborted).toBe(true);
			// Its ids are free: nothing answers them, a new hold of origin 2 starts over.
			call(peer, 1, 0, add, { text: "x" }, 2);
			await addNote(server, "S1", "a");
			await transported();
			expect(peer.kinds().filter((kind) => kind === "result" || kind === "error")).toEqual([]);
			expect(statesOf(peer).map(({ origin }) => origin)).toEqual([undefined]);
		});

		it("carry constants and failed members, and an empty grant's binding, in a first bound (race 24)", async () => {
			const Empty = remote("app.empty", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
			});
			const N = defineDocument("n", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });
			const { peer } = await rawLinked((h) => {
				h.serve(Empty, () => ({}));
				h.serve(Halves, (_, _principal, self) => {
					const n = self.document(N);
					return {
						one: constant(1),
						half: self.derive([n], ([{ n }]) => {
							if (n === 2) throw new Error("half threw");
							return n / 2;
						}),
						set: async (value, ctx) => {
							await n.change((draft) => {
								draft.n = value;
							}, ctx);
							return null;
						},
					};
				});
			});
			hold(peer, 0, Halves, {});
			await peer.next("bound");
			call(peer, 0, 0, HALVES.methods.set!, 2);
			await peer.next("result");
			hold(peer, 1, Empty, {});
			hold(peer, 2, Halves, {});
			const bounds = [await peer.next("bound"), await peer.next("bound")];
			const [empty, halves] = [1, 2].map((id) => bounds.find(({ holds }) => holds[0]!.hold === id)!);
			expect(empty.holds).toEqual([{ hold: 1, granted: [], members: [], failed: [] }]);
			expect(halves.holds).toEqual([
				{
					hold: 2,
					granted: [],
					members: [{ member: HALVES.state.one!, value: expect.anything() }],
					failed: [
						{ member: HALVES.state.half!, error: { kind: "plugin", code: "internal", message: "half threw" } },
					],
				},
			]);
			expect(HALVES.named(halves.holds[0]!.members)).toEqual({ one: 1 });
		});
	});

	describe("GC of the window", () => {
		it("a closed origin drops its pending queue's ops: nothing keeps them", async () => {
			const push = PendingOps.prototype.push;
			const pushed: WeakRef<object>[] = [];
			// Patched by hand: a spy would keep every argument in its call log.
			PendingOps.prototype.push = function (this: PendingOps, ops) {
				pushed.push(new WeakRef(ops));
				push.call(this, ops);
			};
			try {
				const { server, peer } = await slowConsumer("parent");
				hold(peer, 0, Notes, { session: "S1" }, {}, 1);
				await peer.next("bound");
				for (const text of ["a", "b", "c"]) await addNote(server, "S1", text);
				expect(pushed.length).toBeGreaterThan(0);
				peer.send({ kind: "closed", origin: 1 });
				await transported();
				await expectCollected(...pushed);
				expect(peer.closed).toBe(false);
			} finally {
				PendingOps.prototype.push = push;
			}
		});
	});
});
