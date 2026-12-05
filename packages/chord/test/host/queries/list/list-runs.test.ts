// A list's runs: a failed run, `more` beside a commit, a restart, a rolled-back commit and an exists query; split
// from `list.test.ts` for the 800-line limit.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { arr, int, listOf, local, method, obj, opt, queries, str } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import type { AnyHost } from "../../../../src/host/internal.ts";
import { defineColumns } from "../../../../src/store/columns/column-set.ts";
import type { StagedWrite } from "../../../../src/store/commit-step/step.ts";
import { exists } from "../../../../src/store/expression/expression.ts";
import { query } from "../../../../src/store/queries/query.ts";
import { Read } from "../../../../src/store/reads/read.ts";
import { ReadRefresh } from "../../../../src/store/reads/reads.ts";
import { defineTable } from "../../../../src/store/tables/table.ts";
import { flushed, following } from "../../../support/observation.ts";
import { holdNextCommit, memoryStore } from "../../../support/stores.ts";
import { hosted, ids, screenPlugin, storePlugin } from "./list-fixtures.ts";

describe("a failed run", () => {
	// Round 2 (Fable): a window's end was kept only in its last good run; after a failed one the next run was a first
	// page (or went through the end the window was opened from), and the rows `more` had loaded were gone.
	it("heals to the rows through the list's end, not to a first page", async () => {
		const { rows, screen, store, close } = await hosted(2, 6);
		await screen.more(context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[6, 5, 4, 3], true]);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const follow = read!.refresh.bind(read);
		read!.refresh = async () => {
			read!.refresh = follow;
			return { kind: "failed", error: new Error("run failure") };
		};
		await rows.touch({ id: 4, at: 10 }, context);
		expect(() => screen.list.value).toThrow("run failure");
		await rows.touch({ id: 5, at: 11 }, context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[5, 4, 6, 3], true]);
		await close();
	});

	// Round 2 (Opus M1): a list that showed everything after two `more` calls healed to a first page with `moreAfter`.
	it("heals a list that showed everything to every row: no loaded row leaves, moreAfter stays false", async () => {
		const { rows, screen, store, close } = await hosted(2, 6);
		await screen.more(context);
		await screen.more(context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[6, 5, 4, 3, 2, 1], false]);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const follow = read!.refresh.bind(read);
		read!.refresh = async () => {
			read!.refresh = follow;
			return { kind: "failed", error: new Error("once") };
		};
		await rows.touch({ id: 1, at: 100 }, context);
		expect(() => screen.list.value).toThrow("once");
		await rows.write([{ put: { id: 50, group: "a", touched: 50 } }], context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[1, 50, 6, 5, 4, 3, 2], false]);
		await close();
	});

	// Round 2 (Astra 4): a statement that fails once (a table missing for one run) healed to the first page.
	it("heals after a failed statement through the end the list had", async () => {
		const { rows, screen, store, close } = await hosted(2, 8);
		await screen.more(context);
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const paired = read!.plan.paired.bind(read!.plan);
		read!.plan.paired = () => {
			read!.plan.paired = paired;
			return { sql: "SELECT 1 FROM missing_once", params: [] };
		};
		await rows.touch({ id: 8, at: 9 }, context);
		expect(() => screen.list.value).toThrow(/missing_once/);
		await rows.touch({ id: 8, at: 10 }, context);
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		await close();
	});

	// Round 3 (Astra 4): in one commit group, a step that took a `more`, a step whose run failed, and a step after it:
	// the third started from the last adopted end and lost the page the first had taken.
	it("in a commit group keeps the page an earlier step took across a later step's failure", async () => {
		const { screen, store, host, close } = await hosted(2, 8);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const table = read!.plan.table;
		const transactions = new Set<unknown>();
		const frames: unknown[] = [];
		const paired = read!.plan.paired.bind(read!.plan);
		const commit = (id: number, at: number, failing: boolean): Promise<number> => {
			const refresh = new ReadRefresh(
				store.reads,
				[table],
				() => [{ table, kind: "update", key: { id }, assigned: ["touched"] }],
				context,
			);
			const write: StagedWrite = {
				order: "write",
				apply: async (step) => {
					transactions.add(step.executor);
					await step.executor.run(`UPDATE "${table}" SET touched = ? WHERE id = ?`, at, id);
					if (failing) {
						read!.plan.paired = () => {
							read!.plan.paired = paired;
							return { sql: "SELECT * FROM missing_once", params: [] };
						};
					}
					return [];
				},
			};
			const adopt = (): void => {
				// The store's commit adopts inside its host's batch, as a transaction's staged refresh is adopted.
				(host as unknown as AnyHost).batch.within(() => refresh.adopt(), context);
				try {
					frames.push(ids(screen.list.value));
				} catch {
					frames.push("failed");
				}
			};
			return store.commit([write, refresh.write], { admit: () => true, adopt }, context);
		};
		// A request no queued load takes (its load failed: D86), so the group's first step takes it (D77).
		const fetch = read!.fetch.bind(read);
		read!.fetch = async () => {
			read!.fetch = fetch;
			return { kind: "failed", error: new Error("a failed load") };
		};
		await expect(screen.more(context)).rejects.toThrow("a failed load");
		// Held in its step: the three commits behind it form one group.
		const blocker = holdNextCommit(store);
		const blocked = store.commit([], { admit: () => true, adopt: () => {} }, context);
		await blocker.entered;
		const steps = [commit(8, 9, false), commit(8, 10, true), commit(1, 6, false)];
		await flushed();
		blocker.release();
		await Promise.all([blocked, ...steps]);
		await flushed();
		expect(transactions.size).toBe(1);
		expect(frames).toEqual([[8, 7, 6, 5], "failed", [8, 7, 6, 1, 5]]);
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 1, 5]);
		await close();
	});

	it("in a restarted list heals through the end it has now, not the one it was opened from", async () => {
		const { rows, screen, store, host, plugins, close } = await hosted(2, 6);
		await host.reload([plugins.store, screenPlugin(2)], context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[6, 5], true]);
		await screen.more(context);
		expect(ids(screen.list.value)).toEqual([6, 5, 4, 3]);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const follow = read!.refresh.bind(read);
		read!.refresh = async () => {
			read!.refresh = follow;
			return { kind: "failed", error: new Error("run failure") };
		};
		await rows.touch({ id: 4, at: 10 }, context);
		await rows.touch({ id: 5, at: 11 }, context);
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[5, 4, 6, 3], true]);
		await close();
	});
});

describe("more beside a commit", () => {
	// Round 2 (Astra 1): the commit committed after its step and before its adoption; the load read meanwhile and was
	// overtaken by the adoption, which had not taken the request: `more` resolved without its page. A load now runs
	// between commits: it reads once the commit was adopted.
	it("a more asked while a commit is in its step reads after that commit's adoption and loads its page", async () => {
		const { rows, screen, store, close } = await hosted(2, 6);
		const held = holdNextCommit(store);
		const touched = rows.touch({ id: 6, at: 7 }, context);
		await held.entered;
		const read = store.read.bind(store);
		let early = false;
		let released = false;
		store.read = (run, ctx) => {
			early ||= !released;
			return read(run, ctx);
		};
		const more = screen.more(context);
		await flushed();
		released = true;
		held.release();
		await Promise.all([more, touched]);
		store.read = read;
		expect([early, ids(screen.list.value), screen.list.value.moreAfter]).toEqual([false, [6, 5, 4, 3], true]);
		await close();
	});

	// Round 2 (Fable): the commit's step had followed its writes before `more` was asked; its adoption overtook the
	// load (one read now carries both), the load's run was dropped, and nothing was loaded until a later commit.
	it("a more asked while a commit that already followed its writes is in its step loads its page", async () => {
		const { rows, screen, store, close } = await hosted(2, 6);
		const held = holdNextCommit(store);
		const touched = rows.touch({ id: 6, at: 10 }, context);
		await held.entered;
		const more = screen.more(context);
		await flushed();
		held.release();
		await Promise.all([touched, more]);
		await flushed();
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[6, 5, 4, 3], true]);
		await close();
	});
});

describe("restart", () => {
	// Round 5 (Astra 1): one declaration exposed by two members took the name of the last one checked; when the
	// provider stopped sharing it, the unchanged member's query lost its end, and the other member's took it.
	it("keeps an unchanged member's end when another member stops sharing its declaration", async () => {
		const { screen, host, plugins, close } = await hosted(2, 8, undefined, { aliased: true });
		await screen.more(context);
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		await host.reload([storePlugin(), plugins.screen], context);
		await flushed();
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		await close();
	});

	it("into the other member of a shared declaration that the provider splits, opens a first page", async () => {
		const { rows, screen, host, close } = await hosted(2, 2, undefined, { aliased: true });
		expect(screen.list.value.moreAfter).toBe(false);
		await rows.write(
			Array.from({ length: 100 }, (_, at) => ({ put: { id: 10 + at, group: "b", touched: 10 + at } })),
			context,
		);
		await host.reload([storePlugin(), screenPlugin(2, undefined, "other.ofGroup")], context);
		await flushed();
		expect([screen.list.value.rows.length, screen.list.value.moreAfter]).toEqual([2, true]);
		await close();
	});

	// Round 5 (Astra 1): member `rows` with query "of.Group" and member "rows.of" with query "Group" joined to one name.
	it("into a member and query whose names join to the same text opens a first page", async () => {
		const { rows, screen, host, plugins, close } = await hosted(2, 2, undefined, undefined, "rows/of.Group");
		expect(screen.list.value.moreAfter).toBe(false);
		await rows.write(
			Array.from({ length: 100 }, (_, at) => ({ put: { id: 10 + at, group: "b", touched: 10 + at } })),
			context,
		);
		await host.reload([plugins.store, screenPlugin(2, undefined, "rows.of/Group")], context);
		await flushed();
		expect([screen.list.value.rows.length, screen.list.value.moreAfter]).toEqual([2, true]);
		await close();
	});
	// Round 4 (Astra 1): a named query's identity was the number of its `self.queries` call; a provider that declared
	// its members in another order gave the same query another identity (and another query its identity).
	it("of a provider that declares its queries members in another order keeps the end of the same query", async () => {
		const { screen, host, plugins, close } = await hosted(2, 8);
		await screen.more(context);
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		await host.reload([storePlugin(undefined, { swapped: true }), plugins.screen], context);
		await flushed();
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		await close();
	});

	it("into another member's query, the provider declaring its members in another order, opens a first page", async () => {
		const { rows, screen, host, close } = await hosted(2, 2);
		expect(screen.list.value.moreAfter).toBe(false);
		await rows.write(
			Array.from({ length: 100 }, (_, at) => ({ put: { id: 10 + at, group: "b", touched: 10 + at } })),
			context,
		);
		await host.reload(
			[storePlugin(undefined, { swapped: true }), screenPlugin(2, undefined, "other.ofGroup")],
			context,
		);
		await flushed();
		expect([screen.list.value.rows.length, screen.list.value.moreAfter]).toEqual([2, true]);
		await close();
	});

	// Round 3 (Astra 5): two members' queries of one name, table and order shared an identity (owner and name).
	it("into another member's query of the same name opens a first page", async () => {
		const { rows, screen, host, plugins, close } = await hosted(2, 2);
		expect(screen.list.value.moreAfter).toBe(false);
		await rows.write(
			Array.from({ length: 100 }, (_, at) => ({ put: { id: 10 + at, group: "b", touched: 10 + at } })),
			context,
		);
		await host.reload([plugins.store, screenPlugin(2, undefined, "other.ofGroup")], context);
		await flushed();
		expect([screen.list.value.rows.length, screen.list.value.moreAfter]).toEqual([2, true]);
		await close();
	});

	// Round 3 (Astra, restore.ts): the first run of a window opened from a kept end fails; the next one restores it.
	it("whose first run through the kept end fails restores the end with the next run", async () => {
		const { rows, screen, host, plugins, close } = await hosted(2, 8);
		await screen.more(context);
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		const fetch = Read.prototype.fetch;
		const failed = Promise.withResolvers<void>();
		Read.prototype.fetch = async function (this: Read, ...args) {
			if (this.what.kind !== "window" || this.what.from.kind !== "end") return fetch.apply(this, args);
			Read.prototype.fetch = fetch;
			failed.resolve();
			return { kind: "failed", error: new Error("the restoring statement") };
		};
		try {
			const reloaded = host.reload([plugins.store, screenPlugin(2)], context);
			await failed.promise;
			await flushed();
			await rows.touch({ id: 8, at: 9 }, context);
			await reloaded;
			await flushed();
			expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		} finally {
			Read.prototype.fetch = fetch;
			await close();
		}
	});

	// Round 3 (Astra 1): a provider's retirement closed the window's query without aborting its load, whose late
	// failure stopped the store.
	it("of the provider aborts the window's load running then: its late failure is no failure of the store", async () => {
		const { screen, host, plugins, store, close } = await hosted(2, 6);
		const fetch = Read.prototype.fetch;
		const began = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const retire = store.reads.retire.bind(store.reads);
		let gated = false;
		let signal: AbortSignal | undefined;
		let atRetire: boolean | undefined;
		Read.prototype.fetch = async function (this: Read, ...args) {
			const run = await fetch.apply(this, args);
			if (gated || this.what.kind !== "window") return run;
			gated = true;
			signal = args[1].abortSignal;
			began.resolve();
			await release.promise;
			throw new Error("a late failure of the retired provider's statement");
		};
		store.reads.retire = (owner) => {
			retire(owner);
			if (atRetire !== undefined) return;
			atRetire = signal?.aborted;
			release.resolve();
		};
		try {
			await screen.show("b", context);
			await began.promise;
			await host.reload([storePlugin(), plugins.screen], context).catch((error: unknown) => error);
			await flushed();
			expect(atRetire).toBe(true);
			expect(() => store.assertUsable()).not.toThrow();
		} finally {
			release.resolve();
			Read.prototype.fetch = fetch;
			store.reads.retire = retire;
			await close();
		}
	});
	// Round 2 (Astra 5): a successor reading another named query of the same table, order and arguments got the
	// depth of the old one (every row) instead of a first page.
	it("into another named query opens a first page", async () => {
		const { rows, screen, host, plugins, close } = await hosted(2, 2);
		expect(screen.list.value.moreAfter).toBe(false);
		await rows.write(
			Array.from({ length: 100 }, (_, at) => ({ put: { id: 10 + at, group: "b", touched: 10 + at } })),
			context,
		);
		await host.reload([plugins.store, screenPlugin(2, undefined, "ofOther")], context);
		await flushed();
		expect([screen.list.value.rows.length, screen.list.value.moreAfter]).toEqual([2, true]);
		await close();
	});
});

describe("a rolled-back commit", () => {
	// Round 2 (Astra 8): a refused step's run (every row it read) and the keys the index filed by it stayed until the
	// next write to the window.
	it("keeps nothing of the run its step made", async () => {
		const { rows, screen, store, close } = await hosted(2, 2);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const commit = store.commit.bind(store);
		const refused: StagedWrite = {
			order: "write",
			apply: async () => {
				throw new Error("CHECK constraint failed: refused after the reads' refresh");
			},
		};
		store.commit = (writes, fence, ctx) => commit([...writes, refused], fence, ctx);
		const many = Array.from({ length: 1000 }, (_, at) => ({ put: { id: at + 3, group: "a", touched: at + 3 } }));
		await expect(rows.write(many, context)).rejects.toThrow();
		store.commit = commit;
		expect(ids(screen.list.value)).toEqual([2, 1]);
		expect(read!.kept()?.map((keys) => [...keys.keys()].length)).toEqual([2]);
		await close();
	});
});

describe("an exists query", () => {
	// Round 2 (Opus S2): a window over a query gated by `exists` follows every gate write (the "always ask" branch of
	// `followWindow`): a gate added or removed, both with a row in one transaction, an ungated row touched.
	const GateSet = defineColumns("gate.columns", { columns: { id: int() }, key: ["id"] });
	const Gate = defineTable("gate", { version: 1, columns: { ...GateSet.columns }, key: ["id"], exposes: GateSet });
	const Data = defineTable("data", { version: 1, columns: { id: int(), touched: int() }, key: ["id"] });
	const Entry = obj({ id: int() });
	const Gated = local("app.gated", {
		version: 1,
		params: {},
		members: {
			rows: queries(Entry, { all: obj({}) }),
			write: method(obj({ put: opt(arr(obj({ id: int(), touched: int() }))), gate: opt(arr(int())) })),
			ungate: method(arr(int())),
		},
	});
	// With params: an object without any is activated when its plugin loads, before the rows are written.
	const Shown = local("app.shown", {
		version: 1,
		params: { view: str() },
		members: { list: listOf(Entry), more: method() },
	});
	const facet = defineFacet((h) => {
		h.serve(Gated, (_, self) => {
			const data = self.table(Data);
			const gates = self.table(Gate);
			return {
				rows: self.queries(
					data,
					{ map: (row) => ({ id: row.id }) },
					{
						all: (_args: Record<string, never>) =>
							query(Data)
								.where((r) => exists(GateSet, { id: r.id }))
								.orderBy((r) => r.touched, "desc"),
					},
				),
				write: async ({ put = [], gate = [] }, ctx) => {
					await self.tx(async (tx) => {
						for (const row of put) tx.put(data, row);
						for (const id of gate) tx.put(gates, { id });
					}, ctx);
					return null;
				},
				ungate: async (ids, ctx) => {
					await self.tx(async (tx) => {
						for (const id of ids) tx.delete(gates, { id });
					}, ctx);
					return null;
				},
			};
		});
		h.serve(Shown, (_, self) => {
			const list = self.list("rows", [[self.get(Gated, {}).rows.all, {}]], { first: 2 });
			return { list: list.value, more: (ctx) => list.more(ctx) };
		});
	});

	it("follows gates added, removed and written with their rows, and ignores ungated rows", async () => {
		const store = await memoryStore();
		const host = createHost({ store, onError: () => {} });
		await host.load([{ name: "@test/gated", facet }], context);
		const gated = await host.get(Gated, {}, context);
		const touched = new Map([1, 2, 3, 4, 5, 6].map((id) => [id, id]));
		const gates = new Set([1, 2, 3, 4, 5]);
		await gated.write({ put: [...touched].map(([id, at]) => ({ id, touched: at })), gate: [...gates] }, context);
		const screen = await following(await host.get(Shown, { view: "v" }, context), "list");
		const shown = (): [number[], boolean] => [
			screen.list.value.rows.map((row) => row.id),
			screen.list.value.moreAfter,
		];
		expect(shown()).toEqual([[5, 4], true]);
		await gated.write({ gate: [6] }, context);
		expect(shown()).toEqual([[6, 5, 4], true]);
		await gated.ungate([5], context);
		expect(shown()).toEqual([[6, 4], true]);
		await gated.write({ put: [{ id: 7, touched: 7 }], gate: [7] }, context);
		expect(shown()).toEqual([[7, 6, 4], true]);
		// An ungated row in front, a gated one behind the end: neither is shown.
		await gated.write(
			{
				put: [
					{ id: 8, touched: 100 },
					{ id: 1, touched: 0 },
				],
			},
			context,
		);
		expect(shown()).toEqual([[7, 6, 4], true]);
		await screen.more(context);
		await screen.more(context);
		expect(shown()).toEqual([[7, 6, 4, 3, 2, 1], false]);
		await gated.ungate([2], context);
		await gated.write({ gate: [8] }, context);
		expect(shown()).toEqual([[8, 7, 6, 4, 3, 1], false]);
		await host.close(context);
		await store.close(context);
	});
});
