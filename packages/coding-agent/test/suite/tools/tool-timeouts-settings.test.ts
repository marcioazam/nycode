// `tools.timeouts` in settings.json reaches bash, MCP and the extension tool_call guard (audit finding 07).
import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryAuthStorageBackend } from "../../../src/core/auth/auth-storage.ts";
import { resolveNycodeSettings } from "../../../src/core/settings/settings-nycode.ts";
import { decideTimeout } from "../../../src/core/tools/shell/bash-timeout.ts";
import { McpOAuthCredentialStore } from "../../../src/extensions/mcp/oauth/oauth.ts";
import { McpServerConnection } from "../../../src/extensions/mcp/runtime/runtime.ts";
import { createHarness, type Harness } from "../harness.ts";

const harnesses: Harness[] = [];
afterEach(() => {
	for (const harness of harnesses.splice(0)) harness.cleanup();
});

function mcpConnection(timeout: number | undefined, defaultTimeoutMs: number): McpServerConnection {
	return new McpServerConnection({
		entry: {
			name: "demo",
			source: "test",
			scope: "global",
			config: { url: "https://mcp.example.invalid/sse", ...(timeout === undefined ? {} : { timeout }) },
		},
		cwd: "/",
		createTransport: () => {
			throw new Error("not connected in this test");
		},
		credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
		onTools: () => {},
		defaultTimeoutMs,
	});
}

describe("tools.timeouts resolution", () => {
	it("defaults to the current production timeouts", () => {
		expect(resolveNycodeSettings({}, {}).tools.timeouts).toEqual({
			bash: 600_000,
			web_fetch: 20_000,
			mcp_call: 60_000,
			extension_tool_call: 30_000,
		});
	});

	it("clamps configured values to each kind's bounds and skips malformed ones", () => {
		const timeouts = resolveNycodeSettings(
			{ tools: { timeouts: { bash: 9_999_999, web_fetch: 5, mcp_call: 90_000, extension_tool_call: -1 } } },
			{},
		).tools.timeouts;
		expect(timeouts).toEqual({ bash: 1_800_000, web_fetch: 1_000, mcp_call: 90_000, extension_tool_call: 30_000 });
	});
});

describe("bash default timeout", () => {
	it("uses the configured default when the call sets none, below the env override", () => {
		expect(decideTimeout(undefined, {}, 45)).toBe(45);
		expect(decideTimeout(10, {}, 45)).toBe(10);
		expect(decideTimeout(undefined, { BASH_DEFAULT_TIMEOUT_MS: "90000" }, 45)).toBe(90);
	});
});

describe("MCP request timeout", () => {
	it("uses tools.timeouts.mcp_call unless the server sets its own timeout", () => {
		expect(mcpConnection(undefined, 90_000).timeoutMs).toBe(90_000);
		expect(mcpConnection(5, 90_000).timeoutMs).toBe(5_000);
	});
});

describe("extension tool_call guard timeout", () => {
	it("blocks a tool call whose guard outlives tools.timeouts.extension_tool_call", async () => {
		let executed = false;
		const echo: AgentTool = {
			name: "echo",
			label: "Echo",
			description: "Echo text back",
			parameters: Type.Object({ text: Type.String() }),
			execute: async () => {
				executed = true;
				return { content: [{ type: "text", text: "echoed" }], details: undefined };
			},
		};
		const harness = await createHarness({
			tools: [echo],
			settings: { tools: { timeouts: { extension_tool_call: 50 } } },
			extensionFactories: [
				(nycode) => {
					nycode.on("tool_call", () => new Promise(() => {}));
				},
			],
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("echo", { text: "hi" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("hi");

		expect(executed).toBe(false);
		expect(harness.session.messages.find((m) => m.role === "toolResult" && m.isError)).toBeDefined();
	});
});
