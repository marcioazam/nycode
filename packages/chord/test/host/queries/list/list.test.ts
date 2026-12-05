// Lists (slice 14 §4, test list `host/list` and 19; decision "A list is its query's rows through one end"): the rows
// from the start of the order through one end. After every published frame of randomized runs (touches, inserts,
// deletes, bulk writes, group commits) the list's value is a gapless, duplicate-free prefix of the true order, and the
// whole order when `moreAfter` is false. `more` adds only inserts; a row moving to the top is one move; a list that
// shows everything takes every row; a bulk write is in its commit's frame; other arguments switch in one frame to a
// first page; a reload keeps the end; a failed run and a `more` beside a commit lose no loaded row. A whole list
// (ERNDL-1411, no options) reads every row with no limit and follows commits as any window. The model and the earlier
// bugs: `list-model.test.ts`.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { hostKind, int, listOf, local, method, remote } from "../../../../src/contracts/index.ts";
import { applyImmutable } from "../../../../src/delta/index.ts";
import { createHost, defineFacet, type Host, type HostError } from "../../../../src/host/index.ts";
import { List } from "../../../../src/host/queries/list.ts";
import { resolveWatchable } from "../../../../src/host/reference/reference/member-handles.ts";
import type { JsonValue } from "../../../../src/json.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import type { Source, Subscriber } from "../../../../src/state/internal.ts";
import type { StagedWrite } from "../../../../src/store/commit-step/step.ts";
import { Read } from "../../../../src/store/reads/read.ts";
import { ReadPlan } from "../../../../src/store/reads/read-plan.ts";
import type { ChordStore } from "../../../../src/store/store.ts";
import type { WatchCall } from "../../../../src/watch.ts";
import { transported } from "../../../support/links.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	flushed,
	following,
	instancesOf,
} from "../../../support/observation.ts";
import { memoryStore } from "../../../support/stores.ts";
import {
	hosted,
	Item,
	ids,
	type Probe,
	Store,
	type StoreProbe,
	screenPlugin,
	serveStore,
	storePlugin,
} from "./list-fixtures.ts";

const Server = hostKind("server");

/** The screen as a client holds it over a link: the list of group "a" and `more`. */
const Board = remote("app.board", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { list: listOf(Item) },
	methods: { more: method() },
});

/** A small deterministic generator (mulberry32). */
function random(seed: number): { int(below: number): number; chance(p: number): boolean } {
	let state = seed >>> 0;
	const next = (): number => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return { int: (below) => Math.floor(next() * below), chance: (p) => next() < p };
}

describe("the invariant", () => {
	for (const seed of [1, 2, 3, 4]) {
		it(`after every frame the value is a gapless prefix of the true order (seed ${seed})`, async () => {
			const first = 5;
			const { rows, screen, close } = await hosted(first, 12);
			const r = random(seed);
			const truth = new Map<number, number>(Array.from({ length: 12 }, (_, index) => [index + 1, index + 1]));
			let clock = 100;
			let nextId = 13;
			/** The true order: newest touched first, ties by id (the key appended to the order). */
			const order = (): number[] => [...truth].sort(([a, at], [b, bt]) => bt - at || b - a).map(([id]) => id);
			const check = (step: string): void => {
				const { rows: shown, moreAfter } = screen.list.value;
				const expected = order();
				expect(ids({ rows: shown }), step).toEqual(expected.slice(0, shown.length));
				if (!moreAfter) expect(shown.length, `${step}: the whole order`).toBe(expected.length);
			};
			for (let step = 0; step < 300; step++) {
				const pending: Promise<unknown>[] = [];
				// One commit, or a group of commits queued together.
				for (let commit = r.chance(0.2) ? 3 : 1; commit > 0; commit--) {
					const kind = r.int(10);
					const live = [...truth.keys()];
					const pick = live[r.int(live.length)];
					if (kind < 4 && pick !== undefined) {
						truth.set(pick, ++clock);
						pending.push(rows.touch({ id: pick, at: clock }, context));
					} else if (kind < 6) {
						const id = nextId++;
						const at = r.chance(0.5) ? ++clock : r.int(50);
						truth.set(id, at);
						pending.push(rows.write([{ put: { id, group: "a", touched: at } }], context));
					} else if (kind < 8 && pick !== undefined) {
						truth.delete(pick);
						pending.push(rows.drop(pick, context));
					} else if (kind === 8) {
						// A bulk write of many pages' rows at once.
						const bulk = Array.from({ length: 4 * first }, () => {
							const id = nextId++;
							const at = r.chance(0.5) ? ++clock : r.int(50);
							truth.set(id, at);
							return { put: { id, group: "a", touched: at } };
						});
						pending.push(rows.write(bulk, context));
					} else pending.push(screen.more(context));
				}
				await Promise.all(pending);
				await flushed();
				check(`seed ${seed}, step ${step}`);
			}
			// Loading to the end shows the whole order.
			for (let page = 0; page < 200 && screen.list.value.moreAfter; page++) await screen.more(context);
			expect(ids(screen.list.value)).toEqual(order());
			await close();
		});
	}
});

describe("pages", () => {
	it("loads a first page, and with more only the next rows: the loaded ones are the same objects", async () => {
		const { screen, close } = await hosted(3, 8);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[8, 7, 6], true]);
		const loaded = screen.list.value.rows;
		const watch = await screen.list.watch(context);
		const calls = changesOf(watch);
		await Promise.all([screen.more(context), screen.more(context)]);
		await delivered();
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
		for (const [index, row] of loaded.entries()) expect(screen.list.value.rows[index]).toBe(row);
		// Two calls at once: both asked as they were called, one load takes both pages, one frame adds their rows.
		expect(calls.map((call) => (call.kind === "value" ? ids(call.value) : call.kind))).toEqual([
			[8, 7, 6, 5, 4, 3, 2, 1],
		]);
		watch.stop();
		await close();
	});

	it("moves a row touched in a later page to the top: one frame, no gap, no duplicate", async () => {
		const { rows, screen, close } = await hosted(3, 9);
		await screen.more(context);
		await screen.more(context);
		const watch = await screen.list.watch(context);
		const calls = changesOf(watch);
		await rows.touch({ id: 2, at: 100 }, context);
		await delivered();
		expect(ids(screen.list.value)).toEqual([2, 9, 8, 7, 6, 5, 4, 3, 1]);
		expect(calls).toHaveLength(1);
		watch.stop();
		await close();
	});

	it("a row moving between two pages sets the list once per page and publishes one frame, diffed from the value before the commit", async () => {
		const { rows, screen, close } = await hosted(3, 9);
		await screen.more(context);
		await screen.more(context);
		const before = screen.list.value as unknown as JsonValue;
		// As a link's provider side follows it: every frame in its batch, none folded (a watch folds them).
		const source = resolveWatchable(screen.list) as Source;
		const calls: WatchCall<JsonValue>[] = [];
		const subscriber: Subscriber = {
			advance: (call) => void calls.push(call),
			end: () => {},
			endAfterDelivery: () => {},
		};
		source.subscribe(subscriber);
		// Row 2 leaves the third page and enters the first: both pages adopt in one commit.
		await rows.touch({ id: 2, at: 100 }, context);
		await flushed();
		expect(calls).toHaveLength(1);
		const [call] = calls;
		if (call?.kind !== "value") throw new Error("no value call");
		expect(ids(call.value as never)).toEqual([2, 9, 8, 7, 6, 5, 4, 3, 1]);
		expect(applyImmutable(before, call.ops)).toEqual(call.value);
		source.unsubscribe(subscriber);
		await close();
	});

	it("over a link, the last row of a second page moving to the top is one state message: no protocol error, the link stays open", async () => {
		const store: ChordStore = await memoryStore();
		const errors: HostError[] = [];
		const server: Host = createHost({
			address: Server(),
			principal: { kind: "server" },
			store,
			onError: (error) => errors.push(error),
		});
		const board = defineFacet((h) =>
			h.serve(Board, (_params, _principal, self) => {
				const args = self.derive([self.writable("a")], ([group]) => ({ group }));
				const list = self.list("rows", [[self.get(Store, {}).rows.ofGroup, args]], { first: 3 });
				return { list: list.value, more: (ctx) => list.more(ctx) };
			}),
		);
		await server.load([storePlugin(), { name: "@test/board", facet: board }], context);
		const rows = await server.get(Store, {}, context);
		await rows.write(
			[1, 2, 3, 4].map((id) => ({ put: { id, group: "a", touched: id } })),
			context,
		);
		const client: Host = createHost({ onError: (error) => errors.push(error) });
		await client.load([], context);
		const [up, down] = memoryLinkPair();
		server.accept(up, { principal: { kind: "owner" } }, context);
		client.connect(down, { principal: { kind: "server" } }, context);
		const held = await following(await client.get(Board, {}, context), "list");
		await held.more(context);
		await transported();
		expect(ids(held.list.value)).toEqual([4, 3, 2, 1]);
		// The one row of the second page becomes the first row of the first.
		await rows.touch({ id: 1, at: 100 }, context);
		await transported();
		expect(errors).toEqual([]);
		expect(held.state.value).toEqual({ kind: "live" });
		expect(ids(held.list.value)).toEqual([1, 4, 3, 2]);
		held.release();
		await client.close(context);
		await server.close(context);
		await store.close(context);
	});

	it("takes a row behind it while it shows every row (empty, short and exactly full); with an end, it waits", async () => {
		for (const seed of [0, 2, 3]) {
			const { rows, screen, close } = await hosted(3, seed);
			expect([ids(screen.list.value).length, screen.list.value.moreAfter]).toEqual([seed, false]);
			// A row behind everything shown (the order is descending: the oldest touch is last).
			await rows.write([{ put: { id: 50, group: "a", touched: 0 } }], context);
			expect([ids(screen.list.value).at(-1), screen.list.value.moreAfter]).toEqual([50, false]);
			await close();
		}
		// A list with an end: a row behind it is not shown until `more`.
		const { rows, screen, close } = await hosted(3, 4);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[4, 3, 2], true]);
		await rows.write([{ put: { id: 50, group: "a", touched: 0 } }], context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[4, 3, 2], true]);
		await screen.more(context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[4, 3, 2, 1, 50], false]);
		await close();
	});

	it("a stale moreAfter is corrected by a more that loads nothing; from then on every row behind joins", async () => {
		const { rows, screen, close } = await hosted(2, 3);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[3, 2], true]);
		// The row behind the end goes: the list cannot know, and still says more.
		await rows.drop(1, context);
		expect(screen.list.value.moreAfter).toBe(true);
		await screen.more(context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[3, 2], false]);
		// It shows every row now: a row behind joins.
		await rows.write([{ put: { id: 9, group: "a", touched: 0 } }], context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[3, 2, 9], false]);
		await close();
	});

	it("shows every row a bulk write brings into its range in that commit's frame (no cap)", async () => {
		const first = 2;
		const { rows, screen, close } = await hosted(first, 4);
		await screen.more(context);
		const watch = await screen.list.watch(context);
		const calls = changesOf(watch);
		// Twenty rows in front of the end in one write: every one in the one frame, no loaded row gone.
		const bulk = Array.from({ length: 20 }, (_, index) => ({
			put: { id: 100 + index, group: "a", touched: 1000 + index },
		}));
		await rows.write(bulk, context);
		await flushed();
		await delivered();
		const expected = [...bulk.map(({ put }) => put.id).reverse(), 4, 3, 2, 1];
		expect(calls.map((call) => (call.kind === "value" ? ids(call.value) : call.kind))).toEqual([expected]);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([expected, false]);
		watch.stop();
		await close();
	});

	it("is one read of the store however often its rows move, and keeps every loaded row", async () => {
		const first = 4;
		const { rows, screen, store, close } = await hosted(first, 40);
		for (let page = 0; page < 12; page++) await screen.more(context);
		expect(ids(screen.list.value)).toHaveLength(40);
		for (let touch = 0; touch < 400; touch++)
			await rows.touch({ id: 1 + ((touch * 7) % 40), at: 1000 + touch }, context);
		expect(ids(screen.list.value)).toHaveLength(40);
		expect(store.reads.on("app.rows:rows")?.size).toBe(1);
		await close();
	});
});

describe("a whole list over a named query (ERNDL-1411)", () => {
	/** The limits of the selects and the number of keyed statements `read`'s plan makes from now on. */
	function counted(store: ChordStore): { readonly limits: number[]; paired: number } {
		const [read] = [...store.reads.on("app.rows:rows")!];
		const plan = read!.plan;
		const counts = { limits: [] as number[], paired: 0 };
		const select = plan.select.bind(plan);
		plan.select = (range) => {
			counts.limits.push(range.limit);
			return select(range);
		};
		const paired = plan.paired.bind(plan);
		plan.paired = (...args) => {
			counts.paired++;
			return paired(...args);
		};
		return counts;
	}

	it("reads every row in its first run, with no limit: no end, moreAfter false", async () => {
		const limits: number[] = [];
		const select = ReadPlan.prototype.select;
		ReadPlan.prototype.select = function (range) {
			limits.push(range.limit);
			return select.call(this, range);
		};
		try {
			const { screen, close } = await hosted("whole", 60);
			const all = Array.from({ length: 60 }, (_, at) => 60 - at);
			expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([all, false]);
			expect(limits).toEqual([-1]);
			await close();
		} finally {
			ReadPlan.prototype.select = select;
		}
	});

	it("follows a keyed write by its rows: one keyed statement, no run", async () => {
		const { rows, screen, store, close } = await hosted("whole", 60);
		const counts = counted(store);
		await rows.touch({ id: 5, at: 500 }, context);
		await rows.write([{ put: { id: 61, group: "a", touched: 30 } }], context);
		expect(counts).toEqual({ limits: [], paired: 2 });
		const all = Array.from({ length: 60 }, (_, at) => 60 - at).filter((id) => id !== 5);
		all.splice(all.indexOf(30), 0, 61);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[5, ...all], false]);
		await close();
	});

	it("runs whole, with no limit, for a write that names no row and for many written rows", async () => {
		const { rows, screen, store, close } = await hosted("whole", 10);
		await rows.write([{ put: { id: 50, group: "b", touched: 50 } }], context);
		const counts = counted(store);
		const bulk = Array.from({ length: 20 }, (_, at) => ({ put: { id: 100 + at, group: "a", touched: 1000 + at } }));
		await rows.write(bulk, context);
		const expected = [...bulk.map(({ put }) => put.id).reverse(), 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([expected, false]);
		await rows.clear("a", context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[], false]);
		// The twenty: eight followed by key, the ninth past `max(8, rows / 8)` runs it; the bulk delete runs it
		// at once.
		expect(counts).toEqual({ limits: [-1, -1], paired: 8 });
		await close();
	});

	// Round 1 (Astra): an eighth of the rows is followed by key in one step; one written row more runs it whole.
	it("follows up to an eighth of its rows by key in one step, and runs whole past that", async () => {
		const { rows, screen, store, close } = await hosted("whole", 128);
		const counts = counted(store);
		const written = (count: number, touched: number) =>
			Array.from({ length: count }, (_, at) => ({ put: { id: at + 1, group: "a", touched: touched + at } }));
		await rows.write(written(16, 200), context);
		expect(counts).toEqual({ limits: [], paired: 16 });
		await rows.write(written(17, 400), context);
		expect(counts).toEqual({ limits: [-1], paired: 32 });
		const touchedLast = Array.from({ length: 17 }, (_, at) => 17 - at);
		const rest = Array.from({ length: 111 }, (_, at) => 128 - at);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[...touchedLast, ...rest], false]);
		await close();
	});

	// Round 1 (Opus S1, Astra): the whole list's object kept "no end", and a paged successor read every row through it.
	it("keeps no end: its object's successor reading pages opens a first page", async () => {
		const { screen, host, plugins, close } = await hosted("whole", 10);
		expect(ids(screen.list.value)).toHaveLength(10);
		await host.reload([plugins.store, screenPlugin(3)], context);
		await flushed();
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[10, 9, 8], true]);
		await screen.more(context);
		expect(ids(screen.list.value)).toEqual([10, 9, 8, 7, 6, 5]);
		await close();
	});

	// Round 2 (Astra must): the end paged code kept was forgotten only once the whole list published a value; one whose
	// first read failed left it to the next paged successor.
	it("forgets an end paged code kept from its declaration, also when its first read fails", async () => {
		// Row 1 sorts last: neither the two pages nor a first page reads it; the whole list's first run does, and
		// fails.
		const { screen, host, plugins, close } = await hosted(2, 10, undefined, { unmapped: 1 });
		await screen.more(context);
		expect(ids(screen.list.value)).toEqual([10, 9, 8, 7]);
		expect((await host.reload([plugins.store, screenPlugin("whole")], context)).failed).toEqual([]);
		await flushed();
		expect(screen.state.value.kind).toBe("failed");
		expect((await host.reload([plugins.store, screenPlugin(2)], context)).failed).toEqual([]);
		await flushed();
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[10, 9], true]);
		await close();
	});

	it("forgets an end paged code kept before it: pages, whole, then pages again is a first page", async () => {
		const { screen, host, plugins, close } = await hosted(3, 10);
		await screen.more(context);
		expect(ids(screen.list.value)).toEqual([10, 9, 8, 7, 6, 5]);
		await host.reload([plugins.store, screenPlugin("whole")], context);
		await flushed();
		expect(ids(screen.list.value)).toHaveLength(10);
		await host.reload([plugins.store, screenPlugin(3)], context);
		await flushed();
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[10, 9, 8], true]);
		await close();
	});

	it("reads every row when its object's successor reads it whole after pages: the kept end is ignored", async () => {
		const { screen, host, plugins, close } = await hosted(3, 10);
		await screen.more(context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[10, 9, 8, 7, 6, 5], true]);
		await host.reload([plugins.store, screenPlugin("whole")], context);
		await flushed();
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[10, 9, 8, 7, 6, 5, 4, 3, 2, 1], false]);
		await close();
	});
});

describe("arguments that follow a value", () => {
	// Round 3 (Astra 3): a switch's first load was dropped for a commit's run waiting for adoption; the commit was
	// refused, and the list stayed on the old arguments.
	it("switch to the new rows when a commit beside the first load is refused", async () => {
		const { rows, screen, store, close } = await hosted(2, 6);
		await rows.write([{ put: { id: 99, group: "b", touched: 9 } }], context);
		const fetch = Read.prototype.fetch;
		const loading = Promise.withResolvers<void>();
		const load = Promise.withResolvers<void>();
		let first = true;
		Read.prototype.fetch = async function (this: Read, ...args) {
			const run = await fetch.apply(this, args);
			if (!first || this.what.kind !== "window" || args[2]?.kind === "step") return run;
			first = false;
			loading.resolve();
			await load.promise;
			return run;
		};
		const commit = store.commit.bind(store);
		const staged = Promise.withResolvers<void>();
		const refuse = Promise.withResolvers<void>();
		const refused: StagedWrite = {
			order: "write",
			apply: async () => {
				staged.resolve();
				await refuse.promise;
				throw new Error("CHECK constraint failed: refused beside the first load");
			},
		};
		try {
			await screen.show("b", context);
			await loading.promise;
			store.commit = (writes, fence, ctx) => {
				store.commit = commit;
				return commit([...writes, refused], fence, ctx);
			};
			const touched = rows.touch({ id: 99, at: 10 }, context).then(
				() => undefined,
				(error: unknown) => error,
			);
			await flushed();
			load.resolve();
			await staged.promise;
			await flushed();
			refuse.resolve();
			expect(await touched).toBeInstanceOf(Error);
			await flushed();
			expect(ids(screen.list.value)).toEqual([99]);
		} finally {
			load.resolve();
			refuse.resolve();
			store.commit = commit;
			Read.prototype.fetch = fetch;
			await close();
		}
	});

	it('switch in one frame to a first page of the other rows (decision "A list is its query\'s rows through one end")', async () => {
		const { rows, screen, close } = await hosted(2, 5);
		await rows.write(
			[6, 7, 8].map((id) => ({ put: { id, group: "b", touched: id } })),
			context,
		);
		await screen.more(context);
		const watch = await screen.list.watch(context);
		const calls = changesOf(watch);
		await screen.show("b", context);
		await flushed();
		await delivered();
		// Other arguments: a first page, whatever the list had loaded of the old ones.
		expect(calls).toHaveLength(1);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[8, 7], true]);
		watch.stop();
		await close();
	});
});

describe("reload", () => {
	it("of the list's plugin keeps the end: the rows it had, one value, no first-page collapse", async () => {
		const probe: Probe = { factories: 0 };
		const { rows, screen, host, plugins, close } = await hosted(3, 10, probe);
		await screen.more(context);
		await screen.more(context);
		expect(ids(screen.list.value)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2]);
		await host.reload([plugins.store, screenPlugin(3, probe)], context);
		await flushed();
		// The first activation, staging's recording run, and the successor.
		expect(probe.factories).toBe(3);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[10, 9, 8, 7, 6, 5, 4, 3, 2], true]);
		// A write into a reopened range is one update.
		await rows.touch({ id: 5, at: 500 }, context);
		expect(ids(screen.list.value)).toEqual([5, 10, 9, 8, 7, 6, 4, 3, 2]);
		await close();
	});

	it("of the store's plugin does not restart the list: the same rows send nothing, a new order starts again", async () => {
		const probe: Probe = { factories: 0 };
		const { screen, host, plugins, close } = await hosted(3, 10, probe);
		await screen.more(context);
		const watch = await screen.list.watch(context);
		const calls = changesOf(watch);
		await host.reload([storePlugin(), plugins.screen], context);
		await flushed();
		await delivered();
		expect(probe.factories).toBe(1);
		expect(calls).toHaveLength(0);
		expect(ids(screen.list.value)).toEqual([10, 9, 8, 7, 6, 5]);
		// The new builder orders the other way: the bookmarks are of another order, the list starts again.
		await host.reload([storePlugin("asc"), plugins.screen], context);
		await flushed();
		await delivered();
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[1, 2, 3], true]);
		watch.stop();
		await close();
	});

	it("a more called while the store's successor opens waits for it: nothing is read through the retired query, and nothing of it stays", async () => {
		// Code review round 2 (Astra B2, Sol B1), through the public reload: the successor waits in its native's open,
		// after the old attempt's reads retired. `more` used the old tiling: its closed query registered a read of the
		// old code's statement, which stayed in the store's index after the screen was released.
		const old: StoreProbe = { queries: [] };
		const { screen, host, store, plugins, close } = await hosted(2, 4, undefined, old);
		expect(ids(screen.list.value)).toEqual([4, 3]);
		const [opening, opened] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const next = storePlugin("desc", {
			declare: (self) => {
				self.open(
					async () => {
						opening.resolve();
						await opened.promise;
						return null;
					},
					() => {},
				);
			},
		});
		const reloaded = host.reload([next, plugins.screen], context);
		await opening.promise;
		const registered = (): number => store.reads.on("app.rows:rows")?.size ?? 0;
		expect(registered(), "the old provider's reads retired").toBe(0);
		let completed = false;
		const more = screen.more(context).then(() => {
			completed = true;
		});
		await delivered();
		expect({ completed, registered: registered() }).toEqual({ completed: false, registered: 0 });
		opened.resolve();
		await reloaded;
		await more;
		await flushed();
		// Loaded behind the successor's pages, with its statement.
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[4, 3, 2, 1], false]);
		expect(registered()).toBeGreaterThan(0);
		// Nothing keeps the old code's query while the screen still shows the list.
		await expectCollected(old.queries![0]!);
		screen.release();
		await flushed();
		expect(registered()).toBe(0);
		await close();
	});
});

describe("declaration and memory", () => {
	it("refuses a list without a name, a second list of a name, options without a page size, and several sources", async () => {
		const store = await memoryStore();
		const host = createHost({ store, onError: () => {} });
		const thrown: string[] = [];
		const Bad = local("app.bad", { version: 1, params: {}, members: { n: int() } });
		const facet = defineFacet((h) => {
			serveStore(h);
			h.serve(Bad, (_, self) => {
				const source = [self.get(Store, {}).rows.ofGroup, { group: "a" }] as const;
				const attempt = (work: () => unknown): void => {
					try {
						work();
					} catch (error) {
						thrown.push((error as Error).message);
					}
				};
				// Plugin code is bundled without type checks.
				attempt(() => self.list("", [source], { first: 3 }));
				attempt(() => self.list("a", [source], {} as never));
				attempt(() => self.list("a", [source, source], { first: 3 }));
				self.list("a", [source], { first: 3 });
				attempt(() => self.list("a", [source], { first: 3 }));
				return { n: self.derive([], () => 1) };
			});
		});
		await host.load([{ name: "@test/bad", facet }], context);
		await host.get(Bad, {}, context);
		expect(thrown).toEqual([
			"app.bad: self.list: a list has a name",
			"app.bad: self.list: { first: n } is a positive integer; omit the options for a whole list",
			"app.bad: self.list: a reference's ordered member, or one source, [[namedQuery, args]]",
			'app.bad: list "a" is declared twice',
		]);
		await host.close(context);
		await store.close(context);
	});

	it("keeps nothing of a list once its object ended: its window leaves the store's index", async () => {
		const lists = instancesOf(List, "read");
		const { screen, store, close } = await hosted(3, 10);
		await screen.more(context);
		const list = lists.at(-1)!;
		expect(store.reads.on("app.rows:rows")?.size).toBeGreaterThan(0);
		screen.release();
		await flushed();
		await close();
		await expectCollected(list);
	});
});
