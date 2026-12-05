// A route's admission after a denial: the fence that drops what was in transit for the released hold until the pong,
// and a readmission as a rebinding (decision "Answers go past the window"); split from `route-admission.test.ts`
// for the 800-line limit.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import type { Host } from "../../../src/host/index.ts";
import { memoryLinkPair } from "../../../src/link/index.ts";
import { jsonPart, type Message } from "../../../src/link/internal.ts";
import { HostLink } from "../../../src/remote/host-link.ts";
import type { TestPrincipal } from "../../support/hosts.ts";
import { EDITOR, RawPeer, rawWorkers, testCodec, transported } from "../../support/links.ts";
import { expectCollected, instancesOf } from "../../support/observation.ts";
import { bound, gated, type Held, holdPlaced, rawTab, state } from "./route-admission-fixtures.ts";

/** Every link a host of this file opened, weakly. */
const links = instancesOf(HostLink, "opened");

/** The kinds of the messages `peer` received since `from`, without `hello`. */
function since(peer: RawPeer, from: number): string[] {
	return peer.kinds().slice(from);
}

describe("the fence after a denial", () => {
	/**
	 * A server routing to a raw worker, an owner's raw tab and a guest's, each holding S1 as its hold 0, both bound
	 * (count 0); the worker's holds by tab.
	 */
	async function fenced() {
		const raw: RawPeer[] = [];
		const relay = await gated({ resolve: rawWorkers(raw) });
		await relay.set("yes");
		await relay.set("yes", "guest");
		const owner = rawTab(relay.server, { kind: "owner" });
		const guest = rawTab(relay.server, { kind: "guest", session: "S1" });
		holdPlaced(owner, 0);
		await transported();
		holdPlaced(guest, 0);
		await transported();
		const worker = raw[0]!;
		const [mine, theirs] = worker.received.filter((message) => message.kind === "hold") as Held[];
		worker.send(bound(mine!, 0));
		worker.send(bound(theirs!, 0));
		await transported();
		expect([owner.kinds(), guest.kinds()]).toEqual([
			["hello", "bound"],
			["hello", "bound"],
		]);
		return { ...relay, raw, worker, owner, guest, mine: mine!, theirs: theirs! };
	}

	it("drops what was in transit for the released hold, and forwards it again under its id only after the pong", async () => {
		const { server, worker, owner, guest, mine, theirs, set } = await fenced();
		const call = { kind: "call", call: 7, hold: 0, method: EDITOR.methods.wait! } as const;
		owner.send(call);
		await transported();
		const seen = worker.received.length;
		await set("no");
		await transported();
		// The denial: released upstream, the call in flight answered, the hold failed.
		expect(since(worker, seen)).toEqual(["release"]);
		expect(owner.kinds().slice(2)).toEqual(["error", "failed"]);
		expect(owner.received[2]).toMatchObject({ error: { error: { code: "forbidden", reason: "revoked" } } });
		expect(owner.received[3]).toMatchObject({ cause: { kind: "denied" } });
		// What the worker sent before it saw the release, arriving now: a state, an event, the call's result.
		const stale: Message[] = [
			state(mine, 1),
			{ kind: "event", origin: mine.origin, events: [{ hold: mine.hold, member: 0, at: 1, value: jsonPart(1) }] },
			{ kind: "result", origin: mine.origin, call: 7 },
		];
		const tabSeen = owner.received.length;
		const acks = () => worker.received.filter((message) => message.kind === "ack").length;
		const acked = acks();
		for (const message of stale) worker.send(message);
		await transported();
		// A `state` and an `event` message are forwarded with what is left of them (their tickets are the downstream's to
		// return): nothing.
		expect(owner.received.slice(tabSeen)).toEqual([
			{ kind: "state", holds: [] },
			{ kind: "event", events: [] },
		]);
		// The dropped state is still acknowledged, by the tab's ack of the empty one: the worker's window does not stall.
		expect(acks() - acked).toBe(1);
		await set("yes");
		await transported();
		// Allowed: the tab is told `loading` at once (the person has access again), the worker gets a `ping`, and no hold
		// before its `pong`.
		expect(since(owner, tabSeen)).toEqual(["state", "event", "loading"]);
		expect(since(worker, seen).filter((kind) => kind !== "ack")).toEqual(["release", "ping"]);
		worker.send(state(mine, 2));
		worker.send(bound(mine, 3));
		// The other principal's hold of the same id is undisturbed meanwhile.
		worker.send(state(theirs, 5));
		await transported();
		// What the worker sent for the released hold before the `pong`: forwarded with no entry left.
		expect(since(owner, tabSeen)).toEqual(["state", "event", "loading", "state", "bound"]);
		expect(owner.received.slice(-2)).toEqual([
			{ kind: "state", holds: [] },
			{ kind: "bound", holds: [] },
		]);
		expect(guest.kinds()).toEqual(["hello", "bound", "state"]);
		worker.send({ kind: "pong" });
		await transported();
		const again = worker.received.at(-1) as Held;
		expect([again.kind, again.hold, again.origin]).toEqual(["hold", mine.hold, mine.origin]);
		worker.send(bound(again, 9));
		await transported();
		expect(since(owner, tabSeen)).toEqual(["state", "event", "loading", "state", "bound", "bound"]);
		expect((owner.received.at(-1) as Extract<Message, { kind: "bound" }>).holds.map(({ hold }) => hold)).toEqual([0]);
		await server.close(context);
	});

	it("a call that crossed the denial on the wire is answered forbidden/revoked by the relay, and forwarded nowhere", async () => {
		const { server, worker, owner, set } = await fenced();
		await set("no");
		await transported();
		const seen = worker.received.length;
		// Sent by a tab that has not read its `failed` yet.
		owner.send({ kind: "call", call: 9, hold: 0, method: EDITOR.methods.wait! });
		await transported();
		expect(owner.received.at(-1)).toMatchObject({
			kind: "error",
			call: 9,
			error: { error: { code: "forbidden", reason: "revoked", message: "hold 0: no access" } },
		});
		expect(since(worker, seen)).toEqual([]);
		await server.close(context);
	});

	it("a denial before the pong ends the fence; the next allow sends a new one", async () => {
		const { server, worker, mine, set } = await fenced();
		await set("no");
		await set("yes");
		await set("no");
		await transported();
		const seen = worker.received.length;
		// The first fence's pong: nothing is forwarded for a denied principal.
		worker.send({ kind: "pong" });
		await transported();
		expect(since(worker, seen)).toEqual([]);
		await set("yes");
		await transported();
		expect(since(worker, seen)).toEqual(["ping"]);
		worker.send({ kind: "pong" });
		await transported();
		expect((worker.received.at(-1) as Held).hold).toBe(mine.hold);
		await server.close(context);
	});

	it("deny and allow three times in a row forward the hold once, after the last pong", async () => {
		const { server, worker, set } = await fenced();
		const seen = worker.received.length;
		for (let round = 0; round < 3; round++) {
			await set("no");
			await set("yes");
		}
		await transported();
		expect(since(worker, seen)).toEqual(["release", "ping", "ping", "ping"]);
		worker.send({ kind: "pong" });
		worker.send({ kind: "pong" });
		await transported();
		expect(since(worker, seen).includes("hold")).toBe(false);
		worker.send({ kind: "pong" });
		await transported();
		expect(since(worker, seen)).toEqual(["release", "ping", "ping", "ping", "hold"]);
		await server.close(context);
	});

	it("the link lost before the pong: the next link holds what the decision allows then, with no fence", async () => {
		const { server, raw, worker, owner, set } = await fenced();
		await set("no");
		await set("yes");
		await transported();
		worker.close();
		await transported();
		const next = raw[1]!;
		// Both principals are allowed: both holds, no `ping` first.
		expect(next.kinds()).toEqual(["hello", "hold", "hold"]);
		expect(owner.closed).toBe(false);
		// Denied while the link is down: the next link holds only the other principal's.
		await set("no");
		next.close();
		await transported();
		expect(raw[2]!.kinds()).toEqual(["hello", "hold"]);
		await server.close(context);
	});
});

describe('a readmission is a rebinding (decision "Answers go past the window")', () => {
	/** An owner's raw tab that acknowledges nothing by itself, on a new link of `server`. */
	function slowOwner(server: Host<TestPrincipal>): RawPeer {
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		return new RawPeer(b, { ack: false });
	}

	/** The holds a raw worker received and not taken, with whether each is marked a rebinding. */
	function holdsAt(worker: RawPeer): (readonly [number, boolean])[] {
		return worker.received.flatMap((message) =>
			message.kind === "hold" ? [[message.hold, message.rebind === true] as const] : [],
		);
	}

	it("marks the re-hold of an answered hold a rebinding, and holds one never answered again as a first hold (Astra's round-2 case)", async () => {
		const raw: RawPeer[] = [];
		const { server, set } = await gated({ resolve: rawWorkers(raw) });
		await set("yes");
		const owner = slowOwner(server);
		holdPlaced(owner, 0);
		await transported();
		const worker = raw[0]!;
		const answered = await worker.next("hold");
		worker.send(bound(answered, 0));
		worker.send(state(answered, 1));
		await owner.next("bound");
		await owner.next("state");
		// A second hold whose object's activation has not answered yet.
		holdPlaced(owner, 1);
		expect((await worker.next("hold")).rebind).toBeUndefined();
		await set("no");
		for (const _ of [0, 1]) await owner.next("failed");
		await set("yes");
		for (const _ of [0, 1]) {
			await worker.next("ping");
			worker.send({ kind: "pong" });
		}
		await transported();
		// Both go upstream at once, behind their fences; only the answered one is a rebinding, which the worker binds
		// under its window. The relay holds nothing back.
		expect(holdsAt(worker).sort()).toEqual([
			[0, true],
			[1, false],
		]);
		await server.close(context);
	});

	it("keeps a second readmission of the same tab hold under the window: its bound waits for an ack (Astra's round-1 case)", async () => {
		const { server, set, resolves } = await gated();
		await set("yes");
		await set("yes", "guest");
		// A guest's hold keeps the route's link to the worker: every readmission below is on that one link.
		const guest = rawTab(server, { kind: "guest", session: "S1" });
		holdPlaced(guest, 0);
		await guest.next("bound");
		const owner = slowOwner(server);
		holdPlaced(owner, 0);
		await owner.next("bound");
		await set("no");
		await owner.next("failed");
		await set("yes");
		// The first readmission: one slot was free.
		await owner.next("bound");
		await set("no");
		await owner.next("failed");
		await set("yes");
		await owner.next("loading");
		await transported();
		expect(resolves).toEqual(["session|S1"]);
		// Two bounds unacknowledged: the third is a push and waits.
		expect(owner.kinds()).not.toContain("bound");
		owner.ack();
		await owner.next("bound");
		await server.close(context);
	});

	it("spends one slot on re-holds the worker binds in different turns: one ack, one bound (Astra's round-2 case)", async () => {
		const { server, set } = await gated({
			resolve: async (_address, make) => {
				const resolved = make();
				// An ordered link delivering each message in a task of its own (as a MessagePort does).
				const send = resolved.link.send.bind(resolved.link);
				resolved.link.send = (bytes) => {
					setImmediate(() => send(bytes));
				};
				return resolved;
			},
		});
		await set("yes");
		const owner = slowOwner(server);
		for (const id of [0, 1]) {
			holdPlaced(owner, id);
			await owner.next("bound");
		}
		await set("no");
		for (const _ of [0, 1]) await owner.next("failed");
		await set("yes");
		for (const _ of [0, 1]) await owner.next("loading");
		await transported();
		expect(owner.kinds()).not.toContain("bound");
		owner.ack();
		await owner.next("bound");
		await transported();
		// Still two unacknowledged: the rebindings ready at the slot went in one bound, no second one passes.
		expect(owner.kinds()).not.toContain("bound");
		await server.close(context);
	});

	it("keeps no closed route link for a denied holder that remains on its path (Astra's round-2 case)", async () => {
		const raw: RawPeer[] = [];
		const { server, set } = await gated({ resolve: rawWorkers(raw) });
		await set("yes");
		const owner = rawTab(server, { kind: "owner" });
		holdPlaced(owner, 0);
		await transported();
		const worker = raw[0]!;
		const old = links.findLast((ref) => ref.deref()?.role === "route")!;
		const held = await worker.next("hold");
		worker.send(bound(held, 0));
		await owner.next("bound");
		// Acknowledged: no message in flight keeps the link.
		await transported();
		await set("no");
		await owner.next("failed");
		worker.close();
		await transported();
		expect(owner.closed).toBe(false);
		await expectCollected(old);
		await server.close(context);
	});

	it("walks nothing on an ack after a readmission: each relayed ack takes its sender off the front (Astra's round-2 case)", async () => {
		const raw: RawPeer[] = [];
		const { server, set } = await gated({ resolve: rawWorkers(raw) });
		await set("yes");
		const owner = slowOwner(server);
		holdPlaced(owner, 0);
		await transported();
		const worker = raw[0]!;
		const held = await worker.next("hold");
		// The worker's window for the tab's origin full: a readmission the relay paced would have waited here.
		worker.send(bound(held, 0));
		worker.send(state(held, 1));
		await owner.next("bound");
		await owner.next("state");
		await set("no");
		await owner.next("failed");
		await set("yes");
		await worker.next("ping");
		worker.send({ kind: "pong" });
		worker.send(bound(await worker.next("hold"), 1));
		await owner.next("bound");
		// Four first holds bound in turns of their own.
		for (const id of [1, 2, 3, 4]) {
			holdPlaced(owner, id);
			worker.send(bound(await worker.next("hold"), 0));
			await owner.next("bound");
		}
		// Counts the elements of every senders FIFO iterated while the acks are handled.
		let walked = 0;
		const iterate = Array.prototype[Symbol.iterator];
		Array.prototype[Symbol.iterator] = function (this: unknown[]) {
			const first = this[0] as { kind?: string; from?: unknown } | undefined;
			if (first?.kind === "bound" && first.from instanceof HostLink) walked += this.length;
			return iterate.call(this);
		};
		try {
			for (const _ of [0, 1, 2, 3, 4, 5, 6]) owner.ack();
			await transported();
		} finally {
			Array.prototype[Symbol.iterator] = iterate;
		}
		expect(walked).toBe(0);
		await server.close(context);
	});
});
