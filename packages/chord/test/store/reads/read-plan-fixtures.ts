// Tables, rows and stores shared by the `read-plan` tests (split for the 800-line limit); `store` is the running
// test's store, which each test file closes after each test.

import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { bool, int, opt, str } from "../../../src/contracts/index.ts";
import { defineColumns } from "../../../src/store/columns/column-set.ts";
import type { StagedWrite } from "../../../src/store/commit-step/step.ts";
import type { Query } from "../../../src/store/queries/query.ts";
import { ReadPlan, type ShapeSlot, type StoredRead } from "../../../src/store/reads/read-plan.ts";
import type { ChordStore } from "../../../src/store/store.ts";
import { defineTable, type TableDefinition } from "../../../src/store/tables/table.ts";
import { TableChanges } from "../../../src/store/tables/table-changes.ts";
import { memoryStore, tableIn, visitCountingStore } from "../../support/stores.ts";

export const SessionColumns = defineColumns("sessions.columns", {
	columns: { id: str(), app: str(), private: bool(), lastTouch: int(), archivedAt: opt(int()) },
	key: ["id"],
});

export const Sessions = defineTable("sessions", {
	version: 1,
	columns: { ...SessionColumns.columns, title: str() },
	key: ["id"],
	indexes: { by_app: ["app", "lastTouch"] },
	exposes: SessionColumns,
});

export const TeamSessions = defineColumns("club.team-sessions", {
	columns: { team: str(), session: str() },
	key: ["team", "session"],
	indexes: { ofSession: ["session"] },
});

export const Teams = defineTable("teams", {
	version: 1,
	columns: { ...TeamSessions.columns, note: opt(str()) },
	key: ["team", "session"],
	indexes: { of_session: ["session"] },
	exposes: TeamSessions,
});

export const Notes = defineTable("notes", {
	version: 1,
	columns: { id: int(), session: opt(str()), n: int() },
	key: ["id"],
});

export const FENCE = { admit: () => true, adopt: () => {} };

/** The store the running test opened; each test file closes it after each test. */
export let store: ChordStore;

/** Make `opened` the running test's store. */
export function useStore(opened: ChordStore): ChordStore {
	store = opened;
	return opened;
}

/** A store with the three tables, their sets bound, and some rows. */
export async function seeded(): Promise<Map<TableDefinition, string>> {
	store = await memoryStore();
	const tables = new Map<TableDefinition, string>();
	const staged: StagedWrite[] = [];
	for (const definition of [Sessions, Teams, Notes] as TableDefinition[]) {
		const handle = await tableIn(store, definition);
		tables.set(definition, handle.sql.table);
		if (definition.exposes !== undefined) {
			store.reads.bind(definition.exposes.name, { table: handle.sql.table, definition }, tables);
		}
		const changes = new TableChanges(handle, staged);
		if (definition === Sessions) {
			for (const [index, app] of ["club", "club", "family", "club"].entries()) {
				changes.put({ id: `s${index}`, app, private: index === 2, lastTouch: 10 * index, title: `t${index}` });
			}
		} else if (definition === Teams) {
			for (const [team, session] of [
				["u12", "s0"],
				["u12", "s1"],
				["u14", "s1"],
				["u12", "gone"],
			]) {
				changes.put({ team, session });
			}
		} else {
			changes.put({ id: 1, session: "s0", n: 1 });
			changes.put({ id: 2, n: 2 });
			changes.put({ id: 3, session: "s2", n: 3 });
		}
	}
	await store.commit(staged, FENCE, context);
	return tables;
}

/** The query plan SQLite chose for a statement, one line per step. */
export async function explained(statement: {
	readonly sql: string;
	readonly params: readonly unknown[];
}): Promise<string> {
	const steps = await store.read(
		(executor) =>
			executor.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${statement.sql}`, ...(statement.params as never[])),
		context,
	);
	return steps.map(({ detail }) => detail).join("; ");
}

export const Links = defineTable("links", {
	version: 1,
	columns: { workspace: str(), thing: str() },
	key: ["workspace", "thing"],
});

/** `prefix` and the index `i`, padded to sort as numbers do. */
export const keyOf = (prefix: string, i: number): string => `${prefix}${String(i).padStart(5, "0")}`;

/** A visit-counting store with `rows` of `definition` (one commit); the table's plan of `q` and the visit counter. */
export async function counting(definition: TableDefinition, rows: readonly { readonly [column: string]: unknown }[]) {
	const counted = await visitCountingStore();
	store = counted.store;
	const handle = await tableIn(store, definition);
	const staged: StagedWrite[] = [];
	const changes = new TableChanges(handle, staged);
	for (const row of rows) changes.put(row as never);
	await store.commit(staged, FENCE, context);
	return {
		plan: (q: Query, shape: "rows" | "count" = "rows", slot?: ShapeSlot) =>
			new ReadPlan(q, handle.sql.table, {}, shape, store.reads, slot),
		visits: counted.visits,
	};
}

/** Links: `big` with 3,000 rows, `w00000`… with 3 rows each (`keys` of them), `u00000`… with one each. */
export function links(keys: number): { workspace: string; thing: string }[] {
	const rows = Array.from({ length: 3_000 }, (_, i) => ({ workspace: "big", thing: keyOf("t", i) }));
	for (let i = 0; i < keys; i++) for (const thing of ["a", "b", "c"]) rows.push({ workspace: keyOf("w", i), thing });
	for (let i = 0; i < 1_000; i++) rows.push({ workspace: keyOf("u", i), thing: "a" });
	return rows;
}

/** The rows a statement reads, each as its values joined. */
export async function readOf(statement: {
	readonly sql: string;
	readonly params: readonly unknown[];
}): Promise<string[]> {
	const rows = await store.read(
		(executor) => executor.all<StoredRead>(statement.sql, ...(statement.params as never[])),
		context,
	);
	return rows.map((row) => Object.values(row).join("/"));
}
