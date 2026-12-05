// Named-query facades: member check, reads, moves across restarts, and paths that stop serving (D115).

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { arr, bool, int, local, method, obj, queries, str } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet, type Host, type HostError, type StoreSelf } from "../../../../src/host/index.ts";
import { inArray } from "../../../../src/store/expression/expression.ts";
import { query } from "../../../../src/store/queries/query.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	failures,
	flushed,
	following,
	metered,
} from "../../../support/observation.ts";
import { memoryStore } from "../../../support/stores.ts";
import {
	Directory,
	type FacadeProbe,
	facadeHost,
	facades,
	Names,
	namesOf,
	OfIds,
	OverTwice,
	People,
	Person,
	PersonRows,
	PersonStore,
	personStore,
	readers,
	rename,
	Twice,
} from "./facade-test-support.ts";
import type { Plugin } from "./named-query-test-support.ts";

describe("a facade: the member check", () => {
	/** The failure messages of an attempt of `People` whose factory returns `persons(self)`. */
	async function broken(persons: (self: StoreSelf) => unknown, Facade = People): Promise<string[]> {
		const store = await memoryStore();
		const errors: HostError[] = [];
		const host = createHost({ store, onError: (error) => errors.push(error) });
		const probe: FacadeProbe = { stores: [], sources: [], readers: [] };
		const facet = defineFacet((h) => {
			// Plugin code is bundled without type checks: a wrong member reaches the member check.
			h.serve(Facade, ((_: unknown, self: StoreSelf) => ({ persons: persons(self) })) as never);
		});
		await host.load([personStore(probe), { name: "@test/facade", facet }], context);
		await host.get(Facade, {}, context).catch(() => {});
		await host.close(context);
		await store.close(context);
		return errors.map((error) => (error.kind === "activation_failed" ? error.failure.error.message : error.kind));
	}

	it("refuses a query its source lacks, another argument schema, another item schema, and any other value", async () => {
		// Contracts the store's member does not fit (the types refuse them; the member check is the runtime's boundary).
		const Wanting = (args: Record<string, ReturnType<typeof obj>>, item: ReturnType<typeof obj> = Person) =>
			local("app.people", {
				version: 1,
				params: {},
				members: { persons: queries(item, args) },
			}) as unknown as typeof People;
		const source = (self: StoreSelf) => self.get(PersonStore, {}).persons;
		expect(await broken(source, Wanting({ ofIds: OfIds, visible: obj({}) }))).toEqual([
			expect.stringContaining(`persons: app.person-store's "persons" has no query "visible"`),
		]);
		expect(await broken(source, Wanting({ ofIds: obj({ ids: arr(int()) }) }))).toEqual([
			expect.stringContaining(
				`persons: query "ofIds" has another argument schema than app.person-store's "persons"`,
			),
		]);
		expect(await broken(source, Wanting({ ofIds: OfIds }, obj({ id: str() })))).toEqual([
			expect.stringContaining(`persons: re-exposes app.person-store's "persons" with another item schema`),
		]);
		// One named query of a reference (the per-name form D102 rejected) is no `queries` member, as nothing else is.
		for (const value of [(self: StoreSelf) => self.get(PersonStore, {}).persons.ofIds, () => 5]) {
			expect(await broken(value)).toEqual([
				expect.stringContaining(
					"persons: a queries member is what self.queries returned or a reference's queries member",
				),
			]);
		}
	});

	it("accepts a subset with the same schemas; its reference has only the names it lists", async () => {
		const { host, errors, close } = await facadeHost();
		const people = await host.get(People, {}, context);
		expect(Object.keys(Object.getPrototypeOf(people.persons))).toEqual(["ofIds"]);
		expect("all" in people.persons).toBe(false);
		expect(failures(errors)).toEqual([]);
		await close();
	});
});

describe("a facade: reads", () => {
	it("reads the owner's query live, counted, as a list and as pages, with the owner's argument check", async () => {
		const { host, close } = await facadeHost();
		for (const via of ["people", "directory"] as const) {
			const names = await following(await host.get(Names, { via, ids: "a,c" }, context), "list");
			expect(names.rows.value).toEqual({
				rows: [
					{ id: "a", name: "Anna" },
					{ id: "c", name: "Cleo" },
				],
				more: false,
			});
			expect(names.count.value).toBe(2);
			expect(names.list.value).toEqual({ rows: [{ id: "a", name: "Anna" }], moreAfter: true });
			await names.more(context);
			expect(namesOf(names.list.value.rows)).toEqual(["Anna", "Cleo"]);
		}
		await rename(host, "c", "Cleo B.");
		const chained = await following(await host.get(Names, { via: "directory", ids: "a,c" }, context), "list");
		expect(namesOf(chained.rows.value.rows)).toEqual(["Anna", "Cleo B."]);
		expect(namesOf(chained.list.value.rows)).toEqual(["Anna", "Cleo B."]);
		const people = await host.get(People, {}, context);
		const page = await people.persons.ofIds.page({ ids: ["a", "b", "c"] }, 2, context);
		expect(namesOf(page.items)).toEqual(["Anna", "Ben"]);
		const next = await people.persons.ofIds.page({ ids: ["a", "b", "c"] }, 2, context, { after: page.next! });
		expect([namesOf(next.items), next.next]).toEqual([["Cleo B."], undefined]);
		const directory = await host.get(Directory, {}, context);
		const chained_ = await directory.names.ofIds.page({ ids: ["b", "c"] }, 5, context);
		expect(namesOf(chained_.items)).toEqual(["Ben", "Cleo B."]);
		// The owner's schema checks the facade's readers.
		await expect(people.persons.ofIds.page({ ids: [1] } as never, 2, context)).rejects.toMatchObject({
			code: "invalid",
			reason: "args",
		});
		await close();
	});

	it("shares one read with the owner's direct readers of the same arguments", async () => {
		const { host, store, close } = await facadeHost();
		const direct = await following(await host.get(Names, { via: "store", ids: "a,b" }, context), "list");
		const facade = await following(await host.get(Names, { via: "people", ids: "a,b" }, context), "list");
		const chained = await following(await host.get(Names, { via: "directory", ids: "a,b" }, context), "list");
		// One live query and one count shared by all three; each list is its own window (a read of its own).
		expect(store.reads.on("app.person-store:person-rows")?.size).toBe(2 + 3);
		const meter = await metered();
		await (await host.get(PersonStore, {}, context)).put({ id: "a", name: "Ada" }, meter.context);
		await delivered();
		for (const names of [direct, facade, chained]) expect(namesOf(names.rows.value.rows)).toEqual(["Ada", "Ben"]);
		expect(direct.rows.value).toBe(facade.rows.value);
		// One run of the live query and one of the count; the lists follow the written key (no run).
		expect(meter.counts()["chord.query.runs"]).toBe(2);
		await close();
	});
});

describe("a facade: moves", () => {
	/** A reader through `via` of a and c, its list loaded through c, and the calls its rows' and list's watches get. */
	async function watched(host: Host, via: "store" | "people" | "directory" | "twice" | "two-refs") {
		const names = await following(await host.get(Names, { via, ids: "a,c" }, context), "list");
		await names.more(context);
		const rows = changesOf(await names.rows.watch(context));
		const list = changesOf(await names.list.watch(context));
		return {
			names,
			calls: () => [...rows, ...list].map((call) => (call.kind === "failed" ? String(call.error) : call.kind)),
		};
	}

	it("a store's restart under a live facade: its readers and the chain's read the successor's query", async () => {
		const { host, errors, probe, plugins, close } = await facadeHost();
		const facade = await watched(host, "people");
		const chained = await watched(host, "directory");
		await host.reload([personStore(probe), plugins.facades, plugins.readers], context);
		await flushed();
		await delivered();
		// The facades stayed (one `People` attempt); their readers were told and moved: the old query is collected.
		expect(probe.sources).toHaveLength(1);
		await expectCollected(probe.stores[0]!);
		await rename(host, "c", "Cleo B.");
		for (const { names, calls } of [facade, chained]) {
			expect(calls()).toEqual(["value", "value"]);
			expect(namesOf(names.rows.value.rows)).toEqual(["Anna", "Cleo B."]);
			// The list kept its end across the restart (the path through the facade is the same query).
			expect(names.list.value).toEqual({
				rows: [
					{ id: "a", name: "Anna" },
					{ id: "c", name: "Cleo B." },
				],
				moreAfter: false,
			});
		}
		expect(failures(errors)).toEqual([]);
		await close();
	});

	it("a facade's restart over a live store: its readers keep their rows until its successor, then read it once", async () => {
		/** The query runs of the facade's restart under a reader through the facade, and its calls; `direct` adds a direct reader. */
		async function restart(direct: boolean): Promise<{ runs: number; calls: string[] }> {
			const meter = await metered();
			const { host, errors, probe, plugins, close } = await facadeHost(meter.telemetry);
			if (direct) await watched(host, "store");
			const facade = await watched(host, "people");
			const before = meter.counts()["chord.query.runs"] ?? 0;
			await host.reload([plugins.store, facades(probe), plugins.readers], context);
			await flushed();
			await delivered();
			const runs = (meter.counts()["chord.query.runs"] ?? 0) - before;
			expect(namesOf(facade.names.rows.value.rows)).toEqual(["Anna", "Cleo"]);
			// The list opened its window again through its kept end.
			expect(namesOf(facade.names.list.value.rows)).toEqual(["Anna", "Cleo"]);
			await rename(host, "a", "Ada");
			expect(namesOf(facade.names.rows.value.rows)).toEqual(["Ada", "Cleo"]);
			expect(failures(errors)).toEqual([]);
			await close();
			return { runs, calls: facade.calls() };
		}
		// Retired at the facade's seal, the reader's live query and count close their reads (it held them alone) and run
		// again on the successor, as a direct reader's do on its provider's restart; the list reads from its kept end.
		// Equal rows send no frame, and nothing fails.
		expect(await restart(false)).toEqual({ runs: 3, calls: ["value", "value"] });
		// A direct reader keeps the shared reads open: only the list runs.
		expect(await restart(true)).toEqual({ runs: 1, calls: ["value", "value"] });
	});

	it("a facade re-exposing one store through two members or two references tells its readers once per owner restart", async () => {
		/** The query runs of a reader through `via` while the store restarts once. */
		async function runsOfRestart(via: "people" | "twice" | "two-refs"): Promise<number> {
			const meter = await metered();
			const { host, probe, plugins, close } = await facadeHost(meter.telemetry);
			await watched(host, via);
			const before = meter.counts()["chord.query.runs"] ?? 0;
			await host.reload([personStore(probe), plugins.facades, plugins.readers], context);
			await flushed();
			await delivered();
			const runs = (meter.counts()["chord.query.runs"] ?? 0) - before;
			await close();
			return runs;
		}
		// Told twice, the list would open its window a second time: two members of one reference, or two references.
		const once = await runsOfRestart("people");
		expect(await runsOfRestart("twice")).toBe(once);
		expect(await runsOfRestart("two-refs")).toBe(once);
	});

	it("a source's restart moves only the readers of the members it serves: a list of another member keeps its place", async () => {
		// Read through `Twice` itself, and through a facade re-exposing both of `Twice`'s members (a chain).
		for (const via of ["twice", "over-twice"] as const) await keepsItsPlace(via);
	});

	/** The case above: a reader through `via` of `again`, while `People` (the source of `persons` only) restarts. */
	async function keepsItsPlace(via: "twice" | "over-twice"): Promise<void> {
		const store = await memoryStore();
		const errors: HostError[] = [];
		const probe: FacadeProbe = { stores: [], sources: [], readers: [] };
		const host = createHost({ store, onError: (error) => errors.push(error) });
		const source = personStore(probe);
		const reader = readers(probe);
		const inner = (): Plugin => ({
			name: "@test/inner",
			facet: defineFacet((h) => h.serve(People, (_, self) => ({ persons: self.get(PersonStore, {}).persons }))),
		});
		// `persons` through `People`, `again` straight from the store: the reader reads `again`.
		const mixed: Plugin = {
			name: "@test/mixed",
			facet: defineFacet((h) => {
				h.serve(Twice, (_, self) => ({
					persons: self.get(People, {}).persons,
					again: self.get(PersonStore, {}).persons,
				}));
				h.serve(OverTwice, (_, self) => {
					const twice = self.get(Twice, {});
					return { persons: twice.persons, again: twice.again };
				});
			}),
		};
		await host.load([source, inner(), mixed, reader], context);
		const owner = await host.get(PersonStore, {}, context);
		for (const id of ["a", "b", "c"]) await owner.put({ id, name: id }, context);
		const screen = await following(await host.get(Names, { via, ids: "a,aa,b,c" }, context), "list");
		// An export holds the commit queue: a row inserted and then a `more` wait there, in that order.
		const parts = store.export(context);
		await parts.next();
		const inserted = owner.put({ id: "aa", name: "aa" }, context);
		await flushed();
		let done = false;
		const more = screen.more(context).then(() => {
			done = true;
		});
		await flushed();
		// Only `People` restarts: neither `again`, its store nor its arguments change.
		const report = await host.reload([source, inner(), mixed, reader], context);
		expect(report.failed).toHaveLength(0);
		await flushed();
		await delivered();
		const whileHeld = [done, namesOf(screen.list.value.rows)];
		await parts.return?.(undefined);
		await inserted;
		await more;
		// The page asked after the insertion is read after it, at its place (D77): one row.
		expect([whileHeld, namesOf(screen.list.value.rows)]).toEqual([
			[false, ["a"]],
			["a", "aa"],
		]);
		expect(failures(errors)).toEqual([]);
		await host.close(context);
		await store.close(context);
	}

	it("a store's restart while a facade's old attempt drains a call: its readers move, the old attempt still serving", async () => {
		const { host, errors, probe, plugins, close } = await facadeHost();
		const Slow = local("app.slow-people", {
			version: 1,
			params: {},
			members: { persons: queries(Person, { ofIds: OfIds }), wait: method() },
		});
		const SlowNames = local("app.slow-names", {
			version: 1,
			params: {},
			members: { rows: obj({ rows: arr(Person), more: bool() }) },
		});
		const gate = Promise.withResolvers<void>();
		const slow = (wait: () => Promise<null>): Plugin => ({
			name: "@test/slow",
			facet: defineFacet((h) => h.serve(Slow, (_, self) => ({ persons: self.get(PersonStore, {}).persons, wait }))),
		});
		const slowReader: Plugin = {
			name: "@test/slow-reader",
			facet: defineFacet((h) =>
				h.serve(SlowNames, (_, self) => ({
					rows: self.liveQuery(self.get(Slow, {}).persons.ofIds, { ids: ["a"] }, { first: 10 }),
				})),
			),
		};
		const stay = [plugins.facades, plugins.readers, slowReader];
		await host.reload(
			[
				plugins.store,
				slow(async () => {
					await gate.promise;
					return null;
				}),
				...stay,
			],
			context,
		);
		await flushed();
		const names = await host.get(SlowNames, {}, context);
		const calls = changesOf(await names.rows.watch(context));
		const waiting = (await host.get(Slow, {}, context)).wait(context);
		// One reload restarts the store and the facade; the facade's old attempt drains its call meanwhile.
		const reload = host.reload([personStore(probe), slow(async () => null), ...stay], context);
		for (let turn = 0; turn < 20; turn++) await flushed();
		await rename(host, "a", "Ada");
		const during = namesOf(names.rows.value.rows);
		gate.resolve();
		await waiting;
		await reload;
		await flushed();
		await delivered();
		expect(during).toEqual(["Ada"]);
		expect(calls.map((call) => (call.kind === "failed" ? String(call.error) : call.kind))).toEqual(["value"]);
		expect(failures(errors)).toEqual([]);
		await close();
	});

	it("the store and the facades restart in one reload: no failed call, the readers on the successors", async () => {
		const { host, errors, probe, plugins, close } = await facadeHost();
		const facade = await watched(host, "people");
		const chained = await watched(host, "directory");
		await host.reload([personStore(probe), facades(probe), plugins.readers], context);
		await flushed();
		await delivered();
		await expectCollected(probe.stores[0]!);
		await rename(host, "a", "Ada");
		for (const { names, calls } of [facade, chained]) {
			expect(calls()).toEqual(["value", "value"]);
			expect(namesOf(names.rows.value.rows)).toEqual(["Ada", "Cleo"]);
			expect(namesOf(names.list.value.rows)).toEqual(["Ada", "Cleo"]);
		}
		expect(failures(errors)).toEqual([]);
		await close();
	});
});

describe("a facade: a path that stops serving (D115)", () => {
	it("a removed facade's readers keep their rows; a direct reader of the store goes on", async () => {
		const { host, errors, plugins, close } = await facadeHost();
		const facade = await following(await host.get(Names, { via: "people", ids: "a,b" }, context), "list");
		const chained = await following(await host.get(Names, { via: "directory", ids: "a,b" }, context), "list");
		const direct = await following(await host.get(Names, { via: "store", ids: "a,b" }, context), "list");
		const before = [facade.rows.value, facade.list.value, chained.rows.value, chained.list.value];
		await host.reload([plugins.store, plugins.readers], context);
		await flushed();
		await rename(host, "a", "after removal");
		expect(namesOf(direct.rows.value.rows)).toEqual(["after removal", "Ben"]);
		expect([facade.rows.value, facade.list.value, chained.rows.value, chained.list.value]).toEqual(before);
		expect(failures(errors)).toEqual([]);
		await close();
	});

	it("a more asked while a chain's middle facade restarts is its successor's, read through the successor's path", async () => {
		const store = await memoryStore();
		const errors: HostError[] = [];
		const probe: FacadeProbe = { stores: [], sources: [], readers: [] };
		const host = createHost({ store, onError: (error) => errors.push(error) });
		// A second store of the same rows in the other order: the middle facade's successor re-exposes it.
		const Descending = local("app.descending", {
			version: 1,
			params: {},
			members: { persons: queries(Person, { ofIds: OfIds }), put: method(Person) },
		});
		const descending: Plugin = {
			name: "@test/descending",
			facet: defineFacet((h) =>
				h.serve(Descending, (_, self) => {
					const table = self.table(PersonRows);
					return {
						persons: self.queries(
							table,
							{ map: (row) => ({ id: row.id, name: row.name }) },
							{
								ofIds: ({ ids }: { ids: string[] }) =>
									query(PersonRows)
										.where((r) => inArray(r.id, ids))
										.orderBy((r) => r.id, "desc"),
							},
						),
						put: async (row, ctx) => {
							await self.tx(async (tx) => tx.put(table, row), ctx);
							return null;
						},
					};
				}),
			),
		};
		const [opening, open] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		// The middle facade: over the store, or (its successor) over the descending store, held while it opens.
		const middle = (successor: boolean): Plugin => ({
			name: "@test/middle",
			facet: defineFacet((h) =>
				h.serve(People, (_, self) => {
					if (!successor) return { persons: self.get(PersonStore, {}).persons };
					self.open(
						async () => {
							opening.resolve();
							await open.promise;
							return null;
						},
						async () => {},
					);
					return { persons: self.get(Descending, {}).persons };
				}),
			),
		});
		const outer: Plugin = {
			name: "@test/outer",
			facet: defineFacet((h) => h.serve(Directory, (_, self) => ({ names: self.get(People, {}).persons }))),
		};
		const source = personStore(probe);
		const reader = readers(probe);
		await host.load([source, descending, middle(false), outer, reader], context);
		const owner = await host.get(PersonStore, {}, context);
		const other = await host.get(Descending, {}, context);
		for (const id of ["a", "b", "c"]) {
			await owner.put({ id, name: id }, context);
			await other.put({ id, name: id }, context);
		}
		const screen = await following(await host.get(Names, { via: "directory", ids: "a,b,c" }, context), "list");
		const reloading = host.reload([source, descending, middle(true), outer, reader], context);
		await opening.promise;
		// No People instance serves: the old one is sealed, its successor opens. The store is live all along.
		const joining = host.get(Names, { via: "directory", ids: "a,c" }, context).then((ref) => following(ref, "list"));
		let done = false;
		const more = screen.more(context).then(() => {
			done = true;
		});
		await flushed();
		await delivered();
		const whileOpening = [done, namesOf(screen.list.value.rows)];
		open.resolve();
		await reloading;
		await more;
		expect(whileOpening).toEqual([false, ["a"]]);
		// The successor's first page and the page asked in the gap, in its order; the joining reader reads it too.
		expect(namesOf(screen.list.value.rows)).toEqual(["c", "b"]);
		expect(namesOf((await joining).rows.value.rows)).toEqual(["c", "a"]);
		expect(failures(errors)).toEqual([]);
		await host.close(context);
		await store.close(context);
	});

	it("answers a more with null at once on a list paused in its facade's gap, the waiting one too: then a first page (D3)", async () => {
		const store = await memoryStore();
		const host = createHost({ store, onError() {} });
		const probe: FacadeProbe = { stores: [], sources: [], readers: [] };
		const owner = personStore(probe);
		const screens = readers(probe);
		const opening = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		// The facade's successor waits in its open: the list's path stops serving (D115), a gap.
		const facade = (held: boolean): Plugin => ({
			name: "@test/people",
			facet: defineFacet((h) =>
				h.serve(People, (_params, self) => {
					if (held) {
						self.open(
							async () => {
								opening.resolve();
								await gate.promise;
								return null;
							},
							() => {},
						);
					}
					return { persons: self.get(PersonStore, {}).persons };
				}),
			),
		});
		let reload: Promise<unknown> | undefined;
		try {
			await host.load([owner, facade(false), screens], context);
			const people = await host.get(PersonStore, {}, context);
			for (const id of ["a", "b", "c"]) await people.put({ id, name: id }, context);
			const names = await host.get(Names, { via: "people", ids: "a,b,c" }, context);
			const watch = await names.list.watch(context);
			await names.more(context);
			expect(namesOf(names.list.value.rows)).toEqual(["a", "b"]);
			reload = host.reload([owner, facade(true), screens], context);
			await opening.promise;
			let waiting: unknown = "waiting";
			const asked = names.more(context).then((answer) => {
				waiting = answer;
			});
			await delivered();
			expect(waiting).toBe("waiting");
			// Nothing follows it any more: a pause, which ends the gap.
			await watch.stop();
			await delivered();
			expect(waiting).toBeNull();
			let later: unknown = "waiting";
			const again = names.more(context).then((answer) => {
				later = answer;
			});
			await delivered();
			expect(later).toBeNull();
			gate.resolve();
			await reload;
			await asked;
			await again;
			const followed = await names.list.watch(context);
			expect(namesOf(followed.value.rows)).toEqual(["a"]);
		} finally {
			gate.resolve();
			await reload;
			await host.close(context);
			await store.close(context);
		}
	});
});
