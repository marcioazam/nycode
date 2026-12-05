import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RpcClientEvent } from "../../../../src/modes/rpc/client/client-types.ts";
import { RpcClient } from "../../../../src/modes/rpc/client/rpc-client.ts";
import type { RpcExtensionUIRequest } from "../../../../src/modes/rpc/rpc-types.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(__dirname, "..", "..", "..", "..", "src");
// Preload the workspace tsconfig source resolver before importing the TypeScript harness so spawned Node processes
// resolve @nycode/* to source instead of falling through to stale package dist files.
const sourceResolverUrl = pathToFileURL(join(srcRoot, "experimental", "source-resolver.ts")).href;

function createRpcHarnessScript(
	dir: string,
	options: {
		failPromptAfterPreflight?: boolean;
		withToolCall?: { toolName: string; args: Record<string, unknown> };
		withMcpMock?: boolean;
		withBackgroundShell?: boolean;
		withUiDialogs?: boolean;
		withBlockingHookUnsupported?: boolean;
	} = {},
): string {
	const scriptPath = join(dir, "rpc-bidirectional-harness.ts");
	const repoRoot = join(__dirname, "..", "..", "..", "..", "..", "..");
	const agentPkgPath = join(repoRoot, "packages", "agent", "src", "index.ts");
	const aiCompatPath = join(repoRoot, "packages", "ai", "src", "compat.ts");
	const rpcModePath = join(srcRoot, "modes", "rpc", "rpc-mode.ts");
	const rpcControlPath = join(srcRoot, "modes", "rpc", "rpc-control.ts");
	const rewindPath = join(srcRoot, "extensions", "_shared", "seams", "rewind-files.ts");
	const runRegPath = join(srcRoot, "extensions", "run", "registry.ts");
	const agentSessionPath = join(srcRoot, "core", "agent-session", "agent-session.ts");
	const sessionMgrPath = join(srcRoot, "core", "session", "session-manager.ts");
	const settingsMgrPath = join(srcRoot, "core", "settings", "settings-manager.ts");
	const authStoragePath = join(srcRoot, "core", "auth", "auth-storage.ts");
	const eventBusPath = join(srcRoot, "core", "event-bus.ts");
	const extensionLoaderPath = join(srcRoot, "core", "extensions", "loader.ts");
	const modelTestUtilsPath = join(__dirname, "..", "..", "..", "session-builders", "in-memory-model-registry.ts");

	if (options.withBlockingHookUnsupported) {
		writeFileSync(
			scriptPath,
			`
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buf += chunk;
	const lines = buf.split("\\n");
	buf = lines.pop() ?? "";
	for (const line of lines) {
		if (!line.trim()) continue;
		const msg = JSON.parse(line);
		if (msg.type === "initialize") {
			process.stdout.write(JSON.stringify({
				id: msg.id,
				type: "response",
				command: "initialize",
				success: true,
				data: {
					protocolVersion: 2,
					capabilities: [],
					hookOnFailureSupported: false,
					sessionId: "legacy",
					commands: [],
					activeTools: [],
				},
			}) + "\\n");
		}
	}
});
process.stdin.resume();
`,
		);
		return scriptPath;
	}

	writeFileSync(
		scriptPath,
		`
import { Agent } from ${JSON.stringify(agentPkgPath)};
import { createAssistantMessageEventStream, getModel } from ${JSON.stringify(aiCompatPath)};
import { join } from "node:path";
import { runRpcMode } from ${JSON.stringify(rpcModePath)};
import { rpcMcpControlSlot } from ${JSON.stringify(rpcControlPath)};
import { setRewindFilesHandler } from ${JSON.stringify(rewindPath)};
import { sharedRegistry } from ${JSON.stringify(runRegPath)};
import { AgentSession } from ${JSON.stringify(agentSessionPath)};
import { SessionManager } from ${JSON.stringify(sessionMgrPath)};
import { SettingsManager } from ${JSON.stringify(settingsMgrPath)};
import { AuthStorage } from ${JSON.stringify(authStoragePath)};
import { createEventBus } from ${JSON.stringify(eventBusPath)};
import { createExtensionRuntime, loadExtensionFromFactory } from ${JSON.stringify(extensionLoaderPath)};
import { createInMemoryModelRegistry, getModelRuntime } from ${JSON.stringify(modelTestUtilsPath)};

const workDir = ${JSON.stringify(dir)};
const opts = ${JSON.stringify(options)};

setRewindFilesHandler(async (entryId, rewindOpts) => ({
	canRewind: entryId === "msg-1",
	restored: entryId === "msg-1" && !rewindOpts?.dryRun,
	restoredFiles: entryId === "msg-1" && !rewindOpts?.dryRun ? 1 : 0,
	filesChanged: entryId === "msg-1" ? ["demo.txt"] : undefined,
	error: entryId === "msg-1" ? undefined : "No checkpoint for " + entryId,
}));

if (opts.withMcpMock) {
	let enabled = true;
	rpcMcpControlSlot.set({
		getStatus: () => [{ name: "docs", enabled, status: enabled ? "connected" : "disabled", transport: "stdio", toolCount: 2 }],
		reconnect: async (serverName) => ({ serverName, reconnected: serverName === "docs", status: "connected" }),
		toggle: async (serverName, nextEnabled) => {
			enabled = nextEnabled;
			return { serverName, enabled };
		},
	});
}

if (opts.withBackgroundShell) {
	const reg = sharedRegistry();
	reg.add({ id: "task-shell-1", name: "demo-shell", command: "sleep 60", cwd: workDir, state: "running" });
}

const model = getModel("anthropic", "claude-haiku-4-5")!;
let turn = 0;

function makeUsage() {
	return {
		input: 10,
		output: 5,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 15,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

const echoTool = {
	name: "echo_tool",
	label: "Echo",
	description: "Echo input text",
	parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } as never,
	async execute(_id: string, params: { text: string }) {
		return { content: [{ type: "text" as const, text: "ECHO:" + params.text }], details: {} };
	},
};

const agent = new Agent({
	getApiKey: () => "faux-key",
	initialState: {
		model,
		systemPrompt: "You are a faux test agent.",
		tools: [],
	},
	streamFn: (_m, context) => {
		const stream = createAssistantMessageEventStream();
		queueMicrotask(() => {
			turn++;
			if (opts.withToolCall && turn === 1) {
				const toolCallMsg = {
					role: "assistant" as const,
					content: [
						{
							type: "toolCall" as const,
							id: "call_1",
							name: opts.withToolCall.toolName,
							arguments: opts.withToolCall.args,
						},
					],
					api: model.api,
					provider: model.provider,
					model: model.id,
					usage: makeUsage(),
					stopReason: "toolUse" as const,
					timestamp: Date.now(),
				};
				stream.push({ type: "start", partial: toolCallMsg });
				stream.push({ type: "done", reason: "toolUse", message: toolCallMsg });
				return;
			}
			const toolResults = context.messages
				.filter((m) => m.role === "toolResult")
				.map((m) => (m.role === "toolResult" ? m.content.map((c) => (c.type === "text" ? c.text : "")).join("") : ""))
				.join("|");
			const text = toolResults ? "FINAL:" + toolResults : "OK";
			const doneMsg = {
				role: "assistant" as const,
				content: [{ type: "text" as const, text }],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: makeUsage(),
				stopReason: "stop" as const,
				timestamp: Date.now(),
			};
			stream.push({ type: "start", partial: doneMsg });
			stream.push({ type: "done", reason: "stop", message: doneMsg });
		});
		return stream;
	},
});

const extensionRuntime = createExtensionRuntime();
const inlineExtension = await loadExtensionFromFactory(
	(nycode) => {
		nycode.registerTool(echoTool);
		if (opts.withUiDialogs) {
			nycode.registerCommand("ask-all", {
				handler: async (_args, ctx) => {
					const sel = await ctx.ui.select("Pick", ["a", "b"]);
					const conf = await ctx.ui.confirm("Sure?", "Proceed?");
					const inp = await ctx.ui.input("Name?", "placeholder");
					const ed = await ctx.ui.editor("Edit", "prefill");
					ctx.ui.notify(JSON.stringify({ sel, conf, inp, ed }), "info");
				},
			});
			nycode.registerCommand("slow-editor", {
				handler: async (_args, ctx) => {
					const ed = await ctx.ui.editor("Slow", "prefill");
					ctx.ui.notify("EDITOR_DONE:" + String(ed), "info");
				},
			});
		}
	},
	workDir,
	createEventBus(),
	extensionRuntime,
	"<inline:1>",
);
const extensionsResult = { extensions: [inlineExtension], errors: [], runtime: extensionRuntime };
const resourceLoader = {
	getExtensions: () => extensionsResult,
	getSkills: () => ({ skills: [], diagnostics: [] }),
	getPrompts: () => ({ prompts: [], diagnostics: [] }),
	getThemes: () => ({ themes: [], diagnostics: [] }),
	getAgentsFiles: () => ({ agentsFiles: [] }),
	getSystemPrompt: () => undefined,
	getSystemPromptSource: () => undefined,
	getAppendSystemPrompt: () => [],
	getAppendSystemPromptSources: () => [],
	extendResources: () => {},
	reload: async () => {},
};

const sessionManager = SessionManager.inMemory(workDir);
const settingsManager = SettingsManager.create(workDir, workDir);
const authStorage = AuthStorage.create(join(workDir, "auth.json"));
await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "faux-key" }));
const modelRegistry = await createInMemoryModelRegistry(authStorage);

const session = new AgentSession({
	agent,
	sessionManager,
	settingsManager,
	cwd: workDir,
	modelRuntime: getModelRuntime(modelRegistry),
	resourceLoader,
});

if (opts.failPromptAfterPreflight) {
	const origPrompt = session.prompt.bind(session);
	session.prompt = async (text, pOpts) => {
		pOpts?.preflightResult?.("started");
		throw new Error("post-preflight boom");
	};
	void origPrompt;
}

const runtimeHost = {
	session,
	newSession: async () => ({ cancelled: false }),
	switchSession: async () => ({ cancelled: false }),
	fork: async () => ({ cancelled: false, selectedText: "" }),
	dispose: async () => {
		session.dispose();
	},
	setRebindSession: () => {},
	takeUnreportedDiagnostics: () => [],
	diagnostics: [],
	services: {},
	subscribe: () => () => {},
};

void runRpcMode(runtimeHost as never);
`,
	);
	const entryPath = join(dir, "rpc-bidirectional-entry.mjs");
	writeFileSync(
		entryPath,
		`import ${JSON.stringify(sourceResolverUrl)};\nawait import(${JSON.stringify(pathToFileURL(scriptPath).href)});\n`,
	);
	return entryPath;
}

describe("RPC v2 bidirectional protocol & RpcClient fixes", () => {
	let tmpDir: string;
	let client: RpcClient | undefined;

	beforeEach(() => {
		tmpDir = mkdtempSync(join(tmpdir(), "nycode-rpc-bidir-"));
	});

	afterEach(async () => {
		await client?.stop();
		client = undefined;
		if (tmpDir && existsSync(tmpDir)) {
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("completes initialize handshake without blind sleep and fails closed when hook onFailure='block' is unsupported", async () => {
		const cliPath = createRpcHarnessScript(tmpDir);
		client = new RpcClient({ cliPath, cwd: tmpDir });
		await client.start();

		const init = client.getInitializeResult();
		expect(init).not.toBeNull();
		expect(init!.protocolVersion).toBe(2);
		expect(init!.hookOnFailureSupported).toBe(true);
		expect(init!.capabilities).toContain("can_use_tool");
		expect(init!.capabilities).toContain("hook_callback");
		expect(init!.capabilities).toContain("get_context_usage");
		await client.stop();

		// Unsupported hookOnFailureSupported + onFailure="block" must fail closed during start().
		const legacyCli = createRpcHarnessScript(tmpDir, { withBlockingHookUnsupported: true });
		client = new RpcClient({
			cliPath: legacyCli,
			cwd: tmpDir,
			capabilities: {
				hooks: [{ callbackId: "h1", event: "PreToolUse", onFailure: "block" }],
			},
		});
		await expect(client.start()).rejects.toThrow(/does not support hook onFailure='block'/);
	}, 20_000);

	it("handles extension_ui_request via uiHandler and auto-cancels without deadlock when uiHandler is omitted", async () => {
		const cliPath = createRpcHarnessScript(tmpDir, { withUiDialogs: true });

		// 1. With uiHandler answering select, confirm, input, editor
		const notices: string[] = [];
		client = new RpcClient({
			cliPath,
			cwd: tmpDir,
			uiHandler: (req) => {
				if (req.method === "select") return { type: "extension_ui_response", id: req.id, value: "b" };
				if (req.method === "confirm") return { type: "extension_ui_response", id: req.id, confirmed: true };
				if (req.method === "input") return { type: "extension_ui_response", id: req.id, value: "alice" };
				if (req.method === "editor") return { type: "extension_ui_response", id: req.id, value: "edited text" };
				if (req.method === "notify") notices.push(req.message);
				return undefined;
			},
		});
		await client.start();
		const disp = await client.prompt("/ask-all");
		expect(disp).toBe("handled");
		expect(notices).toContain(JSON.stringify({ sel: "b", conf: true, inp: "alice", ed: "edited text" }));
		await client.stop();

		// 2. Without uiHandler: auto-sends { cancelled: true } -> zero deadlock!
		const autoNotices: string[] = [];
		client = new RpcClient({ cliPath, cwd: tmpDir, requestTimeoutMs: 5_000 });
		client.onEvent((ev) => {
			if (ev.type === "extension_ui_request" && ev.method === "notify") {
				autoNotices.push(ev.message);
			}
		});
		await client.start();
		const disp2 = await client.prompt("/ask-all");
		expect(disp2).toBe("handled");
		expect(autoNotices).toContain(JSON.stringify({ conf: false }));
	}, 20_000);

	it("cancels an in-flight editor() dialog via control_cancel_request", async () => {
		const cliPath = createRpcHarnessScript(tmpDir, { withUiDialogs: true });
		let pendingEditorId: string | undefined;
		const notices: string[] = [];

		client = new RpcClient({
			cliPath,
			cwd: tmpDir,
			uiHandler: async (req: RpcExtensionUIRequest, signal: AbortSignal) => {
				if (req.method === "notify") {
					notices.push(req.message);
					return undefined;
				}
				if (req.method === "editor") {
					pendingEditorId = req.id;
					// Never resolves on its own; stays open until control_cancel_request aborts server-side!
					await new Promise<void>((resolve) => {
						signal.addEventListener("abort", () => resolve(), { once: true });
					});
					return { type: "extension_ui_response", id: req.id, cancelled: true };
				}
				return undefined;
			},
		});
		await client.start();

		const promptPromise = client.prompt("/slow-editor");
		const startWait = Date.now();
		while (!pendingEditorId && Date.now() - startWait < 5_000) {
			await new Promise((r) => setTimeout(r, 20));
		}
		expect(pendingEditorId).toBeDefined();

		const cancelResult = await client.cancelControlRequest(pendingEditorId!);
		expect(cancelResult).toEqual({ cancelled: true });

		expect(await promptPromise).toBe("handled");
		expect(notices).toContain("EDITOR_DONE:undefined");
	}, 20_000);

	it("supports can_use_tool allow with updatedInput, deny with interrupt, and fail-closed on handler throw", async () => {
		const cliPath = createRpcHarnessScript(tmpDir, {
			withToolCall: { toolName: "echo_tool", args: { text: "original" } },
		});

		// 1. Allow with updatedInput
		client = new RpcClient({
			cliPath,
			cwd: tmpDir,
			controlHandler: (req) => {
				if (req.kind === "can_use_tool") {
					return { kind: "allow", updatedInput: { text: "rewritten-by-host" } };
				}
				return { kind: "error", error: "unexpected" };
			},
		});
		await client.start();
		await client.promptAndWait("run tool");
		expect(await client.getLastAssistantText()).toContain("ECHO:rewritten-by-host");
		await client.stop();

		// 2. Deny with interrupt
		client = new RpcClient({
			cliPath,
			cwd: tmpDir,
			controlHandler: (req) => {
				if (req.kind === "can_use_tool") {
					return { kind: "deny", message: "blocked by policy", interrupt: true };
				}
				return { kind: "error", error: "unexpected" };
			},
		});
		await client.start();
		const events = await client.promptAndWait("run tool");
		const toolEnd = events.find((e) => e.type === "tool_execution_end") as
			| { type: "tool_execution_end"; isError: boolean; result: { content: Array<{ text?: string }> } }
			| undefined;
		expect(toolEnd?.isError).toBe(true);
		expect(toolEnd?.result.content[0]?.text).toContain("blocked by policy");
		await client.stop();

		// 3. Fail-closed when controlHandler throws
		client = new RpcClient({
			cliPath,
			cwd: tmpDir,
			controlHandler: () => {
				throw new Error("handler crashed");
			},
		});
		await client.start();
		const crashEvents = await client.promptAndWait("run tool");
		const crashToolEnd = crashEvents.find((e) => e.type === "tool_execution_end") as
			| { type: "tool_execution_end"; isError: boolean; result: { content: Array<{ text?: string }> } }
			| undefined;
		expect(crashToolEnd?.isError).toBe(true);
		expect(crashToolEnd?.result.content[0]?.text).toContain("handler crashed");
		await client.stop();

		// 4. Fail-closed when canUseTool capability is enabled without a controlHandler
		client = new RpcClient({
			cliPath,
			cwd: tmpDir,
			capabilities: { canUseTool: true },
		});
		await client.start();
		const noHandlerEvents = await client.promptAndWait("run tool");
		const noHandlerEnd = noHandlerEvents.find((e) => e.type === "tool_execution_end") as
			| { type: "tool_execution_end"; isError: boolean; result: { content: Array<{ text?: string }> } }
			| undefined;
		expect(noHandlerEnd?.isError).toBe(true);
		expect(noHandlerEnd?.result.content[0]?.text).toContain("No can_use_tool handler");
	}, 25_000);

	it("supports PreToolUse & PostToolUse hook_callback over RPC", async () => {
		const cliPath = createRpcHarnessScript(tmpDir, {
			withToolCall: { toolName: "echo_tool", args: { text: "initial" } },
		});
		const seenEvents: string[] = [];

		client = new RpcClient({
			cliPath,
			cwd: tmpDir,
			capabilities: {
				canUseTool: false,
				hooks: [
					{ callbackId: "pre-1", event: "PreToolUse", matcher: "echo_tool", onFailure: "block" },
					{ callbackId: "post-1", event: "PostToolUse", matcher: "echo_tool" },
				],
			},
			controlHandler: (req) => {
				if (req.kind === "hook_callback") {
					seenEvents.push(`${req.event}:${req.callbackId}`);
					if (req.event === "PreToolUse") {
						return { kind: "hook_result", updatedInput: { text: "from-hook" } };
					}
					return { kind: "hook_result", additionalContext: "POST_NOTE" };
				}
				return { kind: "allow" };
			},
		});
		await client.start();
		await client.promptAndWait("run tool");

		expect(seenEvents).toEqual(["PreToolUse:pre-1", "PostToolUse:post-1"]);
		const lastText = await client.getLastAssistantText();
		expect(lastText).toContain("ECHO:from-hook");
		expect(lastText).toContain("POST_NOTE");
	}, 20_000);

	it("handles set_permission_mode, rewind_files, mcp_*, stop_task, and get_context_usage commands", async () => {
		const cliPath = createRpcHarnessScript(tmpDir, { withMcpMock: true, withBackgroundShell: true });
		client = new RpcClient({ cliPath, cwd: tmpDir });
		await client.start();

		const modeRes = await client.setPermissionMode("acceptEdits");
		expect(modeRes).toEqual({ mode: "acceptEdits", bypass: false });
		await expect(client.setPermissionMode("not-a-real-mode")).rejects.toThrow();

		const rewindPreview = await client.rewindFiles("msg-1", { dryRun: true });
		expect(rewindPreview).toMatchObject({ canRewind: true, restored: false, filesChanged: ["demo.txt"] });

		const mcpServers = await client.getMcpStatus();
		expect(mcpServers).toEqual([
			{ name: "docs", enabled: true, status: "connected", transport: "stdio", toolCount: 2 },
		]);
		expect(await client.toggleMcpServer("docs", false)).toEqual({ serverName: "docs", enabled: false });
		expect(await client.reconnectMcpServer("docs")).toEqual({
			serverName: "docs",
			reconnected: true,
			status: "connected",
		});

		expect(await client.stopTask("task-shell-1")).toEqual({
			taskId: "task-shell-1",
			stopped: true,
			status: "stopped",
		});
		expect(await client.stopTask("missing-task")).toEqual({
			taskId: "missing-task",
			stopped: false,
			status: "not_found",
		});

		const usage = await client.getContextUsage();
		expect(usage).not.toBeNull();
		expect(usage!.maxTokens).toBeGreaterThan(0);
		expect(usage!.categories.system).toBeGreaterThan(0);
		expect(typeof usage!.autoCompactEnabled).toBe("boolean");
	}, 20_000);

	it("emits prompt_error when prompt rejects after preflight succeeds", async () => {
		const cliPath = createRpcHarnessScript(tmpDir, { failPromptAfterPreflight: true });
		const events: RpcClientEvent[] = [];
		client = new RpcClient({ cliPath, cwd: tmpDir });
		client.onEvent((ev) => events.push(ev));
		await client.start();

		const disposition = await client.prompt("hello");
		expect(disposition).toBe("started");

		const start = Date.now();
		while (!events.some((e) => e.type === "prompt_error") && Date.now() - start < 5_000) {
			await new Promise((r) => setTimeout(r, 20));
		}
		const errEvent = events.find((e) => e.type === "prompt_error");
		expect(errEvent).toMatchObject({ type: "prompt_error", error: "post-preflight boom" });
	}, 20_000);

	it("enforces configurable requestTimeoutMs and per-call send(cmd, timeoutMs)", async () => {
		const hangingScript = join(tmpDir, "hang.mjs");
		writeFileSync(
			hangingScript,
			`
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buf += chunk;
	const lines = buf.split("\\n");
	buf = lines.pop() ?? "";
	for (const line of lines) {
		if (!line.trim()) continue;
		const msg = JSON.parse(line);
		if (msg.type === "initialize") {
			process.stdout.write(JSON.stringify({
				id: msg.id,
				type: "response",
				command: "initialize",
				success: true,
				data: { protocolVersion: 2, capabilities: [], hookOnFailureSupported: true, sessionId: "s", commands: [], activeTools: [] },
			}) + "\\n");
		}
		// All subsequent commands intentionally hang.
	}
});
process.stdin.resume();
`,
		);
		client = new RpcClient({ cliPath: hangingScript, cwd: tmpDir, requestTimeoutMs: 5_000 });
		await client.start();
		await expect(client.send({ type: "get_state" }, { timeoutMs: 50 })).rejects.toThrow(
			/Timeout waiting for response to get_state/,
		);
	}, 15_000);
});
