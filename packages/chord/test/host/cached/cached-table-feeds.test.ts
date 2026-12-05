// The owner's change feed (`subscribe`) and commit feed (`self.subscribeCommit`, ERNDL-1389) of `self.cache` (split
// from `cached-table.test.ts` for the 800-line limit).

import { describe, expect, expectTypeOf, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { byEq, local, method, obj, str } from "../../../src/contracts/index.ts";
import type { ChordError } from "../../../src/data/index.ts";
import { defineFacet, type FacetHost, type StoreSelf } from "../../../src/host/index.ts";
import type { Writable } from "../../../src/state/writable.ts";
import type { TableCache } from "../../../src/store/cache/cache.ts";
import type { CachedChange, CachedTable } from "../../../src/store/cache/handle.ts";
import type { CommitChanges } from "../../../src/store/cache-commits/cache-commit.ts";
import { host as hostColumn } from "../../../src/store/columns/host-column.ts";
import { defineTable } from "../../../src/store/tables/table.ts";
import { loaded, Session } from "../../support/hosts.ts";
import { expectCollected, flushed } from "../../support/observation.ts";
import { holdNextCommit, memoryStore } from "../../support/stores.ts";
import { NoteStore, Notes } from "./cached-table-fixtures.ts";

const Tags = defineTable("tags", { version: 1, columns: { id: str() }, key: ["id"] });

/** The attempt a listener runs in: its tags cache, its `self`, and its place among the attempts that subscribed. */
type Attempt = { readonly tags: { readonly size: number }; readonly self: StoreSelf; readonly index: number };

/** What a test's listener does with each commit's changes to the notes cache. */
type Listen = (changes: readonly CachedChange<{ readonly rank: number }>[], attempt: Attempt) => void;

/** What each attempt subscribed: its removal, and the attempt's notes cache. */
type Subscribed = { readonly stop: () => void; readonly notes: { subscribe(listener: () => void): () => void } }[];

/** Serves `NoteStore` with caches of both tables; each attempt's factory subscribes `listen` to its notes cache. */
function serveNotes(h: FacetHost, listen: Listen, subscribed: Subscribed): void {
	h.serve(NoteStore, (_, self: StoreSelf) => {
		const [notes, tags] = [self.table(Notes), self.table(Tags)];
		const cachedNotes = self.cache(notes, { indexes: { byLabel: byEq("label") } });
		const cachedTags = self.cache(tags, {});
		const attempt: Attempt = { tags: cachedTags, self, index: subscribed.length };
		const stop = cachedNotes.subscribe((changes) => {
			// Typed by the cache's rows: its cached columns (every scalar one), not the JSON body.
			expectTypeOf(changes[0]!.after!.rank).toEqualTypeOf<number>();
			// @ts-expect-error the body is not cached
			void changes[0]!.after?.body;
			listen(changes, attempt);
		});
		subscribed.push({ stop, notes: cachedNotes });
		return {
			put: async ({ id, label, rank }, ctx) => {
				await self.tx(async (tx) => {
					tx.put(notes, { id, label, rank, body: { text: "" } });
					tx.put(tags, { id });
				}, ctx);
				return null;
			},
		};
	});
}

describe("the change feed", () => {
	it("tells the owner each commit's changes once every cache of the commit adopted, until its removal", async () => {
		const told: unknown[] = [];
		const subscribed: Subscribed = [];
		const listen: Listen = (changes, { tags }) =>
			told.push([changes.map(({ before, after }) => [before?.rank, after?.rank]), tags.size]);
		const { host } = await loaded((h) => serveNotes(h, listen, subscribed), { store: await memoryStore() });
		const notes = await host.get(NoteStore, {}, context);
		await notes.put({ id: "n1", label: "a", rank: 1 }, context);
		await notes.put({ id: "n1", label: "a", rank: 2 }, context);
		// The tags cache adopted the commit's tag before the notes listener ran.
		expect(told).toEqual([
			[[[undefined, 1]], 1],
			[[[1, 2]], 1],
		]);
		subscribed[0]!.stop();
		await notes.put({ id: "n2", label: "a", rank: 1 }, context);
		expect(told.length).toBe(2);
		await host.close(context);
	});

	it("a transaction inside a listener rejects reentrant; a throwing listener is reported and removed, the commit stands", async () => {
		const outcomes: Promise<string>[] = [];
		let calls = 0;
		const listen: Listen = (_changes, { self }) => {
			calls++;
			outcomes.push(
				self
					.tx(async () => null, context)
					.then(
						() => "committed",
						(error: ChordError) => `${error.code}/${error.reason}`,
					),
			);
			throw new Error("listener failed");
		};
		const subscribed: Subscribed = [];
		const { host, errors } = await loaded((h) => serveNotes(h, listen, subscribed), { store: await memoryStore() });
		const notes = await host.get(NoteStore, {}, context);
		await notes.put({ id: "n1", label: "a", rank: 1 }, context);
		expect(await Promise.all(outcomes)).toEqual(["invalid/reentrant"]);
		expect(errors).toEqual([{ kind: "listener_error", error: new Error("listener failed") }]);
		await notes.put({ id: "n2", label: "a", rank: 2 }, context);
		expect(calls).toBe(1);
		await host.close(context);
	});

	it("ends with its attempt: a restarted owner's old listener hears nothing, and its old cache refuses subscribing", async () => {
		const told: string[] = [];
		const subscribed: Subscribed = [];
		const facet = (h: FacetHost) => serveNotes(h, (_changes, { index }) => told.push(`attempt ${index}`), subscribed);
		const { host } = await loaded(facet, { store: await memoryStore() });
		const notes = await host.get(NoteStore, {}, context);
		const report = await host.reload([{ name: "@test/app", facet: defineFacet(facet) }], context);
		expect(report.objects).toEqual([{ object: "app.notes", kind: "restarted" }]);
		await flushed();
		await notes.put({ id: "n1", label: "a", rank: 1 }, context);
		// The first attempt's listener, staging's (never loaded, never told) and the successor's.
		expect(subscribed.length).toBe(3);
		expect(told).toEqual(["attempt 2"]);
		expect(() => subscribed[0]!.notes.subscribe(() => {})).toThrow(/released|ended/);
		await host.close(context);
	});
});

/** What a commit listener of `serveCommits` gets besides the commit: the attempt's caches and `self`, and its place. */
type CommitAttempt = {
	readonly notes: CachedTable<{ readonly id: string; readonly rank: number }, object>;
	readonly tags: CachedTable<{ readonly id: string }, object>;
	readonly self: StoreSelf;
	readonly index: number;
};

/** What each attempt of `serveCommits` declared: its commit listener and its notes cache. */
type Declared = { readonly listener: (commit: CommitChanges) => void; readonly notes: object }[];

/**
 * Serves `NoteStore` with caches of both tables; each attempt's factory subscribes a per-table listener to its notes
 * cache (telling `told`) and `listen` to its commits; each attempt's listener and notes cache are pushed to `declared`.
 */
function serveCommits(
	h: FacetHost,
	listen: (commit: CommitChanges, attempt: CommitAttempt) => void,
	declared: Declared = [],
	told: string[] = [],
): void {
	h.serve(NoteStore, (_, self: StoreSelf) => {
		const [notes, tags] = [self.table(Notes), self.table(Tags)];
		const cachedNotes = self.cache(notes, { indexes: { byLabel: byEq("label") } });
		const cachedTags = self.cache(tags, {});
		cachedNotes.subscribe(() => told.push("notes' listener"));
		const attempt = { notes: cachedNotes, tags: cachedTags, self, index: declared.length };
		const listener = (commit: CommitChanges) => {
			// Typed by each cache's rows.
			expectTypeOf(commit.changes(cachedNotes)[0]?.after?.rank).toEqualTypeOf<number | undefined>();
			expectTypeOf(commit.changes(cachedTags)[0]?.after?.id).toEqualTypeOf<string | undefined>();
			listen(commit, attempt);
		};
		declared.push({ listener, notes: cachedNotes });
		self.subscribeCommit(listener);
		return {
			put: async ({ id, label, rank }, ctx) => {
				await self.tx(async (tx) => {
					tx.put(notes, { id, label, rank, body: { text: "" } });
					if (id !== "untagged") tx.put(tags, { id });
				}, ctx);
				return null;
			},
		};
	});
}

/** The ids each cache of `attempt` changed in `commit`. */
function committed(commit: CommitChanges, { notes, tags }: CommitAttempt): { notes: string[]; tags: string[] } {
	const ids = (changes: readonly CachedChange<{ readonly id: string }>[]) =>
		changes.map(({ before, after }) => (after ?? before)!.id);
	return { notes: ids(commit.changes(notes)), tags: ids(commit.changes(tags)) };
}

/** Marks and flags of sessions: rows of two objects' tables that a session's host data delete removes in one commit. */
const Marks = defineTable("marks", { version: 1, columns: { id: str(), session: hostColumn(Session) }, key: ["id"] });

const Flags = defineTable("flags", { version: 1, columns: { id: str(), session: hostColumn(Session) }, key: ["id"] });

const MarkStore = local("app.marks", {
	version: 1,
	params: {},
	members: { put: method(obj({ id: str(), session: str() })) },
});

const FlagStore = local("app.flags", {
	version: 1,
	params: {},
	members: { put: method(obj({ id: str(), session: str() })) },
});

/** Serves `contract` with a cache of `table`, its commits told to `told` by the ids they removed. */
function serveSessionRows(
	h: FacetHost,
	contract: typeof MarkStore | typeof FlagStore,
	table: typeof Marks | typeof Flags,
	told: string[],
): void {
	h.serve(contract, (_, self: StoreSelf) => {
		const rows = self.table(table);
		const cached = self.cache(rows, {});
		self.subscribeCommit((commit) => {
			const removed = commit.changes(cached).filter(({ after }) => after === undefined);
			told.push(`${table.name}: ${removed.map(({ before }) => before!.id).join(",")}`);
		});
		return {
			put: async ({ id, session }, ctx) => {
				await self.tx(async (tx) => tx.put(rows, { id, session: Session({ id: session }) }), ctx);
				return null;
			},
		};
	});
}

describe("the commit feed", () => {
	it("one call per commit with every changed cache, after both adopted and the per-table listeners ran", async () => {
		const told: string[] = [];
		const listen = (commit: CommitChanges, attempt: CommitAttempt) =>
			told.push(JSON.stringify({ ...committed(commit, attempt), sizes: [attempt.notes.size, attempt.tags.size] }));
		const { host } = await loaded((h) => serveCommits(h, listen, [], told), { store: await memoryStore() });
		const notes = await host.get(NoteStore, {}, context);
		await notes.put({ id: "n1", label: "a", rank: 1 }, context);
		await notes.put({ id: "untagged", label: "a", rank: 1 }, context);
		// The same values again: no cache changed, nothing told.
		await notes.put({ id: "untagged", label: "a", rank: 1 }, context);
		expect(told).toEqual([
			"notes' listener",
			JSON.stringify({ notes: ["n1"], tags: ["n1"], sizes: [1, 1] }),
			"notes' listener",
			JSON.stringify({ notes: ["untagged"], tags: [], sizes: [2, 1] }),
		]);
		await host.close(context);
	});

	it("a transaction inside it rejects reentrant; a throwing listener is reported and removed, the commit stands", async () => {
		const outcomes: Promise<string>[] = [];
		let calls = 0;
		const listen = (_commit: CommitChanges, { self }: CommitAttempt) => {
			calls++;
			outcomes.push(
				self
					.tx(async () => null, context)
					.then(
						() => "committed",
						(error: ChordError) => `${error.code}/${error.reason}`,
					),
			);
			throw new Error("listener failed");
		};
		const { host, errors } = await loaded((h) => serveCommits(h, listen), { store: await memoryStore() });
		const notes = await host.get(NoteStore, {}, context);
		await notes.put({ id: "n1", label: "a", rank: 1 }, context);
		expect(await Promise.all(outcomes)).toEqual(["invalid/reentrant"]);
		expect(errors).toEqual([{ kind: "listener_error", error: new Error("listener failed") }]);
		await notes.put({ id: "n2", label: "a", rank: 2 }, context);
		expect(calls).toBe(1);
		await host.close(context);
	});

	it("ends with its attempt: a restart's old listener hears nothing and is let go of, staging's is inert", async () => {
		const told: number[] = [];
		const declared: Declared = [];
		const facet = (h: FacetHost) => serveCommits(h, (_commit, { index }) => told.push(index), declared);
		const { host } = await loaded(facet, { store: await memoryStore() });
		const notes = await host.get(NoteStore, {}, context);
		await notes.put({ id: "n1", label: "a", rank: 1 }, context);
		const report = await host.reload([{ name: "@test/app", facet: defineFacet(facet) }], context);
		expect(report.objects).toEqual([{ object: "app.notes", kind: "restarted" }]);
		await flushed();
		await notes.put({ id: "n2", label: "a", rank: 2 }, context);
		// The first attempt's listener, staging's (declared, never told) and the successor's.
		expect(declared.length).toBe(3);
		expect(told).toEqual([0, 2]);
		// The ended attempt's cache, still held here, holds its listener no more.
		const kept = declared[0]!.notes;
		const collected = new WeakRef(declared[0]!.listener);
		declared.splice(0, 2);
		await expectCollected(collected);
		expect(kept).toBeDefined();
		await host.close(context);
	});

	it("a listener declared before the object's caches is told", async () => {
		const told: string[] = [];
		const { host } = await loaded(
			(h) =>
				h.serve(NoteStore, (_, self: StoreSelf) => {
					const notes = self.table(Notes);
					let cached: CachedTable<{ readonly id: string }, object> | undefined;
					self.subscribeCommit((commit) => told.push(...commit.changes(cached!).map(({ after }) => after!.id)));
					cached = self.cache(notes, {});
					return {
						put: async ({ id, label, rank }, ctx) => {
							await self.tx(async (tx) => tx.put(notes, { id, label, rank, body: { text: "" } }), ctx);
							return null;
						},
					};
				}),
			{ store: await memoryStore() },
		);
		const notes = await host.get(NoteStore, {}, context);
		await notes.put({ id: "n1", label: "a", rank: 1 }, context);
		expect(told).toEqual(["n1"]);
		await host.close(context);
	});

	for (const withCache of [true, false]) {
		const name = `a listener is let go of with its attempt, its table handle still held (${withCache ? "with" : "without"} a cache)`;
		it(name, async () => {
			const Rows = defineTable("rows", { version: 1, columns: { id: str() }, key: ["id"] });
			const Thing = local("app.thing", { version: 1, params: {}, members: { put: method(str()) } });
			let table: object | undefined;
			let first: WeakRef<object> | undefined;
			const setup = (h: FacetHost) =>
				h.serve(Thing, (_, self: StoreSelf) => {
					const rows = self.table(Rows);
					table ??= rows;
					const listener = () => {};
					first ??= new WeakRef(listener);
					self.subscribeCommit(listener);
					if (withCache) self.cache(rows, {});
					return {
						put: async (id, ctx) => {
							await self.tx(async (tx) => tx.put(rows, { id }), ctx);
							return null;
						},
					};
				});
			const { host } = await loaded(setup, { store: await memoryStore() });
			const thing = await host.get(Thing, {}, context);
			await thing.put("before", context);
			const report = await host.reload([{ name: "@test/app", facet: defineFacet(setup) }], context);
			expect(report.objects).toEqual([{ object: "app.thing", kind: "restarted" }]);
			await thing.put("after", context);
			await host.close(context);
			await expectCollected(first!);
			expect(table).toBeDefined();
		});
	}

	it("a restart during the old attempt's last commit: staging hears nothing, the old listener then the successor's", async () => {
		const store = await memoryStore();
		const trace: string[] = [];
		let attempts = 0;
		const staged = Promise.withResolvers<void>();
		let signal: Writable<string> | undefined;
		const setup = (h: FacetHost) =>
			h.serve(NoteStore, (_, self: StoreSelf) => {
				const at = ++attempts;
				trace.push(`factory ${at}`);
				const notes = self.table(Notes);
				const written = self.writable("initial");
				signal ??= written;
				self.subscribeCommit((commit) => {
					trace.push(`listener ${at}: ${commit.changes(cached).length}`);
					written.set(`commit ${at}`);
				});
				const cached = self.cache(notes, {});
				cached.subscribe(() => written.set(`table ${at}`));
				// The second factory run is the reload's staging.
				if (at === 2) staged.resolve();
				return {
					put: async ({ id, label, rank }, ctx) => {
						await self.tx(async (tx) => tx.put(notes, { id, label, rank, body: { text: "" } }), ctx);
						return null;
					},
				};
			});
		const { host, errors } = await loaded(setup, { store, reloadDrainTimeout: 4000 });
		const notes = await host.get(NoteStore, {}, context);
		const watch = await signal!.watch(context);
		const frames: string[] = [];
		watch.start(async (call) => {
			if (call.kind === "value") frames.push(call.value);
		});
		await flushed();
		frames.length = 0;
		// The old attempt's last commit is admitted and held while the reload stages the new code.
		const hold = holdNextCommit(store);
		const write = notes.put({ id: "old", label: "a", rank: 1 }, context);
		await hold.entered;
		const reloading = host.reload([{ name: "@test/app", facet: defineFacet(setup) }], context);
		try {
			await staged.promise;
		} finally {
			hold.release();
		}
		await write;
		await reloading;
		await notes.put({ id: "new", label: "a", rank: 2 }, context);
		await flushed();
		expect(errors).toEqual([]);
		expect(trace).toEqual(["factory 1", "factory 2", "listener 1: 1", "factory 3", "listener 3: 1"]);
		// The table listener's write and the commit listener's are one frame: the commit's.
		expect(frames).toEqual(["commit 1"]);
		await host.close(context);
	});

	for (const owners of [4, 8, 16]) {
		it(`a host data delete across ${owners} owners reads each changed cache's owner once, each told with every cache emptied`, async () => {
			const Rows = defineTable("rows", {
				version: 1,
				columns: { id: str(), session: hostColumn(Session) },
				key: ["id"],
			});
			const types = Array.from({ length: owners }, (_, at) =>
				local(`app.owner${at}`, { version: 1, params: {}, members: { put: method(str()) } }),
			);
			const caches: TableCache[] = [];
			const seen: number[][] = [];
			let deleting = false;
			const setup = (h: FacetHost) => {
				for (const [at, type] of types.entries()) {
					h.serve(type, (_, self: StoreSelf) => {
						const rows = self.table(Rows);
						// Every handle `self.cache` gives is a `TableCache`.
						caches[at] = self.cache(rows, {}) as unknown as TableCache;
						self.subscribeCommit(() => {
							if (deleting) seen.push(caches.map((cache) => cache.size));
						});
						return {
							put: async (id, ctx) => {
								await self.tx(async (tx) => tx.put(rows, { id, session: Session({ id: "S1" }) }), ctx);
								return null;
							},
						};
					});
				}
			};
			const { host, errors } = await loaded(setup, { store: await memoryStore() });
			for (const type of types) await (await host.get(type, {}, context)).put("row", context);
			let reads = 0;
			for (const cache of caches) {
				const { commits } = cache;
				Object.defineProperty(cache, "commits", {
					get: () => {
						reads++;
						return commits;
					},
				});
			}
			deleting = true;
			await host.deleteHostData(Session({ id: "S1" }), context);
			expect(errors).toEqual([]);
			expect(seen).toEqual(Array.from({ length: owners }, () => Array<number>(owners).fill(0)));
			expect(reads).toBe(owners);
			await host.close(context);
		});
	}

	it("a host data delete changing two objects' caches tells each object once", async () => {
		const told: string[] = [];
		const setup = (h: FacetHost) => {
			serveSessionRows(h, MarkStore, Marks, told);
			serveSessionRows(h, FlagStore, Flags, told);
		};
		const { host } = await loaded(setup, { store: await memoryStore() });
		const [marks, flags] = [await host.get(MarkStore, {}, context), await host.get(FlagStore, {}, context)];
		await marks.put({ id: "m1", session: "S1" }, context);
		await marks.put({ id: "m2", session: "S1" }, context);
		await flags.put({ id: "f1", session: "S1" }, context);
		await flags.put({ id: "f2", session: "S2" }, context);
		told.length = 0;
		await host.deleteHostData(Session({ id: "S1" }), context);
		expect(told.sort()).toEqual(["flags: f1", "marks: m1,m2"]);
		await host.close(context);
	});
});
