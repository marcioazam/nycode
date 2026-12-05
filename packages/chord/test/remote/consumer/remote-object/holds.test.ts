// Holds over the parent link, retired members, wide state frames, granted sets, snapshots, transient failures and GC.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, method, remote, str } from "../../../../src/contracts/index.ts";
import { currentVersion } from "../../../../src/contracts/internal.ts";
import { PluginError } from "../../../../src/data/index.ts";
import { createHost, defineFacet, type HostError } from "../../../../src/host/index.ts";
import { resolveWatchable } from "../../../../src/host/reference/reference/member-handles.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart, wireError } from "../../../../src/link/internal.ts";
import { RemoteObject } from "../../../../src/remote/consumer/remote-object.ts";
import { constant } from "../../../../src/state/index.ts";
import { Server } from "../../../support/hosts.ts";
import {
	bindHold,
	bindNext,
	EDITOR,
	forEachCodec,
	grantOf,
	linked,
	NOTES_GRANTED,
	Notes,
	RawPeer,
	rawProvider,
	serveNotes,
	testCodec,
	tickLabel,
	transported,
	wireNames,
} from "../../../support/links.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	fakeTimers,
	framesOf,
	instancesOf,
	rejection,
} from "../../../support/observation.ts";
import { waitLive } from "../../../support/test-contracts.ts";
import { Counter } from "./remote-object-test-support.ts";

forEachCodec(() => {
	describe("a hold over the parent link", () => {
		it("reject a broken failure at once", async () => {
			const Broken = remote("app.broken", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { n: int() },
			});
			const { client } = await linked((h) =>
				h.serve(Broken, () => {
					throw new Error("factory threw");
				}),
			);
			expect(await rejection(client.get(Broken, {}, context, { readyTimeout: 5_000 }))).toEqual({
				code: "unavailable",
				message: "app.broken: factory threw",
			});
		});

		it("gone: the reference ends, its pending calls reject with the error", async () => {
			const { client, peer } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer);
			const notes = await got;
			const watch = await notes.notes.watch(context);
			const call = notes.wait(context);
			await peer.next("call");
			peer.send({
				kind: "gone",
				hold,
				error: { kind: "chord", error: { code: "released", reason: "ended", message: "app.notes(S1): ended" } },
			});
			expect(await rejection(call)).toEqual({ code: "released", reason: "ended", message: "app.notes(S1): ended" });
			expect(await watch.closed).toEqual({ kind: "ended" });
			expect(() => notes.count.value).toThrow("app.notes(S1): ended");
		});

		it("two references from one host with one key share one hold; another key is another hold", async () => {
			const { client, peer } = await rawProvider();
			const first = client.get(Notes, { session: "S1" }, context);
			const second = client.get(Notes, { session: "S1" }, context);
			const other = client.get(Notes, { session: "S2" }, context);
			expect(await bindNext(peer)).toBe(0);
			expect(await bindNext(peer)).toBe(1);
			await Promise.all([first, second, other]);
			expect(peer.kinds().filter((kind) => kind === "hold")).toEqual([]);
		});

		it("a member failure fails only that replica: reads throw it, its watch gets a failure call and stays open; the others update", async () => {
			const { client, peer } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer);
			const notes = await got;
			const count = changesOf(await notes.count.watch(context));
			const list = framesOf(await notes.notes.watch(context));
			const failed = [{ member: EDITOR.state.count!, error: wireError(new PluginError("derive", "count threw")) }];
			const members = [{ member: EDITOR.state.notes!, ops: jsonPart([["p", [], 0, 0, [{ text: "a" }]]]) }];
			peer.send({ kind: "state", holds: [{ hold, members, failed, retired: [], fresh: [] }] });
			await delivered();
			expect(count).toEqual([{ kind: "failed", error: expect.objectContaining({ code: "derive" }) }]);
			expect(list).toEqual([[[{ text: "a" }], [["p", [], 0, 0, [{ text: "a" }]]]]]);
			expect(() => notes.count.value).toThrow("count threw");
			// The provider's derive healed: its next value is a root replacement, in the same hold.
			const healed = [{ member: EDITOR.state.count!, ops: jsonPart([["r", 1]]) }];
			peer.send({ kind: "state", holds: [{ hold, members: healed, failed: [], retired: [], fresh: [] }] });
			await delivered();
			expect(notes.count.value).toBe(1);
			expect(count.at(-1)).toEqual({ kind: "value", value: 1, ops: [["r", 1]], retired: false });
		});
	});

	describe("retired members", () => {
		it("reach the replicas' watches with the flag: with the member's ops, or alone", async () => {
			const { client, peer } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer, [{ text: "a" }]);
			const notes = await got;
			const list = changesOf(await notes.notes.watch(context));
			const count = changesOf(await notes.count.watch(context));
			const members = [{ member: EDITOR.state.notes!, ops: jsonPart([["r", []]]) }];
			const retired = [EDITOR.state.notes!, EDITOR.state.count!];
			peer.send({ kind: "state", holds: [{ hold, members, failed: [], retired, fresh: [] }] });
			await delivered();
			expect(list).toEqual([{ kind: "value", value: [], ops: [["r", []]], retired: true }]);
			expect(count).toEqual([{ kind: "value", value: 1, ops: [], retired: true }]);
		});

		it("of a failed member wait for its next value: never read from the failed replica; the link stays open", async () => {
			const { client, peer, errors } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer, [{ text: "a" }]);
			const notes = await got;
			const count = changesOf(await notes.count.watch(context));
			const member = EDITOR.state.count!;
			const failed = [{ member, error: wireError(new PluginError("derive", "count threw")) }];
			peer.send({ kind: "state", holds: [{ hold, members: [], failed, retired: [], fresh: [] }] });
			// A retirement alone (no ops) of the failed member, then its healed value.
			peer.send({ kind: "state", holds: [{ hold, members: [], failed: [], retired: [member], fresh: [] }] });
			await delivered();
			const value = [{ member, ops: jsonPart([["r", 5]]) }];
			peer.send({ kind: "state", holds: [{ hold, members: value, failed: [], retired: [], fresh: [] }] });
			await transported();
			expect([peer.closed, notes.state.value, errors]).toEqual([false, { kind: "live" }, []]);
			expect(count).toEqual([
				{ kind: "failed", error: expect.objectContaining({ message: "count threw" }) },
				{ kind: "value", value: 5, ops: [["r", 5]], retired: true },
			]);
		});

		it.each([
			["names a member outside the grant", [7]],
			["names a member twice", [EDITOR.state.count!, EDITOR.state.count!]],
		])("that %s closes the link", async (_, retired) => {
			const { client, peer, errors } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context);
			const hold = await bindNext(peer);
			await got;
			peer.send({ kind: "state", holds: [{ hold, members: [], failed: [], retired, fresh: [] }] });
			await transported();
			expect(peer.closed).toBe(true);
			expect(errors.map(({ kind }) => kind)).toEqual(["protocol_error"]);
		});
	});

	describe("a wide state frame (review of aeceda143)", () => {
		it("costs about as much per member at 16,384 members as at 256: no scan per member", async () => {
			const costs: number[] = [];
			for (const count of [256, 16_384]) {
				const names = Array.from({ length: count }, (_, index) => `v${index.toString().padStart(5, "0")}`);
				const Wide = remote(`app.wide${count}`, {
					version: 1,
					params: {},
					hostAddress: () => Server(),
					state: Object.fromEntries(names.map((name) => [name, int()])) as Record<string, ReturnType<typeof int>>,
				});
				const { client, peer } = await rawProvider();
				try {
					const ref = client.hold(Wide, {}, context) as unknown as Record<string, { readonly value: unknown }>;
					const { hold } = await peer.next("hold");
					const values = names.map((_, member) => ({ member, value: jsonPart(1) }));
					peer.send({ kind: "bound", holds: [{ hold, granted: [], members: values, failed: [] }] });
					await transported();
					const frames = [2, 3].map((n) => ({
						kind: "state" as const,
						holds: [
							{
								hold,
								members: names.map((_, member) => ({ member, ops: jsonPart([["r", n]]) })),
								retired: [],
								fresh: [],
								failed: [],
							},
						],
					}));
					const samples: number[] = [];
					for (let run = 0; run < 14; run++) {
						const started = performance.now();
						peer.send(frames[run % 2]!);
						await transported();
						if (run >= 5) samples.push(((performance.now() - started) * 1000) / count);
						expect(ref[names[0]!]!.value).toBe((run % 2) + 2);
					}
					costs.push(samples.sort((a, b) => a - b)[4]!);
				} finally {
					await client.close(context);
				}
			}
			// A scan per member made it 10 times as much per member (18.6 against 1.9 µs).
			expect(costs[1]! / costs[0]!).toBeLessThan(3.25);
		});
	});

	describe("granted sets", () => {
		it("are shared by the remote objects of a version granted the same, and found again while one has it", async () => {
			const { client, peer } = await rawProvider();
			const a = client.hold(Notes, { session: "S1" }, context);
			await bindNext(peer);
			const b = client.hold(Notes, { session: "S2" }, context);
			await bindNext(peer);
			await transported();
			expect(grantOf(a)).toEqual(NOTES_GRANTED);
			expect(b.granted).toBe(a.granted);
			// Another grant has its own set; the first one's is found again while `b` keeps it.
			const c = client.hold(Notes, { session: "S3" }, context);
			const { hold } = await peer.next("hold");
			const members = [
				{ member: wireNames(Notes).state.notes!, value: jsonPart([]) },
				{ member: wireNames(Notes).state.count!, value: jsonPart(0) },
			];
			peer.send({ kind: "bound", holds: [{ hold, granted: wireNames(Notes).granted, members, failed: [] }] });
			await transported();
			expect(grantOf(c)).toEqual([]);
			expect(c.granted).not.toBe(a.granted);
			a.release();
			const d = client.hold(Notes, { session: "S4" }, context);
			await bindNext(peer);
			await transported();
			expect(d.granted).toBe(b.granted);
		});

		it("are kept by no version: a set goes once no binding has it", async () => {
			// A type of its own: another test's live reference granted the same would keep a set of `Notes`.
			const Granted = remote("app.granted-set", {
				version: 1,
				params: { id: str() },
				hostAddress: () => Server(),
				state: { n: int() },
				methods: { go: method() },
				ticks: { goer: { gives: ["go"] } },
			});
			const { client, peer } = await rawProvider();
			const set = await (async () => {
				const ref = client.hold(Granted, { id: "a" }, context);
				const { hold } = await peer.next("hold");
				const names = wireNames(Granted, ["goer"]);
				const members = [{ member: names.state.n!, value: jsonPart(1) }];
				peer.send({ kind: "bound", holds: [{ hold, granted: names.granted, members, failed: [] }] });
				await transported();
				expect(grantOf(ref)).toEqual(["go", "goer"]);
				const set = new WeakRef(ref.granted);
				ref.release();
				await transported();
				return set;
			})();
			await expectCollected(set);
		});

		it("keep no table of a version gone meanwhile when an app keeps a set (review of d806bd7a4)", async () => {
			// Watches the insertions into the version's table only: it keeps neither the table nor its slots.
			const tables: WeakRef<object>[] = [];
			const set = Map.prototype.set;
			Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
				const held = value instanceof WeakRef ? value.deref() : undefined;
				if (typeof key === "number" && held instanceof Set && held.has("home")) tables.push(new WeakRef(this));
				return set.call(this, key, value);
			};
			let kept: { readonly version: WeakRef<object>; readonly granted: ReadonlySet<string> };
			try {
				kept = await (async () => {
					const Homed = remote("app.released-version", {
						version: 1,
						params: {},
						hostAddress: () => Server(),
						state: { n: int() },
						ticks: { home: { label: tickLabel("home") } },
					});
					const version = new WeakRef(currentVersion(Homed));
					const { client, peer } = await rawProvider();
					const ref = client.hold(Homed, {}, context);
					const { hold } = await peer.next("hold");
					peer.send({
						kind: "bound",
						holds: [{ hold, granted: [0], members: [{ member: 0, value: "1" }], failed: [] }],
					});
					await waitLive(ref);
					const granted = ref.granted;
					ref.release();
					await transported();
					await client.close(context);
					return { version, granted };
				})();
			} finally {
				Map.prototype.set = set;
			}
			expect(tables).toHaveLength(1);
			await expectCollected(kept.version);
			await expectCollected(...tables);
			expect([...kept.granted]).toEqual(["home"]);
		});

		it("keep no slot or registration of a version gone meanwhile, while an app keeps every set (review of 46aeaa1e0)", async () => {
			const tables: WeakRef<object>[] = [];
			const slots: WeakRef<object>[] = [];
			const set = Map.prototype.set;
			// Watches the insertions into the version's table only: it keeps neither the table nor its slots.
			Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
				const held = value instanceof WeakRef ? value.deref() : undefined;
				if (
					typeof key === "number" &&
					held instanceof Set &&
					[...held].some((name) => `${name}`.startsWith("kept"))
				) {
					tables.push(new WeakRef(this));
					slots.push(new WeakRef(value as object));
				}
				return set.call(this, key, value);
			};
			let kept: { readonly version: WeakRef<object>; readonly sets: ReadonlySet<string>[] };
			try {
				kept = await (async () => {
					const Kept = remote("app.kept-sets", {
						version: 1,
						params: {},
						hostAddress: () => Server(),
						state: { n: int() },
						ticks: {
							kept0: { label: tickLabel("kept0") },
							kept1: { label: tickLabel("kept1") },
							kept2: { label: tickLabel("kept2") },
							kept3: { label: tickLabel("kept3") },
							kept4: { label: tickLabel("kept4") },
						},
					});
					const { client, peer } = await rawProvider();
					const ref = client.hold(Kept, {}, context);
					const { hold } = await peer.next("hold");
					const sets: ReadonlySet<string>[] = [];
					for (let mask = 1; mask < 32; mask++) {
						const granted = [0, 1, 2, 3, 4].filter((index) => (mask & (1 << index)) !== 0);
						peer.send({
							kind: "bound",
							holds: [{ hold, granted, members: [{ member: 0, value: "1" }], failed: [] }],
						});
						await transported();
						await waitLive(ref);
						sets.push(ref.granted);
					}
					ref.release();
					await transported();
					await client.close(context);
					return { version: new WeakRef(currentVersion(Kept)), sets };
				})();
			} finally {
				Map.prototype.set = set;
			}
			expect(slots).toHaveLength(31);
			await expectCollected(kept.version);
			await expectCollected(...tables);
			await expectCollected(...slots);
			expect(kept.sets.at(-1)!.size).toBe(5);
		});

		it("leave no slot of a collected set while the version lives (review of 9b548ea93)", async () => {
			const Flagged = remote("app.granted-slots", {
				version: 1,
				params: { id: str() },
				hostAddress: () => Server(),
				state: { n: int() },
				ticks: {
					f0: { label: tickLabel("f0") },
					f1: { label: tickLabel("f1") },
					f2: { label: tickLabel("f2") },
					f3: { label: tickLabel("f3") },
					f4: { label: tickLabel("f4") },
				},
			});
			const { client, peer } = await rawProvider();
			// Watches the cache's insertions only: it keeps neither the map, the slot nor its set.
			const slots: WeakRef<WeakRef<ReadonlySet<string>>>[] = [];
			const set = Map.prototype.set;
			Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
				const held = value instanceof WeakRef ? value.deref() : undefined;
				if (typeof key === "number" && held instanceof Set && [...held][0]?.startsWith("f")) {
					slots.push(new WeakRef(value as WeakRef<ReadonlySet<string>>));
				}
				return set.call(this, key, value);
			};
			const sets: WeakRef<ReadonlySet<string>>[] = [];
			try {
				await (async () => {
					const ref = client.hold(Flagged, { id: "a" }, context);
					const { hold } = await peer.next("hold");
					for (let mask = 1; mask <= 31; mask++) {
						const granted = [0, 1, 2, 3, 4].filter((index) => (mask & (1 << index)) !== 0);
						const members = [{ member: 0, value: "1" }];
						peer.send({ kind: "bound", holds: [{ hold, granted, members, failed: [] }] });
						await transported();
						expect([...ref.granted]).toEqual(granted.map((index) => `f${index}`));
						sets.push(new WeakRef(ref.granted));
					}
					ref.release();
					await transported();
				})();
			} finally {
				Map.prototype.set = set;
			}
			expect(slots).toHaveLength(31);
			await expectCollected(...sets);
			await expectCollected(...slots);
			expect(Flagged.version).toBe(1);
		});
	});

	describe("a snapshot", () => {
		it.each([
			["misses a member", [{ member: EDITOR.state.notes!, value: "[]" }], EDITOR.granted],
			[
				"names a member twice",
				[
					{ member: EDITOR.state.notes!, value: "[]" },
					{ member: EDITOR.state.notes!, value: "[]" },
					{ member: EDITOR.state.count!, value: "0" },
				],
				EDITOR.granted,
			],
			["names a member outside the binding", [{ member: 7, value: "0" }], EDITOR.granted],
			["grants a name outside the version", [], [5]],
		])("that %s closes the link; the reference stays loading", async (_, members, granted) => {
			const { client, peer, errors } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			peer.send({ kind: "bound", holds: [{ hold, granted, members, failed: [] }] });
			await transported();
			expect(peer.closed).toBe(true);
			expect(errors.map(({ kind }) => kind)).toEqual(["protocol_error"]);
			expect(notes.state.value).toEqual({ kind: "loading" });
			expect(grantOf(notes)).toEqual([]);
		});
	});

	describe("transient failures over a link", () => {
		fakeTimers();

		it("are waited through; the deadline rejects with the last cause and releases the hold", async () => {
			const Flaky = remote("app.flaky", {
				version: 1,
				params: { id: int() },
				hostAddress: () => Server(),
				state: { n: int() },
			});
			const opens: string[] = [];
			const { client } = await linked((h) =>
				h.serve(Flaky, ({ id }, _principal, self) => {
					self.open(
						async (ctx) => {
							opens.push(`open ${opens.length + 1}`);
							if (opens.length === 1) throw new Error("offline");
							await new Promise((resolve) => ctx.abortSignal?.addEventListener("abort", resolve));
							opens.push("aborted");
						},
						() => {},
					);
					return { n: constant(id) };
				}),
			);
			const got = rejection(client.get(Flaky, { id: 1 }, context, { readyTimeout: 1_500 }));
			await transported();
			await vi.advanceTimersByTimeAsync(1_000);
			await transported();
			expect(opens).toEqual(["open 1", "open 2"]);
			await vi.advanceTimersByTimeAsync(500);
			expect(await got).toEqual({ code: "unavailable", message: "app.flaky(1): offline" });
			await transported();
			// The release ended the object: its pending attempt was abandoned.
			expect(opens).toEqual(["open 1", "open 2", "aborted"]);
		});
	});

	/** Every remote object bound while this file runs, weakly. */
	const remoteObjects = instancesOf(RemoteObject, "hold");

	describe("GC of a released remote reference", () => {
		it("a released reference retained by the test keeps no hold, replica or object", async () => {
			const { server, client, errors } = await linked((h) => void serveNotes(h));
			const { notes, refs } = await (async () => {
				const made = remoteObjects.length;
				const notes = await client.get(Notes, { session: "S1" }, context);
				const refs: WeakRef<object>[] = [new WeakRef(resolveWatchable(notes.notes)!), ...remoteObjects.slice(made)];
				expect(refs).toHaveLength(2);
				notes.release();
				await transported();
				return { notes, refs };
			})();
			// What the hosts reported: an error's unformatted stack would keep what threw it.
			expect(errors).toEqual({ server: [], client: [] });
			await expectCollected(...refs);
			expect([notes, server, client]).toBeDefined();
		});

		it("a failure call's error kept by the app keeps neither the replica nor the remote object", async () => {
			const Halves = remote("app.halves", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { half: int() },
				methods: { set: method(int()) },
			});
			const { server, client, errors } = await linked((h) =>
				h.serve(Halves, (_, _principal, self) => {
					const doc = self.document(Counter);
					return {
						half: self.derive([doc], ([{ n }]) => {
							// A fresh error: its stack's frames would keep what threw it.
							if (n === 2) throw new Error("half threw");
							return n / 2;
						}),
						set: async (value, ctx) => {
							await doc.change((draft) => {
								draft.n = value;
							}, ctx);
							return null;
						},
					};
				}),
			);
			const kept: unknown[] = [];
			const refs = await (async () => {
				const made = remoteObjects.length;
				const halves = await client.get(Halves, {}, context);
				const refs: WeakRef<object>[] = [new WeakRef(resolveWatchable(halves.half)!), ...remoteObjects.slice(made)];
				(await halves.half.watch(context)).start(async (call) => {
					if (call.kind === "failed") kept.push(call.error);
				});
				await halves.set(2, context);
				await transported();
				halves.release();
				await transported();
				return refs;
			})();
			expect(kept).toHaveLength(1);
			expect(errors.client).toEqual([]);
			await expectCollected(...refs);
			expect([server, client]).toBeDefined();
		});
	});

	describe("self.get of a type over the link (dependency model §3)", () => {
		it("a failed hold parks the dependent failed { waiting }: no new attempt or hold; bound wakes it", async () => {
			const View = local("app.view", { version: 1, params: {}, members: { count: int() } });
			const errors: HostError[] = [];
			const client = createHost({ onError: (error) => errors.push(error) });
			const [a, b] = memoryLinkPair();
			client.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
			const peer = new RawPeer(b);
			let factories = 0;
			const facet = defineFacet((h) =>
				h.serve(View, (_, self) => {
					factories++;
					return { count: self.get(Notes, { session: "S1" }).count };
				}),
			);
			const loading = client.load([{ name: "@test/view", facet }], context);
			const { hold } = await peer.next("hold");
			peer.send({
				kind: "failed",
				hold,
				cause: { kind: "transient", error: { kind: "chord", error: { code: "unavailable", message: "warming" } } },
			});
			// Parked on a remote blocker: its first outcome, so the start barrier is over.
			await loading;
			await transported();
			expect(errors).toEqual([]);
			const view = client.hold(View, {}, context);
			expect(view.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting", error: { message: "waiting for app.notes(S1): warming" } },
			});
			bindHold(peer, hold, [{ text: "a" }]);
			await transported();
			expect(view.state.value).toEqual({ kind: "live" });
			expect(view.count.value).toBe(1);
			expect([factories, peer.kinds().filter((kind) => kind === "hold" || kind === "release")]).toEqual([1, []]);
		});
	});

	describe("self.get through a relay whose upstream dropped (R18)", () => {
		it("a loading notice while loading changes nothing: the dependent goes on waiting and goes live when bound", async () => {
			const View = local("app.view", { version: 1, params: {}, members: { count: int() } });
			const errors: HostError[] = [];
			const client = createHost({ onError: (error) => errors.push(error) });
			const [a, b] = memoryLinkPair();
			client.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
			const peer = new RawPeer(b);
			const facet = defineFacet((h) =>
				h.serve(View, (_, self) => ({ count: self.get(Notes, { session: "S1" }).count })),
			);
			const loading = client.load([{ name: "@test/view", facet }], context);
			const { hold } = await peer.next("hold");
			// The relay's upstream link dropped before the hold was bound: a drop is not a dependency failure (audit).
			peer.send({ kind: "loading", hold });
			await transported();
			bindHold(peer, hold, [{ text: "a" }]);
			await loading;
			expect(errors).toEqual([]);
			const view = await client.get(View, {}, context);
			expect(view.count.value).toBe(1);
		});
	});

	describe("a dependent of an object failed transiently over the link", () => {
		// Timers stand still: neither the backoff window nor a readyTimeout ends while the test runs.
		fakeTimers();

		it("parks at once on the real cause when its load holds it (no wait for a timeout)", async () => {
			const Flaky = remote("app.flaky", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { n: int() },
			});
			const View = local("app.view", { version: 1, params: {}, members: { n: int() } });
			const { server, client: first } = await linked((h) =>
				h.serve(Flaky, (_, _principal, self) => {
					self.open(
						async () => {
							throw new Error("offline");
						},
						() => {},
					);
					return { n: constant(1) };
				}),
			);
			// The first client's get makes the object fail; it stays failed for its backoff window.
			const failing = first.get(Flaky, {}, context).catch(() => {});
			await transported();
			const errors: HostError[] = [];
			const second = createHost({ onError: (error) => errors.push(error) });
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			second.connect(b, { principal: { kind: "server" }, codec: testCodec() }, context);
			const facet = defineFacet((h) => h.serve(View, (_, self) => ({ n: self.get(Flaky, {}).n })));
			await second.load([{ name: "@test/view", facet }], context);
			await transported();
			expect(errors).toEqual([]);
			expect(second.hold(View, {}, context).state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting", error: { message: "waiting for app.flaky: app.flaky: offline" } },
			});
			await first.close(context);
			await failing;
		});
	});
});
