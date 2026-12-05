import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpError, type McpTransport, type McpTransportMessageListener } from "@nycode/mcp";
import { describe, expect, it } from "vitest";
import { parseArgs, reconcileExtensionFlags } from "../../../src/cli/args/args.ts";
import { isLikelyBinaryBuffer, processFileArguments } from "../../../src/cli/file-processor.ts";
import { AuthStorage, InMemoryAuthStorageBackend } from "../../../src/core/auth/auth-storage.ts";
import { collectNycodeEnvVariableNames } from "../../../src/core/bug-report/bug-report.ts";
import { createEventBus } from "../../../src/core/event-bus.ts";
import {
	createExtensionRuntime,
	ExtensionRunner,
	loadExtensionFromFactory,
} from "../../../src/core/extensions/index.ts";
import { createManagedTimers } from "../../../src/core/extensions/managed-timers.ts";
import { ModelRegistry } from "../../../src/core/models/model-registry.ts";
import { resolvePathScopedModels } from "../../../src/core/models/model-resolver.ts";
import { ModelRuntime } from "../../../src/core/models/model-runtime.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import { resolveToolTimeoutMs, TOOL_TIMEOUTS_MS } from "../../../src/core/tools/timeouts.ts";
import { consumeLastPermissionSteerNote } from "../../../src/extensions/_shared/ui/permission-steer.ts";
import {
	isRecoverableMcpSessionError,
	McpOAuthCredentialStore,
	McpServerConnection,
} from "../../../src/extensions/mcp/runtime/runtime.ts";
import {
	APPROVE_ARM_MS,
	CartaoConfirmar,
	installConfirm,
	labelsFor,
} from "../../../src/extensions/sheet-dialogs/confirm.ts";

describe("Track 3: CLI two-pass extension flag reconciliation", () => {
	it("restores trailing positional prompts swallowed by boolean extension flags in Pass 1", () => {
		// Not a built-in boolean flag (unlike --plan), so Pass 1 swallows the prompt.
		const raw = ["--dry-run", "Fix the flaky test"];
		const pass1 = parseArgs(raw);
		expect(pass1.unknownFlags.get("dry-run")).toBe("Fix the flaky test");
		expect(pass1.messages).toEqual([]);

		reconcileExtensionFlags(raw, pass1, [
			{
				flags: new Map([
					["dry-run", { type: "boolean" }],
					["profile", { type: "string" }],
				]),
			},
		]);
		expect(pass1.unknownFlags.get("dry-run")).toBe(true);
		expect(pass1.messages).toEqual(["Fix the flaky test"]);
	});

	it("parses --flag=false for boolean flags and preserves string extension flag values", () => {
		const raw = ["--plan=false", "--profile", "staging", "Deploy check"];
		const parsed = parseArgs(raw);
		reconcileExtensionFlags(raw, parsed, [
			{
				flags: new Map([
					["plan", { type: "boolean" }],
					["profile", { type: "string" }],
				]),
			},
		]);
		expect(parsed.unknownFlags.get("plan")).toBe(false);
		expect(parsed.unknownFlags.get("profile")).toBe("staging");
		expect(parsed.messages).toEqual(["Deploy check"]);
		expect(parsed.diagnostics).toEqual([]);
	});

	it("reports an error diagnostic when a boolean extension flag receives a non-boolean =value", () => {
		const raw = ["--plan=maybe"];
		const parsed = parseArgs(raw, new Map([["plan", { type: "boolean" }]]));
		expect(parsed.diagnostics).toEqual([
			{ type: "error", message: 'Extension flag "--plan" expects true or false, got "maybe"' },
		]);
	});
});

describe("Track 3: @file size caps and binary/UTF-8 guard + bug-report env names", () => {
	it("rejects binary/NUL/invalid-UTF-8 and oversized @file attachments while accepting multi-byte UTF-8", async () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-fileproc-"));
		try {
			const okPath = join(dir, "ok.md");
			// Include multi-byte UTF-8 straddling byte 8190..8194 to exercise boundary alignment
			const prefix = "a".repeat(8190);
			writeFileSync(okPath, `${prefix}ação ok`, "utf-8");

			const binPath = join(dir, "bad.bin");
			writeFileSync(binPath, Buffer.from([0x53, 0x51, 0x4c, 0x00, 0x01]));

			const invalidUtf8 = Buffer.from([0xff, 0xfe, 0xfd]);
			expect(isLikelyBinaryBuffer(invalidUtf8)).toBe(true);
			expect(isLikelyBinaryBuffer(Buffer.from(`${prefix}ação ok`, "utf-8"))).toBe(false);

			const processed = await processFileArguments([okPath], {
				cwd: dir,
				onError: (msg) => {
					throw new Error(msg);
				},
			});
			expect(processed.text).toContain("ação ok");

			await expect(
				processFileArguments([binPath], {
					cwd: dir,
					onError: (msg) => {
						throw new Error(msg);
					},
				}),
			).rejects.toThrow(/Binary or non-UTF-8/);

			await expect(
				processFileArguments([okPath], {
					cwd: dir,
					maxTextBytes: 100,
					onError: (msg) => {
						throw new Error(msg);
					},
				}),
			).rejects.toThrow(/exceeds maximum text attachment size/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("collects only NYCODE_* env variable names, without legacy PI_* or secret keys", () => {
		const names = collectNycodeEnvVariableNames({
			NYCODE_OFFLINE: "1",
			NYCODE_COMPACT_AT: "120000",
			PI_LEGACY_FLAG: "true",
			ANTHROPIC_API_KEY: "sk-ant-secret",
			PATH: "/usr/bin",
		});
		expect(names).toEqual(["NYCODE_COMPACT_AT", "NYCODE_OFFLINE"]);
	});
});

describe("Track 3: pathScopedModels resolution & tool timeouts / MCP session recovery", () => {
	it("selects longest matching directory-boundary prefix in resolvePathScopedModels", () => {
		const rules = [
			{ path: "/work", models: ["anthropic/claude-haiku-4-5"] },
			{ path: "/work/nycode", models: ["anthropic/claude-opus-4-6", "openai/gpt-5"] },
		];
		expect(resolvePathScopedModels("/work/nycode/packages/ai", rules, ["default/m"])).toEqual([
			"anthropic/claude-opus-4-6",
			"openai/gpt-5",
		]);
		// "/work/nycode-other" must NOT match "/work/nycode"! Matches "/work" instead.
		expect(resolvePathScopedModels("/work/nycode-other", rules, ["default/m"])).toEqual([
			"anthropic/claude-haiku-4-5",
		]);
		expect(resolvePathScopedModels("/tmp/unrelated", rules, ["default/m"])).toEqual(["default/m"]);
	});

	it("clamps tool timeouts via central TOOL_TIMEOUTS_MS registry and classifies recoverable MCP session errors", () => {
		expect(resolveToolTimeoutMs("mcp_call", undefined)).toBe(TOOL_TIMEOUTS_MS.mcp_call.defaultMs);
		expect(resolveToolTimeoutMs("mcp_call", 50)).toBe(TOOL_TIMEOUTS_MS.mcp_call.minMs);
		expect(resolveToolTimeoutMs("mcp_call", 99_999_999)).toBe(TOOL_TIMEOUTS_MS.mcp_call.maxMs);

		expect(isRecoverableMcpSessionError(new McpError(-32001, "Session not found"))).toBe(true);
		expect(isRecoverableMcpSessionError(new Error("read ECONNRESET"))).toBe(true);
		expect(isRecoverableMcpSessionError(new Error("Transport is closed"))).toBe(true);
		expect(isRecoverableMcpSessionError(new McpError(-32602, "Invalid params"))).toBe(false);
	});

	it("transparently reconnects MCP once on -32001 Session not found", async () => {
		let transportCount = 0;
		let callAttempts = 0;
		const dir = mkdtempSync(join(tmpdir(), "nycode-mcp-retry-"));
		try {
			const createFakeTransport = (): McpTransport => {
				transportCount++;
				const currentTransport = transportCount;
				let messageHandler: McpTransportMessageListener | undefined;
				return {
					async start() {},
					onMessage(handler) {
						messageHandler = handler;
						return () => {};
					},
					onClose() {
						return () => {};
					},
					onError() {
						return () => {};
					},
					async send(msg: any) {
						if (msg.method === "initialize") {
							queueMicrotask(() =>
								messageHandler?.({
									jsonrpc: "2.0",
									id: msg.id,
									result: {
										protocolVersion: "2024-11-05",
										capabilities: { tools: {} },
										serverInfo: { name: "fake", version: "1.0.0" },
									},
								}),
							);
							return;
						}
						if (msg.method === "tools/list") {
							queueMicrotask(() =>
								messageHandler?.({
									jsonrpc: "2.0",
									id: msg.id,
									result: { tools: [{ name: "ping", inputSchema: { type: "object" } }] },
								}),
							);
							return;
						}
						if (msg.method === "tools/call") {
							callAttempts++;
							queueMicrotask(() => {
								if (currentTransport === 1) {
									messageHandler?.({
										jsonrpc: "2.0",
										id: msg.id,
										error: { code: -32001, message: "Session not found" },
									});
								} else {
									messageHandler?.({
										jsonrpc: "2.0",
										id: msg.id,
										result: { content: [{ type: "text", text: "pong" }] },
									});
								}
							});
						}
					},
					async close() {},
				};
			};

			const conn = new McpServerConnection({
				entry: {
					name: "demo",
					source: "test",
					scope: "global",
					config: { url: "https://mcp.example.invalid/sse", headers: { Authorization: "Bearer x" } },
				},
				cwd: dir,
				createTransport: createFakeTransport,
				credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
				onTools: () => {},
				unusedCloseMs: 60_000,
			});

			const res = await conn.callTool("ping", {}, {});
			expect(transportCount).toBe(2);
			expect(callAttempts).toBe(2);
			expect(res.content).toEqual([{ type: "text", text: "pong" }]);
			await conn.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("Track 3: ExtensionRunner fail-closed emitToolCall, ManagedTimers, and CartaoConfirmar UX", () => {
	it("fails closed on thrown or hung tool_call handlers, but pauses timeout while UI confirm prompt is open", async () => {
		const runtimeModel = await ModelRuntime.create({
			credentials: AuthStorage.inMemory({}),
			modelsPath: null,
			refreshOnCreate: false,
		});
		const modelRegistry = new ModelRegistry(runtimeModel);
		const sessionManager = SessionManager.inMemory();

		// 1) Throwing handler fails closed and emits ExtensionError
		const extRuntime1 = createExtensionRuntime();
		const throwingExt = await loadExtensionFromFactory(
			(nycode) => {
				nycode.on("tool_call", () => {
					throw new Error("boom in hook");
				});
			},
			"/tmp",
			createEventBus(),
			extRuntime1,
			"throwing-ext",
		);
		const runner1 = new ExtensionRunner([throwingExt], extRuntime1, "/tmp", sessionManager, modelRegistry);
		const errors1: string[] = [];
		runner1.onError((e) => errors1.push(e.error));
		const throwOutcome = await runner1.emitToolCall({
			type: "tool_call",
			toolName: "bash",
			toolCallId: "tc1",
			input: { command: "ls" },
		});
		expect(throwOutcome).toMatchObject({ block: true });
		expect(throwOutcome?.reason).toContain("boom in hook");
		expect(errors1).toEqual(["boom in hook"]);

		// 2) Hung non-UI handler times out and fails closed
		const extRuntime2 = createExtensionRuntime();
		const hungExt = await loadExtensionFromFactory(
			(nycode) => {
				nycode.on("tool_call", async () => {
					await new Promise(() => {});
				});
			},
			"/tmp",
			createEventBus(),
			extRuntime2,
			"hung-ext",
		);
		const runner2 = new ExtensionRunner([hungExt], extRuntime2, "/tmp", sessionManager, modelRegistry);
		runner2.setToolCallTimeoutMs(40);
		const hungOutcome = await runner2.emitToolCall({
			type: "tool_call",
			toolName: "bash",
			toolCallId: "tc2",
			input: { command: "ls" },
		});
		expect(hungOutcome).toMatchObject({ block: true });
		expect(hungOutcome?.reason).toContain("timed out");

		// 3) Handler awaiting ctx.ui.confirm does NOT time out while UI prompt is open
		const extRuntime3 = createExtensionRuntime();
		const uiExt = await loadExtensionFromFactory(
			(nycode) => {
				nycode.on("tool_call", async (_ev, ctx) => {
					const allowed = await ctx.ui.confirm("Allow?", "Check");
					return allowed ? undefined : { block: true, reason: "declined" };
				});
			},
			"/tmp",
			createEventBus(),
			extRuntime3,
			"ui-ext",
		);
		const runner3 = new ExtensionRunner([uiExt], extRuntime3, "/tmp", sessionManager, modelRegistry);
		runner3.setToolCallTimeoutMs(40);
		runner3.setUIContext(
			{
				...(runner3.getUIContext() as any),
				confirm: async () => {
					await new Promise((r) => setTimeout(r, 90));
					return true;
				},
			},
			"tui",
		);
		const uiOutcome = await runner3.emitToolCall({
			type: "tool_call",
			toolName: "bash",
			toolCallId: "tc3",
			input: { command: "ls" },
		});
		expect(uiOutcome).toBeUndefined();
	});

	it("clears all ManagedTimers automatically on session_shutdown", () => {
		let shutdownHandler: (() => void) | undefined;
		const timers = createManagedTimers({
			on(event: string, handler: (...args: any[]) => any) {
				if (event === "session_shutdown") shutdownHandler = () => handler();
			},
		} as any);

		let fired = false;
		timers.setTimeout(() => {
			fired = true;
		}, 10_000);
		timers.setInterval(() => {
			fired = true;
		}, 10_000);
		expect(timers.activeCount).toBe(2);
		shutdownHandler?.();
		expect(timers.activeCount).toBe(0);
		expect(fired).toBe(false);
	});

	it("enforces APPROVE_ARM_MS against accidental Enter and captures inline deny-and-steer feedback", async () => {
		const theme = {
			fg: (_c: string, s: string) => s,
			bg: (_c: string, s: string) => s,
			bold: (s: string) => s,
		};
		const now = 1000;
		const results: boolean[] = [];
		const steers: string[] = [];
		const card = new CartaoConfirmar(
			theme,
			labelsFor("Allow this command?"),
			"rm -rf dist",
			(v) => results.push(v),
			() => {},
			() => 40,
			{
				armMs: APPROVE_ARM_MS,
				now: () => now,
				onSteerDraft: (draft) => steers.push(draft),
			},
		);
		card.render(80);

		// Switch to "Permitir" and press Enter before APPROVE_ARM_MS -> blocked!
		card.handleInput("\x1b[C");
		card.handleInput("\r");
		expect(results).toEqual([]);

		// Switch back to "Não permitir", type inline steering feedback + Backspace, press Enter -> declines immediately with draft!
		card.handleInput("\x1b[D");
		card.handleInput("use ./test.shx");
		card.handleInput("\x7f"); // backspace 'x'
		expect(card.render(80).some((line) => line.includes("Orientação ao recusar: use ./test.sh"))).toBe(true);
		card.handleInput("\r");
		expect(results).toEqual([false]);
		expect(steers).toEqual(["use ./test.sh"]);

		// Verify installConfirm wires consumeLastPermissionSteerNote + setEditorText
		let editorText = "";
		const ui: any = {
			select: async () => "Não",
			confirm: async () => false,
			setEditorText: (txt: string) => {
				editorText = txt;
			},
			custom: async (factory: any) => {
				let out = false;
				const c = factory({ requestRender() {}, terminal: { rows: 40 } }, theme, undefined, (r: boolean) => {
					out = r;
				});
				c.render(80);
				c.handleInput("run vitest on single file");
				c.handleInput("\r");
				return out;
			},
		};
		installConfirm(ui);
		const confirmed = await ui.confirm("Allow this command?", "npm test");
		expect(confirmed).toBe(false);
		expect(editorText).toBe("run vitest on single file");
		expect(consumeLastPermissionSteerNote()).toBe("run vitest on single file");
		expect(consumeLastPermissionSteerNote()).toBeUndefined();
	});
});
