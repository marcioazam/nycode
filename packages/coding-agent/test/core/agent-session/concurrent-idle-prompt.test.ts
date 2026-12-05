import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@nycode/agent-core";
import {
	type AssistantMessage,
	type Context,
	createAssistantMessageEventStream,
	getModel,
	type Message,
} from "@nycode/ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSession } from "../../../src/core/agent-session/agent-session.ts";
import type { AgentSessionRuntime } from "../../../src/core/agent-session/agent-session-runtime.ts";
import type { AgentSessionEvent } from "../../../src/core/agent-session/agent-session-types.ts";
import { AuthStorage } from "../../../src/core/auth/auth-storage.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../../src/core/settings/settings-manager.ts";
import { runRpcMode } from "../../../src/modes/rpc/rpc-mode.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "../../session-builders/in-memory-model-registry.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "../../session-builders/session-builders.ts";

const rpcIo = vi.hoisted(() => ({
	outputLines: [] as string[],
	lineHandler: undefined as ((line: string) => void) | undefined,
}));

vi.mock("../../../src/core/lifecycle/output-guard.ts", () => ({
	flushRawStdout: vi.fn(async () => {}),
	takeOverStdout: vi.fn(),
	waitForRawStdoutBackpressure: vi.fn(async () => {}),
	writeRawStdout: (line: string) => {
		rpcIo.outputLines.push(line);
	},
}));

vi.mock("../../../src/modes/interactive/theme/theme.ts", () => ({ theme: {} }));

vi.mock("../../../src/modes/rpc/jsonl.ts", () => ({
	attachJsonlLineReader: vi.fn((_stream: NodeJS.ReadableStream, onLine: (line: string) => void) => {
		rpcIo.lineHandler = onLine;
		return () => {};
	}),
	serializeJsonLine: (value: unknown) => `${JSON.stringify(value)}\n`,
}));

interface Deferred {
	promise: Promise<void>;
	resolve: () => void;
}

function createDeferred(): Deferred {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function createAssistantMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

function extractUserTexts(messages: readonly Message[]): string[] {
	return messages
		.filter((message) => message.role === "user")
		.map((message) => {
			if (typeof message.content === "string") return message.content;
			return message.content
				.filter((part): part is { type: "text"; text: string } => part.type === "text")
				.map((part) => part.text)
				.join("\n");
		});
}

function parseOutputLines(outputLines: string[]): Array<Record<string, unknown>> {
	return outputLines
		.flatMap((line) => line.split("\n"))
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function flushMicrotasks(turns = 10): Promise<void> {
	for (let i = 0; i < turns; i++) {
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

interface ControlledStream {
	started: Deferred;
	release: Deferred;
	reply: string;
}

async function createControlledSession(options: {
	streams: ControlledStream[];
	onBeforeAgentStart?: (promptText: string) => void;
}): Promise<{
	session: AgentSession;
	runtimeHost: AgentSessionRuntime;
	events: AgentSessionEvent[];
	providerCalls: Context[];
	cleanup: () => Promise<void>;
}> {
	const tempDir = join(tmpdir(), `nycode-concurrent-prompt-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(tempDir, { recursive: true });

	const model = getModel("anthropic", "claude-haiku-4-5");
	if (!model) {
		throw new Error("Test model not found");
	}

	const providerCalls: Context[] = [];
	let callIndex = 0;

	const agent = new Agent({
		getApiKey: () => "test-key",
		initialState: {
			model,
			systemPrompt: "Test",
			tools: [],
		},
		streamFn: (_model, context) => {
			providerCalls.push({
				...context,
				messages: context.messages.slice(),
			});
			const controlled = options.streams[callIndex++];
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				stream.push({ type: "start", partial: createAssistantMessage("") });
				if (!controlled) {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("extra") });
					return;
				}
				controlled.started.resolve();
				void controlled.release.promise.then(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage(controlled.reply) });
				});
			});
			return stream;
		},
	});

	const sessionManager = SessionManager.inMemory();
	const settingsManager = SettingsManager.inMemory();
	const authStorage = AuthStorage.inMemory();
	await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));
	const modelRegistry = await createInMemoryModelRegistry(authStorage);

	const extensionsResult = options.onBeforeAgentStart
		? await createTestExtensionsResult(
				[
					(nycode) => {
						nycode.on("before_agent_start", (event) => {
							if (event.messageType === "user") {
								options.onBeforeAgentStart?.(event.prompt);
							}
						});
					},
				],
				tempDir,
			)
		: undefined;

	const session = new AgentSession({
		agent,
		sessionManager,
		settingsManager,
		cwd: tempDir,
		modelRuntime: getModelRuntime(modelRegistry),
		resourceLoader: createTestResourceLoader(extensionsResult ? { extensionsResult } : undefined),
	});

	const events: AgentSessionEvent[] = [];
	session.subscribe((event) => {
		events.push(event);
	});

	const runtimeHost = {
		session,
		newSession: vi.fn(async () => ({ cancelled: true })),
		switchSession: vi.fn(async () => ({ cancelled: true })),
		fork: vi.fn(async () => ({ cancelled: true, selectedText: "" })),
		dispose: vi.fn(async () => {}),
		setRebindSession: vi.fn(),
	} as unknown as AgentSessionRuntime;

	return {
		session,
		runtimeHost,
		events,
		providerCalls,
		cleanup: async () => {
			for (const stream of options.streams) {
				stream.release.resolve();
			}
			try {
				await session.abort();
			} catch {
				// ignore test cleanup failures
			}
			session.dispose();
			if (existsSync(tempDir)) {
				rmSync(tempDir, { recursive: true });
			}
		},
	};
}

describe("AgentSession concurrent idle prompt safety (S01B0-001)", () => {
	const cleanups: Array<() => Promise<void>> = [];

	beforeEach(() => {
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
	});

	afterEach(async () => {
		while (cleanups.length > 0) {
			await cleanups.pop()?.();
		}
		vi.restoreAllMocks();
	});

	it("rejects the second concurrent idle prompt without clearing the first run's streaming state or emitting premature agent_settled", async () => {
		const firstStream: ControlledStream = {
			started: createDeferred(),
			release: createDeferred(),
			reply: "reply-a",
		};
		const beforeAgentStartPrompts: string[] = [];
		const ctx = await createControlledSession({
			streams: [firstStream],
			onBeforeAgentStart: (promptText) => beforeAgentStartPrompts.push(promptText),
		});
		cleanups.push(ctx.cleanup);

		const aDispositions: string[] = [];
		const bDispositions: string[] = [];

		// Issue both prompts in the same tick while idle
		const a = ctx.session.prompt("a", { preflightResult: (d) => aDispositions.push(d) });
		const b = ctx.session.prompt("b", { preflightResult: (d) => bDispositions.push(d) });

		await expect(b).rejects.toThrow(
			"Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
		);
		await firstStream.started.promise;
		await flushMicrotasks();

		// While 'a' is still streaming, the losing call must NOT have cleared streaming state or settled the session
		expect(ctx.session.isStreaming).toBe(true);
		expect(ctx.events.filter((e) => e.type === "agent_settled")).toHaveLength(0);
		expect(beforeAgentStartPrompts).toEqual(["a"]);
		expect(aDispositions).toEqual(["started"]);
		expect(bDispositions).toEqual([]);
		expect(ctx.providerCalls).toHaveLength(1);
		expect(extractUserTexts(ctx.providerCalls[0]!.messages)).toEqual(["a"]);

		firstStream.release.resolve();
		await a;

		expect(ctx.session.isStreaming).toBe(false);
		expect(ctx.events.filter((e) => e.type === "agent_settled")).toHaveLength(1);
		expect(ctx.providerCalls).toHaveLength(1);
		expect(extractUserTexts(ctx.providerCalls[0]!.messages)).toEqual(["a"]);
	});

	it("queues the second concurrent idle prompt when streamingBehavior is followUp", async () => {
		const firstStream: ControlledStream = {
			started: createDeferred(),
			release: createDeferred(),
			reply: "reply-a",
		};
		const secondStream: ControlledStream = {
			started: createDeferred(),
			release: createDeferred(),
			reply: "reply-b",
		};
		const ctx = await createControlledSession({
			streams: [firstStream, secondStream],
		});
		cleanups.push(ctx.cleanup);

		const aDispositions: string[] = [];
		const bDispositions: string[] = [];

		const a = ctx.session.prompt("a", { preflightResult: (d) => aDispositions.push(d) });
		const b = ctx.session.prompt("b", {
			streamingBehavior: "followUp",
			preflightResult: (d) => bDispositions.push(d),
		});

		await b;
		await firstStream.started.promise;
		await flushMicrotasks();

		expect(aDispositions).toEqual(["started"]);
		expect(bDispositions).toEqual(["queued"]);
		expect(ctx.session.isStreaming).toBe(true);
		expect(ctx.events.filter((e) => e.type === "agent_settled")).toHaveLength(0);
		expect(ctx.providerCalls).toHaveLength(1);
		expect(extractUserTexts(ctx.providerCalls[0]!.messages)).toEqual(["a"]);

		firstStream.release.resolve();
		await secondStream.started.promise;
		expect(ctx.session.isStreaming).toBe(true);
		expect(ctx.events.filter((e) => e.type === "agent_settled")).toHaveLength(0);
		expect(ctx.providerCalls).toHaveLength(2);
		expect(extractUserTexts(ctx.providerCalls[1]!.messages)).toEqual(["a", "b"]);

		secondStream.release.resolve();
		await a;

		expect(ctx.session.isStreaming).toBe(false);
		expect(ctx.events.filter((e) => e.type === "agent_settled")).toHaveLength(1);
	});

	it("handles two back-to-back RPC prompt commands while idle without corrupting streaming state", async () => {
		const firstStream: ControlledStream = {
			started: createDeferred(),
			release: createDeferred(),
			reply: "rpc-reply-a",
		};
		const ctx = await createControlledSession({
			streams: [firstStream],
		});
		cleanups.push(ctx.cleanup);

		void runRpcMode(ctx.runtimeHost);
		await flushMicrotasks();
		expect(rpcIo.lineHandler).toBeDefined();

		// Send two RPC prompt commands synchronously without awaiting responses
		rpcIo.lineHandler!(JSON.stringify({ id: "p1", type: "prompt", message: "a" }));
		rpcIo.lineHandler!(JSON.stringify({ id: "p2", type: "prompt", message: "b" }));

		await firstStream.started.promise;
		await flushMicrotasks();

		const recordsWhileStreaming = parseOutputLines(rpcIo.outputLines);
		const p1Responses = recordsWhileStreaming.filter(
			(r) => r.type === "response" && r.command === "prompt" && r.id === "p1",
		);
		const p2Responses = recordsWhileStreaming.filter(
			(r) => r.type === "response" && r.command === "prompt" && r.id === "p2",
		);

		expect(p1Responses).toHaveLength(1);
		expect(p1Responses[0]).toMatchObject({ success: true, data: { disposition: "started" } });
		expect(p2Responses).toHaveLength(1);
		expect(p2Responses[0]).toMatchObject({
			success: false,
			error: expect.stringContaining("Agent is already processing"),
		});
		expect(ctx.session.isStreaming).toBe(true);
		expect(recordsWhileStreaming.filter((r) => r.type === "agent_settled")).toHaveLength(0);
		expect(ctx.providerCalls).toHaveLength(1);
		expect(extractUserTexts(ctx.providerCalls[0]!.messages)).toEqual(["a"]);

		firstStream.release.resolve();
		await flushMicrotasks(20);

		const finalRecords = parseOutputLines(rpcIo.outputLines);
		expect(ctx.session.isStreaming).toBe(false);
		expect(finalRecords.filter((r) => r.type === "agent_settled")).toHaveLength(1);
	});
});
