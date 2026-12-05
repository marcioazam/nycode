// A joined named query, the member check, the mapping's projection, and staging.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, method, obj, queries, str } from "../../../../src/contracts/index.ts";
import { currentVersion } from "../../../../src/contracts/internal.ts";
import { createHost, defineFacet, type HostError, type StoreSelf } from "../../../../src/host/index.ts";
import type { ReferenceQuery } from "../../../../src/host/queries/named-query.ts";
import { host as hostColumn } from "../../../../src/store/columns/host-column.ts";
import { eq } from "../../../../src/store/expression/expression.ts";
import { query } from "../../../../src/store/queries/query.ts";
import { defineTable } from "../../../../src/store/tables/table.ts";
import { COUNTS_COMPILES } from "../../../sqlite/fake-durable-object-storage.ts";
import { expectCollected, flushed } from "../../../support/observation.ts";
import { compileCountingStore, memoryStore } from "../../../support/stores.ts";
import {
	Club,
	hosted,
	type Plugin,
	type Probe,
	publisher,
	Session,
	SessionColumns,
	Sessions,
	serveClub,
	serveSessions,
	TeamItem,
	TeamPage,
	TeamRows,
} from "./named-query-test-support.ts";

describe("a joined named query", () => {
	it("maps each row with its partner's projected columns, in the partner's order", async () => {
		const store = await memoryStore();
		const probe: Probe = { partners: [] };
		const { host } = await hosted(store, probe);
		const page = await host.get(TeamPage, { team: "u12" }, context);
		// The family's session is no club session: its team row is dropped.
		expect(page.sessions.value.rows).toEqual([
			{ session: "s1", title: "t1", touched: 1 },
			{ session: "s0", title: "t0", touched: 0 },
		]);
		expect(probe.partners.at(-1)).toEqual(["lastTouch", "title"]);
		// The sessions' owner commits: the club's read over its table runs in that owner's step.
		await (await host.get(Sessions, {}, context)).touch({ id: "s0", at: 9 }, context);
		expect(page.sessions.value.rows.map((row) => row.session)).toEqual(["s0", "s1"]);
		await host.close(context);
		await store.close(context);
	});

	it("reads a page at a time without a live read", async () => {
		const store = await memoryStore();
		const { host } = await hosted(store);
		const club = await host.get(Club, {}, context);
		const first = await club.teams.ofTeam.page({ team: "u12" }, 1, context);
		expect(first.items).toEqual([{ session: "s1", title: "t1", touched: 1 }]);
		const second = await club.teams.ofTeam.page({ team: "u12" }, 1, context, { after: first.next! });
		expect([second.items.map((item) => item.session), second.next]).toEqual([["s0"], undefined]);
		await expect(club.teams.ofTeam.page({ team: "u12" }, 1, context, { after: "nope" })).rejects.toMatchObject({
			code: "invalid",
			reason: "args",
		});
		await host.close(context);
		await store.close(context);
	});
});

describe("the member check", () => {
	/** The failure of an attempt of `Club` whose factory returns `teams` for its `queries` member. */
	async function broken(teams: (self: StoreSelf) => unknown): Promise<string[]> {
		const store = await memoryStore();
		const errors: HostError[] = [];
		const host = createHost({ store, onError: (error) => errors.push(error) });
		const facet = defineFacet((h) => {
			// Plugin code is bundled without type checks: a wrong member reaches the member check.
			h.serve(Club, ((_: unknown, self: StoreSelf) => ({ teams: teams(self), add: async () => null })) as never);
		});
		await host.load([{ name: "@test/club", facet }], context);
		await host.get(Club, {}, context).catch(() => {});
		await host.close(context);
		await store.close(context);
		return errors.map((error) =>
			error.kind === "activation_failed" || error.kind === "object_failed"
				? error.failure.error.message
				: error.kind,
		);
	}

	it("refuses anything but what self.queries returned, a listed query without a builder, and a second schema", async () => {
		expect(await broken(() => ({}))).toEqual([
			expect.stringContaining('teams: no builder for the listed query "ofTeam"'),
		]);
		expect(await broken(() => 5)).toEqual([
			expect.stringContaining("teams: a queries member is what self.queries returned"),
		]);
		const twice = await broken((self) =>
			self.queries(
				self.table(TeamRows),
				{ map: () => null },
				{ ofTeam: [obj({ team: str() }), (_args: { team: string }) => query(TeamRows)] },
			),
		);
		expect(twice).toEqual([expect.stringContaining("the contract has its argument schema; give only the builder")]);
	});
});

describe("the mapping's projection", () => {
	it("gets only the columns reads and partnerReads list, also when the query orders or matches by others", async () => {
		// Review round 1 (Sol 7): the statement selects the key, the order and the match columns for the store; the
		// mapping does not see them.
		const store = await memoryStore();
		const seen: string[][] = [];
		const Plain = defineTable("plain", {
			version: 1,
			columns: { id: int(), group: str(), text: str(), session: hostColumn(Session) },
			key: ["id"],
		});
		const Projected = local("app.projected", {
			version: 1,
			params: {},
			members: { rows: queries(obj({ text: str() }), { all: obj({}) }), put: method(int()) },
		});
		const host = createHost({ store, onError: () => {} });
		const projected = defineFacet((h) => {
			h.serve(Projected, (_, self) => {
				const table = self.table(Plain);
				return {
					rows: self.queries(
						table,
						{
							map: (row, session) => {
								seen.push([...Object.keys(row).sort(), "|", ...Object.keys(session).sort()]);
								return { text: row.text };
							},
							reads: ["text"],
							partnerReads: ["title"],
						},
						{
							all: (_args: Record<string, never>) =>
								query(Plain)
									.join(SessionColumns, (row) => ({ id: row.session }))
									.orderBy((row) => row.group)
									.orderBy((_row, session) => session.lastTouch),
						},
					),
					put: async (id, ctx) => {
						const row = { id, group: "g", text: "t", session: Session({ id: "s0" }) };
						await self.tx(async (tx) => tx.put(table, row), ctx);
						return null;
					},
				};
			});
		});
		await host.load([publisher(), { name: "@test/projected", facet: projected }], context);
		const sessions = await host.get(Sessions, {}, context);
		await sessions.put({ id: "s0", app: "club", title: "t0", lastTouch: 1 }, context);
		const rows = await host.get(Projected, {}, context);
		await rows.put(1, context);
		expect((await rows.rows.all.page({}, 5, context)).items).toEqual([{ text: "t" }]);
		expect(seen).toEqual([["text", "|", "title"]]);
		await host.close(context);
		await store.close(context);
	});

	it("refuses an unknown column in reads at declaration instead of failing late in SQLite (S04R2-S3-F)", async () => {
		const store = await memoryStore();
		const Plain = defineTable("plain", {
			version: 1,
			columns: { id: int(), text: str() },
			key: ["id"],
		});
		const Bad = local("app.bad-reads", {
			version: 1,
			params: {},
			members: { rows: queries(obj({ text: str() }), { all: obj({}) }) },
		});
		let declarationError: unknown;
		const host = createHost({ store, onError: () => {} });
		const bad = defineFacet((h) => {
			h.serve(Bad, (_, self) => {
				const table = self.table(Plain);
				try {
					return {
						rows: self.queries(
							table,
							{ map: (row) => ({ text: row.text }), reads: ["naem"] },
							{ all: (_args: Record<string, never>) => query(Plain) },
						),
					};
				} catch (error) {
					declarationError = error;
					throw error;
				}
			});
		});
		await host.load([{ name: "@test/bad", facet: bad }], context);
		await expect(host.get(Bad, {}, context)).rejects.toThrow();
		expect(declarationError).toBeInstanceOf(Error);
		expect((declarationError as Error).message).toContain('query "all"');
		expect((declarationError as Error).message).toContain('"naem"');
		await host.close(context);
		await store.close(context);
	});
});

describe("staging (code review round 1)", () => {
	it("keeps a plugin on its old code when its new factory declares a read wrongly", async () => {
		// Opus S7, Fable S10: the checks an attempt makes that need no handle run against the recording `self`.
		const store = await memoryStore();
		const { host } = await hosted(store);
		const page = await host.get(TeamPage, { team: "u12" }, context);
		const wrong = (declare: (self: StoreSelf) => unknown): Plugin => ({
			name: "@test/club",
			facet: defineFacet((h) => serveClub(h, undefined, undefined, declare)),
		});
		const teams = (self: StoreSelf) => self.get(Club, {}).teams.ofTeam;
		// Plugin code is bundled without type checks.
		const failed = async (declare: (self: StoreSelf) => unknown): Promise<string> => {
			const report = await host.reload([publisher(), wrong(declare)], context);
			return report.failed.map((failure) => String(failure.error)).join();
		};
		expect(await failed((self) => self.liveQuery(teams(self), { team: "u12" }, {} as never))).toContain(
			"self.liveQuery: { first: n } is required",
		);
		expect(await failed((self) => self.list("", [[teams(self), { team: "u12" }]], { first: 2 }).value)).toContain(
			"a list has a name",
		);
		expect(
			await failed((self) => {
				self.list("a", [[teams(self), { team: "u12" }]], { first: 2 });
				return self.list("a", [[teams(self), { team: "u12" }]], { first: 2 }).value;
			}),
		).toContain('list "a" is declared twice');
		// The old code still serves the page.
		expect(page.sessions.value.rows.map((row) => row.session)).toEqual(["s1", "s0"]);
		await host.close(context);
		await store.close(context);
	});

	it("refuses a table given to a reader and a named query given to self.query, as an attempt does", async () => {
		// Round 2 (Sol S1): a recorded handle says whether it stands for a table or a named query.
		const store = await memoryStore();
		const host = createHost({ store, onError: () => {} });
		const Counted = local("app.counted", { version: 1, params: {}, members: { n: int() } });
		const Plain = defineTable("plain", { version: 1, columns: { id: int() }, key: ["id"] });
		const serving = (declare: (self: StoreSelf) => unknown): Plugin => ({
			name: "@test/counted",
			facet: defineFacet((h) =>
				h.serve(Counted, ((_: unknown, self: StoreSelf) => ({ n: declare(self) })) as never),
			),
		});
		await host.load([serving((self) => self.derive([], () => 1))], context);
		const counted = await host.get(Counted, {}, context);
		// Plugin code is bundled without type checks.
		const failed = async (declare: (self: StoreSelf) => unknown): Promise<string> => {
			const report = await host.reload([serving(declare)], context);
			return report.failed.map((failure) => String(failure.error)).join();
		};
		const named = (self: StoreSelf) =>
			self.queries(self.table(Plain), { map: (row) => row }, { all: [obj({}), () => query(Plain)] });
		expect(await failed((self) => self.count(self.table(Plain) as never, {}))).toContain(
			"self.count reads a named query; a table of this object is read with self.query",
		);
		expect(await failed((self) => self.liveQuery(self.table(Plain) as never, {}, { first: 1 }))).toContain(
			"self.liveQuery reads a named query",
		);
		expect(await failed((self) => self.list("l", [["no query" as never, {}]], { first: 1 }).value)).toContain(
			'self.list "l" reads a named query',
		);
		expect(await failed((self) => self.query(named(self).all as never, query(Plain), 5))).toContain(
			"self.query reads a table of this object; a named query is read with self.liveQuery",
		);
		expect(await failed((self) => self.queries({} as never, { map: (row) => row }, {}))).toContain(
			"self.queries: the table is not one this factory declared",
		);
		// What an attempt accepts, staging accepts: the object's own named query, read and counted.
		expect(await failed((self) => self.count(named(self).all, {}))).toBe("");
		await flushed();
		expect(counted.n.value).toBe(0);
		await host.close(context);
		await store.close(context);
	});
});

describe("statements compiled per page and per run (D83)", () => {
	// A bound `LIMIT ?` made SQLite compile a page's statement at every call.
	it.skipIf(!COUNTS_COMPILES)(
		"a page of another size compiles nothing once its statement is prepared (skipped where node:sqlite has no setAuthorizer)",
		async () => {
			const { store, compiles } = await compileCountingStore();
			const { host } = await hosted(store);
			const club = await host.get(Club, {}, context);
			const first = await club.teams.ofTeam.page({ team: "u12" }, 1, context);
			await club.teams.ofTeam.page({ team: "u12" }, 1, context, { after: first.next! });
			const before = compiles();
			const all = await club.teams.ofTeam.page({ team: "u12" }, 5, context);
			const rest = await club.teams.ofTeam.page({ team: "u12" }, 3, context, { after: first.next! });
			expect([all.items.length, rest.items.length, compiles() - before]).toEqual([2, 1, 0]);
			await host.close(context);
			await store.close(context);
		},
	);

	// A named live query runs in its provider's commit step: its statement too is prepared once (review round 1).
	it.skipIf(!COUNTS_COMPILES)(
		"a named live query compiles nothing on a second write by its joined owner (skipped where node:sqlite has no setAuthorizer)",
		async () => {
			const { store, compiles } = await compileCountingStore();
			const { host } = await hosted(store);
			const page = await host.get(TeamPage, { team: "u12" }, context);
			const sessions = await host.get(Sessions, {}, context);
			await sessions.touch({ id: "s0", at: 9 }, context);
			const before = compiles();
			await sessions.touch({ id: "s0", at: 10 }, context);
			expect([page.sessions.value.rows[0]?.touched, compiles() - before]).toEqual([10, 0]);
			await host.close(context);
			await store.close(context);
		},
	);
});

describe("a reference's named queries, made on first use (slice 15 §5)", () => {
	/** A store contract of `count` named queries over the team rows, `q0` to `q<count - 1>`. */
	function manyQueries(count: number) {
		const args = Object.fromEntries(Array.from({ length: count }, (_, index) => [`q${index}`, obj({ team: str() })]));
		return local("app.many", { version: 1, params: {}, members: { rows: queries(TeamItem, args) } });
	}

	it("a reference to 23 named queries, none read, keeps none; one read is made once and works as before", async () => {
		const Many = manyQueries(23);
		const store = await memoryStore();
		const host = createHost({ store, onError: () => {} });
		const plugin = defineFacet((h) => {
			serveSessions(h);
			h.serve(Many, (_, self) => {
				const builders = Object.fromEntries(
					Array.from({ length: 23 }, (_, index) => [
						`q${index}`,
						({ team }: { team: string }) => query(TeamRows).where((t) => eq(t.team, team)),
					]),
				);
				return {
					rows: self.queries(
						self.table(TeamRows),
						{ map: (row) => ({ session: row.session.params.id, title: row.team, touched: 0 }) },
						builders,
					),
				};
			});
		});
		await host.load([{ name: "@test/many", facet: plugin }], context);
		const many = await host.get(Many, {}, context);
		// No `ReferenceQuery` exists: the member's object has no own property, its names are its class's getters.
		expect(Object.getOwnPropertyNames(many.rows)).toEqual([]);
		expect("q7" in many.rows).toBe(true);
		const q7 = many.rows.q7;
		expect(Object.getOwnPropertyNames(many.rows)).toEqual(["q7"]);
		expect(many.rows.q7).toBe(q7);
		// Read as before; its label (errors and reports) is built when asked.
		expect(await q7.page({ team: "u12" }, 5, context)).toEqual({ items: [] });
		expect((q7 as unknown as ReferenceQuery).label).toMatch(/^app\.many.*: query "rows\.q7"$/);
		await host.close(context);
		await store.close(context);
	});

	it("keeps no contract: the classes of the members' objects are held weakly by the contract's version", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([], context);
		// A reference made and released: the class cached for the member's `QueriesData` goes with its contract (the
		// cache's key, not the contract's handle, is what a strong cache would keep; review round 1, Astra 8).
		const key = await (async () => {
			const Many = manyQueries(3);
			host.hold(Many, {}, context).release();
			return new WeakRef(currentVersion(Many).members.queries.get("rows")!);
		})();
		await host.close(context);
		await expectCollected(key);
	});
});

// A facade (decision "A facade re-exposes a reference's named queries"): `People` implements its `queries` member with
// the person store's, listing a subset; `Directory` re-exposes `People`'s (a chain). Readers read through the store, the
// facade or the chain (`via`), each plugin reloaded on its own.
