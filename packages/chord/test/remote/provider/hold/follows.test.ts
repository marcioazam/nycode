// Followed members over a link, a hold's follows, fresh starts and the window, and the cost of follows (ERNDL-1242).

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import {
	arr,
	bool,
	evolve,
	int,
	listOf,
	method,
	obj,
	remote,
	str,
	whileFollowed,
} from "../../../../src/contracts/index.ts";
import { type Ctx, createHost, defineFacet, type FacetHost } from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart, type Message } from "../../../../src/link/internal.ts";
import { Hold } from "../../../../src/remote/provider/hold.ts";
import { constant } from "../../../../src/state/index.ts";
import { Board, followedWorld, Store, serveFollowed } from "../../../host/fixtures/worlds/followed.ts";
import { SERVER_ADDRESS, Server, type TestPrincipal } from "../../../support/hosts.ts";
import { partValue, RawPeer, rawLinked, testCodec, transported } from "../../../support/links.ts";
import { changesOf, delivered, flushed, until } from "../../../support/observation.ts";

describe("followed members over a link (ERNDL-1242)", () => {
	it("an unwatched followed member runs nothing and sends nothing over writes; the runs are the watched holders' only", async () => {
		/** The server's runs over five writes with a reader watching the list, and the agent's client when it holds it. */
		const writes = async (agentHolds: boolean) => {
			const world = await followedWorld();
			const reader = await world.client("reader");
			const agent = await world.client("agent");
			const read = await reader.host.get(Board, { board: "b" }, context);
			await read.list.watch(context);
			// The agent holds the board for its calls and never looks at the list.
			const held = agentHolds ? await agent.host.get(Board, { board: "b" }, context) : undefined;
			await transported();
			const before = { runs: world.runs(), bytes: agent.bytes() };
			const store = await world.server.get(Store, {}, context);
			for (let id = 1; id <= 5; id++) await store.add({ board: "b", id, author: "x" }, context);
			await transported();
			const seen = {
				runs: world.runs() - before.runs,
				bytes: agent.bytes() - before.bytes,
				rows: read.list.value.rows,
			};
			if (held !== undefined) {
				expect(() => held.list.value).toThrow("a followed member has a value only while something follows it");
				expect(held.title.value).toBe("b");
				expect(await held.add(6, context)).toBeNull();
			}
			expect(agent.sent.filter((kind) => kind === "follow")).toEqual([]);
			await world.close();
			return seen;
		};
		const alone = await writes(false);
		const beside = await writes(true);
		expect(beside).toEqual(alone);
		// Opened on no rows, the reader's list shows every row that arrives (design §11, "Lists").
		expect([beside.bytes, beside.rows.length]).toEqual([0, 5]);
	});

	it("watching again gives the current value in one frame; unwatching and watching in one turn sends nothing", async () => {
		const world = await followedWorld();
		const client = await world.client("reader");
		const board = await client.host.get(Board, { board: "b" }, context);
		const store = await world.server.get(Store, {}, context);
		await store.add({ board: "b", id: 1, author: "ann" }, context);
		const first = await board.list.watch(context);
		expect(first.value.rows.map(({ id, name }) => [id, name])).toEqual([[1, "ANN"]]);
		await first.stop();
		await transported();
		// Followed, then not.
		expect(client.sent.filter((kind) => kind === "follow")).toEqual(["follow", "follow"]);
		await store.add({ board: "b", id: 2, author: "ben" }, context);
		const again = await board.list.watch(context);
		expect(again.value.rows.map(({ id }) => id)).toEqual([2, 1]);
		await transported();
		const runs = world.runs();
		// A true flip in one turn: the only watch stops and another opens, the member's count goes 1, 0, 1. No message,
		// no pause (the server's read runs nothing again), no frame.
		const stopping = again.stop();
		const flipped = board.list.watch(context);
		await stopping;
		const calls = changesOf(await flipped);
		await transported();
		expect(client.sent.filter((kind) => kind === "follow")).toEqual(["follow", "follow", "follow"]);
		expect(world.runs()).toBe(runs);
		expect(calls).toEqual([]);
		await world.close();
	});

	it.each([
		["full", true],
		["free", false],
	])("a restart while the link's window is %s keeps the rows a following holder loaded: one frame, no failure call", async (_window, full) => {
		const world = await followedWorld();
		const store = await world.server.get(Store, {}, context);
		for (let id = 1; id <= 5; id++) await store.add({ board: "b", id, author: "ann" }, context);
		const host = createHost<TestPrincipal>({ onError: () => {} });
		await host.load([], context);
		const codec = testCodec();
		const [toClient, toServer] = memoryLinkPair();
		const send = toServer.send.bind(toServer);
		// The client's acks held back while `holding`: the provider's window fills (K=2).
		let holding = false;
		const held: Uint8Array[] = [];
		toServer.send = (message: Uint8Array) => {
			if (holding && codec.decode(message).kind === "ack") held.push(message);
			else send(message);
		};
		world.server.accept(toClient, { principal: { kind: "guest", session: "x" }, codec }, context);
		host.connect(toServer, { principal: { kind: "server" }, codec }, context);
		const board = await host.get(Board, { board: "b" }, context);
		const watch = await board.list.watch(context);
		const calls: string[] = [];
		watch.start(async (call) => {
			calls.push(call.kind);
		});
		await board.more(context);
		await until(() => board.list.value.rows.length === 4);
		holding = full;
		await store.add({ board: "b", id: 6, author: "ann" }, context);
		await store.add({ board: "b", id: 7, author: "ann" }, context);
		await transported();
		// The hold waits for a slot to send its new `bound`: its consumer still follows the list meanwhile.
		await world.server.reload(
			[{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) }],
			context,
		);
		holding = false;
		for (const message of held.splice(0)) send(message);
		await until(() => board.list.value.rows.length === 6);
		await transported();
		expect(board.list.value.rows.map(({ id }) => id)).toEqual([7, 6, 5, 4, 3, 2]);
		expect(calls).not.toContain("failed");
		await host.close(context);
		await world.close();
	});

	it.each([
		["holds the object first", true],
		["creates the object", false],
	])("a consumer of a version where the member is plain gets it in its bound and stays subscribed without a follow (§27): it %s", async (_case, joins) => {
		const Row = obj({ id: int(), at: int(), author: str() });
		const V1 = remote("app.older", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { notes: obj({ rows: arr(Row), moreAfter: bool() }) },
		});
		const V2 = evolve(V1, (e) => e.state("notes", listOf(Row)));
		const world = await followedWorld();
		await world.server.reload(
			[
				{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) },
				{
					name: "@test/older",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(
							V2,
							(_params, _principal, self) => ({
								notes: self.list("notes", [[self.get(Store, {}).notes.of, { board: "b" }]], { first: 2 }).value,
							}),
							{ accepts: { 1: { state: { notes: (notes) => notes } } } },
						),
					),
				},
			],
			context,
		);
		const store = await world.server.get(Store, {}, context);
		await store.add({ board: "b", id: 1, author: "ann" }, context);
		const [a, b] = memoryLinkPair();
		world.server.accept(a, { principal: { kind: "guest", session: "s" }, codec: testCodec() }, context);
		const peer = new RawPeer(b);
		await peer.next("hello");
		if (joins) {
			// A hold of the current version first, by the same caller (the same object): live, its list paused.
			peer.send({
				kind: "hold",
				hold: 0,
				type: V2.name,
				version: 2,
				fingerprint: V2.fingerprint,
				params: jsonPart({}),
				address: SERVER_ADDRESS,
			});
			const first = await peer.next("bound");
			expect(first.holds[0]!.members).toEqual([]);
			await flushed();
		}
		peer.send({
			kind: "hold",
			hold: 1,
			type: V1.name,
			version: 1,
			fingerprint: V1.fingerprint,
			params: jsonPart({}),
			address: SERVER_ADDRESS,
		});
		const bound = await peer.next("bound");
		expect(bound.holds[0]!.failed).toEqual([]);
		expect(partValue(bound.holds[0]!.members[0]!.value)).toMatchObject({ rows: [{ id: 1 }] });
		// Never followed by a `follow`: the version's promise keeps it subscribed.
		await store.add({ board: "b", id: 2, author: "ann" }, context);
		const state = await peer.next("state");
		expect(state.holds.map(({ hold, members }) => [hold, members.map(({ member }) => member)])).toEqual([[1, [0]]]);
		expect(peer.kinds()).not.toContain("follow");
		peer.close();
		await world.close();
	});

	it("a hold names what its consumer follows, and a new link's hold names it again: watched members come back live", async () => {
		const world = await followedWorld();
		const client = await world.client("reader");
		const board = await client.host.get(Board, { board: "b" }, context);
		const store = await world.server.get(Store, {}, context);
		const watch = await board.list.watch(context);
		const frames = changesOf(watch);
		client.drop();
		await transported();
		await store.add({ board: "b", id: 1, author: "ann" }, context);
		client.reconnect();
		await until(() => board.state.value.kind === "live" && frames.length > 0);
		await delivered();
		expect(board.list.value.rows.map(({ id }) => id)).toEqual([1]);
		await store.add({ board: "b", id: 2, author: "ann" }, context);
		await until(() => board.list.value.rows.length === 2);
		await world.close();
	});
});

describe("a hold's follows (ERNDL-1242)", () => {
	const Feed = remote("app.feed", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { items: whileFollowed(int()), title: int() },
	});

	/** A hold of the feed (sorted state: items 0, title 1), with `follows` when given. */
	const hold = (follows?: { members: number[]; n: number }): Message => ({
		kind: "hold",
		hold: 0,
		type: Feed.name,
		version: Feed.version,
		fingerprint: Feed.fingerprint,
		params: jsonPart({}),
		address: SERVER_ADDRESS,
		...(follows === undefined ? {} : { follows }),
	});
	const serve = (h: FacetHost<TestPrincipal>) => h.serve(Feed, () => ({ items: constant(1), title: constant(2) }));

	it("a follow naming no followed member of its version is a protocol error: the link closes", async () => {
		const { peer, errors } = await rawLinked(serve);
		peer.send(hold());
		const bound = await peer.next("bound");
		// Followed nothing: the snapshot has the plain member only, made after no follow set (number 0).
		expect(bound.holds[0]!.members.map(({ member }) => member)).toEqual([1]);
		expect(bound.holds[0]!.follows ?? 0).toBe(0);
		peer.send({ kind: "follow", hold: 0, members: [0], n: 1 });
		const state = await peer.next("state");
		// The fresh start echoes the number of the set that started it.
		expect(state.holds[0]).toMatchObject({ members: [{ member: 0 }], fresh: [{ member: 0, n: 1 }] });
		expect(partValue(state.holds[0]!.members[0]!.ops)).toEqual([["r", 1]]);
		peer.send({ kind: "follow", hold: 0, members: [1], n: 2 });
		await transported();
		expect(peer.closed).toBe(true);
		expect(errors.map((error) => error.kind)).toContain("protocol_error");
	});

	it("checks a hold's own follows where it arrives: one naming a plain member is a protocol error, not a throw", async () => {
		const { peer, errors } = await rawLinked(serve);
		peer.send(hold({ members: [1], n: 1 }));
		await transported();
		expect(peer.closed).toBe(true);
		expect(errors).toEqual([
			expect.objectContaining({
				kind: "protocol_error",
				error: expect.objectContaining({ message: "hold 0: follows 1: no followed member" }),
			}),
		]);
	});

	it("checks a follow sent before the bind where it arrives: one naming a plain member is a protocol error", async () => {
		const { peer, errors } = await rawLinked(serve, { readyTimeout: 1_000 });
		peer.send(hold());
		peer.send({ kind: "follow", hold: 0, members: [1], n: 1 });
		await transported();
		expect(peer.closed).toBe(true);
		expect(errors.map((error) => error.kind)).toEqual(["protocol_error"]);
	});

	it("a bound echoes the follow set it applied before its snapshot, and carries the followed member", async () => {
		const { peer } = await rawLinked(serve);
		peer.send(hold({ members: [0], n: 4 }));
		const bound = await peer.next("bound");
		expect(bound.holds[0]).toMatchObject({ follows: 4, members: [{ member: 0 }, { member: 1 }] });
	});

	it("costs O(members) to start a wide follow of failed members: its list inspections grow with the members", async () => {
		/** The array elements inspected (searches' callbacks, `includes`/`indexOf` scans) while one follow starts `width` failed members. */
		const inspections = async (width: number): Promise<number> => {
			const names = Array.from({ length: width }, (_, at) => `f${String(at).padStart(3, "0")}`);
			const Wide = remote(`app.failing${width}`, {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: Object.fromEntries(names.map((name) => [name, whileFollowed(int())])),
			});
			let fail = (): void => {};
			const { server, peer } = await rawLinked((h) =>
				h.serve(Wide, (_params, _principal, self) => {
					const failing = self.writable(false);
					fail = () => failing.set(true);
					const shared = self.derive([failing], ([fails]) => {
						if (fails) throw new Error("upstream failed");
						return 0;
					});
					return Object.fromEntries(names.map((name) => [name, shared]));
				}),
			);
			peer.send({
				kind: "hold",
				hold: 0,
				type: Wide.name,
				version: Wide.version,
				fingerprint: Wide.fingerprint,
				params: jsonPart({}),
				address: SERVER_ADDRESS,
			});
			await peer.next("bound");
			fail();
			await flushed();
			const counted = countingInspections();
			try {
				peer.send({ kind: "follow", hold: 0, members: names.map((_name, at) => at), n: 1 });
				const state = await peer.next("state");
				expect([state.holds[0]!.failed.length, state.holds[0]!.fresh.length]).toEqual([width, width]);
				return counted.count();
			} finally {
				counted.restore();
				await server.close(context);
			}
		};
		const narrow = await inspections(48);
		const wide = await inspections(96);
		expect(wide, `${narrow} inspections at 48 members, ${wide} at 96`).toBeLessThanOrEqual(2 * narrow + 96);
	});

	it("an unfollow drops the member's ops waiting for a slot: the next state carries none of them", async () => {
		const Counter = remote("app.counter", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { n: whileFollowed(int()), title: int() },
			methods: { bump: method() },
		});
		const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet<TestPrincipal>((h) =>
			h.serve(Counter, (_params, _principal, self) => {
				const count = self.writable(0);
				return {
					n: self.derive([count], ([value]) => value),
					title: constant(1),
					bump: async () => {
						count.set(count.value + 1);
						return null;
					},
				};
			}),
		);
		await server.load([{ name: "@test/app", facet }], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const peer = new RawPeer(b, { ack: false });
		await peer.next("hello");
		peer.send({
			kind: "hold",
			hold: 0,
			type: Counter.name,
			version: Counter.version,
			fingerprint: Counter.fingerprint,
			params: jsonPart({}),
			address: SERVER_ADDRESS,
			follows: { members: [0], n: 1 },
		});
		await peer.next("bound");
		// Commits from the server itself: an answer over the link would take a slot. The bound and one state fill the
		// window (K=2, nothing acknowledged): the next bumps' ops wait in the member's pending queue.
		const bump = async (ctx: Ctx<TestPrincipal>) => (await ctx.get(Counter, {})).bump(ctx);
		for (let commit = 0; commit < 3; commit++) await server.root(bump, context, { principal: { kind: "owner" } });
		await peer.next("state");
		peer.send({ kind: "follow", hold: 0, members: [], n: 2 });
		await transported();
		peer.ack();
		peer.ack();
		await transported();
		// Nothing more went out for the hold: its only waiting ops were the unfollowed member's.
		expect(peer.kinds()).toEqual([]);
		await server.close(context);
	});
});

describe('fresh starts and the window (decision "Answers go past the window")', () => {
	/** A hold of board `board` by a raw peer, with `follows` when given. */
	const boardHold = (
		hold: number,
		board: string,
		follows?: { members: number[]; n: number },
	): Extract<Message, { kind: "hold" }> => ({
		kind: "hold",
		hold,
		type: Board.name,
		version: Board.version,
		fingerprint: Board.fingerprint,
		params: jsonPart({ board }),
		address: SERVER_ADDRESS,
		...(follows === undefined ? {} : { follows }),
	});

	/** Its `list` followed: index 0 of the version's sorted state members. */
	const LIST = { members: [0], n: 1 };

	/** A raw guest peer on `world`'s server that acknowledges nothing by itself, after its `hello`. */
	async function slowGuest(world: Awaited<ReturnType<typeof followedWorld>>): Promise<RawPeer> {
		const [a, b] = memoryLinkPair();
		world.server.accept(a, { principal: { kind: "guest", session: "x" }, codec: testCodec() }, context);
		const peer = new RawPeer(b, { ack: false });
		await peer.next("hello");
		return peer;
	}

	it("carries a page's rows in its first bounds: three boards held with their follows, every list in its bound, no ack", async () => {
		const world = await followedWorld();
		const store = await world.server.get(Store, {}, context);
		for (const [id, board] of ["a", "b", "c"].entries()) await store.add({ board, id, author: "ann" }, context);
		const peer = await slowGuest(world);
		// Three boards in three turns, each naming its list in its hold (ERNDL-1476): three answers past the window.
		for (const [hold, board] of ["a", "b", "c"].entries()) {
			peer.send(boardHold(hold, board, LIST));
			const bound = await peer.next("bound");
			const list = bound.holds[0]!.members.find(({ member }) => member === 0);
			expect(partValue(list!.value)).toMatchObject({ rows: [{ id: hold }] });
		}
		await transported();
		expect(peer.kinds()).toEqual([]);
		await world.close();
	});

	it("keeps a rebinding's fresh start under the window: a readmitted list's first rows wait for an ack (Astra's round-3 case)", async () => {
		const world = await followedWorld();
		const store = await world.server.get(Store, {}, context);
		await store.add({ board: "b", id: 1, author: "ann" }, context);
		// A relay playing the parent: its origin 1 is a tab that follows the board's list and acknowledges nothing.
		const [a, b] = memoryLinkPair();
		world.server.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
		const parent = new RawPeer(b, { ack: false });
		const tabHold = { ...boardHold(0, "b", LIST), origin: 1, principal: { kind: "guest", session: "x" } };
		parent.send(tabHold);
		// The first binding read the list for the hold's follows: its rows are in the bound.
		expect((await parent.next("bound")).holds[0]!.members.map(({ member }) => member)).toContain(0);
		// Another consumer keeps the board live without its list.
		const [c, d] = memoryLinkPair();
		world.server.accept(c, { principal: { kind: "guest", session: "x" }, codec: testCodec() }, context);
		const other = new RawPeer(d);
		other.send(boardHold(0, "b"));
		await other.next("bound");
		// The route denies the tab (the relay releases its hold: the list pauses), then admits it again: behind the
		// fence, the relay's re-hold, marked a rebinding, with the same follow set.
		parent.send({ kind: "release", origin: 1, hold: 0 });
		parent.send({ kind: "ping" });
		await parent.next("pong");
		parent.send({ ...tabHold, rebind: true });
		const again = await parent.next("bound");
		// The list had no rows for it at the rebinding: they start fresh later.
		expect(again.holds[0]!.members.map(({ member }) => member)).not.toContain(0);
		await transported();
		// The first bound and the rebinding take both slots: the list's first rows belong to the rebinding, a push.
		expect(parent.kinds()).not.toContain("state");
		parent.ack(1);
		expect((await parent.next("state")).holds[0]!.fresh).toEqual([{ member: 0, n: 1 }]);
		await world.close();
	});

	it.each([
		["before", true],
		["after", false],
	])("lets a follow newly naming the list %s a rebinding's snapshot wait under the window: one rule, its rows at the ack", async (_when, before) => {
		const world = await followedWorld();
		const store = await world.server.get(Store, {}, context);
		await store.add({ board: "b", id: 1, author: "ann" }, context);
		// A relay playing the parent: its origin 1 is a tab that holds the board without its list, acking nothing.
		const [a, b] = memoryLinkPair();
		world.server.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
		const parent = new RawPeer(b, { ack: false });
		const tabHold = { ...boardHold(0, "b"), origin: 1, principal: { kind: "guest", session: "x" } };
		parent.send(tabHold);
		await parent.next("bound");
		// Another consumer keeps the board live without its list.
		const [c, d] = memoryLinkPair();
		world.server.accept(c, { principal: { kind: "guest", session: "x" }, codec: testCodec() }, context);
		const other = new RawPeer(d);
		other.send(boardHold(0, "b"));
		await other.next("bound");
		// Denied and admitted again: the relay's re-hold, a rebinding; the tab then follows the list for the first time.
		parent.send({ kind: "release", origin: 1, hold: 0 });
		parent.send({ kind: "ping" });
		await parent.next("pong");
		parent.send({ ...tabHold, rebind: true });
		const follow = () => parent.send({ kind: "follow", origin: 1, hold: 0, members: [0], n: 1 });
		if (before) follow();
		const again = await parent.next("bound");
		if (!before) follow();
		expect(again.holds[0]!.members.map(({ member }) => member)).not.toContain(0);
		await transported();
		// Two in flight (the first bound, the rebinding): the rows are a push and wait, whichever side of the snapshot.
		const fresh = () =>
			parent.received.flatMap((message) =>
				message.kind === "state" ? message.holds.flatMap(({ fresh }) => fresh) : [],
			);
		expect(fresh()).toEqual([]);
		parent.ack(1);
		await transported();
		expect(fresh()).toEqual([{ member: 0, n: 1 }]);
		await world.close();
	});

	it("lets a hold that joins a live board with its list paused have its rows under the window: its bound past it, the rows at the next slot", async () => {
		const world = await followedWorld();
		const store = await world.server.get(Store, {}, context);
		await store.add({ board: "b", id: 1, author: "ann" }, context);
		const peer = await slowGuest(world);
		// Two boards held without follows, in two turns: two bounds fill the window; board b is live, its list paused.
		for (const [hold, board] of ["b", "c"].entries()) {
			peer.send(boardHold(hold, board));
			await peer.next("bound");
		}
		peer.send(boardHold(2, "b", LIST));
		// It binds in the turn it arrives in, before the list ran for it: the bound goes past the window without the rows.
		const bound = await peer.next("bound");
		expect(bound.holds.map(({ hold, members }) => [hold, members.map(({ member }) => member)])).toEqual([[2, [2]]]);
		await transported();
		// The rows are a fresh start: a push, waiting for a slot. Three in flight: the second ack frees one.
		expect(peer.kinds()).toEqual([]);
		peer.ack();
		await transported();
		expect(peer.kinds()).toEqual([]);
		peer.ack();
		const rows = await peer.next("state");
		expect(rows.holds.map(({ hold, fresh }) => [hold, fresh])).toEqual([[2, [{ member: 0, n: 1 }]]]);
		expect(partValue(rows.holds[0]!.members[0]!.ops)).toMatchObject([["r", { rows: [{ id: 1 }] }]]);
		await world.close();
	});
});

describe('the cost of follows (decision "Answers go past the window", linear cost)', () => {
	it("inspects O(N) for two follows of N members on a hold not yet bound: nothing compares a set with the last (Opus's round-5 case)", async () => {
		const { server, peer } = await rawLinked((h) => serveFollowed(h, { boards: 0, mine: 0 }));
		// A version the host does not serve: refused, waiting; its follow sets are kept, checked once it is placed.
		peer.send({
			kind: "hold",
			hold: 0,
			type: Board.name,
			version: 9,
			fingerprint: Board.fingerprint,
			params: jsonPart({ board: "b" }),
			address: SERVER_ADDRESS,
		});
		await peer.next("failed");
		const width = 10_000;
		const first = Array.from({ length: width }, (_, index) => index);
		const second = first.map((index) => index + width);
		const counted = countingInspections();
		try {
			peer.send({ kind: "follow", hold: 0, members: first, n: 1 });
			peer.send({ kind: "follow", hold: 0, members: second, n: 2 });
			await transported();
			expect(counted.count()).toBeLessThanOrEqual(2 * width);
		} finally {
			counted.restore();
		}
		expect(peer.closed).toBe(false);
		await server.close(context);
	});

	it("reads none of the previous set when a follow adds a member on a hold waiting to rebind (Astra's round-5 case)", async () => {
		const state = Object.fromEntries("abcdefgh".split("").map((name) => [name, whileFollowed(int())]));
		const Eight = remote("test.eight", { version: 1, params: {}, hostAddress: () => Server(), state });
		const { server, peer } = await rawLinked(
			(h) => h.serve(Eight, () => Object.fromEntries("abcdefgh".split("").map((name, at) => [name, constant(at)]))),
			{ ack: false },
		);
		const eight = {
			kind: "hold",
			type: Eight.name,
			version: Eight.version,
			fingerprint: Eight.fingerprint,
			params: jsonPart({}),
			address: SERVER_ADDRESS,
		} as const;
		// Two first bounds fill the window: hold 3, marked a rebinding, waits for a slot while its follows change.
		for (const hold of [1, 2]) {
			peer.send({ ...eight, hold });
			await peer.next("bound");
		}
		let reads = 0;
		let counting = false;
		const follow = Hold.prototype.follow;
		Hold.prototype.follow = function (this: Hold, members: readonly number[], n: number) {
			// The first set, watched: every index read of it while the second follow is handled counts.
			const watched =
				n === 1
					? new Proxy(members, {
							get(target, key, receiver) {
								if (counting && typeof key === "string" && /^\d+$/.test(key)) reads++;
								return Reflect.get(target, key, receiver);
							},
						})
					: members;
			counting = n === 2;
			try {
				return follow.call(this, watched, n);
			} finally {
				counting = false;
			}
		};
		try {
			peer.send({ ...eight, hold: 3, rebind: true });
			peer.send({ kind: "follow", hold: 3, members: [0, 1, 2, 3, 4, 5, 6], n: 1 });
			peer.send({ kind: "follow", hold: 3, members: [0, 1, 2, 3, 4, 5, 6, 7], n: 2 });
			await transported();
			expect(peer.closed).toBe(false);
			expect(reads).toBe(0);
		} finally {
			Hold.prototype.follow = follow;
		}
		await server.close(context);
	});
});

/**
 * Counts the array elements inspected from now until `restore`: each call of a search's callback (`find`, `findIndex`,
 * `some`, `every`, `filter`) and each element an `includes` or `indexOf` passes, anywhere in the process. A cost guard
 * for nested scans: counted work must grow with its input, not its square.
 */
function countingInspections(): { count(): number; restore(): void } {
	let inspected = 0;
	const prototype = Array.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
	const originals = new Map<string, (...args: unknown[]) => unknown>();
	for (const name of ["find", "findIndex", "some", "every", "filter"]) {
		const original = prototype[name]!;
		originals.set(name, original);
		prototype[name] = function (this: unknown[], callback: unknown, thisArg: unknown) {
			const counted = (...args: unknown[]) => {
				inspected++;
				return (callback as (...args: unknown[]) => unknown).apply(thisArg, args);
			};
			return original.call(this, counted);
		};
	}
	for (const name of ["includes", "indexOf"]) {
		const original = prototype[name]!;
		originals.set(name, original);
		prototype[name] = function (this: unknown[], ...args: unknown[]) {
			const found = original.apply(this, args) as number | boolean;
			inspected += typeof found === "number" && found >= 0 ? found + 1 : this.length;
			return found;
		};
	}
	return {
		count: () => inspected,
		restore: () => {
			for (const [name, original] of originals) prototype[name] = original;
		},
	};
}
