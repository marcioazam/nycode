// Read plans (slice 14 §3.2, §3.3, §5): a query compiled for the tables it reads right now. The plan resolves each
// column set to the table bound to it, checks every column and match the query uses against that table (a trust
// boundary: conditions arrive as data, and a publisher's reload changes its table), lists the tables the read depends
// on with the columns that matter, and renders its statements: the rows of a range, a count, and the probe.

import { invalid } from "../../data/internal.ts";
import { BOUND_LIMIT, type SqliteValue } from "../../sqlite/index.ts";
import { columnsOf } from "../expression/expression.ts";
import { type Order, quote, type Statement, whereSql } from "../expression/sql.ts";
import type { Query } from "../queries/query.ts";
import type { TableDefinition } from "../tables/table.ts";
import {
	ABSENT,
	AFTER_KEY,
	type ArmsBinding,
	type ArmsCode,
	BoundsLayout,
	boundText,
	entriesOf,
	equalitiesOf,
	firstKept,
	KEYS_BETWEEN,
	keptFrom,
	limits,
	MASKED,
	NO_ARMS,
	NO_PARAMS,
	pushKept,
	SAME_KEY,
	THROUGH_KEY,
	WIDE,
	type Written,
} from "./plan-bounds.ts";
import { PlanShape } from "./plan-shape.ts";
import {
	boundPartner,
	checkExpected,
	conditionSql,
	existsUses,
	fromClause,
	joinedUse,
	NO_COLUMNS,
	OWN,
	ownUse,
	pairedWithOwn,
	selectList,
	sidesOf,
} from "./plan-uses.ts";

/** The table a column set is bound to: its SQL name and the definition its owner declared. */
export type Bound = { readonly table: string; readonly definition: TableDefinition };

/** The store's bindings of column sets, by set name. */
export type Bindings = { get(set: string): Bound | undefined };

/** What a read hands its mapping: columns of the own table, and of the joined set. */
export type Projection = { readonly reads?: readonly string[]; readonly partnerReads?: readonly string[] };

/**
 * One use of a table by a read (a table may be used more than once): its role, the columns of it the read depends
 * on, and the own columns a written row of it pairs with (what the probe is limited by).
 */
export type Use = {
	readonly role: "own" | "joined" | "exists";
	/** The table's SQL name. */
	readonly table: string;
	/** The columns of the table a change of which may change the read's result. */
	readonly depends: ReadonlySet<string>;
	/** The columns a change of which may bring a row into the result that was not in it (not the mapped ones). */
	readonly enters: ReadonlySet<string>;
	/** The table's columns a written row is identified by: the key, or an `exists`' matched columns. */
	readonly pairedBy: readonly string[];
	/** The own columns equal to `pairedBy` (`undefined`: none, the pairing goes through another side). */
	readonly pairs: readonly string[] | undefined;
	/** Whether an equality on `pairs` is keyed in the own table: only then the probe is used. */
	readonly keyed: boolean;
	/** Whether `pairedBy` are key columns of the table: a row then pairs with the same own rows before and after. */
	readonly stable: boolean;
};

/** A position in a read's order: the values of its first order columns (all of them, or a leading part). */
export type Position = readonly SqliteValue[];

/** The rows a statement asks for: after `after`, through `through` (inclusive), at most `limit`. */
export type Range = { readonly after?: Position; readonly through?: Position; readonly limit: number };

/** Where the rows of a range lie, without their number: after `after`, through `through` (inclusive). */
export type Bounds = Pick<Range, "after" | "through">;

/**
 * How many rows `paired` returns at most: one more than a list's window takes from one written row (`store/windows/window.ts`)
 * before it runs instead. A constant of the statement, so in its text (as the probe's `LIMIT 1`).
 */
export const PAIRED_ROWS = 9;

/** A stored row as the backend returns it: own columns by name, the partner's as `<set>:<column>`. */
export type StoredRead = { readonly [column: string]: SqliteValue };

/**
 * The identity of `row` in `columns`, for a set or a map of rows of one read: the value itself for one column (most
 * keys: no text is built per row), `identityOf` the values for several.
 */
export function identity(
	columns: readonly string[],
	row: { readonly [column: string]: SqliteValue | undefined },
): unknown {
	return columns.length === 1 ? row[columns[0]!] : JSON.stringify(columns.map((name) => row[name]));
}

/** The identity of `values`, as `identity` gives it for a row holding them. */
export function identityOf(values: readonly SqliteValue[]): unknown {
	return values.length === 1 ? values[0] : JSON.stringify(values);
}

const NO_EQUALITIES: readonly (readonly [string, readonly SqliteValue[]])[] = [];

/**
 * The last shape the plans of one named query shared (one slot per `OwnQuery`): two reads of the query whose
 * arguments differ only in the condition's values compile to equal shapes, and the second takes the first's. The
 * shape is held weakly: it lives exactly while a plan holds it.
 */
export type ShapeSlot = { last: WeakRef<PlanShape> | undefined };

/**
 * A query compiled against the store's bindings. Its statements select the columns the mapping gets, the own key,
 * the matched own columns and the order columns, so a run can keep the keys the skip test needs. What depends on the
 * query's structure alone (uses, select list, statement texts: about 1 KiB) is its shape, shared through a
 * `ShapeSlot`; a plan keeps of its own only the query and the condition's parameters (and, when its order leads with a
 * listed column, the list's and the rest of the condition's, which its arms bind).
 */
export class ReadPlan {
	readonly query: Query;
	/**
	 * The own columns its condition fixes in its top-level `and` terms, in their order, each with the values a row of
	 * its result may have there: an `eq`'s value, an `inArray`'s list (the first term of a column counts). As stored:
	 * a boolean as 0 or 1, an address as its key. The commit index files the read under them (slice 15 §3) at every
	 * registration, so they are made once, with the plan: a list of entries of exactly their number (a map of one
	 * costs 240 B, this 120 B).
	 */
	readonly equalities: readonly (readonly [string, readonly SqliteValue[]])[];
	readonly #shape: PlanShape;
	/** The condition's parameters, kept for the plan's life: a list of exactly them. */
	readonly #params: readonly SqliteValue[];
	/** A plan whose order leads with a listed column (`PlanShape.lead`): what its arms bind. */
	readonly #armsBinding: ArmsBinding | undefined;

	/**
	 * `shape`: what the plan is read as. A count depends on its condition and match columns only (slice 14 §3.3).
	 * `slot`: where the plans of its named query share their shape, taken only once the whole query was checked.
	 */
	constructor(
		query: Query,
		table: string,
		projection: Projection,
		shape: "rows" | "count",
		bindings: Bindings,
		slot?: ShapeSlot,
	) {
		const { joined, condition } = query;
		this.query = query;
		const order = query.order;
		const sides = sidesOf(joined);
		const partner = joined === undefined ? undefined : boundPartner(joined, bindings);
		checkExpected(query.expected, bindings);
		// A count reads no rows: nothing is mapped and nothing ordered.
		if (projection.reads !== undefined) {
			for (const name of projection.reads) {
				if (!query.table.byName.has(name)) {
					throw invalid("args", `table "${query.table.name}" has no column "${name}"`);
				}
			}
		}
		const counted = shape === "count";
		const reads = counted ? NO_COLUMNS : (projection.reads ?? query.table.columns.map(({ name }) => name));
		const partnerReads = counted ? NO_COLUMNS : (projection.partnerReads ?? [...(joined?.set.byName.keys() ?? [])]);
		const used = [...(condition === undefined ? [] : columnsOf(condition)), ...(counted ? [] : order.columns)];
		const fixed = equalitiesOf(condition, sides);
		this.equalities = fixed.size === 0 ? NO_EQUALITIES : entriesOf(fixed);
		const what = `${query.table.name}: exists`;
		const tested = condition === undefined ? [] : existsUses(condition, (name) => query.column(name), bindings, what);
		const own = ownUse(
			query,
			table,
			used.filter((name) => !sides.isPartner(name)),
			reads,
		);
		const joinedUses = partner === undefined ? [] : [joinedUse(query, partner, used, partnerReads, fixed, sides)];
		const uses = [own, ...joinedUses, ...tested.map((use) => pairedWithOwn(use, query, fixed, sides))];
		const select = selectList(query, uses, reads, partnerReads, counted ? NO_COLUMNS : order.columns, sides);
		const from = fromClause(table, joined, partner);
		const params: SqliteValue[] = [];
		const layout = new BoundsLayout(counted, condition, order.columns, this.equalities, sides);
		const where =
			condition === undefined ? undefined : whereSql(condition, params, conditionSql(sides, bindings, layout.list));
		// A list of exactly its parameters (the one they were pushed to has room for 16 more).
		this.#params = params.length === 0 ? NO_PARAMS : params.slice();
		const { seek, binding } = layout.arms(condition, sides, bindings);
		this.#armsBinding = binding;
		const made = new PlanShape(table, order, uses, sides, joined?.set.name, select, from, where, seek);
		// Every check above passed: only now may the query's last shape be taken, or this one become it.
		const last = slot?.last?.deref();
		if (last?.sameAs(made)) this.#shape = last;
		else {
			this.#shape = made;
			if (slot !== undefined) slot.last = new WeakRef(made);
		}
	}

	/** The own table's SQL name. */
	get table(): string {
		return this.#shape.table;
	}

	get order(): Order {
		return this.#shape.order;
	}

	get uses(): readonly Use[] {
		return this.#shape.uses;
	}

	/**
	 * The rows of `range` in the plan's order; the limit is bound (`BOUND_LIMIT`): one text for every limit. A bound
	 * within a listed lead column reads in arms (`PlanShape.armsText`).
	 */
	select(range: Range): Statement {
		const shape = this.#shape;
		const after = this.#written(range.after);
		const through = this.#written(range.through);
		const arms = this.#arms(range, after, through);
		if (arms !== NO_ARMS) {
			const sql = shape.text("select", after, through, arms, NO_COLUMNS, () => shape.armsText(after, through, arms));
			return { sql, params: this.#armsParams(range, after, through, arms) };
		}
		const sql = shape.text("select", after, through, NO_ARMS, NO_COLUMNS, () => {
			const direction = shape.order.direction === "asc" ? "ASC" : "DESC";
			const sorting = shape.order.columns.map((name) => `${shape.sides.sql(name)} ${direction}`).join(", ");
			return `SELECT ${shape.select} FROM ${shape.from}${shape.filter(after, through)} ORDER BY ${sorting} ${BOUND_LIMIT}`;
		});
		return { sql, params: [...this.#bound(range, after, through), range.limit] };
	}

	/** `count(*)` of the rows matching the condition. */
	count(): Statement {
		const shape = this.#shape;
		const render = (): string => `SELECT count(*) AS count FROM ${shape.from}${shape.filter(ABSENT, ABSENT)}`;
		return { sql: shape.text("count", ABSENT, ABSENT, NO_ARMS, NO_COLUMNS, render), params: this.#params.slice() };
	}

	/**
	 * The probe (slice 14 §3.3): whether a row of `range` has `values` in the own columns `columns`. One row or none.
	 */
	probe(range: Range, columns: readonly string[], values: readonly SqliteValue[]): Statement {
		const shape = this.#shape;
		const after = this.#written(range.after);
		const through = this.#written(range.through);
		const sql = shape.text("probe", after, through, NO_ARMS, columns, () => {
			const filter = shape.filter(after, through);
			const limited = columns.map((name) => `${OWN}.${quote(name)} = ?`).join(" AND ");
			return `SELECT 1 AS found FROM ${shape.from}${filter}${filter === "" ? " WHERE " : " AND "}${limited} LIMIT 1`;
		});
		return { sql, params: [...this.#bound(range, after, through), ...values] };
	}

	/**
	 * At most `PAIRED_ROWS` rows within `bounds` that have `values` in the own columns `columns`, in no order: what a
	 * written row pairs with after its write (a list's window follows its writes by them and places them itself; the
	 * probe asks only whether one exists).
	 */
	paired(bounds: Bounds, columns: readonly string[], values: readonly SqliteValue[]): Statement {
		const shape = this.#shape;
		const after = this.#written(bounds.after);
		const through = this.#written(bounds.through);
		const sql = shape.text("paired", after, through, NO_ARMS, columns, () => {
			const filter = shape.filter(after, through);
			const limited = columns.map((name) => `${OWN}.${quote(name)} = ?`).join(" AND ");
			const where = `${filter}${filter === "" ? " WHERE " : " AND "}${limited}`;
			return `SELECT ${shape.select} FROM ${shape.from}${where} LIMIT ${PAIRED_ROWS}`;
		});
		return { sql, params: [...this.#bound(bounds, after, through), ...values] };
	}

	/**
	 * `position` as the statement writes it (`Written`): every position kept but those the condition fixes to the
	 * value the position holds there. Over every row of the result such a column equals the bound's value, so
	 * leaving it out compares the same, and lets SQLite seek to the bound within the fixed key (with it, SQLite looks
	 * the key up and tests the row value row by row). A position from another `where` (rule 17) that differs there
	 * keeps it.
	 */
	#written(position: Position | undefined): Written {
		if (position === undefined) return ABSENT;
		const fixedIn = this.#shape.fixedIn;
		let kept = 0;
		for (let at = 0; at < Math.min(position.length, MASKED); at++) {
			const entry = fixedIn[at]!;
			const values = entry < 0 ? undefined : this.equalities[entry]![1];
			if (values === undefined || values.length !== 1 || values[0] !== position[at]) kept |= 1 << at;
		}
		return position.length * WIDE + kept;
	}

	/**
	 * The parameters of a statement's filter, in the order `PlanShape.filter` renders them: the bounds' kept values
	 * (after, then through), then the condition's.
	 */
	#bound(range: Bounds, after: Written, through: Written): SqliteValue[] {
		const params: SqliteValue[] = [];
		pushKept(params, range.after, after, 0);
		pushKept(params, range.through, through, 0);
		for (const param of this.#params) params.push(param);
		return params;
	}

	/**
	 * Which arms a `select` reads (`ArmsCode`; `NO_ARMS`: one plain statement). Arms only when the plan's order leads
	 * with a listed column and every bound the range has continues within it (its first kept position is the lead); a
	 * bound value's own key is read only when the list names it (a position from another `where` may name another).
	 */
	#arms(range: Range, after: Written, through: Written): ArmsCode {
		const lead = this.#shape.lead;
		if (lead < 0) return NO_ARMS;
		const fromAfter = after !== ABSENT;
		// A `through` keeping nothing takes every row: no bound to continue within.
		const toThrough = limits(through);
		// An `after` keeping nothing matches nothing: a plain statement says so.
		if (!(fromAfter || toThrough) || (fromAfter && firstKept(after) !== lead)) return NO_ARMS;
		if (toThrough && firstKept(through) !== lead) return NO_ARMS;
		const listed = this.equalities[this.#shape.fixedIn[lead]!]![1];
		// As the list holds them and SQLite binds them (a position from another `where` is a trust boundary).
		const p = fromAfter ? boundText(range.after![lead]!) : undefined;
		const q = toThrough ? boundText(range.through![lead]!) : undefined;
		// `after` ending at the lead column takes none of its key's rows.
		const pastKey = fromAfter && keptFrom(after, lead + 1);
		if (fromAfter && toThrough && p === q) return pastKey && listed.includes(p!) ? SAME_KEY : NO_ARMS;
		let arms = KEYS_BETWEEN;
		if (pastKey && listed.includes(p!)) arms |= AFTER_KEY;
		if (toThrough && listed.includes(q!)) arms |= THROUGH_KEY;
		return arms;
	}

	/**
	 * The parameters of a `select`'s arms, in the order `PlanShape.armsText` renders them: the lists, each once; then
	 * each arm's (its key, the rest of its bounds' values, the other bound's lead value, the rest of the condition's);
	 * then the limit.
	 */
	#armsParams(range: Range, after: Written, through: Written, arms: ArmsCode): SqliteValue[] {
		const lead = this.#shape.lead;
		const { lists, rest } = this.#armsBinding!;
		const params = [...lists];
		const p = range.after?.[lead];
		const q = range.through?.[lead];
		const toThrough = limits(through);
		if (arms & SAME_KEY) {
			params.push(p!);
			pushKept(params, range.after, after, lead + 1);
			pushKept(params, range.through, through, lead + 1);
			params.push(...rest);
		}
		if (arms & AFTER_KEY) {
			params.push(p!);
			pushKept(params, range.after, after, lead + 1);
			if (toThrough) params.push(q!);
			params.push(...rest);
		}
		if (arms & KEYS_BETWEEN) {
			if (after !== ABSENT) params.push(p!);
			if (toThrough) params.push(q!);
			params.push(...rest);
		}
		if (arms & THROUGH_KEY) {
			params.push(q!);
			pushKept(params, range.through, through, lead + 1);
			if (after !== ABSENT) params.push(p!);
			params.push(...rest);
		}
		params.push(range.limit);
		return params;
	}
}
