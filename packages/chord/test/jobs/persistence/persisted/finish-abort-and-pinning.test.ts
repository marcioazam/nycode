// Finish failures, aborts and their races, and pinning.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { RETENTION_MS, Residency } from "../../../../src/documents/keyed/residency.ts";
import { delivered } from "../../../support/observation.ts";
import { opened, record, sleepMs, storeFile } from "./persisted-test-support.ts";

describe("finish failures", () => {
	it("are counted on the record, across a crash", async () => {
		const open = await storeFile();
		let jobs = await opened(
			await open(),
			async () => ({ count: 1 }),
			() => {
				throw new Error("finish failed");
			},
		);
		const run = await jobs.imports.start({ path: "a" }, context);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(await record(jobs.store, run.id)).toMatchObject({ phase: "finishing", finishFailures: 1 });
		await jobs.crash();
		const failing = () => {
			throw new Error("finish failed");
		};
		jobs = await opened(await open(), async () => ({ count: 1 }), failing);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(await record(jobs.store, run.id)).toMatchObject({ phase: "finishing", finishFailures: 2 });
		await jobs.crash();
		jobs = await opened(await open(), async () => ({ count: 1 }));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(jobs.finished).toMatchObject([{ kind: "done", result: { count: 1 } }]);
		await jobs.close();
	});
});

describe("abort (D7)", () => {
	it("is stored and joined: marked once run settled, terminal for an unknown id", async () => {
		const open = await storeFile();
		const jobs = await opened(
			await open(),
			(_args, ctx) =>
				new Promise((resolve) => ctx.abortSignal?.addEventListener("abort", () => resolve({ count: -1 }))),
		);
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		expect(await jobs.imports.abort(run.id, context)).toBe("marked");
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: { count: -1 } });
		expect(await jobs.imports.abort(run.id, context)).toBe("terminal");
		await jobs.close();
	});

	it("an abort-marked run not invoked yet finishes aborted without run after a crash", async () => {
		const open = await storeFile();
		let jobs = await opened(await open(), () => new Promise(() => {}));
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		const aborting = jobs.imports.abort(run.id, context);
		await delivered();
		await jobs.crash();
		void aborting.catch(() => {});
		let ran = false;
		jobs = await opened(await open(), async () => {
			ran = true;
			return { count: 1 };
		});
		await delivered();
		await delivered();
		expect(ran).toBe(false);
		expect(jobs.finished).toMatchObject([{ kind: "failed", error: { kind: "aborted", reason: "abort" } }]);
		await jobs.close();
	});
});

describe("abort of a finishing run (review regression)", () => {
	it("stores the mark and keeps the recorded outcome", async () => {
		const open = await storeFile();
		const jobs = await opened(
			await open(),
			async () => ({ count: 1 }),
			() => {
				throw new Error("retry finish");
			},
		);
		const run = await jobs.imports.start({ path: "a" }, context);
		await sleepMs(50);
		expect(await record(jobs.store, run.id)).toMatchObject({ phase: "finishing" });
		expect(await jobs.imports.abort(run.id, context)).toBe("marked");
		expect(await record(jobs.store, run.id)).toMatchObject({
			phase: "finishing",
			abort: true,
			outcome: { kind: "done", result: { count: 1 } },
		});
		await jobs.crash();
	});
});

describe("abort racing an outcome", () => {
	it("an abort that comes as run returns keeps its result: marked or terminal, the outcome done", async () => {
		const open = await storeFile();
		const jobs = await opened(await open(), async () => ({ count: 5 }));
		const run = await jobs.imports.start({ path: "a" }, context);
		const aborted = await jobs.imports.abort(run.id, context);
		expect(["marked", "terminal"]).toContain(aborted);
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: { count: 5 } });
		await jobs.close();
	});
});

describe("pinning", () => {
	it("an unsettled run's state never idles: past the residency retention it is in memory, read synchronously", async () => {
		const open = await storeFile();
		const touched = vi.spyOn(Residency.prototype, "touch");
		const gate = Promise.withResolvers<void>();
		const values: number[] = [];
		const jobs = await opened(await open(), async (_args, ctx) => {
			await ctx.state.change((draft) => {
				draft.done = 3;
			}, ctx);
			await gate.promise;
			values.push(ctx.state.value.done);
			return { count: ctx.state.value.done };
		});
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
		try {
			vi.advanceTimersByTime(2 * RETENTION_MS);
		} finally {
			vi.useRealTimers();
		}
		await delivered();
		// The run's documents never entered the idle structure the retention evicts from.
		expect(touched).not.toHaveBeenCalled();
		expect(jobs.imports.running.value).toMatchObject([{ id: run.id, state: { done: 3 } }]);
		gate.resolve();
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: { count: 3 } });
		expect(values).toEqual([3]);
		touched.mockRestore();
		await jobs.close();
	});
});
