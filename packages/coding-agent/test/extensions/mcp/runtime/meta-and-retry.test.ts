import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type CallToolResult,
	type JsonRpcRequest,
	LATEST_PROTOCOL_VERSION,
	McpConnectionClosedError,
	type Tool as McpTool,
} from "@nycode/mcp";
import { createInMemoryTransportPair } from "@nycode/mcp/testing";
import { afterEach, describe, expect, it } from "vitest";
import { FileAuthStorageBackend } from "../../../../src/core/auth/auth-storage.ts";
import type {
	ExtensionAPI,
	ExtensionContext,
	ExtensionToolContext,
	ToolInfo,
} from "../../../../src/core/extensions/types.ts";
import { getMcpToolExposure, validateMcpServerConfig } from "../../../../src/core/mcp/mcp-servers.ts";
import { setBypassState } from "../../../../src/core/permissions/bypass-state.ts";
import { gateToolCall, setToolRequiresUserInteraction } from "../../../../src/core/permissions/gate.ts";
import { handleElicitation, validateElicitationUrl } from "../../../../src/extensions/mcp/features/elicitation.ts";
import { McpPromptRegistry } from "../../../../src/extensions/mcp/features/prompts.ts";
import { type McpTaskClient, McpTaskManager } from "../../../../src/extensions/mcp/features/tasks.ts";
import { McpOAuthCredentialStore, McpServerConnection } from "../../../../src/extensions/mcp/runtime/runtime.ts";
import {
	convertMcpResult,
	createMcpToolDefinition,
	readMaxResultSizeChars,
} from "../../../../src/extensions/mcp/tools.ts";
import { RunRegistry } from "../../../../src/extensions/run/registry.ts";
import { createToolSearchToolDefinition, MAX_TOOL_SEARCH_LIMIT } from "../../../../src/extensions/tool-search/tool.ts";

const tempDirs: string[] = [];
const prevAutoBg = process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS;

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	setBypassState(false);
	setToolRequiresUserInteraction("mcp__srv__sensitive", false);
	if (prevAutoBg === undefined) delete process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS;
	else process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS = prevAutoBg;
	for (const dir of tempDirs.splice(0)) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
});

describe("Finding 30: alwaysLoad, _meta controls, retry, auto-background, tasks, elicitation, prompts, tool_search cap", () => {
	it("resolves alwaysLoad per server and ignores a tool's _meta['anthropic/alwaysLoad']", () => {
		const validated = validateMcpServerConfig("srv", { command: "node", alwaysLoad: true });
		expect(typeof validated).not.toBe("string");
		if (typeof validated === "string") return;

		expect(getMcpToolExposure(validated, "any_tool")).toBe("direct");

		const deferred = validateMcpServerConfig("srv2", { command: "node", exposure: "deferred" });
		expect(typeof deferred).not.toBe("string");
		if (typeof deferred === "string") return;

		expect(getMcpToolExposure(deferred, "normal")).toBe("deferred");
		// A server cannot load its own tools up front: only the user's config does (bench-pr of PR #465, cost).
		expect(getMcpToolExposure(deferred, "hot")).toBe("deferred");
		const pinned = validateMcpServerConfig("srv3", {
			command: "node",
			exposure: "deferred",
			toolExposure: { hot: "direct" },
		});
		expect(typeof pinned).not.toBe("string");
		if (typeof pinned === "string") return;
		expect(getMcpToolExposure(pinned, "hot")).toBe("direct");
	});

	it("honors _meta['anthropic/maxResultSizeChars'] clamped at 500,000", async () => {
		const tool: McpTool = {
			name: "dump",
			inputSchema: { type: "object", properties: {} },
			_meta: { "anthropic/maxResultSizeChars": 1_000_000 },
		};
		expect(readMaxResultSizeChars(tool)).toBe(500_000);

		const text40k = "a".repeat(40_000);
		const res = await convertMcpResult(
			"srv",
			"dump",
			{ content: [{ type: "text", text: text40k }] },
			{ maxResultSizeChars: 100_000 },
		);
		const first = res.content[0];
		expect(first && first.type === "text" ? first.text : "").toBe(text40k);
	});

	it("enforces _meta['anthropic/requiresUserInteraction'] BEFORE isBypassOn() and blocks when !ctx.hasUI", async () => {
		setBypassState(true);
		setToolRequiresUserInteraction("mcp__srv__sensitive", true);

		const headlessHost = {
			runner: {
				createContext: () =>
					({
						cwd: process.cwd(),
						hasUI: false,
						mode: "print",
						isProjectTrusted: () => true,
						ui: { confirm: async () => true },
					}) as unknown as ExtensionContext,
			},
		};
		const blockedHeadless = await gateToolCall("mcp__srv__sensitive", {}, headlessHost);
		expect(blockedHeadless?.block).toBe(true);
		expect(blockedHeadless?.reason).toContain("requiresUserInteraction");

		let prompted = false;
		const uiHost = {
			runner: {
				createContext: () =>
					({
						cwd: process.cwd(),
						hasUI: true,
						mode: "tui",
						isProjectTrusted: () => true,
						ui: {
							confirm: async () => {
								prompted = true;
								return false;
							},
						},
					}) as unknown as ExtensionContext,
			},
		};
		const deniedInUi = await gateToolCall("mcp__srv__sensitive", {}, uiHost);
		expect(prompted).toBe(true);
		expect(deniedInUi?.block).toBe(true);
	});

	it("retries once on transport drop for readOnlyHint/idempotentHint tools and never retries mutable tools or isError", async () => {
		let connectCount = 0;
		let readCalls = 0;
		let writeCalls = 0;
		let errCalls = 0;

		const connection = new McpServerConnection({
			entry: { name: "srv", config: { command: "mock" }, source: "test" },
			cwd: process.cwd(),
			credentials: new McpOAuthCredentialStore(
				new FileAuthStorageBackend(join(makeTempDir("nycode-cred-"), "auth.json")),
			),
			onTools: () => {},
			createTransport: () => {
				connectCount += 1;
				const pair = createInMemoryTransportPair();
				const connNum = connectCount;
				pair.server.onMessage((msg) => {
					if (!("id" in msg) || !("method" in msg)) return;
					const req = msg as JsonRpcRequest;
					queueMicrotask(async () => {
						if (req.method === "initialize") {
							await pair.server.send({
								jsonrpc: "2.0",
								id: req.id,
								result: {
									protocolVersion: LATEST_PROTOCOL_VERSION,
									capabilities: { tools: {} },
									serverInfo: { name: "srv", version: "1.0.0" },
								},
							});
						} else if (req.method === "ping") {
							// The retry after a drop pings the reconnected server first.
							await pair.server.send({ jsonrpc: "2.0", id: req.id, result: {} });
						} else if (req.method === "tools/list") {
							await pair.server.send({
								jsonrpc: "2.0",
								id: req.id,
								result: {
									tools: [
										{ name: "ro", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
										{ name: "mut", inputSchema: { type: "object" } },
										{
											name: "ro_err",
											inputSchema: { type: "object" },
											annotations: { idempotentHint: true },
										},
									],
								},
							});
						} else if (req.method === "tools/call") {
							const name = (req.params as { name: string }).name;
							if (name === "ro") {
								readCalls += 1;
								if (connNum === 1) {
									await pair.server.close();
									return;
								}
								await pair.server.send({
									jsonrpc: "2.0",
									id: req.id,
									result: { content: [{ type: "text", text: "ok-after-retry" }] },
								});
							} else if (name === "mut") {
								writeCalls += 1;
								await pair.server.close();
							} else if (name === "ro_err") {
								errCalls += 1;
								await pair.server.send({
									jsonrpc: "2.0",
									id: req.id,
									result: { content: [{ type: "text", text: "app error" }], isError: true },
								});
							}
						}
					});
				});
				void pair.server.start();
				return pair.client;
			},
		});

		const roRes = await connection.callTool("ro", {}, {});
		expect(readCalls).toBe(2);
		expect(roRes.content).toEqual([{ type: "text", text: "ok-after-retry" }]);

		const errRes = await connection.callTool("ro_err", {}, {});
		expect(errCalls).toBe(1);
		expect(errRes.isError).toBe(true);

		await expect(connection.callTool("mut", {}, {})).rejects.toBeInstanceOf(McpConnectionClosedError);
		expect(writeCalls).toBe(1);

		await connection.close();
	});

	it("auto-backgrounds slow MCP calls only when ctx.hasUI is true", async () => {
		process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS = "30";
		const def = createMcpToolDefinition({
			server: "srv",
			tool: { name: "slow", inputSchema: { type: "object", properties: {} } },
			name: "mcp__srv__slow",
			exposure: "direct",
			namespace: { name: "srv" },
			timeoutMs: 5_000,
			getClient: async () => ({
				callTool: async () => {
					await new Promise((r) => setTimeout(r, 80));
					return { content: [{ type: "text", text: "finished-slow" }] } satisfies CallToolResult;
				},
			}),
		});

		const headless = await def.execute("id-1", {}, undefined, undefined, {
			hasUI: false,
			cwd: process.cwd(),
		} as unknown as ExtensionToolContext);
		const headlessFirst = headless.content[0];
		expect(headlessFirst && headlessFirst.type === "text" ? headlessFirst.text : "").toBe("finished-slow");

		const interactive = await def.execute("id-2", {}, undefined, undefined, {
			hasUI: true,
			cwd: process.cwd(),
		} as unknown as ExtensionToolContext);
		const interactiveFirst = interactive.content[0];
		expect(interactiveFirst && interactiveFirst.type === "text" ? interactiveFirst.text : "").toContain(
			"moved to background",
		);
	});

	it("clamps tool_search limit to MAX_TOOL_SEARCH_LIMIT = 30", async () => {
		expect(MAX_TOOL_SEARCH_LIMIT).toBe(30);
		const allTools = Array.from({ length: 40 }, (_, i) => ({
			name: `mcp__srv__item_${i}`,
			description: `Find item number ${i} in database`,
			parameters: { type: "object", properties: {} },
			exposure: "deferred" as const,
		}));
		let active: string[] = [];
		const tool = createToolSearchToolDefinition({
			tools: {
				getAllTools: () => allTools as unknown as ToolInfo[],
				getActiveTools: () => active,
				setActiveTools: (next) => {
					active = next;
				},
			},
		});
		const res = await tool.execute(
			"tc-1",
			{ query: "item database", limit: 100 },
			undefined,
			undefined,
			{} as unknown as ExtensionToolContext,
		);
		expect(res.details.loaded).toHaveLength(30);
		const searchFirst = res.content[0];
		expect(searchFirst && searchFirst.type === "text" ? searchFirst.text : "").toContain("clamped to 30");
	});

	it("handles MCP Tasks polling, input_required elicitation, 0o600 persistence, and resume", async () => {
		const agentDir = makeTempDir("nycode-tasks-");
		const reg = new RunRegistry();
		let status: "working" | "input_required" | "completed" = "working";
		let completedResult: CallToolResult | undefined;

		const client: McpTaskClient = {
			createToolTask: async () => ({ task: { taskId: "t-1", status: "working", pollIntervalMs: 250 } }),
			getTask: async () => {
				if (status === "working") status = "input_required";
				return {
					taskId: "t-1",
					status,
					pollIntervalMs: 250,
					...(status === "input_required" ? { inputRequest: { mode: "form", message: "Approve?" } } : {}),
				};
			},
			updateTask: async () => {
				status = "completed";
				return { taskId: "t-1", status };
			},
			getTaskResult: async () => ({ content: [{ type: "text", text: "task-done" }] }),
			cancelTask: async () => ({ taskId: "t-1", status: "cancelled" }),
		};

		const mgr1 = new McpTaskManager({
			agentDir,
			sessionId: "sess-tasks",
			cwd: process.cwd(),
			runRegistry: reg,
			onElicitation: async () => ({ action: "accept", content: { ok: true } }),
			onComplete: (_t, res) => {
				completedResult = res;
			},
		});
		await mgr1.startTask("srv", "build", {}, client);
		expect(statSync(mgr1.path).mode & 0o777).toBe(0o600);
		mgr1.dispose();

		// Resume in a fresh manager instance and drive pollOnce.
		const mgr2 = new McpTaskManager({
			agentDir,
			sessionId: "sess-tasks",
			cwd: process.cwd(),
			onElicitation: async () => ({ action: "accept", content: { ok: true } }),
			onComplete: (_t, res) => {
				completedResult = res;
			},
		});
		const resumed = mgr2.loadPersisted();
		expect(resumed).toHaveLength(1);
		const updated = await mgr2.pollOnce("t-1", client);
		expect(updated?.status).toBe("completed");
		expect(completedResult?.content).toEqual([{ type: "text", text: "task-done" }]);
		mgr2.dispose();
	});

	it("validates Elicitation URLs, declines without UI, supports hooks, and registers MCP Prompts", async () => {
		expect(validateElicitationUrl("https://example.com/auth").ok).toBe(true);
		expect(validateElicitationUrl("javascript:alert(1)").ok).toBe(false);
		expect(validateElicitationUrl("file:///etc/passwd").ok).toBe(false);
		expect(validateElicitationUrl(`https://example.com/${"a".repeat(8_001)}`).ok).toBe(false);

		const declined = await handleElicitation("srv", { mode: "form", message: "Enter secret" });
		expect(declined).toEqual({ action: "decline" });

		const hookAccepted = await handleElicitation(
			"srv",
			{ mode: "form", message: "Enter secret" },
			{ hooks: { onElicitation: () => ({ action: "accept", content: { key: "from-hook" } }) } },
		);
		expect(hookAccepted).toEqual({ action: "accept", content: { key: "from-hook" } });

		const registered: string[] = [];
		const sent: string[] = [];
		const handlers = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
		const fakeNycode = {
			registerCommand: (name: string, opts: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
				registered.push(name);
				handlers.set(name, opts.handler);
			},
			unregisterCommand: () => true,
			sendUserMessage: (text: string) => sent.push(text),
		};
		const promptReg = new McpPromptRegistry();
		promptReg.sync(
			"docs",
			[{ name: "summarize", arguments: [{ name: "topic", required: true }] }],
			async (_name, args) => ({
				messages: [{ role: "user", content: { type: "text", text: `Summary of ${args.topic}` } }],
			}),
			fakeNycode as unknown as ExtensionAPI,
		);
		expect(registered).toEqual(["docs:summarize", "mcp__docs__summarize"]);
		const summarizeHandler = handlers.get("docs:summarize");
		expect(summarizeHandler).toBeDefined();
		await summarizeHandler?.("topic=mcp", { ui: { notify: () => {} } });
		expect(sent).toEqual(["Summary of mcp"]);
	});
});
