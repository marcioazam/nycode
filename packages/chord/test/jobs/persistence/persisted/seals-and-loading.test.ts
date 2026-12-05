// A seal during the reservation, the clean stop and close writer, invocations after a seal, loading.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, obj } from "../../../../src/contracts/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { defineJob } from "../../../../src/jobs/index.ts";
import { failLive } from "../../../support/hosts.ts";
import { delivered } from "../../../support/observation.ts";
import {
	attempted,
	type ImportResult,
	importOptions,
	opened,
	record,
	sleepMs,
	storeFile,
} from "./persisted-test-support.ts";

describe("a seal during the reservation (review regressions)", () => {
	it("a reservation refused at admission after the seal: the next live attempt invokes the run", async () => {
		const open = await storeFile();
		let invoked = 0;
		const jobs = await opened(await open(), async () => ({ count: ++invoked }));
		const entered = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		const commit = jobs.store.commit.bind(jobs.store);
		let commits = 0;
		// The second commit is the reservation: it reaches the store only after the seal.
		jobs.store.commit = (writes, fence, ctx) => {
			if (++commits !== 2) return commit(writes, fence, ctx);
			entered.resolve();
			return gate.promise.then(() => commit(writes, fence, ctx));
		};
		const run = await jobs.imports.start({ path: "p" }, context);
		await entered.promise;
		failLive(attempted, jobs.self, new ChordError({ code: "unavailable", message: "seal during reservation" }));
		await jobs.retry();
		gate.resolve();
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: { count: 1 } });
		expect(invoked).toBe(1);
		await jobs.close();
	});

	it("a reservation queued behind a held commit queue past the seal: the next live attempt invokes the run", async () => {
		const open = await storeFile();
		let invoked = 0;
		const jobs = await opened(await open(), async () => ({ count: ++invoked }));
		const held = Promise.withResolvers<() => void>();
		const commit = jobs.store.commit.bind(jobs.store);
		let first = true;
		// The start's commit takes the queue as it adopts (an export would): the reservation waits behind it.
		jobs.store.commit = (writes, fence, ctx) => {
			if (!first) return commit(writes, fence, ctx);
			first = false;
			const holding = {
				admit: () => fence.admit(),
				adopt: (seq: number, ids: readonly number[], rows: number) => {
					fence.adopt(seq, ids, rows);
					void jobs.store.take(() => {}).then(held.resolve);
				},
			};
			return commit(writes, holding, ctx);
		};
		const run = await jobs.imports.start({ path: "p" }, context);
		const release = await held.promise;
		await delivered();
		failLive(attempted, jobs.self, new ChordError({ code: "unavailable", message: "seal queued reservation" }));
		await jobs.retry();
		release();
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: { count: 1 } });
		expect(invoked).toBe(1);
		await jobs.close();
	});

	it("an abort joined to a reservation that commits after the seal returns marked", async () => {
		const open = await storeFile();
		const jobs = await opened(await open(), async () => ({ count: 1 }));
		const entered = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		const commit = jobs.store.commit.bind(jobs.store);
		let commits = 0;
		// The reservation's commit is admitted, then held past the seal (its continuation sees the attempt sealed).
		jobs.store.commit = (writes, fence, ctx) => {
			const committed = commit(writes, fence, ctx);
			if (++commits !== 2) return committed;
			entered.resolve();
			return committed.then(async (seq) => {
				await gate.promise;
				return seq;
			});
		};
		const run = await jobs.imports.start({ path: "p" }, context);
		await entered.promise;
		const aborting = jobs.imports.abort(run.id, context);
		await delivered();
		failLive(attempted, jobs.self, new ChordError({ code: "unavailable", message: "seal after reservation" }));
		gate.resolve();
		expect(await aborting).toBe("marked");
		await jobs.close();
	});
});

describe("the clean stop and the close writer", () => {
	it("host close writes the stopped runs back: the next start resumes them without counting", async () => {
		const open = await storeFile();
		let jobs = await opened(
			await open(),
			(_args, ctx) =>
				new Promise((_, reject) => ctx.abortSignal?.addEventListener("abort", () => reject(new Error("stopped")))),
		);
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await jobs.close();
		const reopened = await open();
		expect(await record(reopened, run.id)).toMatchObject({ phase: "stopped", restarts: 0 });
		jobs = await opened(reopened, async () => ({ count: 7 }));
		await delivered();
		await delivered();
		expect(jobs.finished).toMatchObject([{ kind: "done", result: { count: 7 } }]);
		await jobs.close();
	});

	it("a seal (a live failure) stops the run; the retry resumes it once its old invocation settled, uncounted (R3)", async () => {
		const open = await storeFile();
		let invocations = 0;
		const old = Promise.withResolvers<void>();
		const jobs = await opened(await open(), async () => {
			invocations++;
			if (invocations === 1) {
				// Ignores its signal until released.
				await old.promise;
				return { count: -1 };
			}
			return { count: invocations };
		});
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		failLive(attempted, jobs.self, new ChordError({ code: "unavailable", message: "boom" }));
		await jobs.retry();
		await delivered();
		// The retry waits for the old invocation (the drain, bounded by closeTimeout): no second run beside it.
		expect(invocations).toBe(1);
		old.resolve();
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: { count: 2 } });
		expect(jobs.finished.map(({ kind }) => kind)).toEqual(["done"]);
		await jobs.close();
	});

	it("a close writer that cannot commit leaves the records running: the next start counts a restart", async () => {
		const open = await storeFile();
		let jobs = await opened(await open(), () => new Promise(() => {}));
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await jobs.crash();
		await jobs.close();
		jobs = await opened(await open(), () => new Promise(() => {}));
		await delivered();
		expect(await record(jobs.store, run.id)).toMatchObject({ phase: "running", restarts: 1 });
		await jobs.crash();
	});
});

describe("invocations after a seal (R3, review regressions)", () => {
	/** A store object whose first invocation ignores its signal until `old` resolves, the next ones run `next`. */
	async function sealed(next: (ctx: { readonly abortSignal?: AbortSignal | undefined }) => Promise<ImportResult>) {
		const open = await storeFile();
		const old = Promise.withResolvers<void>();
		const signals: boolean[] = [];
		let invocations = 0;
		const jobs = await opened(await open(), async (_args, ctx) => {
			signals.push(ctx.abortSignal?.aborted ?? false);
			if (++invocations > 1) return next(ctx);
			await old.promise;
			const wrote = await ctx.state
				.change((draft) => {
					draft.done = 99;
				}, ctx)
				.then(
					() => "accepted",
					(error: unknown) => error,
				);
			return { count: wrote === "accepted" ? -2 : -1 };
		});
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		failLive(attempted, jobs.self, new ChordError({ code: "unavailable", message: "boom" }));
		return { jobs, run, old, signals, invocations: () => invocations };
	}

	it("an invocation replaced after the bounded drain writes nothing and records nothing", async () => {
		const current = Promise.withResolvers<void>();
		const { jobs, run, old, invocations } = await sealed(async () => {
			await current.promise;
			return { count: 2 };
		});
		await jobs.retry();
		// The drain (closeTimeout 200 ms) ends without the old invocation: the retry invokes the run again.
		await sleepMs(300);
		expect(invocations()).toBe(2);
		old.resolve();
		await delivered();
		await delivered();
		expect(jobs.finished).toEqual([]);
		expect(jobs.imports.running.value).toMatchObject([{ id: run.id, state: { done: 0 } }]);
		current.resolve();
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: { count: 2 } });
		await jobs.close();
	});

	it("a resumed invocation gets a fresh abort signal", async () => {
		const { jobs, run, old, signals } = await sealed(async () => ({ count: 1 }));
		await jobs.retry();
		old.resolve();
		await run.outcome(context);
		expect(signals).toEqual([false, false]);
		await jobs.close();
	});

	it("abort joins the resumed invocation, not the first", async () => {
		const second = Promise.withResolvers<void>();
		const { jobs, run, old } = await sealed(async () => {
			await second.promise;
			return { count: 2 };
		});
		old.resolve();
		await jobs.retry();
		await sleepMs(20);
		let settled = false;
		const aborting = jobs.imports.abort(run.id, context).then((answer) => {
			settled = true;
			return answer;
		});
		await sleepMs(50);
		expect(settled).toBe(false);
		second.resolve();
		expect(await aborting).toBe("marked");
		await jobs.close();
	});

	it("resume abandon: a run the seal stopped finishes failed { aborted, restart } without a second run", async () => {
		const open = await storeFile();
		const old = Promise.withResolvers<void>();
		let calls = 0;
		const declared = defineJob("notes.import", { ...importOptions(), persist: { resume: "abandon" } });
		const jobs = await opened(
			await open(),
			async () => {
				calls++;
				if (calls === 1) await old.promise;
				return { count: calls };
			},
			undefined,
			declared,
		);
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		failLive(attempted, jobs.self, new ChordError({ code: "unavailable", message: "boom" }));
		await jobs.retry();
		old.resolve();
		expect(await run.outcome(context)).toMatchObject({
			kind: "failed",
			error: { kind: "aborted", reason: "restart" },
		});
		expect(calls).toBe(1);
		await jobs.close();
	});
});

describe("loading (review regressions)", () => {
	it("a refused recovery commit loses nothing: the retry loads the runs again and counts the crash once", async () => {
		const open = await storeFile();
		let jobs = await opened(await open(), () => new Promise(() => {}));
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await jobs.crash();
		const store = await open();
		const refused = vi.spyOn(store, "commit").mockRejectedValueOnce(new Error("refused recovery"));
		let invocations = 0;
		jobs = await opened(store, () => {
			invocations++;
			return new Promise(() => {});
		});
		expect(jobs.errors).toContainEqual(expect.objectContaining({ kind: "activation_failed" }));
		refused.mockRestore();
		await jobs.retry();
		await delivered();
		await delivered();
		expect(invocations).toBe(1);
		expect(jobs.imports.running.value).toMatchObject([{ id: run.id }]);
		expect(await record(store, run.id)).toMatchObject({ phase: "running", restarts: 1 });
		await jobs.close();
	});

	it("a state document that fails to load fails the activation; the retry with fixed code loads the run", async () => {
		const open = await storeFile();
		const hang = (): Promise<never> => new Promise(() => {});
		const failing = { fail: true };
		const ProgressV2 = defineDocument("import.progress", {
			schema: obj({ done: int() }),
			version: 2,
			migrate: (old) => {
				if (failing.fail) throw new Error("migrate failed");
				return old as { done: number };
			},
			initial: () => ({ done: 0 }),
			persist: true,
			checkpointWhen: () => false,
		});
		let jobs = await opened(await open(), hang);
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await jobs.crash();
		jobs = await opened(
			await open(),
			hang,
			undefined,
			defineJob("notes.import", { ...importOptions(), state: ProgressV2 }),
		);
		expect(jobs.errors.map(({ kind }) => kind)).toContain("activation_failed");
		failing.fail = false;
		await jobs.retry();
		await delivered();
		expect(jobs.imports.running.value).toMatchObject([{ id: run.id, state: { done: 0 } }]);
		await jobs.close();
	});
});
