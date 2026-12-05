// Durable telemetry: submit and phase spans, traces of admissions, queued inputs, steers and compaction.

import { fauxAssistantMessage } from "@nycode/ai";
import { withTelemetry } from "@nycode/chord/context";
import { CompactionTask, defineTask, defineTool, MemoryStorage, type TaskId } from "@nycode/durable";
import { obj, str } from "@nycode/schema";
import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it, vi } from "vitest";
import { chatSetup, waitFor } from "../../support/chat-support.ts";
import { addHooks, addTask, addTool } from "../../support/harness-support.ts";
import { ControlledStorage, context } from "../../support/session-support.ts";
import { aborted } from "../../support/task-support.ts";
import { withUndefinedKey } from "../../support/undefined-key.ts";
import { openTracked, toolReply } from "./telemetry-test-support.ts";

describe("Durable telemetry", () => {
	it("records content-free submit and phase spans, nested parents, checkpoints, entry events, and metrics", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		addTool(
			setup.registry,
			defineTool({
				name: "inner",
				description: "inner",
				parameters: obj({ secret: str() }),
				execute: async () => ({ output: [{ type: "text", text: "private-result" }] }),
			}),
		);
		addTool(
			setup.registry,
			defineTool({
				name: "outer",
				description: "outer",
				parameters: obj({}),
				execute: async (_args, api, ctx) => {
					await api.executeTool("inner", { secret: "private-argument" }, ctx);
					return { output: [{ type: "text", text: "private-output" }] };
				},
			}),
		);
		setup.faux.setResponses([toolReply("outer"), fauxAssistantMessage("private-answer")]);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		const submitted = await root.submit({ type: "input", content: "private-input", requestId: "dedupe" }, context);
		await submitted.wait(context);
		await harness.waitForIdle(context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const record = await submitted.status(context);
		const again = await root.submit(
			{ type: "input", content: "another-private-input", requestId: "dedupe" },
			context,
		);
		expect(await again.status(context)).toEqual(record);
		const spans = telemetry.getSpans();
		const submit = spans.find((span) => span.name === "nycode.durable.submit")!;
		expect(submit).toMatchObject({ parentId: null, attributes: { "submission.id": submitted.id, result: "placed" } });
		expect(record.trace).toEqual(submit.context);
		const phases = spans.filter((span) => span.name === "nycode.durable.phase");
		expect(phases.length).toBeGreaterThan(4);
		const requests = spans.filter((span) => span.name === "nycode.ai.request");
		expect(requests).toHaveLength(2);
		for (const request of requests)
			expect(phases.find((phase) => phase.id === request.parentId)?.attributes.phase).toBe("request");
		expect(phases[0]).toMatchObject({
			parentContext: submit.context,
			attributes: { phase: "prepare", resumed: false, outcome: "next=request" },
		});
		const outer = phases.find((span) => span.attributes["tool.name"] === "outer")!;
		const inner = phases.find((span) => span.attributes["tool.name"] === "inner")!;
		expect(inner.parentContext).toEqual(outer.context);
		expect(outer.attributes).toMatchObject({ phase: "call", outcome: "done", "tool.call_id": "call-1" });
		expect(outer.events).toContainEqual({ name: "nycode.durable.checkpoint", attributes: { phase: "execute" } });
		expect(phases.some((span) => span.attributes.outcome === "waiting")).toBe(true);
		expect(submit.events).toContainEqual({
			name: "nycode.durable.entry",
			attributes: { "entry.id": record.entry, "entry.kind": "nycode.user" },
		});
		expect(phases.flatMap((span) => span.events)).toContainEqual({
			name: "nycode.durable.submission",
			attributes: { "submission.id": submitted.id, status: "done", "answer.entry_id": record.answer },
		});
		const recorded = JSON.stringify(spans.map(({ attributes, events }) => ({ attributes, events })));
		for (const content of [
			"private-input",
			"private-answer",
			"private-output",
			"private-result",
			"private-argument",
			"secret",
			"gen_ai",
		])
			expect(recorded).not.toContain(content);
		await harness.close(context);
		const metrics = telemetry.getMetrics();
		expect(metrics.filter((metric) => metric.name === "nycode.durable.phase.duration")).toHaveLength(phases.length);
		expect(
			metrics
				.filter((metric) => metric.name === "nycode.durable.tasks.active")
				.reduce((sum, metric) => sum + metric.value, 0),
		).toBe(0);
		for (const metric of metrics.filter((metric) => metric.name.startsWith("nycode.durable.")))
			expect(Object.keys(metric.attributes).some((key) => key.includes("id"))).toBe(false);
		expect(setup.reports).toEqual([]);
	});

	it("returns admission results without re-reading records or probing root link targets", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const storage = new ControlledStorage();
		const gate = Promise.withResolvers<void>();
		const reached = Promise.withResolvers<void>();
		setup.faux.setResponses([
			async () => {
				reached.resolve();
				await gate.promise;
				return fauxAssistantMessage("first");
			},
			fauxAssistantMessage("second"),
		]);
		const { harness, root } = await openTracked(storage, setup, telemetry);
		const reads = vi.spyOn(storage, "submission");
		const inject = vi.spyOn(telemetry.propagation, "inject");
		const extract = vi.spyOn(telemetry.propagation, "extract");
		const ctx = context;
		const first = await root.submit({ type: "input", content: "first" }, ctx);
		await reached.promise;
		const second = await root.submit({ type: "input", content: "second", requestId: "queued" }, ctx);
		const duplicate = await root.submit({ type: "input", content: "ignored", requestId: "queued" }, ctx);
		expect(duplicate.id).toBe(second.id);
		expect(reads).not.toHaveBeenCalled();
		expect(inject.mock.calls.some(([target]) => target === telemetry)).toBe(false);
		expect(extract.mock.calls.some(([carrier]) => carrier === undefined)).toBe(false);
		expect(
			telemetry
				.getSpans()
				.filter((span) => span.name === "nycode.durable.submit")
				.map((span) => span.attributes.result),
		).toEqual(["placed", "queued", "queued"]);
		reads.mockRestore();
		inject.mockRestore();
		extract.mockRestore();
		gate.resolve();
		await first.wait(context);
		await second.wait(context);
		await harness.close(context);
	});

	it("inherits omitted or undefined task traces and stores no carrier for an explicit root", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const Task = defineTask<null, { phase: "finish" }, null>({
			name: "test.trace",
			version: 1,
			initial: () => ({ phase: "finish" }),
			phases: {
				finish: async (_task, runtime, ctx) => {
					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "completed", result: null } }),
						ctx,
					);
				},
			},
			abort: async (_task, runtime, ctx) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		addTask(setup.registry, Task);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		const ids = await telemetry.startSpan({ name: "creator" }, (span) =>
			root.commit(
				async (tx) => [
					await tx.createTask(Task, null, { ownership: { kind: "conversation" } }),
					await tx.createTask(
						Task,
						null,
						withUndefinedKey({ ownership: { kind: "conversation" as const } }, "trace"),
					),
					await tx.createTask(Task, null, { ownership: { kind: "conversation" }, trace: "root" }),
				],
				withTelemetry(span, context),
			),
		);
		for (const id of ids) await harness.waitForTask(id, context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const creator = telemetry.getSpans()[0]!;
		const records = await Promise.all(ids.map((id) => harness.getTask(id, context)));
		expect(records.map((record) => record!.trace)).toEqual([creator.context, creator.context, undefined]);
		const phases = telemetry.getSpans().filter((span) => span.name === "nycode.durable.phase");
		expect(phases.map((span) => span.parentContext)).toEqual([creator.context, creator.context, null]);
		await harness.close(context);
	});

	it("records checkpoints only when the running phase changes", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const Task = defineTask<null, { phase: "call" | "finish"; count: number }, null>({
			name: "test.checkpoint",
			version: 1,
			initial: () => ({ phase: "call", count: 0 }),
			phases: {
				call: async (_task, runtime, ctx) => {
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "call", count: 1 } }), ctx);
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "call", count: 2 } }), ctx);
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "finish", count: 2 } }), ctx);
				},
				finish: async (_task, runtime, ctx) => {
					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "completed", result: null } }),
						ctx,
					);
				},
			},
			abort: async (_task, runtime, ctx) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		addTask(setup.registry, Task);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		const id = await root.commit((tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" } }), context);
		await harness.waitForTask(id, context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		expect(
			telemetry
				.getSpans()
				.flatMap((span) => span.events)
				.filter((event) => event.name === "nycode.durable.checkpoint"),
		).toEqual([{ name: "nycode.durable.checkpoint", attributes: { phase: "finish" } }]);
		await harness.close(context);
	});

	it("starts each queued input's run in its admission trace and links input roots to their caller", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const gate = Promise.withResolvers<void>();
		const reached = Promise.withResolvers<void>();
		setup.faux.setResponses([
			async () => {
				reached.resolve();
				await gate.promise;
				return fauxAssistantMessage("first");
			},
			fauxAssistantMessage("second"),
		]);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		await telemetry.startSpan({ name: "caller" }, async (caller) => {
			const ctx = withTelemetry(caller, context);
			const first = await root.submit({ type: "input", content: "first" }, ctx);
			await reached.promise;
			const second = await root.submit({ type: "input", content: "second" }, ctx);
			expect((await second.status(ctx)).status).toBe("queued");
			gate.resolve();
			await first.wait(ctx);
			await second.wait(ctx);
		});
		await harness.waitForIdle(context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const spans = telemetry.getSpans();
		const caller = spans.find((span) => span.name === "caller")!;
		const submits = spans.filter((span) => span.name === "nycode.durable.submit");
		expect(submits).toHaveLength(2);
		for (const submit of submits) {
			expect(submit.parentId).toBeNull();
			expect(submit.links).toEqual([{ context: caller.context, attributes: {} }]);
			expect(
				spans.some(
					(span) =>
						span.name === "nycode.durable.phase" &&
						span.attributes.phase === "prepare" &&
						JSON.stringify(span.parentContext) === JSON.stringify(submit.context),
				),
			).toBe(true);
		}
		expect(submits[0]!.context).not.toEqual(submits[1]!.context);
		await harness.close(context);
	});

	it("links the other queued inputs to the first invocation of their shared run", async () => {
		const setup = chatSetup();
		setup.settings.followUpMode = "all";
		const telemetry = new InMemoryTelemetryContext();
		const gate = Promise.withResolvers<void>();
		const reached = Promise.withResolvers<void>();
		setup.faux.setResponses([
			async () => {
				reached.resolve();
				await gate.promise;
				return fauxAssistantMessage("first");
			},
			fauxAssistantMessage("shared"),
		]);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		const first = await root.submit({ type: "input", content: "first" }, context);
		await reached.promise;
		const second = await root.submit({ type: "input", content: "second" }, context);
		const third = await root.submit({ type: "input", content: "third" }, context);
		const secondTrace = (await second.status(context)).trace;
		const thirdTrace = (await third.status(context)).trace;
		gate.resolve();
		await first.wait(context);
		await second.wait(context);
		await third.wait(context);
		await harness.waitForIdle(context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const tasks = await harness.commit((tx) => tx.scanTasks({ kind: "nycode.generation" }, 10), context);
		expect(tasks.items[1]).toMatchObject({ trace: secondTrace, links: [thirdTrace] });
		const phases = telemetry
			.getSpans()
			.filter((span) => span.name === "nycode.durable.phase" && span.attributes["task.id"] === tasks.items[1]!.id);
		expect(phases.map((span) => span.attributes.phase)).toEqual(["prepare", "request"]);
		for (const phase of phases) expect(phase.links).toEqual([{ context: thirdTrace, attributes: {} }]);
		await harness.close(context);
	});

	it("links a steer admission to the current run without moving its work into the steer's trace", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const gate = Promise.withResolvers<void>();
		const reached = Promise.withResolvers<void>();
		addTool(
			setup.registry,
			defineTool({
				name: "hold",
				description: "hold",
				parameters: obj({}),
				execute: async () => {
					reached.resolve();
					await gate.promise;
					return { output: [] };
				},
			}),
		);
		setup.faux.setResponses([toolReply("hold"), fauxAssistantMessage("answer")]);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		const first = await root.submit({ type: "input", content: "first" }, context);
		await reached.promise;
		const run = (await harness.inspect(context)).tasks.find(
			(task) => task.record.kind === "nycode.generation",
		)!.record;
		const steer = await root.submit({ type: "input", content: "steer", whenBusy: "steer" }, context);
		const steerTrace = (await steer.status(context)).trace;
		const steerSpan = telemetry.getSpans().find((span) => span.attributes["submission.id"] === steer.id)!;
		expect(steerSpan).toMatchObject({ parentId: null, links: [{ context: run.trace, attributes: {} }] });
		gate.resolve();
		await first.wait(context);
		await steer.wait(context);
		await harness.waitForIdle(context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		expect(
			telemetry
				.getSpans()
				.filter((span) => span.name === "nycode.durable.phase")
				.some((span) => JSON.stringify(span.parentContext) === JSON.stringify(steerTrace)),
		).toBe(false);
		await harness.close(context);
	});

	it("keeps a public write admission open through commit as a child of its caller", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const storage = new ControlledStorage();
		const { harness, root } = await openTracked(storage, setup, telemetry);
		await telemetry.startSpan({ name: "caller" }, async (caller) => {
			const held = storage.holdCommits();
			const writing = root.submit(
				{ type: "write", entry: { kind: "app.note", data: "private-note" } },
				withTelemetry(caller, context),
			);
			await held.entered;
			const inFlight = telemetry.getSpans().find((span) => span.name === "nycode.durable.submit")!;
			expect(inFlight).toMatchObject({ settled: false, events: [] });
			held.release();
			const submission = await writing;
			const record = await submission.status(context);
			const span = telemetry.getSpans().find((span) => span.name === "nycode.durable.submit")!;
			expect(span).toMatchObject({
				parentContext: telemetry.getSpans()[0]!.context,
				settled: true,
				attributes: { result: "done" },
			});
			expect(record.trace).toEqual(span.context);
			expect(span.events.map((event) => event.name)).toEqual(["nycode.durable.entry", "nycode.durable.submission"]);
		});
		await harness.close(context);
	});

	it("links an input submitted inside a turn to the calling phase without parenting it", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		addTool(
			setup.registry,
			defineTool({
				name: "delegate",
				description: "delegate",
				parameters: obj({}),
				execute: async (_args, api, ctx) => {
					const child = await api.commit(
						(tx) => tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } }),
						ctx,
					);
					const conversation = (await api.conversation(child.id, ctx))!;
					await (await conversation.submit({ type: "input", content: "child" }, ctx)).wait(ctx);
					return { output: [] };
				},
			}),
		);
		setup.faux.setResponses([
			toolReply("delegate"),
			fauxAssistantMessage("child answer"),
			fauxAssistantMessage("parent answer"),
		]);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		await (await root.submit({ type: "input", content: "parent" }, context)).wait(context);
		await harness.waitForIdle(context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const spans = telemetry.getSpans();
		const tool = spans.find((span) => span.attributes["tool.name"] === "delegate")!;
		const child = spans.filter((span) => span.name === "nycode.durable.submit")[1]!;
		expect(child.parentId).toBeNull();
		expect(child.links).toEqual([{ context: tool.context, attributes: {} }]);
		await harness.close(context);
	});

	it("parents background compaction to the prepare phase that creates it", async () => {
		const setup = chatSetup({ models: [{ id: "faux-1", contextWindow: 1000, maxTokens: 100 }] });
		setup.settings.compaction = { enabled: true, reserveTokens: 300, keepRecentTokens: 150, backgroundTokens: 1000 };
		const telemetry = new InMemoryTelemetryContext();
		addHooks(setup.registry, CompactionTask, { beforeCompact: () => ({ kind: "decline" }) });
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		await root.commit(async (tx) => {
			await tx.appendEntry(root.id, {
				kind: "nycode.user",
				model: [{ role: "user", content: "x".repeat(400), timestamp: 1 }],
			});
			await tx.appendEntry(root.id, { kind: "nycode.assistant", model: [fauxAssistantMessage("y".repeat(400))] });
		}, context);
		await (await root.submit({ type: "input", content: "z".repeat(400) }, context)).wait(context);
		await harness.waitForIdle(context);
		await waitFor(() =>
			telemetry.getSpans().some((span) => span.attributes["task.name"] === "nycode.compaction" && span.settled),
		);
		const spans = telemetry.getSpans();
		const prepare = spans.find(
			(span) => span.attributes["task.name"] === "nycode.generation" && span.attributes.phase === "prepare",
		)!;
		const compaction = spans.find((span) => span.attributes["task.name"] === "nycode.compaction")!;
		expect(compaction.parentContext).toEqual(prepare.context);
		const tasks = await harness.commit((tx) => tx.scanTasks({ kind: "nycode.compaction" }, 10), context);
		expect(tasks.items[0]).toMatchObject({ background: true, trace: prepare.context });
		await harness.close(context);
	});

	it("marks only the first invocation after reopen resumed, retaining its stored parent", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const storage = new ControlledStorage();
		let recover = false;
		const reached = Promise.withResolvers<void>();
		const Task = defineTask<null, { phase: "hold" } | { phase: "finish" }, null>({
			name: "test.resume",
			version: 1,
			initial: () => ({ phase: "hold" }),
			phases: {
				hold: async (_task, runtime, ctx) => {
					if (!recover) {
						reached.resolve();
						await aborted(ctx.abortSignal!);
					}
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "finish" } }), ctx);
				},
				finish: async (_task, runtime, ctx) => {
					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "completed", result: null } }),
						ctx,
					);
				},
			},
			abort: async (_task, runtime, ctx) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		addTask(setup.registry, Task);
		let { harness, root } = await openTracked(storage, setup, telemetry);
		let id!: TaskId<null>;
		await telemetry.startSpan({ name: "creator" }, async (span) => {
			id = await root.commit(
				(tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" } }),
				withTelemetry(span, context),
			);
		});
		harness.resume();
		await reached.promise;
		const before = (await harness.getTask(id, context))!;
		await harness.close(context);
		recover = true;
		const reopenedTelemetry = new InMemoryTelemetryContext();
		({ harness, root } = await openTracked(storage.reopen(), setup, reopenedTelemetry));
		await harness.waitForTask(id, context);
		await waitFor(() => reopenedTelemetry.getSpans().every((span) => span.settled));
		const phases = [...telemetry.getSpans(), ...reopenedTelemetry.getSpans()].filter(
			(span) => span.name === "nycode.durable.phase",
		);
		expect(phases.map((span) => span.attributes.resumed)).toEqual([false, true, false]);
		expect(phases[0]!.attributes.outcome).toBe("aborted");
		expect(phases[0]!.status).toEqual({ status: "ok" });
		for (const phase of phases) expect(phase.parentContext).toEqual(before.trace);
		await harness.close(context);
		expect(
			[...telemetry.getMetrics(), ...reopenedTelemetry.getMetrics()]
				.filter((metric) => metric.name === "nycode.durable.tasks.active")
				.map((metric) => metric.value),
		).toEqual([1, -1, 1, -1]);
	});
});
