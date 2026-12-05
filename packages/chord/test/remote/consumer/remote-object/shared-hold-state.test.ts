// References sharing one wire hold: sharing, state changes, too_large/part retry, seen members and accepted differences.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../../src/context/index.ts";
import { remote, str } from "../../../../src/contracts/index.ts";
import { ChordError, PluginError } from "../../../../src/data/index.ts";
import type { Reference } from "../../../../src/host/index.ts";
import { jsonPart, wireError } from "../../../../src/link/internal.ts";
import { Server } from "../../../support/hosts.ts";
import {
	bindHold,
	bindNext,
	EDITOR,
	grantOf,
	linked,
	Notes,
	partValue,
	type RawPeer,
	rawParent,
	rawProvider,
	serveNotes,
	statesOf,
	transported,
	wireNames,
} from "../../../support/links.ts";
import { changesOf, delivered, framesOf, rejection, valuesOf } from "../../../support/observation.ts";
import { waitLive } from "../../../support/test-contracts.ts";
import { bindPanel, opened, Panel, setX, taken, WIDE } from "./remote-object-test-support.ts";

describe('references sharing one wire hold (decision "References share one wire hold")', () => {
	describe("sharing", () => {
		it("two holds of one remote object: one hold, one snapshot; the second is live at once; a commit reaches both", async () => {
			const { client, peer } = await rawProvider();
			const first = client.hold(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer, [{ text: "a" }]);
			await waitLive(first);
			const second = client.hold(Notes, { session: "S1" }, context);
			expect(second.state.value).toEqual({ kind: "live" });
			expect(second.count.value).toBe(1);
			expect(taken(peer, "hold")).toBe(0);
			const frames = [framesOf(await first.count.watch(context)), framesOf(await second.count.watch(context))];
			peer.send({
				kind: "state",
				holds: [
					{
						hold,
						members: [{ member: EDITOR.state.count!, ops: jsonPart([["r", 2]]) }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			await delivered();
			expect(frames).toEqual([[[2, [["r", 2]]]], [[2, [["r", 2]]]]]);
			// Accepted difference 6: shared values are identical.
			expect(first.notes.value).toBe(second.notes.value);
		});

		it("joins show the object's state: loading, failed transient (retryAt), live; failed waiting over the link and broken hold anew", async () => {
			const { client, peer } = await rawProvider();
			const first = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			expect(client.hold(Notes, { session: "S1" }, context).state.value).toEqual({ kind: "loading" });
			const error = wireError(new PluginError("down", "down"));
			peer.send({ kind: "failed", hold, cause: { kind: "transient", error }, retryIn: 60_000 });
			await delivered();
			const transient = client.hold(Notes, { session: "S1" }, context);
			expect(transient.state.value).toMatchObject({ kind: "failed", cause: { kind: "transient" } });
			expect((transient.state.value as { retryAt?: number }).retryAt).toBeGreaterThan(Date.now());
			peer.send({ kind: "loading", hold });
			bindHold(peer, hold);
			await delivered();
			expect(client.hold(Notes, { session: "S1" }, context).state.value).toEqual({ kind: "live" });
			expect(taken(peer, "hold")).toBe(0);
			// A refusal over the link: a new reference is a new request (a relay's failed route resolves again for it).
			peer.send({ kind: "failed", hold, cause: { kind: "waiting", error } });
			await delivered();
			client.hold(Notes, { session: "S1" }, context);
			expect((await peer.next("hold")).hold).toBe(1);
			// A broken object leaves the table for good.
			peer.send({ kind: "failed", hold: 1, cause: { kind: "broken", error } });
			peer.send({ kind: "failed", hold, cause: { kind: "broken", error } });
			await delivered();
			client.hold(Notes, { session: "S1" }, context);
			expect((await peer.next("hold")).hold).toBe(2);
			expect(first.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		});

		it("releasing one sends nothing and the other keeps receiving; the last sends one release; a reference after it holds anew, also in the same turn", async () => {
			const { client, peer } = await rawProvider();
			const first = client.hold(Notes, { session: "S1" }, context);
			const second = client.hold(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer);
			await waitLive(second);
			first.release();
			await delivered();
			expect(taken(peer, "release")).toBe(0);
			peer.send({
				kind: "state",
				holds: [
					{
						hold,
						members: [{ member: EDITOR.state.count!, ops: jsonPart([["r", 5]]) }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			await delivered();
			expect(second.count.value).toBe(5);
			second.release();
			const third = client.hold(Notes, { session: "S1" }, context);
			await delivered();
			expect(peer.kinds().filter((kind) => kind === "release" || kind === "hold")).toEqual(["release", "hold"]);
			expect(third.state.value).toEqual({ kind: "loading" });
		});

		it("a getter timing out or aborted, before and after the object's first binding, releases only its own binding", async () => {
			const { client, peer } = await rawProvider();
			const kept = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			const late = client.get(Notes, { session: "S1" }, context, { readyTimeout: 20 });
			const cancel = withCancel(context);
			const aborted = client.get(Notes, { session: "S1" }, cancel.context);
			cancel.cancel(new Error("gone"));
			expect(await rejection(aborted)).toMatchObject({ message: "gone" });
			expect(await rejection(late)).toMatchObject({ code: "unavailable" });
			bindHold(peer, hold);
			await waitLive(kept);
			// After the first binding: a getter of a failed object times out.
			const error = wireError(new PluginError("down", "down"));
			peer.send({ kind: "failed", hold, cause: { kind: "transient", error }, retryIn: 60_000 });
			await delivered();
			const again = client.get(Notes, { session: "S1" }, context, { readyTimeout: 20 });
			await rejection(again);
			await delivered();
			expect(taken(peer, "release")).toBe(0);
			expect(kept.state.value).toMatchObject({ kind: "failed" });
		});

		it("calls through two references are both answered; calls parked per reference go in order once live", async () => {
			const { client, peer } = await rawProvider();
			const first = client.hold(Notes, { session: "S1" }, context) as unknown as Reference<typeof Notes>;
			const second = client.hold(Notes, { session: "S1" }, context) as unknown as Reference<typeof Notes>;
			const parked = [first.add!({ text: "a" }, context), second.add!({ text: "b" }, context)];
			const hold = await bindNext(peer);
			const calls = [await peer.next("call"), await peer.next("call")];
			expect(calls.map(({ hold: held, args }) => [held, partValue(args!)])).toEqual([
				[hold, { text: "a" }],
				[hold, { text: "b" }],
			]);
			for (const [index, { call }] of calls.entries())
				peer.send({ kind: "result", call, value: jsonPart(index + 1) });
			expect(await Promise.all(parked)).toEqual([1, 2]);
		});
	});

	describe("state changes", () => {
		it("a rebind with another grant moves every binding in one batch; a member no longer granted fails for all", async () => {
			const { client, peer } = await rawProvider();
			const first = client.hold(Panel, {}, context);
			const second = client.hold(Panel, {}, context);
			const { hold } = await peer.next("hold");
			bindPanel(peer, hold, "wide", { x: 1, y: 2 });
			await waitLive(second);
			const y = second.y!;
			const calls = [changesOf(await first.y!.watch(context)), changesOf(await y.watch(context))];
			peer.send({ kind: "loading", hold });
			bindPanel(peer, hold, "narrow", { x: 3 });
			await delivered();
			expect([grantOf(first), grantOf(second), first.y, second.y]).toEqual([[], [], undefined, undefined]);
			expect(calls.map((each) => each.map(({ kind }) => kind))).toEqual([["failed"], ["failed"]]);
			expect(() => y.value).toThrow('app.panel has not granted "y"');
		});

		it("gone and the host's close end every binding exactly once (watches, subscriptions and calls too); a later reference holds anew", async () => {
			const { client, peer } = await rawProvider();
			const first = client.hold(Notes, { session: "S1" }, context) as unknown as Reference<typeof Notes>;
			const second = client.hold(Notes, { session: "S1" }, context) as unknown as Reference<typeof Notes>;
			const hold = await bindNext(peer);
			await waitLive(second);
			const watches = [await first.count.watch(context), await second.count.watch(context)];
			const call = rejection(second.add!({ text: "a" }, context));
			await peer.next("call");
			const error = {
				kind: "chord",
				error: { code: "released", reason: "ended", message: "app.notes(S1): ended" },
			} as const;
			peer.send({ kind: "gone", hold, error });
			await delivered();
			expect([first.state.value.kind, second.state.value.kind]).toEqual(["ended", "ended"]);
			expect(await Promise.all(watches.map((watch) => watch.closed))).toEqual([
				{ kind: "ended" },
				{ kind: "ended" },
			]);
			expect(await call).toMatchObject({ code: "released", reason: "ended" });
			client.hold(Notes, { session: "S1" }, context);
			expect((await peer.next("hold")).hold).toBe(1);
			const third = client.hold(Notes, { session: "S2" }, context);
			const fourth = client.hold(Notes, { session: "S2" }, context);
			const waits = [third.count.watch(context), rejection(fourth.count.watch(context))];
			await client.close(context);
			expect([third.state.value.kind, fourth.state.value.kind]).toEqual(["ended", "ended"]);
			expect(await rejection(waits[0]!)).toMatchObject({ code: "released" });
			expect(await waits[1]).toMatchObject({ code: "released" });
		});

		it("a link drop: one re-hold, every binding live again", async () => {
			const { client, peer } = await rawProvider();
			const first = client.hold(Notes, { session: "S1" }, context);
			const second = client.hold(Notes, { session: "S1" }, context);
			await bindNext(peer);
			await waitLive(second);
			peer.close();
			await transported();
			expect([first.state.value.kind, second.state.value.kind]).toEqual(["loading", "loading"]);
			const next = await rawParent(client);
			await bindNext(next, [{ text: "b" }]);
			await waitLive(first);
			await waitLive(second);
			expect(taken(next, "hold")).toBe(0);
			expect(second.count.value).toBe(1);
		});

		it("failure and loading fan out to every binding: watch callbacks in batch order; a last release while the first binding is pending", async () => {
			const { client, peer } = await rawProvider();
			const first = client.hold(Notes, { session: "S1" }, context);
			const second = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			first.release();
			second.release();
			await delivered();
			expect(taken(peer, "release")).toBe(1);
			const third = client.hold(Notes, { session: "S1" }, context);
			const fourth = client.hold(Notes, { session: "S1" }, context);
			const next = await bindNext(peer);
			expect(next).toBe(hold + 1);
			await waitLive(fourth);
			const order: string[] = [];
			for (const [name, ref] of [
				["third", third],
				["fourth", fourth],
			] as const) {
				(await ref.state.watch(context)).start(async (call) => {
					if (call.kind === "value") order.push(`${name} ${call.value.kind}`);
				});
			}
			const error = wireError(new PluginError("down", "down"));
			peer.send({ kind: "failed", hold: next, cause: { kind: "transient", error }, retryIn: 60_000 });
			await delivered();
			peer.send({ kind: "loading", hold: next });
			await delivered();
			expect(order).toEqual(["third failed", "fourth failed", "third loading", "fourth loading"]);
		});

		it("a broken object that recovers stays out of the table; ending it leaves the newer entry alone", async () => {
			const { client, peer } = await rawProvider();
			const a = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			const error = wireError(new PluginError("down", "down"));
			peer.send({ kind: "failed", hold, cause: { kind: "broken", error } });
			await delivered();
			const c = client.hold(Notes, { session: "S1" }, context);
			const { hold: newer } = await peer.next("hold");
			a.retry();
			await peer.next("retry");
			peer.send({ kind: "loading", hold });
			bindHold(peer, hold);
			bindHold(peer, newer);
			await delivered();
			expect([a.state.value.kind, c.state.value.kind]).toEqual(["live", "live"]);
			a.release();
			await delivered();
			expect((await peer.next("release")).hold).toBe(hold);
			// D joins C's object: the recovered one never came back, and its end took nothing of C's.
			const d = client.hold(Notes, { session: "S1" }, context);
			expect([d.state.value.kind, taken(peer, "hold")]).toEqual(["live", 0]);
		});

		it("a refused hold's retry restarts it for every reference sharing it (accepted difference 8)", async () => {
			const { client, peer } = await rawProvider();
			const first = client.hold(Notes, { session: "S1" }, context);
			const second = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			const error = wireError(new ChordError({ code: "unavailable", message: "not served" }));
			peer.send({ kind: "failed", hold, cause: { kind: "waiting", error } });
			await delivered();
			const states = [statesOf(await first.state.watch(context)), statesOf(await second.state.watch(context))];
			first.retry();
			expect(await peer.next("retry")).toMatchObject({ hold });
			peer.send({ kind: "loading", hold });
			peer.send({ kind: "failed", hold, cause: { kind: "waiting", error } });
			await delivered();
			expect(states).toEqual([
				["loading", "failed: not served"],
				["loading", "failed: not served"],
			]);
		});
	});

	describe("too_large/part and the retry alone", () => {
		/** A remote type whose `hostAddress` throws while `throws.now` is set. */
		const throws = { now: false };
		const Placed = remote("app.placed", {
			version: 1,
			params: {},
			hostAddress: () => {
				if (throws.now) throw new Error("no address");
				return Server();
			},
			state: { text: str() },
			methods: {},
		});
		const PLACED = wireNames(Placed);

		/** Binds `hold` of `Placed` with `text`. */
		const bindText = (peer: RawPeer, hold: number, text: string): void => {
			const members = [{ member: PLACED.state.text!, value: jsonPart(text) }];
			peer.send({ kind: "bound", holds: [{ hold, granted: PLACED.granted, members, failed: [] }] });
		};

		it("fails every binding broken; a new reference holds anew; a retry moves only its binding, keeping its last value", async () => {
			throws.now = false;
			const { client, peer } = await rawProvider({ limits: { part: 64 } });
			const a1 = client.hold(Placed, {}, context) as unknown as Reference<typeof Placed>;
			const a2 = client.hold(Placed, {}, context) as unknown as Reference<typeof Placed>;
			const { hold } = await peer.next("hold");
			bindText(peer, hold, "short");
			await waitLive(a2);
			const watch = changesOf(await a1.text.watch(context));
			// A state part past the link's limit: the shared object fails, every binding with it.
			peer.send({
				kind: "state",
				holds: [
					{
						hold,
						members: [{ member: PLACED.state.text!, ops: jsonPart([["r", "x".repeat(100)]]) }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			await delivered();
			expect(await peer.next("release")).toMatchObject({ hold });
			expect([a1.state.value, a2.state.value]).toMatchObject([
				{ kind: "failed", cause: { kind: "broken", error: { code: "too_large" } } },
				{ kind: "failed", cause: { kind: "broken", error: { code: "too_large" } } },
			]);
			// C makes a new hold, owning the new entry.
			const c = client.hold(Placed, {}, context);
			const held = await peer.next("hold");
			// A1 alone moves to a private hold, its watch and last value its own.
			a1.retry();
			const retried = await peer.next("hold");
			expect(retried.hold).not.toBe(held.hold);
			expect([a1.state.value.kind, a2.state.value.kind, a1.text.value]).toEqual(["loading", "failed", "short"]);
			bindText(peer, retried.hold, "again");
			await waitLive(a1);
			await delivered();
			expect(valuesOf(watch)).toEqual([{ failed: expect.stringContaining("over the wire limit") }, "again"]);
			// D joins C's entry, not A1's private object.
			bindText(peer, held.hold, "c");
			await waitLive(c);
			const d = client.hold(Placed, {}, context) as unknown as Reference<typeof Placed>;
			expect([d.state.value.kind, d.text.value, taken(peer, "hold")]).toEqual(["live", "c", 0]);
			// The old object's last binding leaves: nothing more is sent for it.
			a2.release();
			c.release();
			await delivered();
			expect(taken(peer, "release")).toBe(0);
			d.release();
			a1.release();
			await delivered();
			expect(
				peer.received
					.filter((m) => m.kind === "release")
					.map((m) => (m as { hold: number }).hold)
					.sort(),
			).toEqual([held.hold, retried.hold].sort());
		});

		it("a retry whose placement throws fails only that binding; the old object's last binding retrying ends it", async () => {
			const { client, peer } = await rawProvider({ limits: { part: 64 } });
			throws.now = false;
			const a1 = client.hold(Placed, {}, context);
			const a2 = client.hold(Placed, {}, context);
			const { hold } = await peer.next("hold");
			bindText(peer, hold, "x".repeat(100));
			await delivered();
			await peer.next("release");
			throws.now = true;
			a1.retry();
			expect(a1.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "broken", error: { message: expect.stringContaining("no address") } },
			});
			expect(a2.state.value).toMatchObject({ kind: "failed", cause: { error: { code: "too_large" } } });
			throws.now = false;
			// A2, the old object's last binding, retries: the old object ends, A2 holds on its own.
			a2.retry();
			const { hold: again } = await peer.next("hold");
			bindText(peer, again, "ok");
			await waitLive(a2);
			a1.retry();
			expect((await peer.next("hold")).hold).toBe(again + 1);
			throws.now = false;
		});
	});

	describe("seen members", () => {
		it("a join to a live object with a failed member: its watch rejects with the error, no last value, until a value arrives", async () => {
			const { client, peer } = await rawProvider();
			const a = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
			const { hold } = await peer.next("hold");
			bindPanel(peer, hold, "wide", { x: 7, y: 1 });
			await waitLive(a);
			setX(peer, hold, undefined);
			await delivered();
			const b = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
			expect([await opened(a.x), await opened(b.x)]).toEqual([{ opened: 7 }, { rejected: "x threw" }]);
			setX(peer, hold, 8);
			await delivered();
			expect(await opened(b.x)).toEqual({ opened: 8 });
		});

		it("a member not granted at the join: likewise, also across grants (missing, present, missing)", async () => {
			const { client, peer } = await rawProvider();
			const a = client.hold(Panel, {}, context);
			const { hold } = await peer.next("hold");
			bindPanel(peer, hold, "wide", { x: 1, y: 2 });
			await waitLive(a);
			// Taken while granted: a reference that was live has a grantable member only while granted.
			const ay = a.y!;
			peer.send({ kind: "loading", hold });
			bindPanel(peer, hold, "narrow", { x: 3 });
			await delivered();
			const b = client.hold(Panel, {}, context);
			expect((await opened(ay)).opened).toBe(2);
			expect([a.y, b.y]).toEqual([undefined, undefined]);
			peer.send({ kind: "loading", hold });
			bindPanel(peer, hold, "wide", { x: 4, y: 5 });
			await delivered();
			const by = b.y!;
			peer.send({ kind: "loading", hold });
			bindPanel(peer, hold, "narrow", { x: 6 });
			await delivered();
			// Seen while present: its own last value now.
			expect((await opened(by)).opened).toBe(5);
		});

		it("a join while loading sees nothing of before: the reconnect's snapshot with x failed rejects its watch; the old one starts at 7", async () => {
			const { client, peer } = await rawProvider();
			const a = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
			bindPanel(peer, (await peer.next("hold")).hold, "wide", { x: 7, y: 1 });
			await waitLive(a);
			expect(a.x.value).toBe(7);
			peer.close();
			await transported();
			const b = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
			const next = await rawParent(client);
			bindPanel(next, (await next.next("hold")).hold, "wide", { y: 2 });
			await waitLive(b);
			expect([await opened(a.x), await opened(b.x)]).toEqual([{ opened: 7 }, { rejected: "member threw" }]);
		});

		it("failed, then good, then failed again before the joiner's first read: the joiner keeps that value as its own", async () => {
			const { client, peer } = await rawProvider();
			const a = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
			const { hold } = await peer.next("hold");
			bindPanel(peer, hold, "wide", { x: 7, y: 1 });
			await waitLive(a);
			setX(peer, hold, undefined);
			await delivered();
			const b = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
			setX(peer, hold, 9);
			setX(peer, hold, undefined);
			await delivered();
			expect(await opened(b.x)).toEqual({ opened: 9 });
		});

		it("unseen members and own last values survive the retry alone after too_large/part", async () => {
			const { client, peer } = await rawProvider({ limits: { part: 64 } });
			const a = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
			const { hold } = await peer.next("hold");
			bindPanel(peer, hold, "wide", { x: 7, y: 1 });
			await waitLive(a);
			setX(peer, hold, undefined);
			await delivered();
			const b = client.hold(Panel, {}, context) as unknown as Reference<typeof Panel>;
			expect((await opened(b.y!)).opened).toBe(1);
			const y = WIDE.state.y!;
			peer.send({
				kind: "state",
				holds: [
					{
						hold,
						members: [{ member: y, ops: jsonPart([["r", "y".repeat(100)]]) }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			await delivered();
			await peer.next("release");
			b.retry();
			const { hold: own } = await peer.next("hold");
			bindPanel(peer, own, "wide", { y: 2 });
			await waitLive(b);
			// x: still unseen (failed at the join, no value since); y: its own.
			expect(await opened(b.x)).toEqual({ rejected: "member threw" });
			setX(peer, own, 3);
			setX(peer, own, undefined);
			await delivered();
			expect(await opened(b.x)).toEqual({ opened: 3 });
		});
	});

	describe("the accepted differences", () => {
		it("presence and activity at the provider: one entry and count per hold; a non-final release changes neither", async () => {
			const { server, client } = await linked((h) => void serveNotes(h));
			const listed = (): number => (server.references(Notes).value as unknown[]).length;
			const a = await client.get(Notes, { session: "S1" }, context);
			const b = await client.get(Notes, { session: "S1" }, context);
			const other = await client.get(Notes, { session: "S2" }, context);
			await transported();
			expect([listed(), server.activity.value.references]).toEqual([2, 2]);
			a.release();
			await transported();
			expect([listed(), server.activity.value.references]).toEqual([2, 2]);
			b.release();
			other.release();
			await transported();
			expect([listed(), server.activity.value.references]).toEqual([0, 0]);
		});

		it("a commit in transit: a joiner first reads the replica, then gets the commit", async () => {
			const { client, peer } = await rawProvider();
			const a = client.hold(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer, [{ text: "a" }]);
			await waitLive(a);
			peer.send({
				kind: "state",
				holds: [
					{
						hold,
						members: [{ member: EDITOR.state.count!, ops: jsonPart([["r", 2]]) }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			const b = client.hold(Notes, { session: "S1" }, context);
			expect(b.count.value).toBe(1);
			await delivered();
			expect(b.count.value).toBe(2);
		});

		it("part limits apply to received parts: a value grown past the limit by deltas does not fail a joiner; an oversized call result fails only its call", async () => {
			const { client, peer } = await rawProvider({ limits: { part: 64 } });
			const a = client.hold(Notes, { session: "S1" }, context) as unknown as Reference<typeof Notes>;
			const hold = await bindNext(peer);
			await waitLive(a);
			for (let n = 0; n < 6; n++) {
				const ops = jsonPart([["p", [], n, 0, [{ text: "0123456789" }]]]);
				peer.send({
					kind: "state",
					holds: [{ hold, members: [{ member: EDITOR.state.notes!, ops }], failed: [], retired: [], fresh: [] }],
				});
			}
			await delivered();
			expect(JSON.stringify(a.notes.value).length).toBeGreaterThan(64);
			const b = client.hold(Notes, { session: "S1" }, context) as unknown as Reference<typeof Notes>;
			expect(b.state.value).toEqual({ kind: "live" });
			const calling = rejection(b.add!({ text: "x" }, context));
			const { call } = await peer.next("call");
			peer.send({ kind: "result", call, value: jsonPart("y".repeat(100)) });
			expect(await calling).toMatchObject({ code: "too_large" });
			expect([a.state.value.kind, b.state.value.kind]).toEqual(["live", "live"]);
		});

		it("watch callbacks of one shared commit run in subscription order, not hold order (accepted difference 9)", async () => {
			const { client, peer } = await rawProvider();
			const a = client.hold(Notes, { session: "S1" }, context);
			const b = client.hold(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer);
			await waitLive(b);
			const order: string[] = [];
			// B subscribes first, though A holds first.
			(await b.count.watch(context)).start(async () => void order.push("b"));
			(await a.count.watch(context)).start(async () => void order.push("a"));
			peer.send({
				kind: "state",
				holds: [
					{
						hold,
						members: [{ member: EDITOR.state.count!, ops: jsonPart([["r", 4]]) }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			await delivered();
			expect(order).toEqual(["b", "a"]);
		});

		it("a joining getter makes no hold and no window turn: it resolves with the replica at once", async () => {
			const { client, peer } = await rawProvider();
			const a = await (async () => {
				const getting = client.get(Notes, { session: "S1" }, context);
				await bindNext(peer, [{ text: "a" }]);
				return getting;
			})();
			const b = await client.get(Notes, { session: "S1" }, context);
			expect([b.count.value, taken(peer, "hold")]).toEqual([1, 0]);
			expect(a.notes.value).toBe(b.notes.value);
		});
	});
});
