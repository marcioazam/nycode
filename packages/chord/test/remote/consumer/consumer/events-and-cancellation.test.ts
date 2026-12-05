// Events at the consumer, and cancelling one reference's calls on a shared hold.

import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import type { ChordError } from "../../../../src/data/index.ts";
import { createHost, type HostError, type Reference } from "../../../../src/host/index.ts";
import { type Compression, memoryLinkPair, type PartLimits } from "../../../../src/link/index.ts";
import { DeflatedPart, jsonPart } from "../../../../src/link/internal.ts";
import { nodeCompression } from "../../../../src/node/compression.ts";
import type { TestPrincipal } from "../../../support/hosts.ts";
import {
	bindNext,
	forEachCodec,
	grantOf,
	Notes,
	partValue,
	RawPeer,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import { rejection } from "../../../support/observation.ts";
import { MATCH_PLAYER, Match, type Sample, waitLive } from "../../../support/test-contracts.ts";

const PLAYER = wireNames(Match, MATCH_PLAYER);

const WATCHER = wireNames(Match);

/**
 * A client connected to a raw provider with `limits` and `compression`, holding `Match` bound (granted a player's
 * members unless `role` says otherwise); its background errors and its telemetry's counters.
 */
async function eventClient(
	options: { readonly limits?: PartLimits; readonly compression?: Compression; readonly role?: "watcher" } = {},
) {
	const errors: HostError[] = [];
	const telemetry = new InMemoryTelemetryContext();
	const client = createHost<TestPrincipal>({
		...(options.compression === undefined ? {} : { compression: options.compression }),
		telemetry,
		onError: (error) => errors.push(error),
	});
	await client.load([], context);
	const [a, b] = memoryLinkPair();
	client.connect(
		a,
		{
			principal: { kind: "server" },
			codec: testCodec(),
			...(options.limits === undefined ? {} : { limits: options.limits }),
		},
		context,
	);
	const peer = new RawPeer(b);
	const match = client.hold(Match, { id: 1 }, context);
	// Taken before it binds, when a reference has every member: its subscriptions are dormant while a binding lacks it.
	const paddle = match.paddle!;
	const { hold } = await peer.next("hold");
	bindMatch(peer, hold, options.role);
	await waitLive(match);
	const counts = (): Record<string, number> => {
		const result: Record<string, number> = {};
		for (const { name, value, attributes } of telemetry.getMetrics()) {
			const key = attributes?.reason === undefined ? name : `${name}.${String(attributes.reason)}`;
			result[key] = (result[key] ?? 0) + value;
		}
		return result;
	};
	return { client, peer, match, paddle, hold, errors, counts };
}

/** Sends `bound` for `hold` granted as a player (or a watcher) with a score of 0. */
function bindMatch(peer: RawPeer, hold: number, role: "player" | "watcher" = "player"): void {
	const names = role === "player" ? PLAYER : WATCHER;
	const members = [{ member: names.state.score!, value: "0" }];
	peer.send({ kind: "bound", holds: [{ hold, granted: names.granted, members, failed: [] }] });
}

/** An event entry of the paddle (or `member`) of `hold` with `y`, stamped `at`. */
function paddleEvent(hold: number, y: number, at = 1, member = PLAYER.events.paddle!) {
	return { hold, member, at, value: jsonPart({ y }) };
}

/** The event acks a raw provider received, by their counts. */
function eventAcks(peer: RawPeer): number[] {
	return peer.received.flatMap((message) =>
		message.kind === "ack" && message.events !== undefined ? [message.events] : [],
	);
}

forEachCodec(() => {
	describe('events at the consumer (decision "Events: fire-and-forget members")', () => {
		it("deliver the entries in order with their stamps, and acknowledge once per inbound turn, after the flush", async () => {
			const { peer, paddle, hold } = await eventClient();
			const seen: { value: Sample; at: number }[] = [];
			const acksAtDelivery: number[] = [];
			await paddle.on((e) => {
				seen.push(e);
				acksAtDelivery.push(eventAcks(peer).length);
			}, context);
			peer.send({ kind: "event", events: [paddleEvent(hold, 1, 10), paddleEvent(hold, 2, 11)] });
			peer.send({ kind: "event", events: [paddleEvent(hold, 3, 12)] });
			await transported();
			expect(seen).toEqual([
				{ value: { y: 1 }, at: 10 },
				{ value: { y: 2 }, at: 11 },
				{ value: { y: 3 }, at: 12 },
			]);
			expect(acksAtDelivery).toEqual([0, 0, 0]);
			expect(eventAcks(peer)).toEqual([2]);
		});

		it("acknowledge dropped entries too: an unknown hold, a member nobody listens to, a value past the part limit", async () => {
			const { peer, match, paddle, hold, counts } = await eventClient({ limits: { part: 16 } });
			const seen: unknown[] = [];
			await paddle.on(({ value }) => void seen.push(value.y), context);
			peer.send({ kind: "event", events: [paddleEvent(hold + 7, 1)] });
			peer.send({ kind: "event", events: [paddleEvent(hold, 2, 1, PLAYER.events.ball!)] });
			peer.send({
				kind: "event",
				events: [{ hold, member: PLAYER.events.paddle!, at: 1, value: jsonPart({ y: 3, pad: "x".repeat(32) }) }],
			});
			peer.send({ kind: "event", events: [paddleEvent(hold, 4)] });
			await transported();
			expect(seen).toEqual([4]);
			expect(eventAcks(peer)).toEqual([4]);
			expect(counts()["chord.events.dropped.too_large"]).toBe(1);
			// The oversized value failed nothing: the hold stays bound.
			expect(match.state.value).toEqual({ kind: "live" });
		});

		it("inflate nothing for a member nobody listens to, nor parse it; acknowledged all the same", async () => {
			const { peer, paddle, hold, counts } = await eventClient();
			const seen: unknown[] = [];
			const delivered = Promise.withResolvers<void>();
			await paddle.on(({ value }) => {
				seen.push(value.y);
				delivered.resolve();
			}, context);
			const deflated = (y: number) =>
				new DeflatedPart(nodeCompression.deflate(new TextEncoder().encode(JSON.stringify({ y }))));
			peer.send({ kind: "event", events: [{ hold, member: PLAYER.events.ball!, at: 1, value: deflated(1) }] });
			await transported();
			expect(counts()["chord.link.inflates"]).toBeUndefined();
			peer.send({ kind: "event", events: [{ hold, member: PLAYER.events.paddle!, at: 1, value: deflated(2) }] });
			// The web inflate runs on libuv's thread pool: no number of turns is sure to cover it, so wait for the delivery.
			await delivered.promise;
			await transported();
			expect(seen).toEqual([2]);
			expect(counts()["chord.link.inflates"]).toBe(1);
			expect(eventAcks(peer).reduce((sum, events) => sum + events, 0)).toBe(2);
		});

		it("close the link for a member index outside the bound version (a protocol error)", async () => {
			const { peer, hold, errors } = await eventClient();
			peer.send({ kind: "event", events: [paddleEvent(hold, 1, 1, 9)] });
			await transported();
			expect(peer.closed).toBe(true);
			expect(errors).toMatchObject([{ kind: "protocol_error" }]);
		});

		it("deliver nothing of an earlier binding: an event, a loading and a bound (the same grant, another) in one turn", async () => {
			const { peer, match, paddle, hold } = await eventClient();
			const seen: unknown[] = [];
			await paddle.on(({ value }) => void seen.push(value.y), context);
			for (const role of ["player", "watcher"] as const) {
				peer.send({ kind: "event", events: [paddleEvent(hold, 1)] });
				peer.send({ kind: "loading", hold });
				bindMatch(peer, hold, role);
				await transported();
			}
			expect(seen).toEqual([]);
			expect([grantOf(match), match.paddle]).toEqual([[], undefined]);
		});

		it("deliver none while bound without the member granted, and again once a binding has it", async () => {
			const { peer, paddle, hold } = await eventClient({ role: "watcher" });
			const seen: unknown[] = [];
			await paddle.on(({ value }) => void seen.push(value.y), context);
			peer.send({ kind: "loading", hold });
			bindMatch(peer, hold, "player");
			await transported();
			peer.send({ kind: "event", events: [paddleEvent(hold, 5)] });
			await transported();
			expect(seen).toEqual([5]);
		});

		it("keep the event window exhausted while an asynchronous inflate holds the message: acknowledged once consumed", async () => {
			const gate = Promise.withResolvers<void>();
			const Real = globalThis.DecompressionStream;
			class Held {
				readonly writable: WritableStream<BufferSource>;
				readonly readable: ReadableStream<Uint8Array>;
				constructor(format: CompressionFormat) {
					const real = new Real(format);
					this.writable = real.writable;
					this.readable = real.readable.pipeThrough(
						new TransformStream<Uint8Array, Uint8Array>({
							async transform(chunk, controller) {
								await gate.promise;
								controller.enqueue(chunk);
							},
						}),
					);
				}
			}
			vi.stubGlobal("DecompressionStream", Held);
			try {
				const { peer, paddle, hold } = await eventClient();
				const seen: unknown[] = [];
				const delivered = Promise.withResolvers<void>();
				await paddle.on(({ value }) => {
					seen.push(value.y);
					delivered.resolve();
				}, context);
				const json = new TextEncoder().encode(JSON.stringify({ y: 1 }));
				const value = new DeflatedPart(nodeCompression.deflate(json));
				peer.send({ kind: "event", events: [{ hold, member: PLAYER.events.paddle!, at: 1, value }] });
				for (let turn = 0; turn < 5; turn++) await transported();
				expect(eventAcks(peer)).toEqual([]);
				gate.resolve();
				// The real inflate behind the gate runs on libuv's thread pool: wait for the delivery, not for turns.
				await delivered.promise;
				await transported();
				expect(seen).toEqual([1]);
				expect(eventAcks(peer)).toEqual([1]);
			} finally {
				vi.unstubAllGlobals();
			}
		});
	});
});

describe('cancelling one reference\'s calls on a shared hold (decision "References share one wire hold")', () => {
	/** A client on a raw parent announcing a call window of `calls`, and two references sharing one live hold. */
	const shared = async (calls: number) => {
		const client = createHost<TestPrincipal>({ onError: () => {} });
		await client.load([], context);
		const [near, far] = memoryLinkPair();
		client.connect(near, { principal: { kind: "server" }, codec: testCodec() }, context);
		const peer = new RawPeer(far, { calls });
		await peer.next("hello");
		const a = client.hold(Notes, { session: "S1" }, context) as unknown as Reference<typeof Notes>;
		const b = client.hold(Notes, { session: "S1" }, context) as unknown as Reference<typeof Notes>;
		const hold = await bindNext(peer);
		await waitLive(b);
		return { peer, a, b, hold };
	};

	/** The calls, aborts and releases on the wire, as `call:<text>`, `abort:<id>`, `release`. */
	const wire = (peer: RawPeer, texts: Map<number, string>): string[] =>
		peer.received.flatMap((message) => {
			if (message.kind === "call") {
				const text = (partValue(message.args!) as { text: string }).text;
				texts.set(message.call, text);
				return [`call:${text}`];
			}
			if (message.kind === "abort") return [`abort:${texts.get(message.call)}`];
			return message.kind === "release" ? ["release"] : [];
		});

	it("a finite window: the released one's queued call leaves unsent, its sent one is aborted, the other's queued call goes out", async () => {
		const { peer, a, b } = await shared(1);
		const results = [rejection(a.add!({ text: "A1" }, context)), rejection(a.add!({ text: "A2" }, context))];
		const sibling = b.add!({ text: "B1" }, context);
		await transported();
		const texts = new Map<number, string>();
		expect(wire(peer, texts)).toEqual(["call:A1"]);
		a.release();
		await transported();
		expect(wire(peer, texts)).toEqual(["call:A1", "abort:A1", "call:B1"]);
		expect((await Promise.all(results)).map((error) => (error as ChordError).code)).toEqual(["released", "released"]);
		const { call } = peer.received.filter((message) => message.kind === "call").at(-1) as { call: number };
		peer.send({ kind: "result", call, value: jsonPart(3) });
		expect(await sibling).toBe(3);
	});

	it("several sent calls are aborted newest first, a reply crossing the release is ignored, the last release sends release", async () => {
		const { peer, a, b } = await shared(3);
		const settled: string[] = [];
		const track = (tag: string, call: Promise<unknown>): Promise<void> =>
			call.then(
				() => void settled.push(`${tag}:ok`),
				(error: ChordError) => void settled.push(`${tag}:${error.code}`),
			);
		const tracked = [
			track("A1", a.add!({ text: "A1" }, context)),
			track("B1", b.add!({ text: "B1" }, context)),
			track("A2", a.add!({ text: "A2" }, context)),
			track("B2", b.add!({ text: "B2" }, context)),
		];
		await transported();
		const texts = new Map<number, string>();
		expect(wire(peer, texts)).toEqual(["call:A1", "call:B1", "call:A2"]);
		const ids = new Map([...texts].map(([id, text]) => [text, id]));
		a.release();
		// The provider answered A1 before it saw the abort: the reply crosses the release and is dropped here.
		peer.send({ kind: "result", call: ids.get("A1")!, value: jsonPart(1) });
		await transported();
		expect(wire(peer, texts)).toEqual(["call:A1", "call:B1", "call:A2", "abort:A2", "abort:A1", "call:B2"]);
		peer.send({ kind: "result", call: ids.get("B1")!, value: jsonPart(2) });
		await transported();
		b.release();
		await Promise.all(tracked);
		await transported();
		expect(wire(peer, texts).slice(6)).toEqual(["release"]);
		// Each call settled once: the released one's with `released`, B2 by the last release.
		expect(settled.sort()).toEqual(["A1:released", "A2:released", "B1:ok", "B2:released"]);
	});
});
