// A named query's shared shape and a plan's statement texts (hot-path pass and review); split from
// `read-plan.test.ts` for the 800-line limit.

import { afterEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { int, str } from "../../../src/contracts/index.ts";
import { Batch } from "../../../src/state/internal.ts";
import { defineColumns } from "../../../src/store/columns/column-set.ts";
import type { StagedWrite } from "../../../src/store/commit-step/step.ts";
import {
	and,
	compile,
	eq,
	exists,
	gt,
	inArray,
	ne,
	or,
	prefix,
	type WhereNode,
} from "../../../src/store/expression/expression.ts";
import { OpenQuery } from "../../../src/store/queries/open-query.ts";
import { type Query, query } from "../../../src/store/queries/query.ts";
import type { ReadRun } from "../../../src/store/reads/read.ts";
import { ReadPlan, type ShapeSlot, type StoredRead } from "../../../src/store/reads/read-plan.ts";
import { ReadRefresh } from "../../../src/store/reads/reads.ts";
import { defineTable, type TableDefinition } from "../../../src/store/tables/table.ts";
import { TableChanges } from "../../../src/store/tables/table-changes.ts";
import type { TableHandle } from "../../../src/store/tables/table-handle.ts";
import { expectCollected, metered } from "../../support/observation.ts";
import { memoryStore, tableIn } from "../../support/stores.ts";
import {
	counting,
	Links,
	readOf,
	SessionColumns,
	Sessions,
	seeded,
	store,
	TeamSessions,
	Teams,
	useStore,
} from "./read-plan-fixtures.ts";

afterEach(async () => {
	await store?.close(context);
});

describe("a named query's shape, shared (hot-path pass)", () => {
	const ofApp = (app: string) => query(Sessions).where((s) => eq(s.app, app));
	const inTeams = (app: string) =>
		query(Sessions).where((s) => and(eq(s.app, app), exists(TeamSessions, { session: s.id })));

	/** Opens a read of `q` sharing its shape through `slot`, loaded; its runs collected. */
	async function opened(q: Query, slot: ShapeSlot, tables: Map<TableDefinition, string>, batch: Batch) {
		const spec = { query: q, table: tables.get(Sessions)!, projection: {}, owner: tables, shapes: slot };
		const open = new OpenQuery({ store, batch }, spec, "rows", { rebound: () => {} }, context);
		const runs: ReadRun[] = [];
		const read = open.read({ kind: "rows", range: { limit: 10 } }, { adopt: (run) => void runs.push(run) });
		await read.load(context);
		return {
			open,
			read,
			runs,
			plan: () => (open.compiled as Extract<typeof open.compiled, { kind: "compiled" }>).plan,
		};
	}

	/** Commits `write`'s writes to `handle`'s table with the refresh a transaction stages: its runs, probes and skips. */
	async function costOf(handle: TableHandle, batch: Batch, write: (changes: TableChanges) => void) {
		const meter = await metered();
		const staged: StagedWrite[] = [];
		const changes = new TableChanges(handle, staged);
		write(changes);
		const refresh = new ReadRefresh(store.reads, [handle.sql.table], () => changes.changes(), meter.context);
		staged.push(refresh.write);
		const fence = { admit: () => true, adopt: () => batch.commit(() => refresh.adopt(), meter.context) };
		await store.commit(staged, fence, meter.context);
		const counts = meter.counts();
		return [counts["chord.query.runs"] ?? 0, counts["chord.query.probes"] ?? 0, counts["chord.query.skips"] ?? 0];
	}

	it("is one for plans whose products are equal, and never across other texts, slots or none", async () => {
		const tables = await seeded();
		const slot: ShapeSlot = { last: undefined };
		const plan = (q: Query, shared: ShapeSlot | undefined = slot) =>
			new ReadPlan(q, tables.get(Sessions)!, {}, "rows", store.reads, shared);
		const club = plan(ofApp("club"));
		const family = plan(ofApp("family"));
		expect(family.uses).toBe(club.uses);
		expect(family.select({ limit: 5 }).sql).toBe(club.select({ limit: 5 }).sql);
		expect([club.select({ limit: 5 }).params, family.select({ limit: 5 }).params]).toEqual([
			["club", 5],
			["family", 5],
		]);
		// Equalities stay the read's own.
		expect([[...club.equalities], [...family.equalities]]).toEqual([[["app", ["club"]]], [["app", ["family"]]]]);
		// A prefix with an upper bound is a range, one without (only U+10FFFF) a lower bound alone: other texts.
		const bounded = plan(query(Sessions).where((s) => prefix(s.id, "s")));
		const unbounded = plan(query(Sessions).where((s) => prefix(s.id, "\u{10FFFF}")));
		expect(unbounded.select({ limit: 1 }).sql).not.toBe(bounded.select({ limit: 1 }).sql);
		expect(unbounded.uses).not.toBe(bounded.uses);
		// One slot holds the last shape: the club's is made again, other slots and none share nothing.
		expect(plan(ofApp("club")).uses).not.toBe(club.uses);
		expect(plan(ofApp("club"), { last: undefined }).uses).not.toBe(club.uses);
		const alone = () => new ReadPlan(ofApp("club"), tables.get(Sessions)!, {}, "rows", store.reads);
		expect(alone().uses).not.toBe(alone().uses);
	});

	it("normalizes a condition's equalities once per plan, not per registration of a read (hot-path review)", async () => {
		// Astra, 0c796cefb: a list's pages register again as they split and merge; an `inArray` of 10,000 strings
		// (past the bucket limit) was normalized again at each registration.
		useStore(await memoryStore());
		const Docs = defineTable("docs", { version: 1, columns: { id: str() }, key: ["id"] });
		const ids = Array.from({ length: 10_000 }, (_, at) => String(at));
		const handle = await tableIn(store, Docs);
		const spec = {
			query: query(Docs).where((row) => inArray(row.id, ids)),
			table: handle.sql.table,
			projection: {},
			owner: handle,
		};
		const open = new OpenQuery(
			{ store, batch: new Batch(() => {}, undefined) },
			spec,
			"rows",
			{ rebound: () => {} },
			context,
		);
		const toWellFormed = String.prototype.toWellFormed;
		let normalized = 0;
		const spy = vi.spyOn(String.prototype, "toWellFormed").mockImplementation(function (this: string) {
			normalized++;
			return toWellFormed.call(this);
		});
		try {
			for (let page = 0; page < 20; page++) {
				open.read(
					{ kind: "rows", range: { after: [String(page)], through: [String(page + 1)], limit: 1 } },
					{
						adopt: () => {},
					},
				);
			}
		} finally {
			spy.mockRestore();
			open.close();
		}
		expect(normalized).toBe(0);
	});

	it("leaves the equalities per read: two reads of one shape are filed under their own buckets", async () => {
		const tables = await seeded();
		const batch = new Batch(() => {}, undefined);
		const slot: ShapeSlot = { last: undefined };
		const club = await opened(ofApp("club"), slot, tables, batch);
		const family = await opened(ofApp("family"), slot, tables, batch);
		expect(family.plan().uses).toBe(club.plan().uses);
		const sessions = await tableIn(store, Sessions);
		// A new family session: the family read alone is a candidate; its probe finds the row and it runs.
		const put = { id: "s9", app: "family", private: false, lastTouch: 90, title: "t9" };
		expect(await costOf(sessions, batch, (changes) => changes.put(put))).toEqual([1, 1, 0]);
		expect(club.runs).toHaveLength(1);
		expect(family.runs.at(-1)).toMatchObject({ kind: "rows", result: { rows: [{ id: "s2" }, { id: "s9" }] } });
	});

	it("follows a rebound exists table into its uses, and a refused binding neither installs nor revives a shape", async () => {
		const tables = await seeded();
		const batch = new Batch(() => {}, undefined);
		// The same set with a key the match is no part of: a written row may pair with other sessions before and after.
		const ByTeam = defineColumns("club.team-sessions", {
			columns: TeamSessions.columns,
			key: ["team"],
			indexes: { ofSession: ["session"] },
		});
		const byTeamTable = defineTable("teams-by-team", {
			version: 1,
			columns: ByTeam.columns,
			key: ["team"],
			indexes: { of_session: ["session"] },
			exposes: ByTeam,
		});
		const Retyped = defineColumns("club.team-sessions", { columns: { team: str(), session: int() }, key: ["team"] });
		const retypedTable = defineTable("teams-retyped", {
			version: 1,
			columns: Retyped.columns,
			key: ["team"],
			exposes: Retyped,
		});
		const teams = await tableIn(store, Teams);
		const byTeam = await tableIn(store, byTeamTable as TableDefinition);
		const retyped = await tableIn(store, retypedTable as TableDefinition);
		const bind = (handle: TableHandle) =>
			store.reads.bind(TeamSessions.name, { table: handle.sql.table, definition: handle.definition }, tables);
		const slot: ShapeSlot = { last: undefined };
		const club = await opened(inTeams("club"), slot, tables, batch);
		const existsUse = () => club.plan().uses.find(({ role }) => role === "exists")!;
		expect(existsUse().stable).toBe(true);
		// A team row of a family session: the probe finds no club session for it.
		expect(await costOf(teams, batch, (changes) => changes.put({ team: "u20", session: "s2" }))).toEqual([0, 1, 1]);

		bind(byTeam);
		await club.read.load(context);
		expect(existsUse().stable).toBe(false);
		const unstable = club.plan().uses;
		const family = await opened(inTeams("family"), slot, tables, batch);
		expect(family.plan().uses).toBe(unstable);
		// Not stable: the read runs, no probe can rule the write out.
		expect(await costOf(byTeam, batch, (changes) => changes.put({ team: "u20", session: "s2" }))).toEqual([2, 0, 0]);

		bind(retyped);
		await club.read.load(context);
		expect(club.runs.at(-1)).toMatchObject({ kind: "failed" });
		expect(((club.runs.at(-1) as Extract<ReadRun, { kind: "failed" }>).error as Error).message).toBe(
			'column "session" of column set "club.team-sessions" is not what this read was written for',
		);
		expect(slot.last?.deref()?.uses).toBe(unstable);
		// Neither read is registered: a write to the refused table runs, probes and skips nothing.
		expect(await costOf(retyped, batch, (changes) => changes.put({ team: "u20", session: 2 }))).toEqual([0, 0, 0]);

		bind(teams);
		await club.read.load(context);
		await family.read.load(context);
		expect(existsUse().stable).toBe(true);
		expect(club.plan().uses).not.toBe(unstable);
		expect(family.plan().uses).toBe(club.plan().uses);
	});

	it("is collected with its last read; the first read's query and condition go before it", async () => {
		const tables = await seeded();
		const batch = new Batch(() => {}, undefined);
		const slot: ShapeSlot = { last: undefined };
		const condition = (app: string) => compile(SessionColumns, eq(SessionColumns.refs.app, app));
		const first = await (async () => {
			const node = condition("club");
			const q = query(Sessions).whereNode(SessionColumns, node);
			const { open } = await opened(q, slot, tables, batch);
			return { open, node: new WeakRef(node as object), query: new WeakRef(q) };
		})();
		const second = await opened(query(Sessions).whereNode(SessionColumns, condition("family")), slot, tables, batch);
		expect(slot.last?.deref()?.uses).toBe(second.plan().uses);
		first.open.close();
		const { node, query: q } = first;
		(first as { open?: OpenQuery }).open = undefined;
		await expectCollected(node, q);
		expect(slot.last?.deref()?.uses).toBe(second.plan().uses);
		second.open.close();
		const shape = slot.last!;
		(second as { open?: OpenQuery }).open = undefined;
		(second as { plan?: unknown }).plan = undefined;
		(second as { read?: unknown }).read = undefined;
		await expectCollected(shape);
	});
});

describe("a plan's statement texts (hot-path review)", () => {
	// Round 1 (Opus S1): lists of one value and of two have one condition text; only `lead` tells their shapes apart.
	it("gives plans of one named query whose lists differ in length their own shapes: a one-value list reads plainly", async () => {
		const tables = await seeded();
		const slot: ShapeSlot = { last: undefined };
		const two = new ReadPlan(
			query(Teams).where((t) => inArray(t.team, ["u12", "u14"])),
			tables.get(Teams)!,
			{},
			"rows",
			store.reads,
			slot,
		);
		expect(two.select({ after: ["u12", "s0"], limit: 10 }).sql).toMatch(/^WITH /);
		const one = new ReadPlan(
			query(Teams).where((t) => inArray(t.team, ["u12"])),
			tables.get(Teams)!,
			{},
			"rows",
			store.reads,
			slot,
		);
		const foreign = one.select({ after: ["u10", "x"], limit: 10 });
		expect(foreign.sql).not.toMatch(/^WITH /);
		const rows = await store.read(
			(executor) => executor.all<StoredRead>(foreign.sql, ...(foreign.params as never[])),
			context,
		);
		expect(rows.map((row) => row.session)).toEqual(["gone", "s0", "s1"]);
	});

	// Round 2 (Opus M1): a CTE per distinct array made two conditions of one text differ in their arms; now one CTE per
	// list term in render order, whatever arrays the terms hold.
	it("shares a shape between plans whose list terms share one array or hold equal ones, reading each right", async () => {
		const PairColumns = defineColumns("pairs.columns", {
			columns: { a: str(), b: str(), k: str() },
			key: ["a", "b", "k"],
		});
		const Pairs = defineTable("pairs", {
			version: 1,
			columns: { ...PairColumns.columns },
			key: ["a", "b", "k"],
			exposes: PairColumns,
		});
		const rows = ["p", "q"].flatMap((a) => ["p", "q"].flatMap((b) => ["1", "2"].map((k) => ({ a, b, k }))));
		const { plan } = await counting(Pairs, rows);
		const shared = ["p", "q"];
		const sharing = { and: [{ inArray: ["a", shared] }, { inArray: ["b", shared] }] };
		const equal = { and: [{ inArray: ["a", ["p", "q"]] }, { inArray: ["b", ["p", "q"]] }] };
		const after = { after: ["p", "p", "1"], limit: 100 };
		const expected = ["pp2", "pq1", "pq2", "qp1", "qp2", "qq1", "qq2"];
		for (const order of [
			[sharing, equal],
			[equal, sharing],
		]) {
			const slot: ShapeSlot = { last: undefined };
			const texts: string[] = [];
			for (const node of order) {
				const read = plan(query(Pairs).whereNode(PairColumns, node), "rows", slot);
				const statement = read.select(after);
				texts.push(statement.sql);
				expect((await readOf(statement)).map((row) => row.replaceAll("/", ""))).toEqual(expected);
			}
			expect(texts[0]).toBe(texts[1]);
		}
	});

	// Round 2 (Astra M2): with a CTE per distinct array, a later plan of the same text bound its lists under another
	// plan's names and read a row outside its filter.
	it("reads a list term from its own CTE when another plan of the shape repeated an array elsewhere", async () => {
		const Columns = defineColumns("probe.cols", {
			columns: { ws: int(), tag: int(), audience: int(), id: int() },
			key: ["ws", "id"],
		});
		const Docs = defineTable("docs", {
			version: 1,
			columns: { ...Columns.columns },
			key: ["ws", "id"],
			exposes: Columns,
		});
		const { plan } = await counting(Docs, [
			{ ws: 1, tag: 9, audience: 9, id: 1 },
			{ ws: 1, tag: 9, audience: 1, id: 2 },
		]);
		const [a, b] = [[1, 2], [9]];
		const q = (last: number[]) =>
			query(Docs).whereNode(Columns, {
				and: [{ inArray: ["ws", a] }, { inArray: ["tag", b] }, { inArray: ["audience", last] }],
			});
		const slot: ShapeSlot = { last: undefined };
		const after = { after: [1, 0], limit: 10 };
		const ids = async (read: ReadPlan) => (await readOf(read.select(after))).map((row) => row.split("/")[3]);
		expect(await ids(plan(q(a), "rows", slot))).toEqual(["2"]);
		expect(await ids(plan(q(b), "rows", slot))).toEqual(["1"]);
		expect(await ids(plan(q(b)))).toEqual(["1"]);
	});

	// Round 2 (mutation): the lead's list is the arms' `l0` wherever the condition renders it.
	it("binds the lead's list as the arms' first whatever its place among the condition's lists", async () => {
		const rows = ["a", "b", "c"].flatMap((workspace) => ["x", "y", "z"].map((thing) => ({ workspace, thing })));
		const { plan } = await counting(Links, rows);
		const read = plan(
			query(Links).where((l) =>
				and(
					inArray(l.thing, ["x", "z"]),
					or(eq(l.thing, "q"), inArray(l.thing, ["y", "z"])),
					inArray(l.workspace, ["a", "c"]),
				),
			),
		);
		const statement = read.select({ after: ["a", "x"], limit: 10 });
		expect(statement.sql).toMatch(/^WITH l0/);
		expect(await readOf(statement)).toEqual(["a/z", "c/z"]);
	});

	// Round 3: the lead's term object may stand twice, the first time inside an `or`; each term reads its own values.
	it("reads a list term object that stands twice, inside an or before the lead and as the lead", async () => {
		const PairColumns = defineColumns("pairs.columns", {
			columns: { a: str(), b: str(), k: str() },
			key: ["a", "b", "k"],
		});
		const Pairs = defineTable("pairs", {
			version: 1,
			columns: { ...PairColumns.columns },
			key: ["a", "b", "k"],
			exposes: PairColumns,
		});
		const rows = ["p", "q", "r"].flatMap((a) => ["p", "q"].flatMap((b) => ["1", "2"].map((k) => ({ a, b, k }))));
		const { plan } = await counting(Pairs, rows);
		const lead = { inArray: ["a", ["p", "r"]] };
		const node = { and: [{ or: [lead, { eq: ["b", "q"] }] }, { inArray: ["k", ["2"]] }, lead] };
		const read = plan(query(Pairs).whereNode(PairColumns, node));
		const statement = read.select({ after: ["p", "p", "2"], limit: 10 });
		expect(statement.sql).toMatch(/^WITH l0/);
		expect(await readOf(statement)).toEqual(["p/q/2", "r/p/2", "r/q/2"]);
	});

	// Round 3 (Astra): finding the lead's list walked the condition again per earlier filter (n × (n - 1) / 2 node
	// reads for n chained filters before it); the render notes it now, one walk whatever the lead's place.
	it("finds the lead's list in one walk of the condition, however many filters come before it", async () => {
		const Docs = defineTable("docs", { version: 1, columns: { ws: int(), k: int(), tag: int() }, key: ["ws", "k"] });
		const { plan } = await counting(Docs, [{ ws: 1, k: 1, tag: 1 }]);
		const reads: Record<string, number> = {};
		for (const place of ["first", "last"] as const) {
			let q = query(Docs);
			const leads = (each: typeof q) => each.where((d) => inArray(d.ws, [1, 2]));
			if (place === "first") q = leads(q);
			for (let at = 0; at < 128; at++) q = q.where((d) => ne(d.tag, at + 10));
			if (place === "last") q = leads(q);
			let read = 0;
			const watch = (node: WhereNode): void => {
				if (!("and" in node)) return;
				const children = node.and;
				for (const child of children) watch(child);
				Object.defineProperty(node, "and", {
					get: () => {
						read++;
						return children;
					},
				});
			};
			watch(q.condition!);
			const docs = plan(q);
			reads[place] = read;
			expect([place, await readOf(docs.select({ after: [1, 0], limit: 20 }))]).toEqual([place, ["1/1/1"]]);
		}
		// About eight reads of each conjunction's terms per plan, the same with the lead first or last.
		expect(reads.last).toBe(reads.first);
		expect(reads.first).toBeLessThanOrEqual(8 * 129);
	});

	// Round 2 (Astra M1): a count's shape has no bounds layout; a rows plan of the same query took it and could not
	// write its cursor.
	it("keeps a count's shape apart from a rows plan's: a list window after a count continues from its cursor", async () => {
		const Ids = defineTable("ids", { version: 1, columns: { id: int() }, key: ["id"] });
		const { plan } = await counting(Ids, [{ id: 1 }, { id: 2 }]);
		const q = query(Ids).where((i) => gt(i.id, 0));
		const slot: ShapeSlot = { last: undefined };
		const count = plan(q, "count", slot).count();
		expect(await readOf(count)).toEqual(["2"]);
		const rows = plan(q, "rows", slot);
		expect(await readOf(rows.select({ limit: 1 }))).toEqual(["1"]);
		expect(await readOf(rows.select({ after: [1], limit: 1 }))).toEqual(["2"]);
	});

	it("finds a probe's text with as few comparisons among thousands of shapes as among a few", () => {
		// astra2, ccd99ec5c: every probe scanned every text rendered so far (4,960 three-column probe shapes: 15 times
		// slower). Past a few the texts are found in a map. Counted, not timed (a ratio of timings failed under the
		// gates' load, ERNDL-1412): each text a probe is compared with reads its columns' length once, and so does the
		// map's key.
		const names = Array.from({ length: 32 }, (_, at) => `v${at}`);
		const Readings = defineTable("readings", {
			version: 1,
			columns: Object.fromEntries(names.map((name) => [name, int()])),
			key: ["v0"],
		});
		const triples = names.flatMap((a, i) =>
			names.slice(i + 1).flatMap((b, j) => names.slice(i + j + 2).map((c) => [a, b, c])),
		);
		const compared = (shapes: readonly string[][]): number => {
			const plan = new ReadPlan(query(Readings), "readings", {}, "rows", new Map());
			for (const columns of shapes) plan.probe({ limit: 1 }, columns, [1, 1, 1]);
			let reads = 0;
			const last = new Proxy(shapes.at(-1)!, {
				get: (target, key, receiver) => {
					if (key === "length") reads++;
					return Reflect.get(target, key, receiver);
				},
			});
			plan.probe({ limit: 1 }, last, [1, 1, 1]);
			return reads;
		};
		expect(triples).toHaveLength(4_960);
		// The last of four: the first text, then the others scanned.
		expect(compared(triples.slice(0, 4))).toBe(4);
		// Among thousands: the first text, the eight scanned, then the map's key.
		expect(compared(triples)).toBe(10);
	});
});
