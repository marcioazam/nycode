// How a job finishes, and a running job.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../src/context/index.ts";
import { int, obj } from "../../../src/contracts/index.ts";
import type { Principal } from "../../../src/data/index.ts";
import type { Op } from "../../../src/delta/index.ts";
import { defineJob, type JobCtx } from "../../../src/jobs/index.ts";
import { delivered, fakeTimers, flushed, framesOf, metered, rejection } from "../../support/observation.ts";
import { append, declared, Echo, gated, jobReports, Progress, Shell } from "./job-test-support.ts";

describe("finish", () => {
	it("gets each outcome kind; the record, key and state document go in its commit, atomically with its writes", async () => {
		const outcomes: string[] = [];
		const { job, log, self } = await declared(Shell, (_, l) => ({
			run: async ({ command }, ctx) => {
				await ctx.state.change((d) => {
					d.output = `out ${command}`;
				}, ctx);
				if (command === "fail") throw new Error("no");
				return { exit: 0 };
			},
			finish: async (outcome, tx) => {
				outcomes.push(`${outcome.kind} ${outcome.state.output}`);
				await append(tx, l, outcome.args.command);
			},
		}));
		// The log entry and the removed entry arrive in one commit: whenever the log's watch sees an entry, the run is gone.
		const seen: [number, number][] = [];
		(await log.watch(context)).start(async (call) => {
			if (call.kind === "value") seen.push([call.value.list.length, job.running.value.length]);
		});
		void self;
		await (await job.start({ command: "ok" }, context, { key: "k" })).outcome(context);
		await (await job.start({ command: "fail" }, context, { key: "k" })).outcome(context);
		await delivered();
		expect(outcomes).toEqual(["done out ok", "failed out fail"]);
		expect(seen).toEqual([
			[1, 0],
			[2, 0],
		]);
		expect(job.running.value).toEqual([]);
	});

	it("only cleans up without a finish", async () => {
		const { job } = await declared(Shell, () => ({ run: async () => ({ exit: 3 }) }));
		const run = await job.start({ command: "a" }, context, { key: "k" });
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: { exit: 3 } });
		expect(job.running.value).toEqual([]);
	});

	describe("throwing", () => {
		fakeTimers();

		it("is retried after 1 s doubling, each failure reported; a later success finishes the run", async () => {
			const at: number[] = [];
			const { job, errors } = await declared(Echo, () => ({
				run: async ({ text }) => text,
				finish: async () => {
					at.push(Date.now());
					if (at.length < 4) throw new Error(`finish ${at.length}`);
				},
			}));
			const run = await job.start({ text: "a" }, context);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(at).toEqual([0, 1_000, 3_000, 7_000]);
			expect(jobReports(errors)).toEqual([
				"job_finish_failed: finish 1",
				"job_finish_failed: finish 2",
				"job_finish_failed: finish 3",
			]);
			expect((await run.outcome(context)).kind).toBe("done");
		});

		it("blocks the run after five failures in a row: outcome, state and key kept, not counted; abort drops it", async () => {
			const { job, errors } = await declared(Shell, () => ({
				run: async (_, ctx) => {
					await ctx.state.change((d) => {
						d.output = "kept";
					}, ctx);
					return { exit: 0 };
				},
				finish: async () => {
					throw new Error("always");
				},
			}));
			const run = await job.start({ command: "a" }, context, { key: "k" });
			const { context: waiting, cancel } = withCancel(context);
			const waiter = rejection(run.outcome(waiting));
			const dropped = rejection(run.outcome(context));
			await vi.advanceTimersByTimeAsync(60_000);
			expect(jobReports(errors)).toHaveLength(5);
			expect(job.running.value).toEqual([{ id: run.id, version: 1, phase: "blocked", reason: "finish_failed" }]);
			// Its waiters keep waiting; their own context ends a wait.
			cancel(new Error("gave up"));
			expect(await waiter).toMatchObject({ message: "gave up" });
			// Dedupe returns it; a different key starts a new run (blocked runs do not count for concurrency).
			expect(await job.start({ command: "b" }, context, { key: "k" })).toBe(run);
			const other = await job.start({ command: "c" }, context, { key: "other" });
			await vi.advanceTimersByTimeAsync(0);
			expect(job.running.value.map((entry) => entry.phase)).toEqual(["blocked", "finishing"]);
			void job.abort(run.id, context);
			await vi.advanceTimersByTimeAsync(0);
			expect(await dropped).toMatchObject({ code: "aborted" });
			expect(job.running.value.map((entry) => entry.id)).toEqual([other.id]);
			expect(errors.filter((error) => error.kind === "job_dropped")).toEqual([
				{ kind: "job_dropped", object: "app.store", job: "app.shell", id: run.id },
			]);
		});
	});

	describe("backing off", () => {
		fakeTimers();

		it("leaves no timer behind when its object ends during the backoff", async () => {
			const { job, host, errors } = await declared(Echo, () => ({
				run: async ({ text }) => text,
				finish: async () => {
					throw new Error("stuck");
				},
			}));
			const run = rejection((await job.start({ text: "a" }, context)).outcome(context));
			await vi.advanceTimersByTimeAsync(0);
			expect(errors).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);
			await host.close(context);
			expect(vi.getTimerCount()).toBe(0);
			await vi.advanceTimersByTimeAsync(60_000);
			expect(errors).toHaveLength(1);
			expect(await run).toMatchObject({ code: "released" });
		});
	});

	it("ignores an abort while it runs", async () => {
		const gate = Promise.withResolvers<void>();
		const { job } = await declared(Echo, () => ({
			run: async ({ text }) => text,
			finish: async () => gate.promise,
		}));
		const run = await job.start({ text: "a" }, context);
		await flushed();
		void job.abort(run.id, context);
		gate.resolve();
		expect((await run.outcome(context)).kind).toBe("done");
	});

	it("does not run when its object ends while the outcome and finish wait for the line: no call, no report", async () => {
		const go = Promise.withResolvers<void>();
		const line = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		const finished: string[] = [];
		const { job, self, host, errors } = await declared(Echo, () => ({
			run: async ({ text }) => {
				await go.promise;
				return text;
			},
			finish: async ({ args }) => void finished.push(args.text),
		}));
		const run = await job.start({ text: "a" }, context);
		const waiting = rejection(run.outcome(context));
		const holding = self.tx(async () => {
			entered.resolve();
			await line.promise;
		}, context);
		await entered.promise;
		// run settles while the line is held: its outcome and finish queue behind it.
		go.resolve();
		await flushed();
		const closing = host.close(context);
		line.resolve();
		await holding.catch(() => {});
		await closing;
		expect({ finished, errors }).toEqual({ finished: [], errors: [] });
		expect(await waiting).toMatchObject({ code: "released" });
	});

	it("is drained at the object's end when it runs: its commit is refused, nothing is reported", async () => {
		const gate = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		const events: string[] = [];
		const { job, host, errors } = await declared(Echo, () => ({
			run: async ({ text }) => text,
			finish: async () => {
				entered.resolve();
				await gate.promise;
				events.push("finish returned");
			},
		}));
		await job.start({ text: "a" }, context);
		await entered.promise;
		const closing = host.close(context).then(() => void events.push("closed"));
		await flushed();
		expect(events).toEqual([]);
		gate.resolve();
		await closing;
		expect(events).toEqual(["finish returned", "closed"]);
		expect(errors).toEqual([]);
	});
});

describe("running", () => {
	it("has one entry per unsettled run, in start order, tagged by phase; a key when given", async () => {
		const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const finishing = Promise.withResolvers<void>();
		const { job } = await declared(Echo, () => ({
			run: async ({ text }) => {
				await gates[Number(text)]!.promise;
				return text;
			},
			finish: async () => finishing.promise,
		}));
		const zero = await job.start({ text: "0" }, context, { key: "z" });
		const one = await job.start({ text: "1" }, context);
		gates[0]!.resolve();
		await flushed();
		expect(job.running.value).toEqual([
			{ id: zero.id, version: 1, key: "z", args: { text: "0" }, phase: "finishing" },
			{ id: one.id, version: 1, args: { text: "1" }, phase: "running" },
		]);
		finishing.resolve();
		gates[1]!.resolve();
		await one.outcome(context);
		expect(job.running.value).toEqual([]);
	});

	it("replaces only the entry whose state changed, with ops under its entry (cost guard: no walk of other runs)", async () => {
		const gate = Promise.withResolvers<void>();
		const contexts = new Map<string, JobCtx<Principal, { output: string }>>();
		const Many = defineJob("app.many", { version: 1, args: obj({ n: int() }), result: int(), state: Progress });
		const { job } = await declared(Many, () => ({
			run: async ({ n }, ctx) => {
				contexts.set(String(n), ctx);
				await gate.promise;
				return n;
			},
		}));
		for (let n = 0; n < 100; n++) await job.start({ n }, context);
		await flushed();
		const before = job.running.value;
		const frames = framesOf(await job.running.watch(context));
		await contexts.get("42")!.state.change((d) => {
			d.output = "x";
		}, context);
		await delivered();
		const after = job.running.value;
		expect(after).not.toBe(before);
		expect(after.filter((entry, index) => entry !== before[index])).toHaveLength(1);
		expect(after[42]).toMatchObject({ state: { output: "x" } });
		expect(frames.map(([, ops]) => ops)).toEqual([[["a", [42, "state", "output"], "x"]] satisfies Op[]]);
		gate.resolve();
	});

	it("does no validation, walk or compilation for a state change (cost guard)", async () => {
		const { telemetry, context: counting, counts } = await metered();
		const gate = Promise.withResolvers<void>();
		const contexts: JobCtx<Principal, { output: string }>[] = [];
		const { job } = await declared(
			Shell,
			() => ({
				run: async (_, ctx) => {
					contexts.push(ctx);
					await gate.promise;
					return { exit: 0 };
				},
			}),
			{ telemetry, context: counting },
		);
		await job.start({ command: "a" }, counting);
		await flushed();
		const frames = framesOf(await job.running.watch(context));
		const data = () => Object.entries(counts()).filter(([name]) => name.startsWith("chord.data."));
		const before = data();
		await contexts[0]!.state.change((d) => {
			d.output = "x".repeat(10_000);
		}, context);
		await delivered();
		expect(data()).toEqual(before);
		expect(frames).toHaveLength(1);
		gate.resolve();
	});

	it("frames record changes as splices and sets of the list", async () => {
		const gate = Promise.withResolvers<void>();
		const { job } = await declared(Echo, () => ({ run: gated(gate.promise) }));
		const frames = framesOf(await job.running.watch(context));
		const run = await job.start({ text: "a" }, context);
		await delivered();
		gate.resolve();
		await run.outcome(context);
		await delivered();
		const entry = { id: run.id, version: 1, args: { text: "a" }, phase: "running" };
		expect(frames.map(([, ops]) => ops)).toEqual([
			[["p", [], 0, 0, [entry]]],
			[["s", [0], { ...entry, phase: "finishing" }]],
			[["p", [], 0, 1, []]],
		]);
	});
});
