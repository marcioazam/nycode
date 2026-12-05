// Audit finding 20 (B-11), the CLI bridge pieces with a consumer: the environment a child process inherits
// (NYCODE_MCP_ENV_FILTER=1 for MCP stdio servers) and the detector of `context` handlers that inject unsaved messages
// into the history and so rewrite the prompt cache every turn.
import type { AgentMessage } from "@nycode/agent-core";
import { fauxAssistantMessage } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mcpEnvFilterEnabled, sanitizeCliChildEnv } from "../../../src/core/exec/child-env.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { CacheBustTracker, prefixInjection } from "../../../src/core/prompt-cache/prefix-cache-guard.ts";
import type { McpServerEntry } from "../../../src/extensions/mcp/config.ts";
import { createDefaultTransport } from "../../../src/extensions/mcp/runtime/runtime.ts";
import { createHarness, type Harness } from "../../suite/harness.ts";

const harnesses: Harness[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

describe("sanitizeCliChildEnv", () => {
	it("drops session markers, storage overrides and credentials, and keeps the rest", () => {
		const env = sanitizeCliChildEnv({
			PATH: "/bin",
			HOME: "/home/u",
			LANG: "C",
			NYCODE_SUBAGENT: "1",
			NYCODE_SUBAGENT_DEPTH: "2",
			NYCODE_PERMISSION_MODE: "plan",
			NYCODE_BYPASS_PERMISSIONS: "1",
			NYCODE_MAX_BUDGET_USD: "5",
			NYCODE_CODING_AGENT_DIR: "/home/u/.nycode/agent",
			CLAUDE_CONFIG_DIR: "/home/u/.claude",
			ANTHROPIC_API_KEY: `sk-${"x".repeat(8)}`,
			GITHUB_TOKEN: "t",
			NYCODE_THEME: "dark",
			UNSET: undefined,
		});
		expect(env).toEqual({ PATH: "/bin", HOME: "/home/u", LANG: "C", NYCODE_THEME: "dark" });
	});

	it("is opt-in for MCP stdio servers, whose declared env still reaches them", () => {
		expect(mcpEnvFilterEnabled({})).toBe(false);
		expect(mcpEnvFilterEnabled({ NYCODE_MCP_ENV_FILTER: "1" })).toBe(true);
		const entry = {
			name: "s",
			config: { command: "srv", env: { SERVER_TOKEN: "declared" } },
		} as unknown as McpServerEntry;
		const optionsOf = (transport: unknown) =>
			(transport as { options: { env?: Record<string, string>; inheritEnv?: boolean } }).options;
		vi.stubEnv("ANTHROPIC_API_KEY", `sk-${"y".repeat(8)}`);
		expect(optionsOf(createDefaultTransport(entry, "/tmp", undefined))).toMatchObject({
			env: { SERVER_TOKEN: "declared" },
		});
		expect(optionsOf(createDefaultTransport(entry, "/tmp", undefined)).inheritEnv).toBeUndefined();
		vi.stubEnv("NYCODE_MCP_ENV_FILTER", "1");
		const filtered = optionsOf(createDefaultTransport(entry, "/tmp", undefined));
		expect(filtered.inheritEnv).toBe(false);
		expect(filtered.env?.SERVER_TOKEN).toBe("declared");
		expect(filtered.env?.ANTHROPIC_API_KEY).toBeUndefined();
		expect(filtered.env?.PATH).toBe(process.env.PATH);
	});
});

const msg = (role: "user" | "assistant", timestamp: number, text = "t"): AgentMessage =>
	role === "user"
		? { role, content: [{ type: "text", text }], timestamp }
		: ({ ...fauxAssistantMessage(text), timestamp } as AgentMessage);

describe("cache-busting context handlers", () => {
	it("flags a message added before the latest user message, not one appended or a rewritten copy", () => {
		const history = [msg("user", 1), msg("assistant", 2), msg("user", 3)];
		expect(prefixInjection(history, [...history, msg("user", 9)])).toBeUndefined();
		expect(
			prefixInjection(
				history,
				history.map((m) => ({ ...m })),
			),
		).toBeUndefined();
		expect(
			prefixInjection(history, [history[0]!, msg("user", 7, "now: 12:00"), ...history.slice(1)] as AgentMessage[]),
		).toBe(1);
		const tracker = new CacheBustTracker();
		const injected = [msg("user", 7), ...history];
		expect(tracker.check("ext.ts", history, injected)).toContain("position 0");
		expect(tracker.check("ext.ts", history, injected)).toBeUndefined();
		expect(tracker.check("other.ts", history, history)).toBeUndefined();
	});

	it("reports an injecting extension once through the extension error channel", async () => {
		const injector = (nycode: ExtensionAPI): void => {
			nycode.on("context", (event) => ({
				messages: [
					{ role: "user", content: [{ type: "text", text: `clock ${Date.now()}` }], timestamp: Date.now() + 1 },
					...event.messages,
				],
			}));
		};
		const harness = await createHarness({ extensionFactories: [injector] });
		harnesses.push(harness);
		harness.allowPrefixBreak("the extension under test injects a clock message before the history on purpose");
		const errors: string[] = [];
		await harness.session.bindExtensions({ onError: (error) => errors.push(error.error) });
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await harness.session.prompt("first");
		await harness.session.prompt("second");
		expect(errors.filter((e) => e.includes("re-writes its cache"))).toHaveLength(1);
	});
});
