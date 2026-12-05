// Deferred state, and GC of persisted jobs.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../../src/context/index.ts";
import { arr, int, obj } from "../../../../src/contracts/index.ts";
import { MAX_PENDING_OPS } from "../../../../src/delta/pending.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { defineJob, type RunState } from "../../../../src/jobs/index.ts";
import { JobRun } from "../../../../src/jobs/runs/run.ts";
import { delivered, expectCollected, instancesOf } from "../../../support/observation.ts";
import { attempted, type Import, importOptions, opened, stateRevisions, storeFile } from "./persisted-test-support.ts";

describe("deferred state (D8)", () => {
	it("is adopted at once, held, and stored with the outcome", async () => {
		const open = await storeFile();
		const gate = Promise.withResolvers<void>();
		let seen: number | undefined;
		const jobs = await opened(await open(), async (_args, ctx) => {
			await ctx.state.change(
				(draft) => {
					draft.done = 1;
				},
				ctx,
				{
					persistence: { kind: "deferred", withinMs: Infinity },
				},
			);
			seen = ctx.state.value.done;
			await gate.promise;
			return { count: 1 };
		});
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		expect(seen).toBe(1);
		const state = await jobs.store.read(
			(executor) =>
				executor.all(
					"SELECT r.kind FROM chord_revisions r JOIN chord_documents d ON d.id = r.document_id WHERE d.namespace = 'chord.job-states'",
				),
			context,
		);
		expect(state).toEqual([{ kind: "base" }]);
		gate.resolve();
		expect(await run.outcome(context)).toMatchObject({ state: { done: 1 } });
		await jobs.close();
	});

	it("merges held ops into the next immediate change: one delta on the stored revision", async () => {
		const open = await storeFile();
		const gate = Promise.withResolvers<void>();
		const jobs = await opened(await open(), async (_args, ctx) => {
			const deferred = { persistence: { kind: "deferred", withinMs: Infinity } } as const;
			await ctx.state.change(
				(draft) => {
					draft.done = 1;
				},
				ctx,
				deferred,
			);
			await ctx.state.change(
				(draft) => {
					draft.done = 2;
				},
				ctx,
				deferred,
			);
			await ctx.state.change((draft) => {
				draft.done = 3;
			}, ctx);
			await gate.promise;
			return { count: 3 };
		});
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await delivered();
		const revisions = await jobs.store.read(
			(executor) =>
				executor.all<{ kind: string; content: string }>(
					"SELECT r.kind, r.content FROM chord_revisions r JOIN chord_documents d ON d.id = r.document_id WHERE d.namespace = 'chord.job-states' ORDER BY r.seq",
				),
			context,
		);
		expect(revisions.map(({ kind, content }) => [kind, JSON.parse(content)])).toEqual([
			["base", { done: 0 }],
			[
				"delta",
				// The held sets of one leaf folded (`PendingOps`), then the change's own.
				[
					["s", ["done"], 2],
					["s", ["done"], 3],
				],
			],
		]);
		gate.resolve();
		await run.outcome(context);
		await jobs.close();
	});

	it("folds held writes: 100 sets of one leaf keep one op; past the pending bound the next change stores a base", async () => {
		const open = await storeFile();
		const store = await open();
		const changed = Promise.withResolvers<void>();
		const deferred = { persistence: { kind: "deferred", withinMs: Infinity } } as const;
		const jobs = await opened(store, async (_args, ctx) => {
			for (let n = 1; n <= 100; n++) {
				await ctx.state.change(
					(draft) => {
						draft.done = n;
					},
					ctx,
					deferred,
				);
			}
			await ctx.state.change((draft) => {
				draft.done = 101;
			}, ctx);
			changed.resolve();
			return new Promise(() => {});
		});
		await jobs.imports.start({ path: "a" }, context);
		await changed.promise;
		expect((await stateRevisions(store)).at(-1)).toEqual([
			"delta",
			[
				["s", ["done"], 100],
				["s", ["done"], 101],
			],
		]);
		await jobs.close();
	});

	it("an overflow of held ops stores the next change as a base", async () => {
		const open = await storeFile();
		const store = await open();
		const Items = defineDocument("import.progress", {
			schema: obj({ done: int(), items: arr(int()) }),
			version: 1,
			initial: () => ({ done: 0, items: new Array<number>(MAX_PENDING_OPS + 2).fill(0) }),
			persist: true,
			checkpointWhen: () => false,
		});
		const declared = defineJob("notes.import", { ...importOptions(), state: Items });
		const changed = Promise.withResolvers<void>();
		const deferred = { persistence: { kind: "deferred", withinMs: Infinity } } as const;
		// The declaration's state type differs from `Import`'s; this run writes only `Items`' shape.
		const jobs = await opened(
			store,
			async (_args, ctx) => {
				const state = ctx.state as unknown as RunState<{ done: number; items: number[] }>;
				// One leaf each: nothing folds, and the queue passes its bound.
				for (let n = 0; n <= MAX_PENDING_OPS; n++) {
					await state.change(
						(draft) => {
							draft.items[n] = 1;
						},
						ctx,
						deferred,
					);
				}
				await state.change((draft) => {
					draft.done = 1;
				}, ctx);
				changed.resolve();
				return new Promise(() => {});
			},
			undefined,
			declared as unknown as typeof Import,
		);
		await jobs.imports.start({ path: "a" }, context);
		await changed.promise;
		// A new base prunes the older revisions (`history: none`): the start's base is gone.
		expect(await stateRevisions(store)).toEqual([["base", expect.objectContaining({ done: 1 })]]);
		await jobs.close();
		// A ceiling, not a latency bound: 10,001 changes take ~0.8 s alone and passed 5 s under the full ./test.sh load.
	}, 60_000);

	it("is stored by the close writer at a clean stop, and after withinMs by the object's timer", async () => {
		const open = await storeFile();
		let jobs = await opened(await open(), async (_args, ctx) => {
			await ctx.state.change(
				(draft) => {
					draft.done = 4;
				},
				ctx,
				{ persistence: { kind: "deferred", withinMs: Infinity } },
			);
			return new Promise(() => {});
		});
		await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await delivered();
		await jobs.close();
		jobs = await opened(await open(), async (_args, ctx) => {
			expect(ctx.state.value).toEqual({ done: 4 });
			await ctx.state.change(
				(draft) => {
					draft.done = 5;
				},
				ctx,
				{ persistence: { kind: "deferred", withinMs: 10 } },
			);
			return new Promise(() => {});
		});
		await new Promise((resolve) => setTimeout(resolve, 60));
		await jobs.crash();
		jobs = await opened(await open(), async (_args, ctx) => {
			expect(ctx.state.value).toEqual({ done: 5 });
			return { count: 0 };
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(jobs.finished).toMatchObject([{ kind: "done", state: { done: 5 } }]);
		await jobs.close();
	});

	it("refuses a negative withinMs", async () => {
		const open = await storeFile();
		let refused: unknown;
		const jobs = await opened(await open(), async (_args, ctx) => {
			refused = await ctx.state
				.change(() => {}, ctx, { persistence: { kind: "deferred", withinMs: -1 } })
				.catch((error: unknown) => error);
			return { count: 0 };
		});
		const run = await jobs.imports.start({ path: "a" }, context);
		await run.outcome(context);
		expect(refused).toMatchObject({ code: "invalid", reason: "args" });
		await jobs.close();
	});
});

describe("GC", () => {
	const runs = instancesOf(JobRun, "entryFor");

	it("settled runs, cancelled abort waits, and an ended object with a held change and its timer are collected", async () => {
		const open = await storeFile();
		/** Runs one settled run and leaves one held change behind a closed host: what must be collected. */
		const ended = async (): Promise<WeakRef<object>[]> => {
			// Earlier tests leave crashed hosts behind: only this one's objects and runs count.
			runs.splice(0);
			attempted.splice(0);
			const jobs = await opened(await open(), async (_args, ctx) => {
				await ctx.state.change(
					(draft) => {
						draft.done = 1;
					},
					ctx,
					{ persistence: { kind: "deferred", withinMs: 60_000 } },
				);
				return new Promise(() => {});
			});
			const settled = await jobs.abandoned.start({ path: "a" }, context);
			await settled.outcome(context);
			await jobs.imports.start({ path: "b" }, context);
			await delivered();
			await delivered();
			const refs = [...runs.splice(0), ...attempted.splice(0)];
			await jobs.close();
			return refs;
		};
		await expectCollected(...(await ended()));
		const hanging = await opened(await open(), () => new Promise(() => {}));
		const run = await hanging.imports.start({ path: "c" }, context);
		await delivered();
		const cancel = withCancel(context);
		let waiting: Promise<unknown> | undefined = hanging.imports.abort(run.id, cancel.context).catch(() => {});
		const waitRef = new WeakRef(waiting);
		await delivered();
		cancel.cancel();
		await waiting;
		waiting = undefined;
		await expectCollected(waitRef);
		await hanging.close();
	});
});
