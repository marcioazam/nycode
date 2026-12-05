// Conversation context reads: extended reads, retention across tasks, kept ranges and their freezing, timers.

import { createModels, type Message } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import {
	type ContextView,
	createRegistry,
	defineTask,
	type EntryDraft,
	type EntryId,
	type EntryRecord,
	Harness,
	MemoryStorage,
	type Storage,
} from "@nycode/durable";
import { describe, expect, it, vi } from "vitest";
import { addTask, assistant, describeMessage, system, toolResult, user } from "../../../support/harness-support.ts";
import { context } from "../../../support/session-support.ts";
import { countingSetup } from "./context-test-support.ts";

describe("conversation context", () => {
	it("extends a task's context read with only newer entries", async () => {
		const { harness, registry, root, first, scanned } = await countingSetup();
		const Reads = defineTask<Record<string, never>, { phase: "run" }, null>({
			name: "test.context-reads",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime, taskContext) => {
					const write = (draft: EntryDraft) =>
						runtime.commit(async (tx) => {
							await tx.appendEntry(root.id, draft);
							return undefined;
						}, taskContext);
					const read = async (at?: EntryId): Promise<{ view: ContextView; rows: number }> => {
						const before = scanned.rows;
						const view = await runtime.context(root.id, taskContext, at === undefined ? {} : { at });
						return { view, rows: scanned.rows - before };
					};
					const initial = await read();
					expect(initial.view).toEqual(await root.context(taskContext));

					// Three new entries: the kept range took them as they were committed, so the read scans nothing.
					await write({ kind: "message", model: [user("new")] });
					await write({ kind: "note", data: { text: "display only" } });
					await write({ kind: "message", model: [assistant("answer")] });
					const extended = await read();
					expect(extended.rows).toBe(0);
					expect(extended.view).toEqual(await root.context(taskContext));

					// A newer edit of an older entry applies to the extended range.
					await write({ kind: "edit", edits: [{ target: first.id, action: "omit" }] });
					const edited = await read();
					expect(edited.rows).toBe(0);
					expect(edited.view).toEqual(await root.context(taskContext));
					expect(edited.view.messages.map(describeMessage)).not.toContain("user:first");

					// An earlier cutoff reuses the range.
					const cutoff = await read(extended.view.entries.at(-1)!.id);
					expect(cutoff.rows).toBe(0);
					expect(cutoff.view).toEqual(extended.view);

					// A new head marker changes the range: read it whole.
					await write({ kind: "reset", head: "self", model: [user("fresh")] });
					const reset = await read();
					expect(reset.view).toEqual(await root.context(taskContext));
					expect(reset.view.messages.map(describeMessage)).toEqual(["user:fresh"]);

					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "completed", result: null } }),
						taskContext,
					);
				},
			},
			abort: async (_task, runtime, taskContext) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext);
			},
		});
		addTask(registry, Reads);
		const id = await harness.commit(
			(tx) => tx.createTask(Reads, {}, { ownership: { kind: "conversation" }, conversationId: root.id }),
			context,
		);
		harness.resume();
		const settled = await harness.waitForTask(id, context);
		expect(settled.state.outcome).toEqual({ status: "completed", result: null });
		await harness.close(context);
	});

	it("keeps a conversation's context read across its tasks and for the retention period once idle", async () => {
		let clock = 1_000;
		const { harness, registry, root, scanned } = await countingSetup({ now: () => clock });
		const rows: Record<string, number> = {};
		const read = async (name: string, load: () => Promise<ContextView>, taskContext: Context) => {
			const before = scanned.rows;
			const view = await load();
			rows[name] = scanned.rows - before;
			expect(view).toEqual(await root.context(taskContext));
		};
		const Child = defineTask<Record<string, never>, { phase: "run" }, null>({
			name: "test.context-child",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime, taskContext) => {
					await runtime.commit(async (tx) => {
						await tx.appendEntry(root.id, { kind: "message", model: [user("from child")] });
						return undefined;
					}, taskContext);
					await read("child", () => runtime.context(root.id, taskContext), taskContext);
					await runtime.commit(() => DONE, taskContext);
				},
			},
			abort: async (_task, runtime, taskContext) => {
				await runtime.commit(() => ABORTED, taskContext);
			},
		});
		const Parent = defineTask<Record<string, never>, { phase: "start" } | { phase: "after" }, null>({
			name: "test.context-parent",
			version: 1,
			initial: () => ({ phase: "start" }),
			phases: {
				start: async (_task, runtime, taskContext) => {
					await read("parent", () => runtime.context(root.id, taskContext), taskContext);
					await runtime.commit(async (tx) => {
						const child = await tx.createTask(
							Child,
							{},
							{ ownership: { kind: "task", taskId: runtime.taskId }, conversationId: root.id },
						);
						return { status: "waiting", checkpoint: { phase: "after" }, on: [child], policy: "allSettled" };
					}, taskContext);
				},
				after: async (_task, runtime, taskContext) => {
					await read("after", () => runtime.context(root.id, taskContext), taskContext);
					await runtime.commit(() => DONE, taskContext);
				},
			},
			abort: async (_task, runtime, taskContext) => {
				await runtime.commit(() => ABORTED, taskContext);
			},
		});
		const Probe = probeTask(read);
		for (const task of [Child, Parent, Probe]) addTask(registry, task);
		harness.resume();
		const options = { ownership: { kind: "conversation" }, conversationId: root.id } as const;
		const parent = await harness.commit((tx) => tx.createTask(Parent, {}, options), context);
		expect((await harness.waitForTask(parent, context)).state.outcome).toEqual(DONE.outcome);
		await root.waitForIdle(context);
		const probe = async (name: string) => {
			const id = await harness.commit((tx) => tx.createTask(Probe, { name }, options), context);
			expect((await harness.waitForTask(id, context)).state.outcome).toEqual(DONE.outcome);
			await root.waitForIdle(context);
		};
		await probe("idle");
		clock += 600_000;
		await probe("expired");
		// The Session knows the bounds, and the kept range takes each committed entry, so only a first read scans: the
		// parent's, and the probe's after the retention period, which reads the whole transcript again.
		expect(rows).toEqual({ parent: 21, child: 0, after: 0, idle: 0, expired: 22 });
		await harness.close(context);
	});

	it("derives the same view from extended reads as from whole reads", async () => {
		const { harness, registry, root } = await countingSetup();
		// Deterministic pseudo-random transcript (32-bit LCG, high bits): calls and results in any order, missing and
		// stray results, excluded stop reasons, system entries, notes, edits of earlier entries, and head markers.
		let seed = 7;
		const random = (n: number) => {
			seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
			return Math.floor((seed / 2 ** 32) * n);
		};
		const seen = new Map<string, number>();
		const count = (category: string) => seen.set(category, (seen.get(category) ?? 0) + 1);
		const Steps = defineTask<Record<string, never>, { phase: "run" }, null>({
			name: "test.context-steps",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime, taskContext) => {
					const written: EntryRecord[] = [];
					const calls: string[] = [];
					let next = 0;
					const draft = (): EntryDraft => {
						const pick = random(14);
						if (pick < 3) {
							count("user");
							return { kind: "message", model: [user(`u${next++}`)] };
						}
						if (pick < 5) {
							const ids = Array.from({ length: random(3) }, () => `c${next++}`);
							calls.push(...ids);
							const stopReason = (["aborted", "error", "deferred"] as const)[random(9)];
							count(stopReason ?? "assistant");
							return {
								kind: "message",
								model: [assistant(`a${next++}`, { calls: ids, ...(stopReason ? { stopReason } : {}) })],
							};
						}
						if (pick < 8) {
							const matched = calls.length > 0 && random(5) > 0;
							count(matched ? "result" : "stray result");
							const id = matched ? calls.splice(random(calls.length), 1)[0]! : `stray${next++}`;
							return { kind: "message", model: [toolResult(id)] };
						}
						if (pick < 9) {
							// `nycode.system` entries can be the baseline that leads the context (#10904).
							const kind = random(2) === 0 ? "nycode.system" : "message";
							count(kind === "nycode.system" ? "baseline system" : "system");
							return { kind, model: [system({ s: `v${next++}` })] };
						}
						if (pick < 10) {
							count("note");
							return { kind: "note", data: { n: next++ } };
						}
						const target = written[random(written.length)];
						if (pick < 12 && target !== undefined) {
							const omit = random(2) === 0;
							count(omit ? "omit" : "replace");
							const action = omit
								? { action: "omit" as const }
								: { action: "replace" as const, messages: [user(`r${next++}`)] };
							return { kind: "edit", edits: [{ target: target.id, ...action }] };
						}
						if (pick < 13 && target !== undefined) {
							count("head");
							return { kind: "summary", head: target.id, model: [user(`h${next++}`)] };
						}
						count("user");
						return { kind: "message", model: [user(`u${next++}`)] };
					};
					const append = (conversationId: typeof root.id) =>
						runtime.commit(async (tx) => {
							const added = 1 + random(3);
							for (let index = 0; index < added; index++) {
								written.push(await tx.appendEntry(conversationId, draft()));
							}
							return undefined;
						}, taskContext);
					for (let step = 0; step < 150; step++) {
						await append(root.id);
						const whole = await root.context(taskContext);
						expect(await runtime.context(root.id, taskContext)).toEqual(whole);
						const contributed = whole.contributions.flat();
						const first = contributed.findIndex((message) => message.role === "system");
						if (
							first > 0 &&
							whole.messages[0] === contributed[first] &&
							contributed.slice(0, first).some((message) => message.role === "assistant")
						) {
							count("baseline past assistant");
						}
						if (step % 10 === 9) {
							// Overlapping reads, one with an earlier cutoff, share the kept range.
							const at = written[random(written.length)]!.id;
							const [whole, cut] = await Promise.all([
								runtime.context(root.id, taskContext),
								runtime.context(root.id, taskContext, { at }),
							]);
							expect(whole).toEqual(await root.context(taskContext));
							expect(cut).toEqual(await root.context(taskContext, { at }));
						}
					}
					// A fork sees its parent's entries through the fork point and extends with its own.
					const fork = await root.fork(
						written[random(written.length)]!.id,
						{ ownership: { kind: "ownerless" } },
						taskContext,
					);
					for (let step = 0; step < 20; step++) {
						expect(await runtime.context(fork.id, taskContext)).toEqual(await fork.context(taskContext));
						await append(fork.id);
					}
					await runtime.commit(() => DONE, taskContext);
				},
			},
			abort: async (_task, runtime, taskContext) => {
				await runtime.commit(() => ABORTED, taskContext);
			},
		});
		addTask(registry, Steps);
		harness.resume();
		const id = await harness.commit(
			(tx) => tx.createTask(Steps, {}, { ownership: { kind: "conversation" }, conversationId: root.id }),
			context,
		);
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual(DONE.outcome);
		const categories = [
			"user",
			"assistant",
			"aborted",
			"error",
			"deferred",
			"result",
			"stray result",
			"system",
			"baseline system",
			"baseline past assistant",
			"note",
		];
		for (const category of [...categories, "omit", "replace", "head"]) expect(seen.get(category)).toBeGreaterThan(0);
		await harness.close(context);
	});

	// #10904
	it("finds the baseline among the entries an extended read adds", async () => {
		const { harness, registry, root, first, scanned } = await countingSetup();
		const Steps = defineTask<Record<string, never>, { phase: "run" }, null>({
			name: "test.context-baseline",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime, taskContext) => {
					const append = (conversationId: typeof root.id, draft: EntryDraft) =>
						runtime.commit(async (tx) => {
							await tx.appendEntry(conversationId, draft);
							return undefined;
						}, taskContext);
					const read = async (conversation: typeof root) => {
						const before = scanned.rows;
						const view = await runtime.context(conversation.id, taskContext);
						const rows = scanned.rows - before;
						expect(view).toEqual(await conversation.context(taskContext));
						return { messages: view.messages.map(describeMessage), rows };
					};

					// The cached range has answers and no system message; the baseline arrives in a later read.
					expect((await read(root)).messages[0]).toBe("user:first");
					await append(root.id, { kind: "nycode.system", model: [system({ plan: "Plan." })] });
					let read2 = await read(root);
					// Nothing: the kept range took the added entry as it was committed.
					expect(read2.rows).toBe(0);
					expect(read2.messages.slice(0, 3)).toEqual(["system:plan", "user:first", "assistant:old 0"]);

					// A system message the cached range already has keeps a later first `nycode.system` entry in place.
					const fork = await root.fork(first.id, { ownership: { kind: "ownerless" } }, taskContext);
					await append(fork.id, { kind: "message", model: [assistant("answer")] });
					await append(fork.id, { kind: "host.system", model: [system({ note: "Note." })] });
					expect((await read(fork)).messages).toEqual(["user:first", "assistant:answer", "system:note"]);
					await append(fork.id, { kind: "nycode.system", model: [system({ note: null })] });
					read2 = await read(fork);
					expect(read2.rows).toBe(0);
					expect(read2.messages).toEqual(["user:first", "assistant:answer", "system:note", "system:note"]);

					// An omitted system message still rules out a later baseline; the extended read keeps that.
					const omitted = await root.fork(first.id, { ownership: { kind: "ownerless" } }, taskContext);
					await append(omitted.id, { kind: "message", model: [assistant("answer")] });
					let host: EntryRecord | undefined;
					await runtime.commit(async (tx) => {
						host = await tx.appendEntry(omitted.id, {
							kind: "host.system",
							model: [system({ legacy: "Legacy." })],
						});
						return undefined;
					}, taskContext);
					await append(omitted.id, { kind: "edit", edits: [{ target: host!.id, action: "omit" }] });
					expect((await read(omitted)).messages).toEqual(["user:first", "assistant:answer"]);
					await append(omitted.id, { kind: "nycode.system", model: [system({ legacy: null })] });
					read2 = await read(omitted);
					expect(read2.rows).toBe(0);
					expect(read2.messages).toEqual(["user:first", "assistant:answer", "system:legacy"]);

					// A first `nycode.system` entry without a system message leaves no baseline for a later one to take.
					const empty = await root.fork(first.id, { ownership: { kind: "ownerless" } }, taskContext);
					await append(empty.id, { kind: "nycode.system" });
					await append(empty.id, { kind: "message", model: [assistant("answer")] });
					expect((await read(empty)).messages).toEqual(["user:first", "assistant:answer"]);
					await append(empty.id, { kind: "nycode.system", model: [system({ s: "Delta." })] });
					read2 = await read(empty);
					expect(read2.rows).toBe(0);
					expect(read2.messages).toEqual(["user:first", "assistant:answer", "system:s"]);
					await runtime.commit(() => DONE, taskContext);
				},
			},
			abort: async (_task, runtime, taskContext) => {
				await runtime.commit(() => ABORTED, taskContext);
			},
		});
		addTask(registry, Steps);
		harness.resume();
		const id = await harness.commit(
			(tx) => tx.createTask(Steps, {}, { ownership: { kind: "conversation" }, conversationId: root.id }),
			context,
		);
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual(DONE.outcome);
		await harness.close(context);
	});

	it("keeps returned views and kept ranges apart", async () => {
		const { harness, registry, root } = await countingSetup();
		const Mutate = defineTask<Record<string, never>, { phase: "run" }, null>({
			name: "test.context-mutate",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime, taskContext) => {
					const view = await runtime.context(root.id, taskContext);
					(view.messages as Message[]).length = 0;
					(view.entries as EntryRecord[]).pop();
					// Kept entries are frozen like MemoryStorage records.
					expect(() => {
						(view.contributions[0]![0] as { content: unknown }).content = "changed";
					}).toThrow(TypeError);
					expect(await runtime.context(root.id, taskContext)).toEqual(await root.context(taskContext));
					await runtime.commit(() => DONE, taskContext);
				},
			},
			abort: async (_task, runtime, taskContext) => {
				await runtime.commit(() => ABORTED, taskContext);
			},
		});
		addTask(registry, Mutate);
		harness.resume();
		const id = await harness.commit(
			(tx) => tx.createTask(Mutate, {}, { ownership: { kind: "conversation" }, conversationId: root.id }),
			context,
		);
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual(DONE.outcome);
		await harness.close(context);
	});

	it("freezes kept entries deeply even when storage freezes them shallowly", async () => {
		const memory = new MemoryStorage();
		// Fresh copies with only the record itself frozen; their messages stay mutable.
		const storage = new Proxy<Storage>(memory, {
			get(target, key) {
				const value: unknown = Reflect.get(target, key, target);
				if (key === "scanEntries") {
					return async (...args: Parameters<Storage["scanEntries"]>) => {
						const page = await target.scanEntries(...args);
						return { ...page, items: page.items.map((item) => Object.freeze(structuredClone(item))) };
					};
				}
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const registry = createRegistry();
		const harness = await Harness.open(storage, { models: createModels(), registry }, context);
		const root = await harness.root(context);
		await root.commit((tx) => tx.appendEntry(root.id, { kind: "message", model: [user("hello")] }), context);
		const Mutate = defineTask<Record<string, never>, { phase: "run" }, null>({
			name: "test.context-shallow",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime, taskContext) => {
					const view = await runtime.context(root.id, taskContext);
					expect(() => {
						(view.messages[0] as { content: unknown }).content = "changed";
					}).toThrow(TypeError);
					await runtime.commit(() => DONE, taskContext);
				},
			},
			abort: async (_task, runtime, taskContext) => {
				await runtime.commit(() => ABORTED, taskContext);
			},
		});
		addTask(registry, Mutate);
		harness.resume();
		const id = await harness.commit(
			(tx) => tx.createTask(Mutate, {}, { ownership: { kind: "conversation" }, conversationId: root.id }),
			context,
		);
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual(DONE.outcome);
		await harness.close(context);
	});

	it("does not keep a read that finishes after its task ended", async () => {
		const { harness, registry, root, scanned, hold } = await countingSetup({ settings: { contextRetentionMs: 0 } });
		const scans = Promise.withResolvers<void>();
		const probeStart = Promise.withResolvers<void>();
		let late: Promise<unknown> | undefined;
		const Late = defineTask<Record<string, never>, { phase: "run" }, null>({
			name: "test.context-late",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime, taskContext) => {
					hold.scan = scans.promise;
					late = runtime.context(root.id, taskContext).catch((error: unknown) => error);
					await runtime.commit(() => DONE, taskContext);
				},
			},
			abort: async (_task, runtime, taskContext) => {
				await runtime.commit(() => ABORTED, taskContext);
			},
		});
		const rows: Record<string, number> = {};
		const Probe = probeTask(async (name, load) => {
			await probeStart.promise;
			const before = scanned.rows;
			await load();
			rows[name] = scanned.rows - before;
		});
		for (const task of [Late, Probe]) addTask(registry, task);
		harness.resume();
		const options = { ownership: { kind: "conversation" }, conversationId: root.id } as const;
		const lateId = await harness.commit((tx) => tx.createTask(Late, {}, options), context);
		expect((await harness.waitForTask(lateId, context)).state.outcome).toEqual(DONE.outcome);
		// The conversation is busy again when the late read finishes; its range must not be kept.
		const probeId = await harness.commit((tx) => tx.createTask(Probe, { name: "probe" }, options), context);
		scans.resolve();
		await late;
		probeStart.resolve();
		expect((await harness.waitForTask(probeId, context)).state.outcome).toEqual(DONE.outcome);
		expect(rows).toEqual({ probe: 21 });
		await harness.close(context);
	});

	it("drops an idle conversation's context read on a timer when nothing else runs", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const { harness, registry, root, scanned } = await countingSetup({ settings: { contextRetentionMs: 1_000 } });
		const rows: Record<string, number> = {};
		const Probe = probeTask(async (name, load) => {
			const before = scanned.rows;
			await load();
			rows[name] = scanned.rows - before;
		});
		addTask(registry, Probe);
		harness.resume();
		const options = { ownership: { kind: "conversation" }, conversationId: root.id } as const;
		const probe = async (name: string) => {
			const id = await harness.commit((tx) => tx.createTask(Probe, { name }, options), context);
			expect((await harness.waitForTask(id, context)).state.outcome).toEqual(DONE.outcome);
			await root.waitForIdle(context);
		};
		const idle = vi.getTimerCount();
		await probe("first");
		expect(vi.getTimerCount()).toBe(idle + 1);
		vi.advanceTimersByTime(1_000);
		expect(vi.getTimerCount()).toBe(idle);
		await probe("second");
		expect(rows).toEqual({ first: 21, second: 21 });
		await harness.close(context);
	});

	it("drops a conversation's context read once idle with zero retention", async () => {
		const { harness, registry, root, scanned } = await countingSetup({ settings: { contextRetentionMs: 0 } });
		const rows: Record<string, number> = {};
		const Probe = probeTask(async (name, load) => {
			const before = scanned.rows;
			await load();
			rows[name] = scanned.rows - before;
		});
		addTask(registry, Probe);
		harness.resume();
		const options = { ownership: { kind: "conversation" }, conversationId: root.id } as const;
		for (const name of ["first", "second"]) {
			const id = await harness.commit((tx) => tx.createTask(Probe, { name }, options), context);
			expect((await harness.waitForTask(id, context)).state.outcome).toEqual(DONE.outcome);
			await root.waitForIdle(context);
		}
		expect(rows).toEqual({ first: 21, second: 21 });
		await harness.close(context);
	});
});

const DONE = { status: "terminal", outcome: { status: "completed", result: null } } as const;

const ABORTED = { status: "terminal", outcome: { status: "aborted" } } as const;

/** A task that reads its conversation's context once, named by its input. */
function probeTask(read: (name: string, load: () => Promise<ContextView>, taskContext: Context) => Promise<void>) {
	return defineTask<{ name: string }, { phase: "run" }, null>({
		name: "test.context-probe",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: async (task, runtime, taskContext) => {
				await read(task.input.name, () => runtime.context(runtime.conversationId, taskContext), taskContext);
				await runtime.commit(() => DONE, taskContext);
			},
		},
		abort: async (_task, runtime, taskContext) => {
			await runtime.commit(() => ABORTED, taskContext);
		},
	});
}
