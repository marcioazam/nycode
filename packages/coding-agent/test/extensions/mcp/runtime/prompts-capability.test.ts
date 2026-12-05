import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION } from "@nycode/mcp";
import { createInMemoryTransportPair } from "@nycode/mcp/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileAuthStorageBackend } from "../../../../src/core/auth/auth-storage.ts";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import { McpPromptRegistry } from "../../../../src/extensions/mcp/features/prompts.ts";
import { McpOAuthCredentialStore, McpServerConnection } from "../../../../src/extensions/mcp/runtime/runtime.ts";

// Finding 19 (docs/audits/opencode-vs-nycode): MCP prompts become slash commands only for servers that offer the
// `prompts` capability, and a prompt the server drops on prompts/list_changed loses its command.

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A connection to an in-memory server wired to a prompt registry the way the MCP extension wires it. */
async function connect(capabilities: Record<string, unknown>, serverPrompts: Array<{ name: string }>) {
	const dir = mkdtempSync(join(tmpdir(), "nycode-mcp-prompts-"));
	dirs.push(dir);
	const registered: string[] = [];
	const unregistered: string[] = [];
	const nycode = {
		registerCommand: (name: string) => registered.push(name),
		unregisterCommand: (name: string) => unregistered.push(name),
		sendUserMessage: () => {},
	};
	const registry = new McpPromptRegistry();
	const server: { prompts: Array<{ name: string }>; listRequests: number; send?: (method: string) => Promise<void> } =
		{
			prompts: serverPrompts,
			listRequests: 0,
		};
	const connection = new McpServerConnection({
		entry: { name: "docs", config: { command: "mock" }, source: "test" },
		cwd: process.cwd(),
		credentials: new McpOAuthCredentialStore(new FileAuthStorageBackend(join(dir, "auth.json"))),
		onTools: () => {},
		onPrompts: (c) =>
			registry.sync(c.name, c.prompts, (name, args) => c.getPrompt(name, args), nycode as unknown as ExtensionAPI),
		createTransport: () => {
			const pair = createInMemoryTransportPair();
			server.send = (method) => pair.server.send({ jsonrpc: "2.0", method });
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
								capabilities,
								serverInfo: { name: "docs", version: "1.0.0" },
							},
						});
					} else if (req.method === "prompts/list") {
						server.listRequests += 1;
						await pair.server.send({ jsonrpc: "2.0", id: req.id, result: { prompts: server.prompts } });
					} else if (req.method === "tools/list") {
						await pair.server.send({ jsonrpc: "2.0", id: req.id, result: { tools: [] } });
					}
				});
			});
			void pair.server.start();
			return pair.client;
		},
	});
	await connection.getClient();
	return { connection, registered, unregistered, server };
}

describe("MCP prompts as commands", () => {
	it("registers nothing for a server without the prompts capability, and never asks it for prompts", async () => {
		const { connection, registered, server } = await connect({ tools: {} }, [{ name: "summarize" }]);
		expect(registered).toEqual([]);
		expect(connection.prompts).toEqual([]);
		expect(server.listRequests).toBe(0);
		await connection.close();
	});

	it("registers both command spellings for each prompt of a server with the capability", async () => {
		const { connection, registered, unregistered, server } = await connect({ prompts: { listChanged: true } }, [
			{ name: "summarize" },
			{ name: "review" },
		]);
		expect(registered.sort()).toEqual(["docs:review", "docs:summarize", "mcp__docs__review", "mcp__docs__summarize"]);
		expect(unregistered).toEqual([]);
		expect(server.listRequests).toBe(1);
		await connection.close();
	});

	it("unregisters the command of a prompt that prompts/list_changed removes, and keeps the others", async () => {
		const { connection, unregistered, server } = await connect({ prompts: { listChanged: true } }, [
			{ name: "summarize" },
			{ name: "review" },
		]);
		server.prompts = [{ name: "summarize" }];
		expect(server.send).toBeDefined();
		await server.send?.("notifications/prompts/list_changed");

		await vi.waitFor(() => expect(unregistered.sort()).toEqual(["docs:review", "mcp__docs__review"]));
		expect(connection.prompts.map((p) => p.name)).toEqual(["summarize"]);
		expect(unregistered).not.toContain("docs:summarize");
		await connection.close();
	});
});
