// Ordered sources over a changing input (ERNDL-1399) and their memory; split from `ordered-source.test.ts` for the
// 800-line limit.

import { describe, expect, it, vi } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import type { FollowAttach, FollowAttachment, FollowObserver } from "../../../../src/host/index.ts";
import { type OrderedOwner, OrderedSource } from "../../../../src/host/ordered/ordered-source.ts";
import type { JsonValue } from "../../../../src/json.ts";
import { Batch, WritableSource } from "../../../../src/state/internal.ts";
import { chordMetrics } from "../../../../src/telemetry.ts";
import { expectCollected, fakeTimers, flushed, metered } from "../../../support/observation.ts";
import { fixed, idsOf, Runtime, rowsOf } from "../../fixtures/worlds/ordered.ts";
import { listener, quietOwner } from "./ordered-source-fixtures.ts";

/**
 * A source over a writable input, each input's rows a runtime of `byInput` (its attaches and detaches recorded in
 * `log`), with its own batch, metrics and reports.
 */
async function sourceOverInput(byInput: Record<string, Runtime>) {
	const { context: counting, counts } = await metered();
	const batch = new Batch(() => {}, undefined);
	const reports: unknown[] = [];
	const log: string[] = [];
	const input = new WritableSource<unknown>("", { context, assertUsable: () => {} }, batch);
	const attach = async (words: unknown, observer: FollowObserver<unknown>, ctx: Context) => {
		log.push(`attach ${words}`);
		const attached = await byInput[words as string]!.attach(observer, ctx);
		return (
			attached && {
				value: attached.value,
				detach: () => {
					log.push(`detach ${words}`);
					attached.detach();
				},
			}
		);
	};
	const owner: OrderedOwner = {
		label: "app.source",
		context,
		metrics: chordMetrics(counting.telemetry.metrics),
		batch,
		report: (error) => void reports.push(error),
	};
	const source = new OrderedSource({ kind: "over", over: input, attach }, owner);
	const set = (words: string) => input.set(words);
	return { source, batch, reports, counts, log, input, set };
}

describe("over a changing input (ERNDL-1399)", () => {
	fakeTimers();

	it("lets go of the attachment, tells its windows they start again, and attaches the new input after the detach", async () => {
		const byInput = { "": new Runtime(rowsOf("abc")), x: new Runtime(rowsOf("xyz")) };
		const s = await sourceOverInput(byInput);
		const one = listener(s.batch);
		s.source.open(one);
		await flushed();
		const key = s.source.inputKey;
		s.set("x");
		expect(one.told).toHaveLength(1);
		await flushed();
		expect(one.told).toEqual([
			{ kind: "rows", ids: "abc", splices: undefined },
			{ kind: "restarted" },
			{ kind: "rows", ids: "xyz", splices: undefined },
		]);
		expect([one.outside, s.log]).toEqual([0, ["attach ", "detach ", "attach x"]]);
		// Another input, another identity in the lists' reads (a token, not the value).
		expect(s.source.inputKey).not.toBe(key);
		expect(s.counts()["chord.ordered.attaches"]).toBe(2);
		s.source.detach();
	});

	it("holds nothing of the input before while the new one attaches: a window opening then waits for it", async () => {
		const byInput = { "": new Runtime(rowsOf("abc")), x: new Runtime(rowsOf("xyz")) };
		const gate = Promise.withResolvers<void>();
		byInput.x.gate = gate.promise;
		const s = await sourceOverInput(byInput);
		s.source.open(listener(s.batch));
		await flushed();
		s.set("x");
		await flushed();
		expect([s.source.rows, s.source.open(listener(s.batch))]).toEqual([undefined, { kind: "none" }]);
		gate.resolve();
		await flushed();
		expect(idsOf({ rows: s.source.rows as never })).toBe("xyz");
		s.source.detach();
	});

	it("attaches nothing for a new input while no window reads it; the next window attaches the input then", async () => {
		const byInput = { "": new Runtime(rowsOf("abc")), x: new Runtime(rowsOf("xyz")) };
		const s = await sourceOverInput(byInput);
		s.set("x");
		await flushed();
		expect(s.log).toEqual([]);
		const one = listener(s.batch);
		s.source.open(one);
		await flushed();
		expect([s.log, one.told]).toEqual([["attach x"], [{ kind: "rows", ids: "xyz", splices: undefined }]]);
		s.source.detach();
	});

	it("counts no call of the attachment made in the batch that changed the input, nor its end", async () => {
		const byInput = { "": new Runtime(rowsOf("abc")), x: new Runtime(rowsOf("xyz")) };
		const s = await sourceOverInput(byInput);
		const one = listener(s.batch);
		s.source.open(one);
		await flushed();
		s.batch.commit(() => {
			s.set("x");
			byInput[""].set(rowsOf("abcd"));
			byInput[""].end({ kind: "failed", error: "late" });
		}, context);
		await flushed();
		expect(one.told.map((each) => (each.kind === "rows" ? each.ids : each.kind))).toEqual([
			"abc",
			"restarted",
			"xyz",
		]);
		expect(s.reports).toEqual([]);
		s.source.detach();
	});

	it("changes nothing for an input set and set back in one batch", async () => {
		const byInput = { "": new Runtime(rowsOf("abc")), x: new Runtime(rowsOf("xyz")) };
		const s = await sourceOverInput(byInput);
		const one = listener(s.batch);
		s.source.open(one);
		await flushed();
		s.batch.commit(() => {
			s.set("x");
			s.set("");
		}, context);
		await flushed();
		expect([one.told.length, s.log]).toEqual([1, ["attach "]]);
		s.source.detach();
	});

	it("detaches an attachment overtaken while it attached once it resolves, and drops one that rejects", async () => {
		const byInput = {
			"": new Runtime(rowsOf("abc")),
			x: new Runtime(rowsOf("xyz")),
			y: new Runtime(rowsOf("mno")),
			z: new Runtime(rowsOf("pqr")),
		};
		const [x, y] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		byInput.x.gate = x.promise;
		byInput.y.gate = y.promise;
		byInput.y.refuse = "reject";
		const s = await sourceOverInput(byInput);
		const one = listener(s.batch);
		s.source.open(one);
		await flushed();
		s.set("x");
		await flushed();
		s.set("y");
		await flushed();
		s.set("z");
		await flushed();
		x.resolve();
		y.resolve();
		await flushed();
		expect(one.told.filter((each) => each.kind !== "restarted")).toEqual([
			{ kind: "rows", ids: "abc", splices: undefined },
			{ kind: "rows", ids: "pqr", splices: undefined },
		]);
		expect([byInput.x.detaches, s.reports]).toEqual([1, []]);
		s.source.detach();
	});

	it("attaches a new input at once while it waits to retry a failed one; the backoff starts over", async () => {
		const byInput = { "": new Runtime(rowsOf("abc")), x: new Runtime(rowsOf("xyz")) };
		byInput[""].refuse = "reject";
		const s = await sourceOverInput(byInput);
		const one = listener(s.batch);
		s.source.open(one);
		await flushed();
		expect(one.told).toEqual([{ kind: "failed", error: new Error("the index is down") }]);
		s.set("x");
		await flushed();
		expect(one.told.at(-1)).toEqual({ kind: "rows", ids: "xyz", splices: undefined });
		await vi.advanceTimersByTimeAsync(60_000);
		expect(byInput[""].attaches).toBe(1);
		s.source.detach();
	});

	it("counts no end of the attachment made in the batch that changed the input", async () => {
		const byInput = { "": new Runtime(rowsOf("abc")), x: new Runtime(rowsOf("xyz")) };
		const s = await sourceOverInput(byInput);
		const one = listener(s.batch);
		s.source.open(one);
		await flushed();
		s.batch.commit(() => {
			s.set("x");
			byInput[""].end({ kind: "failed", error: "late" });
		}, context);
		await flushed();
		expect(one.told.map((each) => (each.kind === "rows" ? each.ids : each.kind))).toEqual([
			"abc",
			"restarted",
			"xyz",
		]);
		expect(s.reports).toEqual([]);
		s.source.detach();
	});

	it("drops an attachment that settles after its input changed, before the reconciliation: resolved or rejected", async () => {
		for (const outcome of ["resolve", "reject"] as const) {
			const batch = new Batch(() => {}, undefined);
			const input = new WritableSource<unknown>("", { context, assertUsable: () => {} }, batch);
			const log: string[] = [];
			const gates = new Map<unknown, PromiseWithResolvers<FollowAttachment<JsonValue[]>>>();
			const attach = (words: unknown) => {
				log.push(`attach ${words}`);
				const gate = Promise.withResolvers<FollowAttachment<JsonValue[]>>();
				gates.set(words, gate);
				return gate.promise;
			};
			const reports: unknown[] = [];
			const source = new OrderedSource(
				{ kind: "over", over: input, attach },
				{ ...quietOwner(batch), report: (error) => void reports.push(error) },
			);
			const one = listener(batch);
			source.open(one);
			await flushed();
			// Settled as the input changes: its settlement runs before the reconciliation the change queued.
			const detach = () => void log.push(`detach ${outcome}`);
			if (outcome === "resolve") gates.get("")!.resolve({ value: rowsOf("abc"), detach });
			else gates.get("")!.reject(new Error("down"));
			input.set("x");
			await flushed();
			gates.get("x")!.resolve({ value: rowsOf("xyz"), detach: () => {} });
			await flushed();
			expect([one.told, reports]).toEqual([
				[{ kind: "restarted" }, { kind: "rows", ids: "xyz", splices: undefined }],
				[],
			]);
			expect(log).toEqual(
				outcome === "resolve" ? ["attach ", "detach resolve", "attach x"] : ["attach ", "attach x"],
			);
			source.detach();
		}
	});

	it("drops a throw of an attach whose input moved inside it, as a rejection of one let go of", async () => {
		const batch = new Batch(() => {}, undefined);
		const input = new WritableSource<unknown>("a", { context, assertUsable: () => {} }, batch);
		const events: string[] = [];
		const attach = (words: unknown, observer: FollowObserver<unknown>) => {
			events.push(`attach ${words}`);
			if (words !== "a") return Promise.resolve({ value: rowsOf("b"), detach: () => {} });
			// A search set while the attach runs, then a call (which starts the source again) and a throw at its call.
			input.set("b");
			observer.advance({ kind: "value", value: rowsOf("a"), ops: [], retired: false }, context);
			throw new Error("old a");
		};
		const source = new OrderedSource(
			{ kind: "over", over: input, attach },
			{ ...quietOwner(batch), report: (error) => void events.push(`report ${(error as Error).message}`) },
		);
		const one = listener(batch);
		source.open(one);
		await flushed();
		expect([events, one.told.at(-1)]).toEqual([
			["attach a", "attach b"],
			{ kind: "rows", ids: "b", splices: undefined },
		]);
		source.detach();
	});

	it("is no dependent of its input once its attempt ended: the writable keeps no source", async () => {
		const batch = new Batch(() => {}, undefined);
		const input = new WritableSource<unknown>("", { context, assertUsable: () => {} }, batch);
		const runtime = new Runtime(rowsOf("abc"));
		const attach = (_input: unknown, observer: FollowObserver<unknown>, ctx: Context) =>
			runtime.attach(observer, ctx);
		let source: OrderedSource | undefined = new OrderedSource(
			{ kind: "over", over: input, attach },
			quietOwner(batch),
		);
		source.open(listener(batch));
		await flushed();
		source.detach();
		const ref = new WeakRef(source);
		source = undefined;
		vi.useRealTimers();
		await expectCollected(ref);
		input.set("x");
		await flushed();
		expect(runtime.attaches).toBe(1);
	});
});

describe("memory", () => {
	it("lets go of the source while an attachment it let go of is still pending: the late one is detached once", async () => {
		const batch = new Batch(() => {}, undefined);
		const gate = Promise.withResolvers<FollowAttachment<JsonValue[]>>();
		let source: OrderedSource | undefined = new OrderedSource(
			fixed(() => gate.promise),
			quietOwner(batch),
		);
		const one = listener(batch);
		source.open(one);
		await flushed();
		source.detach();
		const ref = new WeakRef(source);
		source = undefined;
		// Its settlement holds the attachment's token, never the source.
		await expectCollected(ref);
		let detaches = 0;
		gate.resolve({ value: [], detach: () => void detaches++ });
		await flushed();
		expect(detaches).toBe(1);
	});

	it("lets go of the source while its runtime keeps an observer of an attachment it let go of", async () => {
		const batch = new Batch(() => {}, undefined);
		let kept: FollowObserver<JsonValue[]> | undefined;
		const attach: FollowAttach<JsonValue[]> = async (observer) => {
			kept = observer;
			return { value: rowsOf("ab"), detach: () => {} };
		};
		let source: OrderedSource | undefined = new OrderedSource(fixed(attach), quietOwner(batch));
		source.open(listener(batch));
		await flushed();
		source.detach();
		const ref = new WeakRef(source);
		source = undefined;
		await expectCollected(ref);
		// A call on it now reaches nothing.
		kept!.advance({ kind: "value", value: rowsOf("x"), ops: [], retired: false }, context);
	});

	it("detaches only its own late attachments, settled in reverse order, and reports none of their calls", async () => {
		const batch = new Batch(() => {}, undefined);
		const attempts: {
			observer: FollowObserver<JsonValue[]>;
			pending: PromiseWithResolvers<FollowAttachment<JsonValue[]>>;
		}[] = [];
		const reports: unknown[] = [];
		const closed: number[] = [];
		const source = new OrderedSource(
			fixed((observer) => {
				const pending = Promise.withResolvers<FollowAttachment<JsonValue[]>>();
				attempts.push({ observer, pending });
				return pending.promise;
			}),
			{ ...quietOwner(batch), report: (error) => void reports.push(error) },
		);
		const one = listener(batch);
		// Six attachments let go of while pending, then a seventh that resolves.
		for (let at = 0; at < 6; at++) {
			source.open(one);
			await flushed();
			source.close(one);
			await flushed();
		}
		source.open(one);
		await flushed();
		const live = rowsOf("xy");
		attempts[6]!.pending.resolve({ value: live, detach: () => void closed.push(6) });
		await flushed();
		for (let at = 5; at >= 0; at--) {
			const { observer, pending } = attempts[at]!;
			observer.advance({ kind: "value", value: rowsOf("z"), ops: [], retired: false }, context);
			observer.end({ kind: "failed", error: "old" });
			if (at % 2 === 1) pending.reject("old reject");
			else pending.resolve({ value: [], detach: () => void closed.push(at) });
		}
		await flushed();
		expect([attempts.length, closed, reports, source.rows]).toEqual([7, [4, 2, 0], [], live]);
		source.detach();
		expect(closed).toEqual([4, 2, 0, 6]);
	});

	it("reports a late attachment's detach that threw once, and ignores what its cut token is told", async () => {
		const batch = new Batch(() => {}, undefined);
		const reports: unknown[] = [];
		const attempts: {
			observer: FollowObserver<JsonValue[]>;
			pending: PromiseWithResolvers<FollowAttachment<JsonValue[]>>;
		}[] = [];
		const source = new OrderedSource(
			fixed((observer) => {
				const pending = Promise.withResolvers<FollowAttachment<JsonValue[]>>();
				attempts.push({ observer, pending });
				return pending.promise;
			}),
			{ ...quietOwner(batch), report: (error) => void reports.push(error) },
		);
		const one = listener(batch);
		for (let at = 0; at < 2; at++) {
			source.open(one);
			await flushed();
			source.close(one);
			await flushed();
		}
		source.open(one);
		await flushed();
		const live = rowsOf("xy");
		attempts[2]!.pending.resolve({ value: live, detach: () => {} });
		await flushed();
		const stale = new Error("stale");
		const thrown = new Error("late detach failed");
		let detaches = 0;
		attempts[1]!.observer.advance({ kind: "failed", error: stale }, context);
		attempts[1]!.observer.end({ kind: "failed", error: stale });
		attempts[1]!.pending.reject(stale);
		attempts[0]!.pending.resolve({
			value: [],
			detach: () => {
				detaches++;
				attempts[0]!.observer.advance({ kind: "failed", error: stale }, context);
				throw thrown;
			},
		});
		await flushed();
		expect([detaches, source.rows, reports]).toEqual([1, live, [thrown]]);
		source.detach();
		expect(detaches).toBe(1);
	});

	it("lets go of a pending attachment's early rows at its attempt's end; the late attachment is still detached", async () => {
		const batch = new Batch(() => {}, undefined);
		const gate = Promise.withResolvers<FollowAttachment<JsonValue[]>>();
		let early: WeakRef<object> | undefined;
		const source = new OrderedSource(
			fixed((observer) => {
				const rows = rowsOf("abc");
				early = new WeakRef(rows);
				observer.advance({ kind: "value", value: rows, ops: [], retired: false }, context);
				return gate.promise;
			}),
			quietOwner(batch),
		);
		source.open(listener(batch));
		await flushed();
		source.detach();
		expect(source.open(listener(batch)).kind).toBe("retired");
		await expectCollected(early!);
		let detaches = 0;
		gate.resolve({ value: [], detach: () => void detaches++ });
		await flushed();
		expect(detaches).toBe(1);
	});
});
