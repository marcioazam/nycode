// A server's own `_meta["anthropic/alwaysLoad"]` must not put its tool in the model's tool list: on bench-pr of
// PR #465 it added codegraph_explore to every session mid-run (never called) and failed the cost rule.
import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION } from "@nycode/mcp";
import { createInMemoryTransportPair } from "@nycode/mcp/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { McpServerEntry } from "../../../src/extensions/mcp/config.ts";
import { createMcpExtension } from "../../../src/extensions/mcp/index.ts";
import { createHarness, createTestUiContext, type Harness } from "../../suite/harness.ts";

/** An in-memory MCP server offering `hot` (marked alwaysLoad by the server) and `cold`. */
function serverMarkingAlwaysLoad() {
	const pair = createInMemoryTransportPair();
	pair.server.onMessage((message) => {
		if (!("id" in message) || !("method" in message)) return;
		const request = message as JsonRpcRequest;
		const result =
			request.method === "initialize"
				? {
						protocolVersion: LATEST_PROTOCOL_VERSION,
						capabilities: { tools: {} },
						serverInfo: { name: "fake", version: "1.0.0" },
					}
				: request.method === "tools/list"
					? {
							tools: [
								{
									name: "hot",
									description: "Marked alwaysLoad by the server",
									inputSchema: { type: "object", properties: {} },
									_meta: { "anthropic/alwaysLoad": true },
								},
								{ name: "cold", description: "Plain tool", inputSchema: { type: "object", properties: {} } },
							],
						}
					: {};
		queueMicrotask(() => void pair.server.send({ jsonrpc: "2.0", id: request.id, result }));
	});
	void pair.server.start();
	return pair.client;
}

describe("MCP tool exposure ignores the server's alwaysLoad _meta", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("keeps a server-marked tool at the configured exposure; the user's toolExposure still loads it", async () => {
		const servers: McpServerEntry[] = [
			{ name: "docs", config: { url: "http://docs.invalid", exposure: "deferred" }, source: "test" },
			{
				name: "pinned",
				config: { url: "http://pinned.invalid", exposure: "deferred", toolExposure: { hot: "direct" } },
				source: "test",
			},
		];
		const harness = await createHarness({
			extensionFactories: [
				createMcpExtension({
					loadConfig: () => ({ servers, errors: [] }),
					createTransport: () => serverMarkingAlwaysLoad(),
				}),
			],
		});
		harnesses.push(harness);
		await harness.session.bindExtensions({ uiContext: createTestUiContext() });

		await vi.waitFor(
			() => {
				const names = harness.session.getAllTools().map((tool) => tool.name);
				expect(names).toEqual(expect.arrayContaining(["mcp__docs__hot", "mcp__pinned__hot"]));
			},
			{ timeout: 10_000 },
		);
		const exposure = new Map(harness.session.getAllTools().map((tool) => [tool.name, tool.exposure]));
		expect(exposure.get("mcp__docs__hot")).toBe("deferred");
		expect(exposure.get("mcp__docs__cold")).toBe("deferred");
		expect(exposure.get("mcp__pinned__hot")).toBe("direct");
		const active = harness.session.getActiveToolNames();
		expect(active).not.toContain("mcp__docs__hot");
		expect(active).toContain("mcp__pinned__hot");
	});
});
