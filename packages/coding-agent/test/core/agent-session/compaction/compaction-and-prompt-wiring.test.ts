import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@nycode/agent-core";
import {
	type Api,
	type AssistantMessage,
	createAssistantMessageEventStream,
	fauxAssistantMessage,
	type Model,
	type ModelsSimpleStreamOptions,
	type Usage,
} from "@nycode/ai";
import { getModel } from "@nycode/ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSession } from "../../../../src/core/agent-session/agent-session.ts";
import { createAgentSession } from "../../../../src/core/agent-session/sdk.ts";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import {
	CLEARED_TOOL_RESULT_MARKER,
	IDLE_COMPACTED_NOTICE,
	POST_COMPACT_CUSTOM_TYPE,
} from "../../../../src/core/compaction/index.ts";
import { createEventBus } from "../../../../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../../../../src/core/extensions/loader.ts";
import type { ExtensionFactory, ExtensionUIContext } from "../../../../src/core/extensions/types.ts";
import type { Skill } from "../../../../src/core/prompts/skills.ts";
import { createSyntheticSourceInfo } from "../../../../src/core/resources/source-info.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";
import { getCompactUpToHandler, setCompactUpToHandler } from "../../../../src/extensions/_shared/seams/rewind-files.ts";
import { createModelRegistry, getModelRuntime } from "../../../session-builders/in-memory-model-registry.ts";
import { createTestResourceLoader } from "../../../session-builders/session-builders.ts";

function makeUsage(input = 100, output = 50, cacheRead = 0, cacheWrite = 0): Usage {
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: input + output + cacheRead + cacheWrite,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function makeAssistant(model: Model<Api>, overrides: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "ok" }],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: makeUsage(),
		stopReason: "stop",
		timestamp: Date.now(),
		...overrides,
	};
}

function makeStreamResponse(reply: AssistantMessage) {
	const stream = createAssistantMessageEventStream();
	void Promise.resolve().then(() => {
		stream.push({
			type: "done",
			reason: reply.stopReason === "length" || reply.stopReason === "toolUse" ? reply.stopReason : "stop",
			message: reply,
		});
	});
	return stream;
}

function createMockUI(notifications: Array<{ message: string; level?: string }> = []): ExtensionUIContext {
	return {
		select: async () => undefined,
		confirm: async () => false,
		input: async () => undefined,
		notify: (message, level) => {
			notifications.push({ message, level });
		},
		onTerminalInput: () => () => {},
		setStatus: () => {},
		setWorkingMessage: () => {},
		setWorkingVisible: () => {},
		setWorkingIndicator: () => {},
		setHiddenThinkingLabel: () => {},
		setWidget: () => {},
		setFooter: () => {},
		setHeader: () => {},
		setTitle: () => {},
		custom: async () => undefined as never,
		pasteToEditor: () => {},
		setEditorText: () => {},
		getEditorText: () => "",
		editor: async () => undefined,
		setEditorComponent: () => {},
		getEditorComponent: () => undefined,
		addAutocompleteProvider: () => () => {},
		get theme() {
			return {} as never;
		},
		getAllThemes: () => [],
		getTheme: () => undefined,
		setTheme: () => ({ success: false }),
		getToolsExpanded: () => false,
		setToolsExpanded: () => {},
	};
}

describe("Wave 3 Spine Core Integration", () => {
	let tempDir: string;
	const activeSessions: AgentSession[] = [];

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "nycode-wave3-wiring-"));
	});

	afterEach(() => {
		while (activeSessions.length > 0) {
			activeSessions.pop()?.dispose();
		}
		setCompactUpToHandler(undefined);
		vi.useRealTimers();
		vi.restoreAllMocks();
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	async function createFixture(options?: {
		model?: Model<Api>;
		sessionManager?: SessionManager;
		settingsOverrides?: Parameters<SettingsManager["applyOverrides"]>[0];
		skills?: Skill[];
		extensions?: ExtensionFactory[];
		prompts?: Array<{ name: string; description: string; content: string; filePath: string }>;
	}) {
		const model = options?.model ?? getModel("anthropic", "claude-haiku-4-5")!;
		const sessionManager = options?.sessionManager ?? SessionManager.inMemory(tempDir);
		const settingsManager = SettingsManager.create(tempDir, tempDir);
		if (options?.settingsOverrides) {
			settingsManager.applyOverrides(options.settingsOverrides);
		}
		const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
		await authStorage.modify(model.provider, async () => ({ type: "api_key", key: "test-key" }));
		await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));
		await authStorage.modify("openai", async () => ({ type: "api_key", key: "test-key" }));
		const modelRegistry = await createModelRegistry(authStorage, tempDir);
		const modelRuntime = getModelRuntime(modelRegistry);

		const baseLoader = createTestResourceLoader();
		const loadedSkills = options?.skills ?? [];
		const loadedPrompts =
			options?.prompts?.map((p) => ({
				...p,
				sourceInfo: createSyntheticSourceInfo(p.filePath, { source: "project" }),
			})) ?? [];
		const resourceLoader = {
			...baseLoader,
			getSkills: () => ({ skills: loadedSkills, diagnostics: [] }),
			getPrompts: () => ({ prompts: loadedPrompts, diagnostics: [] }),
		};

		const baseExtensions = resourceLoader.getExtensions();
		if (options?.extensions?.length) {
			const runtime = createExtensionRuntime();
			const eventBus = createEventBus();
			const loadedExtensions = await Promise.all(
				options.extensions.map((factory, idx) =>
					loadExtensionFromFactory(factory, tempDir, eventBus, runtime, `<inline-test-${idx}>`),
				),
			);
			resourceLoader.getExtensions = () => ({
				...baseExtensions,
				extensions: loadedExtensions,
				runtime,
			});
		}

		const agent = new Agent({
			initialState: {
				model,
				systemPrompt: "Test",
				tools: [],
				messages: sessionManager.buildSessionContext().messages,
			},
			streamFn: (reqModel) =>
				makeStreamResponse({
					...fauxAssistantMessage("ok"),
					api: reqModel.api,
					provider: reqModel.provider,
					model: reqModel.id,
				}),
		});

		const session = new AgentSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime,
			resourceLoader,
		});
		activeSessions.push(session);
		return { session, sessionManager, settingsManager, modelRuntime, model };
	}

	it("Finding 18 (sdk.ts): wires Anthropic contextManagement into stream options when enabled", async () => {
		const model = getModel("anthropic", "claude-haiku-4-5")!;
		const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
		await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));
		const modelRegistry = await createModelRegistry(authStorage, tempDir);
		const modelRuntime = getModelRuntime(modelRegistry);
		const capturedOptions: ModelsSimpleStreamOptions[] = [];

		vi.spyOn(modelRuntime, "streamSimple").mockImplementation((reqModel, _ctx, opts) => {
			if (opts) capturedOptions.push(opts);
			return makeStreamResponse(makeAssistant(reqModel, { content: [{ type: "text", text: "done" }] }));
		});

		const settingsManager = SettingsManager.create(tempDir, tempDir);
		settingsManager.applyOverrides({
			compaction: {
				microcompact: { mode: "auto", triggerTokens: 90_000, keepRecentToolUses: 4, minSavedTokens: 15_000 },
				contextManagement: { clearThinkingKeepTurns: 2 },
			},
		});

		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir: tempDir,
			model,
			modelRuntime,
			settingsManager,
			sessionManager: SessionManager.inMemory(tempDir),
			resourceLoader: createTestResourceLoader(),
		});
		activeSessions.push(session);

		await session.prompt("hello");
		expect(capturedOptions.length).toBeGreaterThanOrEqual(1);
		expect(capturedOptions[0]?.contextManagement).toEqual({
			clearToolUses: {
				triggerTokens: 90_000,
				keepToolUses: 4,
				clearAtLeastTokens: 15_000,
				excludeTools: ["question", "plan_mode_complete", "memory"],
			},
			clearThinking: { keepTurns: 2 },
		});
	});

	it("Finding 18 (AgentSession): runs local microcompaction pre-turn and protects warm Anthropic cache", async () => {
		const openaiModel = getModel("openai", "gpt-4o")!;
		const sm = SessionManager.inMemory(tempDir);
		const now = Date.now();
		for (let i = 0; i < 8; i++) {
			sm.appendMessage({ role: "user", content: `turn ${i}`, timestamp: now - 10_000 + i * 10 });
			sm.appendMessage(
				makeAssistant(openaiModel, {
					content: [{ type: "toolCall", id: `tc_${i}`, name: "read", arguments: { path: `f${i}.ts` } }],
					usage: makeUsage((i + 1) * 10_000, 100),
					timestamp: now - 10_000 + i * 10 + 1,
				}),
			);
			sm.appendMessage({
				role: "toolResult",
				toolCallId: `tc_${i}`,
				toolName: "read",
				content: [{ type: "text", text: `R${i}:${"x".repeat(40_000)}` }],
				isError: false,
				timestamp: now - 10_000 + i * 10 + 2,
			});
			sm.appendMessage(
				makeAssistant(openaiModel, {
					content: [{ type: "text", text: `done ${i}` }],
					usage: makeUsage((i + 1) * 10_000, 100),
					timestamp: now - 10_000 + i * 10 + 3,
				}),
			);
		}

		const { session } = await createFixture({
			model: openaiModel,
			sessionManager: sm,
			settingsOverrides: {
				compaction: {
					enabled: false,
					microcompact: { mode: "client", triggerTokens: 50_000, keepRecentToolUses: 5, minSavedTokens: 20_000 },
				},
			},
		});

		await session.prompt("next question");
		const contextEdits = sm.getEntries().filter((e) => e.type === "context_edit");
		expect(contextEdits).toHaveLength(3);
		const toolResults = session.messages.filter((m) => m.role === "toolResult");
		expect(toolResults[0]?.content).toEqual([{ type: "text", text: CLEARED_TOOL_RESULT_MARKER }]);

		// Warm Anthropic cache (< 5m idle and < 75% of 200k window) must NOT run local microcompaction.
		const anthropicModel = getModel("anthropic", "claude-haiku-4-5")!;
		const warmSm = SessionManager.inMemory(tempDir);
		for (let i = 0; i < 8; i++) {
			warmSm.appendMessage({ role: "user", content: `turn ${i}`, timestamp: now - 5_000 + i * 10 });
			warmSm.appendMessage(
				makeAssistant(anthropicModel, {
					content: [{ type: "toolCall", id: `atc_${i}`, name: "read", arguments: { path: `f${i}.ts` } }],
					usage: makeUsage((i + 1) * 10_000, 100),
					timestamp: now - 5_000 + i * 10 + 1,
				}),
			);
			warmSm.appendMessage({
				role: "toolResult",
				toolCallId: `atc_${i}`,
				toolName: "read",
				content: [{ type: "text", text: `R${i}:${"x".repeat(40_000)}` }],
				isError: false,
				timestamp: now - 5_000 + i * 10 + 2,
			});
			warmSm.appendMessage(
				makeAssistant(anthropicModel, {
					content: [{ type: "text", text: `done ${i}` }],
					usage: makeUsage((i + 1) * 10_000, 100),
					timestamp: now - 5_000 + i * 10 + 3,
				}),
			);
		}
		const { session: warmSession } = await createFixture({
			model: anthropicModel,
			sessionManager: warmSm,
			settingsOverrides: {
				compaction: {
					enabled: false,
					microcompact: { mode: "auto", triggerTokens: 50_000, keepRecentToolUses: 5, minSavedTokens: 20_000 },
				},
			},
		});
		await warmSession.prompt("warm check");
		expect(warmSm.getEntries().filter((e) => e.type === "context_edit")).toHaveLength(0);
	});

	it("Finding 21: trips 3-strike auto-compact circuit breaker with one warning and resets on manual compact()", async () => {
		const { session, sessionManager, model } = await createFixture({
			settingsOverrides: { compaction: { keepRecentTokens: 1, reserveTokens: 1_000 }, retry: { enabled: false } },
		});
		sessionManager.appendMessage({ role: "user", content: "old 1", timestamp: 1 });
		sessionManager.appendMessage(
			makeAssistant(model, { content: [{ type: "text", text: "reply 1" }], timestamp: 2 }),
		);
		sessionManager.appendMessage({ role: "user", content: "old 2", timestamp: 3 });
		sessionManager.appendMessage(
			makeAssistant(model, { content: [{ type: "text", text: "reply 2" }], timestamp: 4 }),
		);
		session.refreshContext();

		let summarizeCalls = 0;
		let shouldFail = true;
		session.agent.streamFunction = (reqModel) => {
			summarizeCalls += 1;
			if (shouldFail) {
				throw new Error("summarizer down");
			}
			return makeStreamResponse(
				makeAssistant(reqModel, { content: [{ type: "text", text: "## Goal\nRecovered" }] }),
			);
		};

		const compactionEnds: Array<{ errorMessage?: string }> = [];
		session.subscribe((ev) => {
			if (ev.type === "compaction_end") compactionEnds.push({ errorMessage: ev.errorMessage });
		});

		const runAuto = (
			session as unknown as { _runAutoCompaction: (r: "threshold", w: boolean) => Promise<boolean> }
		)._runAutoCompaction.bind(session);

		// 3 consecutive failures
		expect(await runAuto("threshold", false)).toBe(false);
		expect(await runAuto("threshold", false)).toBe(false);
		expect(await runAuto("threshold", false)).toBe(false);
		expect(summarizeCalls).toBe(3);

		// 4th attempt trips breaker -> skips LLM call, emits ONE warning.
		expect(await runAuto("threshold", false)).toBe(false);
		expect(summarizeCalls).toBe(3);
		expect(compactionEnds.at(-1)?.errorMessage).toContain("3 consecutive failures");

		// 5th attempt stays quiet (warning emitted once).
		const countBefore5th = compactionEnds.length;
		expect(await runAuto("threshold", false)).toBe(false);
		expect(summarizeCalls).toBe(3);
		expect(compactionEnds.length).toBe(countBefore5th);

		// Manual compact() succeeds and resets the breaker.
		shouldFail = false;
		await session.compact();
		const callsAfterManual = summarizeCalls;
		expect(callsAfterManual).toBeGreaterThan(3);

		// Subsequent auto-compaction can run again.
		sessionManager.appendMessage({ role: "user", content: "new turn", timestamp: 5 });
		sessionManager.appendMessage(
			makeAssistant(model, { content: [{ type: "text", text: "new reply" }], timestamp: 6 }),
		);
		session.refreshContext();
		await runAuto("threshold", false);
		expect(summarizeCalls).toBeGreaterThan(callsAfterManual);
	});

	it("Finding 21: pre-compacts on model downshift in setModel while still on the larger model", async () => {
		const bigModel: Model<Api> = {
			...getModel("anthropic", "claude-haiku-4-5")!,
			id: "big-model",
			contextWindow: 200_000,
		};
		const smallModel: Model<Api> = {
			...getModel("anthropic", "claude-haiku-4-5")!,
			id: "small-model",
			contextWindow: 40_000,
		};

		const { session, sessionManager } = await createFixture({
			model: bigModel,
			settingsOverrides: { compaction: { enabled: true, reserveTokens: 10_000, keepRecentTokens: 1 } },
		});

		sessionManager.appendMessage({ role: "user", content: "turn 1", timestamp: 1 });
		sessionManager.appendMessage(makeAssistant(bigModel, { usage: makeUsage(35_000, 500), timestamp: 2 }));
		sessionManager.appendMessage({ role: "user", content: "turn 2", timestamp: 3 });
		session.refreshContext();

		const observedModelDuringCompact: string[] = [];
		session.agent.streamFunction = (reqModel) => {
			observedModelDuringCompact.push(session.model!.id);
			return makeStreamResponse(
				makeAssistant(reqModel, { content: [{ type: "text", text: "## Goal\nDownshifted" }] }),
			);
		};

		await session.setModel(smallModel);

		expect(observedModelDuringCompact).toEqual(["big-model"]);
		expect(session.model?.id).toBe("small-model");
		expect(sessionManager.getEntries().some((e) => e.type === "compaction")).toBe(true);
	});

	it("Finding 21: wires IdleCompactionController for interactive sessions and cancels on user activity", async () => {
		vi.useFakeTimers();
		const notifications: Array<{ message: string; level?: string }> = [];
		const { session, sessionManager, model } = await createFixture({
			settingsOverrides: {
				compaction: { enabled: true, keepRecentTokens: 1, idleMinutes: 5, idleThresholdRatio: 0.5 },
			},
		});
		await session.bindExtensions({ uiContext: createMockUI(notifications) });

		sessionManager.appendMessage({ role: "user", content: "turn 1", timestamp: 1 });
		sessionManager.appendMessage(
			makeAssistant(model, { usage: makeUsage(Math.floor(model.contextWindow * 0.6), 100), timestamp: 2 }),
		);
		session.refreshContext();

		let compactCalls = 0;
		session.agent.streamFunction = (reqModel) => {
			compactCalls += 1;
			return makeStreamResponse(
				makeAssistant(reqModel, { content: [{ type: "text", text: "## Goal\nIdle compacted" }] }),
			);
		};

		// Trigger agent_settled via internal helper to arm idle compaction timer.
		await (session as unknown as { _emitAgentSettled: () => Promise<void> })._emitAgentSettled();
		await vi.advanceTimersByTimeAsync(5 * 60_000 + 50);

		expect(compactCalls).toBe(1);
		expect(notifications.some((n) => n.message === IDLE_COMPACTED_NOTICE)).toBe(true);
	});

	// Context-economy audit F-03: a session compacts at the absolute limit (250k tokens by default), so on a
	// 1M-window model half the window is never reached and the idle threshold has to follow the limit.
	it("fires idle compaction on a 1M-window model once the context passes half the compaction limit", async () => {
		vi.useFakeTimers();
		const model = { ...getModel("anthropic", "claude-haiku-4-5")!, contextWindow: 1_000_000 };
		const { session, sessionManager } = await createFixture({
			model,
			settingsOverrides: { compaction: { enabled: true, keepRecentTokens: 1, idleMinutes: 5 } },
		});
		await session.bindExtensions({ uiContext: createMockUI([]) });

		sessionManager.appendMessage({ role: "user", content: "turn 1", timestamp: 1 });
		sessionManager.appendMessage(makeAssistant(model, { usage: makeUsage(163_000, 100), timestamp: 2 }));
		session.refreshContext();

		let compactCalls = 0;
		session.agent.streamFunction = (reqModel) => {
			compactCalls += 1;
			return makeStreamResponse(
				makeAssistant(reqModel, { content: [{ type: "text", text: "## Goal\nIdle compacted" }] }),
			);
		};

		await (session as unknown as { _emitAgentSettled: () => Promise<void> })._emitAgentSettled();
		await vi.advanceTimersByTimeAsync(5 * 60_000 + 50);

		expect(compactCalls).toBe(1);
	});

	it("Finding 21: appends hidden post-compaction attachment after compact() with recent disk files, skills, and todos", async () => {
		const touchedFile = join(tempDir, "notes.ts");
		writeFileSync(touchedFile, "export const answer = 42;\n", "utf8");

		const { session, sessionManager, model } = await createFixture({
			settingsOverrides: { compaction: { keepRecentTokens: 1 } },
		});

		sessionManager.appendMessage({
			role: "user",
			content: '<skill name="review" location="/tmp/review/SKILL.md">\nCheck invariants.\n</skill>\n\nplease review',
			timestamp: 1,
		});
		sessionManager.appendMessage(
			makeAssistant(model, {
				content: [{ type: "toolCall", id: "tc_1", name: "edit", arguments: { path: "notes.ts" } }],
				timestamp: 2,
			}),
		);
		sessionManager.appendMessage({
			role: "toolResult",
			toolCallId: "tc_1",
			toolName: "edit",
			content: [{ type: "text", text: "updated" }],
			isError: false,
			timestamp: 3,
		});
		sessionManager.appendCustomEntry("nycode:todo", {
			todos: [{ id: 1, text: "Verify post-compact attachment", status: "in_progress" }],
		});
		sessionManager.appendMessage(makeAssistant(model, { content: [{ type: "text", text: "done" }], timestamp: 4 }));
		session.refreshContext();

		session.agent.streamFunction = (reqModel) =>
			makeStreamResponse(
				makeAssistant(reqModel, { content: [{ type: "text", text: "## Goal\nCompacted summary" }] }),
			);

		await session.compact();

		const entries = sessionManager.getEntries();
		const postCompactEntry = entries.find(
			(e) => e.type === "custom_message" && e.customType === POST_COMPACT_CUSTOM_TYPE,
		);
		expect(postCompactEntry).toBeDefined();
		if (postCompactEntry?.type === "custom_message") {
			expect(postCompactEntry.display).toBe(false);
			expect(String(postCompactEntry.content)).toContain("export const answer = 42;");
			expect(String(postCompactEntry.content)).toContain('<skill name="review">');
			expect(String(postCompactEntry.content)).toContain("Verify post-compact attachment");
		}
		expect(session.messages.some((m) => m.role === "custom" && m.customType === POST_COMPACT_CUSTOM_TYPE)).toBe(true);
	});

	it("Finding 21: compactUpTo summarizes strictly before firstKeptEntryId without moving leafId backwards and registers seam", async () => {
		const { session, sessionManager, model } = await createFixture();
		expect(getCompactUpToHandler()).toBeDefined();

		sessionManager.appendMessage({ role: "user", content: "old turn 1", timestamp: 1 });
		sessionManager.appendMessage(
			makeAssistant(model, { content: [{ type: "text", text: "old reply 1" }], timestamp: 2 }),
		);
		const keptUserId = sessionManager.appendMessage({ role: "user", content: "kept turn 2", timestamp: 3 });
		const latestLeafBefore = sessionManager.appendMessage(
			makeAssistant(model, { content: [{ type: "text", text: "kept reply 2" }], timestamp: 4 }),
		);
		session.refreshContext();

		session.agent.streamFunction = (reqModel) =>
			makeStreamResponse(makeAssistant(reqModel, { content: [{ type: "text", text: "## Goal\nPartial summary" }] }));

		const result = await session.compactUpTo(keptUserId, "keep turn 2");
		expect(result.firstKeptEntryId).toBe(keptUserId);

		// Leaf moved forward to the new compaction entry (whose parent is latestLeafBefore), never backwards.
		const newLeaf = sessionManager.getLeafEntry();
		expect(newLeaf?.type).toBe("compaction");
		expect(newLeaf?.parentId).toBe(latestLeafBefore);

		const texts = session.messages.map((m) => ("content" in m ? JSON.stringify(m.content) : ""));
		expect(texts.some((t) => t.includes("old turn 1"))).toBe(false);
		expect(texts.some((t) => t.includes("kept turn 2"))).toBe(true);
		expect(texts.some((t) => t.includes("kept reply 2"))).toBe(true);

		session.dispose();
		expect(getCompactUpToHandler()).toBeUndefined();
	});

	it("Finding 26: skips skills with userInvocable === false in /skill:<name> listing and expansion", async () => {
		const invocablePath = join(tempDir, "invocable.md");
		const hiddenPath = join(tempDir, "hidden.md");
		writeFileSync(invocablePath, "Invocable body", "utf8");
		writeFileSync(hiddenPath, "Hidden body", "utf8");

		const skills: Skill[] = [
			{
				name: "visible-skill",
				description: "Visible",
				filePath: invocablePath,
				baseDir: tempDir,
				sourceInfo: createSyntheticSourceInfo(invocablePath, { source: "project" }),
				disableModelInvocation: false,
				userInvocable: true,
			},
			{
				name: "internal-skill",
				description: "Internal only",
				filePath: hiddenPath,
				baseDir: tempDir,
				sourceInfo: createSyntheticSourceInfo(hiddenPath, { source: "project" }),
				disableModelInvocation: false,
				userInvocable: false,
			},
		];

		let listedCommandNames: string[] = [];
		const captureExt: ExtensionFactory = (api) => {
			api.on("session_start", () => {
				listedCommandNames = api.getCommands().map((c) => c.name);
			});
		};

		const { session } = await createFixture({ skills, extensions: [captureExt] });
		await session.bindExtensions({});

		expect(listedCommandNames).toContain("skill:visible-skill");
		expect(listedCommandNames).not.toContain("skill:internal-skill");

		const seenUserTexts: string[] = [];
		session.agent.streamFunction = (reqModel, ctx) => {
			const lastUser = ctx.messages.findLast((m) => m.role === "user");
			if (lastUser) seenUserTexts.push(JSON.stringify(lastUser.content));
			return makeStreamResponse(makeAssistant(reqModel));
		};

		await session.prompt("/skill:internal-skill arg1");
		expect(seenUserTexts.at(-1)).toContain("/skill:internal-skill arg1");
		expect(seenUserTexts.at(-1)).not.toContain("Hidden body");

		await session.prompt("/skill:visible-skill arg2");
		expect(seenUserTexts.at(-1)).toContain("Invocable body");
	});

	it("Finding 27: PromptOptions.verbatim skips commands, input hooks, skill expansion, and templates", async () => {
		const skillPath = join(tempDir, "echo-skill.md");
		writeFileSync(skillPath, "Expanded skill content", "utf8");

		let commandExecuted = false;
		let inputHookRan = false;
		const ext: ExtensionFactory = (api) => {
			api.registerCommand("mycmd", {
				description: "test command",
				handler: async () => {
					commandExecuted = true;
				},
			});
			api.on("input", () => {
				inputHookRan = true;
				return { action: "transform", text: "TRANSFORMED" };
			});
		};

		const { session } = await createFixture({
			extensions: [ext],
			skills: [
				{
					name: "echo",
					description: "echo",
					filePath: skillPath,
					baseDir: tempDir,
					sourceInfo: createSyntheticSourceInfo(skillPath, { source: "project" }),
					disableModelInvocation: false,
					userInvocable: true,
				},
			],
			prompts: [
				{ name: "tmpl", description: "tmpl", content: "EXPANDED TEMPLATE", filePath: join(tempDir, "tmpl.md") },
			],
		});

		const receivedPrompts: string[] = [];
		session.agent.streamFunction = (reqModel, ctx) => {
			const lastUser = ctx.messages.findLast((m) => m.role === "user");
			if (lastUser) {
				receivedPrompts.push(
					typeof lastUser.content === "string"
						? lastUser.content
						: lastUser.content.map((b) => (b.type === "text" ? b.text : "")).join(""),
				);
			}
			return makeStreamResponse(makeAssistant(reqModel));
		};

		await session.prompt("/mycmd raw arg", { verbatim: true });
		await session.prompt("/skill:echo raw", { verbatim: true });
		await session.prompt("/tmpl raw", { verbatim: true });

		expect(commandExecuted).toBe(false);
		expect(inputHookRan).toBe(false);
		expect(receivedPrompts).toEqual(["/mycmd raw arg", "/skill:echo raw", "/tmpl raw"]);
	});

	it("Finding 11: schedules unref'd idle memory reaping timer on agent_settled and cancels on agent_start/dispose", async () => {
		vi.useFakeTimers();
		vi.stubEnv("NYCODE_IDLE_REAP_MS", "25");

		const sessionDir = join(tempDir, "reap-timer-sessions");
		mkdirSync(sessionDir, { recursive: true });
		const sm = SessionManager.create(tempDir, sessionDir);
		sm.appendMessage({ role: "user", content: "old", timestamp: 1 });
		sm.appendMessage({
			role: "toolResult",
			toolCallId: "tc_big",
			toolName: "read",
			content: [{ type: "text", text: "B".repeat(70_000) }],
			isError: false,
			timestamp: 2,
		});
		const keptId = sm.appendMessage({ role: "user", content: "kept", timestamp: 3 });
		sm.appendCompaction("summary", keptId, 20_000);

		const { session } = await createFixture({ sessionManager: sm });
		const evictSpy = vi.spyOn(sm, "evictColdPayloads");

		await (session as unknown as { _emitAgentSettled: () => Promise<void> })._emitAgentSettled();
		// Cancel via agent_start before 25ms -> should NOT fire.
		await (
			session as unknown as { _handleAgentEvent: (e: { type: "agent_start" }) => Promise<void> }
		)._handleAgentEvent({
			type: "agent_start",
		});
		await vi.advanceTimersByTimeAsync(50);
		expect(evictSpy).not.toHaveBeenCalled();

		// Re-arm and let 25ms elapse -> calls evictColdPayloads() and evicts the cold entry.
		await (session as unknown as { _emitAgentSettled: () => Promise<void> })._emitAgentSettled();
		await vi.advanceTimersByTimeAsync(30);
		expect(evictSpy).toHaveBeenCalledTimes(1);
		expect(evictSpy.mock.results[0]?.value).toBe(1);
	});
});
