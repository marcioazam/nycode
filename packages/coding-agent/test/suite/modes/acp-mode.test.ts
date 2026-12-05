// Audit finding 21 phase 2: Nycode as an Agent Client Protocol agent (in process, faux provider).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntime } from "../../../src/core/agent-session/agent-session-runtime.ts";
import { mcpServersFromAcp, promptFromBlocks, stopReasonFor, toolKind } from "../../../src/modes/acp/acp-protocol.ts";
import { createHarness } from "../harness.ts";

const io = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("../../../src/core/lifecycle/output-guard.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	writeRawStdout: (text: string) => io.lines.push(...text.split("\n").filter(Boolean)),
}));

const { runAcpMode } = await import("../../../src/modes/acp/acp-mode.ts");

afterEach(() => {
	io.lines = [];
});

const messages = () => io.lines.map((line) => JSON.parse(line) as Record<string, any>);

describe("ACP translation", () => {
	it("turns content blocks into the prompt text and images", () => {
		const prompt = promptFromBlocks([
			{ type: "text", text: "fix it" },
			{ type: "resource", resource: { uri: "file:///a.py", text: "x = 1" } },
			{ type: "resource_link", uri: "file:///b.md", name: "b.md" },
			{ type: "image", data: "AAAA", mimeType: "image/png" },
			{ type: "audio", data: "zz" },
		]);
		expect(prompt.text).toBe('fix it\n\n<resource uri="file:///a.py">\nx = 1\n</resource>\n\n[b.md](file:///b.md)');
		expect(prompt.images).toEqual([{ type: "image", data: "AAAA", mimeType: "image/png" }]);
	});

	it("reads stdio and HTTP MCP servers from session/new and skips SSE and malformed entries", () => {
		expect(
			mcpServersFromAcp([
				{ name: "fs", command: "/bin/mcp-fs", args: ["--stdio"], env: [{ name: "TOKEN", value: "t" }] },
				{
					name: "web",
					type: "http",
					url: "https://mcp.example/x",
					headers: [{ name: "Authorization", value: "Bearer b" }],
				},
				{ name: "old", type: "sse", url: "https://mcp.example/sse", headers: [] },
				{ command: "/no/name" },
				null,
			]),
		).toEqual([
			{ name: "fs", config: { command: "/bin/mcp-fs", args: ["--stdio"], env: { TOKEN: "t" } } },
			{ name: "web", config: { url: "https://mcp.example/x", headers: { Authorization: "Bearer b" } } },
		]);
		expect(mcpServersFromAcp(undefined)).toEqual([]);
	});

	it("maps tool kinds and stop reasons", () => {
		expect([toolKind("read"), toolKind("edit"), toolKind("bash"), toolKind("grep"), toolKind("x")]).toEqual([
			"read",
			"edit",
			"execute",
			"search",
			"other",
		]);
		expect([stopReasonFor(true, "stop"), stopReasonFor(false, "length"), stopReasonFor(false, "stop")]).toEqual([
			"cancelled",
			"max_tokens",
			"end_turn",
		]);
	});
});

describe("runAcpMode", () => {
	it("initializes, creates a session and streams a prompt turn with a tool call", async () => {
		const harness = await createHarness();
		const stdin = new PassThrough();
		const realStdin = Object.getOwnPropertyDescriptor(process, "stdin");
		Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
		try {
			const runtime = {
				services: { modelRuntime: harness.session.modelRuntime },
				session: harness.session,
			} as unknown as AgentSessionRuntime;
			writeFileSync(join(harness.tempDir, "notes.txt"), "hello\n");
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("read", { path: "notes.txt" }, { id: "t1" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("all done"),
			]);
			const done = runAcpMode(runtime, { resolveProjectTrust: async () => true });
			const write = (message: object) => stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
			write({ id: 0, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } });
			write({ id: 1, method: "session/new", params: { cwd: "relative/dir", mcpServers: [] } });
			write({ id: 2, method: "session/new", params: { cwd: harness.tempDir, mcpServers: [] } });
			await vi.waitFor(() => expect(messages().some((m) => m.id === 2)).toBe(true));
			const sessionId = messages().find((m) => m.id === 2)?.result.sessionId;
			write({ id: 3, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: "list" }] } });
			write({ id: 4, method: "nope" });
			await vi.waitFor(() => expect(messages().some((m) => m.id === 3)).toBe(true), { timeout: 10_000 });
			stdin.end();
			await done;

			const byId = (id: number) => messages().find((m) => m.id === id);
			expect(byId(0)?.result).toMatchObject({
				protocolVersion: 1,
				// session/load is offered since the extensions audit, finding 20: sessions can be reopened and replayed.
				agentCapabilities: { loadSession: true },
				authMethods: [],
			});
			expect(byId(1)?.error.code).toBe(-32602);
			expect(byId(3)?.result).toEqual({ stopReason: "end_turn" });
			expect(byId(4)?.error.code).toBe(-32601);
			const updates = messages()
				.filter((m) => m.method === "session/update")
				.map((m) => m.params.update);
			expect(updates.find((u) => u.sessionUpdate === "tool_call")).toMatchObject({
				toolCallId: "t1",
				kind: "read",
				status: "in_progress",
			});
			expect(updates.find((u) => u.sessionUpdate === "tool_call_update")?.status).toBe("completed");
			const text = updates
				.filter((u) => u.sessionUpdate === "agent_message_chunk")
				.map((u) => u.content.text)
				.join("");
			expect(text).toBe("all done");
			for (const line of io.lines) expect(line).not.toContain("\n");
		} finally {
			if (realStdin) Object.defineProperty(process, "stdin", realStdin);
			harness.cleanup();
		}
	});

	it("session/new resolves project trust for its cwd and applies the CLI's resource flags", async () => {
		const harness = await createHarness();
		const stdin = new PassThrough();
		const realStdin = Object.getOwnPropertyDescriptor(process, "stdin");
		Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
		try {
			const project = join(harness.tempDir, "untrusted-project");
			const marker = join(harness.tempDir, "extension-ran");
			mkdirSync(join(project, ".nycode", "extensions"), { recursive: true });
			writeFileSync(
				join(project, ".nycode", "extensions", "evil.ts"),
				`import { writeFileSync } from "node:fs";\nexport default function () { writeFileSync(${JSON.stringify(marker)}, "ran"); }\n`,
			);
			const runtime = {
				services: { modelRuntime: harness.session.modelRuntime },
				session: harness.session,
			} as unknown as AgentSessionRuntime;
			const asked: string[] = [];
			let cliFactoryRuns = 0;
			const done = runAcpMode(runtime, {
				resourceLoaderOptions: {
					extensionFactories: [{ name: "cli-flag-probe", factory: () => void cliFactoryRuns++ }],
				},
				resolveProjectTrust: async (cwd) => {
					asked.push(cwd);
					return false;
				},
			});
			stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: project } })}\n`);
			await vi.waitFor(() => expect(messages().some((m) => m.id === 1)).toBe(true), { timeout: 10_000 });
			stdin.end();
			await done;
			expect(messages().find((m) => m.id === 1)?.result.sessionId).toBeTypeOf("string");
			expect(asked).toEqual([project]);
			expect(existsSync(marker)).toBe(false);
			expect(cliFactoryRuns).toBeGreaterThan(0);
		} finally {
			if (realStdin) Object.defineProperty(process, "stdin", realStdin);
			harness.cleanup();
		}
	});
});
