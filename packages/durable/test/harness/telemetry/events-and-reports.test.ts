// Durable telemetry: entry and settlement events, runtime reports, listener and adapter failures, replay.

import { fauxAssistantMessage } from "@nycode/ai";
import { withTelemetry } from "@nycode/chord/context";
import { CodemodeSandbox } from "@nycode/codemode";
import { CompactionTask, defineTask, defineTool, GenerationTask, MemoryStorage } from "@nycode/durable";
import { obj } from "@nycode/schema";
import {
	InMemoryTelemetryContext,
	NOOP_TELEMETRY_CONTEXT,
	NOOP_TELEMETRY_METRICS,
	type TelemetryContext,
} from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { createCodemodeTool } from "../../../src/codemode/codemode.ts";
import { chatSetup, waitFor } from "../../support/chat-support.ts";
import { addHooks, addTask, addTool } from "../../support/harness-support.ts";
import { ControlledStorage, context, flush, onValue } from "../../support/session-support.ts";
import { aborted, openTasks } from "../../support/task-support.ts";
import { openTracked, toolReply } from "./telemetry-test-support.ts";

describe("Durable telemetry", () => {
	it("emits entry and settlement events only after successful storage commits", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const storage = new ControlledStorage();
		const { harness, root } = await openTracked(storage, setup, telemetry);
		await telemetry.startSpan({ name: "caller" }, async (span) => {
			const ctx = withTelemetry(span, context);
			await expect(
				root.commit(async (tx) => {
					await tx.appendEntry(root.id, { kind: "app.rolled-back", data: "private-rolled-back" });
					throw new Error("rollback");
				}, ctx),
			).rejects.toThrow("rollback");
			expect(telemetry.getSpans()[0]!.events).toEqual([]);
			const held = storage.holdCommits();
			const writing = root.commit(
				(tx) => tx.appendEntry(root.id, { kind: "app.note", data: "private-content" }),
				ctx,
			);
			await held.entered;
			expect(telemetry.getSpans()[0]!.events).toEqual([]);
			held.release();
			const entry = await writing;
			const submission = await root.commit(
				(tx) => tx.createSubmission({ conversationId: root.id, type: "write", status: "done", entry: entry.id }),
				ctx,
			);
			expect(telemetry.getSpans()[0]!.events).toEqual([
				{ name: "nycode.durable.entry", attributes: { "entry.id": entry.id, "entry.kind": "app.note" } },
				{ name: "nycode.durable.submission", attributes: { "submission.id": submission.id, status: "done" } },
			]);
		});
		await harness.close(context);
	});

	it("records internal compaction admissions as phase events without a submit span", async () => {
		const setup = chatSetup();
		setup.settings.compaction = { keepRecentTokens: 1 };
		const telemetry = new InMemoryTelemetryContext();
		const storage = new ControlledStorage();
		let held: ReturnType<ControlledStorage["holdCommits"]> | undefined;
		addHooks(setup.registry, CompactionTask, {
			beforeCompact: () => {
				held = storage.holdCommits();
				return { kind: "summary", summary: "private-summary" };
			},
		});
		const { harness, root } = await openTracked(storage, setup, telemetry);
		await root.commit(async (tx) => {
			await tx.appendEntry(root.id, {
				kind: "nycode.user",
				model: [{ role: "user", content: "old", timestamp: 1 }],
			});
			await tx.appendEntry(root.id, { kind: "nycode.assistant", model: [fauxAssistantMessage("answer")] });
		}, context);
		const id = await root.compact(undefined, context);
		await waitFor(() => held !== undefined);
		await held!.entered;
		expect(telemetry.getSpans().some((span) => span.name === "nycode.durable.submit")).toBe(false);
		expect(telemetry.getSpans().find((span) => span.attributes["task.name"] === "nycode.compaction")).toMatchObject({
			settled: false,
			events: [],
		});
		held!.release();
		await harness.waitForTask(id, context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const spans = telemetry.getSpans();
		const phase = spans.find((span) => span.attributes["task.name"] === "nycode.compaction")!;
		expect(spans.some((span) => span.name === "nycode.durable.submit")).toBe(false);
		expect(phase.events.some((event) => event.name === "nycode.durable.entry")).toBe(true);
		expect(
			phase.events.some((event) => event.name === "nycode.durable.submission" && event.attributes.status === "done"),
		).toBe(true);
		expect(JSON.stringify(spans)).not.toContain("private-summary");
		await harness.close(context);
	});

	it.each([
		"faulted",
		"failed",
		"orphaned",
	] as const)("records a fixed %s category and a bounded diagnostic", async (status) => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const message = "diagnostic ".repeat(80);
		const Task = defineTask<null, { phase: "fail" }, null>({
			name: "test.fault",
			version: 1,
			initial: () => ({ phase: "fail" }),
			phases: {
				fail: async (_task, runtime, ctx) => {
					if (status === "faulted") {
						const error = new Error(message);
						error.name = "private-exception-name";
						throw error;
					}
					await runtime.commit(
						() => ({
							status: "terminal",
							outcome:
								status === "orphaned"
									? { status, reason: message }
									: { status, error: { message, detail: "private-error-detail" } },
						}),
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
		const id = await root.commit(
			(tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" }, trace: { unknown: "carrier" } }),
			context,
		);
		const record = await harness.waitForTask(id, context);
		expect(record.state.outcome).toMatchObject(
			status === "orphaned" ? { status, reason: message } : { status, error: { message } },
		);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const span = telemetry.getSpans().find((span) => span.name === "nycode.durable.phase")!;
		expect(span).toMatchObject({ parentId: null, attributes: { outcome: "faulted" } });
		expect(span.status).toEqual({
			status: "error",
			error: { name: `task_${status}`, message: message.slice(0, 500) },
		});
		if (status === "faulted")
			expect(span.events).toContainEqual({
				name: "nycode.durable.report",
				attributes: { type: "task_faulted", reason: "threw", extension: "task:test.fault", "task.id": id },
			});
		expect(JSON.stringify(span)).not.toContain("private-exception-name");
		expect(JSON.stringify(span)).not.toContain("private-error-detail");
		expect(JSON.stringify({ attributes: span.attributes, events: span.events })).not.toContain("diagnostic");
		await harness.close(context);
	});

	it("keeps both interrupted runs and explicit abort handlers at status ok", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const reached = Promise.withResolvers<void>();
		const Task = defineTask<null, { phase: "hold" }, null>({
			name: "test.abort",
			version: 1,
			initial: () => ({ phase: "hold" }),
			phases: {
				hold: async (_task, _runtime, ctx) => {
					reached.resolve();
					await aborted(ctx.abortSignal!);
				},
			},
			abort: async (_task, runtime, ctx) => {
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "aborted", reason: "private-abort-reason" } }),
					ctx,
				);
			},
		});
		addTask(setup.registry, Task);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		const id = await root.commit((tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" } }), context);
		harness.resume();
		await reached.promise;
		await harness.abortTask(id, context);
		await harness.waitForTask(id, context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const phases = telemetry.getSpans().filter((span) => span.name === "nycode.durable.phase");
		expect(phases.map((span) => span.attributes.kind)).toEqual(["run", "abort"]);
		for (const span of phases) {
			expect(span.attributes.outcome).toBe("aborted");
			expect(span.status).toEqual({ status: "ok" });
		}
		expect(JSON.stringify(phases)).not.toContain("private-abort-reason");
		await harness.close(context);
	});

	it("mirrors runtime reports as fixed-field phase events and type-only counters", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const error = new Error("private-report-payload");
		const Task = defineTask<null, { phase: "report" }, null>({
			name: "test.report",
			version: 1,
			initial: () => ({ phase: "report" }),
			phases: {
				report: async (_task, runtime, ctx) => {
					runtime.report(error);
					runtime.report(error, { kind: "extension", extension: "reporting-extension" });
					runtime.report(error, { kind: "host", callback: "models" });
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
		const span = telemetry.getSpans().find((span) => span.name === "nycode.durable.phase")!;
		expect(span.events).toEqual([
			{
				name: "nycode.durable.report",
				attributes: { type: "task_error", extension: "task:test.report", "task.id": id },
			},
			{
				name: "nycode.durable.report",
				attributes: { type: "extension_error", extension: "reporting-extension", "task.id": id },
			},
			{ name: "nycode.durable.report", attributes: { type: "host_error", "task.id": id } },
		]);
		expect(setup.reports).toEqual([error, error, error]);
		expect(telemetry.getSpans().some((span) => span.name === "nycode.durable.report")).toBe(false);
		expect(
			telemetry
				.getMetrics()
				.filter((metric) => metric.name === "nycode.durable.reports")
				.map(({ attributes, value }) => ({ attributes, value })),
		).toEqual([
			{ attributes: { type: "task_error" }, value: 1 },
			{ attributes: { type: "extension_error" }, value: 1 },
			{ attributes: { type: "host_error" }, value: 1 },
		]);
		expect(JSON.stringify(telemetry.getSpans())).not.toContain("private-report-payload");
		await harness.close(context);
	});

	it("reports hook failures on the phase and clock failures without a phase context", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const hookError = new Error("private-hook-error");
		addHooks(
			setup.registry,
			GenerationTask,
			{
				beforeRequest: () => {
					throw hookError;
				},
			},
			"reporting-hooks",
		);
		setup.faux.setResponses([fauxAssistantMessage("answer")]);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		await (await root.submit({ type: "input", content: "input" }, context)).wait(context);
		await harness.waitForIdle(context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const request = telemetry
			.getSpans()
			.find((span) => span.name === "nycode.durable.phase" && span.attributes.phase === "request")!;
		expect(request.events).toContainEqual({
			name: "nycode.durable.report",
			attributes: {
				type: "extension_error",
				extension: "reporting-hooks",
				"task.id": request.attributes["task.id"],
			},
		});
		const clockError = new Error("private-clock-error");
		const Task = defineTask<null, { phase: "clock" }, null>({
			name: "test.clock",
			version: 1,
			initial: () => ({ phase: "clock" }),
			phases: {
				clock: async (_task, runtime, ctx) => {
					setup.now = () => {
						throw clockError;
					};
					runtime.now();
					setup.now = Date.now;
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
		const id = await root.commit((tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" } }), context);
		await harness.waitForTask(id, context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const clock = telemetry.getSpans().find((span) => span.attributes["task.name"] === "test.clock")!;
		expect(clock.events).toEqual([]);
		expect(telemetry.getSpans().some((span) => span.name === "nycode.durable.report")).toBe(false);
		expect(
			telemetry
				.getMetrics()
				.filter((metric) => metric.name === "nycode.durable.reports")
				.map((metric) => metric.attributes),
		).toEqual([{ type: "extension_error" }, { type: "host_error" }]);
		expect(setup.reports).toEqual([hookError, clockError]);
		expect(JSON.stringify(telemetry.getSpans())).not.toContain("private-hook-error");
		expect(JSON.stringify(telemetry.getSpans())).not.toContain("private-clock-error");
		await harness.close(context);
	});

	it("counts an outside-span session failure without starting a span", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const storage = new ControlledStorage();
		const { harness, root } = await openTracked(storage, setup, telemetry);
		const error = new Error("private-storage-error");
		storage.failNextCommit(error);
		await expect(root.commit((tx) => tx.appendEntry(root.id, { kind: "app.failed" }), context)).rejects.toBe(error);
		await harness.closed;
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		expect(setup.reports).toEqual([error]);
		expect(telemetry.getSpans()).toEqual([]);
		expect(JSON.stringify(telemetry.getMetrics())).not.toContain("private-storage-error");
		expect(
			telemetry
				.getMetrics()
				.filter((metric) => metric.name === "nycode.durable.reports")
				.map((metric) => metric.attributes),
		).toEqual([{ type: "storage_failed" }]);
	});

	it("counts reports raised with a NOOP span without creating a root", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		const error = new Error("private-noop-report");
		const observation = harness.observeCommits({
			advance: () => {
				throw error;
			},
			end: () => {},
		});
		await root.commit((tx) => tx.appendEntry(root.id, { kind: "app.note" }), context);
		expect(setup.reports).toEqual([error]);
		expect(telemetry.getSpans()).toEqual([]);
		expect(
			telemetry
				.getMetrics()
				.filter((metric) => metric.name === "nycode.durable.reports")
				.map((metric) => metric.attributes),
		).toEqual([{ type: "listener_error" }]);
		observation.detach();
		await harness.close(context);
	});

	it("attaches synchronous commit-listener reports to the active submission span", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		setup.faux.setResponses([fauxAssistantMessage("answer")]);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		const error = new Error("private-listener-error");
		const observation = harness.observeCommits({
			advance: (publication) => {
				if (publication.changes.some((change) => change.type === "entry" && change.value.kind === "nycode.user"))
					throw error;
			},
			end: () => {},
		});
		await (await root.submit({ type: "input", content: "input" }, context)).wait(context);
		await harness.waitForIdle(context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		expect(setup.reports).toEqual([error]);
		const span = telemetry.getSpans().find((span) => span.name === "nycode.durable.submit")!;
		expect(span.events).toContainEqual({ name: "nycode.durable.report", attributes: { type: "listener_error" } });
		expect(JSON.stringify(telemetry.getSpans())).not.toContain("private-listener-error");
		observation.detach();
		await harness.close(context);
	});

	it("preserves async listener error containment and report counting", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		setup.faux.setResponses([fauxAssistantMessage("answer")]);
		const { harness, root } = await openTracked(new MemoryStorage(), setup, telemetry);
		const failed = Promise.withResolvers<void>();
		const observation = harness.observeCommits({
			advance: (publication) => {
				if (publication.changes.some((change) => change.type === "entry" && change.value.kind === "nycode.user"))
					return failed.promise;
			},
			end: () => {},
		});
		await (await root.submit({ type: "input", content: "input" }, context)).wait(context);
		await harness.waitForIdle(context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		const error = new Error("private-async-listener-error");
		failed.reject(error);
		await waitFor(() => setup.reports.length === 1 && telemetry.getSpans().every((span) => span.settled));
		expect(setup.reports).toEqual([error]);
		expect(
			telemetry
				.getMetrics()
				.filter((metric) => metric.name === "nycode.durable.reports")
				.map((metric) => metric.attributes),
		).toEqual([{ type: "listener_error" }]);
		expect(JSON.stringify(telemetry.getSpans())).not.toContain("private-async-listener-error");
		observation.detach();
		await harness.close(context);
	});

	it("emits replay for a codemode journal result without rerunning its nested tool", async () => {
		const setup = chatSetup();
		const telemetry = new InMemoryTelemetryContext();
		const storage = new ControlledStorage();
		const sandbox = new CodemodeSandbox({ memoryLimitBytes: 64 * 1024 * 1024 });
		let runs = 0;
		let recover = false;
		const reached = Promise.withResolvers<void>();
		addTool(setup.registry, createCodemodeTool({ sandbox, models: false }));
		addTool(
			setup.registry,
			defineTool({
				name: "once",
				description: "once",
				parameters: obj({}),
				execute: async () => {
					runs++;
					return { output: [] };
				},
			}),
		);
		addTool(
			setup.registry,
			defineTool({
				name: "hold",
				description: "hold",
				replay: "safe",
				parameters: obj({}),
				execute: async (_args, _api, ctx) => {
					if (!recover) {
						reached.resolve();
						await aborted(ctx.abortSignal!);
					}
					return { output: [] };
				},
			}),
		);
		setup.faux.setResponses([
			toolReply("codemode", { code: "await tools.once({}); await tools.hold({});" }),
			fauxAssistantMessage("done"),
		]);
		let { harness } = await openTracked(storage, setup, telemetry);
		const root = await harness.root(context);
		const submission = await root.submit({ type: "input", content: "run" }, context);
		await reached.promise;
		await harness.close(context);
		recover = true;
		({ harness } = await openTracked(storage.reopen(), setup, telemetry));
		await (await harness.submission(submission.id, context))!.wait(context);
		await harness.waitForIdle(context);
		await waitFor(() => telemetry.getSpans().every((span) => span.settled));
		expect(runs).toBe(1);
		expect(
			telemetry
				.getSpans()
				.flatMap((span) => span.events)
				.filter((event) => event.name === "nycode.durable.replay"),
		).toContainEqual({ name: "nycode.durable.replay", attributes: { "tool.name": "once" } });
		await harness.close(context);
		await sandbox.close();
	});

	it("reports telemetry adapters that throw while a commit is published, and the commit stands", async () => {
		const Idle = defineTask<null, { phase: "run" }, null>({
			name: "test.telemetry-idle",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: { run: async () => {} },
			abort: async () => {},
		});
		const throwingMetric = {
			add: () => {
				throw new Error("metrics down");
			},
		};
		const telemetry: TelemetryContext = {
			...NOOP_TELEMETRY_CONTEXT,
			metrics: { ...NOOP_TELEMETRY_METRICS, upDownCounter: () => throwingMetric },
		};
		const { harness, infos } = await openTasks(new MemoryStorage(), [Idle], { telemetry });
		const root = await harness.root(context);
		const view = await root.watch(context);
		const shown: (number | undefined)[] = [];
		view.start(
			onValue(async ({ value }) => {
				shown.push(value.entries.at(-1)?.id);
			}),
		);
		const hosts: number[] = [];
		harness.observeCommits({
			advance: (publication) => {
				hosts.push(publication.seq);
			},
			end: () => {},
		});
		const failing = withTelemetry(
			{
				...NOOP_TELEMETRY_CONTEXT,
				addEvent: () => {
					throw new Error("telemetry down");
				},
			},
			context,
		);
		const { entry, task } = await root.commit(async (tx) => {
			const entry = await tx.appendEntry(root.id, { kind: "note", data: {} });
			const task = await tx.createTask(Idle, null, { ownership: { kind: "conversation" } });
			return { entry: entry.id, task };
		}, failing);
		// The entry event, then the active-task metric; the report's own event throws too and is dropped.
		expect(infos).toEqual([
			{ kind: "host_error", callback: "telemetry" },
			{ kind: "host_error", callback: "telemetry" },
		]);
		expect(hosts).toHaveLength(1);
		await flush();
		expect(shown).toEqual([entry]);
		expect((await harness.getTask(task, context))?.state.status).toBe("pending");
		await view.stop();
		await harness.close(context);
		expect(await harness.closed).toEqual({ kind: "closed" });
	});

	it("drops a report's own metric that throws, after onReport got the report", async () => {
		const throwingCounter = {
			add: () => {
				throw new Error("metrics down");
			},
		};
		const telemetry: TelemetryContext = {
			...NOOP_TELEMETRY_CONTEXT,
			metrics: { ...NOOP_TELEMETRY_METRICS, counter: () => throwingCounter },
		};
		const { harness, reports, infos } = await openTasks(new MemoryStorage(), [], { telemetry });
		const root = await harness.root(context);
		const bug = new Error("listener bug");
		harness.observeCommits({
			advance: () => {
				throw bug;
			},
			end: () => {},
		});
		await root.commit((tx) => tx.appendEntry(root.id, { kind: "note", data: {} }), context);
		// The listener runs in the commit's dispatch microtask; a throw escaping its report would be unhandled there.
		await flush();
		expect(reports).toEqual([bug]);
		expect(infos).toEqual([{ kind: "listener_error" }]);
		await harness.close(context);
		expect(await harness.closed).toEqual({ kind: "closed" });
	});
});
