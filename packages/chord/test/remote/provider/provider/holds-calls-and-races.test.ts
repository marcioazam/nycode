// Holds and calls arriving on a link, ids, one message per commit (W1), races and local types at the provider.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { type Contract, int, local, method, obj, remote } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { constant } from "../../../../src/state/index.ts";
import type { Batch } from "../../../../src/state/internal.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import {
	EDITOR,
	forEachCodec,
	linked,
	Notes,
	partValue,
	RAW_PEER,
	RawPeer,
	rawLinked,
	serveNotes,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import { metered } from "../../../support/observation.ts";
import { addNote } from "../../../support/test-contracts.ts";
import { add, call, fail, hold, Kept, notesServer, READER, wait } from "./provider-test-support.ts";

forEachCodec(() => {
	describe("holds arriving on a link", () => {
		it("bind as the link's principal: bound with the grant and the snapshot", async () => {
			const { peer, server } = await notesServer({ kind: "guest", session: "S1" });
			await addNote(server, "S1", "a");
			hold(peer, 0, Notes, { session: "S1" });
			const [bound] = (await peer.next("bound")).holds;
			expect(bound).toMatchObject({ hold: 0, granted: READER.granted, failed: [] });
			expect(READER.named(bound!.members)).toEqual({ notes: [{ text: "a" }], count: 1 });
		});

		it.each([
			[
				"a type not served here",
				{ type: "app.nope" },
				{ code: "unavailable", message: "app.nope is not served here" },
			],
			[
				"a local type",
				{ type: "app.note-store" },
				{ code: "unavailable", message: "app.note-store is not served here" },
			],
			[
				"another version",
				{ version: 2 },
				{ code: "contract_mismatch", message: "app.notes v2 does not match the served v1" },
			],
			[
				"another fingerprint",
				{ fingerprint: "0000000000000000" },
				{ code: "contract_mismatch", message: "app.notes v1 does not match the served v1" },
			],
		])("keep %s refused, failed { waiting }", async (_, override, error) => {
			const { peer } = await notesServer();
			const { type, ...rest } = override as { type?: string };
			hold(peer, 0, { ...Notes, name: type ?? Notes.name } as Contract, { session: "S1" }, rest);
			const failed = await peer.next("failed");
			expect(failed).toMatchObject({ hold: 0, cause: { kind: "waiting", error: { kind: "chord", error } } });
			// No backoff window: an event (a publication) wakes it.
			expect(failed.retryIn).toBeUndefined();
		});

		it("refuse invalid params with a broken failed", async () => {
			const { peer } = await notesServer();
			hold(peer, 0, Notes, { session: 1 });
			expect(await peer.next("failed")).toMatchObject({
				cause: { kind: "broken", error: { kind: "chord", error: { code: "invalid", reason: "params" } } },
			});
		});

		it("arriving before the publication wait for it, and bind before the start barrier is over", async () => {
			const server = createHost<TestPrincipal>({
				address: Server(),
				principal: { kind: "server" },
				onError: () => {},
			});
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const peer = new RawPeer(b);
			hold(peer, 0, Notes, { session: "S1" });
			await transported();
			expect(peer.kinds()).toEqual(["hello"]);
			await server.load(
				[{ name: "@test/app", facet: defineFacet<TestPrincipal>((h) => void serveNotes(h)) }],
				context,
			);
			expect((await peer.next("bound")).holds[0]).toMatchObject({ hold: 0, granted: EDITOR.granted });
		});
	});

	describe("calls arriving on a link", () => {
		it("run as the link's principal with the child's incarnation; results and errors go back", async () => {
			const { peer, probe } = await notesServer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			call(peer, 0, 0, add, { text: "x" });
			expect(partValue((await peer.next("result")).value!)).toBe(1);
			call(peer, 1, 0, fail, { how: "plugin" });
			expect((await peer.next("error")).error).toEqual({
				kind: "plugin",
				code: "quota",
				message: "too many",
				details: { limit: 1 },
			});
			call(peer, 2, 0, wait);
			await transported();
			expect(probe.waits[0]).toMatchObject({ principal: { kind: "owner" }, incarnation: RAW_PEER });
		});

		it("outside the binding's grant cannot be named: an index past its methods, forged at the wire, closes the link", async () => {
			const { peer, errors } = await notesServer({ kind: "guest", session: "S1" });
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			// The reader grant has one method, `wait`; the editor's `add` has no index in it.
			call(peer, 0, 0, Object.keys(READER.methods).length, { text: "x" });
			await transported();
			expect(peer.closed).toBe(true);
			expect(errors).toMatchObject([{ kind: "protocol_error", error: { message: "hold 0: no method 1" } }]);
		});

		it("check their arguments", async () => {
			const { peer } = await notesServer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			call(peer, 0, 0, add, { text: "x", extra: 1 });
			expect((await peer.next("error")).error).toMatchObject({
				kind: "chord",
				error: { code: "invalid", reason: "args" },
			});
		});

		it("before bound are refused not_ready (race 3)", async () => {
			const Slow = remote("app.slow", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { n: int() },
			});
			const { peer } = await rawLinked((h) =>
				h.serve(Slow, (_, _principal, self) => {
					self.open(
						() => new Promise(() => {}),
						() => {},
					);
					return { n: constant(1) };
				}),
			);
			hold(peer, 0, Slow, {});
			call(peer, 0, 0, 0);
			expect((await peer.next("error")).error).toMatchObject({ kind: "chord", error: { code: "not_ready" } });
		});

		it("cancelled are aborted and get no reply; a result crossing the cancel is never sent (race 1)", async () => {
			const { peer, probe } = await notesServer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			call(peer, 0, 0, wait);
			await transported();
			peer.send({ kind: "abort", call: 0 });
			await transported();
			expect(probe.waits[0]!.abortSignal?.aborted).toBe(true);
			expect(peer.kinds()).toEqual(["hello"]);
		});

		it("the late result of an aborted call neither answers nor removes a new call that reused its id", async () => {
			const Gated = remote("app.gated", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { n: int() },
				methods: { run: method(undefined, int()) },
			});
			const gates: PromiseWithResolvers<void>[] = [];
			const signals: (AbortSignal | undefined)[] = [];
			const { peer } = await rawLinked((h) =>
				h.serve(Gated, () => ({
					n: constant(0),
					run: async (ctx) => {
						signals.push(ctx.abortSignal);
						const gate = Promise.withResolvers<void>();
						gates.push(gate);
						await gate.promise;
						return 7;
					},
				})),
			);
			const run = wireNames(Gated).methods.run!;
			hold(peer, 0, Gated, {});
			await peer.next("bound");
			// Call 0, its abort, and call 0 again (a hostile or buggy peer: honest ones never reuse an id).
			call(peer, 0, 0, run);
			peer.send({ kind: "abort", call: 0 });
			call(peer, 0, 0, run);
			await transported();
			expect(gates).toHaveLength(2);
			// The first handler settles late: its result answers nobody.
			gates[0]!.resolve();
			await transported();
			expect(peer.kinds()).toEqual(["hello"]);
			// The new call is still registered: its abort reaches its handler.
			peer.send({ kind: "abort", call: 0 });
			await transported();
			expect(signals[1]?.aborted).toBe(true);
			gates[1]!.resolve();
		});
	});

	describe("ids", () => {
		it("a link ignores ids it does not know and messages for the other direction", async () => {
			const { peer, errors } = await notesServer();
			peer.send({ kind: "release", hold: 9 });
			peer.send({ kind: "abort", call: 9 });
			call(peer, 0, 9, add, { text: "x" });
			peer.send({ kind: "gone", hold: 9, error: { kind: "chord", error: { code: "released", message: "m" } } });
			await transported();
			expect(peer.closed).toBe(false);
			expect(peer.kinds()).toEqual(["hello"]);
			expect(errors).toEqual([]);
		});

		it("a hold reusing a live id closes the link", async () => {
			const { peer, errors } = await notesServer();
			hold(peer, 0, Notes, { session: "S1" });
			hold(peer, 0, Notes, { session: "S1" });
			await transported();
			expect(peer.closed).toBe(true);
			expect(errors).toMatchObject([{ kind: "protocol_error", error: { message: "hold 0: the id is in use" } }]);
		});

		it("a call reusing a live id closes the link", async () => {
			const { peer } = await notesServer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			call(peer, 0, 0, wait);
			call(peer, 0, 0, wait);
			await transported();
			expect(peer.closed).toBe(true);
		});

		it("a message the codec cannot decode closes the link", async () => {
			const { peer } = await notesServer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			peer.sendBytes(new Uint8Array([0xff, 0xff]));
			await transported();
			expect(peer.closed).toBe(true);
		});
	});

	describe("one message per link per commit (W1)", () => {
		it("three holds on one link: one state message, one part per hold, one encode each", async () => {
			const { peer, server } = await notesServer();
			for (const id of [0, 1, 2]) hold(peer, id, Notes, { session: "S1" });
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([0, 1, 2]);
			const { context: counting, counts } = await metered();
			const store = await server.get(Notes, { session: "S1" }, context);
			await store.add!({ text: "a" }, counting);
			await transported();
			const states = peer.received.filter((message) => message.kind === "state");
			expect(states).toHaveLength(1);
			expect(states[0]).toMatchObject({ holds: [{ hold: 0 }, { hold: 1 }, { hold: 2 }] });
			expect(counts()["chord.link.encodes"]).toBe(3);
			// No validation or walk of state on the provider: only the argument checks of `add` and the store's `add`.
			expect(counts()["chord.data.validations"]).toBe(2);
			expect(counts()["chord.data.walks"]).toBeUndefined();
		});

		it("a derive read between two changes of its source in one commit travels once: no protocol error, the link stays open", async () => {
			const Gauge = remote("test.gauge", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { reading: obj({ n: int() }) },
			});
			let level: { set(value: number): void } | undefined;
			let reading: { readonly value: unknown } | undefined;
			const { server, client, errors } = await linked((h) =>
				h.serve(Gauge, (_params, _principal, self) => {
					const source = self.writable(1);
					const derived = self.derive([source], ([n]) => ({ n }));
					level = source;
					reading = derived;
					return { reading: derived };
				}),
			);
			const held = await client.get(Gauge, {}, context);
			expect(held.reading.value).toEqual({ n: 1 });
			// One commit of the server: its source changes, something reads the derive (as a reference of the host that
			// keeps or binds the member in that commit does), its source changes again.
			(server as unknown as { readonly batch: Batch }).batch.commit(() => {
				level?.set(2);
				expect(reading?.value).toEqual({ n: 2 });
				level?.set(3);
			}, context);
			await transported();
			expect(errors).toEqual({ server: [], client: [] });
			expect(held.state.value).toEqual({ kind: "live" });
			expect(held.reading.value).toEqual({ n: 3 });
			held.release();
		});

		it("a derive travels with its source in the same part", async () => {
			const { peer, server } = await notesServer();
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			await addNote(server, "S1", "a");
			const state = await peer.next("state");
			expect(Object.keys(EDITOR.named(state.holds[0]!.members)).sort()).toEqual(["count", "notes"]);
		});

		it("two links: one message each; when one closes, the other keeps updating (race 8)", async () => {
			const { peer, server } = await notesServer();
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const other = new RawPeer(b);
			hold(peer, 0, Notes, { session: "S1" });
			hold(other, 0, Notes, { session: "S1" });
			await peer.next("bound");
			await other.next("bound");
			await addNote(server, "S1", "a");
			await peer.next("state");
			await other.next("state");
			peer.close();
			await transported();
			await addNote(server, "S1", "b");
			const next = await other.next("state");
			expect(Object.keys(EDITOR.named(next.holds[0]!.members)).sort()).toEqual(["count", "notes"]);
		});
	});

	describe("races at the provider", () => {
		/** Serves `Kept`, recording each factory run and each native close. */
		function serveKept(h: Parameters<Parameters<typeof rawLinked>[0]>[0], events: string[]) {
			h.serve(Kept, ({ id }, _principal, self) => {
				events.push(`factory ${id}`);
				self.open(
					async () => null,
					(_value, reason) => void events.push(`close ${reason.kind}`),
				);
				return { n: constant(id) };
			});
		}

		it("a new hold and the old one's release in one turn hand the object over without ending it (R18)", async () => {
			const events: string[] = [];
			const { peer } = await rawLinked((h) => serveKept(h, events));
			hold(peer, 0, Kept, { id: 1 });
			await peer.next("bound");
			hold(peer, 1, Kept, { id: 1 });
			peer.send({ kind: "release", hold: 0 });
			expect((await peer.next("bound")).holds[0]).toMatchObject({ hold: 1 });
			expect(events).toEqual(["factory 1"]);
		});

		it("a hold released right after it was sent keeps no object", async () => {
			const events: string[] = [];
			const { peer } = await rawLinked((h) => serveKept(h, events));
			hold(peer, 0, Kept, { id: 1 });
			await Promise.resolve();
			peer.send({ kind: "release", hold: 0 });
			await transported();
			// The object ended: a new hold makes a new one.
			hold(peer, 1, Kept, { id: 1 });
			await peer.next("bound");
			expect(events.filter((event) => event.startsWith("factory"))).toEqual(["factory 1", "factory 1"]);
		});

		it("a hold released while it waits for load takes nothing once load resolves", async () => {
			const events: string[] = [];
			const server = createHost<TestPrincipal>({
				address: Server(),
				principal: { kind: "server" },
				onError: () => {},
			});
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const peer = new RawPeer(b);
			await transported();
			hold(peer, 0, Kept, { id: 1 });
			await Promise.resolve();
			peer.send({ kind: "release", hold: 0 });
			await transported();
			await server.load(
				[{ name: "@test/app", facet: defineFacet<TestPrincipal>((h) => serveKept(h, events)) }],
				context,
			);
			await transported();
			expect(events).toEqual([]);
		});

		it("a release while activating unholds; bound is never sent (race 6)", async () => {
			const Slow = remote("app.slow", {
				version: 1,
				params: { id: int() },
				hostAddress: () => Server(),
				state: { n: int() },
			});
			const aborted: string[] = [];
			const { peer } = await rawLinked((h) =>
				h.serve(Slow, ({ id }, _principal, self) => {
					self.open(
						(ctx) =>
							new Promise((resolve) =>
								ctx.abortSignal?.addEventListener("abort", () => resolve(aborted.push(`${id}`))),
							),
						() => {},
					);
					return { n: constant(id) };
				}),
			);
			hold(peer, 0, Slow, { id: 1 });
			await transported();
			peer.send({ kind: "release", hold: 0 });
			await transported();
			expect(aborted).toEqual(["1"]);
			expect(peer.kinds()).toEqual(["hello"]);
		});

		it("a hold while the previous instance of its identity tears down waits for it (race 7)", async () => {
			const Closing = remote("app.closing", {
				version: 1,
				params: { id: int() },
				hostAddress: () => Server(),
				state: { n: int() },
			});
			const events: string[] = [];
			let finish: () => void = () => {};
			const { peer } = await rawLinked((h) =>
				h.serve(Closing, ({ id }, _principal, self) => {
					self.open(
						async () => void events.push("open"),
						() =>
							new Promise<void>((resolve) => {
								events.push("closing");
								finish = () => {
									events.push("closed");
									resolve();
								};
							}),
					);
					return { n: constant(id) };
				}),
			);
			hold(peer, 0, Closing, { id: 1 });
			await peer.next("bound");
			peer.send({ kind: "release", hold: 0 });
			hold(peer, 1, Closing, { id: 1 });
			await transported();
			expect(events).toEqual(["open", "closing"]);
			finish();
			await peer.next("bound");
			expect(events).toEqual(["open", "closing", "closed", "open"]);
		});

		it("a commit right after the binding continues exactly from the snapshot (race 2)", async () => {
			const { peer, server } = await notesServer();
			hold(peer, 0, Notes, { session: "S1" });
			const adding = addNote(server, "S1", "a");
			const [bound] = (await peer.next("bound")).holds;
			await adding;
			await transported();
			const snapshot = EDITOR.named(bound!.members) as { notes: unknown[] };
			const states = peer.received.filter((message) => message.kind === "state");
			const added = states.flatMap((message) => (EDITOR.named(message.holds[0]!.members).notes ?? []) as unknown[]);
			expect(snapshot.notes.length + added.length).toBe(1);
		});

		it("closing a link during a batch drops its state message and releases its holds (race 9)", async () => {
			const Counter = remote("app.counter", {
				version: 1,
				params: { id: int() },
				hostAddress: () => Server(),
				state: { n: int(), seen: int() },
				methods: { bump: method() },
			});
			const N = defineDocument("n", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });
			// Called inside the batch, from a derive the hold follows.
			let during: () => void = () => {};
			const ends: string[] = [];
			const { server, errors } = await rawLinked((h) =>
				h.serve(Counter, ({ id }, _principal, self) => {
					const n = self.document(N);
					self.open(
						async () => null,
						() => void ends.push(`counter ${id} ended`),
					);
					return {
						n: self.derive([n], ([{ n }]) => n),
						seen: self.derive([n], ([{ n }]) => {
							if (n > 0) during();
							return n;
						}),
						bump: async (ctx) => {
							await n.change((draft) => void draft.n++, ctx);
							return null;
						},
					};
				}),
			);
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const peer = new RawPeer(b);
			hold(peer, 0, Counter, { id: 1 });
			await peer.next("bound");
			during = () => a.close();
			call(peer, 0, 0, 0);
			await transported();
			expect(peer.kinds()).toEqual(["hello"]);
			expect(ends).toEqual(["counter 1 ended"]);
			expect(errors).toEqual([]);
		});
	});

	describe("local types over a link", () => {
		it("never cross one: a hold naming one is not served (failed { waiting })", async () => {
			const Store = local("app.store", { version: 1, params: {}, members: { n: int() } });
			const { peer } = await rawLinked((h) => h.serve(Store, () => ({ n: constant(1) })));
			hold(peer, 0, Store, {});
			expect(await peer.next("failed")).toMatchObject({
				cause: { kind: "waiting", error: { kind: "chord", error: { code: "unavailable" } } },
			});
		});
	});
});
