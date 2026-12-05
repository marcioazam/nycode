// The tables a query uses, checked against the store's bindings (slice 14 §3.2): the two sides of its column names, the uses of its own table, a joined set and the `exists` in its condition, and the rendering of its select list, its tables and its `exists` subqueries.

import { ChordError } from "../../data/index.ts";
import { invalid } from "../../data/internal.ts";
import type { SqliteValue } from "../../sqlite/index.ts";
import { indexPath, sameColumn } from "../columns/column-set.ts";
import type { Column } from "../columns/columns.ts";
import { versionColumn } from "../columns/rows.ts";
import {
	checkMatch,
	checkNode,
	checkPair,
	columnsOf,
	type ExistsNode,
	existsIn,
	partnerName,
	type WhereNode,
} from "../expression/expression.ts";
import { type ConditionSql, quote, whereSql } from "../expression/sql.ts";
import type { Joined, Query } from "../queries/query.ts";
import type { TableDefinition } from "../tables/table.ts";
import type { Bindings, Bound, Use } from "./read-plan.ts";

export const OWN = "t";

const PARTNER = "p";

export const NO_COLUMNS: readonly never[] = [];

/**
 * How the condition's columns, `exists` and lists render: own and partner columns by alias, an `exists` as a
 * subquery, a list by `list` (its own lists too).
 */
export function conditionSql(sides: Sides, bindings: Bindings, list: ConditionSql["list"]): ConditionSql {
	const column = sides.sql;
	return { column, exists: (node, params) => existsSql(node, params, column, 0, bindings, list), list };
}

function existsSql(
	node: ExistsNode,
	params: SqliteValue[],
	outer: (name: string) => string,
	depth: number,
	bindings: Bindings,
	list: ConditionSql["list"],
): string {
	const [set, pairs, inner] = node;
	const alias = `e${depth}`;
	const column = (name: string): string => `${alias}.${quote(name)}`;
	const matched = pairs.map(([name, enclosing]) => `${column(name)} = ${outer(enclosing)}`);
	const render: ConditionSql = {
		column,
		exists: (nested, into) => existsSql(nested, into, column, depth + 1, bindings, list),
		list,
	};
	if (inner !== null) matched.push(whereSql(inner, params, render));
	return `EXISTS (SELECT 1 FROM ${quote(served(bindings, set).table)} AS ${alias} WHERE ${matched.join(" AND ")})`;
}

/** The two sides of a query's column names: own columns as they are, a joined set's as `<set>:<column>`. */
export type Sides = {
	isPartner(name: string): boolean;
	/** A partner column's name within its set. */
	strip(name: string): string;
	/** The column in the plan's SQL, by its side's alias. */
	sql(name: string): string;
};

export function sidesOf(joined: Joined | undefined): Sides {
	return joined === undefined ? OWN_SIDES : sidesOfQuery(joined);
}

/** The sides of a query without a join (most queries): every column is the own table's; shared. */
const OWN_SIDES: Sides = sidesOfQuery(undefined);

function sidesOfQuery(joined: Joined | undefined): Sides {
	const prefix = joined === undefined ? undefined : partnerName(joined.set.name, "");
	const isPartner = (name: string): boolean => prefix !== undefined && name.startsWith(prefix);
	const strip = (name: string): string => name.slice(prefix?.length ?? 0);
	return {
		isPartner,
		strip,
		sql: (name) => (isPartner(name) ? `${PARTNER}.${quote(strip(name))}` : `${OWN}.${quote(name)}`),
	};
}

/**
 * The table bound to the joined set, checked: the read matches the set's whole key as the bound table has it now (a
 * key that gained a column would pair one row with several), or it is not what the read was written for.
 */
export function boundPartner(joined: Joined, bindings: Bindings): Bound {
	const { name } = joined.set;
	const bound = served(bindings, name);
	const { key } = exposed(bound, name);
	const matched = joined.pairs.map(([column]) => column);
	if (key.length !== matched.length || !key.every((column) => matched.includes(column))) {
		const now = `its key is (${key.join(", ")})`;
		throw invalid(
			"args",
			`column set "${name}" is joined by (${matched.join(", ")}), ${now}: not what this read was written for`,
		);
	}
	return bound;
}

/** Checks the set columns a query's `exists` were written for against the tables bound to their sets. */
export function checkExpected(expected: Query["expected"], bindings: Bindings): void {
	for (const [set, columns] of expected) {
		const { byName } = exposed(served(bindings, set), set);
		for (const [name, column] of columns) checkColumn(column, byName.get(name), set, name);
	}
}

/** The use of the query's own table: `used` are the own columns of its condition and order. */
export function ownUse(query: Query, table: string, used: readonly string[], reads: readonly string[]): Use {
	const matched = query.joined?.pairs.map(([, name]) => name) ?? NO_COLUMNS;
	const enters = new Set([...used, ...matched]);
	const { key } = query.table;
	return {
		role: "own",
		table,
		depends: new Set([...enters, ...reads]),
		enters,
		pairedBy: key,
		pairs: key,
		keyed: true,
		stable: true,
	};
}

/**
 * The use of the joined set's table, checked: every partner column the read uses is, in the bound table, what the
 * read's set declares.
 */
export function joinedUse(
	query: Query,
	partner: Bound,
	used: readonly string[],
	partnerReads: readonly string[],
	fixed: ReadonlyMap<string, unknown>,
	sides: Sides,
): Use {
	const { set, pairs } = query.joined!;
	const enters = new Set(used.filter(sides.isPartner).map(sides.strip));
	const depends = new Set([...enters, ...partnerReads, ...set.key]);
	const { byName } = exposed(partner, set.name);
	for (const name of depends) checkColumn(set.byName.get(name), byName.get(name), set.name, name);
	const matched = pairs.map(([, name]) => name);
	return {
		role: "joined",
		table: partner.table,
		depends,
		enters,
		pairedBy: set.key,
		pairs: matched,
		keyed: keyedBy(query.table, fixed, matched),
		stable: true,
	};
}

/**
 * The uses of the `exists` in `condition` (a condition of one side, whose columns `columnOf` knows), each checked
 * against the table bound to its set: the match rule, the matched columns' types, its inner condition's columns. An
 * outermost one's `pairs` are the enclosing columns it is matched to; one nested in another pairs with no own row.
 */
export function existsUses(
	condition: WhereNode,
	columnOf: (name: string) => Column | undefined,
	bindings: Bindings,
	what: string,
): Use[] {
	return existsIn(condition).flatMap(([setName, pairs, inner]) => {
		const bound = served(bindings, setName);
		const set = exposed(bound, setName);
		const pairedBy = pairs.map(([name]) => name);
		checkMatch(set, pairedBy, `${what}(${setName})`);
		for (const [name, enclosing] of pairs) {
			const [column, outer] = [set.byName.get(name), columnOf(enclosing)];
			if (column === undefined || outer === undefined) {
				throw invalid("args", `${what}(${setName}): no column "${column === undefined ? name : enclosing}"`);
			}
			checkPair(setName, column, outer, `${what}(${setName})`);
		}
		if (inner !== null) checkNode(inner, set, `${what}(${setName})`);
		const depends = new Set([...pairedBy, ...(inner === null ? [] : columnsOf(inner))]);
		const use: Use = {
			role: "exists",
			table: bound.table,
			depends,
			enters: depends,
			pairedBy,
			pairs: pairs.map(([, enclosing]) => enclosing),
			keyed: false,
			stable: pairedBy.every((name) => bound.definition.key.includes(name)),
		};
		// One nested in this one is matched to this set's columns: it pairs with no own row.
		const within = inner === null ? [] : existsUses(inner, (name) => set.byName.get(name), bindings, what);
		return [use, ...within.map((nested): Use => ({ ...nested, pairs: undefined }))];
	});
}

/**
 * An `exists`' use with the own columns it pairs by: its enclosing columns when they are own ones; the join's own
 * columns when it is matched on the partner's key; none otherwise (the read runs then).
 */
export function pairedWithOwn(use: Use, query: Query, fixed: ReadonlyMap<string, unknown>, sides: Sides): Use {
	const toOwn = (name: string): string | undefined =>
		sides.isPartner(name) ? query.joined!.pairs.find(([key]) => key === sides.strip(name))?.[1] : name;
	const mapped = use.pairs?.map(toOwn);
	const pairs = mapped?.every((name) => name !== undefined) ? (mapped as string[]) : undefined;
	return { ...use, pairs, keyed: pairs !== undefined && keyedBy(query.table, fixed, pairs) };
}

/**
 * The select list: what the mapping gets (`reads`, `partnerReads`, each `json(...)` column with its version), and
 * what the store keeps of a row: the own key, the own columns paired with other tables, the order columns.
 */
export function selectList(
	query: Query,
	uses: readonly Use[],
	reads: readonly string[],
	partnerReads: readonly string[],
	order: readonly string[],
	sides: Sides,
): string {
	const own = query.table;
	const selected = new Set([...reads, ...own.key, ...order.filter((name) => !sides.isPartner(name))]);
	for (const use of uses) for (const name of use.pairs ?? NO_COLUMNS) selected.add(name);
	const versions = reads.filter((name) => own.byName.get(name)?.type === "json").map(versionColumn);
	const partner = new Set([...partnerReads, ...order.filter(sides.isPartner).map(sides.strip)]);
	const set = query.joined?.set.name ?? "";
	return [
		...[...selected, ...versions].map((name) => `${OWN}.${quote(name)} AS ${quote(name)}`),
		...[...partner].map((name) => `${PARTNER}.${quote(name)} AS ${quote(partnerName(set, name))}`),
	].join(", ");
}

/** The tables a statement reads from. `CROSS JOIN` keeps SQLite from reordering: a read is driven from its own table. */
export function fromClause(table: string, joined: Joined | undefined, partner: Bound | undefined): string {
	// Joined: one flat string (a plan keeps it).
	if (joined === undefined || partner === undefined) return [quote(table), " AS ", OWN].join("");
	const on = joined.pairs.map(([key, name]) => `${PARTNER}.${quote(key)} = ${OWN}.${quote(name)}`).join(" AND ");
	return `${quote(table)} AS ${OWN} CROSS JOIN ${quote(partner.table)} AS ${PARTNER} ON ${on}`;
}

/** The binding of `set`; a read over a set nobody serves fails `unavailable` and runs again when one appears. */
function served(bindings: Bindings, set: string): Bound {
	const bound = bindings.get(set);
	if (bound !== undefined) return bound;
	throw new ChordError({ code: "unavailable", message: `column set "${set}" is not served` });
}

/** The column set `bound`'s table exposes: the one named `set` (a binding is made from `exposes`). */
function exposed(bound: Bound, set: string): NonNullable<TableDefinition["exposes"]> {
	const found = bound.definition.exposes;
	if (found?.name === set) return found;
	throw new ChordError({ code: "unavailable", message: `column set "${set}" is not served` });
}

/** Refuses a column of a set the read was written for that the bound table has not, or has differently. */
function checkColumn(expected: Column | undefined, found: Column | undefined, set: string, name: string): void {
	if (expected !== undefined && found !== undefined && sameColumn(expected, found)) return;
	throw invalid("args", `column "${name}" of column set "${set}" is not what this read was written for`);
}

/**
 * Whether an equality on `columns` is keyed in `table`: together with the `fixed` columns before them they are a
 * leading prefix of its key or of one of its indexes.
 */
function keyedBy(table: TableDefinition, fixed: ReadonlyMap<string, unknown>, columns: readonly string[]): boolean {
	const paths = [table.key, ...[...table.indexes.values()].map((index) => indexPath(index, table.key))];
	return paths.some((path) => {
		let covered = 0;
		for (const name of path) {
			if (columns.includes(name)) covered++;
			else if (!fixed.has(name)) break;
			if (covered === columns.length) return true;
		}
		return false;
	});
}
