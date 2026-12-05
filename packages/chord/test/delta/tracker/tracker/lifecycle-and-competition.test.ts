// The delta tracker's transactional overlay lifecycle and competing changes.

import { isProxy } from "node:util/types";
import { describe, expect, it } from "vitest";
import { track } from "../../../../src/delta/index.ts";
import { clone } from "./tracker-test-support.ts";

describe("delta tracker transactional overlay lifecycle", () => {
	it("materializes an immutable next revision and adopts it by pointer swap", () => {
		const initial = { count: 1, nested: { text: "a" }, values: [1] };
		const tracker = track(initial);
		expect(tracker.value).toBe(initial);
		const change = tracker.beginChange();
		change.state.count = 2;
		change.state.nested.text += "b";
		change.state.values.push(2);
		expect(initial).toEqual({ count: 1, nested: { text: "a" }, values: [1] });
		const prepared = change.prepare();
		const next = prepared.value;
		expect(prepared.baseRevision).toBe(0);
		expect(prepared.base).toBe(initial);
		expect(next).not.toBe(initial);
		expect(isProxy(next)).toBe(false);
		expect(next).toEqual({ count: 2, nested: { text: "ab" }, values: [1, 2] });
		expect(prepared.ops).toEqual([
			["s", ["count"], 2],
			["a", ["nested", "text"], "b"],
			["p", ["values"], 1, 0, [2]],
		]);
		expect(tracker.value).toBe(initial);
		tracker.adopt(prepared);
		expect(initial).toEqual({ count: 1, nested: { text: "a" }, values: [1] });
		expect(tracker.value).toBe(next);
		expect(prepared.value).toBe(next);
		expect(prepared.base).toBe(initial);
		expect(() => change.state.count).toThrow(TypeError);
	});

	it("keeps a transaction live across await and seals it only at prepare", async () => {
		const tracker = track({ left: 0, nested: { right: 0 } });
		const change = tracker.beginChange();
		change.state.left = 1;
		await Promise.resolve();
		change.state.nested.right = 2;
		const prepared = change.prepare();
		expect(prepared.value).toEqual({ left: 1, nested: { right: 2 } });
		expect(() => {
			change.state.left = 3;
		}).toThrow(/settled/);
		tracker.adopt(prepared);
	});

	it("allows Promise resolution to inspect a settled draft without reporting a false failure", async () => {
		const initial = JSON.parse('{"then":"document-value","value":1}') as { then: string; value: number };
		const tracker = track(initial);
		const change = tracker.beginChange();
		const draft = change.state;
		expect(draft.then).toBe("document-value");
		draft.value = 2;
		const prepared = change.prepare();

		const resolved = await Promise.resolve(draft);
		expect(resolved).toBe(draft);
		expect(resolved.then).toBeUndefined();
		expect(() => resolved.value).toThrow(/settled/);

		tracker.adopt(prepared);
		expect(tracker.value.then).toBe("document-value");
		expect(tracker.value.value).toBe(2);

		const largeTracker = track({ rows: Array.from({ length: 4_100 }, (_, value) => ({ value })) });
		const largeChange = largeTracker.beginChange();
		const largeDraft = largeChange.state;
		for (const row of largeDraft.rows) expect(row.value).toBeGreaterThanOrEqual(0);
		largeDraft.rows[0]!.value = -1;
		const largePrepared = largeChange.prepare();
		expect(await Promise.resolve(largeDraft)).toBe(largeDraft);
		expect(() => largeDraft.rows).toThrow(/settled/);
		largeTracker.adopt(largePrepared);
	});

	it("aborts idempotently and revokes held descendants", () => {
		const tracker = track({ child: { value: 1 } });
		const change = tracker.beginChange();
		const child = change.state.child;
		child.value = 2;
		change.abort();
		change.abort();
		expect(tracker.value.child.value).toBe(1);
		expect(() => child.value).toThrow(TypeError);
		expect(() => change.prepare()).toThrow(/settled/);
	});

	it("allows competing contexts and invalidates loser views", () => {
		const tracker = track({ value: 0 });
		const first = tracker.beginChange();
		const second = tracker.beginChange();
		first.state.value = 1;
		second.state.value = 2;
		const firstPrepared = first.prepare();
		const secondPrepared = second.prepare();
		const held = secondPrepared.value;
		tracker.adopt(firstPrepared);
		expect(tracker.value.value).toBe(1);
		expect(held.value).toBe(2);
		expect(() => tracker.adopt(secondPrepared)).toThrow(/stale/);
		expect(() => tracker.adopt(firstPrepared)).toThrow(/already been used/);
	});

	it("invalidates competing open overlays without changing their base revision", () => {
		const initial = { rows: [{ value: 0 }, { value: 1 }] };
		const tracker = track(initial);
		const staleChange = tracker.beginChange();
		const held = staleChange.state.rows[1]!;
		held.value = 2;

		const winner = tracker.beginChange();
		winner.state.rows[0]!.value = 3;
		const prepared = winner.prepare();
		tracker.adopt(prepared);

		expect(initial).toEqual({ rows: [{ value: 0 }, { value: 1 }] });
		expect(tracker.value).toEqual({ rows: [{ value: 3 }, { value: 1 }] });
		expect(() => held.value).toThrow(/settled/);
		expect(() => staleChange.prepare()).toThrow(/settled/);
		staleChange.abort();
	});

	it("adopts object edits as ordinary fast-layout immutable revisions", () => {
		const initial = { first: 1, second: 2 } as { first: number; second?: number; third?: number };
		const tracker = track(initial);
		const change = tracker.beginChange();
		change.state.first = 3;
		delete change.state.second;
		change.state.third = 4;
		const prepared = change.prepare();
		tracker.adopt(prepared);
		expect(tracker.value).not.toBe(initial);
		expect(initial).toEqual({ first: 1, second: 2 });
		expect(tracker.value).toEqual({ first: 3, third: 4 });
		expect(Object.getOwnPropertyDescriptor(tracker.value, "third")).toEqual({
			value: 4,
			writable: true,
			enumerable: true,
			configurable: true,
		});
	});

	it("supports adopt-then-publish ordering and retained publication reads", () => {
		const tracker = track({ value: 0, nested: { count: 0 } });
		const change = tracker.beginChange();
		change.state.value = 1;
		change.state.nested.count = 1;
		const prepared = change.prepare();
		const operations = prepared.ops;
		tracker.adopt(prepared);
		// Matches services/state.ts: adopt first, then inspect ops and publish prepared.value.
		expect(prepared.ops).toBe(operations);
		const published = prepared.ops.length === 0 ? undefined : prepared.value;
		expect(operations).toHaveLength(2);
		expect(published).toBeDefined();
		expect(published).toBe(tracker.value);
		expect(clone(published!)).toEqual({ value: 1, nested: { count: 1 } });

		const next = tracker.beginChange();
		next.state.value = 2;
		const nextPrepared = next.prepare();
		tracker.adopt(nextPrepared);
		// Retained immutable publications remain at their original revision.
		expect(published).not.toBe(tracker.value);
		expect(prepared.value).toEqual({ value: 1, nested: { count: 1 } });
		expect(tracker.value).toEqual({ value: 2, nested: { count: 1 } });
	});

	it("keeps replacement base/value structurally compatible and readable after adoption", () => {
		const original = { value: 0 };
		const replacement = { value: 1 };
		const tracker = track(original);
		const prepared = tracker.prepareReplace(replacement);
		expect(prepared.base).toBe(original);
		expect(prepared.value).toBe(replacement);
		tracker.adopt(prepared);
		expect(prepared.base).toBe(original);
		expect(prepared.value).toBe(replacement);
		expect(prepared.value).toBe(tracker.value);
	});

	it("keeps aborted and stale materialized candidates readable", () => {
		const tracker = track({ value: 0 });
		const abortedChange = tracker.beginChange();
		abortedChange.state.value = 1;
		const aborted = abortedChange.prepare();
		const abortedView = aborted.value;
		aborted.abort();
		expect(abortedView.value).toBe(1);
		expect(aborted.value.value).toBe(1);

		const loserChange = tracker.beginChange();
		loserChange.state.value = 2;
		const loser = loserChange.prepare();
		const loserView = loser.value;
		const winner = tracker.prepareReplace({ value: 3 });
		tracker.adopt(winner);
		expect(loserView.value).toBe(2);
		expect(loser.value.value).toBe(2);
	});

	it("lets a settled Change abort its prepared result without retaining its context", () => {
		const tracker = track({ value: 0, nested: { value: 1 } });
		const change = tracker.beginChange();
		change.state.value = 1;
		const prepared = change.prepare();
		const operations = prepared.ops;
		change.abort();
		change.abort();
		expect(prepared.ops).toBe(operations);
		expect(prepared.value).toEqual({ value: 1, nested: { value: 1 } });
		expect(() => tracker.adopt(prepared)).toThrow(/aborted/);
	});

	it("rejects foreign and aborted prepared values", () => {
		const first = track({ value: 0 });
		const second = track({ value: 0 });
		const prepared = first.prepareReplace({ value: 1 });
		expect(() => second.adopt(prepared)).toThrow(/different tracker/);
		prepared.abort();
		prepared.abort();
		expect(() => first.adopt(prepared)).toThrow(/aborted/);
	});

	it("reads deleted own properties as absent", () => {
		Object.defineProperty(Object.prototype, "trackerInherited", {
			value: 7,
			writable: true,
			configurable: true,
		});
		try {
			const tracker = track({ value: 1 } as { value?: number; trackerInherited?: number });
			const change = tracker.beginChange();
			delete change.state.value;
			change.state.trackerInherited = 1;
			delete change.state.trackerInherited;
			expect(change.state.value).toBeUndefined();
			expect(change.state.trackerInherited).toBeUndefined();
			const prepared = change.prepare();
			expect(prepared.value.value).toBeUndefined();
			// Plain committed values expose inherited properties through ordinary
			// JavaScript reads; strict-JSON membership remains own-properties only.
			expect(prepared.value.trackerInherited).toBe(7);
			tracker.adopt(prepared);
			expect(Object.keys(tracker.value)).toEqual([]);
		} finally {
			delete (Object.prototype as Record<string, unknown>).trackerInherited;
		}
	});

	it("detaches old handles for deeply equal object and array assignments before normalizing", () => {
		const initial = {
			object: { nested: { value: 1 } },
			array: [{ value: 1 }],
			rows: [{ value: 1 }],
		};
		const tracker = track(initial);
		const change = tracker.beginChange();
		const oldObject = change.state.object;
		const oldArray = change.state.array;
		const oldRow = change.state.rows[0]!;
		change.state.object = { nested: { value: 1 } };
		change.state.array = [{ value: 1 }];
		change.state.rows[0] = { value: 1 };
		expect(change.state.object).not.toBe(oldObject);
		expect(change.state.array).not.toBe(oldArray);
		expect(change.state.rows[0]).not.toBe(oldRow);
		oldObject.nested.value = 9;
		oldArray[0]!.value = 9;
		oldRow.value = 9;
		expect(change.state).toEqual({
			object: { nested: { value: 1 } },
			array: [{ value: 1 }],
			rows: [{ value: 1 }],
		});
		const prepared = change.prepare();
		expect(prepared.ops).toEqual([]);
		tracker.adopt(prepared);
		expect(tracker.value).toBe(initial);
		expect(tracker.value.object).toBe(initial.object);
		expect(tracker.value.array).toBe(initial.array);
		expect(tracker.value.rows[0]).toBe(initial.rows[0]);
	});

	it("normalizes a deeply equal replacement without changing committed identity", () => {
		const initial = { nested: { value: 1 }, rows: [1, 2, 3] };
		const tracker = track(initial);
		const prepared = tracker.prepareReplace({ nested: { value: 1 }, rows: [1, 2, 3] });
		expect(prepared.ops).toEqual([]);
		tracker.adopt(prepared);
		expect(tracker.value).toBe(initial);
	});

	it("takes O(1) immutable ownership for replacement and its operation payload", () => {
		const tracker = track({ value: 0, rows: [] as { value: number }[] });
		const replacement = { value: 1, rows: [{ value: 2 }] };
		const prepared = tracker.prepareReplace(replacement);
		expect(prepared.base).toBe(tracker.value);
		expect(prepared.value).toBe(replacement);
		const operations = prepared.ops;
		expect(operations).toEqual([["r", replacement]]);
		expect((operations[0] as readonly ["r", typeof replacement])[1]).toBe(replacement);
		tracker.adopt(prepared);
		expect(tracker.value).toBe(replacement);
	});
});

/** Runs `body` with `WeakRef` construction counted; returns the count. */
function countWeakRefs(body: () => void): number {
	const original = globalThis.WeakRef;
	let created = 0;
	globalThis.WeakRef = class<T extends WeakKey> extends original<T> {
		constructor(target: T) {
			super(target);
			created += 1;
		}
	};
	try {
		body();
	} finally {
		globalThis.WeakRef = original;
	}
	return created;
}

describe("delta tracker competing changes", () => {
	it("tracks one change at a time without a WeakRef", () => {
		const tracker = track({ value: 0, child: { rows: [0] } });
		const created = countWeakRefs(() => {
			for (let index = 1; index <= 100; index++) {
				const change = tracker.beginChange();
				change.state.value = index;
				change.state.child.rows.push(index);
				change.state.child = { rows: [index] };
				tracker.adopt(change.prepare());
				tracker.beginChange().abort();
				const aborted = tracker.beginChange();
				aborted.state.value = -1;
				aborted.prepare().abort();
				tracker.adopt(tracker.prepareReplace({ value: index, child: { rows: [index] } }));
			}
		});
		expect(created).toBe(0);
		expect(tracker.value).toEqual({ value: 100, child: { rows: [100] } });
		expect(tracker.revision).toBe(200);
	});

	it("makes the older of two open drafts stale when the newer is adopted", () => {
		const tracker = track({ value: 0, child: { value: 0 } });
		const older = tracker.beginChange();
		const held = older.state.child;
		held.value = 1;
		const newer = tracker.beginChange();
		newer.state.value = 2;
		tracker.adopt(newer.prepare());
		expect(tracker.value).toEqual({ value: 2, child: { value: 0 } });
		expect(() => held.value).toThrow(/settled/);
		expect(() => older.state).toThrow(/settled/);
		expect(() => older.prepare()).toThrow(/settled/);
		older.abort();
	});

	it("makes the newer of two open drafts stale when the older is adopted", () => {
		const tracker = track({ value: 0, child: { value: 0 } });
		const older = tracker.beginChange();
		older.state.value = 1;
		const newer = tracker.beginChange();
		const held = newer.state.child;
		held.value = 2;
		tracker.adopt(older.prepare());
		expect(tracker.value).toEqual({ value: 1, child: { value: 0 } });
		expect(() => held.value).toThrow(/settled/);
		expect(() => newer.prepare()).toThrow(/settled/);
		// The tracker moved on: the next change is tracked as the only one again.
		const next = tracker.beginChange();
		next.state.value = 3;
		tracker.adopt(next.prepare());
		expect(tracker.value).toEqual({ value: 3, child: { value: 0 } });
	});

	it("makes every other of three drafts stale, open or prepared, whichever is adopted", () => {
		for (const winner of [0, 1, 2]) {
			const tracker = track({ value: 0, rows: [{ value: 0 }] });
			const changes = [tracker.beginChange(), tracker.beginChange(), tracker.beginChange()];
			const held = changes.map((change) => change.state.rows[0]!);
			held.forEach((row, index) => {
				row.value = index + 1;
			});
			const prepared = changes[(winner + 1) % 3]!.prepare();
			tracker.adopt(changes[winner]!.prepare());
			expect(tracker.value).toEqual({ value: 0, rows: [{ value: winner + 1 }] });
			expect(() => tracker.adopt(prepared)).toThrow(/stale/);
			const open = changes[(winner + 2) % 3]!;
			expect(() => held[(winner + 2) % 3]!.value).toThrow(/settled/);
			expect(() => open.prepare()).toThrow(/settled/);
			expect(prepared.value).toEqual({ value: 0, rows: [{ value: ((winner + 1) % 3) + 1 }] });
		}
	});

	it("keeps an abandoned draft a competitor of the next change, through one WeakRef", () => {
		const tracker = track({ value: 0, child: { value: 0 } });
		let abandonedChild: { value: number } | undefined;
		let abandoned: ReturnType<typeof tracker.beginChange> | undefined;
		const created = countWeakRefs(() => {
			abandoned = tracker.beginChange();
			abandonedChild = abandoned.state.child;
			abandonedChild.value = 1;
			const next = tracker.beginChange();
			next.state.value = 2;
			tracker.adopt(next.prepare());
			const after = tracker.beginChange();
			after.state.value = 3;
			tracker.adopt(after.prepare());
		});
		expect(created).toBe(1);
		expect(tracker.value).toEqual({ value: 3, child: { value: 0 } });
		expect(() => abandonedChild!.value).toThrow(/settled/);
		expect(() => abandoned!.prepare()).toThrow(/settled/);
	});
});
