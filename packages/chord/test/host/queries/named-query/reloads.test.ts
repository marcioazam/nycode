// Named queries across their publisher's reloads: column sets, bindings, a provider's restart under its readers.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { arr, bool, int, listOf, local, method, obj, opt, queries, str } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet, type HostError } from "../../../../src/host/index.ts";
import { defineColumns } from "../../../../src/store/columns/column-set.ts";
import { host as hostColumn } from "../../../../src/store/columns/host-column.ts";
import { exists } from "../../../../src/store/expression/expression.ts";
import { query } from "../../../../src/store/queries/query.ts";
import { defineTable } from "../../../../src/store/tables/table.ts";
import { evolveTable } from "../../../../src/store/tables/table-evolve.ts";
import { changesOf, delivered, expectCollected, failures, flushed, metered } from "../../../support/observation.ts";
import { memoryStore } from "../../../support/stores.ts";
import {
	Club,
	hosted,
	type Plugin,
	publisher,
	Rows,
	Session,
	SessionColumns,
	Sessions,
	serveSessions,
	TeamPage,
} from "./named-query-test-support.ts";

describe("a column set across its publisher's reloads", () => {
	it("unchanged code and an unused column added: no reader restarts, equal rows send nothing", async () => {
		const store = await memoryStore();
		const { host, errors, club } = await hosted(store);
		const page = await host.get(TeamPage, { team: "u12" }, context);
		const watch = await page.sessions.watch(context);
		const calls = changesOf(watch);
		await host.reload([publisher(), club], context);
		await flushed();
		const Wider = evolveTable(Rows, (t) => t.add("note", opt(str())));
		await host.reload([publisher(Wider as unknown as typeof Rows), club], context);
		await flushed();
		await delivered();
		expect(calls.map((call) => (call.kind === "failed" ? String(call.error) : call.kind))).toEqual([]);
		expect(failures(errors)).toEqual([]);
		// The migrated table still feeds the reader.
		await (await host.get(Sessions, {}, context)).touch({ id: "s0", at: 9 }, context);
		await delivered();
		expect(page.sessions.value.rows.map((row) => row.session)).toEqual(["s0", "s1"]);
		expect(calls).toHaveLength(1);
		watch.stop();
		await host.close(context);
		await store.close(context);
	});

	it("a used column dropped fails exactly the reads using it, before any SQL; restored, they heal", async () => {
		const store = await memoryStore();
		const { host, club } = await hosted(store);
		const page = await host.get(TeamPage, { team: "u12" }, context);
		const watch = await page.sessions.watch(context);
		const calls = changesOf(watch);
		const Narrow = defineColumns("sessions.columns", {
			columns: { id: hostColumn(Session), app: str(), lastTouch: int() },
			key: ["id"],
		});
		const Dropped = evolveTable(Rows, (t) => t.drop("title"), { exposes: Narrow });
		await host.reload([publisher(Dropped as unknown as typeof Rows), club], context);
		await flushed();
		await delivered();
		expect(calls.map((call) => (call.kind === "failed" ? (call.error as Error).message : call.kind))).toEqual([
			'column "title" of column set "sessions.columns" is not what this read was written for',
		]);
		// The store is usable: another owner still commits. Restored, the read heals.
		await (await host.get(Club, {}, context)).add({ team: "u14", session: "s0" }, context);
		const Restored = evolveTable(Dropped, (t) => t.add("title", str({ default: "restored" })), {
			exposes: SessionColumns,
		});
		await host.reload([publisher(Restored as unknown as typeof Rows), club], context);
		await flushed();
		await delivered();
		expect(page.sessions.value.rows.map((row) => row.title)).toEqual(["restored", "restored"]);
		watch.stop();
		await host.close(context);
		await store.close(context);
	});

	it("a set exposed no more is not served; two tables exposing one name are refused, naming both", async () => {
		const store = await memoryStore();
		const { host, errors, club } = await hosted(store);
		const page = await host.get(TeamPage, { team: "u12" }, context);
		const Hidden = evolveTable(Rows, (t) => t.add("note", opt(str())), { exposes: "none" });
		await host.reload([publisher(Hidden as unknown as typeof Rows), club], context);
		await flushed();
		expect(() => page.sessions.value).toThrow('column set "sessions.columns" is not served');
		const Exposed = evolveTable(Hidden, (t) => t.add("more", opt(str())), { exposes: SessionColumns });
		await host.reload([publisher(Exposed as unknown as typeof Rows), club], context);
		await flushed();
		expect(page.sessions.value.rows.map((row) => row.session)).toEqual(["s1", "s0"]);
		// Another owner exposing the same name: its activation fails, the binding stays.
		const Thief = local("app.thief", { version: 1, params: {}, members: { n: int() } });
		const Stolen = defineTable("stolen", {
			version: 1,
			columns: { ...SessionColumns.columns },
			key: ["id"],
			exposes: SessionColumns,
		});
		const thief = defineFacet((h) => {
			h.serve(Thief, (_, self) => {
				self.table(Stolen);
				return { n: self.derive([], () => 1) };
			});
		});
		const exposed = publisher(Exposed as unknown as typeof Rows);
		await host.reload([exposed, club, { name: "@test/thief", facet: thief }], context);
		await host.get(Thief, {}, context).catch(() => {});
		expect(failures(errors).at(-1)).toContain("app.thief: broken");
		expect(errors.at(-1)).toMatchObject({
			failure: {
				error: { message: expect.stringContaining('exposed by tables "app.sessions:rows" and "app.thief:stolen"') },
			},
		});
		expect(page.sessions.value.rows).toHaveLength(2);
		await host.close(context);
		await store.close(context);
	});
});

describe("bindings across reloads (code review round 1)", () => {
	it("a publisher whose new code declares no table serves its set no more", async () => {
		// Sol 2, Astra S1: the binding must not outlive the last table.
		const store = await memoryStore();
		const { host, club } = await hosted(store);
		const page = await host.get(TeamPage, { team: "u12" }, context);
		const bare = defineFacet((h) => {
			h.serve(Sessions, () => ({ put: async () => null, touch: async () => null }));
		});
		await host.reload([{ name: "@test/sessions", facet: bare }, club], context);
		await flushed();
		expect(store.reads.get(SessionColumns.name)).toBeUndefined();
		expect(() => page.sessions.value).toThrow('column set "sessions.columns" is not served');
		await host.close(context);
		await store.close(context);
	});

	it("a set moved to another plugin's table in one reload is bound to the new table", async () => {
		// Opus S6, round 2 S3: the old owner's binding goes at its seal, not at the end of its teardown. Its native's
		// close ends only when the new owner is live, so its teardown is still running when the new owner binds.
		const store = await memoryStore();
		const { host, club } = await hosted(store);
		const page = await host.get(TeamPage, { team: "u12" }, context);
		const closing = Promise.withResolvers<void>();
		const slow = defineFacet((h) =>
			serveSessions(h, Rows, (self) => {
				self.open(
					async () => null,
					() => closing.promise,
				);
			}),
		);
		await host.reload([{ name: "@test/sessions", facet: slow }, club], context);
		await host.get(Sessions, {}, context);
		const Moved = local("app.moved", { version: 1, params: {}, members: { put: method(str()) } });
		const MovedRows = defineTable("moved-rows", {
			version: 1,
			columns: { ...SessionColumns.columns },
			key: ["id"],
			exposes: SessionColumns,
		});
		const moved = defineFacet((h) => {
			h.serve(Moved, (_, self) => {
				const rows = self.table(MovedRows);
				return {
					put: async (id, ctx) => {
						const row = { id: Session({ id }), app: "club", title: "moved", lastTouch: 5 };
						await self.tx(async (tx) => tx.put(rows, row), ctx);
						return null;
					},
				};
			});
		});
		// The sessions' plugin is gone, another plugin exposes the set from its own table.
		const report = await host.reload([club, { name: "@test/moved", facet: moved }], context);
		expect(report.failed).toEqual([]);
		const rows = await host.get(Moved, {}, context);
		closing.resolve();
		await rows.put("s0", context);
		await flushed();
		expect(store.reads.get(SessionColumns.name)?.table).toBe("app.moved:moved-rows");
		expect(page.sessions.value.rows).toEqual([{ session: "s0", title: "moved", touched: 5 }]);
		await host.close(context);
		await store.close(context);
	});

	it("two tables of one object exposing one set are refused where they are declared, naming both", async () => {
		const store = await memoryStore();
		const errors: HostError[] = [];
		const host = createHost({ store, onError: (error) => errors.push(error) });
		const Twice = local("app.twice", { version: 1, params: {}, members: { n: int() } });
		const Second = defineTable("second", {
			version: 1,
			columns: { ...SessionColumns.columns },
			key: ["id"],
			exposes: SessionColumns,
		});
		const facet = defineFacet((h) => {
			h.serve(Twice, (_, self) => {
				self.table(Rows);
				self.table(Second);
				return { n: self.derive([], () => 1) };
			});
		});
		await host.load([{ name: "@test/twice", facet }], context);
		await host.get(Twice, {}, context).catch(() => {});
		expect(errors.at(-1)).toMatchObject({
			failure: { error: { message: expect.stringContaining('is exposed by tables "rows" and "second"') } },
		});
		await host.close(context);
		await store.close(context);
	});
});

describe("a provider's restart under its readers (code review rounds 1 and 2)", () => {
	// A named query over a table that exposes nothing, whose condition tests another owner's set. The successor
	// renames a column the mapping reads, with a data step: a statement compiled for the table as it was fails
	// "no such column" from the migration's first commit on.
	const GateSet = defineColumns("gate.columns", { columns: { id: int() }, key: ["id"] });
	const Gate = defineTable("gate", { version: 1, columns: { ...GateSet.columns }, key: ["id"], exposes: GateSet });
	const Old = defineTable("texts", { version: 1, columns: { id: int(), text: str() }, key: ["id"] });
	const New = evolveTable(Old, (t) => t.rename("text", "renamed").rows(() => ({})));
	const Item = obj({ id: int(), text: str() });
	const Provider = local("app.provider", {
		version: 1,
		params: {},
		members: {
			rows: queries(Item, { all: obj({}) }),
			put: method(obj({ id: int(), text: str() })),
			/** As `put`, without waiting for its commit: a write that is no running call's. */
			later: method(obj({ id: int(), text: str() })),
		},
	});
	const Gates = local("app.gates", { version: 1, params: {}, members: { put: method(int()) } });
	const View = local("app.view", {
		version: 1,
		params: {},
		members: { items: obj({ rows: arr(Item), more: bool() }) },
	});
	/** A screen's list, opened when it is held (it has params: no host-lifetime object, which opens at the load). */
	const Screen = local("app.screen", {
		version: 1,
		params: { view: str() },
		members: { items: listOf(Item), more: method() },
	});
	/** The old code's named queries, as each factory run declared them. */
	const declared: WeakRef<object>[] = [];

	const provider = (migrated: boolean): Plugin => ({
		name: "@test/provider",
		facet: defineFacet((h) => {
			h.serve(Provider, (_, self) => {
				if (migrated) {
					const table = self.table(New);
					return {
						rows: self.queries(
							table,
							{ map: (row) => ({ id: row.id, text: row.renamed }) },
							{
								all: (_args: Record<string, never>) => query(New).where((r) => exists(GateSet, { id: r.id })),
							},
						),
						put: async ({ id, text }, ctx) => {
							await self.tx(async (tx) => tx.put(table, { id, renamed: text }), ctx);
							return null;
						},
						later: async () => null,
					};
				}
				const table = self.table(Old);
				const rows = self.queries(
					table,
					{ map: (row) => ({ id: row.id, text: row.text }) },
					{ all: (_args: Record<string, never>) => query(Old).where((r) => exists(GateSet, { id: r.id })) },
				);
				declared.push(new WeakRef(rows.all));
				return {
					rows,
					put: async (row, ctx) => {
						await self.tx(async (tx) => tx.put(table, row), ctx);
						return null;
					},
					later: async (row) => {
						// The commit outlives the call: its context must not end with it.
						void self.tx(async (tx) => tx.put(table, row), context);
						return null;
					},
				};
			});
		}),
	});
	const others: Plugin = {
		name: "@test/others",
		facet: defineFacet((h) => {
			h.serve(Gates, (_, self) => {
				const table = self.table(Gate);
				return {
					put: async (id, ctx) => {
						await self.tx(async (tx) => tx.put(table, { id }), ctx);
						return null;
					},
				};
			});
			h.serve(View, (_, self) => ({ items: self.liveQuery(self.get(Provider, {}).rows.all, {}, { first: 10 }) }));
			h.serve(Screen, (_, self) => {
				const list = self.list("rows", [[self.get(Provider, {}).rows.all, {}]], { first: 1 });
				return { items: list.value, more: (ctx) => list.more(ctx) };
			});
		}),
	};

	/** A host with the old provider, rows 1 and 2 behind their gates, and `during` run once between the migration's commits. */
	async function hosted_(during: (gates: { put(id: number, ctx: typeof context): Promise<null> }) => Promise<void>) {
		declared.length = 0;
		const store = await memoryStore();
		const host = createHost({ store, onError: () => {} });
		await host.load([provider(false), others], context);
		const gates = await host.get(Gates, {}, context);
		const rows = await host.get(Provider, {}, context);
		for (const [id, text] of [
			[1, "first"],
			[2, "second"],
		] as const) {
			await gates.put(id, context);
			await rows.put({ id, text }, context);
		}
		// The other owner acts once the table is recorded `migrating`: between the migration's commits.
		const commit = store.commit.bind(store);
		let ran = false;
		store.commit = async (writes, fence, ctx) => {
			const seq = await commit(writes, fence, ctx);
			if (!ran && store.table("app.provider:texts")?.state === "migrating") {
				ran = true;
				expect(store.reads.isHeld("app.provider:texts")).toBe(true);
				await during(gates);
			}
			return seq;
		};
		const close = async (): Promise<void> => {
			await host.close(context);
			await store.close(context);
		};
		return { store, host, gates, migrated: () => ran, close };
	}

	it("runs no statement compiled for the table as it was: no failed frame while another owner commits", async () => {
		// Round 1 (Sol 3, Opus S1; test list 11a): the other owner commits between the migration's commits, and that
		// commit runs no read at all.
		const meter = await metered();
		const { host, migrated, close } = await hosted_(async (gates) => {
			await gates.put(1, meter.context);
		});
		const view = await host.get(View, {}, context);
		const watch = await view.items.watch(context);
		const calls = changesOf(watch);
		await host.reload([provider(true), others], context);
		await flushed();
		await delivered();
		expect(migrated()).toBe(true);
		expect(meter.counts()["chord.query.runs"]).toBeUndefined();
		expect(calls.map((call) => (call.kind === "failed" ? String(call.error) : call.kind))).toEqual([]);
		expect(view.items.value.rows.map((row) => row.text)).toEqual(["first", "second"]);
		watch.stop();
		await close();
	});

	it("a list's more during the migration waits for the successor: no read of the old statement is registered", async () => {
		// Round 2 (Sol): `more` on the retired query registered a read of the old plan, which stayed in the index and
		// failed "no such column" on the next commit.
		let more: Promise<null> | undefined;
		const fixture = await hosted_(async (gates) => {
			await gates.put(1, context);
			// Not awaited here: it ends when the successor is live, which waits for this commit.
			more = screen.more(context);
		});
		const { host, store, gates, close } = fixture;
		const screen = await host.get(Screen, { view: "v" }, context);
		// A list runs while something follows it (ERNDL-1242).
		await screen.items.watch(context);
		expect(screen.items.value).toEqual({ rows: [{ id: 1, text: "first" }], moreAfter: true });
		await host.reload([provider(true), others], context);
		await more;
		await flushed();
		expect(screen.items.value.rows.map((row) => row.text)).toEqual(["first", "second"]);
		const reads = [...(store.reads.on("app.provider:texts") ?? [])];
		expect(reads.length).toBeGreaterThan(0);
		expect(reads.every((read) => read.plan.query.table === New)).toBe(true);
		// A later commit of the other owner runs the list's pages: none fails.
		await gates.put(2, context);
		await flushed();
		expect(screen.items.value.rows.map((row) => row.text)).toEqual(["first", "second"]);
		// Nothing of the handover keeps the old code's query.
		await expectCollected(declared[0]!);
		await close();
	});

	it("a write admitted before the provider's seal and paused across it publishes, then no old statement runs", async () => {
		// Test list 17: the old attempt's reads stay registered until its admitted work settled.
		const { host, store, gates, migrated, close } = await hosted_(async () => {});
		const rows = await host.get(Provider, {}, context);
		const view = await host.get(View, {}, context);
		await gates.put(3, context);
		const calls = changesOf(await view.items.watch(context));
		// The provider's next commit waits inside its step, after its admission and its reads' runs.
		const [entered, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const commit = store.commit.bind(store);
		store.commit = (writes, fence, ctx) => {
			store.commit = commit;
			const pause = {
				order: "write" as const,
				apply: async () => {
					entered.resolve();
					await release.promise;
					return [];
				},
			};
			return commit([...writes, pause], fence, ctx);
		};
		await rows.later({ id: 3, text: "third" }, context);
		await entered.promise;
		// No call is running: the reload seals the provider at once, with the write still in its step.
		const reloaded = host.reload([provider(true), others], context);
		await delivered();
		expect(migrated()).toBe(false);
		release.resolve();
		await reloaded;
		await flushed();
		await delivered();
		expect(migrated()).toBe(true);
		expect(calls.map((call) => (call.kind === "failed" ? String(call.error) : call.kind))).toEqual(["value"]);
		expect(view.items.value.rows.map((row) => row.text)).toEqual(["first", "second", "third"]);
		const reads = [...(store.reads.on("app.provider:texts") ?? [])];
		expect(reads.every((read) => read.plan.query.table === New)).toBe(true);
		await close();
	});

	it("a removed provider's reads leave the index: its readers keep their rows, another owner's commit runs nothing", async () => {
		// Round 2 (Opus S2): `Reads.retire` at the old attempt's end, with no successor and no hold to mask it.
		const { host, store, gates, close } = await hosted_(async () => {});
		const view = await host.get(View, {}, context);
		const before = view.items.value;
		await host.reload([others], context);
		await flushed();
		expect(store.reads.on("app.others:gate")).toBeUndefined();
		const meter = await metered();
		await gates.put(1, meter.context);
		await gates.put(3, meter.context);
		expect(meter.counts()["chord.query.runs"]).toBeUndefined();
		expect(view.items.value).toBe(before);
		await close();
	});

	it("keeps nothing of the old code's named query once its readers read the successor's", async () => {
		const { host, close } = await hosted_(async () => {});
		const view = await host.get(View, {}, context);
		const screen = await host.get(Screen, { view: "v" }, context);
		// A list runs while something follows it (ERNDL-1242).
		await screen.items.watch(context);
		await host.reload([provider(true), others], context);
		await flushed();
		expect(view.items.value.rows).toHaveLength(2);
		expect(screen.items.value.rows).toHaveLength(1);
		expect(declared).toHaveLength(1);
		await expectCollected(declared[0]!);
		await close();
	});
});
