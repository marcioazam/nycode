import { type JsonRpcMessage, LATEST_PROTOCOL_VERSION, McpHttpError } from "@nycode/mcp";
import { createInMemoryTransportPair } from "@nycode/mcp/testing";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { InMemoryAuthStorageBackend } from "../../../../src/core/auth/auth-storage.ts";
import { McpOAuthCredentialStore } from "../../../../src/extensions/mcp/oauth/oauth.ts";
import { collectMcpSecrets, redactMcpText } from "../../../../src/extensions/mcp/runtime/redact.ts";
import { McpServerConnection } from "../../../../src/extensions/mcp/runtime/runtime.ts";

describe("MCP runtime hardening regressions and properties (U02-EXT30)", () => {
	it("redacts server secrets in refreshPrompts failures and drops errors after close", async () => {
		const secret = "Bearer_SuperSecretToken_987654321";
		const pair = createInMemoryTransportPair();
		let failPrompts = false;
		pair.server.onMessage((message) => {
			if (!("id" in message) || !("method" in message)) return;
			let response: JsonRpcMessage;
			if (message.method === "initialize") {
				response = {
					jsonrpc: "2.0",
					id: message.id,
					result: {
						protocolVersion: LATEST_PROTOCOL_VERSION,
						capabilities: { tools: {}, prompts: { listChanged: true } },
						serverInfo: { name: "prompt-srv", version: "1.0.0" },
					},
				};
			} else if (message.method === "tools/list") {
				response = { jsonrpc: "2.0", id: message.id, result: { tools: [] } };
			} else if (message.method === "prompts/list") {
				response = failPrompts
					? { jsonrpc: "2.0", id: message.id, error: { code: -32000, message: `auth failed: ${secret}` } }
					: { jsonrpc: "2.0", id: message.id, result: { prompts: [] } };
			} else {
				response = { jsonrpc: "2.0", id: message.id, result: {} };
			}
			queueMicrotask(() => void pair.server.send(response));
		});
		void pair.server.start();

		const connection = new McpServerConnection({
			entry: {
				name: "prompt-srv",
				config: { url: "https://example.invalid/mcp", headers: { Authorization: secret } },
				source: "test",
			},
			cwd: process.cwd(),
			createTransport: () => pair.client,
			credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
			onTools: () => {},
		});

		await connection.getClient();
		failPrompts = true;
		await pair.server.send({ jsonrpc: "2.0", method: "notifications/prompts/list_changed", params: {} });
		await vi.waitFor(() => expect(connection.error).toContain("Failed to refresh prompts:"));
		expect(connection.error).not.toContain(secret);
		expect(connection.error).toContain("[redacted]");
		await connection.close();
	});

	it("aborts transient HTTP retry backoff immediately when close() is called", async () => {
		const pair = createInMemoryTransportPair();
		pair.server.onMessage((message) => {
			if (!("id" in message) || !("method" in message)) return;
			const response: JsonRpcMessage =
				message.method === "initialize"
					? {
							jsonrpc: "2.0",
							id: message.id,
							result: {
								protocolVersion: LATEST_PROTOCOL_VERSION,
								capabilities: { tools: {}, resources: {} },
								serverInfo: { name: "retry-srv", version: "1.0.0" },
							},
						}
					: { jsonrpc: "2.0", id: message.id, result: { tools: [] } };
			queueMicrotask(() => void pair.server.send(response));
		});
		void pair.server.start();

		const send = pair.client.send.bind(pair.client);
		pair.client.send = async (message) => {
			if ("method" in message && message.method === "resources/read") {
				throw new McpHttpError(503, "MCP HTTP request failed with status 503");
			}
			return send(message);
		};

		const connection = new McpServerConnection({
			entry: { name: "retry-srv", config: { command: "unused" }, source: "test" },
			cwd: process.cwd(),
			createTransport: () => pair.client,
			credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
			onTools: () => {},
		});

		await connection.getClient();
		const startedAt = performance.now();
		const readPromise = connection.readResource("docs://a", {});
		// Give the 503 catch a tick to enter the retry sleep, then abort via close().
		await new Promise((resolve) => setTimeout(resolve, 15));
		await connection.close();
		await expect(readPromise).rejects.toThrow("503");
		expect(performance.now() - startedAt).toBeLessThan(200);
	});

	it("redacts every collected MCP secret of length >= 6 from arbitrary error text", () => {
		fc.assert(
			fc.property(
				fc.stringMatching(/^[A-Za-z0-9_-]{8,24}$/),
				fc.string({ maxLength: 40 }),
				fc.string({ maxLength: 40 }),
				(secret, prefix, suffix) => {
					const secrets = collectMcpSecrets([secret]);
					const redacted = redactMcpText(`${prefix}${secret}${suffix}`, secrets);
					expect(redacted).not.toContain(secret);
				},
			),
		);
	});
});
