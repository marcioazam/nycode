// Admission decisions: deny then allow, the watch table, what a denial removes.

import { InMemoryTelemetryContext, NOOP_TELEMETRY_CONTEXT, NOOP_TELEMETRY_METRICS } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context, withTelemetry } from "../../../../src/context/index.ts";
import type { VersionData } from "../../../../src/contracts/internal.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { type Allowed, Decision } from "../../../../src/host/admission/admission.ts";
import { ChordHost } from "../../../../src/host/host.ts";
import type { Self } from "../../../../src/host/index.ts";
import { Source } from "../../../../src/state/internal.ts";
import { failLive, Server, type TestPrincipal } from "../../../support/hosts.ts";
import { statesOf } from "../../../support/links.ts";
import { changesOf, delivered, rejection, settledHeap, valuesOf } from "../../../support/observation.ts";
import {
	Access,
	Doc,
	objects,
	Panel,
	reading,
	role,
	served,
	told,
	versionOf,
	versionWith,
} from "./admission-test-support.ts";

describe("deny, then allow", () => {
	it("a direct hold shows failed { denied } with the reason, then binds the variant the value selects", async () => {
		const built: string[] = [];
		const { h, errors, set } = await served({ built });
		const doc = h.hold(Doc, { id: "a" }, context);
		const states = statesOf(await doc.state.watch(context));
		await delivered();
		expect(doc.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "denied", error: { code: "forbidden", message: "no access" } },
			retryAt: undefined,
		});
		// The factory has not run: nothing is built for a caller who is denied.
		expect(built).toEqual([]);
		await set("read");
		await delivered();
		expect([doc.state.value.kind, role(doc), doc.text.value]).toEqual(["live", "reader", "t"]);
		expect(built).toEqual(["a:read"]);
		expect(states).toEqual(["failed: no access", "loading", "live"]);
		expect(errors).toEqual([]);
		await h.close(context);
	});

	it("a getter rejects at once with the denial, and resolves once allowed", async () => {
		const { h, set } = await served({ built: [] });
		expect(told(await rejection(h.get(Doc, { id: "a" }, context)))).toEqual({
			code: "forbidden",
			message: "no access",
		});
		await set("write");
		const doc = await h.get(Doc, { id: "a" }, context);
		expect(role(doc)).toBe("writer");
		await h.close(context);
	});

	it("a dependent's self.get shows the denial, stays parked and heals when access returns", async () => {
		const { h, errors, set } = await served({ built: [] });
		const panel = h.hold(Panel, { id: "a" }, context);
		await delivered();
		// Denied, not broken: the dependency's `forbidden` is no authority refusal that never heals.
		expect(panel.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "denied", error: { code: "forbidden", message: "no access" } },
		});
		await set("read");
		await delivered();
		expect([panel.state.value.kind, panel.shout.value]).toEqual(["live", "T"]);
		expect(errors).toEqual([]);
		await h.close(context);
	});
});

describe("the watch table (2.2)", () => {
	it("an equal value changes nothing: no rebuild, the running call completes", async () => {
		const built: string[] = [];
		const gate = Promise.withResolvers<void>();
		const { h, set } = await served({ built, gate: gate.promise }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const states = statesOf(await doc.state.watch(context));
		const writing = doc.write ? doc.write("x", context) : undefined;
		// Another person's mode changes the source's value, not this caller's decision.
		await set("read", "guest");
		await set("write");
		await delivered();
		gate.resolve();
		expect(await writing).toBe("write:x");
		expect(built).toEqual(["a:write"]);
		expect(states).toEqual([]);
		await h.close(context);
	});

	it("another allowed value seals the attempt: its calls reject unavailable, its holders see loading, then the new grant", async () => {
		const built: string[] = [];
		const { h, errors, set } = await served({ built, gate: new Promise<void>(() => {}) }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const states = statesOf(await doc.state.watch(context));
		const frames = changesOf(await doc.text.watch(context));
		const writing = rejection(doc.write ? doc.write("x", context) : Promise.resolve());
		await set("read");
		// In the flush of the change: sealed, and loading with the last value readable.
		expect(doc.state.value.kind).toBe("loading");
		expect(doc.text.value).toBe("t");
		expect(told(await writing)).toEqual({ code: "unavailable", message: "test.doc(a): its admission changed" });
		await delivered();
		expect([doc.state.value.kind, role(doc)]).toEqual(["live", "reader"]);
		expect(built).toEqual(["a:write", "a:read"]);
		expect(states).toEqual(["loading", "live"]);
		// The same text on the new instance: no frame.
		expect(valuesOf(frames)).toEqual([]);
		expect(errors).toEqual([]);
		await h.close(context);
	});

	it("a denial seals the attempt: its calls reject forbidden/revoked, its holders see failed { denied } at once", async () => {
		const built: string[] = [];
		const { h, set } = await served({ built, gate: new Promise<void>(() => {}) }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const states = statesOf(await doc.state.watch(context));
		const writing = rejection(doc.write ? doc.write("x", context) : Promise.resolve());
		await set("none");
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(told(await writing)).toEqual({
			code: "forbidden",
			reason: "revoked",
			message: "test.doc(a): no access",
		});
		await delivered();
		// No `loading` in between: the denial is shown in the flush that made it.
		expect(states).toEqual(["failed: no access"]);
		expect(built).toEqual(["a:write"]);
		await h.close(context);
	});

	it("a decision that throws when read is a failed source: sealed, calls unavailable, holders failed { waiting }", async () => {
		const built: string[] = [];
		const { h, set } = await served({ built, gate: new Promise<void>(() => {}) }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const writing = rejection(doc.write ? doc.write("x", context) : Promise.resolve());
		await set("throw");
		expect(((await writing) as ChordError).code).toBe("unavailable");
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect((doc.state.value as { cause: { error: Error } }).cause.error.message).toContain("the rule threw");
		// Not denied: the last value stays readable while it waits.
		expect(doc.text.value).toBe("t");
		await set("write");
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		expect(built).toEqual(["a:write", "a:write"]);
		await h.close(context);
	});

	it("a source that fails live seals its readers, which park on it and rebuild when it is back", async () => {
		const built: string[] = [];
		const selves: Self<TestPrincipal>[] = [];
		const { h, set } = await served({ built }, { mode: "read", access: { selves } });
		const doc = await h.get(Doc, { id: "a" }, context);
		failLive(objects, selves[0]!, new ChordError({ code: "unavailable", message: "the store broke" }));
		expect(doc.state.value).toMatchObject({ kind: "loading" });
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect((doc.state.value as { cause: { error: Error } }).cause.error.message).toBe(
			"waiting for test.access: the store broke",
		);
		// The failed store is retried by its own getter; its modes are its object's documents.
		const access = h.hold(Access, {}, context);
		access.retry();
		await delivered();
		await set("read");
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		expect(built).toEqual(["a:read", "a:read"]);
		access.release();
		await h.close(context);
	});

	it("a call that crossed a seal runs on the next attempt under its value", async () => {
		const { h, set } = await served({ built: [] }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const writer = { write: doc.write! };
		await set("read");
		// Made while the new attempt admits (the reference is loading): it waits at the gate, never `not_ready`, and
		// meets the reader the new value selects, not the writer it was sent to.
		expect(told(await rejection(writer.write("y", context)))).toEqual({
			code: "forbidden",
			message: 'test.doc(a) has not granted "write"',
		});
		await set("write");
		expect(await writer.write("z", context)).toBe("write:z");
		await h.close(context);
	});
});

describe("what a denial removes", () => {
	it("references hold no value, a watch gets one failed call and keeps what it delivered, a derive over a member fails until the next allow", async () => {
		const { h, set } = await served({ built: [] }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const panel = await h.get(Panel, { id: "a" }, context);
		const watch = await doc.text.watch(context);
		const frames = changesOf(watch);
		const shouts = changesOf(await panel.shout.watch(context));
		await set("none");
		await delivered();
		expect(told(await rejection((async () => doc.text.value)()))).toEqual({
			code: "forbidden",
			message: "no access",
		});
		expect(role(doc)).toBe(undefined);
		expect(valuesOf(frames)).toEqual([{ failed: "no access" }]);
		// Data already delivered to application code is not retracted.
		expect(watch.value).toBe("t");
		// The dependent stays live (R18); its derive over the member fails as a member.
		expect(panel.state.value.kind).toBe("live");
		expect(valuesOf(shouts)).toEqual([{ failed: "no access" }]);
		expect(told(await rejection((async () => panel.shout.value)()))).toEqual({
			code: "forbidden",
			message: "no access",
		});
		await set("read");
		await delivered();
		expect(valuesOf(frames)).toEqual([{ failed: "no access" }, "t"]);
		expect(valuesOf(shouts)).toEqual([{ failed: "no access" }, "T"]);
		await h.close(context);
	});

	it("shows the denial before the sealed attempt's teardown finished", async () => {
		const natives: string[] = [];
		const closing = Promise.withResolvers<void>();
		const code = { built: [], opened: Promise.resolve(), natives, closing: closing.promise };
		const { h, set } = await served(code, { mode: "read" });
		const doc = await h.get(Doc, { id: "a" }, context);
		await set("none");
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		await delivered();
		expect(natives).toEqual(["open"]);
		// Allowed again while the old native still closes: the factory waits for that teardown, the admission did not.
		await set("read");
		await delivered();
		expect(doc.state.value.kind).toBe("loading");
		closing.resolve();
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		expect(natives).toEqual(["open", "close", "open"]);
		await h.close(context);
	});
});

describe("the order of a read", () => {
	/** A decision over `version`, read with an allow of `value` under `under`. */
	function reader(version: VersionData, host = readerHost()) {
		const read = decisionReader(version, host);
		return (value: unknown, under: Context = context) => read({ kind: "allow", value }, under);
	}

	/** A decision over `version`, read with the decision object `decided` under `under`. */
	function decisionReader(version: VersionData, host = readerHost()) {
		const source = new (class extends Source {
			next: unknown;
			get value(): never {
				return this.next as never;
			}
			deliver() {}
		})(host.batch);
		const caller = { principal: host.principal, incarnation: host.incarnation };
		const decision = new Decision({ host, label: "doc", dependent: undefined, caller, version, moved() {} });
		decision.declare(() => source, context);
		return (decided: unknown, under: Context = context) => {
			source.next = decided;
			return decision.now(under) as Allowed;
		};
	}

	function readerHost() {
		return new ChordHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
	}

	// The owner's rule (2026-11-26, 03:12 UTC): values handed to Chord are immutable by convention.
	it("the same decision object read again is the same verdict and counts no walk (1,000 reads)", async () => {
		const read = decisionReader(versionOf(["a", "b"]));
		const decided = { kind: "allow", value: { level: 1, tags: ["x"], granted: ["b", "a"] } };
		const first = read(decided);
		const telemetry = new InMemoryTelemetryContext();
		const walks = () => telemetry.getMetrics().filter(({ name }) => name === "chord.data.walks").length;
		await telemetry.startSpan({ name: "reads" }, (span) => {
			const under = withTelemetry(span, context);
			let same = 0;
			for (let index = 0; index < 1_000; index++) if (read(decided, under) === first) same++;
			expect([same, walks()]).toEqual([1_000, 0]);
			// An equal value of another object walks once: the counter is the one a read would add to.
			read({ kind: "allow", value: { level: 1, tags: ["x"], granted: ["a", "b"] } }, under);
			expect(walks()).toBe(1);
		});
	});

	// Found by the review of the pass (first reviewer, 2026-11-26): the first allow of a version made the version's
	// index of its grants (115 KB at 4,096 flags) though no decision listed a name; the same for ticks (D149).
	it("a version whose decisions grant no name keeps no index of its ticks (heap guard, 4,096 ticks)", async () => {
		const host = readerHost();
		const versions = Array.from({ length: 48 }, (_, at) => {
			const ticks = Array.from({ length: 4_096 }, (_, index) => `v${at}f${index}`);
			return { ticks, read: reader(versionOf(ticks), host) };
		});
		const before = await settledHeap();
		for (const { read } of versions) {
			read({});
			read({ n: 1, granted: [] });
		}
		const each = ((await settledHeap()) - before) / versions.length;
		expect(versions.every(({ read }) => read({ n: 1 }).granted.size === 0)).toBe(true);
		// Measured: 191 B per version on the base, 115,379 B with the index made at the first allow (116,690 B here),
		// under 1.5 KB now.
		expect(each).toBeLessThan(8 * 1024);
	});

	// Found by the review of the pass (first reviewer, 2026-11-26): a reused scratch list kept the size of the widest
	// value a decision ever read (2,735 B per decision); a decision keeps only what its last read needs.
	it("a short-lived wide value leaves no storage per decision once a small value replaces it (heap guard)", async () => {
		const host = readerHost();
		const reads = Array.from({ length: 6_000 }, () => reader(versionOf([]), host));
		const small = { n: 1 };
		const wide = Object.fromEntries(Array.from({ length: 128 }, (_, n) => [`f${n}`, n]));
		for (const read of reads) {
			read(small);
			read(small);
		}
		const before = await settledHeap();
		for (const read of reads) {
			read(wide);
			read(small);
			read(small);
		}
		const each = ((await settledHeap()) - before) / reads.length;
		expect(reads[400]!(small).value).toMatchObject({ n: 1 });
		// Measured: under 1 B on the base, 2,735 B with the scratch list, under 3 B now.
		expect(each).toBeLessThan(512);
	});

	it("equal reads stay one verdict and changes rebuild, from 30 to 33 names", () => {
		for (const n of [30, 31, 32, 33]) {
			const names = Array.from({ length: n }, (_, index) => `f${String(index).padStart(3, "0")}`);
			const read = reader(versionOf(names));
			const raw = { granted: names.slice(), v: { a: [{ b: 1 }] } };
			const first = read(raw);
			expect([...first.granted]).toEqual(names);
			expect(read({ ...raw, granted: [...names].reverse().concat(names[0]!) })).toBe(first);
			const minus = names.slice(1).concat(names[1]!);
			const next = read({ ...raw, granted: minus });
			expect(next).not.toBe(first);
			expect([...next.granted]).toEqual(names.slice(1));
			expect(read({ ...raw, granted: [...minus].reverse() })).toBe(next);
			const changed = read({ ...raw, granted: minus, v: { c: [1] } });
			expect(read({ ...raw, granted: minus, v: { c: [1] } })).toBe(changed);
		}
	});

	it("grants the base's sorted names without duplicates, in any order and repeated, at 3 to 65 names", () => {
		let seed = 11;
		const next = () => {
			seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
			return seed / 2_147_483_648;
		};
		for (const size of [3, 31, 32, 33, 59, 60, 61, 65]) {
			const grants = Array.from({ length: size }, (_, index) => `n${String(index).padStart(2, "0")}`);
			const read = reader(versionOf(grants));
			for (let round = 0; round < 20; round++) {
				const listed = grants.filter(() => next() < 0.6);
				for (let extra = 0; extra < 3 && listed.length > 0; extra++) {
					listed.push(listed[Math.floor(next() * listed.length)]!);
				}
				listed.sort(() => next() - 0.5);
				const verdict = read({ granted: listed });
				expect([size, round, [...verdict.granted]]).toEqual([size, round, [...new Set(listed)].sort()]);
				// The same names in another order, repeated once more: the same decision.
				expect(read({ granted: [...listed].reverse().concat(listed.slice(0, 1)) })).toBe(verdict);
			}
		}
	});

	// Found by the review of the pass (second reviewer, 2026-11-26): the last decision is taken after the walk is counted.
	it("a read made while the walk is counted leaves the outer read's verdict kept", () => {
		const read = reader(versionOf(["a", "b"]));
		read({ p: 1, granted: ["a"] });
		let once = true;
		const metrics = {
			...NOOP_TELEMETRY_METRICS,
			counter: (name: string) => ({
				add: () => {
					if (name !== "chord.data.walks" || !once) return;
					once = false;
					read({ p: 2, granted: ["b"] });
				},
			}),
		};
		const outer = read(
			{ p: 1, granted: ["a"] },
			withTelemetry({ ...NOOP_TELEMETRY_CONTEXT, metrics } as never, context),
		);
		expect(read({ p: 1, granted: ["a"] })).toBe(outer);
	});

	it("grants the closure of the listed ticks and the members it gives, one set per closure (D149, D153 Q8)", () => {
		const version = versionWith({
			draw: { gives: ["add"] },
			export: {},
			moderate: { gives: ["clear", "export", "draw"] },
		});
		const read = reader(version);
		const moderating = read({ granted: ["moderate"] });
		expect([...moderating.granted]).toEqual(["draw", "export", "moderate", "add", "clear"]);
		// The ticks a listed one gives change nothing: the same decision.
		expect(read({ granted: ["draw", "moderate", "export"] })).toBe(moderating);
		const drawing = read({ granted: ["draw"] });
		expect([...drawing.granted]).toEqual(["draw", "add"]);
		// Another decision of the same closure shares the set.
		expect(reader(version)({ granted: ["export", "moderate"] }).granted).toBe(moderating.granted);
		expect(read({ granted: ["export", "draw"] }).granted).toEqual(new Set(["draw", "export", "add"]));
	});

	it("compares closures by their names above 60 ticks", () => {
		const ticks = Object.fromEntries(
			Array.from({ length: 64 }, (_, index) => [`t${String(index).padStart(2, "0")}`, {}]),
		);
		const version = versionWith({
			...ticks,
			all: { gives: Object.keys(ticks) },
			some: { gives: ["t00", "t63", "add"] },
		});
		const read = reader(version);
		const some = read({ granted: ["some"] });
		expect([...some.granted]).toEqual(["some", "t00", "t63", "add"]);
		expect(read({ granted: ["t63", "some", "t00"] })).toBe(some);
		const all = read({ granted: ["all"] });
		expect(all.granted.size).toBe(65);
		expect(read({ granted: [...Object.keys(ticks), "all"] })).toBe(all);
		expect(read({})).not.toBe(all);
		expect(read({}).granted.size).toBe(0);
	});

	// Found by the review of round 2 (Fable S1, main session): above 60 ticks every read, an equal one too, expanded and
	// sorted every listed tick's closure; it compares the listed names first now, as main compared them.
	it("above 60 ticks reads an equal listing without expanding it; another listing of the same closure is that decision", () => {
		const ticks = Object.fromEntries(
			Array.from({ length: 99 }, (_, index) => [`t${String(index).padStart(2, "0")}`, {}]),
		);
		const version = versionWith({ ...ticks, admin: { gives: Object.keys(ticks) } });
		const admin = version.ticks.find(({ name }) => name === "admin")!;
		let expanded = 0;
		const { closure } = admin;
		Object.defineProperty(admin, "closure", {
			get: () => {
				expanded++;
				return closure;
			},
		});
		const read = reader(version);
		const first = read({ granted: ["admin"], role: 1 });
		expect([first.granted.size, expanded]).toEqual([100, 1]);
		for (let run = 0; run < 10; run++) expect(read({ granted: ["admin", "admin"], role: 1 })).toBe(first);
		expect(expanded).toBe(1);
		// Another listing expands once, and its closure is the same: the same decision.
		expect(read({ granted: ["t00", "admin"], role: 1 })).toBe(first);
		expect(expanded).toBe(2);
		expect(read({ granted: ["admin", "t00"], role: 1 })).toBe(first);
		expect(expanded).toBe(2);
		expect(read({ granted: ["t00"], role: 1 }).granted).toEqual(new Set(["t00"]));
		expect(read({ granted: ["admin"], role: 2 })).not.toBe(first);
	});

	// Found by the review of round 3 (Astra): the same listing with other admission data expanded its closure again.
	it("above 60 ticks keeps an unchanged listing's granted set when only the admission's data changes", () => {
		const ticks = Object.fromEntries(
			Array.from({ length: 99 }, (_, index) => [`t${String(index).padStart(2, "0")}`, {}]),
		);
		const version = versionWith({ ...ticks, admin: { gives: Object.keys(ticks) } });
		const admin = version.ticks.find(({ name }) => name === "admin")!;
		let expanded = 0;
		const { closure } = admin;
		Object.defineProperty(admin, "closure", {
			get: () => {
				expanded++;
				return closure;
			},
		});
		const read = reader(version);
		const first = read(Object.freeze({ granted: Object.freeze(["admin"]), role: 0 }));
		for (let role = 1; role < 6; role++) {
			const next = read(Object.freeze({ granted: Object.freeze(["admin", "admin"]), role }));
			expect([next === first, next.granted === first.granted, next.value]).toMatchObject([false, true, { role }]);
		}
		expect([expanded, first.value]).toMatchObject([1, { role: 0 }]);
		// The same for another listing of the same closure with other data: expanded once, the set kept.
		expect(read({ granted: ["t00", "admin"], role: 9 }).granted).toBe(first.granted);
		expect(expanded).toBe(2);
	});

	it("the admitted value has the rest copy's own keys in their order and its prototype", () => {
		const read = reader(versionOf(["a"]));
		const value = Object.assign(
			Object.create(null),
			JSON.parse('{"v":"data","__proto__":{},"granted":["a"],"3":"i","tail":1}'),
		);
		const admitted = read(value).value as object;
		expect(Reflect.ownKeys(admitted)).toEqual(["3", "v", "__proto__", "tail", "granted"]);
		expect([Object.getPrototypeOf(admitted), Object.hasOwn(admitted, "__proto__")]).toEqual([Object.prototype, true]);
	});

	/**
	 * A contract of `n` ticks whose reads are counted (ERNDL-1412: these cases were timing ratios that failed under
	 * the gates' load): `touched` counts the ticks read out of the version's lists, `expanded` the closures read.
	 */
	function countedFlags(n: number) {
		const codes = Array.from({ length: n }, (_, index) => `f${String(index).padStart(4, "0")}`);
		const version = versionOf(codes);
		const counts = { touched: 0, expanded: 0 };
		for (const tick of version.ticks) {
			const { closure } = tick;
			Object.defineProperty(tick, "closure", {
				get: () => {
					counts.expanded++;
					return closure;
				},
			});
		}
		const counted = <T>(list: readonly T[]): readonly T[] =>
			new Proxy(list, {
				get: (target, key, receiver) => {
					if (typeof key === "string" && /^\d+$/.test(key)) counts.touched++;
					return Reflect.get(target, key, receiver);
				},
			});
		Object.defineProperty(version, "ticks", { value: counted(version.ticks) });
		Object.defineProperty(version, "tickNames", { value: counted(version.tickNames) });
		return { codes, counts, read: reader(version) };
	}

	it("a changed role granting the first of 4,096 flags walks the listed names, not every flag", () => {
		const { codes, counts, read } = countedFlags(4096);
		const granted = codes.slice(0, 1);
		read({ granted, role: 1 });
		counts.touched = 0;
		for (let role = 0; role < 100; role++) {
			expect((read({ granted, role }).value as { role: number }).role).toBe(role);
		}
		expect(counts).toEqual({ touched: 0, expanded: 1 });
	});

	it("30, 31 and 32 kept names of 2,048 flags compare without expanding again", () => {
		for (const listed of [30, 31, 32]) {
			const { codes, counts, read } = countedFlags(2048);
			const granted = codes.slice(0, listed);
			const first = read({ granted, role: 0 });
			const expanded = counts.expanded;
			counts.touched = 0;
			for (let run = 0; run < 100; run++) expect(read({ granted: [...granted], role: 0 })).toBe(first);
			expect([listed, counts.touched, counts.expanded]).toEqual([listed, 0, expanded]);
		}
	});
});

describe("a decision's settle (hot-path pass: no async frames where nothing waits)", () => {
	it("answers in the turns it took as an async function throughout, without keys to load or live queries", async () => {
		const { decision, source } = reading();
		source.next = { kind: "allow", value: { granted: ["a"] } };
		let turns = 0;
		let answered = -1;
		void decision.settle({ blockedBy: () => {} }, context).then(() => {
			answered = turns;
		});
		for (let turn = 0; turn < 8; turn++) {
			await null;
			turns++;
		}
		// Measured on 1cbc0e094 (settle, pinKeys and openReaders all async functions).
		expect(answered).toBe(2);
	});
});
