// The delta tracker's by-value placements.

import { isProxy } from "node:util/types";
import { describe, expect, it } from "vitest";
import { type JsonValue, track } from "../../../../src/delta/index.ts";
import { clone, expectAliasFree, replay } from "./tracker-test-support.ts";

describe("delta tracker by-value placements", () => {
	it("clones property, index, push, unshift, splice, fill, and copyWithin placements", () => {
		const tracker = track({
			property: null as { value: number } | null,
			values: [{ value: 0 }, { value: 1 }, { value: 2 }],
		});
		const external = { value: 5 };
		const change = tracker.beginChange();
		change.state.property = external;
		change.state.values[0] = external;
		change.state.values.push(external);
		change.state.values.unshift(external);
		change.state.values.splice(2, 0, external);
		external.value = 99;
		change.state.values.fill(change.state.values[0]!, 1, 3);
		change.state.values.copyWithin(3, 0, 2);
		const prepared = change.prepare();
		const candidate = clone(prepared.value);
		expect(candidate.property).toEqual({ value: 5 });
		expect(candidate.values.slice(0, 5)).toEqual([
			{ value: 5 },
			{ value: 5 },
			{ value: 5 },
			{ value: 5 },
			{ value: 5 },
		]);
		tracker.adopt(prepared);
	});

	it("rejects non-strict JSON placements before changing the draft", () => {
		const initial = {
			optional: "remove" as string | undefined,
			payload: null as JsonValue,
			number: 0,
			values: [1, 2] as JsonValue[],
		};
		const tracker = track(initial);
		const change = tracker.beginChange();
		const undefinedValue = undefined as unknown as JsonValue;

		expect(() => {
			change.state.values[0] = undefinedValue;
		}).toThrow(/strict JSON/);
		expect(() => change.state.values.push({ staged: true }, undefinedValue)).toThrow(/strict JSON/);
		expect(() => change.state.values.unshift(undefinedValue)).toThrow(/strict JSON/);
		expect(() => change.state.values.splice(1, 0, undefinedValue)).toThrow(/strict JSON/);
		expect(() => change.state.values.fill(undefinedValue)).toThrow(/strict JSON/);
		expect(() => {
			change.state.payload = { nested: undefined } as unknown as JsonValue;
		}).toThrow(/strict JSON/);
		expect(() => {
			change.state.payload = { nested: () => 1 } as unknown as JsonValue;
		}).toThrow(/strict JSON/);
		expect(() => {
			change.state.payload = { nested: Symbol("invalid") } as unknown as JsonValue;
		}).toThrow(/strict JSON/);
		expect(() => {
			change.state.payload = { nested: 1n } as unknown as JsonValue;
		}).toThrow(/strict JSON/);
		expect(() => {
			change.state.number = Number.NaN;
		}).toThrow(/strict JSON/);
		expect(() => {
			change.state.number = Number.POSITIVE_INFINITY;
		}).toThrow(/strict JSON/);
		expect(() => {
			change.state.payload = new Date() as unknown as JsonValue;
		}).toThrow(/plain objects/);

		const sparse: JsonValue[] = new Array<JsonValue>(1);
		expect(() => {
			change.state.payload = sparse;
		}).toThrow(/dense plain arrays/);
		const cyclic: { self?: unknown } = {};
		cyclic.self = cyclic;
		expect(() => {
			change.state.payload = cyclic as JsonValue;
		}).toThrow(/cycles/);
		let accessorReads = 0;
		const accessor = Object.defineProperty({}, "value", {
			enumerable: true,
			get() {
				accessorReads += 1;
				return 1;
			},
		});
		expect(() => {
			change.state.payload = accessor as JsonValue;
		}).toThrow(/data properties/);
		expect(accessorReads).toBe(0);

		expect(change.state).toEqual(initial);
		change.state.optional = undefined;
		const dictionary = Object.create(null) as Record<string, JsonValue>;
		dictionary.valid = true;
		change.state.payload = dictionary;
		change.state.values.push({ valid: true });
		const prepared = change.prepare();
		expect(prepared.value).toEqual({ payload: { valid: true }, number: 0, values: [1, 2, { valid: true }] });
		expect(Object.getPrototypeOf(prepared.value.payload)).toBeNull();
		expect(replay(initial, prepared.ops)).toEqual(prepared.value);
		tracker.adopt(prepared);
	});

	it("expands repeated source aliases into independent placements", () => {
		const tracker = track({
			left: null as { nested: { value: number } } | null,
			right: null as { nested: { value: number } } | null,
			rows: [] as { nested: { value: number } }[],
		});
		const shared = { nested: { value: 1 } };
		const change = tracker.beginChange();
		change.state.left = shared;
		change.state.right = shared;
		change.state.rows.push(shared, shared);
		change.state.left.nested.value = 9;
		change.state.rows[0]!.nested.value = 8;
		const prepared = change.prepare();
		expect(prepared.value).toEqual({
			left: { nested: { value: 9 } },
			right: { nested: { value: 1 } },
			rows: [{ nested: { value: 8 } }, { nested: { value: 1 } }],
		});
		expect(prepared.value.left).not.toBe(prepared.value.right);
		expect(prepared.value.rows[0]).not.toBe(prepared.value.rows[1]);
		expect(replay(tracker.value, prepared.ops)).toEqual(prepared.value);
		tracker.adopt(prepared);
	});

	it("deep-clones draft-sourced placements within and across revisions", () => {
		const tracker = track({
			a: { child: { value: 1 } },
			b: null as { child: { value: number } } | null,
			rows: [{ child: { value: 1 } }, { child: { value: 2 } }],
		});
		const first = tracker.beginChange();
		first.state.b = first.state.a;
		first.state.b.child.value = 3;
		first.state.rows[1] = first.state.rows[0]!;
		const firstPrepared = first.prepare();
		expect(firstPrepared.value.a.child.value).toBe(1);
		expect(firstPrepared.value.b?.child.value).toBe(3);
		expect(firstPrepared.value.a).not.toBe(firstPrepared.value.b);
		expect(firstPrepared.value.a.child).not.toBe(firstPrepared.value.b?.child);
		expect(firstPrepared.value.rows[0]).not.toBe(firstPrepared.value.rows[1]);
		expect(firstPrepared.value.rows[0]!.child).not.toBe(firstPrepared.value.rows[1]!.child);
		expectAliasFree(firstPrepared.value);
		tracker.adopt(firstPrepared);

		const base = clone(tracker.value);
		const second = tracker.beginChange();
		second.state.rows[1]!.child.value = 4;
		const secondPrepared = second.prepare();
		expect(secondPrepared.value.rows.map((row) => row.child.value)).toEqual([1, 4]);
		expect(replay(base, secondPrepared.ops)).toEqual(secondPrepared.value);
		expectAliasFree(secondPrepared.value);
		tracker.adopt(secondPrepared);
	});

	it("distinguishes raw committed references from draft references", () => {
		const tracker = track({
			source: { value: 1 },
			rawCopy: null as { value: number } | null,
			draftCopy: null as { value: number } | null,
		});
		const raw = tracker.value.source;
		const change = tracker.beginChange();
		change.state.source.value = 2;
		change.state.rawCopy = raw;
		change.state.draftCopy = change.state.source;
		const prepared = change.prepare();
		expect(prepared.value).toEqual({ source: { value: 2 }, rawCopy: { value: 1 }, draftCopy: { value: 2 } });
		tracker.adopt(prepared);
	});

	it("folds edits to introduced object and array subtrees into placement payloads", () => {
		const tracker = track({
			nested: null as { rows: { value: number }[] } | null,
			rows: [] as { values: number[] }[],
		});
		const change = tracker.beginChange();
		change.state.nested = { rows: [{ value: 1 }] };
		change.state.nested.rows[0]!.value = 2;
		change.state.nested.rows.push({ value: 3 });
		change.state.rows.push({ values: [1] });
		change.state.rows[0]!.values.push(2);
		const prepared = change.prepare();
		expect(prepared.ops).toEqual([
			["s", ["nested"], { rows: [{ value: 2 }, { value: 3 }] }],
			["p", ["rows"], 0, 0, [{ values: [1, 2] }]],
		]);
		expect(replay(tracker.value, prepared.ops)).toEqual(prepared.value);
		tracker.adopt(prepared);
	});

	it("folds pathological operation counts without payload-cost estimation", () => {
		const wide = Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [`field${index}`, 0])) as Record<
			string,
			number
		>;
		const wideTracker = track(wide);
		const wideBase = clone(wideTracker.value);
		const wideChange = wideTracker.beginChange();
		for (let index = 0; index < 5_000; index++) wideChange.state[`field${index}`] = 1;
		const widePrepared = wideChange.prepare();
		expect(widePrepared.ops).toHaveLength(1);
		expect(widePrepared.ops[0]?.[0]).toBe("r");
		expect(replay(wideBase, widePrepared.ops)).toEqual(widePrepared.value);
		wideTracker.adopt(widePrepared);

		const sparseTracker = track({ rows: Array.from({ length: 15_000 }, (_, value) => ({ value })) });
		const sparseBase = clone(sparseTracker.value);
		const sparseChange = sparseTracker.beginChange();
		for (let index = 0; index < 15_000; index += 3) sparseChange.state.rows[index]!.value = -index - 1;
		const sparsePrepared = sparseChange.prepare();
		expect(sparsePrepared.ops).toHaveLength(1);
		expect(sparsePrepared.ops[0]?.[0]).toBe("r");
		expect(replay(sparseBase, sparsePrepared.ops)).toEqual(sparsePrepared.value);
		sparseTracker.adopt(sparsePrepared);
	});

	it("shares immutable operation placements with the materialized candidate", () => {
		const tracker = track({ rows: [] as { value: number }[] });
		const change = tracker.beginChange();
		change.state.rows.push({ value: 1 });
		const prepared = change.prepare();
		const operations = prepared.ops;
		const pending: unknown[] = [...operations];
		while (pending.length > 0) {
			const value = pending.pop();
			if (value === null || typeof value !== "object") continue;
			expect(isProxy(value)).toBe(false);
			pending.push(...Object.values(value));
		}
		const splice = operations[0];
		if (splice?.[0] !== "p") throw new Error("expected splice");
		expect(splice[4][0]).toBe(prepared.value.rows[0]);
		tracker.adopt(prepared);
		expect(tracker.value).toBe(prepared.value);
	});
});
