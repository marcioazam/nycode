import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { McpClient, PipeTransport } from "@nycode/mcp";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectTrustStore } from "../../../../src/core/trust/trust-manager.ts";
import { runMcpCommand } from "../../../../src/extensions/mcp/cli/cli.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
});

describe("Finding 30: nycode mcp CLI subcommands (serve, add-json, get, reset-project-choices)", () => {
	it("supports add-json (inline and '-' stdin), get (--json and text), and reset-project-choices", async () => {
		const agentDir = makeTempDir("nycode-mcp-agent-");
		const cwd = makeTempDir("nycode-mcp-cwd-");
		const logs: string[] = [];
		const errors: string[] = [];

		// Inline add-json
		const code1 = await runMcpCommand(
			["add-json", "docs", JSON.stringify({ command: "node", args: ["server.js"], alwaysLoad: true })],
			{ cwd, agentDir, log: (l) => logs.push(l), error: (e) => errors.push(e) },
		);
		expect(code1).toBe(0);
		expect(errors).toEqual([]);

		// Stdin '-' add-json
		const code2 = await runMcpCommand(["add-json", "remote", "-"], {
			cwd,
			agentDir,
			stdinText: JSON.stringify({ url: "https://example.com/mcp", exposure: "deferred" }),
			log: (l) => logs.push(l),
			error: (e) => errors.push(e),
		});
		expect(code2).toBe(0);

		// get --json
		const getLogs: string[] = [];
		const code3 = await runMcpCommand(["get", "docs", "--json"], {
			cwd,
			agentDir,
			log: (l) => getLogs.push(l),
			error: (e) => errors.push(e),
		});
		expect(code3).toBe(0);
		const parsed = JSON.parse(getLogs.join("\n")) as { name: string; config: { alwaysLoad?: boolean } };
		expect(parsed.name).toBe("docs");
		expect(parsed.config.alwaysLoad).toBe(true);

		// get missing server -> exit 1
		const missingErrors: string[] = [];
		const code4 = await runMcpCommand(["get", "nope"], {
			cwd,
			agentDir,
			log: () => {},
			error: (e) => missingErrors.push(e),
		});
		expect(code4).toBe(1);
		expect(missingErrors[0]).toContain('No MCP server named "nope"');

		// reset-project-choices clears ProjectTrustStore
		const trust = new ProjectTrustStore(agentDir);
		trust.set(cwd, true);
		expect(trust.get(cwd)).toBe(true);
		const resetLogs: string[] = [];
		const code5 = await runMcpCommand(["reset-project-choices"], {
			cwd,
			agentDir,
			log: (l) => resetLogs.push(l),
			error: (e) => errors.push(e),
		});
		expect(code5).toBe(0);
		expect(trust.get(cwd)).toBeNull();
	});

	it("serves local tools via 'nycode mcp serve' over stdio and routes calls through permission gate", async () => {
		const agentDir = makeTempDir("nycode-serve-agent-");
		const cwd = makeTempDir("nycode-serve-cwd-");
		const sampleFile = join(cwd, "hello.txt");
		writeFileSync(sampleFile, "hello from mcp serve\n");

		const clientToServer = new PassThrough();
		const serverToClient = new PassThrough();
		const servePromise = runMcpCommand(["serve", "--tools", "read,bash"], {
			cwd,
			agentDir,
			stdin: clientToServer,
			stdout: serverToClient,
			log: () => {},
			error: () => {},
		});

		let resolveExited!: () => void;
		const exited = new Promise<void>((r) => {
			resolveExited = r;
		});
		const transport = new PipeTransport({
			open: async (handlers) => {
				serverToClient.on("data", (chunk: Buffer) => handlers.onStdout(new Uint8Array(chunk)));
				serverToClient.on("end", resolveExited);
				return {
					write: (data) => {
						clientToServer.write(data);
					},
					closeStdin: () => {
						clientToServer.end();
					},
					close: () => {
						clientToServer.end();
						serverToClient.end();
						resolveExited();
					},
					exited,
				};
			},
		});

		const client = new McpClient({ name: "test-ide", version: "1.0.0" });
		await client.connect(transport);
		const tools = await client.listTools();
		expect(tools.map((t) => t.name)).toEqual(["read", "bash"]);

		const readRes = await client.callTool("read", { path: sampleFile });
		expect(readRes.isError).not.toBe(true);
		const readFirst = readRes.content[0];
		expect(readFirst && readFirst.type === "text" ? readFirst.text : "").toContain("hello from mcp serve");

		// Destructive bash call must be blocked by gateToolCall!
		const bashRes = await client.callTool("bash", { command: "rm -rf /" });
		expect(bashRes.isError).toBe(true);

		await client.close();
		const exitCode = await servePromise;
		expect(exitCode).toBe(0);
	});
});
