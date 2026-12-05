// How a read plan's bounds are written (slice 14 §3.3): a position as one number (its length and the mask of the positions it keeps), the own columns the condition fixes, the listed lead a bound continues within and its arms' layout.

import type { SqliteValue } from "../../sqlite/index.ts";
import type { Scalar } from "../columns/rows.ts";
import type { WhereNode } from "../expression/expression.ts";
import {
	type ConditionSql,
	inlineList,
	LIST_VALUES,
	type ListTerm,
	listJson,
	listValue,
	whereSql,
} from "../expression/sql.ts";
import { conditionSql, type Sides } from "./plan-uses.ts";
import type { Bindings, Position } from "./read-plan.ts";

export const NO_PARAMS: readonly SqliteValue[] = [];

/**
 * A bound as a statement writes it, one number: its position's length times `WIDE`, plus the mask of the positions
 * below `MASKED` its row value keeps (bit `i` the `i`-th order column). Positions from `MASKED` on are always kept:
 * the row value of an order however wide is exact, only a column the condition fixes past them stays in it. `ABSENT`:
 * no bound.
 */
export type Written = number;

export const MASKED = 30;

export const WIDE = 2 ** MASKED;

export const ABSENT = -1;

/**
 * The arms of a `select` continuing within a listed lead column `c` (one bit each): the bound's own key past it
 * (`c = ?p` and the rest of the row value), the listed keys strictly between the bounds, the through key up to it, or
 * both bounds within one key. `NO_ARMS`: a plain statement.
 */
export type ArmsCode = number;

export const NO_ARMS = 0;

export const AFTER_KEY = 1;

export const KEYS_BETWEEN = 2;

export const THROUGH_KEY = 4;

export const SAME_KEY = 8;

/** How a plan's bounds are written (`PlanShape`'s fields of the same names). */
export type Seek = {
	readonly fixedIn: readonly number[];
	readonly lead: number;
	readonly rest: string | undefined;
	readonly lists: number;
};

/**
 * What a list-led plan's arms bind: each list's JSON, once (`l0` the lead's), and the rest of the condition's values.
 */
export type ArmsBinding = { readonly lists: readonly SqliteValue[]; readonly rest: readonly SqliteValue[] };

/** A count's bounds layout: it has none. */
const NO_FIXED: readonly number[] = [];

/** `value` as SQLite binds it: a string's lone surrogate as U+FFFD (`listValue` makes a list's so). */
export function boundText(value: SqliteValue): SqliteValue {
	return typeof value === "string" ? value.toWellFormed() : value;
}

/** Pushes the values of `position` at the positions `written` keeps from `from` on. */
export function pushKept(params: SqliteValue[], position: Position | undefined, written: Written, from: number): void {
	if (position === undefined) return;
	for (let at = from; at < position.length; at++) if (keeps(written, at)) params.push(position[at]!);
}

/** Whether `written` is a bound keeping a column: one that limits the rows (a `through` keeping none takes all). */
export function limits(written: Written): boolean {
	return written !== ABSENT && firstKept(written) >= 0;
}

/** Whether `written` keeps position `at`. */
export function keeps(written: Written, at: number): boolean {
	return at >= MASKED || ((written % WIDE) & (1 << at)) !== 0;
}

/** The first position `written` keeps; -1 for none. */
export function firstKept(written: Written): number {
	const mask = written % WIDE;
	if (mask !== 0) return 31 - Math.clz32(mask & -mask);
	return Math.floor(written / WIDE) > MASKED ? MASKED : -1;
}

/** Whether `written` keeps a position from `from` on. */
export function keptFrom(written: Written, from: number): boolean {
	return Math.floor(written / WIDE) > MASKED || (written % WIDE) >> from !== 0;
}

/** The own `eq` and `inArray` terms of `condition`'s top-level `and`, in their order. */
export function equalitiesOf(condition: WhereNode | undefined, sides: Sides): Map<string, readonly SqliteValue[]> {
	const fixed = new Map<string, readonly SqliteValue[]>();
	if (condition !== undefined) collectEqualities(condition, sides, fixed);
	return fixed;
}

/** The entries of `map` in its order, in a list of exactly their number. */
export function entriesOf<K, V>(map: ReadonlyMap<K, V>): (readonly [K, V])[] {
	const entries = new Array<readonly [K, V]>(map.size);
	let at = 0;
	for (const entry of map) entries[at++] = entry;
	return entries;
}

/** The own `eq` and `inArray` terms of `node`'s top-level `and`, added to `into` (the first term of a column counts). */
function collectEqualities(node: WhereNode, sides: Sides, into: Map<string, readonly SqliteValue[]>): void {
	if ("and" in node) {
		for (const each of node.and) collectEqualities(each, sides, into);
		return;
	}
	const term = equalityTerm(node);
	if (term === undefined || sides.isPartner(term.name) || into.has(term.name)) return;
	// As SQLite compares them, and as a list's JSON holds them (`listValue`).
	into.set(term.name, term.values.map(listValue));
}

/** An `eq` or `inArray` term: its column and the values a row may have there. */
function equalityTerm(node: WhereNode): { readonly name: string; readonly values: readonly Scalar[] } | undefined {
	// A stored format (`WhereNode`): told apart by its operator's key.
	if ("eq" in node) return { name: node.eq[0], values: [node.eq[1]] };
	return "inArray" in node ? { name: node.inArray[0], values: node.inArray[1] } : undefined;
}

/**
 * The lead of a plan's order (`PlanShape.lead`): the first order column not fixed to one value, when a list of
 * several fixes it; -1 otherwise, also from `MASKED` on (such an order's bounds are written whole: exact, no arms).
 * `fixedIn` maps order columns to `equalities` entries.
 */
function leadOf(
	fixedIn: readonly number[],
	equalities: readonly (readonly [string, readonly SqliteValue[]])[],
): number {
	for (const [at, entry] of fixedIn.entries()) {
		const count = entry < 0 ? 0 : equalities[entry]![1].length;
		if (count === 1) continue;
		return count > 1 && at < MASKED ? at : -1;
	}
	return -1;
}

/**
 * A plan's bounds layout, made while its condition renders (`ReadPlan`'s constructor): the `equalities` entry fixing
 * each order column, the listed lead (`leadOf`), and with a lead the `list` hook keeping each list term's JSON, made
 * once: the arms bind the same values (`arms`). A count has none.
 */
export class BoundsLayout {
	readonly fixedIn: readonly number[];
	readonly lead: number;
	/** How the condition renders its lists: plainly, or keeping their JSON for the arms. */
	readonly list: ConditionSql["list"];
	/**
	 * With a lead: its term (`firstEquality`, an `inArray`: several values fix the column), its list, and each list
	 * term's JSON as the condition rendered it (a term object binds the same values anywhere). Nothing without one.
	 */
	readonly #term:
		| { readonly node: WhereNode; readonly list: ListTerm; readonly encoded: Map<ListTerm, SqliteValue> }
		| undefined;

	constructor(
		counted: boolean,
		condition: WhereNode | undefined,
		columns: readonly string[],
		equalities: readonly (readonly [string, readonly SqliteValue[]])[],
		sides: Sides,
	) {
		this.fixedIn = counted ? NO_FIXED : columns.map((name) => equalities.findIndex(([column]) => column === name));
		this.lead = counted ? -1 : leadOf(this.fixedIn, equalities);
		// A lead is a list of the condition's: it has one.
		const node = this.lead < 0 ? undefined : firstEquality(condition!, columns[this.lead]!, sides);
		// A stored format (`WhereNode`): told apart by its operator's key.
		const leadTerm =
			node !== undefined && "inArray" in node
				? { node, list: node.inArray, encoded: new Map<ListTerm, SqliteValue>() }
				: undefined;
		this.#term = leadTerm;
		this.list =
			leadTerm === undefined
				? inlineList
				: (column, term, params) => {
						const json = listJson(term[1]);
						leadTerm.encoded.set(term, json);
						params.push(json);
						return `${column} IN (${LIST_VALUES})`;
					};
	}

	/**
	 * Once the condition rendered: the shape's `Seek` and, with a lead, what the arms read and bind. The condition
	 * without the lead's term, one CTE per list term in render order (`l0` the lead's, `l1`… the rest's as they
	 * render), each bound by its term's JSON. Only the condition's structure decides the text and the layout, never
	 * which values a list holds or whether two terms share one array.
	 */
	arms(
		condition: WhereNode | undefined,
		sides: Sides,
		bindings: Bindings,
	): { readonly seek: Seek; readonly binding: ArmsBinding | undefined } {
		const { fixedIn, lead } = this;
		const term = this.#term;
		if (term === undefined) return { seek: { fixedIn, lead, rest: undefined, lists: 0 }, binding: undefined };
		const lists = [term.encoded.get(term.list)!];
		const render = conditionSql(sides, bindings, (name, each) => {
			lists.push(term.encoded.get(each)!);
			return `${name} IN (SELECT value FROM l${lists.length - 1})`;
		});
		const params: SqliteValue[] = [];
		const without = withoutTerm(condition!, term.node);
		const rest = without === undefined ? undefined : whereSql(without, params, render);
		return {
			seek: { fixedIn, lead, rest, lists: lists.length },
			binding: { lists, rest: params.length === 0 ? NO_PARAMS : params },
		};
	}
}

/** The own `eq` or `inArray` term of `node`'s top-level `and` that `collectEqualities` counts for `column`. */
function firstEquality(node: WhereNode, column: string, sides: Sides): WhereNode | undefined {
	if ("and" in node) {
		for (const each of node.and) {
			const found = firstEquality(each, column, sides);
			if (found !== undefined) return found;
		}
		return undefined;
	}
	const name = equalityTerm(node)?.name;
	return name === column && !sides.isPartner(name) ? node : undefined;
}

/**
 * `node` without `term`, one of its top-level `and` terms, at its first place in render order (a node may stand twice);
 * `undefined` when nothing is left.
 */
function withoutTerm(node: WhereNode, term: WhereNode): WhereNode | undefined {
	let removed = false;
	const without = (each: WhereNode): WhereNode | undefined => {
		if (!removed && each === term) {
			removed = true;
			return undefined;
		}
		if (removed || !("and" in each)) return each;
		const kept = each.and.flatMap((child) => without(child) ?? []);
		return kept.length === 0 ? undefined : { and: kept };
	};
	return without(node);
}
