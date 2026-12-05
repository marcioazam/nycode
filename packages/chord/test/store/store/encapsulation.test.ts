// The shape of a store instance (ADR-0038): the split of `ChordStore` into collaborators (`commit-step/`) adds no public,
// protected or enumerable member; the collaborators live in `#` fields, which no code outside the class can read.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { ChordStore } from "../../../src/store/store.ts";
import { memoryStore } from "./store-test-support.ts";

describe("a ChordStore instance", () => {
	it("has only its public collaborators as own properties", async () => {
		const store = await memoryStore();
		expect(Object.keys(store).sort()).toEqual(["caches", "claims", "reads"]);
		expect(Object.getOwnPropertyNames(store).sort()).toEqual(["caches", "claims", "reads"]);
		await store.close(context);
	});

	it("has the members the class had before it was split, and no other", () => {
		expect(Object.getOwnPropertyNames(ChordStore.prototype).sort()).toEqual(
			[
				"announceTable",
				"assertUsable",
				"attach",
				"batch",
				"close",
				"commit",
				"commitSeries",
				"constructor",
				"detach",
				"export",
				"ids",
				"inLine",
				"lastSeq",
				"maintain",
				"mintId",
				"nextId",
				"onCommitted",
				"outbox",
				"read",
				"readTransaction",
				"recordsOutbox",
				"replay",
				"setOutbox",
				"settled",
				"table",
				"tableVersion",
				"tables",
				"take",
			].sort(),
		);
	});
});
