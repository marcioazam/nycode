// GC of jobs, and their phase spans.

import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal, withTelemetry } from "../../../src/context/index.ts";
import { ChordError } from "../../../src/data/index.ts";
import { untilAborted } from "../../../src/host/index.ts";
import type { JobHandle, Outcome } from "../../../src/jobs/index.ts";
import { loaded } from "../../support/hosts.ts";
import { expectCollected, fakeTimers, flushed, rejection } from "../../support/observation.ts";
import { declared, Echo, gated, Item, Log, Shell } from "./job-test-support.ts";

describe("GC", () => {
	it("finished and dropped runs leave nothing on their object", async () => {
		const refs: WeakRef<object>[] = [];
		const { job } = await declared(Echo, () => ({
			run: async (args, ctx) => {
				refs.push(new WeakRef(args), new WeakRef(ctx));
				return args.text;
			},
		}));
		await (await job.start({ text: "a" }, context)).outcome(context);
		await flushed();
		await expectCollected(...refs);
	});

	describe("of dropped runs", () => {
		fakeTimers();

		it("a dropped blocked run leaves nothing on its object", async () => {
			const refs: WeakRef<object>[] = [];
			const { job, errors } = await declared(Echo, () => ({
				run: async (args, ctx) => {
					refs.push(new WeakRef(args), new WeakRef(ctx));
					return args.text;
				},
				finish: async () => {
					throw new Error("stuck");
				},
			}));
			const run = await job.start({ text: "a" }, context);
			await vi.advanceTimersByTimeAsync(60_000);
			expect(job.running.value.map((entry) => entry.phase)).toEqual(["blocked"]);
			const dropped = run.outcome(context).then(
				() => new Error("expected a rejection"),
				(error: Error) => error,
			);
			void job.abort(run.id, context);
			await vi.advanceTimersByTimeAsync(0);
			expect(await dropped).toMatchObject({ code: "aborted" });
			expect(job.running.value).toEqual([]);
			// An error keeps its stack frames' receivers (the dropping transaction) until its stack is read (V8).
			void (await dropped).stack;
			for (const error of errors) if (error.kind === "job_finish_failed") void (error.error as Error).stack;
			await expectCollected(...refs);
		});
	});

	it("keeps nothing of a cancelled wait while its run still runs", async () => {
		const gate = Promise.withResolvers<void>();
		const { job } = await declared(Echo, () => ({ run: gated(gate.promise) }));
		const run = await job.start({ text: "a" }, context);
		/** One wait, cancelled; returns its signal, weakly. */
		const cancelled = async (): Promise<WeakRef<object>> => {
			const controller = new AbortController();
			const waiting = rejection(run.outcome(withAbortSignal(controller.signal, context)));
			controller.abort("gave up");
			expect(await waiting).toBe("gave up");
			return new WeakRef(controller.signal);
		};
		const refs: WeakRef<object>[] = [];
		for (let i = 0; i < 5; i++) refs.push(await cancelled());
		await expectCollected(...refs);
		gate.resolve();
		expect((await run.outcome(context)).kind).toBe("done");
	});

	it("keeps no ended run's args or state in a job handle kept after its object ended", async () => {
		const refs: WeakRef<object>[] = [];
		const { job, host } = await declared(Shell, () => ({
			run: async (args, ctx) => {
				refs.push(new WeakRef(args), new WeakRef(ctx.state.value));
				await untilAborted(ctx);
				return { exit: 1 };
			},
		}));
		await job.start({ command: "a" }, context);
		await flushed();
		await host.close(context);
		await expectCollected(...refs);
		expect(() => job.running.value).toThrow(ChordError);
	});

	it("an ended object releases its runs, their documents and waiters", async () => {
		const refs: WeakRef<object>[] = [];
		let job: JobHandle<{ command: string }, { exit: number }, { output: string }> | undefined;
		const { host } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				job = self.job(Shell, {
					run: async (args, ctx) => {
						refs.push(new WeakRef(args), new WeakRef(ctx), new WeakRef(ctx.state.value));
						await untilAborted(ctx);
						return { exit: 1 };
					},
				});
				return { log: self.document(Log) };
			}),
		);
		const item = await host.get(Item, { id: 1 }, context);
		await job!.start({ command: "a" }, context);
		await flushed();
		refs.push(new WeakRef(job!));
		job = undefined;
		await host.close(context);
		void item;
		await expectCollected(...refs);
	});
});

// The type of `outcome` follows the definition.
expectTypeOf<Outcome<{ command: string }, { exit: number }, { output: string }>["args"]>().toEqualTypeOf<{
	command: string;
}>();

describe("phase spans (slice 9)", () => {
	fakeTimers();

	it("traces the intent under the starter, the run and the finish under the intent; a failed finish try is a retry", async () => {
		const telemetry = new InMemoryTelemetryContext();
		let fails = 1;
		const { job } = await declared(
			Echo,
			(_, log) => ({
				run: async ({ text }) => text,
				finish: async (outcome, tx) => {
					if (fails-- > 0) throw new Error("not yet");
					(await tx.draft(log)).list.push(outcome.kind);
				},
			}),
			{ telemetry },
		);
		const run = await telemetry.startSpan({ name: "request" }, (span) =>
			job.start({ text: "hi" }, withTelemetry(span, context)),
		);
		await vi.advanceTimersByTimeAsync(1_000);
		await run.outcome(context);
		const spans = telemetry.getSpans();
		const request = spans.find(({ name }) => name === "request")!;
		const [intent, ran, finish] = spans.filter(({ name }) => name === "chord.job");
		expect([intent!.parentId, ran!.parentId, finish!.parentId]).toEqual([request.id, intent!.id, intent!.id]);
		expect([ran!.attributes, finish!.attributes]).toEqual([
			{
				"chord.host": "client",
				job: "app.echo",
				phase: "run",
				object: "app.store",
				"job.id": run.id,
				outcome: "ok",
			},
			{
				"chord.host": "client",
				job: "app.echo",
				phase: "finish",
				object: "app.store",
				"job.id": run.id,
				outcome: "ok",
			},
		]);
		expect(finish!.events.map(({ name, attributes }) => [name, attributes])).toEqual([
			["chord.retry", { backoff: 1_000 }],
			["chord.commit", expect.objectContaining({ documents: 1, ops: 1 })],
		]);
	});

	it("keeps a run's ctx a job's under `ctx.trace`: its id and state, recorded or not (review L5)", async () => {
		for (const telemetry of [new InMemoryTelemetryContext(), undefined]) {
			const seen: { jobId?: string; output?: string; traced?: boolean }[] = [];
			const { job } = await declared(
				Shell,
				() => ({
					run: async (_args, ctx) =>
						ctx.trace("app.step", {}, async (inner) => {
							const job = inner as typeof ctx;
							await job.state.change((draft) => {
								draft.output = "half";
							}, job);
							seen.push({ jobId: job.jobId, output: job.state.value.output, traced: inner !== ctx });
							return { exit: 0 };
						}),
				}),
				{ ...(telemetry === undefined ? {} : { telemetry }) },
			);
			const run = await job.start({ command: "ls" }, context);
			await run.outcome(context);
			expect(seen).toEqual([{ jobId: run.id, output: "half", traced: telemetry !== undefined }]);
		}
	});

	it("marks a run that threw failed (`job_failed`), and an aborted one ok", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const { job } = await declared(
			Echo,
			() => ({
				run: async ({ text }, ctx) => {
					if (text === "throw") throw new Error("boom");
					await untilAborted(ctx);
					throw new Error("stopped");
				},
			}),
			{ telemetry },
		);
		await telemetry.startSpan({ name: "request" }, async (span) => {
			const traced = withTelemetry(span, context);
			const threw = await job.start({ text: "throw" }, traced);
			await threw.outcome(context);
			const aborted = await job.start({ text: "wait" }, traced);
			await vi.advanceTimersByTimeAsync(0);
			await job.abort(aborted.id, context);
			await aborted.outcome(context);
		});
		const runs = telemetry
			.getSpans()
			.filter(({ name, attributes }) => name === "chord.job" && attributes.phase === "run");
		expect(runs.map(({ attributes, status }) => [attributes.outcome, status])).toEqual([
			["error", { status: "error", error: { name: "job_failed", message: "boom" } }],
			["aborted", { status: "ok" }],
		]);
	});
});
