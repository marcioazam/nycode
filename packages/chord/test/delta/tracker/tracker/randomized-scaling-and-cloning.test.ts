// The delta tracker under randomized transactions, its emission scaling, and security of storage-style cloning.

import { isProxy } from "node:util/types";
import { describe, expect, it } from "vitest";
import { type Draft, type JsonValue, track } from "../../../../src/delta/index.ts";
import { clone, expectAliasFree, replay, settle } from "./tracker-test-support.ts";

describe("delta tracker randomized transactions", () => {
	type Document = {
		values: { id: number; score: number }[];
		text: string;
		meta: { revision: number; label?: string };
	};
	const random =
		(seed: number): (() => number) =>
		() => {
			seed = (seed + 0x6d2b79f5) | 0;
			let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
			return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
		};
	const mutate = (document: Document | Draft<Document>, choice: number, value: number): void => {
		const item = (): { id: number; score: number } => ({ id: value, score: value % 7 });
		switch (choice) {
			case 0:
				document.text += `-${value}`;
				break;
			case 1:
				document.values.push(item());
				break;
			case 2:
				document.values.unshift(item());
				break;
			case 3:
				if (document.values.length > 0) document.values.shift();
				break;
			case 4:
				if (document.values.length > 0) document.values.pop();
				break;
			case 5: {
				const index = document.values.length === 0 ? 0 : value % (document.values.length + 1);
				document.values.splice(index, document.values.length === 0 ? 0 : value % 2, item());
				break;
			}
			case 6:
				document.values.reverse();
				break;
			case 7:
				document.values.sort((left, right) => left.id - right.id);
				break;
			case 8:
				if (document.values.length > 0) document.values[value % document.values.length]!.score = value;
				break;
			case 9:
				document.meta.revision++;
				document.meta.label = `r-${value}`;
				break;
			default:
				delete document.meta.label;
		}
	};

	it("matches policy, detached replay, and adopted state after multi-operation transactions", () => {
		for (let seed = 1; seed <= 40; seed++) {
			const rng = random(seed);
			const initial: Document = {
				values: Array.from({ length: 4 }, (_, id) => ({ id, score: 0 })),
				text: "start",
				meta: { revision: 0 },
			};
			const tracker = track(initial);
			const expected = clone(initial);
			for (let transaction = 0; transaction < 25; transaction++) {
				const baseRoot = tracker.value;
				const base = clone(baseRoot);
				const change = tracker.beginChange();
				for (let operation = 0; operation < 5; operation++) {
					const choice = Math.floor(rng() * 11);
					const value = seed * 10_000 + transaction * 10 + operation;
					mutate(expected, choice, value);
					mutate(change.state, choice, value);
				}
				const prepared = change.prepare();
				const policy = clone(prepared.value);
				expect(isProxy(prepared.value)).toBe(false);
				expect(baseRoot, `prepare changed base seed ${seed} transaction ${transaction}`).toEqual(base);
				expect(policy, `policy seed ${seed} transaction ${transaction}`).toEqual(expected);
				expect(replay(base, prepared.ops), `replay seed ${seed} transaction ${transaction}`).toEqual(policy);
				tracker.adopt(prepared);
				expect(baseRoot, `adopt changed base seed ${seed} transaction ${transaction}`).toEqual(base);
				expect(tracker.value, `adopt seed ${seed} transaction ${transaction}`).toBe(prepared.value);
				expect(tracker.value, `adopt seed ${seed} transaction ${transaction}`).toEqual(policy);
				expectAliasFree(tracker.value);
			}
		}
	});
});

describe("delta tracker object emission scaling", () => {
	it("orders many reverse-depth object edits through the bounded fallback", () => {
		type DeepNode = { value: number; next?: DeepNode };
		let initial: DeepNode = { value: 0 };
		for (let depth = 0; depth < 512; depth++) initial = { value: 0, next: initial };
		const tracker = track(initial);
		const change = tracker.beginChange();
		const nodes: Array<Draft<DeepNode>> = [];
		let node: Draft<DeepNode> | undefined = change.state;
		while (node !== undefined) {
			nodes.push(node);
			node = node.next;
		}
		for (let index = nodes.length - 1; index >= 0; index--) nodes[index]!.value = index + 1;
		const prepared = change.prepare();
		expect(prepared.ops).toHaveLength(nodes.length);
		expect(replay(initial, prepared.ops)).toEqual(prepared.value);
		tracker.adopt(prepared);
		expectAliasFree(tracker.value);
	});
});

describe("delta tracker security and storage-style cloning", () => {
	it("defines own properties without invoking inherited setters", () => {
		const tracker = track({} as Record<string, JsonValue>);
		Object.defineProperty(Object.prototype, "trap", {
			set() {
				throw new Error("inherited setter ran");
			},
			configurable: true,
		});
		try {
			settle(tracker, (draft) => {
				draft.trap = 1;
			});
			expect(tracker.value).toEqual({ trap: 1 });
		} finally {
			delete (Object.prototype as Record<string, unknown>).trap;
		}
	});

	it("handles reserved own keys without prototype pollution", () => {
		const initial = JSON.parse('{"safe":{"__proto__":{"value":1}}}') as {
			safe: { __proto__: { value: number } };
		};
		const tracker = track(initial);
		const change = tracker.beginChange();
		change.state.safe.__proto__.value = 2;
		const prepared = change.prepare();
		expect(prepared.value.safe.__proto__.value).toBe(2);
		expect(replay(tracker.value, prepared.ops)).toEqual(prepared.value);
		tracker.adopt(prepared);
		expect(({} as Record<string, unknown>).value).toBeUndefined();
	});

	it("supports a MemoryStorage-style recursive clone of Prepared.value", () => {
		const storageClone = <T>(value: T): T => {
			if (value === null || typeof value !== "object") return value;
			if (Array.isArray(value)) return value.map(storageClone) as T;
			const output: Record<string, unknown> = {};
			for (const key of Object.keys(value))
				Object.defineProperty(output, key, {
					value: storageClone((value as Record<string, unknown>)[key]),
					writable: true,
					enumerable: true,
					configurable: true,
				});
			return output as T;
		};
		const tracker = track({ rows: [{ value: 1 }] });
		const change = tracker.beginChange();
		change.state.rows[0]!.value = 2;
		change.state.rows.push({ value: 3 });
		const prepared = change.prepare();
		expect(storageClone(prepared.value)).toEqual({ rows: [{ value: 2 }, { value: 3 }] });
		tracker.adopt(prepared);
	});
});
