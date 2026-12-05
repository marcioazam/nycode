// WP-14 (#90): canonical MCP tool ordering and no-op list_changed skip.

import { type JsonRpcMessage, LATEST_PROTOCOL_VERSION } from "@nycode/mcp";
import { createInMemoryTransportPair } from "@nycode/mcp/testing";
import { describe, expect, it } from "vitest";
import { InMemoryAuthStorageBackend } from "../../../../src/core/auth/auth-storage.ts";
import type { McpServerEntry } from "../../../../src/extensions/mcp/config.ts";
import {
	canonicalizeMcpTools,
	McpOAuthCredentialStore,
	McpServerConnection,
	mcpToolsFingerprint,
} from "../../../../src/extensions/mcp/runtime/runtime.ts";

describe("WP-14 (#90): canonical MCP tool ordering and no-op list_changed skip", () => {
	it("sorts tools deterministically on connect and skips no-op/key-permuted notifications/tools/list_changed", async () => {
		const { client: clientTransport, server: serverTransport } = createInMemoryTransportPair();
		let currentTools: Array<Record<string, unknown>> = [
			{
				name: "z_search",
				description: "Search",
				inputSchema: { type: "object", properties: { b: { type: "string" }, a: { type: "number" } } },
			},
			{
				name: "a_fetch",
				description: "Fetch",
				inputSchema: { type: "object", properties: { url: { type: "string" } } },
			},
		];

		serverTransport.onMessage((msg: JsonRpcMessage) => {
			if (!("id" in msg) || msg.id === undefined || !("method" in msg)) return;
			if (msg.method === "initialize") {
				void serverTransport.send({
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						protocolVersion: LATEST_PROTOCOL_VERSION,
						capabilities: { tools: { listChanged: true } },
						serverInfo: { name: "test", version: "1.0.0" },
					},
				});
			} else if (msg.method === "tools/list") {
				void serverTransport.send({
					jsonrpc: "2.0",
					id: msg.id,
					result: { tools: currentTools },
				});
			}
		});
		await serverTransport.start();

		let onToolsCalls = 0;
		const entry: McpServerEntry = {
			name: "docs",
			scope: "global",
			source: "/tmp/mcp.json",
			config: { command: "noop", exposure: "direct" },
		};
		const conn = new McpServerConnection({
			entry,
			cwd: "/tmp",
			createTransport: () => clientTransport,
			credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
			onTools: () => {
				onToolsCalls += 1;
			},
		});

		try {
			await conn.getClient();
			expect(conn.tools.map((t) => t.name)).toEqual(["a_fetch", "z_search"]);
			expect(onToolsCalls).toBe(1);

			// Reversed tool order + permuted JSON schema keys: semantically identical -> skip onTools.
			currentTools = [
				{
					name: "a_fetch",
					description: "Fetch",
					inputSchema: { properties: { url: { type: "string" } }, type: "object" },
				},
				{
					name: "z_search",
					description: "Search",
					inputSchema: { properties: { a: { type: "number" }, b: { type: "string" } }, type: "object" },
				},
			];
			await serverTransport.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
			await new Promise((r) => setTimeout(r, 40));
			expect(onToolsCalls).toBe(1);

			// Genuine tool addition triggers onTools once with canonically sorted list.
			currentTools = [...currentTools, { name: "m_middle", description: "Middle", inputSchema: { type: "object" } }];
			await serverTransport.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
			await new Promise((r) => setTimeout(r, 40));
			expect(onToolsCalls).toBe(2);
			expect(conn.tools.map((t) => t.name)).toEqual(["a_fetch", "m_middle", "z_search"]);
		} finally {
			await conn.close();
		}
	});

	it("canonicalizeMcpTools and mcpToolsFingerprint are invariant to tool and schema key order", () => {
		const a = [
			{ name: "b", inputSchema: { type: "object", properties: { y: { type: "string" }, x: { type: "number" } } } },
			{ name: "a", inputSchema: { type: "object" } },
		];
		const b = [
			{ name: "a", inputSchema: { type: "object" } },
			{ name: "b", inputSchema: { properties: { x: { type: "number" }, y: { type: "string" } }, type: "object" } },
		];
		expect(canonicalizeMcpTools(a).map((t) => t.name)).toEqual(["a", "b"]);
		expect(mcpToolsFingerprint(a)).toBe(mcpToolsFingerprint(b));
	});
});
