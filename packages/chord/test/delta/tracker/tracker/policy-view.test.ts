// The delta tracker's policy view.

import { describe, expect, it } from "vitest";
import { decoder, encoder, track } from "../../../../src/delta/index.ts";
import { clone, replay, settle } from "./tracker-test-support.ts";

describe("delta tracker policy view", () => {
	it("supports native reads, descriptors, keys, iteration, map, and JSON", () => {
		const tracker = track({ values: [1, 2, 3], object: { a: 1 } as { a: number; b?: number } });
		const change = tracker.beginChange();
		change.state.values.splice(1, 1, 4, 5);
		change.state.object.b = 2;
		expect(Array.isArray(change.state.values)).toBe(true);
		expect(change.state.values.length).toBe(4);
		expect([...change.state.values]).toEqual([1, 4, 5, 3]);
		expect(change.state.values.map((value) => value * 2)).toEqual([2, 8, 10, 6]);
		expect(Object.keys(change.state.values)).toEqual(["0", "1", "2", "3"]);
		expect(Object.getOwnPropertyDescriptor(change.state.values, "2")?.value).toBe(5);
		expect(Object.keys(change.state.object)).toEqual(["a", "b"]);
		expect(JSON.parse(JSON.stringify(change.state))).toEqual({ values: [1, 4, 5, 3], object: { a: 1, b: 2 } });
		change.abort();
	});

	it("keeps document keys distinct from object proxy target fields", () => {
		const tracker = track({
			object: {
				context: 1,
				base: 2,
				parent: 3,
				dirty: 4,
				target: 5,
				proxy: 6,
			},
		});
		const change = tracker.beginChange();
		change.state.object.context = 7;
		change.state.object.proxy = 8;
		expect(Object.keys(change.state.object)).toEqual(["context", "base", "parent", "dirty", "target", "proxy"]);
		const prepared = change.prepare();
		expect(prepared.value.object).toEqual({ context: 7, base: 2, parent: 3, dirty: 4, target: 5, proxy: 8 });
		tracker.adopt(prepared);
	});

	it("keeps native coercion side effects and string operation forms", () => {
		const tracker = track({ text: "abcdefgh", values: [1, 2, 3], marker: 0 });
		const change = tracker.beginChange();
		change.state.text = `${change.state.text.slice(3)}xyz`;
		change.state.values.splice(
			{
				valueOf() {
					change.state.marker = 1;
					return 1;
				},
			} as unknown as number,
			1,
			4,
		);
		const prepared = change.prepare();
		expect(prepared.value).toEqual({ text: "defghxyz", values: [1, 4, 3], marker: 1 });
		expect(prepared.ops).toContainEqual(["t", ["text"], 3]);
		expect(prepared.ops).toContainEqual(["a", ["text"], "xyz"]);
		expect(replay(tracker.value, decoder().decode(encoder().encode(prepared.ops)))).toEqual(prepared.value);
		tracker.adopt(prepared);
	});

	it("emits deletion and supports root arrays", () => {
		const objectTracker = track({ keep: 1, remove: 2 } as { keep: number; remove?: number });
		settle(objectTracker, (draft) => {
			delete draft.remove;
		});
		expect(objectTracker.value).toEqual({ keep: 1 });

		const arrayTracker = track([1, 2, 3]);
		settle(arrayTracker, (draft) => {
			draft.reverse();
			draft.push(4);
		});
		expect(arrayTracker.value).toEqual([3, 2, 1, 4]);
	});

	it("preserves native object key order after delete and re-add", () => {
		const tracker = track({ first: 1, second: 2 } as { first?: number; second: number });
		const change = tracker.beginChange();
		delete change.state.first;
		change.state.first = 1;
		expect(Object.keys(change.state)).toEqual(["second", "first"]);
		const prepared = change.prepare();
		tracker.adopt(prepared);
		expect(Object.keys(tracker.value)).toEqual(["second", "first"]);
	});

	it("orders new integer-like object keys before strings for recipe-visible reads", () => {
		const tracker = track({ object: { label: "x" } as Record<string, string>, first: "" });
		const base = clone(tracker.value);
		const change = tracker.beginChange();
		change.state.object["2"] = "two";
		change.state.object["1"] = "one";
		expect(Object.keys(change.state.object)).toEqual(["1", "2", "label"]);
		change.state.first = Object.keys(change.state.object)[0]!;
		const prepared = change.prepare();
		expect(prepared.value.first).toBe("1");
		expect(Object.keys(prepared.value.object)).toEqual(["1", "2", "label"]);
		expect(replay(base, prepared.ops)).toEqual(prepared.value);
		tracker.adopt(prepared);
		expect(tracker.value.first).toBe("1");
		expect(Object.keys(tracker.value.object)).toEqual(["1", "2", "label"]);
	});

	it("normalizes deeply equal container assignments before direct candidate materialization", () => {
		const initial = { child: { a: 1, b: 2 }, count: 0 };
		const tracker = track(initial);
		const change = tracker.beginChange();
		change.state.child = { b: 2, a: 1 };
		change.state.count = 1;
		const prepared = change.prepare();
		const replayed = replay(initial, prepared.ops);
		expect(prepared.ops).toEqual([["s", ["count"], 1]]);
		expect(Object.keys(prepared.value.child)).toEqual(["a", "b"]);
		expect(Object.keys(replayed.child)).toEqual(["a", "b"]);
		expect(prepared.value).toEqual(replayed);
		tracker.adopt(prepared);
	});

	it("keeps native integer and string ordering across deletion and re-addition", () => {
		const tracker = track({
			object: { 1: "one", 2: "two", first: "a", second: "b" } as Record<string, string>,
		});
		const change = tracker.beginChange();
		delete change.state.object["2"];
		change.state.object["2"] = "two";
		delete change.state.object.first;
		change.state.object.first = "a";
		change.state.object["3"] = "three";
		change.state.object["0"] = "zero";
		expect(Object.keys(change.state.object)).toEqual(["0", "1", "2", "3", "second", "first"]);
		const prepared = change.prepare();
		expect(Object.keys(prepared.value.object)).toEqual(["0", "1", "2", "3", "second", "first"]);
		tracker.adopt(prepared);
		expect(Object.keys(tracker.value.object)).toEqual(["0", "1", "2", "3", "second", "first"]);
	});

	it("orders integer-like keys on null-prototype objects", () => {
		const object = Object.create(null) as Record<string, string>;
		object.label = "x";
		const tracker = track({ object });
		const base = clone(tracker.value);
		const change = tracker.beginChange();
		change.state.object["2"] = "two";
		change.state.object["1"] = "one";
		expect(Object.keys(change.state.object)).toEqual(["1", "2", "label"]);
		const prepared = change.prepare();
		expect(Object.getPrototypeOf(prepared.value.object)).toBeNull();
		expect(Object.keys(prepared.value.object)).toEqual(["1", "2", "label"]);
		expect(replay(base, prepared.ops)).toEqual(prepared.value);
		tracker.adopt(prepared);
		expect(Object.getPrototypeOf(tracker.value.object)).toBeNull();
		expect(Object.keys(tracker.value.object)).toEqual(["1", "2", "label"]);
	});

	it("forwards borrowed mutators to ordinary generic array receivers", () => {
		const tracker = track({ values: [1, 2, 3] });
		const change = tracker.beginChange();
		const receiver = [3, 1, 2];
		const push = change.state.values.push;
		const splice = change.state.values.splice;
		const sort = change.state.values.sort;
		const fill = change.state.values.fill;
		const copyWithin = change.state.values.copyWithin;
		expect(Reflect.apply(push, receiver, [4])).toBe(4);
		expect(Reflect.apply(splice, receiver, [1, 1, 5])).toEqual([1]);
		expect(Reflect.apply(sort, receiver, [(left: number, right: number) => left - right])).toBe(receiver);
		expect(Reflect.apply(fill, receiver, [7, 1, 2])).toBe(receiver);
		expect(Reflect.apply(copyWithin, receiver, [2, 0, 1])).toBe(receiver);
		expect(receiver).toEqual([2, 7, 2, 5]);
		expect(change.state.values).toEqual([1, 2, 3]);
		change.abort();
	});

	it("matches native structural coercion ordering for splice, fill, and copyWithin", () => {
		const compare = (mutateNative: (values: number[]) => void, mutateDraft: (values: number[]) => void): void => {
			const native = [1, 2, 3];
			mutateNative(native);
			const tracker = track({ values: [1, 2, 3] });
			settle(tracker, (draft) => mutateDraft(draft.values));
			expect(tracker.value.values).toEqual(native);
		};
		compare(
			(values) => {
				values.splice(
					{
						valueOf() {
							values.push(4);
							return 1;
						},
					} as unknown as number,
					1,
					9,
				);
			},
			(values) => {
				values.splice(
					{
						valueOf() {
							values.push(4);
							return 1;
						},
					} as unknown as number,
					1,
					9,
				);
			},
		);
		compare(
			(values) => {
				values.fill(7, {
					valueOf() {
						values.push(4);
						return 1;
					},
				} as unknown as number);
			},
			(values) => {
				values.fill(7, {
					valueOf() {
						values.push(4);
						return 1;
					},
				} as unknown as number);
			},
		);
		compare(
			(values) => {
				values.copyWithin(
					{
						valueOf() {
							values.push(4);
							return 1;
						},
					} as unknown as number,
					0,
					2,
				);
			},
			(values) => {
				values.copyWithin(
					{
						valueOf() {
							values.push(4);
							return 1;
						},
					} as unknown as number,
					0,
					2,
				);
			},
		);
	});

	it("does not report inherited methods as own array properties", () => {
		const tracker = track({ values: [1] });
		const change = tracker.beginChange();
		expect(Object.getOwnPropertyDescriptor(change.state.values, "map")).toBeUndefined();
		change.abort();
	});

	it("keeps repeated identical writes instead of reverting their pending override", () => {
		const tracker = track({ value: 0, values: [0] as Array<number | null> });
		settle(tracker, (draft) => {
			draft.value = 1;
			draft.value = 1;
			draft.values[0] = null;
			draft.values[0] = null;
			draft.values.push(2);
			draft.values[1] = null;
			draft.values[1] = null;
		});
		expect(tracker.value).toEqual({ value: 1, values: [null, null] });
	});

	it("rejects array index gaps without mutation while allowing replacement and append", () => {
		const tracker = track({ values: [1, 2] });
		const change = tracker.beginChange();
		expect(() => {
			change.state.values[3] = 4;
		}).toThrow(/holes/);
		expect(change.state.values).toEqual([1, 2]);
		expect(tracker.value.values).toEqual([1, 2]);

		change.state.values[1] = 9;
		change.state.values[2] = 3;
		const prepared = change.prepare();
		expect(prepared.value.values).toEqual([1, 9, 3]);
		expect(replay(tracker.value, prepared.ops)).toEqual(prepared.value);
		tracker.adopt(prepared);
		expect(tracker.value.values).toEqual([1, 9, 3]);
	});

	it("supports optional deletion, explicit null length growth, shrinking, and default sort", () => {
		const tracker = track({ optional: "remove" as string | undefined, values: [3, 1, 2] as Array<number | null> });
		settle(tracker, (draft) => {
			draft.optional = undefined;
			draft.values.length = 5;
			expect(draft.values).toEqual([3, 1, 2, null, null]);
			draft.values.length = 4;
			draft.values.sort();
			expect(() => delete draft.values[0]).toThrow(/holes/);
		});
		expect(tracker.value).toEqual({ values: [1, 2, 3, null] });
	});

	it("enumerates wide objects without duplicate keys", () => {
		const tracker = track({ values: {} as Record<string, number> });
		const change = tracker.beginChange();
		for (let index = 0; index < 20_000; index++) change.state.values[`field${index}`] = index;
		const keys = Object.keys(change.state.values);
		expect(keys).toHaveLength(20_000);
		expect(keys[0]).toBe("field0");
		expect(keys.at(-1)).toBe("field19999");
		change.abort();
	});

	it("does not dirty read-only traversals", () => {
		const tracker = track({ nested: { rows: [{ value: 1 }] } });
		const change = tracker.beginChange();
		expect(change.state.nested.rows[0]!.value).toBe(1);
		const prepared = change.prepare();
		expect(prepared.ops).toEqual([]);
		tracker.adopt(prepared);
	});

	it("uses one proxy identity per accessed container", () => {
		const tracker = track({ nested: { value: 1 }, rows: [{ value: 2 }] });
		const change = tracker.beginChange();
		expect(change.state.nested).toBe(change.state.nested);
		expect(change.state.rows).toBe(change.state.rows);
		expect(change.state.rows[0]).toBe(change.state.rows[0]);
		change.abort();
	});
});
