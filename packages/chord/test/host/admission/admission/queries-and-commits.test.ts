// An admission that reads a named query, and a commit in flight at the cut.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import {
	bool,
	int,
	local,
	map,
	method,
	obj,
	queries,
	remote,
	str,
	whileFollowed,
} from "../../../../src/contracts/index.ts";
import { currentVersion } from "../../../../src/contracts/internal.ts";
import type { MessageData } from "../../../../src/data/index.ts";
import {
	allow,
	createHost,
	defineFacet,
	deny,
	type FacetHost,
	type HostError,
	type Self,
} from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { query } from "../../../../src/store/index.ts";
import { Read } from "../../../../src/store/reads/read.ts";
import { defineTable } from "../../../../src/store/tables/table.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import { linked, tickLabel } from "../../../support/links.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	rejection,
	settledHeap,
	valuesOf,
} from "../../../support/observation.ts";
import { holdNextCommit, memoryStore } from "../../../support/stores.ts";
import {
	Store as FollowedStore,
	followedWorld,
	serveFollowed,
	upstreamFailure,
} from "../../fixtures/worlds/followed.ts";
import { Access, accessFacet, Doc, docFacet, Journal, journalFacet, objects, told } from "./admission-test-support.ts";

describe("an admission that reads a named query", () => {
	const Item = obj({ id: str() });
	const Items = defineTable("items", { version: 1, columns: { id: str() }, key: ["id"] });
	const Shelf = local("test.shelf", {
		version: 1,
		params: {},
		members: { items: queries(Item, { all: obj({}) }), put: method(str()) },
	});
	const Reader = remote("test.reader", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		admission: obj({ shelf: str() }),
		state: { label: str() },
	});

	/** A facet serving `Reader`, whose admission reads the shelf's items live. */
	const readerFacet = () =>
		defineFacet<TestPrincipal>((facet) =>
			facet.serve(Reader, () => ({ label: constant("x") }), {
				admit: (_params, _principal, self) => {
					const items = self.liveQuery(self.get(Shelf, {}).items.all, {}, { first: 3 });
					return self.derive([items], () => allow({ shelf: "yes" }));
				},
			}),
		);

	it("parked on a read that failed is its attempt's first check: a reload of its type reports it and does not wait for the read", async () => {
		const failing = { on: false };
		const store = await memoryStore();
		const h = createHost<TestPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			store,
			onError: () => {},
		});
		const shelf = defineFacet<TestPrincipal>((facet) =>
			facet.serve(Shelf, (_, self) => {
				const rows = self.table(Items);
				const map = (row: { id: string }) => {
					if (failing.on) throw new Error("the mapping is unavailable");
					return row;
				};
				return {
					items: self.queries(
						rows,
						{ map },
						{ all: (_args: Record<string, never>) => query(Items).orderBy((item) => item.id) },
					),
					put: async (id, ctx) => {
						await self.tx(async (tx) => tx.put(rows, { id }), ctx);
						return null;
					},
				};
			}),
		);
		const plugins = (reader = readerFacet()) => [
			{ name: "@test/shelf", facet: shelf },
			{ name: "@test/reader", facet: reader },
		];
		await h.load(plugins(), context);
		const api = await h.get(Shelf, {}, context);
		await api.put("a", context);
		const held = await h.get(Reader, {}, context);
		// The read's next run fails: the decision cannot be read, so the object is sealed and parks on the read.
		failing.on = true;
		await api.put("b", context);
		await delivered();
		expect(held.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		const reloading = h.reload(plugins(), context);
		const pending = new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 200));
		const report = await Promise.race([reloading, pending]);
		expect(report).not.toBe("pending");
		expect(report).toMatchObject({
			objects: [{ object: "test.reader", kind: "parked", cause: { kind: "waiting" } }],
		});
		// The read recovers: the parked attempt goes on.
		failing.on = false;
		await api.put("c", context);
		await delivered();
		expect(held.state.value.kind).toBe("live");
		await h.close(context);
		await store.close(context);
	});
});

describe("a commit in flight at the cut", () => {
	it("stays durable; the sealed attempt publishes nothing after it", async () => {
		const store = await memoryStore();
		const errors: HostError[] = [];
		const h = createHost<TestPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			store,
			onError: (error) => errors.push(error),
		});
		const write = async (text: string, self: Self<TestPrincipal>) => {
			await h.root(async (ctx) => (await ctx.get(Journal, {})).append(text, ctx), context);
			void self;
		};
		await h.load(
			[
				{ name: "@test/access", facet: accessFacet() },
				{ name: "@test/doc", facet: docFacet({ built: [], write }) },
				{ name: "@test/journal", facet: journalFacet },
			],
			context,
		);
		const access = await h.get(Access, {}, context);
		await access.set({ who: "server", mode: "write" }, context);
		const doc = await h.get(Doc, { id: "a" }, context);
		const frames = changesOf(await doc.text.watch(context));
		const held = holdNextCommit(store);
		const writing = rejection(doc.write ? doc.write("kept", context) : Promise.resolve());
		await held.entered;
		// The cut, with the journal's commit admitted and its step running.
		await access.set({ who: "server", mode: "none" }, context);
		expect(told(await writing)).toMatchObject({ code: "forbidden", reason: "revoked" });
		held.release();
		await delivered();
		const journal = await h.get(Journal, {}, context);
		expect(await journal.has("kept", context)).toBe(1);
		// The handler ran on past the commit; its own change was refused, and the denied holder got the denial alone.
		expect(valuesOf(frames)).toEqual([{ failed: "no access" }]);
		await h.close(context);
		await store.close(context);
	});
});

describe("what a decision keeps (hold memory)", () => {
	/** A thing: plain and given members and a tick of its own; admitted by the ticks a shared object lists. */
	const Thing = remote("heap.thing", {
		version: 1,
		params: { id: str() },
		hostAddress: () => Server(),
		state: { name: str() },
		methods: { use: method(str(), str()), add: method(str(), str()) },
		ticks: { adder: { gives: ["add"] }, export: { label: tickLabel("export") } },
	});
	const Roles = local("heap.roles", { version: 1, params: {}, members: { names: map(str()) } });

	function things(host: FacetHost<TestPrincipal>): void {
		host.serve(Roles, () => ({ names: constant({ owner: "add" }) }));
		host.serve(Thing, ({ id }) => ({ name: constant(id), use: async (text) => text, add: async (text) => text }), {
			admit: (_params, principal, self) =>
				self.derive([self.get(Roles, {}).names], ([names]) =>
					names[principal.kind] === "add" ? allow({ granted: ["adder", "export"] }) : allow({}),
				),
		});
	}

	it("decisions granting the same names share one set", async () => {
		const { server, client } = await linked(things, { child: { kind: "owner" } });
		const first = await client.get(Thing, { id: "a" }, context);
		const second = await client.get(Thing, { id: "b" }, context);
		expect([[...first.granted], [...second.granted]]).toEqual([
			["add", "adder", "export"],
			["add", "adder", "export"],
		]);
		const granted = objects
			.map((object) => object.deref())
			.filter((object) => object?.label.startsWith("heap.thing(") === true)
			.map((object) => object!.granted);
		expect(granted.length).toBe(2);
		expect(granted[0]).toBe(granted[1]);
		first.release();
		second.release();
		await client.close(context);
		await server.close(context);
	});

	// Found by the review of the hold-memory pass (2026-11-25): shared sets were kept for the contract's life.
	it("a set of names no decision grants any more is collected while its contract is served (255 combinations)", async () => {
		const Flagged = remote("heap.flagged", {
			version: 1,
			params: { n: int() },
			hostAddress: () => Server(),
			state: { name: str() },
			ticks: {
				f0: { label: tickLabel("f0") },
				f1: { label: tickLabel("f1") },
				f2: { label: tickLabel("f2") },
				f3: { label: tickLabel("f3") },
				f4: { label: tickLabel("f4") },
				f5: { label: tickLabel("f5") },
				f6: { label: tickLabel("f6") },
				f7: { label: tickLabel("f7") },
			},
		});
		const flags = ["f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7"] as const;
		const namesOf = (n: number) => flags.filter((_, index) => (n & (1 << index)) !== 0);
		const errors: HostError[] = [];
		const onError = (error: HostError) => void errors.push(error);
		const h = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError });
		const facet = defineFacet<TestPrincipal>((host) =>
			host.serve(Flagged, () => ({ name: constant("n") }), {
				admit: ({ n }) => constant(allow({ granted: namesOf(n) })),
			}),
		);
		await h.load([{ name: "@test/flags", facet }], context);
		// In a function of its own: the last reference stays in no variable of this test.
		const granted = async (): Promise<WeakRef<ReadonlySet<string>>[]> => {
			const sets: WeakRef<ReadonlySet<string>>[] = [];
			for (let n = 1; n < 256; n++) {
				const reference = await h.get(Flagged, { n }, context);
				sets.push(new WeakRef(reference.granted));
				reference.release();
			}
			return sets;
		};
		await expectCollected(...(await granted()));
		// Granted again: a set of the same names.
		const again = await h.get(Flagged, { n: 5 }, context);
		expect([[...again.granted], errors]).toEqual([["f0", "f2"], []]);
		again.release();
		await h.close(context);
	});

	// Found by the wire builder's review (2026-11-26): the registry's holdings named the version's table, so a set an
	// app kept kept the table and its entries after the version was gone.
	it("a version gone keeps no table or entry of its granted sets, while an app keeps every set", async () => {
		const tables: WeakRef<object>[] = [];
		const entries: WeakRef<object>[] = [];
		const set = Map.prototype.set;
		// Watches the insertions into the version's table only: it keeps neither the table nor its entries.
		Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
			const first: unknown = Array.isArray(value) ? value[0] : undefined;
			const held = first instanceof WeakRef ? first.deref() : undefined;
			if (typeof key === "number" && held instanceof Set && [...held].some((name) => `${name}`.startsWith("kept"))) {
				tables.push(new WeakRef(this));
				entries.push(new WeakRef(value as object), new WeakRef(first as object));
			}
			return set.call(this, key, value);
		};
		let kept: { readonly version: WeakRef<object>; readonly sets: ReadonlySet<string>[] };
		try {
			kept = await (async () => {
				const flags = ["kept0", "kept1", "kept2", "kept3", "kept4"] as const;
				const Kept = remote("heap.kept-sets", {
					version: 1,
					params: { n: int() },
					hostAddress: () => Server(),
					state: { name: str() },
					ticks: {
						kept0: { label: tickLabel("kept0") },
						kept1: { label: tickLabel("kept1") },
						kept2: { label: tickLabel("kept2") },
						kept3: { label: tickLabel("kept3") },
						kept4: { label: tickLabel("kept4") },
					},
				});
				const h = createHost<TestPrincipal>({
					address: Server(),
					principal: { kind: "server" },
					onError: () => {},
				});
				const facet = defineFacet<TestPrincipal>((host) =>
					host.serve(Kept, () => ({ name: constant("n") }), {
						admit: ({ n }) => constant(allow({ granted: flags.filter((_, index) => (n & (1 << index)) !== 0) })),
					}),
				);
				await h.load([{ name: "@test/kept", facet }], context);
				const sets: ReadonlySet<string>[] = [];
				for (let n = 1; n < 32; n++) {
					const reference = await h.get(Kept, { n }, context);
					sets.push(reference.granted);
					reference.release();
				}
				await h.close(context);
				return { version: new WeakRef(currentVersion(Kept)), sets };
			})();
		} finally {
			Map.prototype.set = set;
		}
		expect(tables.length).toBeGreaterThan(0);
		await expectCollected(kept.version);
		await expectCollected(...tables, ...entries);
		expect(kept.sets.at(-1)!.size).toBe(5);
	});

	it("sets of a contract with more than 31 grants are told apart and shared", async () => {
		const names = Array.from({ length: 40 }, (_, index) => `g${String(index).padStart(2, "0")}`);
		const Many = remote("heap.many", {
			version: 1,
			params: { n: int() },
			hostAddress: () => Server(),
			state: { name: str() },
			// Typed by a template: a plain record of strings would claim every name, `name` too.
			ticks: Object.fromEntries(names.map((name) => [name, { label: tickLabel(name) }])) as Record<
				`g${number}`,
				{ readonly label: MessageData }
			>,
		});
		// g00 and g31 are indexes 0 and 31 of the sorted grants (one hash when it was a bit per index modulo 31).
		const lists: `g${number}`[][] = [["g00"], ["g31"], ["g31", "g00"], ["g00", "g31", "g00"], ["g31"]];
		const h = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet<TestPrincipal>((host) =>
			host.serve(Many, () => ({ name: constant("n") }), {
				admit: ({ n }) => constant(allow({ granted: lists[n]! })),
			}),
		);
		await h.load([{ name: "@test/many", facet }], context);
		const held = [];
		for (let n = 0; n < lists.length; n++) held.push(await h.get(Many, { n }, context));
		expect(held.map((reference) => [...reference.granted])).toEqual([
			["g00"],
			["g31"],
			["g00", "g31"],
			["g00", "g31"],
			["g31"],
		]);
		expect(held[0]!.granted).not.toBe(held[1]!.granted);
		expect(held[2]!.granted).toBe(held[3]!.granted);
		expect(held[4]!.granted).toBe(held[1]!.granted);
		for (const reference of held) reference.release();
		await h.close(context);
	});

	// Found by the review of the hot-path pass (astra2, 2026-11-26): a hash of index bits modulo 31 put the 4,096 roles
	// of a contract with 43 flags, 31 of them granted to all, into one bucket. Counted, not timed (a ratio of timings
	// failed under the gates' load, ERNDL-1412): a lookup compares the sets of its bucket, each one `deref` of its weak
	// reference; the host derefs nothing else per hold that grows with the roles.
	it("re-acquiring a known set of names compares as many sets among 4,096 cached roles as among 256", async () => {
		const names = Array.from({ length: 43 }, (_, index) => `g${String(index).padStart(2, "0")}`);
		const Roles = remote("heap.roles", {
			version: 1,
			params: { id: int(), mask: int() },
			hostAddress: () => Server(),
			state: {},
			ticks: Object.fromEntries(names.map((name) => [name, { label: tickLabel(name) }])) as Record<
				`g${number}`,
				{ readonly label: MessageData }
			>,
		});
		const selections = Array.from({ length: 4096 }, (_, mask) =>
			names.filter((_, index) => index < 31 || ((1 << (index - 31)) & mask) !== 0),
		) as `g${number}`[][];
		const h = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet<TestPrincipal>((host) =>
			host.serve(Roles, () => ({}), { admit: ({ mask }) => constant(allow({ granted: selections[mask]! })) }),
		);
		await h.load([{ name: "@test/roles", facet }], context);
		const kept: ReadonlySet<string>[] = [];
		let id = 0;
		const derefs: number[] = [];
		const deref = WeakRef.prototype.deref;
		let counted = 0;
		try {
			for (const size of [256, 4096]) {
				for (let mask = kept.length; mask < size; mask++) {
					const held = await h.get(Roles, { id: id++, mask }, context);
					kept.push(held.granted);
					held.release();
				}
				const hot = size - (1 << Math.floor(Math.log2(size) / 2));
				counted = 0;
				WeakRef.prototype.deref = function (this: WeakRef<WeakKey>) {
					counted++;
					return deref.call(this);
				};
				for (let call = 0; call < 200; call++) {
					const held = await h.get(Roles, { id: id++, mask: hot }, context);
					expect(held.granted).toBe(kept[hot]);
					held.release();
				}
				WeakRef.prototype.deref = deref;
				derefs.push(counted);
			}
		} finally {
			WeakRef.prototype.deref = deref;
			await h.close(context);
		}
		// With the saturated hash a lookup among 4,096 compared thousands of sets.
		expect(derefs[1]).toBe(derefs[0]);
	});

	it("an admitted object held over a link, its admission reading one reference: under 14 KiB at both ends", async () => {
		const { server, client } = await linked(things, { child: { kind: "owner" } });
		const hold = async (from: number, to: number) => {
			const references = [];
			for (let id = from; id < to; id++) references.push(await client.get(Thing, { id: `t${id}` }, context));
			return references;
		};
		// A warm-up first: what the first holds make for good (compiled code, caches) is no hold's.
		const warm = await hold(0, 300);
		const before = await settledHeap();
		const held = await hold(300, 2_300);
		const each = ((await settledHeap()) - before) / held.length;
		// Measured 11.6 KiB for both ends (the object, its attempt, decision, reference and derive here; the hold's
		// reference and replica there); 18.4 KiB when a decision followed each reference by a promise and an abort
		// listener under a signal joined with its attempt's, and every source kept a set for its one dependent.
		expect(each).toBeLessThan(14 * 1024);
		for (const reference of [...warm, ...held]) reference.release();
		await client.close(context);
		await server.close(context);
	});
});

describe("a decision over a followed member (ERNDL-1242)", () => {
	it("follows what it reads for its life: a policy's whileFollowed member has its value, and the gated object goes live", async () => {
		const Policy = local("app.policy", { version: 1, params: {}, members: { open: whileFollowed(bool()) } });
		const Gated = remote("app.gated", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			admission: obj({}),
			state: { n: int() },
		});
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet((h) => {
			h.serve(Policy, () => ({ open: constant(true) }));
			h.serve(Gated, () => ({ n: constant(1) }), {
				admit: (_params, _principal, self) =>
					self.derive([self.get(Policy, {}).open], ([open]) => (open ? allow({}) : deny("closed"))),
			});
		});
		await host.load([{ name: "@test/gated", facet }], context);
		const gated = host.hold(Gated, {}, context);
		await delivered();
		expect(gated.state.value.kind).toBe("live");
		await host.close(context);
	});

	it.each([
		["its first value", undefined],
		["a first failure, a plain error", "plain"],
		["a first failure, Chord's not_ready", "not_ready"],
		["a first failure, Chord's unavailable", "unavailable"],
	] as const)("opens its own live query on %s of the followed member of a reference its arguments read, waiting for a failure to heal", async (_case, failure) => {
		// Astra, review rounds 4 and 5: the admission's reader opened while that member was loading and broke as if its
		// arguments read a followed source or a native; a first failure of that member broke it by the error's class
		// instead of waiting for it (a dependency's failure).
		const Size = local("app.size", { version: 1, params: {}, members: { n: whileFollowed(int()) } });
		const Gated = remote("app.sized-gate", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			admission: obj({}),
			state: { n: int() },
		});
		const world = await followedWorld();
		const facet = defineFacet<TestPrincipal>((h) => {
			serveFollowed(h, world.probe);
			h.serve(Size, (_params, self) => {
				const count = self.count(self.get(FollowedStore, {}).notes.of, { board: "size" });
				if (failure === undefined) return { n: count };
				return {
					n: self.derive([count], ([n]) => {
						if (n === 0) throw upstreamFailure(failure);
						return n;
					}),
				};
			});
			h.serve(Gated, () => ({ n: constant(1) }), {
				admit: (_params, _principal, self) => {
					const args = self.derive([self.get(Size, {}).n], ([n]) => ({ board: `answers${n}` }));
					const rows = self.liveQuery(self.get(FollowedStore, {}).notes.of, args, { first: 1 });
					return self.derive([rows], ([result]) => (result.rows.length === 0 ? allow({}) : deny("a row")));
				},
			});
		});
		expect((await world.server.reload([{ name: "@test/sized", facet }], context)).failed).toEqual([]);
		const store = await world.server.get(FollowedStore, {}, context);
		const size = await world.server.get(Size, {}, context);
		// The size's first count is held in flight once it fetched: the admission waits on it.
		const entered = Promise.withResolvers<void>();
		const held = Promise.withResolvers<void>();
		const fetch = Read.prototype.fetch;
		Read.prototype.fetch = async function (...args) {
			const result = await fetch.apply(this, args);
			entered.resolve();
			await held.promise;
			return result;
		};
		try {
			const gated = world.server.hold(Gated, {}, context);
			await entered.promise;
			await delivered();
			// While the member loads, the admission shows loading: no failure.
			expect(gated.state.value).toEqual({ kind: "loading" });
			held.resolve();
			await delivered();
			if (failure !== undefined) {
				expect(gated.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
				// The upstream heals: the arguments move, and the admission goes on.
				await store.add({ board: "size", id: 1, author: "1" }, context);
				await delivered();
			}
			expect(gated.state.value).toEqual({ kind: "live" });
			expect(gated.n.value).toBe(1);
			gated.release();
			size.release();
		} finally {
			held.resolve();
			Read.prototype.fetch = fetch;
			await world.close();
		}
	});
});
