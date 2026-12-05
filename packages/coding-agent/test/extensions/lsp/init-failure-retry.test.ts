// Regression test for S02B0-005: a failed LSP initialize must tear down the half-open
// client/process and allow post-backoff retry to start a clean server without sending
// textDocument/didOpen before initialization completes.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import type { ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import lspExtension from "../../../src/extensions/lsp/index.ts";

const savedAgentDir = process.env[ENV_AGENT_DIR];

type Handler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;

function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

const HANG_THEN_RECOVER_SERVER = `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";

const logFile = process.env.LSP_TEST_LOG;
const markerFile = process.env.LSP_TEST_FIRST_RUN;
const shouldHang = !existsSync(markerFile);
if (shouldHang) writeFileSync(markerFile, String(process.pid));

let buffer = Buffer.alloc(0);

function send(message) {
	const json = JSON.stringify({ jsonrpc: "2.0", ...message });
	process.stdout.write(\`Content-Length: \${Buffer.byteLength(json)}\\r\\n\\r\\n\${json}\`);
}

function handle(message) {
	appendFileSync(logFile, JSON.stringify({ pid: process.pid, method: message.method }) + "\\n");
	if (message.method === "initialize") {
		if (shouldHang) return;
		send({ id: message.id, result: { capabilities: { textDocumentSync: { openClose: true, change: 1 } } } });
		return;
	}
	if (message.method === "textDocument/didOpen") {
		const uri = message.params.textDocument.uri;
		send({
			method: "textDocument/publishDiagnostics",
			params: {
				uri,
				diagnostics: [
					{
						range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
						severity: 1,
						message: "recovered error",
						source: "flaky",
					},
				],
			},
		});
		return;
	}
	if (message.method === "shutdown") {
		send({ id: message.id, result: null });
	} else if (message.method === "exit") {
		process.exit(0);
	}
}

process.stdin.on("data", (chunk) => {
	buffer = Buffer.concat([buffer, chunk]);
	for (;;) {
		const headerEnd = buffer.indexOf("\\r\\n\\r\\n");
		if (headerEnd < 0) return;
		const length = Number(/Content-Length: (\\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1]);
		if (buffer.length < headerEnd + 4 + length) return;
		const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString();
		buffer = buffer.subarray(headerEnd + 4 + length);
		handle(JSON.parse(body));
	}
});
`;

describe("LSP failed initialize recovery (S02B0-005)", () => {
	let base: string;
	let workspace: string;
	let ctx: ExtensionContext;
	const handlers = new Map<string, Handler>();

	beforeEach(() => {
		base = realpathSync(mkdtempSync(path.join(tmpdir(), "lsp-init-retry-")));
		const agentDir = path.join(base, "agent");
		process.env[ENV_AGENT_DIR] = agentDir;
		mkdirSync(agentDir, { recursive: true });
		workspace = path.join(base, "ws");
		mkdirSync(workspace);
		writeFileSync(path.join(workspace, "marker.root"), "");
		writeFileSync(path.join(workspace, "sample.txt"), "BAD\n");
		ctx = { cwd: workspace, hasUI: false } as unknown as ExtensionContext;
		handlers.clear();
		const api = {
			on: (name: string, fn: Handler) => handlers.set(name, fn),
			registerTool: () => undefined,
			registerMessageRenderer: () => undefined,
		};
		lspExtension(api as unknown as ExtensionAPI);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await handlers.get("session_shutdown")?.({}, ctx);
		if (savedAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = savedAgentDir;
		rmSync(base, { recursive: true, force: true });
	});

	it("terminates the failed child, never sends didOpen to it, and retries with a clean process after backoff", async () => {
		const serverScript = path.join(base, "flaky-server.mjs");
		const logFile = path.join(base, "events.jsonl");
		const markerFile = path.join(base, "first-run.pid");
		writeFileSync(serverScript, HANG_THEN_RECOVER_SERVER);
		writeFileSync(
			path.join(process.env[ENV_AGENT_DIR] ?? "", "lsp.json"),
			JSON.stringify({
				servers: [
					{
						id: "flaky",
						include: ["**/*.txt"],
						rootMarkers: ["marker.root"],
						bin: process.execPath,
						args: [serverScript],
						cwd: "{root}",
						env: { LSP_TEST_LOG: logFile, LSP_TEST_FIRST_RUN: markerFile },
						// Ceilings, not delays: node's startup under machine load can exceed 150 ms. The hung first run
						// still ends at the startup timeout; the second ends as soon as the diagnostics arrive.
						startupTimeoutMs: 2_000,
						diagnosticsWaitMs: 10_000,
					},
				],
			}),
		);

		const afterWrite = () =>
			handlers.get("tool_result")?.(
				{
					toolName: "write",
					isError: false,
					input: { path: "sample.txt" },
					content: [{ type: "text", text: "ok" }],
				},
				ctx,
			) as Promise<{ content: { text: string }[] } | undefined>;

		const first = await afterWrite();
		expect(first?.content[1]?.text).toContain("flaky initialize timed out");

		const readLog = () =>
			readFileSync(logFile, "utf8")
				.trim()
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as { pid: number; method: string });

		const afterFirst = readLog();
		expect(afterFirst).toHaveLength(1);
		const firstEntry = afterFirst[0];
		if (!firstEntry) throw new Error("expected initialize log entry");
		const firstPid = firstEntry.pid;
		expect(firstEntry.method).toBe("initialize");

		// The hung child from the failed initialize must be terminated rather than leaked.
		await vi.waitFor(() => expect(isPidAlive(firstPid)).toBe(false), { timeout: 2_000, interval: 25 });

		// Advance clock past the first exponential backoff (2s) and trigger another edit.
		const futureNow = Date.now() + 5_000;
		vi.spyOn(Date, "now").mockReturnValue(futureNow);

		const second = await afterWrite();
		expect(second?.content[1]?.text).toContain("recovered error");

		const afterSecond = readLog();
		const firstPidMethods = afterSecond.filter((e) => e.pid === firstPid).map((e) => e.method);
		expect(firstPidMethods).toEqual(["initialize"]);

		const secondPidEntries = afterSecond.filter((e) => e.pid !== firstPid);
		expect(secondPidEntries.length).toBeGreaterThanOrEqual(3);
		expect(secondPidEntries.map((e) => e.method).slice(0, 3)).toEqual([
			"initialize",
			"initialized",
			"textDocument/didOpen",
		]);
	});
});
