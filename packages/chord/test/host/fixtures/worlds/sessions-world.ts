// The world of the list differential test (`list-model.test.ts`): two owners' tables and contracts, the screens
// that follow a list of sessions, a seeded random source, the row checks, and one seed's host with its model.

import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { arr, int, listOf, local, method, obj, opt, queries, str } from "../../../../src/contracts/index.ts";
import { applyImmutable } from "../../../../src/delta/index.ts";
import { createHost, defineFacet, type Host } from "../../../../src/host/index.ts";
import { defineColumns } from "../../../../src/store/columns/column-set.ts";
import type { StagedWrite } from "../../../../src/store/commit-step/step.ts";
import { eq } from "../../../../src/store/expression/expression.ts";
import { query } from "../../../../src/store/queries/query.ts";
import type { ChordStore } from "../../../../src/store/store.ts";
import { defineTable } from "../../../../src/store/tables/table.ts";
import { memoryStore } from "../../../support/stores.ts";
import { ListModel } from "../../lists/list-model.ts";

/** How many pages' rows a big commit brings in (Astra's burst: no cap may cut it). */
export const BURST_PAGES = 4;

const SessionColumns = defineColumns("sessions.columns", {
	columns: { id: str(), title: str(), touched: int() },
	key: ["id"],
});
const SessionRows = defineTable("session-rows", {
	version: 1,
	columns: { ...SessionColumns.columns },
	key: ["id"],
	exposes: SessionColumns,
});
const Session = obj({ id: str(), title: str(), touched: int() });
/** One write of the sessions' owner; a transaction is a list of them, applied in its order. */
export const SessionWrite = obj({
	put: opt(Session),
	touch: opt(obj({ id: str(), touched: int() })),
	rename: opt(obj({ id: str(), title: str() })),
	drop: opt(str()),
});
const Sessions = local("app.sessions", {
	version: 1,
	params: {},
	members: { tx: method(arr(SessionWrite)), clear: method(int()) },
});

const TeamRows = defineTable("team-rows", {
	version: 1,
	columns: { team: str(), session: str() },
	key: ["team", "session"],
});
const Membership = obj({ team: str(), session: str() });
const Club = local("app.club", {
	version: 1,
	params: {},
	members: {
		teams: queries(Session, { ofTeam: obj({ team: str() }) }),
		tx: method(arr(obj({ add: opt(Membership), remove: opt(Membership) }))),
	},
});
/** A staged write that is refused in its step as a `CHECK` failure: only its commit fails (D4). */
const REFUSED: StagedWrite = {
	order: "write",
	apply: async () => {
		throw new Error("CHECK constraint failed: injected (a refused commit in a group)");
	},
};

const FillRows = defineTable("fill-rows", { version: 1, columns: { id: int() }, key: ["id"] });
/** A third owner: its commit runs first, so the commits that queue behind it form one group. */
const Filler = local("app.filler", { version: 1, params: {}, members: { write: method(int()) } });
const Screen = local("app.screen", {
	version: 1,
	params: { view: str() },
	members: {
		list: listOf(Session),
		team: str(),
		more: method(),
		show: method(str()),
	},
});

type Row = { readonly id: string; readonly title: string; readonly touched: number };
type Plugin = { readonly name: string; readonly facet: ReturnType<typeof defineFacet> };

export const owners = (): Plugin => ({
	name: "@test/owners",
	facet: defineFacet((h) => {
		h.serve(Sessions, (_, self) => {
			const rows = self.table(SessionRows);
			return {
				tx: async (writes, ctx) => {
					await self.tx(async (tx) => {
						for (const { put, touch, rename, drop } of writes) {
							if (put !== undefined) tx.put(rows, put);
							if (touch !== undefined) tx.update(rows, { id: touch.id }, { touched: touch.touched });
							if (rename !== undefined) tx.update(rows, { id: rename.id }, { title: rename.title });
							if (drop !== undefined) tx.delete(rows, { id: drop });
						}
					}, ctx);
					return null;
				},
				// A bulk write: names no row.
				clear: async (below, ctx) => {
					await self.tx(async (tx) => tx.deleteWhere(rows, (r) => eq(r.touched, below)), ctx);
					return null;
				},
			};
		});
		h.serve(Club, (_, self) => {
			const rows = self.table(TeamRows);
			return {
				teams: self.queries(
					rows,
					{
						map: (_row, session) => ({
							id: session.id as string,
							title: session.title as string,
							touched: session.touched as number,
						}),
						reads: [],
					},
					{
						ofTeam: ({ team }: { team: string }) =>
							query(TeamRows)
								.where((t) => eq(t.team, team))
								.join(SessionColumns, (t) => ({ id: t.session }))
								.orderBy((_t, session) => session.touched, "desc"),
					},
				),
				tx: async (writes, ctx) => {
					await self.tx(async (tx) => {
						for (const { add, remove } of writes) {
							if (remove !== undefined) tx.delete(rows, remove);
							if (add !== undefined) tx.put(rows, add);
						}
					}, ctx);
					return null;
				},
			};
		});
		h.serve(Filler, (_, self) => {
			const rows = self.table(FillRows);
			return {
				write: async (id, ctx) => {
					await self.tx(async (tx) => tx.put(rows, { id }), ctx);
					return null;
				},
			};
		});
	}),
});

export const screens = (first: number): Plugin => ({
	name: "@test/screen",
	facet: defineFacet((h) => {
		h.serve(Screen, (_params, self) => {
			const team = self.writable("t");
			const args = self.derive([team], ([shown]) => ({ team: shown }));
			const list = self.list("team", [[self.get(Club, {}).teams.ofTeam, args]], { first });
			return {
				list: list.value,
				team: self.derive([team], ([shown]) => shown),
				more: (ctx) => list.more(ctx),
				show: async (shown) => {
					team.set(shown);
					return null;
				},
			};
		});
	}),
});

/** A small deterministic generator (mulberry32). */
export function random(seed: number): { int(below: number): number; chance(p: number): boolean } {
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

/** The query's order: newest touch first, ties by id descending (the key in the order's direction). */
const compare = (a: Row, b: Row): number => b.touched - a.touched || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
export const same = (a: Row, b: Row | undefined): boolean =>
	b !== undefined && a.id === b.id && a.title === b.title && a.touched === b.touched;
export const sameRows = (a: readonly Row[], b: readonly Row[]): boolean =>
	a.length === b.length && a.every((row, at) => same(row, b[at]));
export const idsOf = (rows: readonly Row[]): string => rows.map((row) => `${row.id}@${row.touched}`).join(" ");

/** What one seed found: per promise, the first steps that broke it. */
export type Found = { [promise: string]: string[] };

/** The world of one seed: the host, the truth the commits leave, the model, and the checks. */
export async function world(first: number, seedRows: number, found: Found) {
	const store: ChordStore = await memoryStore();
	const host: Host = createHost({
		store,
		onError: (error) => {
			if (process.env.LIST_DEBUG !== undefined)
				console.log(
					"host error",
					probe.label,
					JSON.stringify(error, (_k, v) => (v instanceof Error ? v.message : v)).slice(0, 400),
				);
		},
	});
	const probe = { label: "", frames: true };
	const plugins = { owners: owners(), screens: screens(first) };
	await host.load([plugins.owners, plugins.screens], context);
	const [sessions, club, filler] = [
		await host.get(Sessions, {}, context),
		await host.get(Club, {}, context),
		await host.get(Filler, {}, context),
	];
	const rows = new Map<string, Row>();
	const teams = new Map<string, Set<string>>([
		["t", new Set()],
		["u", new Set()],
	]);
	for (let n = 1; n <= seedRows; n++) rows.set(`s${n}`, { id: `s${n}`, title: `old ${n}`, touched: n });
	// Every session there will ever be is in team "t", every third in "u": a session's put is an insert into the list.
	for (let n = 1; n <= 4000; n++) {
		teams.get("t")!.add(`s${n}`);
		if (n % 3 === 0) teams.get("u")!.add(`s${n}`);
	}
	await sessions.tx(
		[...rows.values()].map((put) => ({ put })),
		context,
	);
	for (const [team, members] of teams) {
		await club.tx(
			[...members].map((session) => ({ add: { team, session } })),
			context,
		);
	}
	let shown = "t";
	const order = (team = shown): Row[] =>
		[...teams.get(team)!].flatMap((id) => (rows.has(id) ? [rows.get(id)!] : [])).sort(compare);
	const screen = await host.get(Screen, { view: "v" }, context);
	const model = new ListModel<Row>(first, compare);
	model.open(order());
	const fail = (promise: string, label: string, detail: string): void => {
		const list = found[promise] ?? [];
		found[promise] = list;
		if (list.length < 3) list.push(`${label}: ${detail}`);
		else if (list.length === 3) list.push("…");
	};
	// What a watcher keeps: the value it acquired with every frame's ops applied. A run that spliced the rows sends its
	// splices' ops (D61), never a diff of the whole value: each frame's ops must make the frame's value of the last, and
	// once settled the replica is the list's value (a listener that stopped, or ops that throw, fail the seed).
	const watch = await screen.list.watch(context);
	let replica: unknown = watch.value;
	watch.start(async (call) => {
		if (call.kind !== "value") return;
		try {
			replica = applyImmutable(replica, call.ops);
		} catch (error) {
			fail("frame.ops", probe.label, `ops ${JSON.stringify(call.ops).slice(0, 300)} threw ${String(error)}`);
			replica = call.value;
			return;
		}
		if (!isDeepStrictEqual(replica, call.value)) {
			fail("frame.ops", probe.label, `ops ${JSON.stringify(call.ops).slice(0, 300)}`);
			replica = call.value;
		}
	});
	/** The value as the holder has it, or why it has none. */
	const value = (): { rows: readonly Row[]; moreAfter: boolean } | string => {
		try {
			return screen.list.value;
		} catch (error) {
			return String(error);
		}
	};
	let before: { rows: readonly Row[]; moreAfter: boolean } = screen.list.value;
	if (!sameRows(before.rows, model.rows) || before.moreAfter !== model.moreAfter) fail("open.model", "open", "");
	/**
	 * Checks the list after a commit or a restart (`kind`: "frame" at its adoption, "settled" after the step) and takes
	 * what it shows as the state before the next one.
	 */
	const check = (kind: string, label: string): void => {
		const now = value();
		const truth = order();
		if (typeof now === "string") {
			fail(`${kind}.failed`, label, now);
			return;
		}
		// What any design promises, from what the holder had and what is true now.
		if (!sameRows(now.rows, truth.slice(0, now.rows.length))) {
			fail(`${kind}.prefix`, label, `[${idsOf(now.rows)}] of [${idsOf(truth.slice(0, now.rows.length + 2))}]`);
		}
		if (!now.moreAfter && now.rows.length !== truth.length) {
			fail(`${kind}.whole`, label, `${now.rows.length} of ${truth.length} rows, moreAfter false`);
		}
		const last = before.rows.at(-1);
		const range = before.moreAfter ? truth.filter((row) => last !== undefined && compare(row, last) <= 0) : truth;
		const had = new Set(before.rows.map((row) => row.id));
		{
			const ids = new Set(now.rows.map((row) => row.id));
			// Rows the holder had and rows that arrived in its range; a commit that brought more than two pages' rows is
			// told apart as `.burst` (where the pages' overflow cut).
			const lost = range.filter((row) => had.has(row.id) && !ids.has(row.id));
			const missing = range.filter((row) => !ids.has(row.id));
			const burst = range.filter((row) => !had.has(row.id)).length > 2 * first ? ".burst" : "";
			const detail = `had [${idsOf(before.rows)}]${before.moreAfter ? " more" : ""}, has [${idsOf(now.rows)}]${now.moreAfter ? " more" : ""}, without [${idsOf(missing)}]`;
			// A row nobody wrote (it is as the holder had it) and the list shows no more: wrong under every rule.
			const unchanged = lost.filter((row) => before.rows.some((old) => same(old, row)));
			if (unchanged.length > 0)
				fail(`${kind}.lost-unwritten${burst}`, label, `${detail}; unwritten: [${idsOf(unchanged)}]`);
			// A bounded list keeps the rows of its range; a list that was whole stays whole.
			if (before.moreAfter && missing.length > 0) fail(`${kind}.kept${burst}`, label, detail);
			else if (!before.moreAfter && lost.length > 0) fail(`${kind}.open.lost${burst}`, label, detail);
			else if (!before.moreAfter && (missing.length > 0 || now.moreAfter))
				fail(`${kind}.open.closed${burst}`, label, detail);
		}
		// Settled, the watcher's replica is the value.
		if (kind === "settled" && !isDeepStrictEqual(replica, now)) {
			fail("settled.replica", label, `replica ${JSON.stringify(replica).slice(0, 200)}`);
			replica = now;
		}
		// The model, exactly.
		if (!sameRows(now.rows, model.rows) || now.moreAfter !== model.moreAfter) {
			fail(
				`${kind}.model`,
				label,
				`[${idsOf(now.rows)}]${now.moreAfter ? " more" : ""}, the model [${idsOf(model.rows)}]${model.moreAfter ? " more" : ""}`,
			);
			model.resync(now.rows, now.moreAfter);
		}
		before = now;
	};
	// From here on: a commit takes what it wrote from `pending` when it is queued, and is checked once adopted.
	const pending: (() => void)[] = [];
	const commit = store.commit.bind(store);
	let groups = 0;
	let last = store.lastSeq;
	store.onCommitted(
		(seq) => {
			if (seq - last > 1) groups++;
			last = seq;
		},
		() => {},
	);
	// `failAt` commits from now one fails in its step (a CHECK refusal: only it fails); in a group the group rolls back
	// and the others apply again alone.
	let failAt = -1;
	store.commit = (writes, fence, ctx) => {
		const wrote = pending.shift();
		const failing = failAt-- === 0;
		const adopt: typeof fence.adopt = (...args) => {
			wrote?.();
			fence.adopt(...args);
			if (!probe.frames) return;
			model.commit(order());
			check("frame", probe.label);
		};
		return commit(failing ? [...writes, REFUSED] : writes, { ...fence, adopt }, ctx);
	};
	const close = async (): Promise<void> => {
		await host.close(context);
		await store.close(context);
	};
	return {
		store,
		host,
		plugins,
		sessions,
		club,
		filler,
		screen,
		rows,
		teams,
		model,
		pending,
		probe,
		order,
		check,
		fail,
		value,
		close,
		groups: () => groups,
		failCommit: (n: number) => {
			failAt = n;
		},
		shown: () => shown,
		show: (team: string) => {
			shown = team;
		},
		taken: (now: { rows: readonly Row[]; moreAfter: boolean }) => {
			before = now;
		},
	};
}
