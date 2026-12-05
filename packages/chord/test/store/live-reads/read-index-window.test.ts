// The commit index's keys of a list window (D61; moved from `read-index.test.ts` for the 800-line limit): a window
// read is filed by the keys its splices put in and unfiled by those they take out, through a commit group's steps,
// a failed step, a whole run and a closed window.

import { afterEach, describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT } from "../../../src/context/index.ts";
import { int, str } from "../../../src/contracts/index.ts";
import { Batch } from "../../../src/state/internal.ts";
import type { StagedWrite } from "../../../src/store/commit-step/step.ts";
import { eq } from "../../../src/store/expression/expression.ts";
import { ReadIndex } from "../../../src/store/live-reads/read-index.ts";
import { OpenQuery } from "../../../src/store/queries/open-query.ts";
import { query } from "../../../src/store/queries/query.ts";
import { BETWEEN, Read, type ReadRun } from "../../../src/store/reads/read.ts";
import { ReadPlan } from "../../../src/store/reads/read-plan.ts";
import { ReadRefresh } from "../../../src/store/reads/reads.ts";
import type { KeyedChange } from "../../../src/store/reads/skip.ts";
import type { ChordStore } from "../../../src/store/store.ts";
import { defineTable } from "../../../src/store/tables/table.ts";
import { TableChanges } from "../../../src/store/tables/table-changes.ts";
import type { TableHandle } from "../../../src/store/tables/table-handle.ts";
import type { WindowRun } from "../../../src/store/windows/window.ts";
import { spliced, splicesOf } from "../../../src/store/windows/window-rows.ts";
import { expectCollected, metered } from "../../support/observation.ts";
import { holdNextCommit, memoryStore, tableIn } from "../../support/stores.ts";
import { closeWorld } from "./read-world.ts";

let store: ChordStore | undefined;
afterEach(async () => {
	await store?.close(BACKGROUND_CONTEXT);
	store = undefined;
	await closeWorld();
});

describe("a list window's keys (D61)", () => {
	const Items = defineTable("items", {
		version: 1,
		columns: { id: int(), kind: str(), at: int() },
		key: ["id"],
		indexes: { by_kind: ["kind", "at"] },
	});
	type Row = { readonly id: number; readonly kind: string; readonly at: number };
	const row = (id: number): Row => ({ id, kind: "a", at: id });

	/** A window read of kind "a" filed in an index of its own, adopted at rows 3, 2, 1. */
	async function filedWindow() {
		store = await memoryStore();
		const { table } = (await tableIn(store, Items)).sql;
		const q = query(Items)
			.where((i) => eq(i.kind, "a"))
			.orderBy((i) => i.at, "desc");
		const plan = new ReadPlan(q, table, {}, "rows", store.reads);
		const read = new Read(
			plan,
			{ kind: "window", pages: { kind: "pages", first: 10 }, from: { kind: "first", asked: 0 } },
			{ adopt() {} },
			0,
		);
		const index = new ReadIndex();
		index.add(read);
		/** A reader whose runs return `rows`. */
		const reader = (rows: readonly Row[]) => ({ all: async () => rows as never, get: async () => undefined });
		read.adopt(await read.fetch(reader([row(3), row(2), row(1)]), BACKGROUND_CONTEXT, BETWEEN));
		/** The window's run that takes `out` out of `base` and puts `rows` in. */
		const splicing = (base: readonly Row[], out: number[], rows: number[]): WindowRun => {
			const leaving = base.filter((each) => out.includes(each.id));
			const splices = splicesOf(plan, base, leaving, new Map(rows.map((id) => [id, row(id)])));
			return {
				kind: "window",
				rows: spliced(base, splices, (at) => splices[at]!.inserted),
				state: { end: undefined, mores: 0 },
				change: { kind: "spliced", base, splices },
			};
		};
		/** The keys of `ids` a deletion finds the window filed under. */
		const filed = async (...ids: number[]): Promise<number[]> => {
			const found: number[] = [];
			for (const id of ids) {
				const into = new Map();
				const change: KeyedChange = { table, kind: "delete", key: { id }, assigned: undefined };
				await index.candidates(table, [change], { get: async () => undefined } as never, into);
				if (into.has(read)) found.push(id);
			}
			return found;
		};
		return { read, index, reader, splicing, filed };
	}

	it("are filed by the keys its splices put in and unfiled by those they took out, a dropped group's too", async () => {
		const { read, index, splicing, filed } = await filedWindow();
		expect(await filed(1, 2, 3, 4)).toEqual([1, 2, 3]);
		const step = {} as never;
		const first = splicing([row(3), row(2), row(1)], [2], [4]);
		read.ran(step, first);
		// A group's run not adopted yet: its rows' keys are filed, and the adopted ones stay.
		expect(await filed(1, 2, 3, 4)).toEqual([1, 2, 3, 4]);
		read.adopt(first);
		expect(await filed(1, 2, 3, 4)).toEqual([1, 3, 4]);
		const dropped = splicing(first.rows as Row[], [], [5]);
		read.ran({} as never, dropped);
		expect(await filed(5)).toEqual([5]);
		read.discard(dropped);
		expect(await filed(1, 3, 4, 5)).toEqual([1, 3, 4]);
		// A run of another backend transaction drops a stale group's run, and its keys.
		read.ran({} as never, splicing(first.rows as Row[], [], [6]));
		read.ran({} as never, splicing(first.rows as Row[], [], [7]));
		expect(await filed(6, 7)).toEqual([7]);
		index.delete(read);
		expect(await filed(1, 3, 4, 7)).toEqual([]);
	});

	// Round 7 (Opus M1, Fable M1, Astra M1): a group's spliced step took key 2 out, its later step ran the window whole;
	// adopting the splice changed the adopted rows in place, so no view the index walked showed 2 gone: it stayed filed,
	// also after the read was deleted (the dead read retained, and a candidate of every later write of 2).
	it("unfile a key a group's spliced step took out when a later step of the group ran the window whole", async () => {
		const { read, index, reader, splicing, filed } = await filedWindow();
		const step = {} as never;
		const first = splicing([row(3), row(2), row(1)], [2], []);
		read.ran(step, first);
		const second = await read.fetch(reader([row(3), row(1)]), BACKGROUND_CONTEXT, {
			kind: "step",
			transaction: step,
		});
		read.ran(step, second);
		read.adopt(first);
		read.adopt(second);
		expect(await filed(1, 2, 3)).toEqual([1, 3]);
		index.delete(read);
		expect(await filed(1, 2, 3)).toEqual([]);
	});

	it("unfile it too when a failed step comes between and the group heals through a whole run", async () => {
		const { read, index, reader, splicing, filed } = await filedWindow();
		const step = {} as never;
		const first = splicing([row(3), row(2), row(1)], [2], []);
		read.ran(step, first);
		const failed = { kind: "failed", error: new Error("step 2") } as const;
		read.ran(step, failed);
		const third = await read.fetch(reader([row(3), row(1)]), BACKGROUND_CONTEXT, { kind: "step", transaction: step });
		read.ran(step, third);
		read.adopt(first);
		read.adopt(failed);
		read.adopt(third);
		expect(await filed(1, 2, 3)).toEqual([1, 3]);
		index.delete(read);
		expect(await filed(1, 2, 3)).toEqual([]);
	});

	it("keep a key a group's spliced step took out while a later step's whole run still holds it", async () => {
		const { read, splicing, reader, filed } = await filedWindow();
		const step = {} as never;
		const first = splicing([row(3), row(2), row(1)], [2], []);
		read.ran(step, first);
		// The later step put row 2 back: its whole run holds it.
		const second = await read.fetch(reader([row(3), row(2), row(1)]), BACKGROUND_CONTEXT, {
			kind: "step",
			transaction: step,
		});
		read.ran(step, second);
		read.adopt(first);
		expect(await filed(2)).toEqual([2]);
		read.adopt(second);
		expect(await filed(1, 2, 3)).toEqual([1, 2, 3]);
	});

	/** A store with the items table (rows 1 to 5 of kind "a") and another table, and commits with their reads' refresh. */
	async function committing() {
		store = await memoryStore();
		const s = store;
		const items = await tableIn(s, Items);
		const other = await tableIn(s, defineTable("other", { version: 1, columns: { id: int() }, key: ["id"] }));
		const batch = new Batch(() => {}, undefined);
		const meter = await metered();
		const commitOf = (handle: TableHandle, write: (changes: TableChanges) => void): Promise<number> => {
			const staged: StagedWrite[] = [];
			const changes = new TableChanges(handle, staged);
			write(changes);
			const refresh = new ReadRefresh(s.reads, [handle.sql.table], () => changes.changes(), meter.context);
			staged.push(refresh.write);
			const fence = { admit: () => true, adopt: () => batch.commit(() => refresh.adopt(), meter.context) };
			return s.commit(staged, fence, meter.context);
		};
		await commitOf(items, (c) => {
			for (let id = 1; id <= 5; id++) c.put({ id, kind: "a", at: id });
		});
		/** An open query of the items of `kind`, newest first. */
		const opened = (kind: string) => {
			const spec = {
				query: query(Items)
					.where((i) => eq(i.kind, kind))
					.orderBy((i) => i.at, "desc"),
				table: items.sql.table,
				projection: {},
				owner: {},
			};
			return new OpenQuery({ store: s, batch }, spec, "rows", { rebound: () => {} }, BACKGROUND_CONTEXT);
		};
		/** Runs `writes` as one commit group: queued behind a held commit of the other table. */
		const grouped = async (...writes: ((changes: TableChanges) => void)[]): Promise<void> => {
			const hold = holdNextCommit(s);
			const running = commitOf(other, (c) => c.put({ id: 1 }));
			await hold.entered;
			const queued = writes.map((write) => commitOf(items, write));
			hold.release();
			await Promise.all([running, ...queued]);
		};
		return { s, items, meter, commitOf, opened, grouped };
	}

	// Round 7 (Opus M1, through the store): the same group as real commits, a keyed delete then a bulk write; once the
	// window's query closed, a later delete of the row still tested the dead read, and its Read was never collected.
	for (const second of ["a bulk write", "a keyed delete"] as const) {
		it(`leave no key of a closed window filed after a group of a followed delete and ${second}`, async () => {
			const { s, items, meter, commitOf, opened, grouped } = await committing();
			// A plain read of the table keeps the table's index alive after the window closes.
			const keeper = opened("b");
			await keeper.read({ kind: "rows", range: { limit: 10 } }, { adopt: () => {} }).load(BACKGROUND_CONTEXT);
			const query = opened("a");
			const window = query.read(
				{ kind: "window", pages: { kind: "pages", first: 10 }, from: { kind: "first", asked: 0 } },
				{ adopt: () => {} },
			);
			await window.load(BACKGROUND_CONTEXT);
			await grouped(
				(c) => c.delete({ id: 2 }),
				second === "a bulk write"
					? (c) => c.deleteWhere((i: typeof Items.refs) => eq(i.kind as never, "none"))
					: (c) => c.delete({ id: 4 }),
			);
			const read = new WeakRef([...s.reads.on(items.sql.table)!].find((each) => each.window !== undefined)!);
			query.close();
			const before = meter.counts()["chord.query.skips"] ?? 0;
			await commitOf(items, (c) => c.delete({ id: 2 }));
			expect((meter.counts()["chord.query.skips"] ?? 0) - before).toBe(0);
			await expectCollected(read);
			keeper.close();
		});
	}

	// Round 7 (Opus S1): no test filed the keys a group's later step put in (a no-op of that `keysEntered` passed every
	// suite); a row put by the second commit of a group and deleted by the third stayed in the window.
	it("file the keys a group's later step put in for the steps after it", async () => {
		const { opened, grouped } = await committing();
		const query = opened("a");
		let shown: unknown[] = [];
		const sink = {
			adopt: (run: ReadRun) => {
				if (run.kind === "window") shown = run.rows.map((row) => row.id);
			},
		};
		await query
			.read({ kind: "window", pages: { kind: "pages", first: 10 }, from: { kind: "first", asked: 0 } }, sink)
			.load(BACKGROUND_CONTEXT);
		await grouped(
			(c) => c.put({ id: 10, kind: "a", at: 10 }),
			(c) => c.put({ id: 11, kind: "a", at: 11 }),
			(c) => c.delete({ id: 11 }),
		);
		expect(shown).toEqual([10, 5, 4, 3, 2, 1]);
		query.close();
	});
});
