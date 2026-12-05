// Received buffers, mixed codecs, limits and compression through a relay.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../../src/context/index.ts";
import { type Compression, type Link, memoryLinkPair } from "../../../../src/link/index.ts";
import { binaryCodec, jsonPart, textCodec } from "../../../../src/link/internal.ts";
import { nodeCompression } from "../../../../src/node/compression.ts";
import {
	assertGranted,
	EDITOR,
	forEachCodec,
	NOTES_EDITS,
	PlacedNotes,
	RawPeer,
	rawWorkers,
	relayed,
	testCodec,
	transported,
} from "../../../support/links.ts";
import { countInflated, expectCollected, rejection } from "../../../support/observation.ts";
import { addNote } from "../../../support/test-contracts.ts";
import { add, bindPlaced, holdPlaced, originOf, relayedHolds, workerAt } from "./relay-test-support.ts";

describe("received buffers at a relay", () => {
	it("are not kept by the parts of a relayed hold after its message was handled", async () => {
		const workers: RawPeer[] = [];
		const { server } = await relayed({ resolve: rawWorkers(workers) });
		const [a, b] = memoryLinkPair();
		const buffers: WeakRef<ArrayBufferLike>[] = [];
		const listening: Link = {
			send: (message) => a.send(message),
			close: () => a.close(),
			onClose: (listener) => a.onClose(listener),
			onMessage: (listener) =>
				a.onMessage((message) => {
					buffers.push(new WeakRef(message.buffer));
					listener(message);
				}),
		};
		server.accept(listening, { principal: { kind: "owner" }, codec: binaryCodec }, context);
		const tab = (() => {
			const peer = new RawPeer(b, { codec: binaryCodec });
			holdPlaced(peer, 0, "S1");
			return peer;
		})();
		const worker = await workerAt(workers);
		bindPlaced(worker, await worker.next("hold"));
		await tab.next("bound");
		expect(buffers.length).toBeGreaterThan(1);
		await expectCollected(...buffers);
		expect(relayedHolds.at(-1)?.deref()).toBeDefined();
	});
});

describe("mixed codecs", () => {
	it("relay between a binary tab link and a text route link", async () => {
		const { tab, workers } = await relayed({ codecs: { tab: binaryCodec, route: textCodec } });
		const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
		await addNote(workers.get("session|S1")!, "S1", "é");
		await transported();
		expect(notes.notes.value).toEqual([{ text: "é" }]);
		assertGranted(notes, NOTES_EDITS);
		expect(await notes.add({ text: "b" }, context)).toBe(2);
		const { context: cancellable, cancel } = withCancel(context);
		const waiting = notes.wait(cancellable);
		cancel(new Error("stop"));
		await expect(waiting).rejects.toThrow("stop");
	});
});

/** A compressor that counts its inflates (`nodeCompression` underneath). */
function countingInflates(): Compression & { inflates: number } {
	const counts = {
		inflates: 0,
		deflate: (bytes: Uint8Array) => nodeCompression.deflate(bytes),
		inflate: (bytes: Uint8Array, limit: number) => {
			counts.inflates++;
			return nodeCompression.inflate(bytes, limit);
		},
	};
	return counts;
}

forEachCodec(() => {
	describe("limits and compression through a relay", () => {
		it("check an argument's size on the admitting link at the relay: too_large/part, nothing forwarded", async () => {
			const workers: RawPeer[] = [];
			const relay = await relayed({ resolve: rawWorkers(workers) });
			const [a, b] = memoryLinkPair();
			relay.server.accept(a, { principal: { kind: "owner" }, codec: testCodec(), limits: { part: 100 } }, context);
			const raw = new RawPeer(b);
			holdPlaced(raw, 0);
			const worker = await workerAt(workers);
			bindPlaced(worker, await worker.next("hold"));
			await raw.next("bound");
			raw.send({ kind: "call", call: 0, hold: 0, method: add, args: jsonPart({ text: "x".repeat(200) }) });
			expect(await raw.next("error")).toMatchObject({
				call: 0,
				error: { error: { code: "too_large", reason: "part" } },
			});
			await transported();
			expect(worker.kinds()).not.toContain("call");
		});

		it("stamp the admitting link's decoded limit on the upstream hold; a tab's own is ignored (race 12)", async () => {
			const workers: RawPeer[] = [];
			const relay = await relayed({ resolve: rawWorkers(workers) });
			const [a, b] = memoryLinkPair();
			relay.server.accept(
				a,
				{ principal: { kind: "owner" }, codec: testCodec(), limits: { decoded: 4096 } },
				context,
			);
			const raw = new RawPeer(b);
			raw.send({
				kind: "hold",
				hold: 0,
				type: PlacedNotes.name,
				version: PlacedNotes.version,
				fingerprint: PlacedNotes.fingerprint,
				params: jsonPart({ session: "S1" }),
				address: { kind: "session", params: { id: "S1" } },
				limit: 1_000_000_000,
			});
			const worker = await workerAt(workers);
			expect((await worker.next("hold")).limit).toBe(4096);
		});

		it("enforce the stamped limit where the part is decoded: the worker refuses the tab's large argument", async () => {
			const relay = await relayed({ trusted: true, limits: { decoded: 1000 } });
			const notes = await relay.tab.get(PlacedNotes, { session: "S1" }, context);
			assertGranted(notes, NOTES_EDITS);
			// Within the tab link's wire limit, past its decoded limit, which the trusted worker link does not have.
			expect(await rejection(notes.add({ text: "x".repeat(2000) }, context))).toMatchObject({
				code: "too_large",
				reason: "part",
			});
			expect(await notes.add({ text: "small" }, context)).toBe(1);
		});

		it("forward deflated parts as they came: the relay inflates nothing (a counter)", async () => {
			const [server, tab] = [countingInflates(), countingInflates()];
			const relay = await relayed({ compression: { server, worker: nodeCompression, tab } });
			const notes = await relay.tab.get(PlacedNotes, { session: "S1" }, context);
			assertGranted(notes, NOTES_EDITS);
			const text = "lorem ipsum ".repeat(3000);
			await notes.add({ text }, context);
			await transported();
			expect(notes.notes.value).toEqual([{ text }]);
			// The worker's state deflated once at its origin, inflated by its owner, the tab.
			expect([server.inflates, tab.inflates]).toEqual([0, 1]);
		});

		it("forward deflated parts as they came at a relay without a compressor: nothing inflated there", async () => {
			const inflated = countInflated();
			try {
				const tab = countingInflates();
				const relay = await relayed({ compression: { worker: nodeCompression, tab } });
				const notes = await relay.tab.get(PlacedNotes, { session: "S1" }, context);
				assertGranted(notes, NOTES_EDITS);
				await notes.add({ text: "lorem ipsum ".repeat(3000) }, context);
				await transported();
				expect(tab.inflates).toBe(1);
				expect(inflated.bytes).toBe(0);
			} finally {
				inflated.restore();
			}
		});

		it("forward answers from upstream unchecked: the end that parses a part checks it against its own link", async () => {
			const workers: RawPeer[] = [];
			const relay = await relayed({ resolve: rawWorkers(workers, { limits: { part: 50 } }) });
			const getting = relay.tab.get(PlacedNotes, { session: "S1" }, context);
			const worker = await workerAt(workers);
			const held = await worker.next("hold");
			bindPlaced(worker, held);
			const notes = await getting;
			assertGranted(notes, NOTES_EDITS);
			// A state part and a result past the route link's wire limit reach the tab, whose link has none that small.
			const ops = jsonPart([["r", 1234567890], ...Array(10).fill(["r", 7])]);
			worker.send({
				kind: "state",
				...originOf(held),
				holds: [
					{ hold: held.hold, members: [{ member: EDITOR.state.count!, ops }], failed: [], retired: [], fresh: [] },
				],
			});
			const added = notes.add({ text: "x" }, context);
			const call = await worker.next("call");
			worker.send({ kind: "result", ...originOf(held), call: call.call, value: jsonPart("y".repeat(60)) });
			expect(await added).toBe("y".repeat(60));
			await transported();
			expect(notes.count.value).toBe(7);
			expect(notes.state.value).toEqual({ kind: "live" });
		});

		it.each([
			0, 1200,
		])("detach a reference failed too_large from its route; retry %i ms after the drop places it anew, a new hold", async (wait) => {
			const workers: RawPeer[] = [];
			const relay = await relayed({ resolve: rawWorkers(workers, { limits: { part: 50 } }) });
			const notes = relay.server.hold(PlacedNotes, { session: "S1" }, context);
			const first = await workerAt(workers);
			const held = await first.next("hold");
			const members = [
				{ member: EDITOR.state.notes!, value: jsonPart([{ text: "z".repeat(60) }]) },
				{ member: EDITOR.state.count!, value: jsonPart(1) },
			];
			first.send({ kind: "bound", holds: [{ hold: held.hold, granted: EDITOR.granted, members, failed: [] }] });
			expect(await first.next("release")).toMatchObject({ hold: held.hold });
			expect(notes.state.value).toMatchObject({ kind: "failed", cause: { error: { code: "too_large" } } });
			// The worker's link drops: nothing holds the address, so nothing resolves it again for this reference.
			first.close();
			await new Promise((resolve) => setTimeout(resolve, wait));
			await transported();
			expect(workers).toHaveLength(1);
			// The route forgot the address: the retry places the reference anew, resolves it and holds it.
			notes.retry();
			expect(notes.state.value.kind).toBe("loading");
			for (let tries = 0; workers.length < 2 && tries < 30; tries++) await new Promise((r) => setTimeout(r, 100));
			const second = await workerAt(workers, 1);
			bindPlaced(second, await second.next("hold"), 2);
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
			expect(notes.count.value).toBe(2);
		});

		it("let a tab without a compressor inflate the worker's deflated parts asynchronously, in order", async () => {
			const relay = await relayed({ compression: { worker: nodeCompression, server: nodeCompression } });
			const notes = await relay.tab.get(PlacedNotes, { session: "S1" }, context);
			assertGranted(notes, NOTES_EDITS);
			const text = "lorem ipsum ".repeat(3000);
			for (let i = 0; i < 3; i++) await notes.add({ text }, context);
			for (let i = 0; i < 100 && notes.count.value < 3; i++) await new Promise((resolve) => setTimeout(resolve, 5));
			expect(notes.notes.value).toEqual([{ text }, { text }, { text }]);
		});
	});
});
