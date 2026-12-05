// Starting a job, and self.job.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../src/context/index.ts";
import { obj, str } from "../../../src/contracts/index.ts";
import { defineDocument } from "../../../src/documents/index.ts";
import type { Self } from "../../../src/host/index.ts";
import { defineJob, type Run } from "../../../src/jobs/index.ts";
import { Batch } from "../../../src/state/internal.ts";
import { loaded } from "../../support/hosts.ts";
import { fakeTimers, flushed, metered, rejection } from "../../support/observation.ts";
import { append, declared, Echo, gated, Item, Log, Shell } from "./job-test-support.ts";

describe("start", () => {
	it("checks the args against the definition (invalid/args) before anything is recorded", async () => {
		const { job } = await declared(Echo, () => ({ run: async ({ text }) => text }));
		// Plugin code passing wrong args (not type-checked).
		const wrong = { text: 1 } as unknown as { text: string };
		expect(await rejection(job.start(wrong, context))).toMatchObject({ code: "invalid", reason: "args" });
		const extra = { text: "a", more: true } as unknown as { text: string };
		expect(await rejection(job.start(extra, context))).toMatchObject({ code: "invalid", reason: "args" });
		expect(job.running.value).toEqual([]);
	});

	it("compiles the args check once per definition (cost guard)", async () => {
		const { telemetry, context: counting, counts } = await metered();
		const { job } = await declared(Echo, () => ({ run: async ({ text }) => text }), { telemetry });
		const before = counts()["chord.data.compilations"] ?? 0;
		for (const text of ["a", "b", "c"]) await (await job.start({ text }, counting)).outcome(context);
		expect((counts()["chord.data.compilations"] ?? 0) - before).toBeLessThanOrEqual(1);
		expect(counts()["chord.data.validations"]).toBeGreaterThanOrEqual(3);
	});

	it("returns the unsettled run with the same key, across transactions, whatever its args", async () => {
		const gate = Promise.withResolvers<void>();
		const { job } = await declared(Echo, () => ({ run: gated(gate.promise) }));
		// Two starts in one turn: the line serializes them, the second sees the first's record.
		const [first, again] = await Promise.all([
			job.start({ text: "a" }, context, { key: "k" }),
			job.start({ text: "other" }, context, { key: "k" }),
		]);
		expect(again).toBe(first);
		expect(await job.start({ text: "third" }, context, { key: "k" })).toBe(first);
		expect(job.running.value).toHaveLength(1);
		gate.resolve();
		expect(await first.outcome(context)).toMatchObject({ kind: "done", result: "a" });
		// Settled: the key names nothing any more (Q9).
		const next = await job.start({ text: "b" }, context, { key: "k" });
		expect(next.id).not.toBe(first.id);
	});

	it("commits nothing for a start that only dedupes", async () => {
		const gate = Promise.withResolvers<void>();
		const { job } = await declared(Echo, () => ({ run: gated(gate.promise) }));
		const run = await job.start({ text: "a" }, context, { key: "k" });
		const commits = vi.spyOn(Batch.prototype, "commit");
		try {
			expect(await job.start({ text: "a" }, context, { key: "k" })).toBe(run);
			expect(commits).not.toHaveBeenCalled();
		} finally {
			commits.mockRestore();
			gate.resolve();
		}
	});

	it("returns the same run for a key started twice in one transaction", async () => {
		const { job, self } = await declared(Echo, () => ({ run: async ({ text }) => text }));
		const [one, two] = await self.tx(async (tx) => {
			return [tx.start(job, { text: "a" }, { key: "k" }), tx.start(job, { text: "b" }, { key: "k" })];
		}, context);
		expect(two).toBe(one);
		expect((await one!.outcome(context)).args).toEqual({ text: "a" });
	});

	describe("at the concurrency limit", () => {
		fakeTimers();

		it("rejects unavailable/busy: running and finishing runs count", async () => {
			const runGate = Promise.withResolvers<void>();
			let finishes = 0;
			const { job } = await declared(Shell, () => ({
				run: async () => {
					await runGate.promise;
					return { exit: 0 };
				},
				finish: async () => {
					// The first finish throws: the run stays finishing during the backoff, the line free.
					if (finishes++ === 0) throw new Error("once");
				},
			}));
			const run = await job.start({ command: "a" }, context);
			const busy = { code: "unavailable", reason: "busy" };
			expect(await rejection(job.start({ command: "b" }, context))).toMatchObject(busy);
			runGate.resolve();
			await vi.advanceTimersByTimeAsync(0);
			expect(job.running.value.map((entry) => entry.phase)).toEqual(["finishing"]);
			expect(await rejection(job.start({ command: "b" }, context))).toMatchObject(busy);
			await vi.advanceTimersByTimeAsync(1_000);
			await run.outcome(context);
			await (await job.start({ command: "c" }, context)).outcome(context);
		});
	});

	it("counts runs started earlier in the same transaction", async () => {
		const { job, self } = await declared(Shell, () => ({ run: async () => ({ exit: 0 }) }));
		const error = await rejection(
			self.tx(async (tx) => {
				tx.start(job, { command: "a" });
				tx.start(job, { command: "b" });
			}, context),
		);
		expect(error).toMatchObject({ code: "unavailable", reason: "busy" });
		expect(job.running.value).toEqual([]);
	});

	it("lets finish chain the same job at concurrency 1: its own run is not counted", async () => {
		const done: string[] = [];
		const { job } = await declared(Shell, (_, log) => ({
			run: async ({ command }) => ({ exit: command.length }),
			finish: async (outcome, tx) => {
				done.push(outcome.args.command);
				await append(tx, log, outcome.args.command);
				if (outcome.args.command.length < 3) tx.start(job, { command: `${outcome.args.command}x` });
			},
		}));
		await (await job.start({ command: "a" }, context)).outcome(context);
		await flushed();
		await flushed();
		expect(done).toEqual(["a", "ax", "axx"]);
	});

	it("lets finish start the same job again with the same key: a new run, not the finishing one", async () => {
		const gate = Promise.withResolvers<void>();
		let successor: Run<unknown> | undefined;
		const { job } = await declared(Echo, () => ({
			run: async ({ text }) => {
				if (text === "again") await gate.promise;
				return text;
			},
			finish: async (outcome, tx) => {
				if (outcome.args.text === "first") successor = tx.start(job, { text: "again" }, { key: "k" });
			},
		}));
		const first = await job.start({ text: "first" }, context, { key: "k" });
		expect(await first.outcome(context)).toMatchObject({ kind: "done", result: "first" });
		expect(successor!.id).not.toBe(first.id);
		expect(job.running.value).toMatchObject([{ id: successor!.id, key: "k", phase: "running" }]);
		// The key names the successor now.
		expect(await job.start({ text: "other" }, context, { key: "k" })).toBe(successor);
		gate.resolve();
		expect(await successor!.outcome(context)).toMatchObject({ kind: "done", result: "again" });
	});

	it("tx.start commits with the transaction's other writes, both or neither", async () => {
		const { job, self, log } = await declared(Echo, () => ({ run: async ({ text }) => text }));
		const run = await self.tx(async (tx) => {
			await append(tx, log, "requested");
			return tx.start(job, { text: "a" });
		}, context);
		expect(log.value.list).toEqual(["requested"]);
		expect((await run.outcome(context)).kind).toBe("done");
		let discarded: Run<unknown> | undefined;
		const error = await rejection(
			self.tx(async (tx) => {
				await append(tx, log, "lost");
				discarded = tx.start(job, { text: "b" });
				throw new Error("changed my mind");
			}, context),
		);
		expect(error).toMatchObject({ message: "changed my mind" });
		expect(log.value.list).toEqual(["requested"]);
		expect(job.running.value).toEqual([]);
		expect(await rejection(discarded!.outcome(context))).toMatchObject({ code: "released" });
		expect(await rejection(job.outcome(discarded!.id, context))).toMatchObject({ code: "gone" });
	});

	it("gives a short run's handle its outcome however late the caller waits", async () => {
		const { job } = await declared(Echo, () => ({ run: async ({ text }) => text }));
		const run = await job.start({ text: "quick" }, context);
		await flushed();
		expect(job.running.value).toEqual([]);
		expect(await run.outcome(context)).toEqual({
			id: run.id,
			args: { text: "quick" },
			kind: "done",
			result: "quick",
		});
	});

	it("waits by id for unsettled runs only: settled and unknown ids reject gone", async () => {
		const gate = Promise.withResolvers<void>();
		const { job } = await declared(Echo, () => ({ run: gated(gate.promise) }));
		const run = await job.start({ text: "a" }, context);
		const waiting = job.outcome(run.id, context);
		gate.resolve();
		expect((await waiting).kind).toBe("done");
		expect(await rejection(job.outcome(run.id, context))).toMatchObject({ code: "gone" });
		expect(await rejection(job.outcome("nope", context))).toMatchObject({ code: "gone" });
	});

	it("starts run after the commit, outside the batch, once the transaction settled", async () => {
		const seen: string[] = [];
		const { job, self, log } = await declared(Echo, (s, l) => ({
			run: async ({ text }) => {
				seen.push(`run sees ${l.value.list.join(",")}`);
				// Outside the batch and the line: a transaction of its own works.
				await s.tx(async (tx) => append(tx, l, `from run ${text}`), context);
				return text;
			},
		}));
		const run = await self.tx(async (tx) => {
			const started = tx.start(job, { text: "a" });
			await append(tx, log, "written with the start");
			seen.push("transaction done");
			return started;
		}, context);
		await run.outcome(context);
		expect(seen).toEqual(["transaction done", "run sees written with the start"]);
		expect(log.value.list).toEqual(["written with the start", "from run a"]);
	});

	it("an abort between the commit and the start is marked, then the signal fires; the abort joins run (D7)", async () => {
		let signalled: boolean | undefined;
		const { job } = await declared(Echo, () => ({
			run: async ({ text }, ctx) => {
				await new Promise((resolve) => setTimeout(resolve, 20));
				signalled = ctx.abortSignal?.aborted;
				return text;
			},
		}));
		const watch = await job.running.watch(context);
		const aborts: Promise<string>[] = [];
		// The watch's frame of the start's commit arrives before `run` starts.
		watch.start(async (call) => {
			if (call.kind !== "value" || aborts.length > 0) return;
			for (const entry of call.value) aborts.push(job.abort(entry.id, context));
		});
		const run = await job.start({ text: "a" }, context);
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: "a" });
		expect(signalled).toBe(true);
		expect(await Promise.all(aborts)).toEqual(["marked"]);
		expect(await job.abort(run.id, context)).toBe("terminal");
		await watch.stop();
	});

	it("creates nothing for an aborted caller; a caller aborted after the commit does not cancel the run", async () => {
		const gate = Promise.withResolvers<void>();
		let signalled: boolean | undefined;
		const { job } = await declared(Echo, () => ({
			run: async ({ text }, ctx) => {
				await gate.promise;
				signalled = ctx.abortSignal?.aborted;
				return text;
			},
		}));
		const early = withCancel(context);
		early.cancel(new Error("gone already"));
		expect(await rejection(job.start({ text: "a" }, early.context))).toMatchObject({ message: "gone already" });
		expect(job.running.value).toEqual([]);
		const caller = withCancel(context);
		const run = await job.start({ text: "b" }, caller.context);
		caller.cancel(new Error("caller left"));
		gate.resolve();
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: "b" });
		expect(signalled).toBe(false);
	});

	it("rolls back the transaction's other writes when the state's initial() fails, naming the definition", async () => {
		const Bad = defineDocument("app.bad-state", {
			schema: obj({ output: str() }),
			version: 1,
			// Plugin code: a wrong initial value.
			initial: () => ({ output: 1 }) as unknown as { output: string },
		});
		const BadJob = defineJob("app.bad", { version: 1, args: obj({ text: str() }), result: str(), state: Bad });
		const { job, self, log } = await declared(BadJob, () => ({ run: async ({ text }) => text }));
		const error = await rejection(
			self.tx(async (tx) => {
				await append(tx, log, "lost");
				tx.start(job, { text: "a" });
			}, context),
		);
		expect(error).toMatchObject({ message: "app.bad-state: initial() does not match the schema" });
		expect({ log: log.value.list, running: job.running.value }).toEqual({ log: [], running: [] });
	});

	it("is refused before its object is live and once it ended", async () => {
		let early: Promise<unknown> | undefined;
		const { host } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				const log = self.document(Log);
				const job = self.job(Echo, { run: async ({ text }) => text });
				self.open(
					async () => {
						early = job.start({ text: "a" }, context);
						return null;
					},
					() => {},
				);
				return { log };
			}),
		);
		const item = await host.get(Item, { id: 1 }, context);
		expect(await rejection(early!)).toMatchObject({ code: "not_ready" });
		item.release();
	});
});

describe("self.job", () => {
	it("is declared once per job name, only while the factory runs", async () => {
		let later: Self | undefined;
		const { host, errors } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				later = self;
				self.job(Echo, { run: async ({ text }) => text });
				self.job(Echo, { run: async ({ text }) => text });
				return { log: self.document(Log) };
			}),
		);
		expect(await rejection(host.get(Item, { id: 1 }, context))).toMatchObject({
			message: expect.stringContaining('job "app.echo" is declared twice'),
		});
		expect(errors.map((error) => error.kind)).toEqual(["activation_failed"]);
		expect(() => later!.job(Shell, { run: async () => ({ exit: 0 }) })).toThrow(
			"app.item(1): self.job is valid only in the factory",
		);
	});
});
