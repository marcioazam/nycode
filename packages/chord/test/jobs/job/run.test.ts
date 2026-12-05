// A job's run.

import { describe, expect, expectTypeOf, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { arr, int, local, obj, str } from "../../../src/contracts/index.ts";
import { ChordError, PluginError, type Principal } from "../../../src/data/index.ts";
import type { SingletonHandle } from "../../../src/documents/index.ts";
import { createHost, defineFacet, untilAborted } from "../../../src/host/index.ts";
import { defineJob, type JobCtx, type JobHandle } from "../../../src/jobs/index.ts";
import { loaded, type TestPrincipal } from "../../support/hosts.ts";
import { flushed, rejection } from "../../support/observation.ts";
import { declared, Echo, jobReports, Log, Progress, Shell, Store } from "./job-test-support.ts";

describe("run", () => {
	it("gets a ctx with the run's id, the host's principal for a local object, and no state without one", async () => {
		let seen: Record<string, unknown> | undefined;
		const host = createHost<TestPrincipal>({ principal: { kind: "server" }, onError: () => {} });
		let job: JobHandle<{ text: string }, string, undefined> | undefined;
		const facet = defineFacet<TestPrincipal>((h) =>
			h.serve(Store, (_, self) => {
				job = self.job(Echo, {
					run: async ({ text }, ctx) => {
						seen = { jobId: ctx.jobId, principal: ctx.principal, hasState: "state" in ctx };
						expectTypeOf(ctx).toEqualTypeOf<JobCtx<TestPrincipal, undefined>>();
						return text;
					},
				});
				return { log: self.document(Log) };
			}),
		);
		await host.load([{ name: "@test/app", facet }], context);
		const run = await job!.start({ text: "a" }, context);
		await run.outcome(context);
		expect(seen).toEqual({ jobId: run.id, principal: { kind: "server" }, hasState: false });
		await host.close(context);
	});

	it("reads and changes its state document; `running` carries it", async () => {
		const gate = Promise.withResolvers<void>();
		const values: string[] = [];
		const { job } = await declared(Shell, () => ({
			run: async (_, ctx) => {
				values.push(ctx.state.value.output);
				await ctx.state.change((d) => {
					d.output = "half";
				}, ctx);
				values.push(ctx.state.value.output);
				await gate.promise;
				return { exit: 0 };
			},
		}));
		const run = await job.start({ command: "a" }, context);
		await flushed();
		expect(job.running.value).toEqual([
			{ id: run.id, version: 1, args: { command: "a" }, state: { output: "half" }, phase: "running" },
		]);
		gate.resolve();
		expect(await run.outcome(context)).toMatchObject({ kind: "done", state: { output: "half" } });
		expect(values).toEqual(["", "half"]);
	});

	it("keeps its state documents apart from the object's own documents of the same definition", async () => {
		const gate = Promise.withResolvers<void>();
		const Many = defineJob("app.many", { version: 1, args: obj({ n: int() }), result: int(), state: Progress });
		let mine: SingletonHandle<{ output: string }> | undefined;
		let job: JobHandle<{ n: number }, number, { output: string }> | undefined;
		await loaded((h) =>
			h.serve(Store, (_, self) => {
				mine = self.document(Progress);
				job = self.job(Many, {
					run: async ({ n }, ctx) => {
						await ctx.state.change((d) => {
							d.output = `run ${n}`;
						}, ctx);
						await gate.promise;
						return n;
					},
				});
				return { log: self.document(Log) };
			}),
		);
		const runs = await Promise.all([job!.start({ n: 1 }, context), job!.start({ n: 2 }, context)]);
		await flushed();
		expect(job!.running.value.map((entry) => entry.phase !== "blocked" && entry.state.output)).toEqual([
			"run 1",
			"run 2",
		]);
		expect(mine!.value).toEqual({ output: "" });
		gate.resolve();
		expect((await Promise.all(runs.map((run) => run.outcome(context)))).map((o) => o.state.output)).toEqual([
			"run 1",
			"run 2",
		]);
	});

	it("refuses state changes once run settled (released), and never recreates the retired document", async () => {
		let captured: JobCtx<Principal, { output: string }> | undefined;
		let inFinish: unknown;
		const { job } = await declared(Shell, () => ({
			run: async (_, ctx) => {
				captured = ctx;
				return { exit: 0 };
			},
			// After run returned, before finish committed: refused; the outcome's state is the state at run's settle.
			finish: async (outcome) => {
				inFinish = [outcome.state, await rejection(captured!.state.change(() => {}, context))];
			},
		}));
		await (await job.start({ command: "a" }, context)).outcome(context);
		expect(inFinish).toEqual([{ output: "" }, expect.objectContaining({ code: "released" })]);
		const late = captured!.state.change((d) => {
			d.output = "late";
		}, context);
		expect(await rejection(late)).toMatchObject({ code: "released" });
		expect(() => captured!.state.value).toThrow(ChordError);
		expect(job.running.value).toEqual([]);
	});

	it("commits a change still waiting for the line when run settles, before the outcome is recorded", async () => {
		const go = Promise.withResolvers<void>();
		const line = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		let returned = false;
		const { job, self } = await declared(Shell, () => ({
			run: async (_, ctx) => {
				await go.promise;
				// Admitted while run runs; it waits behind the transaction holding the line.
				void ctx.state.change((d) => {
					d.output = "last words";
				}, ctx);
				returned = true;
				return { exit: 0 };
			},
		}));
		const run = await job.start({ command: "a" }, context);
		const holding = self.tx(async () => {
			entered.resolve();
			await line.promise;
		}, context);
		await entered.promise;
		go.resolve();
		await flushed();
		// run settled with its change still waiting: nothing committed, the outcome not recorded yet.
		expect(returned).toBe(true);
		expect(job.running.value).toMatchObject([{ phase: "running", state: { output: "" } }]);
		line.resolve();
		await holding;
		expect(await run.outcome(context)).toMatchObject({ kind: "done", state: { output: "last words" } });
	});

	it("commits changes made after an abort while run stops; a throw then ends aborted, not threw", async () => {
		const { job, errors } = await declared(Shell, () => ({
			run: async (_, ctx) => {
				await untilAborted(ctx);
				await ctx.state.change((d) => {
					d.output = "stopped cleanly";
				}, ctx);
				throw new Error("interrupted");
			},
		}));
		const run = await job.start({ command: "a" }, context);
		await flushed();
		void job.abort(run.id, context);
		expect(await run.outcome(context)).toEqual({
			id: run.id,
			args: { command: "a" },
			state: { output: "stopped cleanly" },
			kind: "failed",
			error: { kind: "aborted", reason: "abort" },
		});
		expect(jobReports(errors)).toEqual([]);
	});

	it("keeps a result returned after an abort", async () => {
		const { job } = await declared(Echo, () => ({
			run: async ({ text }, ctx) => {
				await untilAborted(ctx);
				return text;
			},
		}));
		const run = await job.start({ text: "kept" }, context);
		await flushed();
		void job.abort(run.id, context);
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: "kept" });
	});

	it("ends threw when run throws, reported as job_failed; a plain error becomes PluginError internal", async () => {
		const plugin = new PluginError("quota", "too many");
		const { job, errors } = await declared(Echo, () => ({
			run: async ({ text }) => {
				if (text === "plugin") throw plugin;
				throw new Error("plain");
			},
		}));
		const first = await (await job.start({ text: "plugin" }, context)).outcome(context);
		expect(first).toMatchObject({ kind: "failed", error: { kind: "threw", error: plugin } });
		const second = await (await job.start({ text: "plain" }, context)).outcome(context);
		expect(second.kind === "failed" && second.error).toMatchObject({ kind: "threw" });
		const thrown = second.kind === "failed" && second.error.kind === "threw" ? second.error.error : undefined;
		expect(thrown).toBeInstanceOf(PluginError);
		expect(thrown).toMatchObject({ code: "internal", message: "plain" });
		expect(jobReports(errors)).toEqual(["job_failed: too many", "job_failed: plain"]);
		expect(errors[0]).toMatchObject({ kind: "job_failed", object: "app.store", job: "app.echo", id: first.id });
	});

	it("releases its ctx.get references when it settles", async () => {
		const Other = local("app.other", {
			version: 1,
			params: { id: int() },
			members: { log: obj({ list: arr(str()) }) },
		});
		let job: JobHandle<{ text: string }, string, undefined> | undefined;
		const { host } = await loaded((h) => {
			h.serve(Other, (_, self) => ({ log: self.document(Log) }));
			h.serve(Store, (_, self) => {
				job = self.job(Echo, {
					run: async ({ text }, ctx) => {
						await ctx.get(Other, { id: 1 });
						expect(host.references(Other).value).toHaveLength(1);
						return text;
					},
				});
				return { log: self.document(Log) };
			});
		});
		await (await job!.start({ text: "a" }, context)).outcome(context);
		expect(host.references(Other).value).toHaveLength(0);
	});

	it("that ignores its signal at the object's end is drained up to closeTimeout; its later changes are refused", async () => {
		const gate = Promise.withResolvers<void>();
		const late = Promise.withResolvers<unknown>();
		const { job, host, errors } = await declared(
			Shell,
			() => ({
				run: async (_, ctx) => {
					await gate.promise;
					late.resolve(
						await rejection(
							ctx.state.change((d) => {
								d.output = "too late";
							}, ctx),
						),
					);
					return { exit: 0 };
				},
			}),
			{ closeTimeout: 20 },
		);
		await job.start({ command: "a" }, context);
		await flushed();
		await host.close(context);
		expect(errors).toEqual([{ kind: "drain_timeout", object: "app.store" }]);
		gate.resolve();
		expect(await late.promise).toMatchObject({ code: "released" });
	});

	it("may start the same job again from run (recursion): a new run", async () => {
		const ids: string[] = [];
		const { job } = await declared(Echo, () => ({
			run: async ({ text }, ctx) => {
				ids.push(ctx.jobId);
				if (text.length < 3) await job.start({ text: `${text}+` }, ctx);
				return text;
			},
		}));
		await (await job.start({ text: "a" }, context)).outcome(context);
		await flushed();
		await flushed();
		expect(new Set(ids).size).toBe(3);
	});
});
