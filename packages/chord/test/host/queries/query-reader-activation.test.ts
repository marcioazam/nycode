// A query reader around its activation (ERNDL-1242): a shared read's loads, a reader armed after activation, its
// pause, its first read, and arguments that fail and recover (split from `query-reader.test.ts`, 800-line limit).

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { arr, bool, int, local, method, obj, queries, str, whileFollowed } from "../../../src/contracts/index.ts";
import { ChordError } from "../../../src/data/index.ts";
import { createHost, defineFacet } from "../../../src/host/index.ts";
import type { Source } from "../../../src/state/internal.ts";
import { SharedRead } from "../../../src/store/live-reads/shared-read.ts";
import { query } from "../../../src/store/queries/query.ts";
import { Read } from "../../../src/store/reads/read.ts";
import { defineTable } from "../../../src/store/tables/table.ts";
import type { TestPrincipal } from "../../support/hosts.ts";
import { flushed, instancesOf } from "../../support/observation.ts";
import { memoryStore } from "../../support/stores.ts";
import { Store as FollowedStore, followedWorld, serveFollowed } from "../fixtures/worlds/followed.ts";
import { Note, serveTagged, serveTags, TaggedNotes, TagSet, TagStore } from "./query-reader-fixtures.ts";

describe("a shared read's loads (review round 2, Astra)", () => {
	for (const end of ["its last reader leaving", "its provider retiring"] as const) {
		it(`two overlapping loads are both aborted at ${end}: a late failure of the older one fails no store`, async () => {
			const store = await memoryStore();
			const host = createHost({ store, onError: () => {} });
			const made = instancesOf(SharedRead, "subscribe");
			const Held = local("test.held-tagged", {
				version: 1,
				params: { key: str() },
				members: { notes: obj({ rows: arr(Note), more: bool() }) },
			});
			const plugins = [
				{
					name: "@test/tagged",
					facet: defineFacet((h) => {
						serveTagged(h);
						h.serve(Held, (_, self) => ({
							notes: self.liveQuery(self.get(TaggedNotes, {}).notes.tagged, { tag: "different" }, { first: 5 }),
						}));
					}),
				},
				{ name: "@test/tags", facet: defineFacet(serveTags) },
			];
			const fetch = Read.prototype.fetch;
			const held = Promise.withResolvers<void>();
			const entered = Promise.withResolvers<void>();
			try {
				await host.load(plugins, context);
				const tags = await host.get(TagStore, {}, context);
				const view = await host.get(Held, { key: "one" }, context);
				const read = made.at(-1)!.deref()!;
				const signals: (AbortSignal | undefined)[] = [];
				Read.prototype.fetch = async function (this: Read, ...args: Parameters<Read["fetch"]>) {
					if (this.plan.query !== read.query.spec.query) return fetch.apply(this, args);
					signals.push(args[1].abortSignal);
					const first = signals.length === 1;
					const run = await fetch.apply(this, args);
					if (first) {
						entered.resolve();
						await held.promise;
						throw new Error("delayed old SELECT");
					}
					return run;
				};
				// The tags' table is held and ready twice: two loads of the read, the first one still running.
				const table = store.reads.get(TagSet.name)!.table;
				store.reads.hold(table);
				store.reads.ready(table);
				await entered.promise;
				store.reads.hold(table);
				store.reads.ready(table);
				await flushed();
				expect(signals).toHaveLength(2);
				if (end === "its provider retiring") store.reads.retire(read.query.spec.owner);
				else view.release();
				await flushed();
				expect(read.query.closed).toBe(true);
				held.resolve();
				await flushed();
				// The store is not stopped: an unrelated write commits.
				await tags.tag({ note: 12, tag: "other table" }, context);
				// The older load was aborted (the newer one had ended).
				expect(signals[0]?.aborted).toBe(true);
			} finally {
				held.resolve();
				Read.prototype.fetch = fetch;
				await host.close(context);
				await store.close(context);
			}
		});
	}
});

describe("a reader armed after activation (ERNDL-1242)", () => {
	/** A screen whose followed member reads a names read first, its arguments the list's first author. */
	const Named = local("reader.named", { version: 1, params: {}, members: { named: whileFollowed(str()) } });

	it("waits for arguments that read a followed member with no value yet, and reads once they have one", async () => {
		const world = await followedWorld();
		await world.server.reload(
			[
				{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) },
				{
					name: "@test/named",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(Named, (_params, self) => {
							const store = self.get(FollowedStore, {});
							const list = self.list("notes", [[store.notes.of, { board: "b" }]], { first: 2 });
							const first = self.derive([list.value], ([{ rows }]) => ({ authors: rows[0]?.author ?? "" }));
							const names = self.liveQuery(store.names.of, first, { first: 1 });
							// The names first: a failure of that read would be what the watch starts at.
							return { named: self.derive([names, list.value], ([found]) => found.rows[0]?.name ?? "") };
						}),
					),
				},
			],
			context,
		);
		await (await world.server.get(FollowedStore, {}, context)).add({ board: "b", id: 1, author: "ann" }, context);
		const named = await world.server.get(Named, {}, context);
		const watch = await named.named.watch(context);
		expect(watch.value).toBe("ANN");
		// No run of the names read with arguments it could not have yet: nothing failed, nothing reported.
		expect(world.errors).toEqual([]);
		await world.close();
	});
});

describe("a reader's pause (ERNDL-1242)", () => {
	/** A count of the store's notes, followed only while watched, its arguments computed from `board` (counted). */
	async function counting(board: (key: string) => { readonly board: string }) {
		const Counter = local("reader.counter", {
			version: 1,
			params: {},
			members: { n: whileFollowed(int()), change: method(str()) },
		});
		const world = await followedWorld();
		const computes = { arguments: 0 };
		const sources: { arguments?: unknown } = {};
		await world.server.reload(
			[
				{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) },
				{
					name: "@test/counter",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(Counter, (_params, self) => {
							const key = self.writable("a");
							const args = self.derive([key], ([value]) => {
								computes.arguments++;
								return board(value as string);
							});
							sources.arguments = args;
							return {
								n: self.count(self.get(FollowedStore, {}).notes.of, args),
								change: async (value) => {
									key.set(value);
									return null;
								},
							};
						}),
					),
				},
			],
			context,
		);
		await world.server.get(FollowedStore, {}, context);
		return { world, computes, sources, counter: await world.server.get(Counter, {}, context) };
	}

	it("computes nothing while paused: its arguments are neither followed nor compared, and read anew on resume", async () => {
		const { world, computes, sources, counter } = await counting((board) => ({ board }));
		const watch = await counter.n.watch(context);
		await watch.stop();
		await flushed();
		// Not even marked by them: the reader left their source's dependents.
		expect((sources.arguments as Source).dependents.size).toBe(0);
		const before = computes.arguments;
		for (const key of ["b", "c", "d"]) await counter.change(key, context);
		expect(computes.arguments).toBe(before);
		await (await world.server.get(FollowedStore, {}, context)).add({ board: "d", id: 1, author: "x" }, context);
		// Resumed, it reads what its arguments say now.
		expect((await counter.n.watch(context)).value).toBe(1);
		await world.close();
	});

	it("rejects a watch waiting for its first value with its first run's failure", async () => {
		// Arguments the schema refuses (a number for a string): the run's failure, reported as the reader's.
		const { world, counter } = await counting(() => ({ board: 99 as never }));
		await expect(counter.n.watch(context)).rejects.toMatchObject({ code: "invalid" });
		expect(world.errors.some(({ kind }) => kind === "query_failed")).toBe(true);
		await world.close();
	});

	it("forgets a failed target at its pause: the next watch reads what its arguments say then", async () => {
		const { world, computes, counter } = await counting((board) => ({ board: board === "a" ? (9 as never) : board }));
		await expect(counter.n.watch(context)).rejects.toMatchObject({ code: "invalid" });
		await flushed();
		// Paused from waiting: its arguments are neither followed nor compared any more.
		const before = computes.arguments;
		await counter.change("c", context);
		expect(computes.arguments).toBe(before);
		await counter.change("b", context);
		expect((await counter.n.watch(context)).value).toBe(0);
		await world.close();
	});
});

describe("a reader's first read after activation (ERNDL-1242)", () => {
	it("fails its member when a live provider's builder throws, whatever the error's code (by the path's state, D125)", async () => {
		const Rows = defineTable("reader_rows", { version: 1, columns: { id: int() }, key: ["id"] });
		const Provider = local("reader.provider", {
			version: 1,
			params: {},
			members: { items: queries(obj({ id: int() }), { all: obj({}) }) },
		});
		const Counter = local("reader.followed", { version: 1, params: {}, members: { n: whileFollowed(int()) } });
		const world = await followedWorld();
		let builds = 0;
		const probe = { throws: true };
		await world.server.reload(
			[
				{
					name: "@test/provider",
					facet: defineFacet<TestPrincipal>((h) => {
						h.serve(Provider, (_params, self) => ({
							items: self.queries(
								self.table(Rows),
								{ map: (row) => ({ id: row.id }), reads: ["id"] },
								{
									all: (_args: Record<string, never>) => {
										builds++;
										// Chord's own code from plugin code: the path is live, so it is no gap.
										if (probe.throws)
											throw new ChordError({ code: "not_ready", message: "the builder's own not_ready" });
										return query(Rows);
									},
								},
							),
						}));
						h.serve(Counter, (_params, self) => ({ n: self.count(self.get(Provider, {}).items.all, {}) }));
					}),
				},
			],
			context,
		);
		await world.server.get(Provider, {}, context);
		const counter = await world.server.get(Counter, {}, context);
		await expect(counter.n.watch(context)).rejects.toThrow("the builder's own not_ready");
		expect(builds).toBe(1);
		await world.close();
	});
});

describe("arguments that fail and recover (ERNDL-1242, review round 4)", () => {
	it.each([
		["a followed count, the same arguments back", true, "a", 1],
		["a plain count, the same arguments back", false, "a", 1],
		["a followed count, other arguments", true, "b", 0],
	] as const)("heal the reader: %s", async (_case, followed, back, count) => {
		// Astra: the arguments read last stayed remembered across the failure, so the same ones coming back looked unchanged.
		const Counter = local("reader.recovering", {
			version: 1,
			params: {},
			members: { n: followed ? whileFollowed(int()) : int(), board: method(str()) },
		});
		const world = await followedWorld();
		await world.server.reload(
			[
				{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) },
				{
					name: "@test/counter",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(Counter, (_params, self) => {
							const board = self.writable("a");
							const args = self.derive([board], ([value]) => {
								if (value === "fail") throw new Error("bad arguments source");
								return { board: value };
							});
							return {
								n: self.count(self.get(FollowedStore, {}).notes.of, args),
								board: async (value) => {
									board.set(value);
									return null;
								},
							};
						}),
					),
				},
			],
			context,
		);
		const store = await world.server.get(FollowedStore, {}, context);
		await store.add({ board: "a", id: 1, author: "1" }, context);
		const counter = await world.server.get(Counter, {}, context);
		const watch = await counter.n.watch(context);
		expect(watch.value).toBe(1);
		await counter.board("fail", context);
		await flushed();
		expect(() => counter.n.value).toThrow("bad arguments source");
		await counter.board(back, context);
		await flushed();
		expect(counter.n.value).toBe(count);
		await watch.stop();
		counter.release();
		await world.close();
	});
});
