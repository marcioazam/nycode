import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION } from "@nycode/mcp";
import { createInMemoryTransportPair, type InMemoryTransport } from "@nycode/mcp/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import {
	isMcpToolAliases,
	MCP_TOOLS_CHANNEL,
	type McpToolAlias,
} from "../../../src/extensions/_shared/events/mcp-alias.ts";
import type { McpServerEntry } from "../../../src/extensions/mcp/config.ts";
import { createMcpExtension } from "../../../src/extensions/mcp/index.ts";
import {
	agentInvocationArgs,
	setKnownMcpAliases,
	unresolvedToolsError,
} from "../../../src/extensions/subagent/core/child.ts";
import subagentExtension from "../../../src/extensions/subagent/index.ts";
import type { AgentConfig } from "../../../src/extensions/subagent/registry/agents.ts";
import { createHarness, createTestUiContext, type Harness } from "../../suite/harness.ts";

interface FakeToolSpec {
	name: string;
	description?: string;
}

function createFakeMcpServer(getTools: () => FakeToolSpec[]): {
	client: InMemoryTransport;
	server: InMemoryTransport;
} {
	const pair = createInMemoryTransportPair();
	pair.server.onMessage((message) => {
		if (!("id" in message) || !("method" in message)) return;
		const request = message as JsonRpcRequest;
		let result: unknown = {};
		if (request.method === "initialize") {
			result = {
				protocolVersion: LATEST_PROTOCOL_VERSION,
				capabilities: { tools: {} },
				serverInfo: { name: "fake", version: "1.0.0" },
			};
		} else if (request.method === "tools/list") {
			result = {
				tools: getTools().map((tool) => ({
					name: tool.name,
					description: tool.description ?? `Tool ${tool.name}`,
					inputSchema: { type: "object", properties: {} },
				})),
			};
		}
		queueMicrotask(() => {
			void pair.server.send({ jsonrpc: "2.0", id: request.id, result });
		});
	});
	void pair.server.start();
	return pair;
}

function makeAgent(overrides: Partial<AgentConfig>): AgentConfig {
	return {
		name: "scoped-agent",
		description: "MCP scoped test agent",
		systemPrompt: "You are a test agent.",
		source: "user",
		filePath: "/tmp/scoped-agent.md",
		...overrides,
	};
}

const waitFor: typeof vi.waitFor = (callback) => vi.waitFor(callback, { timeout: 10_000 });

describe("MCP_TOOLS_CHANNEL publication (S02G3R1-001)", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
		setKnownMcpAliases([]);
	});

	it("publishes MCP_TOOLS_CHANNEL on initial connect and expands subagent tools/disallowedTools", async () => {
		const emitted: McpToolAlias[][] = [];
		const docsEntry: McpServerEntry = {
			name: "docs",
			config: { url: "http://docs.invalid", exposure: "direct" },
			source: "test",
		};
		const dashedEntry: McpServerEntry = {
			name: "my-server",
			config: { url: "http://my-server.invalid", exposure: "direct" },
			source: "test",
		};

		const harness = await createHarness({
			extensionFactories: [
				(nycode) => {
					nycode.events.on(MCP_TOOLS_CHANNEL, (data) => {
						if (isMcpToolAliases(data)) emitted.push(data);
					});
				},
				subagentExtension,
				createMcpExtension({
					loadConfig: () => ({ servers: [docsEntry, dashedEntry], errors: [] }),
					createTransport: (entry) => {
						if (entry.name === "docs") {
							return createFakeMcpServer(() => [{ name: "search" }]).client;
						}
						return createFakeMcpServer(() => [{ name: "delete-item" }]).client;
					},
				}),
			],
		});
		harnesses.push(harness);
		await harness.session.bindExtensions({ uiContext: createTestUiContext() });

		await waitFor(() => {
			const latest = emitted.at(-1) ?? [];
			expect(latest).toEqual(
				expect.arrayContaining([
					{ nycode: "mcp__docs__search", claude: "mcp__docs__search" },
					{ nycode: "mcp__my_server__delete_item", claude: "mcp__my-server__delete-item" },
				]),
			);
		});

		const deniedDocs = makeAgent({ disallowedTools: ["mcp__docs"] });
		expect(agentInvocationArgs(deniedDocs)).toContain("--exclude-tools");
		const excludeIdx = agentInvocationArgs(deniedDocs).indexOf("--exclude-tools");
		expect(agentInvocationArgs(deniedDocs)[excludeIdx + 1]).toBe("mcp__docs__search");

		const grantedDocs = makeAgent({ tools: ["mcp__docs"] });
		expect(unresolvedToolsError(grantedDocs)).toBeUndefined();
		const docsArgs = agentInvocationArgs(grantedDocs);
		expect(docsArgs[docsArgs.indexOf("--tools") + 1]).toBe("mcp__docs__search");

		const grantedDashed = makeAgent({ tools: ["mcp__my-server"] });
		expect(unresolvedToolsError(grantedDashed)).toBeUndefined();
		const dashedArgs = agentInvocationArgs(grantedDashed);
		expect(dashedArgs[dashedArgs.indexOf("--tools") + 1]).toBe("mcp__my_server__delete_item");

		const deniedDashed = makeAgent({ disallowedTools: ["mcp__my-server"] });
		const deniedDashedArgs = agentInvocationArgs(deniedDashed);
		expect(deniedDashedArgs[deniedDashedArgs.indexOf("--exclude-tools") + 1]).toBe("mcp__my_server__delete_item");
	});

	it("updates MCP_TOOLS_CHANNEL on late connect, tool list change, collision/hash suffixes, and server removal", async () => {
		const emitted: McpToolAlias[][] = [];
		let api: ExtensionAPI | undefined;
		let docsTools: FakeToolSpec[] = [{ name: "foo-bar" }, { name: "foo_bar" }];
		const serverTransports = new Map<string, InMemoryTransport>();

		const docsEntry: McpServerEntry = {
			name: "docs",
			config: { url: "http://docs.invalid", exposure: "direct" },
			source: "test",
		};

		const harness = await createHarness({
			extensionFactories: [
				(nycode) => {
					api = nycode;
					nycode.events.on(MCP_TOOLS_CHANNEL, (data) => {
						if (isMcpToolAliases(data)) emitted.push(data);
					});
				},
				subagentExtension,
				createMcpExtension({
					loadConfig: () => ({ servers: [docsEntry], errors: [] }),
					createTransport: (entry) => {
						const pair = createFakeMcpServer(() => (entry.name === "docs" ? docsTools : [{ name: "ping-host" }]));
						serverTransports.set(entry.name, pair.server);
						return pair.client;
					},
				}),
			],
		});
		harnesses.push(harness);
		await harness.session.bindExtensions({ uiContext: createTestUiContext() });

		// Initial connect with colliding tool names that receive hash suffixes
		await waitFor(() => {
			const latest = emitted.at(-1) ?? [];
			expect(latest).toHaveLength(2);
			expect(latest.map((a) => a.claude).sort()).toEqual(["mcp__docs__foo-bar", "mcp__docs__foo_bar"]);
		});
		const collided = emitted.at(-1) ?? [];
		expect(new Set(collided.map((a) => a.nycode)).size).toBe(2);
		for (const alias of collided) {
			expect(alias.nycode).toMatch(/^mcp__docs__foo_bar_[0-9a-f]+$/);
		}
		const grantedCollided = makeAgent({ tools: ["mcp__docs"] });
		expect(unresolvedToolsError(grantedCollided)).toBeUndefined();
		const collidedToolsArg = agentInvocationArgs(grantedCollided).at(
			agentInvocationArgs(grantedCollided).indexOf("--tools") + 1,
		);
		expect(collidedToolsArg?.split(",").sort()).toEqual(collided.map((a) => a.nycode).sort());

		// Late server registered after session start
		if (!api) throw new Error("ExtensionAPI not captured");
		api.registerMcpServer("late-srv", { url: "http://late.invalid", exposure: "direct" });
		await waitFor(() => {
			const latest = emitted.at(-1) ?? [];
			expect(latest).toContainEqual({
				nycode: "mcp__late_srv__ping_host",
				claude: "mcp__late-srv__ping-host",
			});
		});
		const grantedLate = makeAgent({ tools: ["mcp__late-srv"] });
		expect(unresolvedToolsError(grantedLate)).toBeUndefined();
		expect(agentInvocationArgs(grantedLate)[agentInvocationArgs(grantedLate).indexOf("--tools") + 1]).toBe(
			"mcp__late_srv__ping_host",
		);

		// Tool list change (removal + rename) on docs server
		docsTools = [{ name: "search-v2" }];
		const docsTransport = serverTransports.get("docs");
		if (!docsTransport) throw new Error("docs transport missing");
		await docsTransport.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
		await waitFor(() => {
			const latest = emitted.at(-1) ?? [];
			expect(latest).toEqual(
				expect.arrayContaining([
					{ nycode: "mcp__docs__search_v2", claude: "mcp__docs__search-v2" },
					{ nycode: "mcp__late_srv__ping_host", claude: "mcp__late-srv__ping-host" },
				]),
			);
			expect(latest).toHaveLength(2);
		});

		// Unregister late server -> its aliases are removed
		api.unregisterMcpServer("late-srv");
		await waitFor(() => {
			const latest = emitted.at(-1) ?? [];
			expect(latest).toEqual([{ nycode: "mcp__docs__search_v2", claude: "mcp__docs__search-v2" }]);
		});
		expect(unresolvedToolsError(makeAgent({ tools: ["mcp__late-srv"] }))).toBeDefined();
	});
});
