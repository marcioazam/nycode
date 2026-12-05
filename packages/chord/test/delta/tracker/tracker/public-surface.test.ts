// The objects `track()` hands out expose their interface and nothing else: the overlay's bookkeeping lives in `#` fields and in module scope.

import { describe, expect, it } from "vitest";
import { track } from "../../../../src/delta/index.ts";

const members = (target: object): string[] => Reflect.ownKeys(target).map(String).sort();

describe("delta tracker public surface", () => {
	it("gives a tracker no own property and only its interface methods", () => {
		const tracker = track({ count: 0 });
		expect(members(tracker)).toEqual([]);
		expect(members(Object.getPrototypeOf(tracker))).toEqual([
			"adopt",
			"beginChange",
			"constructor",
			"prepareReplace",
			"revision",
			"value",
		]);
	});

	it("gives a change no own property and only its interface members", () => {
		const change = track({ count: 0 }).beginChange();
		expect(members(change)).toEqual([]);
		expect(members(Object.getPrototypeOf(change))).toEqual(["abort", "constructor", "prepare", "state"]);
	});

	it("gives a prepared change its three data properties and its interface members", () => {
		const change = track({ count: 0 }).beginChange();
		change.state.count = 1;
		const prepared = change.prepare();
		expect(members(prepared)).toEqual(["base", "ops", "value"]);
		expect(members(Object.getPrototypeOf(prepared))).toEqual(["abort", "baseRevision", "constructor"]);
	});
});
