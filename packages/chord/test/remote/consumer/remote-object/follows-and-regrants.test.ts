// Flag-only regrants (ERNDL-1131), older consumers' ticks (D153 Q1), and followed member replicas (ERNDL-1242).

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../../src/context/index.ts";
import { arr, evolve, int, local, method, obj, remote, str, whileFollowed } from "../../../../src/contracts/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { allow, createHost, defineFacet, type FacetHost, type Reference } from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { DeflatedPart, jsonPart, wireError } from "../../../../src/link/internal.ts";
import { nodeCompression } from "../../../../src/node/compression.ts";
import { RemoteObject } from "../../../../src/remote/consumer/remote-object.ts";
import { constant } from "../../../../src/state/index.ts";
import type { Watchable } from "../../../../src/watch.ts";
import { Server, Session, type TestPrincipal } from "../../../support/hosts.ts";
import {
	grantOf,
	linked,
	type RawPeer,
	rawParent,
	rawProvider,
	relayed,
	statesOf,
	testCodec,
	tickLabel,
	transported,
} from "../../../support/links.ts";
import { delivered, failures, metered } from "../../../support/observation.ts";
import { waitLive } from "../../../support/test-contracts.ts";

describe("a flag-only regrant (ERNDL-1131)", () => {
	/** The names an admission grants, changed by `set`: the source of `Tools`' admission. */
	const Grants = local("app.grants", {
		version: 1,
		params: {},
		members: { names: arr(str()), set: method(arr(str())) },
	});

	const GrantsDoc = defineDocument("grants", {
		schema: obj({ names: arr(str()) }),
		version: 1,
		initial: () => ({ names: ["bash", "read"] }),
	});

	/** A contract whose grants are flags only: a regrant between them changes no member. */
	const Tools = remote("app.tools", {
		version: 1,
		params: { session: str() },
		hostAddress: ({ session }) => Session({ id: session }),
		state: { label: str() },
		ticks: { bash: { label: tickLabel("bash") }, read: { label: tickLabel("read") } },
	});

	/** Serves `Grants` and `Tools`, admitted with the flags `Grants` names. */
	function serveTools(h: FacetHost<TestPrincipal>): void {
		h.serve(Grants, (_, self) => {
			const doc = self.document(GrantsDoc);
			return {
				names: self.derive([doc], ([d]) => d.names),
				set: async (names, ctx) => {
					await doc.change((draft) => {
						draft.names = names;
					}, ctx);
					return null;
				},
			};
		});
		h.serve(Tools, () => ({ label: constant("tools") }), {
			admit: (_params, _principal, self) =>
				self.derive([self.get(Grants, {}).names], ([names]) =>
					allow({ granted: names.filter((name) => name === "bash" || name === "read") }),
				),
		});
	}

	/** Regrants `tools` from bash and read to read alone through `grants`: its state watcher and its `granted`. */
	async function regrant(
		tools: Reference<typeof Tools>,
		grants: Reference<typeof Grants>,
		settle: () => Promise<void>,
	): Promise<void> {
		const states = statesOf(await tools.state.watch(context));
		const before = tools.granted;
		expect(grantOf(tools)).toEqual(["bash", "read"]);
		await grants.set(["read"], context);
		await settle();
		// Slice 5's holder relies on it: a watcher of `ref.state` sees the regrant, `granted` is a new set.
		expect(states).toEqual(["loading", "live"]);
		expect(grantOf(tools)).toEqual(["read"]);
		expect(tools.granted).not.toBe(before);
	}

	it("on one host: the watcher of ref.state sees loading then live, granted is the new set", async () => {
		const host = createHost<TestPrincipal>({
			address: Session({ id: "S1" }),
			principal: { kind: "worker", session: "S1" },
			onError: () => {},
		});
		await host.load([{ name: "@test/app", facet: defineFacet<TestPrincipal>(serveTools) }], context);
		const tools = await host.get(Tools, { session: "S1" }, context);
		await regrant(tools, await host.get(Grants, {}, context), delivered);
		await host.close(context);
	});

	it("over a link: the same", async () => {
		const host = createHost<TestPrincipal>({
			address: Session({ id: "S1" }),
			principal: { kind: "worker", session: "S1" },
			onError: () => {},
		});
		await host.load([{ name: "@test/app", facet: defineFacet<TestPrincipal>(serveTools) }], context);
		const client = createHost<TestPrincipal>({ onError: () => {} });
		await client.load([], context);
		const [a, b] = memoryLinkPair();
		host.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		client.connect(b, { principal: { kind: "server" }, codec: testCodec() }, context);
		const tools = await client.get(Tools, { session: "S1" }, context);
		await regrant(tools, await host.get(Grants, {}, context), transported);
		await client.close(context);
		await host.close(context);
	});

	it("over a relay: the same", async () => {
		const relay = await relayed({ worker: serveTools });
		const tools = await relay.tab.get(Tools, { session: "S1" }, context);
		const worker = relay.workers.get(Session({ id: "S1" }).key)!;
		const settle = async () => {
			for (let hop = 0; hop < 3; hop++) await transported();
		};
		await regrant(tools, await worker.get(Grants, {}, context), settle);
	});
});

// Found by the review of round 1 (Opus S2): only the randomized model covered an older consumer's ticks over a link.
describe("an older consumer's ticks over a link (D153 Q1)", () => {
	const DocsV1 = remote("test.docs", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { list: arr(str()) },
		methods: { add: method(str()), edit: method(str()), remove: method(str()), purge: method() },
		ticks: { read: { gives: ["list", "purge"] }, write: { gives: ["add", "edit", "remove"] }, export: {}, old: {} },
	});
	// Renamed, split and removed ticks, and `purge` moved from `read` to a new tick (still given, D153 Q2).
	const DocsV2 = evolve(DocsV1, (e) =>
		e
			.renameTick("export", "download")
			.splitTick("write", { compose: { gives: ["add", "edit"] }, prune: { gives: ["remove"] } })
			.removeTick("old")
			.changeTick("read", { gives: ["list"] })
			.addTick("admin", { gives: ["purge"] }),
	);

	it("are the same-host older consumer's, and withhold a member moved under a tick not granted, and that tick", async () => {
		const { server, client } = await linked((h) =>
			h.serve(
				DocsV2,
				() => ({
					list: () => constant(["a"]),
					add: async () => null,
					edit: async () => null,
					remove: async () => null,
					purge: async () => null,
				}),
				{ admit: () => constant(allow({ granted: ["read", "compose", "prune", "download"] })), accepts: { 1: {} } },
			),
		);
		const local = await server.get(DocsV1, {}, context);
		const held = client.hold(DocsV1, {}, context);
		await waitLive(held);
		// `read` gave `purge` at v1, which `admin` gives now: not granted, so v1's `read` is not either (ERNDL-1358).
		const older = ["add", "edit", "export", "list", "remove", "write"];
		expect([[...local.granted].sort(), [...held.granted].sort()]).toEqual([older, older]);
		expect([local.purge, held.purge]).toEqual([undefined, undefined]);
		local.release();
		held.release();
		await client.close(context);
		await server.close(context);
	});
});

describe("a followed member's replica (ERNDL-1242)", () => {
	/** A feed whose `items` are followed only while watched; `title` is plain. Sorted state: items 0, title 1. */
	const Feed = remote("app.feed", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { items: whileFollowed(arr(str())), title: str() },
	});
	const ITEMS = 0;
	const TITLE = 1;

	/** A client holding the feed from a raw provider that bound it without `items`; the hold it got. */
	async function feed(options: Parameters<typeof rawProvider>[0] = {}) {
		const { client, peer, errors } = await rawProvider(options);
		const got = client.get(Feed, {}, context);
		const { hold, follows } = await peer.next("hold");
		expect(follows).toBeUndefined();
		peer.send({
			kind: "bound",
			holds: [{ hold, granted: [], members: [{ member: TITLE, value: jsonPart("t") }], failed: [] }],
		});
		return { client, peer, errors, hold, feed: await got };
	}

	/** A `state` message of hold `hold` with `ops` for `items`, a fresh start for follow set `fresh` when given. */
	const items = (hold: number, ops: unknown, fresh?: number): Parameters<RawPeer["send"]>[0] => ({
		kind: "state",
		holds: [
			{
				hold,
				members: [{ member: ITEMS, ops: jsonPart(ops) }],
				failed: [],
				retired: [],
				fresh: fresh === undefined ? [] : [{ member: ITEMS, n: fresh }],
			},
		],
	});

	/** A `bound` of hold `hold` with `items` (and `title`), made after follow set `follows`. */
	const boundWith = (hold: number, value: unknown, follows: number): Parameters<RawPeer["send"]>[0] => ({
		kind: "bound",
		holds: [
			{
				hold,
				granted: [],
				members: [
					{ member: ITEMS, value: jsonPart(value) },
					{ member: TITLE, value: jsonPart("t") },
				],
				failed: [],
				follows,
			},
		],
	});

	it("binds without the member, reads not_ready, asks for it when watched and starts at its fresh value", async () => {
		const { peer, hold, feed: f } = await feed();
		expect(f.title.value).toBe("t");
		expect(() => f.items.value).toThrow("a followed member has a value only while something follows it");
		const watching = f.items.watch(context);
		expect(await peer.next("follow")).toEqual({ kind: "follow", hold, members: [ITEMS], n: 1 });
		peer.send(items(hold, [["r", ["a"]]], 1));
		const watch = await watching;
		expect(watch.value).toEqual(["a"]);
		peer.send(items(hold, [["p", [], 1, 0, ["b"]]]));
		await delivered();
		expect(f.items.value).toEqual(["a", "b"]);
	});

	it("drops what arrives after its unfollow went, and what arrives before its next fresh start: no stale value, the link stays", async () => {
		const { peer, hold, errors, feed: f } = await feed();
		const watching = f.items.watch(context);
		await peer.next("follow");
		peer.send(items(hold, [["r", ["a"]]], 1));
		await (await watching).stop();
		expect(await peer.next("follow")).toEqual({ kind: "follow", hold, members: [], n: 2 });
		// Sent before the provider learnt of the unfollow: dropped, unopened.
		peer.send(items(hold, [["p", [], 1, 0, ["stale"]]]));
		await delivered();
		const again = f.items.watch(context);
		expect((await peer.next("follow")).n).toBe(3);
		// Still in flight from before the provider's fresh start: dropped too (it would not even decode).
		peer.send(items(hold, [["p", [], 1, 0, ["older"]]]));
		peer.send(items(hold, [["r", ["x"]]], 3));
		expect((await again).value).toEqual(["x"]);
		expect(peer.closed).toBe(false);
		expect(failures(errors)).toEqual([]);
	});

	it("keeps none of a value its bound made before it followed the member", async () => {
		const { client, peer } = await rawProvider();
		const got = client.get(Feed, {}, context);
		const { hold } = await peer.next("hold");
		peer.send(boundWith(hold, ["unasked"], 0));
		const f = await got;
		// Watched now, it waits for its fresh start: the value sent unasked is not shown.
		const watching = f.items.watch(context);
		expect(await peer.next("follow")).toEqual({ kind: "follow", hold, members: [ITEMS], n: 1 });
		peer.send(items(hold, [["r", ["asked"]]], 1));
		expect((await watching).value).toEqual(["asked"]);
	});

	describe("the fence: what was made for an earlier follow is never another's start", () => {
		/** Watched, unfollowed before its first value arrived, and watched again: follow sets 1, 2 and 3. */
		async function refollowed() {
			const fed = await feed();
			const { peer, feed: f } = fed;
			const first = withCancel(context);
			const ended = f.items.watch(first.context).catch(() => undefined);
			expect((await peer.next("follow")).n).toBe(1);
			first.cancel();
			await ended;
			expect(await peer.next("follow")).toMatchObject({ members: [], n: 2 });
			const again = f.items.watch(context);
			expect(await peer.next("follow")).toMatchObject({ members: [ITEMS], n: 3 });
			return { ...fed, again };
		}

		it("drops the first follow's fresh start that arrives after the third follow went", async () => {
			const { peer, hold, again } = await refollowed();
			// Each direction is FIFO: the provider sent this before it saw the unfollow.
			peer.send(items(hold, [["r", ["first"]]], 1));
			await delivered();
			peer.send(items(hold, [["r", ["third"]]], 3));
			expect((await again).value).toEqual(["third"]);
		});

		it("drops a bound snapshot made after the first follow only", async () => {
			const { peer, hold, again } = await refollowed();
			peer.send(boundWith(hold, ["first"], 1));
			await delivered();
			peer.send(items(hold, [["r", ["third"]]], 3));
			expect((await again).value).toEqual(["third"]);
		});

		it("drops the first follow's fresh failure: the later watch is not rejected", async () => {
			const { peer, hold, again } = await refollowed();
			const error = wireError(new ChordError({ code: "unavailable", message: "old failure" }));
			peer.send({
				kind: "state",
				holds: [
					{ hold, members: [], failed: [{ member: ITEMS, error }], retired: [], fresh: [{ member: ITEMS, n: 1 }] },
				],
			});
			await delivered();
			peer.send(items(hold, [["r", ["third"]]], 3));
			expect((await again).value).toEqual(["third"]);
		});

		it("never shows a root replacement of the old stream still in flight when the member is followed again", async () => {
			const { peer, hold, feed: f } = await feed();
			const first = f.items.watch(context);
			await peer.next("follow");
			peer.send(items(hold, [["r", ["a"]]], 1));
			await (await first).stop();
			await peer.next("follow");
			const again = f.items.watch(context);
			await peer.next("follow");
			// The old stream's root replacement (a recovery, a retirement), sent before the provider saw the unfollow.
			peer.send(items(hold, [["r", ["stale"]]]));
			await delivered();
			expect(() => f.items.value).toThrow("a followed member has a value only while something follows it");
			peer.send(items(hold, [["r", ["x"]]], 3));
			expect((await again).value).toEqual(["x"]);
		});
	});

	describe("an empty replica (none) is unseen, not an error", () => {
		it("a second reference sharing the hold before any value keeps it held: releasing the first sends no release", async () => {
			const { client, peer, feed: first } = await feed();
			const second = await client.get(Feed, {}, context);
			expect(second.state.value.kind).toBe("live");
			first.release();
			await delivered();
			expect(peer.kinds()).not.toContain("release");
			expect(second.title.value).toBe("t");
		});

		it("a loading while the first watch waits detaches and rebinds it: the next bound's value starts it", async () => {
			const { peer, hold, errors, feed: f } = await feed();
			const waiting = f.items.watch(context);
			expect((await peer.next("follow")).n).toBe(1);
			peer.send({ kind: "loading", hold });
			await delivered();
			expect(peer.closed).toBe(false);
			peer.send(boundWith(hold, ["five"], 1));
			expect((await waiting).value).toEqual(["five"]);
			expect(failures(errors)).toEqual([]);
		});

		it("a loading while the first watch waits, then a bound that has the member failed: the watch rejects", async () => {
			const { peer, hold, feed: f } = await feed();
			const waiting = f.items.watch(context).then(
				() => "opened",
				(error: ChordError) => error.message,
			);
			await peer.next("follow");
			peer.send({ kind: "loading", hold });
			await delivered();
			const error = wireError(new ChordError({ code: "unavailable", message: "items failed" }));
			peer.send({
				kind: "bound",
				holds: [
					{
						hold,
						granted: [],
						members: [{ member: TITLE, value: jsonPart("t") }],
						failed: [{ member: ITEMS, error }],
						follows: 1,
					},
				],
			});
			expect(await waiting).toBe("items failed");
		});
	});

	it("keeps no last value of a failed member once nothing follows it: its next watch rejects with the failure", async () => {
		const { peer, hold, feed: f } = await feed();
		const watching = f.items.watch(context);
		await peer.next("follow");
		peer.send(items(hold, [["r", ["a"]]], 1));
		const watch = await watching;
		const error = wireError(new ChordError({ code: "unavailable", message: "items failed" }));
		peer.send({
			kind: "state",
			holds: [{ hold, members: [], failed: [{ member: ITEMS, error }], retired: [], fresh: [] }],
		});
		await delivered();
		// Its provider's object loads again: the reference keeps the failed member with its last good value...
		peer.send({ kind: "loading", hold });
		await delivered();
		await watch.stop();
		await peer.next("follow");
		// ...until nothing follows it: followed again, it has no last value to open a watch at.
		const again = f.items.watch(context).then(
			() => "opened",
			(failure: ChordError) => failure.message,
		);
		expect(await again).toBe("items failed");
	});

	it("a released reference that watched drops its follows: the other reference's hold sends follow []", async () => {
		const { client, peer, feed: watching } = await feed();
		const other = await client.get(Feed, {}, context);
		const watch = watching.items.watch(context);
		await peer.next("follow");
		watching.release();
		expect(await peer.next("follow")).toMatchObject({ members: [], n: 2 });
		void watch.catch(() => undefined);
		expect(other.state.value.kind).toBe("live");
	});

	it("inflates no deflated part of a member it does not follow: neither a late state nor a late bound", async () => {
		const { telemetry, counts } = await metered();
		// No compression of its own: a deflated part would be inflated asynchronously, before its entry is prepared.
		const { peer, hold, feed: f } = await feed({ telemetry });
		const watching = f.items.watch(context);
		await peer.next("follow");
		peer.send(items(hold, [["r", ["a"]]], 1));
		await (await watching).stop();
		await peer.next("follow");
		const deflated = (value: unknown) =>
			new DeflatedPart(nodeCompression.deflate(new TextEncoder().encode(JSON.stringify(value))));
		// Both made before the provider saw the unfollow: validated and acknowledged, never opened.
		peer.send({
			kind: "state",
			holds: [
				{
					hold,
					members: [{ member: ITEMS, ops: deflated([["r", ["late"]]]) }],
					failed: [],
					retired: [],
					fresh: [],
				},
			],
		});
		peer.send({
			kind: "bound",
			holds: [
				{
					hold,
					granted: [],
					members: [
						{ member: ITEMS, value: deflated(["late"]) },
						{ member: TITLE, value: jsonPart("t") },
					],
					failed: [],
					follows: 1,
				},
			],
		});
		await peer.next("ack");
		await peer.next("ack");
		expect(counts()["chord.link.inflates"] ?? 0).toBe(0);
		expect(() => f.items.value).toThrow("a followed member has a value only while something follows it");
	});

	it("costs O(members) to take a wide entry of fresh starts: its inspections grow with the members, not their square", async () => {
		/** How often taking one entry that starts `width` followed members fresh reads a fresh start's member. */
		const inspections = async (width: number): Promise<number> => {
			const names = Array.from({ length: width }, (_, at) => `m${String(at).padStart(3, "0")}`);
			const Wide = remote(`app.wide${width}`, {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: Object.fromEntries(names.map((name) => [name, whileFollowed(int())])),
			});
			const { client, peer } = await rawProvider();
			const got = client.get(Wide, {}, context);
			const { hold } = await peer.next("hold");
			peer.send({ kind: "bound", holds: [{ hold, granted: [], members: [], failed: [] }] });
			const wide = await got;
			const watching = Promise.all(
				names.map((name) => (wide as Record<string, Watchable<number>>)[name]!.watch(context)),
			);
			const { members, n } = await peer.next("follow");
			// Each fresh start's member read counted where the entry is taken (after the codec decoded it).
			let reads = 0;
			const prepare = RemoteObject.prototype.prepare;
			RemoteObject.prototype.prepare = function (entry, link) {
				const fresh = entry.fresh.map(({ member, n: number }) => ({
					n: number,
					get member() {
						reads++;
						return member;
					},
				}));
				return prepare.call(this, { ...entry, fresh }, link);
			};
			try {
				peer.send({
					kind: "state",
					holds: [
						{
							hold,
							members: members.map((member) => ({ member, ops: jsonPart([["r", member]]) })),
							failed: [],
							retired: [],
							fresh: members.map((member) => ({ member, n })),
						},
					],
				});
				await delivered();
			} finally {
				RemoteObject.prototype.prepare = prepare;
			}
			expect((await watching).map((watch) => watch.value)).toEqual(members);
			await client.close(context);
			return reads;
		};
		const narrow = await inspections(48);
		const wide = await inspections(96);
		expect(wide, `${narrow} inspections at 48 members, ${wide} at 96`).toBeLessThanOrEqual(2 * narrow);
	});

	it("names what its references follow in each hold: a re-hold on a new link asks for it again", async () => {
		const { client, peer, hold, feed: f } = await feed();
		const watching = f.items.watch(context);
		await peer.next("follow");
		peer.send(items(hold, [["r", ["a"]]], 1));
		await watching;
		peer.close();
		await transported();
		const again = await rawParent(client);
		const rehold = await again.next("hold");
		expect(rehold.follows).toEqual({ members: [ITEMS], n: 1 });
	});
});
