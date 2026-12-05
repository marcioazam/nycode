// What the plans of one named query share when their products are equal (slice 14 §3.2): the uses, the order, the select list, the tables read and the condition's text, how a bound is written, and the statement texts rendered from them, each rendered once per shape.

import { BOUND_LIMIT } from "../../sqlite/index.ts";
import { LIST_VALUES, type Order, quote } from "../expression/sql.ts";
import {
	ABSENT,
	AFTER_KEY,
	type ArmsCode,
	firstKept,
	KEYS_BETWEEN,
	keeps,
	keptFrom,
	limits,
	SAME_KEY,
	type Seek,
	THROUGH_KEY,
	WIDE,
	type Written,
} from "./plan-bounds.ts";
import type { Sides } from "./plan-uses.ts";
import type { Use } from "./read-plan.ts";

const NO_TEXTS: readonly Rendered[] = [];

/**
 * How many statement texts besides the first a shape finds by comparing fields; past them a map by text key. A scan
 * of 8 costs about what building the key does (measured with probes of 4 to 4,960 shapes, \`read-plan.test.ts\`).
 */
const SCANNED = 8;

/**
 * What the plans of one named query share when their products are equal (`sameAs`): the uses, the order, the select
 * list, the tables read and the condition's text, how a bound is written (the order columns the condition fixes, the
 * listed lead and the condition's text without its list), and the statement texts rendered from them. Only strings
 * and structure are cached: nothing of a read, its parameters or its bindings.
 */
export class PlanShape {
	readonly table: string;
	readonly order: Order;
	readonly uses: readonly Use[];
	readonly sides: Sides;
	/** The joined set's name, which its columns are named and rendered by; `undefined` without a join. */
	readonly partner: string | undefined;
	readonly select: string;
	readonly from: string;
	/** The condition's text; `undefined` without a condition. */
	readonly where: string | undefined;
	/** Per order column, the index of the `equalities` entry fixing it, -1 for none (as the condition's text says). */
	readonly fixedIn: readonly number[];
	/**
	 * The first order column the condition does not fix to one value, when a list fixes it (a top-level `inArray`):
	 * a bound continuing within it reads in arms. -1 for none.
	 */
	readonly lead: number;
	/**
	 * With a `lead`, the condition's text without its list term, each list term read from its CTE
	 * (`BoundsLayout.arms`).
	 */
	readonly rest: string | undefined;
	/** With a `lead`, how many list CTEs the arms declare: one per list term, the lead's (`l0`), then the rest's. */
	readonly lists: number;
	/** The statement rendered first (a read's one `select`, mostly), and the others, by what they were rendered for. */
	#first: Rendered | undefined;
	#texts: Rendered[] | undefined;
	/** The texts past the first `SCANNED` others, by a text key of what they were rendered for. */
	#byKey: Map<string, string> | undefined;

	constructor(
		table: string,
		order: Order,
		uses: readonly Use[],
		sides: Sides,
		partner: string | undefined,
		select: string,
		from: string,
		where: string | undefined,
		seek: Seek,
	) {
		this.table = table;
		this.order = order;
		this.uses = uses;
		this.sides = sides;
		this.partner = partner;
		this.select = select;
		this.from = from;
		this.where = where;
		this.fixedIn = seek.fixedIn;
		this.lead = seek.lead;
		this.rest = seek.rest;
		this.lists = seek.lists;
	}

	/**
	 * Whether `other` renders the same statements and gives the same skip test: every product it renders from equal,
	 * field by field (the texts by value, the uses in order): the condition's text, the bounds' layout (`fixedIn`: a
	 * count has none), the listed lead (lists of one value and of several have one text), the arms' rest and lists.
	 */
	sameAs(other: PlanShape): boolean {
		return (
			this.table === other.table &&
			this.partner === other.partner &&
			this.from === other.from &&
			this.select === other.select &&
			this.where === other.where &&
			this.lead === other.lead &&
			this.rest === other.rest &&
			this.lists === other.lists &&
			this.fixedIn.length === other.fixedIn.length &&
			this.fixedIn.every((entry, at) => entry === other.fixedIn[at]) &&
			this.order.direction === other.order.direction &&
			sameList(this.order.columns, other.order.columns) &&
			this.uses.length === other.uses.length &&
			this.uses.every((use, at) => sameUse(use, other.uses[at]!))
		);
	}

	/**
	 * The text of one of its statements, rendered once per shape (how its bounds are written, its arms, which columns
	 * a probe is limited by): a probe runs per written key and read, so only its parameters are built per call.
	 */
	text(
		kind: string,
		after: Written,
		through: Written,
		arms: ArmsCode,
		columns: readonly string[],
		render: () => string,
	): string {
		// Found field by field among the first few, not by a text key built per call (a probe runs per written key and
		// read); past them by a text key in a map: a plan of hundreds of probe shapes would scan them all per probe.
		const first = this.#first;
		if (first !== undefined && renders(first, kind, after, through, arms, columns)) return first.text;
		const texts = this.#texts ?? NO_TEXTS;
		for (const each of texts) if (renders(each, kind, after, through, arms, columns)) return each.text;
		const key = texts.length < SCANNED ? undefined : `${kind}|${after}|${through}|${arms}|${columns.join(",")}`;
		const found = key === undefined ? undefined : this.#byKey?.get(key);
		if (found !== undefined) return found;
		const text = render();
		if (key !== undefined) {
			this.#byKey ??= new Map();
			this.#byKey.set(key, text);
			return text;
		}
		const rendered = { kind, after, through, arms, columns: columns.slice(), text };
		if (first === undefined) this.#first = rendered;
		else if (this.#texts === undefined) this.#texts = [rendered];
		else this.#texts.push(rendered);
		return text;
	}

	/**
	 * ` WHERE …` of the bounds (row values over their kept positions) and then the condition. The bounds come first:
	 * SQLite takes the first usable range term of an index column as its range, so a cursor wins over the condition's
	 * own range on the same column (a `prefix`, a `gt`), which would leave the cursor a test row by row.
	 */
	filter(after: Written, through: Written): string {
		const asc = this.order.direction === "asc";
		const conditions: string[] = [];
		// An `after` keeping nothing lies past every row of the result (it ends within fixed columns); a `through`
		// keeping nothing takes all of them.
		if (after !== ABSENT) conditions.push(firstKept(after) < 0 ? "0" : this.#rowValue(after, asc ? ">" : "<", 0));
		if (limits(through)) conditions.push(this.#rowValue(through, asc ? "<=" : ">=", 0));
		if (this.where !== undefined) conditions.push(this.where);
		return conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`;
	}

	/**
	 * A `select` continuing within the listed lead column `c` as arms, one statement, `UNION ALL` under the order and
	 * the limit, SQLite reading the arms as the limit takes rows: the after key's rows past the cursor (`c = ?` and
	 * the rest of the row value), the listed keys strictly between the bounds (the list narrowed by them), the through
	 * key's rows up to the end. Each arm has the condition without its list term (`rest`). Every list term is bound
	 * and parsed once, in its own materialized CTE the arms read (`l0` the lead's). In one statement with the list as
	 * the condition writes it, SQLite looks each listed key up from the first and tests the cursor row by row: every
	 * page read every row before the cursor again.
	 */
	armsText(after: Written, through: Written, arms: ArmsCode): string {
		const asc = this.order.direction === "asc";
		const column = this.sides.sql(this.order.columns[this.lead]!);
		const toThrough = limits(through);
		const from = this.lead + 1;
		const key = (bounds: readonly (readonly [Written, string])[]): string[] => [
			`${column} = ?`,
			...bounds
				.filter(([written]) => keptFrom(written, from))
				.map(([written, op]) => this.#rowValue(written, op, from)),
		];
		const narrowed: string[] = [];
		if (after !== ABSENT) narrowed.push(`value ${asc ? ">" : "<"} ?`);
		if (toThrough) narrowed.push(`value ${asc ? "<" : ">"} ?`);
		const fromAfter: readonly [Written, string] = [after, asc ? ">" : "<"];
		const toEnd: readonly [Written, string] = [through, asc ? "<=" : ">="];
		const parts: string[][] = [];
		// A key arm keeps to the other bound too (its key may lie past it: an `after` beyond the `through`).
		if (arms & SAME_KEY) parts.push(key([fromAfter, toEnd]));
		if (arms & AFTER_KEY) parts.push([...key([fromAfter]), ...(toThrough ? [`${column} ${asc ? "<" : ">"} ?`] : [])]);
		if (arms & KEYS_BETWEEN) parts.push([`${column} IN (SELECT value FROM l0 WHERE ${narrowed.join(" AND ")})`]);
		if (arms & THROUGH_KEY) {
			parts.push([...key([toEnd]), ...(after !== ABSENT ? [`${column} ${asc ? ">" : "<"} ?`] : [])]);
		}
		const rest = this.rest === undefined ? "" : ` AND ${this.rest}`;
		const selects = parts.map(
			(terms) => `SELECT ${this.select} FROM ${this.from} WHERE ${terms.join(" AND ")}${rest}`,
		);
		const lists = Array.from({ length: this.lists }, (_, at) => `l${at}(value) AS MATERIALIZED (${LIST_VALUES})`);
		const direction = asc ? "ASC" : "DESC";
		// Over the arms' columns by the names the select list gives them (an order column's own name).
		const sorting = this.order.columns.map((name) => `${quote(name)} ${direction}`).join(", ");
		return `WITH ${lists.join(", ")} SELECT * FROM (${selects.join(" UNION ALL ")}) ORDER BY ${sorting} ${BOUND_LIMIT}`;
	}

	/** `(columns) op (?, …)` over the order columns at the positions `written` keeps from `from` on. */
	#rowValue(written: Written, op: string, from: number): string {
		const columns: string[] = [];
		const length = Math.floor(written / WIDE);
		for (let at = from; at < length; at++)
			if (keeps(written, at)) columns.push(this.sides.sql(this.order.columns[at]!));
		return `(${columns.join(", ")}) ${op} (${columns.map(() => "?").join(", ")})`;
	}
}

/**
 * A statement's text with what it was rendered for: its kind, how its bounds are written, its arms, a probe's columns.
 */
type Rendered = {
	readonly kind: string;
	readonly after: Written;
	readonly through: Written;
	readonly arms: ArmsCode;
	readonly columns: readonly string[];
	readonly text: string;
};

export function renders(
	rendered: Rendered,
	kind: string,
	after: Written,
	through: Written,
	arms: ArmsCode,
	columns: readonly string[],
): boolean {
	return (
		rendered.kind === kind &&
		rendered.after === after &&
		rendered.through === through &&
		rendered.arms === arms &&
		sameList(rendered.columns, columns)
	);
}

/** Whether two uses are the same, field by field (their column sets by members). */
function sameUse(a: Use, b: Use): boolean {
	return (
		a.role === b.role &&
		a.table === b.table &&
		a.keyed === b.keyed &&
		a.stable === b.stable &&
		sameList(a.pairedBy, b.pairedBy) &&
		(a.pairs === undefined ? b.pairs === undefined : b.pairs !== undefined && sameList(a.pairs, b.pairs)) &&
		sameSet(a.depends, b.depends) &&
		sameSet(a.enters, b.enters)
	);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((name, at) => name === b[at]);
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.size !== b.size) return false;
	for (const name of a) if (!b.has(name)) return false;
	return true;
}
