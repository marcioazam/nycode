// Events at the provider (decision "Events: fire-and-forget members").

import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { type EventSource, event, local, remote } from "../../../../src/contracts/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { allow, type Self } from "../../../../src/host/index.ts";
import { ChordObject } from "../../../../src/host/object/object.ts";
import type { Message } from "../../../../src/link/internal.ts";
import { ProviderSide } from "../../../../src/remote/provider/provider.ts";
import { constant } from "../../../../src/state/index.ts";
import { failLive, Server } from "../../../support/hosts.ts";
import { forEachCodec, partValue, type RawPeer, rawLinked, transported } from "../../../support/links.ts";
import { expectCollected, instancesOf, metered } from "../../../support/observation.ts";
import { MATCH_PLAYER, Match, type MatchProbe, MatchV2, Sample, serveMatch } from "../../../support/test-contracts.ts";
import { hold } from "./provider-test-support.ts";

/** Every object of this file, weakly: a live failure is handed to its attempt's object. */
const objects = instancesOf(ChordObject, "attempt");

/** A host-lifetime event source, and a remote view re-exposing it. */
const TickSource = local("app.tick-source", { version: 1, params: {}, members: { ticks: event(Sample) } });

const TickView = remote("app.tick-view", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	events: { ticks: Sample },
});

/** Every provider side sending events in this file, weakly. */
const sides = instancesOf(ProviderSide, "sendEvents");

/** The event members' wire indexes of `Match`'s player grant (sorted). */
const EVENTS = { ball: 0, paddle: 1 } as const;

/** A server serving `Match` and a raw consumer, with the server's options. */
async function matchServer(options: Parameters<typeof rawLinked>[1] = {}) {
	const probe: MatchProbe = { paddles: [], scores: [], selves: [] };
	const linked = await rawLinked((h) => serveMatch(h, probe), options);
	return { ...linked, probe };
}

/** The `event` messages a raw peer received (taken), each entry with its value parsed. */
function takeEvents(
	peer: RawPeer,
): { origin?: number; events: { hold: number; member: number; at: number; y: unknown }[] }[] {
	const taken: Extract<Message, { kind: "event" }>[] = [];
	for (let index = 0; index < peer.received.length; ) {
		const message = peer.received[index]!;
		if (message.kind === "event")
			taken.push(peer.received.splice(index, 1)[0] as Extract<Message, { kind: "event" }>);
		else index++;
	}
	return taken.map(({ origin, events }) => ({
		...(origin === undefined ? {} : { origin }),
		events: events.map(({ hold, member, at, value }) => ({ hold, member, at, y: (partValue(value) as Sample).y })),
	}));
}

/** The kinds of the messages a raw peer received after its hello, without acks of its own. */
function kindsAfterHello(peer: RawPeer): string[] {
	return peer.kinds().filter((kind) => kind !== "hello");
}

forEachCodec(() => {
	describe('events at the provider (decision "Events: fire-and-forget members")', () => {
		it("send a turn's events as one event message per link and origin, after the state published before the flush", async () => {
			const { peer, probe } = await matchServer();
			hold(peer, 0, Match, { id: 1 });
			hold(peer, 1, Match, { id: 1 });
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([0, 1]);
			peer.received.splice(0);
			const [paddle] = probe.paddles;
			const before = Date.now();
			paddle!.emit({ y: 1 });
			probe.scores[0]!.set(1);
			paddle!.emit({ y: 2 });
			await transported();
			expect(kindsAfterHello(peer)).toEqual(["state", "event"]);
			const [message] = takeEvents(peer);
			expect(message!.events.map(({ hold, member, y }) => [hold, member, y])).toEqual([
				[0, EVENTS.paddle, 1],
				[1, EVENTS.paddle, 1],
				[0, EVENTS.paddle, 2],
				[1, EVENTS.paddle, 2],
			]);
			for (const { at } of message!.events) expect(at).toBeGreaterThanOrEqual(before);
		});

		it("send one message per origin, each with its origin", async () => {
			const { peer, probe } = await matchServer({ role: "parent" });
			hold(peer, 0, Match, { id: 1 });
			hold(peer, 0, Match, { id: 1 }, {}, 3);
			await peer.next("bound");
			await peer.next("bound");
			probe.paddles[0]!.emit({ y: 1 });
			await transported();
			expect(takeEvents(peer).map(({ origin, events }) => [origin, events.length])).toEqual([
				[undefined, 1],
				[3, 1],
			]);
		});

		it("send nothing to a binding before its bound: a first bound past the full window gets the events after it", async () => {
			const { peer, probe } = await matchServer({ ack: false, child: { kind: "owner" } });
			hold(peer, 0, Match, { id: 1 });
			await peer.next("bound");
			// The window's two slots: the bound and a state, unacknowledged; a new hold's bound is an answer, past it.
			probe.scores[0]!.set(1);
			await peer.next("state");
			hold(peer, 1, Match, { id: 1 });
			probe.paddles[0]!.emit({ y: 1 });
			await transported();
			// The emit came before hold 1's bound (sent at the end of the turn it bound in): hold 0 only.
			expect(takeEvents(peer).map(({ events }) => events.map(({ hold }) => hold))).toEqual([[0]]);
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([1]);
			probe.paddles[0]!.emit({ y: 2 });
			await transported();
			expect(takeEvents(peer).map(({ events }) => events.map(({ hold }) => hold))).toEqual([[0, 1]]);
		});

		it("send nothing for an emit its object fails after in the same turn: no event to a binding not shown live", async () => {
			const { peer, probe } = await matchServer();
			hold(peer, 0, Match, { id: 1 });
			await peer.next("bound");
			probe.paddles[0]!.emit({ y: 1 });
			failLive(objects, probe.selves[0]!, new ChordError({ code: "unavailable", message: "boom" }));
			await peer.next("failed");
			await transported();
			expect(takeEvents(peer)).toEqual([]);
		});

		it("send nothing re-exposed: an emit its source fails after in the same turn reaches no hold of the view", async () => {
			const sources: { source: EventSource<Sample>; self: Self }[] = [];
			const { peer } = await rawLinked((h) => {
				h.serve(TickSource, (_, self) => {
					const ticks = self.events<Sample>();
					sources.push({ source: ticks, self });
					return { ticks };
				});
				h.serve(TickView, (_, _principal, self) => ({ ticks: self.get(TickSource, {}).ticks }));
			});
			hold(peer, 0, TickView, {});
			await peer.next("bound");
			const [{ source, self }] = sources as [{ source: EventSource<Sample>; self: Self }];
			source.emit({ y: 1 });
			await transported();
			expect(takeEvents(peer).map(({ events }) => events.map(({ y }) => y))).toEqual([[1]]);
			source.emit({ y: 2 });
			failLive(objects, self, new ChordError({ code: "unavailable", message: "boom" }));
			await transported();
			expect(takeEvents(peer)).toEqual([]);
		});

		it("keep state and event credits apart: events flow while the state window is full, and the reverse", async () => {
			const { peer, probe } = await matchServer({ ack: false, eventWindow: 1 });
			hold(peer, 0, Match, { id: 1 });
			await peer.next("bound");
			probe.scores[0]!.set(1);
			await peer.next("state");
			probe.scores[0]!.set(2);
			// State waits for a slot; an event goes.
			probe.paddles[0]!.emit({ y: 1 });
			await transported();
			expect(takeEvents(peer)).toHaveLength(1);
			expect(kindsAfterHello(peer).filter((kind) => kind === "state")).toEqual([]);
			// The event window is full now; state acks open the state window only.
			peer.ack();
			peer.ack();
			await transported();
			expect(kindsAfterHello(peer).filter((kind) => kind === "state")).toEqual(["state"]);
			probe.paddles[0]!.emit({ y: 2 });
			await transported();
			expect(takeEvents(peer)).toEqual([]);
			// An event ack frees the event window, not a state slot.
			peer.send({ kind: "ack", events: 1 });
			await transported();
			probe.paddles[0]!.emit({ y: 3 });
			await transported();
			expect(takeEvents(peer).map(({ events }) => events.map(({ y }) => y))).toEqual([[3]]);
		});

		it("drop a flush's events while the event window is full, counted, and send again once acknowledged", async () => {
			const telemetry = new InMemoryTelemetryContext();
			const { peer, probe } = await matchServer({ eventWindow: 2, telemetry });
			hold(peer, 0, Match, { id: 1 });
			await peer.next("bound");
			const counts = (): Record<string, number> => {
				const result: Record<string, number> = {};
				for (const { name, value, attributes } of telemetry.getMetrics()) {
					const key = attributes?.reason === undefined ? name : `${name}.${String(attributes.reason)}`;
					result[key] = (result[key] ?? 0) + value;
				}
				return result;
			};
			for (const y of [1, 2, 3]) {
				probe.paddles[0]!.emit({ y });
				probe.paddles[0]!.emit({ y: y * 10 });
				await transported();
			}
			expect(takeEvents(peer).map(({ events }) => events.map(({ y }) => y))).toEqual([
				[1, 10],
				[2, 20],
			]);
			// The dropped round encoded nothing: the window is decided before a value is encoded.
			expect(counts()).toMatchObject({
				"chord.events.emitted": 6,
				"chord.events.sent": 4,
				"chord.events.dropped.window": 2,
				"chord.events.encodes": 4,
			});
			peer.send({ kind: "ack", events: 2 });
			await transported();
			probe.paddles[0]!.emit({ y: 4 });
			await transported();
			expect(takeEvents(peer).map(({ events }) => events.map(({ y }) => y))).toEqual([[4]]);
		});

		it("encode each value once per representation: 1 and 10 holders, one more for a mapped version; never walked or copied", async () => {
			const { telemetry, counts } = await metered();
			const paddles: EventSource<{ y: number; t: number }>[] = [];
			const { peer } = await rawLinked(
				(h) =>
					h.serve(
						MatchV2,
						(_, _principal, _admitted, self) => {
							const paddle = self.events<{ y: number; t: number }>();
							paddles.push(paddle);
							const score = constant(0);
							return { score, paddle: () => paddle, ball: () => self.events(), bump: async () => null };
						},
						{
							accepts: { 1: { events: { paddle: ({ y }) => ({ y }) } } },
							admit: () => constant(allow({ granted: MATCH_PLAYER })),
						},
					),
				{ telemetry },
			);
			const encodes = async (y: number): Promise<number> => {
				const before = counts()["chord.events.encodes"] ?? 0;
				paddles[0]!.emit({ y, t: 0 });
				await transported();
				return (counts()["chord.events.encodes"] ?? 0) - before;
			};
			hold(peer, 0, MatchV2, { id: 1 });
			await peer.next("bound");
			expect(await encodes(1)).toBe(1);
			// Bindings waiting for a slot go out together: the holds' entries, not their messages, are counted.
			const bound = (): number =>
				peer.received.flatMap((message) => (message.kind === "bound" ? message.holds : [])).length;
			for (let id = 1; id < 10; id++) hold(peer, id, MatchV2, { id: 1 });
			await transported();
			expect(bound()).toBe(9);
			expect(await encodes(2)).toBe(1);
			// An older consumer: its mapped values are a representation of their own, encoded once for all its holds.
			hold(peer, 10, Match, { id: 1 });
			hold(peer, 11, Match, { id: 1 });
			await transported();
			expect(bound()).toBe(11);
			takeEvents(peer);
			expect(await encodes(3)).toBe(2);
			const [message] = takeEvents(peer);
			expect(message!.events.filter(({ hold }) => hold >= 10).map(({ y }) => y)).toEqual([3, 3]);
		});

		it("retire a provider side's record only once its event tickets drained (GC)", async () => {
			const { peer, probe } = await matchServer();
			const made = sides.length;
			hold(peer, 0, Match, { id: 1 });
			hold(peer, 1, Match, { id: 1 });
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([0, 1]);
			probe.paddles[0]!.emit({ y: 1 });
			await transported();
			expect(takeEvents(peer)).toHaveLength(1);
			// The test keeps no attempt (its source): an ended attempt kept by a test keeps its object's past.
			probe.paddles.length = 0;
			probe.scores.length = 0;
			probe.selves.length = 0;
			peer.send({ kind: "release", hold: 0 });
			peer.send({ kind: "release", hold: 1 });
			await transported();
			// Nothing held, its event message unacknowledged: the side stays until its ack.
			expect(sides.slice(made).some((side) => side.deref() !== undefined)).toBe(true);
			const kept = sides.slice(made);
			peer.send({ kind: "ack", events: 1 });
			await transported();
			await expectCollected(...kept);
			expect(peer.closed).toBe(false);
		});
	});
});
