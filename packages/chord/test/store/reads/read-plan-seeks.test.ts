// The bounds a plan gives SQLite's seeks (ERNDL-1406); split from `read-plan.test.ts` for the 800-line limit.

import { afterEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { int, str } from "../../../src/contracts/index.ts";
import { defineColumns } from "../../../src/store/columns/column-set.ts";
import { and, eq, inArray, prefix } from "../../../src/store/expression/expression.ts";
import { readPage } from "../../../src/store/queries/page.ts";
import { query } from "../../../src/store/queries/query.ts";
import { ReadPlan, type StoredRead } from "../../../src/store/reads/read-plan.ts";
import { defineTable } from "../../../src/store/tables/table.ts";
import {
	counting,
	explained,
	keyOf,
	Links,
	links,
	readOf,
	SessionColumns,
	seeded,
	store,
	Teams,
} from "./read-plan-fixtures.ts";

afterEach(async () => {
	await store?.close(context);
});

const Lines = defineTable("lines", {
	version: 1,
	columns: { workspace: str(), archivedAt: int(), pathText: str() },
	key: ["workspace"],
	indexes: { archived_under: ["archivedAt", "pathText"] },
});

/** Every row of `plan` read in pages of `limit` (`readPage`, as `rows()` reads), the pages, and the rows visited. */
async function paged(plan: ReadPlan, limit: number, visits: () => number) {
	const before = visits();
	const rows: string[] = [];
	let pages = 0;
	let after: string | undefined;
	do {
		const page = await readPage(store, plan, limit, after, context);
		pages++;
		for (const row of page.stored) rows.push(Object.values(row).join("/"));
		after = page.next;
	} while (after !== undefined);
	return { rows, pages, visited: visits() - before };
}

describe("bounds SQLite seeks to (ERNDL-1406)", () => {
	// Before: `(workspace, thing) > (?, ?)` beside `workspace = ?` made SQLite look the key up and test the cursor row
	// by row: one key's 3,000 rows in pages of 100 visited 46,529 rows.
	it("leaves a column the condition fixes out of the bound: a page within one key seeks to its cursor", async () => {
		const { plan, visits } = await counting(Links, links(0));
		const ascending = plan(query(Links).where((l) => eq(l.workspace, "big")));
		const read = await paged(ascending, 100, visits);
		expect([read.rows.length, read.pages, read.rows[0], read.rows.at(-1)]).toEqual([
			3_000,
			30,
			"big/t00000",
			"big/t02999",
		]);
		expect(read.visited).toBeLessThanOrEqual(3_000 + read.pages);
		const descending = plan(
			query(Links)
				.where((l) => eq(l.workspace, "big"))
				.orderBy((l) => l.thing, "desc"),
		);
		const down = await paged(descending, 100, visits);
		expect([down.rows.length, down.rows[0]]).toEqual([3_000, "big/t02999"]);
		expect(down.visited).toBeLessThanOrEqual(3_000 + down.pages);
		const next = ascending.select({ after: ["big", "t00099"], limit: 100 });
		expect(next.params).toEqual(["t00099", "big", 100]);
		expect(await explained(next)).toMatch(/^SEARCH t USING PRIMARY KEY \(workspace=\? AND thing>\?\)/);
	});

	// Before: a window's run through its end over one key read the key's every row (3,000 visits for 50 rows).
	it("ends a window's run within one key at its end", async () => {
		const { plan, visits } = await counting(Links, links(0));
		const window = plan(query(Links).where((l) => eq(l.workspace, "big")));
		const before = visits();
		const run = window.select({ through: ["big", "t00049"], limit: -1 });
		expect(await readOf(run)).toHaveLength(50);
		expect(visits() - before).toBeLessThanOrEqual(51);
		expect(await explained(run)).toMatch(/^SEARCH t USING PRIMARY KEY \(workspace=\? AND thing<\?\)/);
	});

	// Before: SQLite took the prefix as its index range and tested the cursor row by row (3,000 rows: 49,500 visits).
	it("writes the bound before the condition: the cursor wins over the condition's own range on its column", async () => {
		const rows = Array.from({ length: 3_000 }, (_, i) => ({
			workspace: keyOf("s", i),
			archivedAt: 7,
			pathText: `p/${keyOf("s", i)}/`,
		}));
		for (let i = 0; i < 1_000; i++)
			rows.push({ workspace: keyOf("l", i), archivedAt: 0, pathText: `p/${keyOf("l", i)}/` });
		const { plan, visits } = await counting(Lines, rows);
		const restored = plan(
			query(Lines)
				.where((l) => and(eq(l.archivedAt, 7), prefix(l.pathText, "p/")))
				.orderBy((l) => l.pathText),
		);
		const read = await paged(restored, 100, visits);
		expect(read.rows).toHaveLength(3_000);
		// SQLite seeks a row value by its first column and tests the rest: the cursor's own row is reached again.
		expect(read.visited).toBeLessThanOrEqual(3_000 + 2 * read.pages);
		const next = restored.select({ after: ["p/s00099/", "s00099"], limit: 100 });
		expect(await explained(next)).toMatch(
			/^SEARCH t USING COVERING INDEX \S*:archived_under \(archivedAt=\? AND \(pathText,workspace\)>\(\?,\?\) AND pathText<\?\)/,
		);
	});

	// Before: SQLite looked every listed key up from the first and tested the cursor row by row (1,000 keys × 3 rows
	// beside one key of 3,000 rows: 738,000 visits for 12,000 rows in pages of 100, in the probe on main).
	it("reads a list's page in arms: the cursor's key past it, the listed keys after it", async () => {
		const { plan, visits } = await counting(Links, links(1_000));
		const listed = [...Array.from({ length: 1_000 }, (_, i) => keyOf("w", i)), "big"];
		for (const direction of ["asc", "desc"] as const) {
			const q = query(Links)
				.where((l) => inArray(l.workspace, listed))
				.orderBy((l) => l.workspace, direction);
			const read = await paged(plan(q), 100, visits);
			expect(read.rows).toHaveLength(6_000);
			expect(read.rows[direction === "asc" ? 0 : 5_999]).toBe("big/t00000");
			expect(read.visited).toBeLessThanOrEqual(6_000 + 2 * read.pages);
		}
		const next = plan(query(Links).where((l) => inArray(l.workspace, listed))).select({
			after: ["big", "t00099"],
			limit: 100,
		});
		expect(next.sql).toMatch(/UNION ALL/);
		expect(await explained(next)).toMatch(/SEARCH t USING PRIMARY KEY \(workspace=\? AND thing>\?\)/);
	});

	it("reads what the bound's row value says, for every range: kept, dropped, armed, or from another where", async () => {
		const rows = ["a", "b", "c", "d"].flatMap((workspace, at) =>
			Array.from({ length: at + 1 }, (_, i) => ({ workspace, thing: `x${i}` })),
		);
		const { plan } = await counting(Links, rows);
		const compare = (a: readonly string[], b: readonly string[]): number => {
			for (let at = 0; at < Math.min(a.length, b.length); at++) if (a[at] !== b[at]) return a[at]! < b[at]! ? -1 : 1;
			return 0;
		};
		const positions = [
			["a"],
			["b"],
			["c"],
			["e"],
			["a", "x0"],
			["b", "x0"],
			["b", "x1"],
			["c", "x1"],
			["c", "x9"],
			["d", "x2"],
			["", ""],
		];
		const queries = [
			query(Links).where((l) => eq(l.workspace, "b")),
			query(Links).where((l) => eq(l.workspace, "c")),
			query(Links).where((l) => inArray(l.workspace, ["a", "b", "d"])),
			query(Links).where((l) => and(inArray(l.workspace, ["b", "d"]), eq(l.thing, "x1"))),
			query(Links).where((l) => inArray(l.workspace, ["b"])),
		];
		for (const base of queries) {
			for (const direction of ["asc", "desc"] as const) {
				const read = plan(base.orderBy((l) => l.workspace, direction));
				const sign = direction === "asc" ? 1 : -1;
				const all = (await readOf(read.select({ limit: -1 }))).map((row) => row.split("/"));
				for (const after of [undefined, ...positions]) {
					for (const through of [undefined, ...positions]) {
						if (after === undefined && through === undefined) continue;
						const expected = all
							.filter((row) => after === undefined || sign * compare(row, after) > 0)
							.filter((row) => through === undefined || sign * compare(row, through) <= 0)
							.map((row) => row.join("/"));
						const range = {
							...(after === undefined ? {} : { after }),
							...(through === undefined ? {} : { through }),
						};
						expect([after, through, await readOf(read.select({ ...range, limit: -1 }))]).toEqual([
							after,
							through,
							expected,
						]);
					}
				}
			}
		}
	});

	// Round 1 (Astra): with every one of 32 positions kept the mask read as "no bound", and the first page repeated.
	it("pages an order of any width: from 30 columns on the bound is written whole", async () => {
		const names = Array.from({ length: 32 }, (_, at) => `c${at}`);
		const Wide = defineTable("wide", {
			version: 1,
			columns: Object.fromEntries(names.map((name) => [name, int()])),
			key: ["c31"],
		});
		let q = query(Wide);
		for (const name of names.slice(0, -1)) q = q.orderBy((w) => w[name as keyof typeof w] as never);
		const tie = (key: number) => Object.fromEntries(names.map((name, at) => [name, at === 31 ? key : 0]));
		const { plan } = await counting(Wide, [tie(1), tie(2), tie(3)]);
		const wide = plan(q);
		const keys: unknown[] = [];
		let after: string | undefined;
		for (let page = 0; page < 3; page++) {
			const read = await readPage(store, wide, 1, after, context);
			keys.push(...read.stored.map((row) => row.c31));
			after = read.next;
		}
		expect([keys, after]).toEqual([[1, 2, 3], undefined]);
		const second = Object.values(tie(2)) as number[];
		expect((await readOf(wide.select({ through: second, limit: -1 }))).map((row) => row.split("/")[31])).toEqual([
			"1",
			"2",
		]);
		expect(await readOf(wide.select({ after: second, through: second, limit: -1 }))).toEqual([]);
	});

	// Round 1 (Astra): the membership test normalized a lone surrogate the list's JSON kept, so an arm read a key the
	// condition never matched.
	it("compares a list as the store keeps text: a lone surrogate is U+FFFD in the list, its arms and its result", async () => {
		const Keys = defineColumns("probe.keys", { columns: { ws: str(), k: int() }, key: ["ws", "k"] });
		const Raw = defineTable("raw", { version: 1, columns: { ...Keys.columns }, key: ["ws", "k"], exposes: Keys });
		const rows = ["ok", "\ufffd", "zz"].flatMap((ws) => [0, 1].map((k) => ({ ws, k })));
		const { plan } = await counting(Raw, rows);
		const raw = plan(query(Raw).whereNode(Keys, { inArray: ["ws", ["ok", "\udfff"]] }));
		const all = await readOf(raw.select({ limit: -1 }));
		expect(all).toEqual(["ok/0", "ok/1", "\ufffd/0", "\ufffd/1"]);
		for (const after of [["ok"], ["ok", 0], ["\ufffd"], ["\ufffd", 0], ["\udfff", 0], ["zz", 0]]) {
			const expected = all.filter((row) => {
				const [ws, k] = row.split("/") as [string, string];
				const [aw, ak] = after as [string, number?];
				const at = aw.toWellFormed();
				return ws > at || (ws === at && ak !== undefined && Number(k) > ak);
			});
			expect([after, await readOf(raw.select({ after, limit: -1 }))]).toEqual([after, expected]);
		}
	});

	// Round 1 (Astra): a list-led plan encoded its list twice, a count plan too, though a count reads no arms.
	it("encodes a list once per plan, a count's too", async () => {
		const { plan } = await counting(Links, []);
		const many = Array.from({ length: 10_000 }, (_, at) => keyOf("w", at));
		const q = query(Links).where((l) => inArray(l.workspace, many));
		const table = plan(q).table;
		for (const shape of ["rows", "count"] as const) {
			const encode = vi.spyOn(JSON, "stringify");
			try {
				new ReadPlan(q, table, {}, shape, store.reads);
				expect([
					shape,
					encode.mock.calls.filter(
						([value]) => value === many || (Array.isArray(value) && value.length === 10_000),
					).length,
				]).toEqual([shape, 1]);
			} finally {
				encode.mockRestore();
			}
		}
		const listed = plan(q).select({ after: ["w00001", "a"], limit: 10 });
		expect(listed.sql).toMatch(/^WITH l0\(value\) AS MATERIALIZED/);
		expect(listed.params.filter((param) => typeof param === "string" && param.startsWith("["))).toHaveLength(1);
	});

	// Round 1 (Astra's cost probe): a column fixed to one value before the listed lead, both left out where they may
	// be.
	it("seeks within a fixed key that precedes the listed lead", async () => {
		const Data = defineTable("data", {
			version: 1,
			columns: { team: str(), ws: str(), k: int() },
			key: ["team", "ws", "k"],
		});
		const rows = Array.from({ length: 3_000 }, (_, k) => ({ team: "t", ws: k < 2_000 ? "big" : "small", k }));
		const { plan, visits } = await counting(Data, rows);
		for (const q of [
			query(Data).where((d) => and(eq(d.team, "t"), inArray(d.ws, ["big", "small"]))),
			query(Data).where((d) => eq(d.team, "t")),
		]) {
			const read = await paged(plan(q), 100, visits);
			expect(read.rows).toHaveLength(3_000);
			expect(read.visited).toBeLessThanOrEqual(3_000 + 2 * read.pages);
		}
	});

	// Round 1 (Astra): the price of the bounds first. A cursor from another `where`, before the condition's own range,
	// is SQLite's range: the rows between are tested once (here 4,900), then the condition's range is read.
	it("reads a cursor from another where before the condition's range right, testing the rows between once", async () => {
		const Tagged = defineTable("tagged", {
			version: 1,
			columns: { id: int(), ws: str(), tag: int() },
			key: ["id"],
			indexes: { i: ["tag", "ws"] },
		});
		const rows = Array.from({ length: 5_000 }, (_, id) => ({
			id,
			ws: `${id < 4_900 ? "a/" : "z/"}${String(id).padStart(4, "0")}`,
			tag: 42,
		}));
		const { plan, visits } = await counting(Tagged, rows);
		const tagged = plan(
			query(Tagged)
				.where((t) => and(eq(t.tag, 42), prefix(t.ws, "z/")))
				.orderBy((t) => t.ws),
		);
		const before = visits();
		const read = await readOf(tagged.select({ after: ["a/0000", 0], limit: 51 }));
		expect([read.length, read[0]]).toEqual([51, "4900/z/4900/42"]);
		expect(visits() - before).toBeLessThanOrEqual(4_900 + 51);
	});

	// Round 1 (Opus S2, Astra's `common`): a partner column in the order, under arms and plain; every range, and the
	// probe and the keyed lookup within it.
	it("reads a joined read's ranges right, a partner column in the order, and probes and pairs within them", async () => {
		const tables = await seeded();
		const name = (row: StoredRead) => [row.team, row["sessions.columns:lastTouch"], row.session] as const;
		const rowsOf = async (statement: { readonly sql: string; readonly params: readonly unknown[] }) =>
			await store.read(
				(executor) => executor.all<StoredRead>(statement.sql, ...(statement.params as never[])),
				context,
			);
		const compare = (a: readonly unknown[], b: readonly unknown[]): number => {
			for (let at = 0; at < Math.min(a.length, b.length); at++) {
				if (a[at] !== b[at]) return (a[at] as never) < (b[at] as never) ? -1 : 1;
			}
			return 0;
		};
		let armed = 0;
		for (const direction of ["asc", "desc"] as const) {
			const q = query(Teams)
				.where((t) => inArray(t.team, ["u12", "u14", "u99"]))
				.join(SessionColumns, (t) => ({ id: t.session }))
				.orderBy((t) => t.team, direction)
				.orderBy((_t, s) => s.lastTouch, direction);
			const read = new ReadPlan(q, tables.get(Teams)!, {}, "rows", store.reads);
			const all = (await rowsOf(read.select({ limit: -1 }))).map(name);
			const sign = direction === "asc" ? 1 : -1;
			const positions: (readonly unknown[])[] = [["u10"], ["u13"], ["u12", 5], ["u14", 10, "s1"], ["u99"]];
			for (const row of all) positions.push(row.slice(0, 1), row.slice(0, 2), row);
			for (const after of [undefined, ...positions]) {
				for (const through of [undefined, ...positions]) {
					if (after === undefined && through === undefined) continue;
					const range = {
						...(after === undefined ? {} : { after: after as never }),
						...(through === undefined ? {} : { through: through as never }),
					};
					const expected = all
						.filter((row) => after === undefined || sign * compare(row, after) > 0)
						.filter((row) => through === undefined || sign * compare(row, through) <= 0);
					const statement = read.select({ ...range, limit: -1 });
					if (statement.sql.startsWith("WITH")) armed++;
					const rows = (await rowsOf(statement)).map(name);
					expect([after, through, rows]).toEqual([after, through, expected]);
					for (const [team, session] of [
						["u12", "s0"],
						["u12", "s1"],
						["u14", "s1"],
					] as const) {
						const hit = expected.filter((row) => row[0] === team && row[2] === session);
						const probed = read.probe({ ...range, limit: 1 }, ["team", "session"], [team, session]);
						const paired = read.paired(range, ["team", "session"], [team, session]);
						const found = await rowsOf(probed);
						const pairs = await rowsOf(paired);
						expect([after, through, team, session, found.length, pairs.map(name)]).toEqual([
							after,
							through,
							team,
							session,
							hit.length,
							hit,
						]);
					}
				}
			}
		}
		expect(armed).toBeGreaterThan(0);
	});
});
