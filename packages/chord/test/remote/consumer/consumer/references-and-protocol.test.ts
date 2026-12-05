// References over a link at the consumer: races, protocol errors, hold wire format, cost guards, GC, state messages, $bytes.

import { getEventListeners } from "node:events";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../../src/context/index.ts";
import { int, local, map, method, remote, str } from "../../../../src/contracts/index.ts";
import { PluginError } from "../../../../src/data/index.ts";
import { createHost, defineFacet, type HostError } from "../../../../src/host/index.ts";
import { resolveWatchable } from "../../../../src/host/reference/reference/member-handles.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart, wireError } from "../../../../src/link/internal.ts";
import { RemoteObject } from "../../../../src/remote/consumer/remote-object.ts";
import { SERVER_ADDRESS, Server } from "../../../support/hosts.ts";
import {
	assertGranted,
	bindNext,
	EDITOR,
	forEachCodec,
	grantOf,
	linked,
	NOTES_EDITS,
	Notes,
	RawPeer,
	rawProvider,
	serveNotes,
	testCodec,
	transported,
} from "../../../support/links.ts";
import { expectCollected, framesOf, instancesOf, metered, rejection } from "../../../support/observation.ts";
import { addNote } from "../../../support/test-contracts.ts";

/** Every remote object bound while this file runs, weakly. */
const remoteObjects = instancesOf(RemoteObject, "hold");

forEachCodec(() => {
	describe("references over a link", () => {
		it("are live and hydrated when got, with the grant of the link's principal", async () => {
			const { client, server } = await linked((h) => void serveNotes(h), {
				child: { kind: "guest", session: "S1" },
			});
			await addNote(server, "S1", "a");
			const notes = await client.get(Notes, { session: "S1" }, context);
			expect(grantOf(notes)).toEqual([]);
			expect(notes.notes.value).toEqual([{ text: "a" }]);
			expect(notes.count.value).toBe(1);
			const frames = framesOf(await notes.notes.watch(context));
			await addNote(server, "S1", "b");
			await transported();
			expect(frames).toEqual([[[{ text: "a" }, { text: "b" }], [["p", [], 1, 0, [{ text: "b" }]]]]]);
			expect(notes.count.value).toBe(2);
		});

		it("apply one state message as one batch: a derive over two members never sees half a commit", async () => {
			const View = local("app.view", { version: 1, params: {}, members: { pair: str() } });
			const { server } = await linked((h) => void serveNotes(h));
			const seen: string[] = [];
			const client = createHost({ onError: () => {} });
			// Connected first (W6): the view's factory references a server type.
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			client.connect(b, { principal: { kind: "server" }, codec: testCodec() }, context);
			await client.load(
				[
					{
						name: "@test/view",
						facet: defineFacet((h) =>
							h.serve(View, (_, self) => {
								const notes = self.get(Notes, { session: "S1" });
								return {
									pair: self.derive([notes.notes, notes.count], ([list, count]) => {
										seen.push(`${list.length}/${count}`);
										return `${list.length}/${count}`;
									}),
								};
							}),
						),
					},
				],
				context,
			);
			const view = await client.get(View, {}, context);
			const frames = framesOf(await view.pair.watch(context));
			await addNote(server, "S1", "a");
			await addNote(server, "S1", "b");
			await transported();
			expect(frames.map(([value]) => value)).toEqual(["1/1", "2/2"]);
			expect(seen.every((pair) => pair.split("/")[0] === pair.split("/")[1])).toBe(true);
		});

		it("call methods: results, ChordErrors, PluginErrors and other throws", async () => {
			const { client } = await linked((h) => void serveNotes(h));
			const notes = await client.get(Notes, { session: "S1" }, context);
			assertGranted(notes, NOTES_EDITS);
			expect(await notes.add({ text: "x" }, context)).toBe(1);
			const chord = await rejection(notes.fail({ how: "chord" }, context));
			expect(chord).toEqual({ code: "forbidden", message: "not yours" });
			const plugin = await notes.fail({ how: "plugin" }, context).catch((error: unknown) => error);
			expect(plugin).toBeInstanceOf(PluginError);
			expect(plugin).toMatchObject({ code: "quota", message: "too many", details: { limit: 1 } });
			expect(await notes.fail({ how: "plain" }, context).catch((error: unknown) => error)).toMatchObject({
				name: "PluginError",
				code: "internal",
				message: "plain",
			});
			expect(await rejection(notes.add({ text: 1 } as never, context))).toMatchObject({
				code: "invalid",
				reason: "args",
			});
		});

		it("carry bytes as raw segments both ways", async () => {
			const { client } = await linked((h) => void serveNotes(h));
			const notes = await client.get(Notes, { session: "S1" }, context);
			assertGranted(notes, NOTES_EDITS);
			const data = new Uint8Array([1, 2, 3]);
			const echoed = await notes.echo({ data }, context);
			expect(echoed).toBeInstanceOf(Uint8Array);
			expect([...echoed]).toEqual([1, 2, 3]);
		});

		it("cancel a call: the caller is rejected at once, the provider's handler aborted", async () => {
			let probe: ReturnType<typeof serveNotes> | undefined;
			const { client } = await linked((h) => {
				probe = serveNotes(h);
			});
			const notes = await client.get(Notes, { session: "S1" }, context);
			const { context: cancellable, cancel } = withCancel(context);
			const call = notes.wait(cancellable);
			await transported();
			cancel(new Error("user cancelled"));
			await expect(call).rejects.toThrow("user cancelled");
			await transported();
			expect(probe!.waits[0]!.abortSignal?.aborted).toBe(true);
		});

		it("listen to the caller's signal until they settle: a settled call leaves no abort listener behind", async () => {
			const { client } = await linked((h) => void serveNotes(h));
			const notes = await client.get(Notes, { session: "S1" }, context);
			const { context: cancellable, cancel } = withCancel(context);
			const signal = cancellable.abortSignal!;
			const before = getEventListeners(signal, "abort").length;
			const call = notes.add!({ text: "a" }, cancellable);
			expect(getEventListeners(signal, "abort").length).toBeGreaterThan(before);
			await call;
			expect(getEventListeners(signal, "abort")).toHaveLength(before);
			// Cancelled while in flight: rejected with the reason, its listener gone with the abort.
			const waiting = notes.wait(cancellable);
			await transported();
			cancel(new Error("stop"));
			await expect(waiting).rejects.toThrow("stop");
			expect(getEventListeners(signal, "abort")).toHaveLength(0);
		});

		it("release: pending calls reject released, the provider aborts their handlers and lets the object go", async () => {
			let probe: ReturnType<typeof serveNotes> | undefined;
			const { client } = await linked((h) => {
				probe = serveNotes(h);
			});
			const notes = await client.get(Notes, { session: "S1" }, context);
			const watch = await notes.notes.watch(context);
			const call = notes.wait(context);
			await transported();
			notes.release();
			expect(await rejection(call)).toEqual({ code: "released", message: "app.notes(S1): released" });
			expect(await watch.closed).toEqual({ kind: "ended" });
			await transported();
			expect(probe!.waits[0]!.abortSignal?.aborted).toBe(true);
			// The object ended with its last reference: a new get runs the factory again.
			await client.get(Notes, { session: "S1" }, context);
			expect(probe!.factories).toEqual(["S1 owner", "S1 owner"]);
		});

		it("a closing link rejects sent calls unavailable; references go loading, gets keep waiting", async () => {
			const { client, peer } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context);
			await bindNext(peer);
			const notes = await got;
			const call = notes.wait(context);
			const pending = client.get(Notes, { session: "S2" }, context, { readyTimeout: 50 });
			await peer.next("call");
			peer.close();
			expect(await rejection(call)).toEqual({ code: "unavailable", message: "the link closed" });
			expect(notes.state.value).toEqual({ kind: "loading" });
			expect(await rejection(pending)).toEqual({
				code: "unavailable",
				message: "app.notes(S2): did not become live within 50 ms",
			});
		});
	});

	describe("races at the consumer", () => {
		it("ignores a bound and a state for a hold it released, and a result crossing its cancel", async () => {
			const { client, peer, errors } = await rawProvider();
			const late = client.get(Notes, { session: "S1" }, context, { readyTimeout: 10 });
			const { hold } = await peer.next("hold");
			await expect(late).rejects.toThrow("did not become live");
			const members = [
				{ member: EDITOR.state.notes!, value: "[]" },
				{ member: EDITOR.state.count!, value: "0" },
			];
			peer.send({ kind: "bound", holds: [{ hold, granted: EDITOR.granted, members, failed: [] }] });
			peer.send({
				kind: "state",
				holds: [
					{
						hold,
						members: [{ member: EDITOR.state.count!, ops: jsonPart([["r", 1]]) }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			const got = client.get(Notes, { session: "S1" }, context);
			await bindNext(peer);
			const notes = await got;
			const { context: cancellable, cancel } = withCancel(context);
			const call = notes.wait(cancellable);
			const { call: id } = await peer.next("call");
			cancel(new Error("cancelled"));
			await expect(call).rejects.toThrow("cancelled");
			await peer.next("abort");
			peer.send({ kind: "result", call: id });
			await transported();
			expect(peer.closed).toBe(false);
			expect(errors).toEqual([]);
		});
	});

	describe("protocol errors at the consumer", () => {
		it.each([
			["wire ops failing Delta's checks", [{ member: EDITOR.state.count!, ops: '[["x"]]' }]],
			["a member index outside the grant", [{ member: 9, ops: '[["r",1]]' }]],
			[
				"a member twice",
				[
					{ member: EDITOR.state.count!, ops: '[["r",1]]' },
					{ member: EDITOR.state.count!, ops: '[["r",2]]' },
				],
			],
			["a member's changes that are no list", [{ member: EDITOR.state.count!, ops: "1" }]],
			["ops that are no JSON", [{ member: EDITOR.state.count!, ops: "[" }]],
			["ops that do not apply to the member", [{ member: EDITOR.state.count!, ops: '[["s",["x"],1]]' }]],
		])("close the link: %s", async (_, members) => {
			const { client, peer, errors } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer);
			const notes = await got;
			peer.send({ kind: "state", holds: [{ hold, members, failed: [], retired: [], fresh: [] }] });
			await transported();
			expect(peer.closed).toBe(true);
			expect(errors.map(({ kind }) => kind)).toEqual(["protocol_error"]);
			// Nothing of the message was applied; the reference waits for the next link.
			expect(notes.state.value).toEqual({ kind: "loading" });
			expect(notes.count.value).toBe(0);
		});

		it.each([
			["a result that is no JSON", { kind: "result", call: 0, value: "{" }],
			["a $bytes reference without its segment", { kind: "result", call: 0, value: '{"$bytes":0}', segments: [] }],
			["a malformed ChordError envelope", { kind: "error", call: 0, error: { kind: "chord", error: { code: 1 } } }],
		] as const)("reject the call and close the link on a malformed reply: %s", async (_, reply) => {
			const { client, peer, errors } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context);
			await bindNext(peer);
			const notes = await got;
			const call = notes.wait(context);
			await peer.next("call");
			peer.send(reply);
			// The text codec cannot even decode a result that is no JSON: the link closes and the call with it.
			expect(await rejection(call)).toMatchObject({ code: "unavailable" });
			expect(peer.closed).toBe(true);
			expect(errors.map(({ kind }) => kind)).toEqual(["protocol_error"]);
		});

		it("ignore a gone for a hold it does not know before reading its error (Q1)", async () => {
			const { client, peer, errors } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context);
			await bindNext(peer);
			await got;
			peer.send({ kind: "gone", hold: 9, error: { kind: "chord", error: { code: "nope" } } });
			await transported();
			expect(peer.closed).toBe(false);
			expect(errors).toEqual([]);
		});

		it("close the link on a malformed error envelope", async () => {
			const { client, peer } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			peer.send({
				kind: "failed",
				hold,
				cause: { kind: "broken", error: { kind: "chord", error: { code: "nope", message: "m" } } },
			});
			await transported();
			expect(peer.closed).toBe(true);
			expect(notes.state.value).toEqual({ kind: "loading" });
		});
	});

	describe("the wire format of a hold", () => {
		it("is the snapshot by member, then each commit's changed members with their ops", async () => {
			const { server } = await linked((h) => void serveNotes(h));
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const peer = new RawPeer(b);
			peer.send({
				kind: "hold",
				hold: 7,
				type: Notes.name,
				version: Notes.version,
				fingerprint: Notes.fingerprint,
				params: jsonPart({ session: "S1" }),
				address: SERVER_ADDRESS,
			});
			const [bound] = (await peer.next("bound")).holds;
			expect(bound!.granted).toEqual(EDITOR.granted);
			expect(EDITOR.named(bound!.members)).toEqual({ notes: [], count: 0 });
			await addNote(server, "S1", "a");
			const state = await peer.next("state");
			expect(state.holds).toMatchObject([{ hold: 7, failed: [] }]);
			expect(EDITOR.named(state.holds[0]!.members)).toEqual({
				notes: [["p", [], 0, 0, [{ text: "a" }]]],
				count: [["r", 1]],
			});
		});
	});

	describe("cost guards at the consumer", () => {
		it("applies state without validating, walking or copying it: unchanged parts stay the same objects", async () => {
			const { context: counting, counts } = await metered();
			const { server } = await linked((h) => void serveNotes(h));
			const client = createHost({ onError: () => {} });
			await client.load([], context);
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			client.connect(b, { principal: { kind: "server" }, codec: testCodec() }, counting);
			await addNote(server, "S1", "a");
			const notes = await client.get(Notes, { session: "S1" }, context);
			const first = notes.notes.value[0];
			await addNote(server, "S1", "b");
			await transported();
			expect(notes.notes.value).toEqual([{ text: "a" }, { text: "b" }]);
			expect(notes.notes.value[0]).toBe(first);
			expect(counts()["chord.data.validations"]).toBeUndefined();
			expect(counts()["chord.data.walks"]).toBeUndefined();
		});
	});

	describe("GC at the consumer", () => {
		it("a closed link retained by the test, with its host, keeps no hold, replica or released reference", async () => {
			const { client, link, refs } = await (async () => {
				const { client, peer } = await rawProvider();
				const made = remoteObjects.length;
				const got = client.get(Notes, { session: "S1" }, context);
				await bindNext(peer);
				const notes = await got;
				const refs: WeakRef<object>[] = [new WeakRef(resolveWatchable(notes.notes)!), new WeakRef(notes)];
				refs.push(...remoteObjects.slice(made));
				expect(refs).toHaveLength(3);
				peer.close();
				await transported();
				// Across the drop the host keeps the reference's object for the next link; released, nothing stays.
				notes.release();
				return { client, link: peer, refs };
			})();
			await expectCollected(...refs);
			expect([client, link]).toBeDefined();
		});
	});

	describe("one state message over several holds", () => {
		const Pair = local("app.pair", { version: 1, params: {}, members: { pair: str() } });

		/** A client whose `Pair` derives over the counts of two holds (S1, S2), both bound by a raw provider. */
		async function pair() {
			const seen: string[] = [];
			const errors: HostError[] = [];
			const client = createHost({ onError: (error) => errors.push(error) });
			const [a, b] = memoryLinkPair();
			client.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
			const peer = new RawPeer(b);
			const facet = defineFacet((h) =>
				h.serve(Pair, (_, self) => {
					const one = self.get(Notes, { session: "S1" });
					const two = self.get(Notes, { session: "S2" });
					return {
						pair: self.derive([one.count, two.count], ([x, y]) => {
							seen.push(`${x}/${y}`);
							return `${x}/${y}`;
						}),
					};
				}),
			);
			const loading = client.load([{ name: "@test/pair", facet }], context);
			await bindNext(peer);
			await bindNext(peer);
			await loading;
			const view = await client.get(Pair, {}, context);
			const frames = framesOf(await view.pair.watch(context));
			return { client, peer, seen, frames, errors, view };
		}

		it("is applied as one batch: a derive over both holds never sees half of it, a failed member included", async () => {
			const { peer, seen, frames, view } = await pair();
			const failed = [{ member: EDITOR.state.notes!, error: wireError(new PluginError("derive", "notes threw")) }];
			const count = [{ member: EDITOR.state.count!, ops: '[["r",1]]' }];
			peer.send({
				kind: "state",
				holds: [
					{ hold: 0, members: count, failed: [], retired: [], fresh: [] },
					{ hold: 1, members: count, failed, retired: [], fresh: [] },
				],
			});
			await transported();
			expect(frames.map(([value]) => value)).toEqual(["1/1"]);
			expect(seen).toEqual(["0/0", "1/1"]);
			expect(view.pair.value).toBe("1/1");
		});

		it("with a malformed later entry applies nothing and closes the link", async () => {
			const { peer, seen, frames, errors } = await pair();
			peer.send({
				kind: "state",
				holds: [
					{
						hold: 0,
						members: [{ member: EDITOR.state.count!, ops: '[["r",1]]' }],
						failed: [],
						retired: [],
						fresh: [],
					},
					{
						hold: 1,
						members: [{ member: EDITOR.state.count!, ops: '[["x"]]' }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			await transported();
			expect(frames).toEqual([]);
			expect(seen).toEqual(["0/0"]);
			expect(peer.closed).toBe(true);
			expect(errors.map(({ kind }) => kind)).toEqual(["protocol_error"]);
		});
	});

	describe("$bytes outside methods with bytes", () => {
		it("is plain data: {$bytes: 0} round-trips unchanged through a method without bytes", async () => {
			const Echo = remote("app.echo", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				methods: { echo: method(map(int()), map(int())) },
			});
			const { client } = await linked((h) => h.serve(Echo, () => ({ echo: async (args) => args })));
			const echo = await client.get(Echo, {}, context);
			expect(await echo.echo({ $bytes: 0 }, context)).toEqual({ $bytes: 0 });
		});
	});
});
