import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Context, clampMaxTokensToContext, isContextOverflow, normalizeContext } from "@nycode/ai";
import { describe, expect, it, vi } from "vitest";
import { estimateContextTokens } from "../../../../ai/src/utils/usage/estimate.ts";
import { AcpSessionStore } from "../../../src/extensions/antigravity-acp/acp/setup/session-store.ts";
import {
	PERMISSION_RESULT_KIND,
	PERMISSION_TOOL_NAME,
} from "../../../src/extensions/antigravity-acp/runtime/runtime.ts";
import { drain, model, roots, sessionInstructions, setup, tools, turn, user } from "./safety-support.ts";

// Synthetic ACP processes only: no Google account or real agent actions.
describe("permission policy and lifecycle", () => {
	it.each(["no-mode-metadata", "no-default-mode"])("refuses unconfirmed new session policy: %s", async (scenario) => {
		const { runtime, entries } = setup(scenario, "default");
		const message = await turn(runtime, [user("hello")]);
		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("did not advertise permission mode 'default'");
		expect(entries().some((entry) => entry.method === "session/prompt")).toBe(false);
	});

	it("refuses an unsupported restored mode and removes that binding record", async () => {
		const initial = setup(undefined, "default");
		const store = new AcpSessionStore(path.join(initial.root, "sessions.json"));
		const first = setup(undefined, "default", store);
		const message = await turn(first.runtime, [user("hello")]);
		expect(message.stopReason).toBe("stop");
		await first.runtime.close();
		const restored = setup("no-default-on-restore", "default", store);
		const response = await turn(restored.runtime, [user("hello"), message, user("next", 2)]);
		expect(response.errorMessage).toContain("restored session did not advertise");
		expect(restored.entries().some((entry) => entry.method === "session/prompt")).toBe(false);
		expect(store.get("safety")).toBeUndefined();
	});

	it.each([
		"no-auto-edit-mode",
		"set-mode-fails",
		"config-options-ignored-mode",
	])("closes sessions that cannot confirm a mode change: %s", async (scenario) => {
		const { runtime, entries } = setup(scenario, "default");
		const first = await turn(runtime, [user("hello")]);
		expect(first.stopReason).toBe("stop");
		await runtime.setPermissionMode("auto_edit");
		expect((await runtime.snapshot()).bindings).toBe(0);
		const second = await turn(runtime, [user("hello"), first, user("next", 2)]);
		expect(second.stopReason).toBe("error");
		expect(entries().filter((entry) => entry.method === "session/prompt")).toHaveLength(1);
	});

	it.each([
		"mode-drift",
		"config-options-mode-drift",
	])("closes a server that unexpectedly changes permission policy: %s", async (scenario) => {
		const { runtime } = setup(scenario, "default");
		const message = await turn(runtime, [user("hello")]);
		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("permission mode unexpectedly");
		await vi.waitFor(async () => expect((await runtime.snapshot()).bindings).toBe(0));
	});

	it("serializes competing mode changes on a modern server", async () => {
		const { runtime } = setup("config-options");
		await turn(runtime, [user("hello")]);
		await Promise.all([runtime.setPermissionMode("auto_edit"), runtime.setPermissionMode("default")]);
		expect((await runtime.snapshot()).processes[0]?.confirmedPermissionMode).toBe("default");
	});

	it("closes discovery still initializing and rejects late session creation", async () => {
		const { runtime, connections, entries } = setup("initialize-timeout");
		const discovery = runtime.discoverModels(undefined).catch((error: unknown) => error);
		const close = runtime.close();
		expect(runtime.close()).toBe(close);
		await close;
		expect(await discovery).toBeInstanceOf(Error);
		expect(connections[0]?.process.alive).toBe(false);
		expect(entries().some((entry) => entry.method === "session/new")).toBe(false);
	});
});

describe("early lifecycle and setup cancellation", () => {
	it.each([
		"initialize-timeout",
		"session-timeout",
	])("starts before slow %s and stays cancellable", async (scenario) => {
		const { runtime, connections, entries } = setup(scenario);
		const controller = new AbortController();
		const writer = runtime.stream(
			model,
			{ messages: [user("hello")] },
			{ sessionId: "early-start", signal: controller.signal, apiKey: "test-key" },
		);
		const iterator = writer.stream[Symbol.asyncIterator]();
		expect((await iterator.next()).value).toMatchObject({ type: "start", partial: { content: [] } });
		await vi.waitFor(() =>
			expect(
				entries().some((entry) => entry.method === (scenario === "session-timeout" ? "session/new" : "initialize")),
			).toBe(true),
		);
		controller.abort();
		const events = [];
		for (;;) {
			const next = await iterator.next();
			if (next.done) break;
			events.push(next.value);
		}
		expect(events.map((event) => event.type)).toEqual(["error"]);
		expect(writer.message.stopReason).toBe("aborted");
		expect(writer.message.content).toEqual([]);
		await vi.waitFor(() => expect(connections[0]!.process.alive).toBe(false));
	});

	it("does not start work for a pre-aborted request", async () => {
		const { runtime, connections } = setup();
		const controller = new AbortController();
		controller.abort();
		const writer = runtime.stream(model, { messages: [user("hello")] }, { signal: controller.signal });
		const events = [];
		for await (const event of writer.stream) events.push(event.type);
		expect(events).toEqual(["error"]);
		expect(connections).toHaveLength(0);
	});
});

describe("host permission mode negotiation", () => {
	const hostModes = ["default", "accept-edits", "auto", "plan"];

	it.each([undefined, "config-options"])("confirms the advertised edit-policy alias (%s)", async (scenario) => {
		const { runtime, entries } = setup(scenario, "auto_edit", undefined, { modeIds: hostModes });
		expect((await turn(runtime, [user("hello")])).stopReason).toBe("stop");
		expect(entries().find((entry) => entry.method === "session/prompt")?.mode).toBe("accept-edits");
		expect((await runtime.snapshot()).processes[0]).toMatchObject({
			confirmedPermissionMode: "auto_edit",
			confirmedAcpModeId: "accept-edits",
		});
	});

	it("does not silently substitute auto or default for yolo", async () => {
		const { runtime, entries } = setup("config-options", "yolo", undefined, { modeIds: hostModes });
		const message = await turn(runtime, [user("hello")]);
		expect(message.errorMessage).toContain("Advertised modes: default, accept-edits, auto, plan");
		expect(message.errorMessage).toContain("/antigravity-acp permissions default");
		expect(entries().some((entry) => entry.method === "session/prompt")).toBe(false);
	});

	it.each([
		undefined,
		"config-options",
	])("changes a warm session to the alias and back to default with update notifications (%s)", async (scenario) => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-warm-mode-update-"));
		roots.push(root);
		const store = new AcpSessionStore(path.join(root, "sessions.json"));
		const { runtime, connections } = setup(scenario, "default", store, { modeIds: hostModes, emitModeUpdates: true });
		await turn(runtime, [user("hello")]);
		const pid = (await runtime.snapshot()).processes[0]?.pid;
		await runtime.setPermissionMode("auto_edit");
		expect((await runtime.snapshot()).processes[0]).toMatchObject({
			pid,
			alive: true,
			confirmedPermissionMode: "auto_edit",
			confirmedAcpModeId: "accept-edits",
		});
		expect(store.get("safety")).toBeDefined();
		await runtime.setPermissionMode("default");
		expect((await runtime.snapshot()).processes[0]).toMatchObject({
			pid,
			alive: true,
			confirmedPermissionMode: "default",
			confirmedAcpModeId: "default",
		});
		expect(connections).toHaveLength(1);
	});

	it("rejects an ignored alias selection", async () => {
		const { runtime, entries } = setup("config-options-ignored-mode", "auto_edit", undefined, { modeIds: hostModes });
		expect((await turn(runtime, [user("hello")])).errorMessage).toContain("did not confirm");
		expect(entries().some((entry) => entry.method === "session/prompt")).toBe(false);
	});

	it("rejects unexpected drift away from the confirmed alias", async () => {
		const { runtime } = setup("config-options-mode-drift", "auto_edit", undefined, { modeIds: hostModes });
		expect((await turn(runtime, [user("hello")])).errorMessage).toContain("permission mode unexpectedly");
	});

	it("renegotiates restored aliases and removes unsupported saved bindings", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-alias-restore-"));
		roots.push(root);
		const store = new AcpSessionStore(path.join(root, "sessions.json"));
		const first = setup("config-options", "auto_edit", store, { modeIds: hostModes });
		const response = await turn(first.runtime, [user("hello")]);
		await first.runtime.close();
		const restored = setup("config-options", "auto_edit", store, { modeIds: hostModes });
		expect((await turn(restored.runtime, [user("hello"), response, user("next", 2)])).stopReason).toBe("stop");
		expect((await restored.runtime.snapshot()).processes[0]).toMatchObject({
			restored: true,
			confirmedAcpModeId: "accept-edits",
		});
		await restored.runtime.close();
		const unsupported = setup("config-options", "auto_edit", store, {
			modeIds: hostModes,
			restoredModeIds: ["default", "auto", "plan"],
		});
		expect((await turn(unsupported.runtime, [user("hello"), response, user("next", 2)])).errorMessage).toContain(
			"restored session did not advertise",
		);
		expect(store.get("safety")).toBeUndefined();
	});
});

describe("context size from usage_update", () => {
	it.each([
		["usage multi", false, 1076000, 0, 8192],
		["usage multi cached", false, 356000, 720000, 8192],
		["usage multi cached boundary", false, 1086000, 720000, 1],
		["usage multi cached overflow", true, 1186000, 720000, 1],
	] as const)("detects overflow from the latest context, not billed tokens: %s", async (prompt, overflow, input, cacheRead, budget) => {
		const { runtime } = setup();
		const message = await turn(runtime, [user(prompt)]);
		expect(message.stopReason).toBe("stop");
		expect(isContextOverflow(message, model.contextWindow)).toBe(overflow);
		expect(message.usage.input + message.usage.cacheRead).toBeLessThanOrEqual(message.usage.totalTokens);
		expect(estimateContextTokens([message]).usageTokens).toBe(message.usage.totalTokens);
		expect(clampMaxTokensToContext(model, normalizeContext({ messages: [message] }), model.maxTokens)).toBe(budget);
		expect((await runtime.snapshot()).metrics.totals).toMatchObject({ turns: 1, input, cacheRead, output: 4000 });
	});

	it("preserves explicit context overflow errors", async () => {
		const { runtime } = setup();
		const message = await turn(runtime, [user("usage overflow error")]);
		expect(message.stopReason).toBe("error");
		expect(isContextOverflow(message, model.contextWindow)).toBe(true);
	});

	it("reports each message's context size instead of the turn's summed usage", async () => {
		const { runtime } = setup();
		const first = await drain(
			runtime.stream(model, { tools, messages: [user("bridge usage")] }, { sessionId: "usage", apiKey: "test-key" }),
		);
		expect(first.stopReason).toBe("toolUse");
		expect(first.usage.totalTokens).toBe(1000);
		const call = first.content.find((block) => block.type === "toolCall");
		if (call?.type !== "toolCall") throw new Error("missing call");
		const final = await drain(
			runtime.stream(
				model,
				{
					tools,
					messages: [
						user("bridge usage"),
						first,
						{
							role: "toolResult",
							toolCallId: call.id,
							toolName: call.name,
							content: [{ type: "text", text: "done" }],
							isError: false,
							timestamp: 2,
						},
					],
				},
				{ sessionId: "usage", apiKey: "test-key" },
			),
		);
		expect(final.stopReason).toBe("stop");
		expect(final.usage).toMatchObject({ output: 200, totalTokens: 1800 });
		expect(isContextOverflow(final, 1800)).toBe(false);
	});

	it("removes the double-counted cache read on a single-inference prompt", async () => {
		const { runtime } = setup();
		const first = await turn(runtime, [user("usage single")]);
		expect(first.usage).toMatchObject({ input: 600, cacheRead: 400, totalTokens: 1200 });
		const second = await turn(runtime, [user("usage single"), first, user("usage single", 3)]);
		expect(second.usage).toMatchObject({ input: 600, cacheRead: 400, totalTokens: 1200 });
	});

	it.each([
		["usage single net", 1200],
		["usage single net drift", 1300],
	] as const)("does not subtract cache reads without evidence of double-counting: %s", async (prompt, expectedContext) => {
		const { runtime } = setup();
		const message = await turn(runtime, [user(prompt)]);
		expect(message.stopReason).toBe("stop");
		expect(message.usage).toMatchObject({ input: 600, cacheRead: 400, output: 200, totalTokens: expectedContext });
	});

	// Captures: https://github.com/zacbemis/pi-antigravity-acp-provider/issues/80#issuecomment-6936679859
	it.each([
		[
			"1.5.0",
			[25814, 26766, 26947],
			[
				{ input: 25400, output: 639, reasoning: 516, cacheRead: 13635 },
				{ input: 7301, output: 457, reasoning: 264, cacheRead: 71480 },
				{ input: 2307, output: 98, reasoning: 93, cacheRead: 24542 },
			],
		],
		[
			"1.4.3",
			[46697, 48600, 25630],
			[
				{ input: 28360, output: 1158, reasoning: 818, cacheRead: 57059 },
				{ input: 7185, output: 446, reasoning: 243, cacheRead: 68159 },
				{ input: 2280, output: 55, reasoning: 50, cacheRead: 23295 },
			],
		],
	] as const)("replays ACP %s captures across three turns without corrupting Pi's budget or billed cost", async (version, contexts, billed) => {
		const { runtime } = setup();
		const pricedModel = { ...model, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 } };
		const messages: Context["messages"] = [];
		for (const [index, name] of ["warm cache", "multi-step", "single inference"].entries()) {
			messages.push(user(`usage capture ${version} ${name}`, Date.now()));
			const message = await drain(
				runtime.stream(pricedModel, { messages }, { sessionId: "captured-usage", apiKey: "test-key" }),
			);
			expect(message.stopReason).toBe("stop");
			const context = contexts[index]!;
			const counters = billed[index]!;
			expect(message.usage.totalTokens).toBe(context);
			expect(message.usage.output).toBe(counters.output);
			expect(message.usage.reasoning).toBe(counters.reasoning);
			if (index === 2) {
				expect(message.usage).toMatchObject(counters);
			} else {
				// The final inference's cache split is unavailable; old ACP's used is an upper bound.
				expect(message.usage).toMatchObject({ input: context, cacheRead: 0 });
			}
			expect(isContextOverflow(message, model.contextWindow)).toBe(false);
			expect(message.usage.cost.input).toBeCloseTo(counters.input / 1_000_000, 10);
			expect(message.usage.cost.output).toBeCloseTo((counters.output * 2) / 1_000_000, 10);
			expect(message.usage.cost.cacheRead).toBeCloseTo((counters.cacheRead * 0.1) / 1_000_000, 10);
			messages.push(message);
			expect(estimateContextTokens(messages).usageTokens).toBe(context);
			// Exercise Pi's actual next-request clamp, including after a model/provider switch.
			const nextModel = { ...model, contextWindow: context + 4096 + 1000 };
			expect(clampMaxTokensToContext(nextModel, normalizeContext({ messages }), model.maxTokens)).toBe(1000);
		}
		const totals = (await runtime.snapshot()).metrics.totals;
		expect(totals.turns).toBe(3);
		for (const key of ["input", "output", "reasoning", "cacheRead"] as const) {
			expect(totals[key]).toBe(billed.reduce((sum, counters) => sum + counters[key], 0));
		}
	});

	it("keeps the prompt response usage when the agent sends no usage_update", async () => {
		// Reuses the quota fixture's "quoted" reply only because it carries prompt usage without a usage_update.
		const { runtime } = setup("quota-exhausted");
		const message = await turn(runtime, [user("quoted")], "quota");
		expect(message.usage).toMatchObject({ input: 10, output: 5, totalTokens: 15 });
	});
});

describe("slash commands", () => {
	it.each(["/usage", "/logout", "hi\n/plan x"])("never lets agy intercept the user message %j", async (content) => {
		const { runtime, entries } = setup();
		const message = await turn(runtime, [user(content)]);
		expect(message.stopReason).toBe("stop");
		expect(message.content.filter((block) => block.type === "text")).toEqual([{ type: "text", text: "Hello" }]);
		const [prompt] = entries().filter((entry) => entry.method === "session/prompt");
		const texts = (prompt!.prompt as { type: string; text?: string }[]).flatMap((block) =>
			block.type === "text" ? [block.text!] : [],
		);
		const joined = texts.join("").trim();
		expect(joined).not.toBe("/logout");
		expect(joined).not.toMatch(/^\/usage(?:\s|$)/iu);
		for (const text of texts) expect(text).not.toMatch(/(?:\s|^)\/plan(?:\s|$)/u);
	});
});

describe("session lifecycle", () => {
	it("closes only the ending session and keeps its saved record", async () => {
		const fixture = setup();
		const store = new AcpSessionStore(path.join(fixture.root, "sessions.json"));
		const { runtime, connections } = setup(undefined, "yolo", store);
		await turn(runtime, [user("a")], "A");
		const first = await turn(runtime, [user("b")], "B");

		await runtime.closeSession("A");

		await connections[0]!.process.exited;
		expect(connections[1]!.process.alive).toBe(true);
		expect(store.get("A")).toBeDefined();
		const next = await turn(runtime, [user("b"), first, user("next", 2)], "B");
		expect(next.stopReason).toBe("stop");
		expect((await runtime.snapshot()).processes[0]?.pid).toBe(connections[1]!.process.pid);
		expect(connections).toHaveLength(2);
	});

	it("aborts and waits for an in-flight turn before closing its session", async () => {
		const { runtime, connections, entries } = setup();
		const writer = runtime.stream(model, { messages: [user("hang")] }, { sessionId: "A", apiKey: "test-key" });
		const events: Array<{ type: string; reason?: string }> = [];
		const drained = (async () => {
			for await (const event of writer.stream) events.push(event);
		})();
		await vi.waitFor(() => expect(entries().some((entry) => entry.method === "session/prompt")).toBe(true));

		await runtime.closeSession("A");

		await drained;
		expect(events.at(-1)).toMatchObject({ type: "error", reason: "aborted" });
		await connections[0]!.process.exited;
		expect((await runtime.snapshot()).bindings).toBe(0);
	});

	it("keeps neither a binding nor a saved record for one-off requests", async () => {
		const fixture = setup();
		const store = new AcpSessionStore(path.join(fixture.root, "sessions.json"));
		const { runtime, connections } = setup(undefined, "yolo", store);
		const ids = [randomUUID(), randomUUID(), randomUUID()];
		for (const sessionId of ids) {
			const message = await drain(
				runtime.stream(
					model,
					{ messages: [user("summarize")] },
					{ sessionId, cacheRetention: "none", apiKey: "test-key" },
				),
			);
			expect(message.stopReason).toBe("stop");
		}

		expect((await runtime.snapshot()).bindings).toBe(0);
		for (const id of ids) expect(store.get(id)).toBeUndefined();
		await Promise.all(connections.map((connection) => connection.process.exited));
		expect(connections).toHaveLength(3);
	});

	it("resumes a one-off request's parked permission and then drops its binding", async () => {
		const { runtime, connections } = setup();
		const options = { sessionId: randomUUID(), cacheRetention: "none" as const, apiKey: "test-key" };
		const messages = [user("request permission")];
		const first = await drain(runtime.stream(model, { messages }, options));
		const call = first.content.find((block) => block.type === "toolCall");
		if (call?.type !== "toolCall") throw new Error("missing permission tool call");

		const second = await drain(
			runtime.stream(
				model,
				{
					messages: [
						...messages,
						first,
						{
							role: "toolResult",
							toolCallId: call.id,
							toolName: PERMISSION_TOOL_NAME,
							content: [{ type: "text", text: "Rejected" }],
							isError: false,
							timestamp: 2,
							details: {
								kind: PERMISSION_RESULT_KIND,
								requestId: call.id,
								optionId: "reject-once",
								cancelled: false,
							},
						},
					],
				},
				options,
			),
		);

		expect(second.stopReason).toBe("stop");
		expect(connections).toHaveLength(1);
		expect((await runtime.snapshot()).bindings).toBe(0);
	});

	it("evicts idle bindings after idleMs while preserving saved records for resume", async () => {
		const fixture = setup();
		const store = new AcpSessionStore(path.join(fixture.root, "sessions.json"));
		const { runtime, connections } = setup(undefined, "yolo", store, { idleMs: 60 });
		const first = await turn(runtime, [user("a")], "idle-a");
		expect(first.stopReason).toBe("stop");
		expect(connections[0]!.process.alive).toBe(true);

		await connections[0]!.process.exited;
		await vi.waitFor(async () => expect((await runtime.snapshot()).bindings).toBe(0));
		expect(store.get("idle-a")).toBeDefined();

		const resumed = await turn(runtime, [user("a"), first, user("next", 2)], "idle-a");
		expect(resumed.stopReason).toBe("stop");
		expect(connections).toHaveLength(2);
		expect((await runtime.snapshot()).processes[0]?.restored).toBe(true);
	});

	it("never evicts a binding with a parked Pi tool call", async () => {
		const { runtime } = setup(undefined, "yolo", undefined, { idleMs: 40 });
		const first = await drain(
			runtime.stream(
				model,
				{ tools, messages: [user("use bridge")] },
				{ sessionId: "parked-idle", apiKey: "test-key" },
			),
		);
		expect(first.stopReason).toBe("toolUse");
		await new Promise((resolve) => setTimeout(resolve, 120));
		const snapshot = await runtime.snapshot();
		expect(snapshot.bindings).toBe(1);
		expect(snapshot.processes[0]?.alive).toBe(true);
		expect(snapshot.processes[0]?.waitingForTools).toBe(1);
	});

	it("evicts the oldest idle binding when maxBindings is exceeded", async () => {
		const { runtime, connections } = setup(undefined, "yolo", undefined, { maxBindings: 2, idleMs: 60_000 });
		await turn(runtime, [user("s1")], "S1");
		await turn(runtime, [user("s2")], "S2");
		await turn(runtime, [user("s3")], "S3");

		await connections[0]!.process.exited;
		expect(connections[0]!.process.alive).toBe(false);
		expect(connections[1]!.process.alive).toBe(true);
		expect(connections[2]!.process.alive).toBe(true);
		expect((await runtime.snapshot()).bindings).toBe(2);
	});

	it("aborts a queued turn whose closeSession runs before binding creation", async () => {
		const { runtime, connections } = setup();
		let releaseMode!: () => void;
		(runtime as unknown as { modeChanges: Promise<void> }).modeChanges = new Promise<void>((resolve) => {
			releaseMode = resolve;
		});

		const pending = turn(runtime, [user("early-close")], "race-close");
		try {
			await new Promise((resolve) => setTimeout(resolve, 20));
			await runtime.closeSession("race-close");
		} finally {
			releaseMode();
		}

		const message = await pending;
		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("closed");
		expect(connections).toHaveLength(0);
		expect((await runtime.snapshot()).bindings).toBe(0);
	});

	it("never evicts an existing binding while a new turn for it is entering setup", async () => {
		const { runtime, connections } = setup(undefined, "yolo", undefined, { maxBindings: 1, idleMs: 60_000 });
		const first = await turn(runtime, [user("a")], "keep-busy");
		expect(first.stopReason).toBe("stop");

		let releaseMode!: () => void;
		(runtime as unknown as { modeChanges: Promise<void> }).modeChanges = new Promise<void>((resolve) => {
			releaseMode = resolve;
		});

		// Trigger capacity and idle eviction while "keep-busy" is between runQueued entry and setting its queue.
		const busyTurn = turn(runtime, [user("a"), first, user("b", 2)], "keep-busy");
		try {
			await new Promise((resolve) => setTimeout(resolve, 20));
			(runtime as unknown as { idleMs: number }).idleMs = 0;
			await (runtime as unknown as { evictForCapacity: () => Promise<void> }).evictForCapacity();
			await (runtime as unknown as { evictExpiredBindings: () => Promise<void> }).evictExpiredBindings();
			expect(connections[0]!.process.alive).toBe(true);
		} finally {
			releaseMode();
		}

		const second = await busyTurn;
		expect(second.stopReason).toBe("stop");
		expect(connections).toHaveLength(1);
	});
});

describe("instruction updates during continuations", () => {
	it.each([
		false,
		true,
	])("rebuilds with changed instructions instead of pretending they reached ACP (restart=%s)", async (restart) => {
		const fixture = setup();
		const store = new AcpSessionStore(path.join(fixture.root, "sessions.json"));
		const firstRuntime = setup(undefined, "yolo", store);
		const firstContext = normalizeContext({ systemPrompt: "ORIGINAL_RULE", tools, messages: [user("use bridge")] });
		const first = await drain(
			firstRuntime.runtime.stream(model, firstContext, { sessionId: "rules", apiKey: "test-key" }),
		);
		const call = first.content.find((block) => block.type === "toolCall");
		if (call?.type !== "toolCall") throw new Error("missing call");
		const context = normalizeContext({
			messages: [
				...firstContext.messages,
				first,
				{
					role: "toolResult",
					toolCallId: call.id,
					toolName: call.name,
					content: [{ type: "text", text: "completed" }],
					isError: false,
					timestamp: 2,
				},
				{ role: "system", content: "UPDATED_RULE", timestamp: 3 },
			],
		});
		const second = await drain(
			firstRuntime.runtime.stream(model, context, { sessionId: "rules", apiKey: "test-key" }),
		);
		expect(second.stopReason).toBe("stop");
		expect(store.get("rules")).toBeUndefined();
		const next = restart ? setup(undefined, "yolo", store) : firstRuntime;
		if (restart) await firstRuntime.runtime.close();
		const third = await drain(
			next.runtime.stream(model, normalizeContext({ messages: [...context.messages, second, user("next", 4)] }), {
				sessionId: "rules",
				apiKey: "test-key",
			}),
		);
		expect(third.stopReason).toBe("stop");
		// The rebuilt session carries the updated instructions; the prompt itself never replays them.
		expect(sessionInstructions(next.entries()).at(-1)).toContain("UPDATED_RULE");
		expect(
			JSON.stringify(
				next
					.entries()
					.filter((entry) => entry.method === "session/prompt")
					.at(-1)?.prompt,
			),
		).not.toContain("UPDATED_RULE");
		if (!restart) expect(firstRuntime.connections).toHaveLength(2);
	});

	it("preserves instructions arriving during a permission continuation", async () => {
		const { runtime, entries } = setup();
		const context = normalizeContext({ systemPrompt: "ORIGINAL", messages: [user("permission")] });
		const first = await drain(runtime.stream(model, context, { sessionId: "permission-rules", apiKey: "test-key" }));
		const call = first.content.find((block) => block.type === "toolCall");
		if (call?.type !== "toolCall") throw new Error("missing broker");
		const resumed = normalizeContext({
			messages: [
				...context.messages,
				first,
				{
					role: "toolResult",
					toolCallId: call.id,
					toolName: PERMISSION_TOOL_NAME,
					content: [{ type: "text", text: "Rejected" }],
					details: { kind: PERMISSION_RESULT_KIND, requestId: call.id, optionId: "reject-once", cancelled: false },
					isError: false,
					timestamp: 2,
				},
				{ role: "system", content: "NEW_RULE", timestamp: 3 },
			],
		});
		const second = await drain(runtime.stream(model, resumed, { sessionId: "permission-rules", apiKey: "test-key" }));
		expect(second.stopReason).toBe("stop");
		await drain(
			runtime.stream(model, normalizeContext({ messages: [...resumed.messages, second, user("next", 4)] }), {
				sessionId: "permission-rules",
				apiKey: "test-key",
			}),
		);
		expect(sessionInstructions(entries()).at(-1)).toContain("NEW_RULE");
	});

	it("reports oversized instructions as a stream error before spawning", async () => {
		const { runtime, connections } = setup();
		const message = await drain(
			runtime.stream(model, { systemPrompt: "x".repeat(270000), messages: [user("hello")] }),
		);
		expect(message.errorMessage).toContain("system instructions exceed");
		expect(connections).toHaveLength(0);
	});
});
