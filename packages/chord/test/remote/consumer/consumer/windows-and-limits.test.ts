// The call window and the limits per part at the consumer.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { createHost } from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { DeflatedPart, jsonPart, type Part } from "../../../../src/link/internal.ts";
import { nodeCompression } from "../../../../src/node/compression.ts";
import {
	assertGranted,
	bindHold,
	bindNext,
	EDITOR,
	forEachCodec,
	NOTES_EDITS,
	Notes,
	RawPeer,
	rawParent,
	rawProvider,
	testCodec,
	transported,
} from "../../../support/links.ts";
import { expectCollected, rejection } from "../../../support/observation.ts";

forEachCodec(() => {
	describe("the call window at the consumer", () => {
		/** A client connected to a raw provider announcing one concurrent call, and two bound references. */
		async function narrow() {
			const client = createHost({ onError: () => {} });
			await client.load([], context);
			const [a, b] = memoryLinkPair();
			client.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
			const peer = new RawPeer(b, { calls: 1 });
			const one = client.get(Notes, { session: "S1" }, context);
			const first = await bindNext(peer);
			const two = client.get(Notes, { session: "S2" }, context);
			const second = await bindNext(peer);
			return { peer, one: await one, two: await two, holds: [first, second] as const };
		}

		/** The calls the provider received, by hold. */
		const calls = (peer: RawPeer) =>
			peer.received.flatMap((message) => (message.kind === "call" ? [message.hold] : []));

		it("frees a slot once when a hold with a call in flight and one waiting is released", async () => {
			const { peer, one, two, holds } = await narrow();
			const sent = one.wait(context);
			const waiting = one.wait(context);
			const other = [two.wait(context), two.wait(context)];
			await transported();
			expect(calls(peer)).toEqual([holds[0]]);
			one.release();
			expect(await rejection(sent)).toMatchObject({ code: "released" });
			expect(await rejection(waiting)).toMatchObject({ code: "released" });
			await transported();
			expect(calls(peer)).toEqual([holds[0], holds[1]]);
			expect(other).toHaveLength(2);
		});

		it("frees a slot once on gone", async () => {
			const { peer, one, two, holds } = await narrow();
			const sent = one.wait(context);
			const other = [two.wait(context), two.wait(context)];
			await transported();
			peer.send({
				kind: "gone",
				hold: holds[0],
				error: { kind: "chord", error: { code: "unavailable", message: "revoked" } },
			});
			expect(await rejection(sent)).toMatchObject({ message: "revoked" });
			await transported();
			expect(calls(peer)).toEqual([holds[0], holds[1]]);
			expect(other).toHaveLength(2);
		});

		it("sends every call at once to a peer that announced no window (a trusted link's)", async () => {
			const client = createHost({ onError: () => {} });
			await client.load([], context);
			const [a, b] = memoryLinkPair();
			client.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
			const peer = new RawPeer(b, { calls: null });
			const got = client.get(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer);
			const notes = await got;
			for (let call = 0; call < 300; call++) void notes.wait(context);
			await transported();
			expect(calls(peer)).toEqual(Array.from({ length: 300 }, () => hold));
		});

		it("sends the calls parked while rebinding after the ack of the new bound: decoded by its indexes", async () => {
			const { peer, one, holds } = await narrow();
			peer.send({ kind: "loading", hold: holds[0] });
			await transported();
			void one.wait(context);
			const before = peer.received.length;
			bindHold(peer, holds[0]);
			await transported();
			const after = peer.received.slice(before);
			expect(after.map(({ kind }) => kind)).toEqual(["ack", "call"]);
			expect(after[1]).toMatchObject({ hold: holds[0] });
		});

		it("rejects a call still waiting when its hold rebinds: unavailable (race 26)", async () => {
			const { peer, one, holds } = await narrow();
			const sent = one.wait(context);
			const waiting = one.wait(context);
			await transported();
			peer.send({ kind: "loading", hold: holds[0] });
			expect(await rejection(waiting)).toEqual({ code: "unavailable", message: `hold ${holds[0]}: rebinding` });
			const { call } = await peer.next("call");
			peer.send({ kind: "result", call });
			expect(await sent).toBe(null);
		});
	});
});

forEachCodec(() => {
	describe("limits per part at the consumer", () => {
		/** `[member, value]` of `Notes`' editor grant: `notes` and `count`, the notes' JSON given as text. */
		const members = (notes: string): { member: number; value: Part }[] => [
			{ member: EDITOR.state.notes!, value: notes },
			{ member: EDITOR.state.count!, value: "1" },
		];

		it("rejects a call whose result is past the link's limits with too_large/part; the link stays", async () => {
			const { client, peer } = await rawProvider({ limits: { part: 50 } });
			const notes = client.hold(Notes, { session: "S1" }, context);
			await bindNext(peer);
			await transported();
			assertGranted(notes, NOTES_EDITS);
			const added = notes.add({ text: "x" }, context);
			const { call } = await peer.next("call");
			peer.send({ kind: "result", call, value: jsonPart("y".repeat(60)) });
			expect(await rejection(added)).toMatchObject({ code: "too_large", reason: "part" });
			const again = notes.add({ text: "x" }, context);
			peer.send({ kind: "result", call: (await peer.next("call")).call, value: "2" });
			expect(await again).toBe(2);
		});

		it("fails a hold whose snapshot is past the limits broken, releases it, and binds the message's others", async () => {
			const { client, peer } = await rawProvider({ limits: { part: 50 } });
			const big = client.hold(Notes, { session: "S1" }, context);
			const small = client.hold(Notes, { session: "S2" }, context);
			const [one, two] = [await peer.next("hold"), await peer.next("hold")];
			const holds = [
				{
					hold: one.hold,
					granted: EDITOR.granted,
					members: members(jsonPart([{ text: "z".repeat(60) }])),
					failed: [],
				},
				{ hold: two.hold, granted: EDITOR.granted, members: members('[{"text":"a"}]'), failed: [] },
			];
			peer.send({ kind: "bound", holds });
			expect(await peer.next("release")).toEqual({ kind: "release", hold: one.hold });
			expect(await peer.next("ack")).toEqual({ kind: "ack" });
			expect(big.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "broken", error: { code: "too_large" } },
			});
			expect(small.notes.value).toEqual([{ text: "a" }]);
			// No automatic re-hold; a retry holds again.
			await transported();
			expect(peer.kinds()).toEqual([]);
			big.retry();
			expect(big.state.value.kind).toBe("loading");
			const again = await peer.next("hold");
			expect(again.hold).toBeGreaterThan(two.hold);
		});

		it("acknowledges a message waiting for its asynchronous inflate only once applied, in order (race 14)", async () => {
			const { client, peer } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			const list = [{ text: "q".repeat(30_000) }];
			const value = new DeflatedPart(nodeCompression.deflate(new TextEncoder().encode(JSON.stringify(list))));
			const bound = { hold, granted: EDITOR.granted, members: [...members("[]")], failed: [] };
			bound.members[0] = { member: EDITOR.state.notes!, value };
			peer.send({ kind: "bound", holds: [bound] });
			const ops = jsonPart([["r", 2]]);
			peer.send({
				kind: "state",
				holds: [{ hold, members: [{ member: EDITOR.state.count!, ops }], failed: [], retired: [], fresh: [] }],
			});
			await peer.next("ack");
			expect(notes.notes.value).toEqual(list);
			await peer.next("ack");
			expect(notes.count.value).toBe(2);
		});

		it("drops a message whose asynchronous inflate is in flight when the link closes, and those behind it (race 13)", async () => {
			const { client, peer, errors } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			const list = [{ text: "q".repeat(30_000) }];
			const value = new DeflatedPart(nodeCompression.deflate(new TextEncoder().encode(JSON.stringify(list))));
			const bound = { hold, granted: EDITOR.granted, members: [...members("[]")], failed: [] };
			bound.members[0] = { member: EDITOR.state.notes!, value };
			peer.send({ kind: "bound", holds: [bound] });
			peer.close();
			for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 1));
			expect(notes.state.value.kind).toBe("loading");
			expect(errors).toEqual([]);
		});

		it("inflates nothing it gave up (Q1): a corrupt deflated result of an unknown call, an entry of a released hold (both paths)", async () => {
			for (const compression of [nodeCompression, undefined]) {
				const { client, peer, errors } = await rawProvider(compression === undefined ? {} : { compression });
				const kept = client.hold(Notes, { session: "S1" }, context);
				const released = client.hold(Notes, { session: "S2" }, context);
				const [a, b] = [await bindNext(peer), await bindNext(peer)];
				await transported();
				released.release();
				await peer.next("release");
				const corrupt = () => new DeflatedPart(new Uint8Array([255, 255, 255]));
				peer.send({ kind: "result", call: 999, value: corrupt() });
				const ops = jsonPart([["r", 4]]);
				peer.send({
					kind: "state",
					holds: [
						{
							hold: b,
							members: [{ member: EDITOR.state.count!, ops: corrupt() }],
							failed: [],
							retired: [],
							fresh: [],
						},
						{ hold: a, members: [{ member: EDITOR.state.count!, ops }], failed: [], retired: [], fresh: [] },
					],
				});
				await peer.next("ack");
				expect(kept.count.value).toBe(4);
				expect(peer.closed).toBe(false);
				expect(errors).toEqual([]);
			}
		});

		it("checks a deflated part's wire size before inflating it: corrupt data past the limit only fails its hold", async () => {
			for (const compression of [nodeCompression, undefined]) {
				const { client, peer, errors } = await rawProvider({
					...(compression === undefined ? {} : { compression }),
					limits: { part: 10 },
				});
				const notes = client.hold(Notes, { session: "S1" }, context);
				const { hold } = await peer.next("hold");
				const value = new DeflatedPart(new Uint8Array(20).fill(255));
				peer.send({
					kind: "bound",
					holds: [
						{
							hold,
							granted: EDITOR.granted,
							members: [
								{ member: EDITOR.state.notes!, value },
								{ member: EDITOR.state.count!, value: "1" },
							],
							failed: [],
						},
					],
				});
				expect(await peer.next("release")).toEqual({ kind: "release", hold });
				expect(notes.state.value).toMatchObject({ kind: "failed", cause: { error: { code: "too_large" } } });
				expect(errors).toEqual([]);
			}
		});

		it("keeps a hold failed for a part past the limits off the next link until retry, offline retry included", async () => {
			const { client, peer } = await rawProvider({ limits: { part: 50 } });
			const notes = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			peer.send({
				kind: "bound",
				holds: [
					{ hold, granted: EDITOR.granted, members: members(jsonPart([{ text: "z".repeat(60) }])), failed: [] },
				],
			});
			await peer.next("release");
			peer.close();
			await transported();
			const next = await rawParent(client, { part: 50 });
			await transported();
			// A reconnect holds nothing again: the failure is final until retry.
			expect(next.kinds()).toEqual([]);
			expect(notes.state.value.kind).toBe("failed");
			next.close();
			await transported();
			// A retry while offline holds it on the next link.
			notes.retry();
			expect(notes.state.value.kind).toBe("loading");
			const third = await rawParent(client);
			expect((await third.next("hold")).type).toBe(Notes.name);
		});

		it("stops an asynchronous inflate at once when the link closes: nothing of the link stays (GC)", async () => {
			// Decompression that never yields: only the close ends it.
			const streams: WeakRef<object>[] = [];
			class Stalled {
				readonly writable: WritableStream<BufferSource>;
				readonly readable: ReadableStream<Uint8Array>;
				constructor() {
					const stream = new TransformStream<BufferSource, Uint8Array>({ transform() {} });
					[this.writable, this.readable] = [stream.writable, stream.readable];
					streams.push(new WeakRef(this));
				}
			}
			vi.stubGlobal("DecompressionStream", Stalled);
			try {
				const refs = await (async () => {
					const { client, peer } = await rawProvider();
					client.hold(Notes, { session: "S1" }, context);
					const { hold } = await peer.next("hold");
					const value = new DeflatedPart(nodeCompression.deflate(new TextEncoder().encode("[]")));
					const entry = { hold, granted: EDITOR.granted, members: members("[]"), failed: [] };
					entry.members[0] = { member: EDITOR.state.notes!, value };
					peer.send({ kind: "bound", holds: [entry] });
					await transported();
					expect(streams).toHaveLength(1);
					peer.close();
					await transported();
					await client.close(context);
					return [new WeakRef(client), ...streams];
				})();
				await expectCollected(...refs);
			} finally {
				vi.unstubAllGlobals();
			}
		});

		it("fails only the hold of a state part past the limits (race 10); the others of the message apply", async () => {
			const { client, peer } = await rawProvider({ limits: { part: 50 } });
			const one = client.hold(Notes, { session: "S1" }, context);
			const two = client.hold(Notes, { session: "S2" }, context);
			const [a, b] = [await bindNext(peer), await bindNext(peer)];
			await transported();
			const ops = (count: number, pad: number) => jsonPart([["r", count], ...Array(pad).fill(["r", count])]);
			peer.send({
				kind: "state",
				holds: [
					{
						hold: a,
						members: [{ member: EDITOR.state.count!, ops: ops(5, 10) }],
						failed: [],
						retired: [],
						fresh: [],
					},
					{
						hold: b,
						members: [{ member: EDITOR.state.count!, ops: ops(7, 0) }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			expect(await peer.next("release")).toEqual({ kind: "release", hold: a });
			await transported();
			expect(one.state.value).toMatchObject({ kind: "failed", cause: { error: { code: "too_large" } } });
			expect(two.count.value).toBe(7);
			expect(peer.closed).toBe(false);
		});
	});
});
