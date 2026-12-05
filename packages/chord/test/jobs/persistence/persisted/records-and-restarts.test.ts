// Persisted job records, crashes and restarts, and the trace.

import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "../../../../src/context/index.ts";
import { delivered } from "../../../support/observation.ts";
import { Import, opened, record, stored, storeFile } from "./persisted-test-support.ts";

describe("records", () => {
	it("a run's record and state live in the store while it is unsettled; finish deletes the record, retires the state", async () => {
		const open = await storeFile();
		const gate = Promise.withResolvers<void>();
		const jobs = await opened(await open(), async (_args, ctx) => {
			await ctx.state.change((draft) => {
				draft.done = 3;
			}, ctx);
			await gate.promise;
			return { count: 3 };
		});
		const run = await jobs.imports.start({ path: "a" }, context, { key: "k" });
		await delivered();
		expect(await stored(jobs.store, "chord.jobs")).toEqual([{ kind: "notes.import", key: run.id }]);
		expect(await stored(jobs.store, "chord.job-states")).toEqual([{ kind: "notes.import", key: run.id }]);
		expect(await record(jobs.store, run.id)).toMatchObject({
			phase: "running",
			restarts: 0,
			key: "k",
			args: { path: "a" },
		});
		gate.resolve();
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: { count: 3 }, state: { done: 3 } });
		expect(await stored(jobs.store, "chord.jobs")).toEqual([]);
		expect(await stored(jobs.store, "chord.job-states")).toEqual([]);
		await jobs.close();
	});
});

describe("crashes and restarts (D6)", () => {
	it("a run cut off while running is counted and rerun; a state change resets the count; five in a row end it", async () => {
		const open = await storeFile();
		const hang = (): Promise<never> => new Promise(() => {});
		let jobs = await opened(await open(), hang);
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		for (let restart = 1; restart < 5; restart++) {
			await jobs.crash();
			jobs = await opened(await open(), hang);
			await delivered();
			expect(await record(jobs.store, run.id)).toMatchObject({ phase: "running", restarts: restart });
		}
		await jobs.crash();
		jobs = await opened(await open(), hang);
		await delivered();
		await delivered();
		expect(jobs.finished).toMatchObject([{ kind: "failed", error: { kind: "restart_limit", restarts: 5 } }]);
		expect(jobs.errors).toContainEqual(
			expect.objectContaining({ kind: "job_interrupted", job: "notes.import", id: run.id, restarts: 5 }),
		);
		await jobs.close();
	});

	it("a state change resets the restart count, stored at once", async () => {
		const open = await storeFile();
		let jobs = await opened(await open(), () => new Promise(() => {}));
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await jobs.crash();
		jobs = await opened(await open(), async (_args, ctx) => {
			await ctx.state.change(
				(draft) => {
					draft.done = 1;
				},
				ctx,
				{ persistence: { kind: "deferred" } },
			);
			return new Promise(() => {});
		});
		await delivered();
		await delivered();
		expect(await record(jobs.store, run.id)).toMatchObject({ phase: "running", restarts: 0 });
		await jobs.crash();
	});

	it("abandon: a run cut off by a crash finishes failed { aborted, restart } without run", async () => {
		const open = await storeFile();
		let jobs = await opened(await open(), async () => ({ count: 0 }));
		const gate = Promise.withResolvers<void>();
		// Its run never returns before the crash.
		void gate;
		const run = await jobs.abandoned.start({ path: "a" }, context);
		await jobs.crash();
		jobs = await opened(await open(), async () => ({ count: 0 }));
		await delivered();
		await delivered();
		expect(jobs.finished.filter((outcome) => outcome.id === run.id)).toMatchObject([
			{ kind: "failed", error: { kind: "aborted", reason: "restart" } },
		]);
		await jobs.close();
	});
});

describe("trace (slice 9)", () => {
	it("runs, resumed after a crash in a new attempt and host, and finishes under its start's stored carrier", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const open = await storeFile();
		let jobs = await opened(await open(), () => new Promise(() => {}), undefined, Import, telemetry);
		const run = await telemetry.startSpan({ name: "request" }, (span) =>
			jobs.imports.start({ path: "a" }, withTelemetry(span, context)),
		);
		await delivered();
		expect(await record(jobs.store, run.id)).toHaveProperty("trace");
		await jobs.crash();
		jobs = await opened(await open(), async () => ({ count: 1 }), undefined, Import, telemetry);
		await delivered();
		await delivered();
		expect(jobs.finished).toMatchObject([{ kind: "done", result: { count: 1 } }]);
		const spans = telemetry.getSpans();
		const request = spans.find(({ name }) => name === "request")!;
		const phases = spans.filter(({ name }) => name === "chord.job");
		const [intent] = phases;
		expect([intent!.attributes, intent!.parentId]).toEqual([
			{
				"chord.host": "client",
				job: "notes.import",
				phase: "intent",
				object: "notes.store",
				outcome: "ok",
				"job.id": run.id,
			},
			request.id,
		]);
		// The run cut off by the crash (never settled), the rerun and the finish: one trace, children of the intent.
		expect(phases.slice(1).map(({ attributes, parentId, settled }) => [attributes.phase, parentId, settled])).toEqual(
			[
				["run", intent!.id, false],
				["run", intent!.id, true],
				["finish", intent!.id, true],
			],
		);
		expect(new Set(phases.map(({ context: carrier }) => carrier["nycode-memory-trace"])).size).toBe(1);
		await jobs.close();
	});
});
