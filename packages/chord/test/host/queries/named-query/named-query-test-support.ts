// Named queries (slice 14 §3.1, §5, test list 2, 7, 11, 18): what `self.queries` returns implements a `queries`
// member; a joined query's mapping gets the row and its partner, projected; `page` reads without a live read; the
// member check and staging; and a column set's binding across its publisher's reloads: unchanged code, a migration,
// a used column dropped, the set no longer exposed and exposed again, two tables exposing one name.
//
// Tables, contracts and publishers shared by the named query tests of this directory.

import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { arr, bool, hostKind, int, local, method, obj, queries, str } from "../../../../src/contracts/index.ts";
import {
	createHost,
	defineFacet,
	type FacetHost,
	type Host,
	type HostError,
	type StoreSelf,
} from "../../../../src/host/index.ts";
import { defineColumns } from "../../../../src/store/columns/column-set.ts";
import { host as hostColumn } from "../../../../src/store/columns/host-column.ts";
import { eq } from "../../../../src/store/expression/expression.ts";
import { query } from "../../../../src/store/queries/query.ts";
import type { ChordStore } from "../../../../src/store/store.ts";
import { defineTable } from "../../../../src/store/tables/table.ts";

export const Session = hostKind("session", { id: str() });
export const SessionColumns = defineColumns("sessions.columns", {
	columns: { id: hostColumn(Session), app: str(), title: str(), lastTouch: int() },
	key: ["id"],
});
export const Rows = defineTable("rows", {
	version: 1,
	columns: { ...SessionColumns.columns, cwd: str({ default: "/" }) },
	key: ["id"],
	exposes: SessionColumns,
});
export const Sessions = local("app.sessions", {
	version: 1,
	params: {},
	members: {
		put: method(obj({ id: str(), app: str(), title: str(), lastTouch: int() })),
		touch: method(obj({ id: str(), at: int() })),
	},
});

export const TeamRows = defineTable("team-rows", {
	version: 1,
	columns: { team: str(), session: hostColumn(Session) },
	key: ["team", "session"],
});
export const TeamItem = obj({ session: str(), title: str(), touched: int() });
export const Club = local("app.club", {
	version: 1,
	params: {},
	members: {
		teams: queries(TeamItem, { ofTeam: obj({ team: str() }) }),
		add: method(obj({ team: str(), session: str() })),
	},
});
export const TeamPage = local("app.team-page", {
	version: 1,
	params: { team: str() },
	members: { sessions: obj({ rows: arr(TeamItem), more: bool() }) },
});

/**
 * The sessions' store: the publisher of the column set. `table` is the version its code declares; `declare` adds
 * what a test needs of its factory (a native).
 */
export function serveSessions(
	h: FacetHost,
	table: typeof Rows = Rows,
	declare: (self: StoreSelf) => void = () => {},
): void {
	h.serve(Sessions, (_, self) => {
		declare(self);
		const rows = self.table(table);
		return {
			put: async ({ id, ...rest }, ctx) => {
				await self.tx(async (tx) => tx.put(rows, { id: Session({ id }), ...rest }), ctx);
				return null;
			},
			touch: async ({ id, at }, ctx) => {
				await self.tx(async (tx) => tx.update(rows, { id: Session({ id }) }, { lastTouch: at }), ctx);
				return null;
			},
		};
	});
}

/** What the club's mapping was handed, by call. */
export type Probe = { partners: string[][] };

/** The club: its team rows joined with the sessions' column set, and a page per team. */
export function serveClub(
	h: FacetHost,
	probe: Probe = { partners: [] },
	set = SessionColumns,
	sessionsOf: (self: StoreSelf, team: string) => unknown = (self, team) =>
		self.liveQuery(self.get(Club, {}).teams.ofTeam, { team }, { first: 10 }),
): void {
	h.serve(Club, (_, self) => {
		const table = self.table(TeamRows);
		return {
			teams: self.queries(
				table,
				{
					map: (row, session) => {
						probe.partners.push(Object.keys(session).sort());
						return {
							session: row.session.params.id,
							title: session.title as string,
							touched: session.lastTouch as number,
						};
					},
					partnerReads: ["title", "lastTouch"],
				},
				{
					ofTeam: ({ team }: { team: string }) =>
						query(TeamRows)
							.where((t) => eq(t.team, team))
							.join(set, (t) => ({ id: t.session }))
							.where((_t, session) => eq(session.app, "club"))
							.orderBy((_t, session) => session.lastTouch, "desc"),
				},
			),
			add: async ({ team, session }, ctx) => {
				await self.tx(async (tx) => tx.put(table, { team, session: Session({ id: session }) }), ctx);
				return null;
			},
		};
	});
	// The page's read is the test's to declare wrongly (staging): plugin code is bundled without type checks.
	h.serve(TeamPage, (({ team }: { team: string }, self: StoreSelf) => ({
		sessions: sessionsOf(self, team),
	})) as never);
}

/** A plugin of a test host. */
export type Plugin = { readonly name: string; readonly facet: ReturnType<typeof defineFacet> };

/** The sessions' plugin at a table version: only the publisher's code changes in these reloads. */
export const publisher = (table = Rows): Plugin => ({
	name: "@test/sessions",
	facet: defineFacet((h) => serveSessions(h, table)),
});

/** A host with both plugins, three sessions (two of the club) and a team of the first two. */
export async function hosted(
	store: ChordStore,
	probe?: Probe,
): Promise<{ readonly host: Host; readonly errors: HostError[]; readonly club: Plugin }> {
	const errors: HostError[] = [];
	const host = createHost({ store, onError: (error) => errors.push(error) });
	const club: Plugin = { name: "@test/club", facet: defineFacet((h) => serveClub(h, probe)) };
	await host.load([publisher(), club], context);
	const sessions = await host.get(Sessions, {}, context);
	const teams = await host.get(Club, {}, context);
	for (const [index, app] of ["club", "club", "family"].entries()) {
		await sessions.put({ id: `s${index}`, app, title: `t${index}`, lastTouch: index }, context);
		await teams.add({ team: "u12", session: `s${index}` }, context);
	}
	return { host, errors, club };
}
