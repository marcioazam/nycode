// Ticks: how a contract declares them (D149, moved from `declare.test.ts` for the 800-line limit), their mapping
// across versions and their labels.
import { describe, expect, expectTypeOf, it } from "vitest";
import type { AmbiguousTicks, GivesAsLiteral } from "../../../src/contracts/contract/declare.ts";
import {
	type AdmittedOf,
	arr,
	type Contract,
	type EventMember,
	evolve,
	type GrantedName,
	hostKind,
	type Implementation,
	int,
	local,
	method,
	obj,
	remote,
	str,
	type TickDeclaration,
	type TickName,
	tickMapping,
	ticksOf,
} from "../../../src/contracts/index.ts";
import { contractData, currentMembers, currentVersion, type MembersData } from "../../../src/contracts/internal.ts";
import { type DeclaredTick, versionTicks } from "../../../src/contracts/ticks/ticks.ts";
import type { MessageData } from "../../../src/data/index.ts";
import type { Reference } from "../../../src/host/index.ts";
import { defineMessages } from "../../../src/surfaces/index.ts";
import type { Watchable } from "../../../src/watch.ts";
import { countVersionReads, tickLabel, tickOf } from "../../support/links.ts";

const Note = obj({ text: str() });

const Server = hostKind("server");

const hostAddress = () => Server();

/** Declares through an untyped door, as a JavaScript caller would. */
const untyped = {
	remote: remote as (name: unknown, declaration: unknown) => unknown,
	local: local as (name: unknown, declaration: unknown) => unknown,
};

/** Members of the given method names, for `versionTicks`. */
function methods(...names: string[]): MembersData {
	const declared = remote("ticks.members", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		methods: Object.fromEntries(names.map((name) => [name, method()])),
	});
	return contractData(declared).versions[0]!.members;
}

/** Declared ticks from `{ name: gives }`. */
function declared(ticks: Record<string, string[]>): Map<string, DeclaredTick> {
	return new Map(Object.entries(ticks).map(([tick, gives]) => [tick, { label: undefined, gives: [...gives].sort() }]));
}

describe("a version's ticks (versionTicks)", () => {
	it("are sorted by name, each with its closure and the members the closure gives; the given members", () => {
		const { ticks, grantable } = versionTicks(
			declared({ moderate: ["clear", "draw", "export"], draw: ["add"], export: [], idle: [] }),
			methods("add", "clear", "point"),
			"t.ticks",
		);
		expect(ticks.map(({ name, closure, members }) => [name, closure, members])).toEqual([
			["draw", ["draw"], ["add"]],
			["export", ["export"], []],
			["idle", ["idle"], []],
			["moderate", ["draw", "export", "moderate"], ["add", "clear"]],
		]);
		expect([...grantable].sort()).toEqual(["add", "clear"]);
	});

	it("share a closure reached twice (a diamond) and refuse a cycle, naming it", () => {
		const diamond = versionTicks(
			declared({ top: ["left", "right"], left: ["base"], right: ["base"], base: ["add"] }),
			methods("add"),
			"t.ticks",
		);
		expect(diamond.ticks.find(({ name }) => name === "top")).toMatchObject({
			closure: ["base", "left", "right", "top"],
			members: ["add"],
		});
		expect(() => versionTicks(declared({ a: ["b"], b: ["c"], c: ["a"] }), methods(), "t.ticks")).toThrow(
			"t.ticks.c.gives: a cycle of ticks (a → b → c → a)",
		);
		expect(() => versionTicks(declared({ a: ["nope"] }), methods(), "t.ticks")).toThrow(
			't.ticks.a.gives: "nope" is no member or tick',
		);
	});
});

describe("tickMapping and ticksOf", () => {
	const V1 = remote("ticks.docs", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		methods: { add: method(str()), remove: method(str()) },
		ticks: { write: { label: tickLabel("write"), gives: ["add", "remove"] }, export: {} },
	});
	const V2 = evolve(V1, (e) =>
		e
			.renameTick("export", "download")
			.splitTick("write", { compose: { gives: ["add"] }, prune: { label: tickLabel("prune"), gives: ["remove"] } }),
	);

	it("maps an older version's ticks to the current ones; the current version to itself", () => {
		expect(tickMapping(V2, 1)).toEqual(
			new Map([
				["export", ["download"]],
				["write", ["compose", "prune"]],
			]),
		);
		expect(tickMapping(V2, 2)).toEqual(
			new Map([
				["compose", ["compose"]],
				["download", ["download"]],
				["prune", ["prune"]],
			]),
		);
		// The same map at every call: composed at declaration.
		expect(tickMapping(V2, 1)).toBe(tickMapping(V2, 1));
	});

	it("is undefined for a version the history lacks: newer, or before a new base", () => {
		const base = remote("ticks.docs", { version: 5, params: {}, hostAddress: () => Server(), ticks: { read: {} } });
		expect([tickMapping(V2, 3), tickMapping(base, 4), tickMapping(base, 1)]).toEqual([
			undefined,
			undefined,
			undefined,
		]);
	});

	// Found by the review of round 1 (keeper 3): the issue's case "re-added name not mapped".
	it("maps a tick removed and added again later under its name to none: the new tick is no image of the old", () => {
		const V3 = evolve(V2, (e) => e.removeTick("download"));
		const V4 = evolve(V3, (e) => e.addTick("download", { gives: ["add"] }));
		expect([tickMapping(V4, 1)?.get("export"), tickMapping(V4, 2)?.get("download")]).toEqual([[], []]);
		expect(tickMapping(V4, 4)?.get("download")).toEqual(["download"]);
	});

	// Found by the review of round 1 (Astra 4): a lookup walked the history, on every stored row it mapped.
	it("finds a version by its distance from the base, reading no other version (cost guard)", () => {
		const base = remote("ticks.long", { version: 3, params: {}, hostAddress: () => Server(), ticks: { read: {} } });
		let long: Contract = base;
		for (let step = 0; step < 23; step++) long = evolve(long, (e) => e);
		const counted = countVersionReads(long);
		expect([tickMapping(long, 26)?.get("read"), tickMapping(long, 4)?.get("read")]).toEqual([["read"], ["read"]]);
		expect([tickMapping(long, 27), tickMapping(long, 2), tickMapping(long, 3.5)]).toEqual([
			undefined,
			undefined,
			undefined,
		]);
		// One read of the base's version per lookup.
		expect(counted.reads).toBe(5);
	});

	it("lists the current ticks sorted, with their labels and what they give", () => {
		expect(ticksOf(V2).map(({ name, label, gives }) => ({ name, label, gives }))).toEqual([
			{ name: "compose", label: undefined, gives: ["add"] },
			{ name: "download", label: undefined, gives: [] },
			{ name: "prune", label: tickLabel("prune"), gives: ["remove"] },
		]);
		expect(ticksOf(V1).map(({ name }) => name)).toEqual(["export", "write"]);
	});
});

describe("ticks (D149)", () => {
	const Change = obj({ seq: int(), by: str() });
	// The plugin's catalog (its `messages.ts`): a tick's label is one of its messages.
	const messages = defineMessages("canvas", { en: { tickDraw: "Draw", tickExport: "Export as image" } });
	const Canvas = remote("canvas.board", {
		version: 1,
		params: { canvas: str() },
		hostAddress,
		state: { shapes: arr(Note), history: arr(Change) },
		events: { motion: obj({ x: int() }), reported: obj({ by: str() }) },
		methods: { point: method(int()), add: method(Note, str()), clear: method() },
		ticks: {
			draw: { label: messages.message("tickDraw"), gives: ["add", "history"] },
			export: { label: messages.message("tickExport") },
			moderate: { gives: ["clear", "reported", "export", "draw"] },
		},
	});

	it("record the ticks sorted, each with its closure and the members it gives, and the members ticks give", () => {
		const version = currentVersion(Canvas);
		expect(version.tickNames).toEqual(["draw", "export", "moderate"]);
		expect(tickOf(Canvas, "moderate")).toEqual({
			name: "moderate",
			label: undefined,
			gives: ["clear", "draw", "export", "reported"],
			closure: ["draw", "export", "moderate"],
			members: ["add", "clear", "history", "reported"],
		});
		expect(tickOf(Canvas, "export")).toMatchObject({ gives: [], closure: ["export"], members: [] });
		expect([...version.grantable].sort()).toEqual(["add", "clear", "history", "reported"]);
		// The wire's names: ticks and the members they give, sorted.
		expect(version.grants).toEqual(["add", "clear", "draw", "export", "history", "moderate", "reported"]);
		// A given member is a member like any other: its kind and schema as declared.
		expect([...currentMembers(Canvas).state.keys()]).toEqual(["shapes", "history"]);
	});

	it("list the current ticks with their labels and what they give (ticksOf)", () => {
		expect(ticksOf(Canvas).map(({ name, label, gives }) => ({ name, label, gives }))).toEqual([
			{ name: "draw", label: { namespace: "canvas", key: "tickDraw", params: [] }, gives: ["add", "history"] },
			{ name: "export", label: { namespace: "canvas", key: "tickExport", params: [] }, gives: [] },
			{ name: "moderate", label: undefined, gives: ["clear", "draw", "export", "reported"] },
		]);
	});

	it("type TickName, GrantedName (ticks and the members they give) and the admitted value", () => {
		expectTypeOf<TickName<typeof Canvas>>().toEqualTypeOf<"draw" | "export" | "moderate">();
		type Granted = "draw" | "export" | "moderate" | "add" | "history" | "clear" | "reported";
		expectTypeOf<GrantedName<typeof Canvas>>().toEqualTypeOf<Granted>();
		expectTypeOf<AdmittedOf<typeof Canvas>>().toEqualTypeOf<unknown & { readonly granted: ReadonlySet<Granted> }>();
		type Factory = Implementation<typeof Canvas>;
		// Given state and events are builders; given methods are functions as any.
		expectTypeOf<Factory["history"]>().toEqualTypeOf<() => Watchable<{ seq: number; by: string }[]>>();
		expectTypeOf<Factory["reported"]>().toEqualTypeOf<() => EventMember<{ by: string }>>();
		expectTypeOf<Factory["shapes"]>().toEqualTypeOf<Watchable<{ text: string }[]>>();
	});

	// Found by the reviews of rounds 1 and 2 (Astra; D183): the types must say exactly which members a tick gives, as a
	// provider returns a builder for exactly those.
	it("type exactly what a tick gives: absent or undefined gives nothing, a literal tuple its names", () => {
		const shapes = { photo: str(), title: str() };
		const listed = ["photo"] as const;
		const satisfied = { gives: ["photo"] } as const satisfies TickDeclaration<"photo">;
		const Absent = remote("app.absent", { version: 1, params: {}, hostAddress, state: shapes, ticks: { show: {} } });
		const Undefined = remote("app.undefined", {
			version: 1,
			params: {},
			hostAddress,
			state: shapes,
			ticks: { show: { gives: undefined } },
		});
		const Inline = remote("app.inline", {
			version: 1,
			params: {},
			hostAddress,
			state: shapes,
			ticks: { show: { gives: ["photo"] } },
		});
		const AsConst = remote("app.const", {
			version: 1,
			params: {},
			hostAddress,
			state: shapes,
			ticks: { show: { gives: listed } },
		});
		const Satisfies = remote("app.satisfies", {
			version: 1,
			params: {},
			hostAddress,
			state: shapes,
			ticks: { show: satisfied },
		});
		for (const plain of [Absent, Undefined]) expect([...currentVersion(plain).grantable]).toEqual([]);
		for (const given of [Inline, AsConst, Satisfies]) expect([...currentVersion(given).grantable]).toEqual(["photo"]);
		expectTypeOf<Implementation<typeof Absent>["photo"]>().toEqualTypeOf<Watchable<string>>();
		expectTypeOf<Implementation<typeof Undefined>["photo"]>().toEqualTypeOf<Watchable<string>>();
		expectTypeOf<Implementation<typeof Inline>["photo"]>().toEqualTypeOf<() => Watchable<string>>();
		expectTypeOf<Implementation<typeof AsConst>["photo"]>().toEqualTypeOf<() => Watchable<string>>();
		expectTypeOf<Implementation<typeof Satisfies>["photo"]>().toEqualTypeOf<() => Watchable<string>>();
		expectTypeOf<Implementation<typeof Satisfies>["title"]>().toEqualTypeOf<Watchable<string>>();
		const read = (ref: Reference<typeof Satisfies>, plain: Reference<typeof Absent>) => {
			// @ts-expect-error a given member may be absent: its reader checks it
			ref.photo.value;
			return plain.photo.value;
		};
		expect(read).toBeTypeOf("function");
	});

	it("refuse in the types a tick whose gives they cannot read: optional, widened, a TickDeclaration variable, a union", () => {
		const shapes = { photo: str() };
		const annotated: TickDeclaration<"photo"> = { gives: ["photo"] };
		const empty: TickDeclaration<"photo"> = {};
		const widened: "photo"[] = ["photo"];
		const declare = (name: string, ticks: object) =>
			untyped.remote(name, { version: 1, params: {}, hostAddress, state: shapes, ticks }) as Contract;
		expect(() => {
			remote("app.annotated", {
				version: 1,
				params: {},
				hostAddress,
				state: shapes,
				// @ts-expect-error gives optional in its type: it may give `photo` or not
				ticks: { show: annotated },
			});
			remote("app.empty", {
				version: 1,
				params: {},
				hostAddress,
				state: shapes,
				// @ts-expect-error the same type, holding no gives at runtime
				ticks: { show: empty },
			});
			remote("app.widened", {
				version: 1,
				params: {},
				hostAddress,
				state: shapes,
				// @ts-expect-error a widened list may hold any of its names
				ticks: { show: { gives: widened } },
			});
		}).not.toThrow();
		// Found by the review of round 3 (Astra, Opus S1): a union passed the check, as a tuple of the right length.
		const unions = { photo: str(), title: str() };
		const choose = (photo: boolean) => (photo ? "photo" : "title");
		const flip = choose(true) === "photo";
		const slot = { gives: [choose(true)] } as const;
		const tuples = { gives: flip ? (["photo"] as const) : (["title"] as const) };
		const alternatives = flip ? ({ gives: ["photo"] } as const) : ({ gives: ["title"] } as const);
		expect(() => {
			remote("app.slot", {
				version: 1,
				params: {},
				hostAddress,
				state: unions,
				// @ts-expect-error a slot that may be either name
				ticks: { show: slot },
			});
			remote("app.tuples", {
				version: 1,
				params: {},
				hostAddress,
				state: unions,
				// @ts-expect-error a union of tuples gives one or the other
				ticks: { show: tuples },
			});
			remote("app.alternatives", {
				version: 1,
				params: {},
				hostAddress,
				state: unions,
				// @ts-expect-error a union of declarations, the same
				ticks: { show: alternatives },
			});
		}).not.toThrow();
		// Found by the review of round 4 (Astra): a union whose alternatives overlap (one assignable to the other) and a
		// union of whole tick tables passed, the first as `IsUnion` answered `boolean`, the second checked table by table.
		type Tagged = { readonly label: MessageData<"test", "show"> };
		type Show = Tagged | (Tagged & { readonly gives: readonly ["photo"] });
		const definition = (flag: boolean): Show =>
			flag ? { label: tickLabel("show") } : { label: tickLabel("show"), gives: ["photo"] };
		const byFlag = (flag: boolean) =>
			flag ? ({ show: { gives: ["photo"] } } as const) : ({ show: { gives: ["title"] } } as const);
		type Tables = ReturnType<typeof byFlag>;
		type None = Record<never, never>;
		const refused = (() => {
			const overlapping = remote("app.overlapping", {
				version: 1,
				params: {},
				hostAddress,
				state: unions,
				// @ts-expect-error a union of declarations, one assignable to the other
				ticks: { show: definition(true) },
			});
			const tables = remote<"app.tables", None, 1, typeof unions, None, None, Tables>("app.tables", {
				version: 1,
				params: {},
				hostAddress,
				state: unions,
				// @ts-expect-error a union of tick tables, each giving another member
				ticks: byFlag(true),
			});
			return [overlapping, tables];
		})();
		// The checked input of a union of tables carries the guidance as each tick's `gives`, a type parameter of
		// `AmbiguousTicks`, so TypeScript prints the sentence in the error (review of round 5, Astra).
		type CheckedTables = NonNullable<
			Parameters<typeof remote<"app.tables", None, 1, typeof unions, None, None, Tables>>[1]["ticks"]
		>;
		expectTypeOf<CheckedTables>().toMatchTypeOf<AmbiguousTicks<GivesAsLiteral>>();
		expectTypeOf<AmbiguousTicks<"hint">[string]["gives"]>().toEqualTypeOf<"hint">();
		// What runs gives one alternative: no member for the first, `photo` alone for the second, where the types would
		// have demanded builders for `photo` and for `title`.
		expect(refused.map((declared) => [...currentVersion(declared).grantable])).toEqual([[], ["photo"]]);
		// Several names, each a slot of its own, stay accepted.
		const Both = remote("app.both", {
			version: 1,
			params: {},
			hostAddress,
			state: unions,
			ticks: { show: { gives: ["photo", "title"] } },
		});
		expectTypeOf<Implementation<typeof Both>["title"]>().toEqualTypeOf<() => Watchable<string>>();
		// At runtime they declare as written: what the types refuse is only what they cannot tell.
		expect([...currentVersion(declare("app.runtime", { show: empty })).grantable]).toEqual([]);
	});

	// D183 condition 4 (and the review of round 3, Astra): a generic wrapper keeps the literals with a `const` type
	// parameter and keeps the check by typing its input as `remote`'s checked one.
	it("let a generic wrapper pass ticks through a const type parameter typed as remote's checked input", () => {
		const shapes = { photo: str() };
		type None = Record<never, never>;
		type Checked<D extends TickDeclaration<"photo">> = NonNullable<
			Parameters<typeof remote<"app.wrapped", None, 1, typeof shapes, None, None, { show: D }>>[1]["ticks"]
		>;
		const wrapped = <const D extends TickDeclaration<"photo">>(ticks: Checked<D>) =>
			remote<"app.wrapped", None, 1, typeof shapes, None, None, { show: D }>("app.wrapped", {
				version: 1,
				params: {},
				hostAddress,
				state: shapes,
				ticks,
			});
		const Wrapped = wrapped({ show: { gives: ["photo"] } });
		expectTypeOf<Implementation<typeof Wrapped>["photo"]>().toEqualTypeOf<() => Watchable<string>>();
		const annotated: TickDeclaration<"photo"> = { gives: ["photo"] };
		// @ts-expect-error the wrapper refuses an optional gives, as `remote` does
		expect(() => wrapped({ show: annotated })).not.toThrow();
	});

	it("take a tick's label as a message of the plugin's catalog, its key checked against the catalog", () => {
		expectTypeOf(messages.message("tickExport")).toEqualTypeOf<MessageData<"canvas", "tickExport">>();
		// @ts-expect-error a key the catalog has not
		messages.message("tickImport");
		const labelledByText = () =>
			remote("canvas.text", {
				version: 1,
				params: {},
				hostAddress,
				// @ts-expect-error a label is a message, not its text
				ticks: { export: { label: "Export as image" } },
			});
		expect(labelledByText).toThrow("canvas.text.ticks.export.label: expected a message");
	});

	it("put the ticks and what they give in the fingerprint, not the labels nor the order of gives", () => {
		const declare = (ticks: unknown) =>
			untyped.remote("canvas.board", {
				version: 1,
				params: {},
				hostAddress,
				state: { history: arr(Change), shapes: arr(Note) },
				ticks,
			}) as { readonly fingerprint: string };
		const plain = declare({}).fingerprint;
		const given = declare({ read: { gives: ["history"] } }).fingerprint;
		const both = declare({ read: { gives: ["history", "shapes"] } }).fingerprint;
		const reordered = declare({ read: { gives: ["shapes", "history"] } }).fingerprint;
		const renamed = declare({ see: { gives: ["history"] } }).fingerprint;
		const own = declare({ read: { gives: ["history"] }, export: {} }).fingerprint;
		const labelled = declare({ read: { label: tickLabel("read"), gives: ["history"] } }).fingerprint;
		const parameterized = declare({ read: { label: { ...tickLabel("read"), params: [1] }, gives: ["history"] } });
		expect(new Set([plain, given, both, renamed, own]).size).toBe(5);
		expect([reordered, labelled, parameterized.fingerprint]).toEqual([both, given, given]);
	});

	it("refuse unknown names, a name given twice and cycles through ticks", () => {
		const declare = (ticks: unknown) => () =>
			untyped.remote("n", { version: 1, params: {}, hostAddress, methods: { add: method() }, ticks });
		expect(declare({ write: { gives: ["ad"] } })).toThrow('n.ticks.write.gives: "ad" is no member or tick');
		expect(declare({ write: { gives: ["add", "add"] } })).toThrow('n.ticks.write.gives: "add" is named twice');
		expect(declare({ write: { gives: ["write"] } })).toThrow("n.ticks.write.gives: a cycle of ticks (write → write)");
		expect(declare({ a: { gives: ["b"] }, b: { gives: ["a"] } })).toThrow(
			"n.ticks.b.gives: a cycle of ticks (a → b → a)",
		);
		expect(declare({ a: { gives: ["b"] }, b: { gives: ["c", "add"] }, c: { gives: ["a"] } })).toThrow(
			"a cycle of ticks (a → b → c → a)",
		);
		// A diamond is no cycle.
		expect(
			declare({ a: { gives: ["b", "c"] }, b: { gives: ["d"] }, c: { gives: ["d"] }, d: { gives: ["add"] } }),
		).not.toThrow();
		expect(() =>
			remote("n", {
				version: 1,
				params: {},
				hostAddress,
				methods: { add: method() },
				// @ts-expect-error a name that is no member or tick
				ticks: { write: { gives: ["ad"] } },
			}),
		).toThrow('"ad" is no member or tick');
	});

	it("refuse a name that is a member and a tick, and reserved names, at the type level and at declaration", () => {
		expect(() =>
			remote("n", {
				version: 1,
				params: {},
				hostAddress,
				// @ts-expect-error: `add` is a tick
				methods: { add: method() },
				// @ts-expect-error: `add` is a member
				ticks: { add: { gives: ["add"] } },
			}),
		).toThrow('n.ticks.add: "add" is a method member; a name is a member or a tick, never both');
		expect(() => untyped.remote("n", { version: 1, params: {}, hostAddress, ticks: { granted: {} } })).toThrow(
			'n.ticks.granted: "granted" is reserved',
		);
	});

	it("refuse ticks in a local contract", () => {
		expect(() => untyped.local("i", { version: 1, params: {}, members: {}, ticks: {} })).toThrow(
			'i: unknown key "ticks"',
		);
	});
});
