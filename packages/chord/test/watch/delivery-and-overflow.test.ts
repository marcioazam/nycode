// Watch delivery, a slow listener, and overflow.

import { afterEach, describe, expect, it, vi } from "vitest";
import { type Context, createContextKey, withAbortSignal, withContextValue } from "../../src/context/index.ts";
import { applyImmutable, type Op, track } from "../../src/delta/index.ts";
import { MAX_PENDING_OPS } from "../../src/delta/pending.ts";
import type { JsonValue } from "../../src/json.ts";
import {
	advanceDistinct,
	collectingWatch,
	context,
	deferred,
	flush,
	frame,
	onValue,
	recordedWatch,
} from "./watch-test-support.ts";

describe("Watch delivery", () => {
	it("keeps the acquisition value until start, then delivers the frames since in one call", async () => {
		const { watch } = recordedWatch<JsonValue>({ n: 0, text: "" });
		watch.advance(frame({ n: 1, text: "" }, [["s", ["n"], 1]]), context);
		watch.advance(
			frame({ n: 2, text: "a" }, [
				["s", ["n"], 2],
				["a", ["text"], "a"],
			]),
			context,
		);
		watch.advance(frame({ n: 2, text: "ab" }, [["a", ["text"], "b"]]), context);
		await flush();
		expect(watch.value).toEqual({ n: 0, text: "" });

		const frames: Array<{ value: JsonValue; ops: readonly Op[] }> = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				frames.push({ value, ops });
			}),
		);
		expect(frames).toEqual([]);
		await flush();
		expect(frames).toEqual([
			{
				value: { n: 2, text: "ab" },
				ops: [
					["s", ["n"], 2],
					["a", ["text"], "ab"],
				],
			},
		]);
		expect(watch.value).toEqual({ n: 2, text: "ab" });
	});

	it("passes a frame's ops on by identity to a listener that keeps up", async () => {
		const { watch } = recordedWatch<JsonValue>(0);
		const delivered: Array<readonly Op[]> = [];
		watch.start(
			onValue(async ({ ops }) => {
				delivered.push(ops);
			}),
		);
		const first: readonly Op[] = [["r", 1]];
		const second: readonly Op[] = [["r", 2]];
		watch.advance(frame(1, first), context);
		await flush();
		watch.advance(frame(2, second), context);
		await flush();
		expect(delivered).toHaveLength(2);
		expect(delivered[0]).toBe(first);
		expect(delivered[1]).toBe(second);
	});

	it("never invokes the listener inline", async () => {
		const { watch, frames } = collectingWatch<JsonValue>(0);
		watch.advance(frame(1, [["r", 1]]), context);
		expect(frames).toEqual([]);
		await flush();
		expect(frames).toEqual([{ value: 1, ops: [["r", 1]] }]);
	});

	it("awaits each callback and folds frames advanced while one is in flight into the next call", async () => {
		const { watch } = recordedWatch<JsonValue>({ text: "" });
		const gate = deferred();
		const calls: string[] = [];
		const frames: Array<{ value: JsonValue; ops: readonly Op[] }> = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				calls.push(`start ${JSON.stringify(value)}`);
				frames.push({ value, ops });
				if (frames.length === 1) await gate.promise;
				calls.push(`end ${JSON.stringify(value)}`);
			}),
		);
		watch.advance(frame({ text: "a" }, [["a", ["text"], "a"]]), context);
		await flush();
		watch.advance(frame({ text: "ab" }, [["a", ["text"], "b"]]), context);
		watch.advance(frame({ text: "abc" }, [["a", ["text"], "c"]]), context);
		await flush();
		expect(calls).toEqual(['start {"text":"a"}']);
		gate.resolve();
		await flush();
		expect(calls).toEqual(['start {"text":"a"}', 'end {"text":"a"}', 'start {"text":"abc"}', 'end {"text":"abc"}']);
		expect(frames[1]).toEqual({ value: { text: "abc" }, ops: [["a", ["text"], "bc"]] });
	});

	it("delivers the newest frame's context, without its abort signal", async () => {
		const { watch } = recordedWatch<JsonValue>(0);
		const key = createContextKey<string>("frame");
		const controller = new AbortController();
		const delivered: Context[] = [];
		watch.start(async (_change, deliveryContext) => {
			delivered.push(deliveryContext);
		});
		watch.advance(frame(1, [["r", 1]]), withContextValue(key, "first", context));
		watch.advance(frame(2, [["r", 2]]), withContextValue(key, "second", withAbortSignal(controller.signal, context)));
		await flush();
		expect(delivered).toHaveLength(1);
		expect(delivered[0]?.value(key)).toBe("second");
		expect(delivered[0]?.abortSignal).toBeUndefined();
	});
});

describe("Watch with a slow listener", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("gets one call per batch whose ops turn the previous delivered value into the newest", async () => {
		vi.useFakeTimers();
		type Doc = { entries: Array<{ text: string; status: string }>; tokens: number };
		const tracker = track<Doc>({ entries: [], tokens: 0 });
		const { watch } = recordedWatch<Doc>(tracker.value);
		const commit = (edit: (draft: Doc) => void): void => {
			const change = tracker.beginChange();
			edit(change.state as Doc);
			const prepared = change.prepare();
			tracker.adopt(prepared);
			watch.advance(frame(tracker.value, prepared.ops), context);
		};
		let replica: Doc = tracker.value;
		const calls: Array<{ commits: number; ops: number }> = [];
		let commits = 0;
		watch.start(
			onValue(async ({ value, ops }) => {
				replica = applyImmutable(replica, ops);
				expect(replica).toEqual(value);
				calls.push({ commits, ops: ops.length });
				// A listener taking a second per call, as a slow client would.
				await new Promise((resolve) => setTimeout(resolve, 1000));
			}),
		);
		// Ten seconds of a streamed reply at 60 tokens per second, a new entry every second.
		for (let tick = 0; tick < 600; tick++) {
			if (tick % 60 === 0) commit((draft) => void draft.entries.push({ text: "", status: "streaming" }));
			commit((draft) => {
				draft.entries.at(-1)!.text += "tok ";
				draft.tokens++;
			});
			commits++;
			await vi.advanceTimersByTimeAsync(1000 / 60);
		}
		await vi.advanceTimersByTimeAsync(2000);
		expect(replica).toEqual(tracker.value);
		// One call per second, each carrying at most one op per path written since the previous one.
		expect(calls.length).toBeGreaterThanOrEqual(10);
		expect(calls.length).toBeLessThanOrEqual(12);
		for (const call of calls) expect(call.ops).toBeLessThanOrEqual(5);
		await watch.stop();
	});
});

describe("Watch overflow", () => {
	it(`keeps ${MAX_PENDING_OPS} pending ops after folding and replaces the root past them`, async () => {
		const exact = collectingWatch<JsonValue>({ k: [] });
		advanceDistinct(exact.watch, MAX_PENDING_OPS);
		await flush();
		expect(exact.frames).toHaveLength(1);
		expect(exact.frames[0]?.ops).toHaveLength(MAX_PENDING_OPS);

		const over = collectingWatch<JsonValue>({ k: [] });
		const newest = advanceDistinct(over.watch, MAX_PENDING_OPS + 1);
		await flush();
		expect(over.frames).toEqual([{ value: newest, ops: [["r", newest]] }]);
	});

	it("never folds the in-flight call into an overflow", async () => {
		const { watch } = recordedWatch<JsonValue>({ k: [] });
		const gate = deferred();
		const frames: Array<{ value: JsonValue; ops: readonly Op[] }> = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				frames.push({ value, ops });
				if (frames.length === 1) await gate.promise;
			}),
		);
		watch.advance(frame({ k: [], first: true }, [["s", ["first"], true]]), context);
		await flush();
		const newest = advanceDistinct(watch, MAX_PENDING_OPS + 1);
		gate.resolve();
		await flush();
		expect(frames).toEqual([
			{ value: { k: [], first: true }, ops: [["s", ["first"], true]] },
			{ value: newest, ops: [["r", newest]] },
		]);
	});

	it("starts folding again after an overflow was delivered", async () => {
		const { watch, frames } = collectingWatch<JsonValue>({ k: [] });
		advanceDistinct(watch, MAX_PENDING_OPS + 1);
		await flush();
		watch.advance(frame({ n: 1 }, [["r", { n: 1 }]]), context);
		watch.advance(frame({ n: 2 }, [["s", ["n"], 2]]), context);
		await flush();
		expect(frames.at(-1)).toEqual({
			value: { n: 2 },
			ops: [
				["r", { n: 1 }],
				["s", ["n"], 2],
			],
		});
	});
});
