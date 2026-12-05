// AgentSession MCP servers registered by extensions, and MCP tools after resume and reload.

import { fauxAssistantMessage, fauxToolCall, type SystemMessage } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionFactory } from "../../../../src/core/extensions/types.ts";
import type { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { createCodemodeExtension } from "../../../../src/extensions/codemode/index.ts";
import type { McpServerEntry } from "../../../../src/extensions/mcp/config.ts";
import { createMcpExtension } from "../../../../src/extensions/mcp/index.ts";
import { createToolSearchExtension } from "../../../../src/extensions/tool-search/index.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "../../../session-builders/session-builders.ts";
import {
	createHarness,
	createTestUiContext,
	getMessageText,
	type Harness,
	getToolResult as toolResult,
} from "../../harness.ts";
import { createFakeServer, waitFor } from "./agent-session-mcp-test-support.ts";

describe("AgentSession MCP servers registered by extensions", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	/** `configured` are the mcp.json servers; `plugins` register servers through the extension API. */
	async function setup(plugins: ExtensionFactory | ExtensionFactory[], configured: McpServerEntry[] = []) {
		const connected: McpServerEntry[] = [];
		const harness = await createHarness({
			initialActiveToolNames: [],
			extensionFactories: [
				...(Array.isArray(plugins) ? plugins : [plugins]),
				createCodemodeExtension(),
				createMcpExtension({
					loadConfig: () => ({ servers: configured, errors: [] }),
					createTransport: (entry) => {
						connected.push(entry);
						const pair = createFakeServer([]);
						void pair.server.start();
						return pair.client;
					},
				}),
			],
		});
		harnesses.push(harness);
		// `/reload` emits session_start only to bound extensions.
		await harness.session.bindExtensions({ uiContext: createTestUiContext() });
		return { harness, connected };
	}

	it("connects servers registered while extensions load", async () => {
		const { harness, connected } = await setup((nycode) => {
			nycode.registerMcpServer("plugin", { url: "http://plugin.invalid", exposure: "direct" });
		});
		harness.setResponses([fauxAssistantMessage("ready")]);
		await harness.session.prompt("start");

		expect(connected.map((entry) => [entry.name, entry.scope])).toEqual([["plugin", "extension"]]);
		expect(harness.session.getActiveToolNames()).toContain("mcp__plugin__search");
	});

	it("connects and disconnects servers registered during the session", async () => {
		let api: ExtensionAPI | undefined;
		const { harness, connected } = await setup((nycode) => {
			api = nycode;
		});
		if (!api) throw new Error("No extension API");
		const nycode = api;

		nycode.registerMcpServer("late", { url: "http://late.invalid" });
		await waitFor(() => expect(harness.session.getCallableToolNames()).toContain("mcp__late__search"));
		expect(connected.map((entry) => entry.name)).toEqual(["late"]);
		// Codemode-exposed tools need the codemode tool, which is activated for them.
		expect(harness.session.getActiveToolNames()).toContain("codemode");

		nycode.unregisterMcpServer("late");
		await waitFor(() => expect(harness.session.getCallableToolNames()).not.toContain("mcp__late__search"));
	});

	// "my_docs" shares the namespace of "my-docs" (#10239).
	it.each(["my-docs", "my_docs"])("prefers the mcp.json server over a registered %s", async (name) => {
		const configured: McpServerEntry = {
			name: "my-docs",
			config: { url: "http://config.invalid" },
			source: "mcp.json",
		};
		const { connected } = await setup(
			(nycode) => {
				nycode.registerMcpServer(name, { url: "http://plugin.invalid" });
			},
			[configured],
		);
		await waitFor(() => expect(connected).toEqual([configured]));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(connected).toEqual([configured]);
	});

	it("rejects names another extension registered", async () => {
		const errors: string[] = [];
		await setup([
			(nycode) => {
				nycode.registerMcpServer("taken", { url: "http://x.invalid" });
				// Registering again replaces the extension's own registration.
				nycode.registerMcpServer("taken", { url: "http://y.invalid" });
				nycode.registerMcpServer("my-server", { url: "http://x.invalid" });
			},
			(nycode) => {
				for (const name of ["taken", "my_server"]) {
					try {
						nycode.registerMcpServer(name, { url: "http://z.invalid" });
					} catch (caught) {
						errors.push(String(caught));
					}
				}
			},
		]);
		expect(errors).toEqual([
			expect.stringMatching(/MCP server "taken" is already registered by extension/),
			// Names that differ only in - and _ share a namespace (#10239).
			'Error: MCP server "my_server" conflicts with registered server "my-server"',
		]);
	});

	it("reports registered servers when no extension connects them", async () => {
		const harness = await createHarness({
			extensionFactories: [(nycode) => nycode.registerMcpServer("orphan", { url: "http://orphan.invalid" })],
		});
		harnesses.push(harness);
		const errors: string[] = [];
		await harness.session.bindExtensions({ onError: (error) => errors.push(error.error) });

		expect(errors).toEqual([expect.stringContaining('MCP server "orphan" is registered, but no loaded extension')]);
	});
});

describe("AgentSession MCP tools after resume and reload", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	/**
	 * A deferred `docs` server that answers `initialize` after `initializeDelayMs`; `connected` counts
	 * its connections. `/reload` loads the extensions again.
	 */
	async function setup(
		sessionManager?: SessionManager,
		extensionFactories: ExtensionFactory[] = [],
		initializeDelayMs = 0,
	) {
		const connected: string[] = [];
		const servers: McpServerEntry[] = [
			{ name: "docs", config: { url: "http://unused.invalid", exposure: "deferred" }, source: "test" },
		];
		const factories = [
			...extensionFactories,
			createToolSearchExtension(),
			createMcpExtension({
				loadConfig: () => ({ servers, errors: [] }),
				createTransport: (entry) => {
					connected.push(entry.name);
					const pair = createFakeServer([], { initializeDelayMs });
					void pair.server.start();
					return pair.client;
				},
			}),
		];
		let extensions = await createTestExtensionsResult(factories);
		const resourceLoader = {
			...createTestResourceLoader(),
			getExtensions: () => extensions,
			reload: async () => {
				extensions = await createTestExtensionsResult(factories);
			},
		};
		const harness = await createHarness({ resourceLoader, sessionManager });
		harnesses.push(harness);
		// `/reload` emits session_start only to bound extensions.
		await harness.session.bindExtensions({ uiContext: createTestUiContext() });
		return { harness, connected };
	}

	async function loadDocsSearch(harness: Harness) {
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("tool_search", { query: "search the docs", limit: 1 })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("loaded"),
		]);
		await harness.session.prompt("load");
		expect(harness.session.getActiveToolNames()).toContain("mcp__docs__search");
	}

	it("declares tools tool_search loaded again on resume once their server connects", async () => {
		const first = await setup();
		await loadDocsSearch(first.harness);

		// The session restores its tools before the server connects again.
		const second = await setup(first.harness.sessionManager);
		await waitFor(() => expect(second.harness.session.getActiveToolNames()).toContain("mcp__docs__search"));
		second.harness.setResponses([
			fauxAssistantMessage([fauxToolCall("mcp__docs__search", { query: "again" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await second.harness.session.prompt("use it");

		expect(getMessageText(toolResult(second.harness, "mcp__docs__search"))).toBe("again guide\nagain faq");
		const removals = second.harness.session.messages.filter(
			(message) => message.role === "system" && (message.toolsRemoved ?? []).length > 0,
		);
		expect(removals).toEqual([]);
	});

	it.each([
		["drops", ["read"], false],
		["keeps", undefined, true],
	] as const)("%s restored tools when an extension sets the loadout before they register", async (_, loadout, kept) => {
		const first = await setup();
		await loadDocsSearch(first.harness);

		// Like plan mode restoring its tools, or an extension adding one to the current loadout.
		const setLoadout: ExtensionFactory = (nycode) => {
			nycode.on("session_start", () =>
				nycode.setActiveTools(loadout ? [...loadout] : [...nycode.getActiveTools(), "read"]),
			);
		};
		const second = await setup(first.harness.sessionManager, [setLoadout]);
		await waitFor(() =>
			expect(second.harness.session.getAllTools().some((tool) => tool.name === "mcp__docs__search")).toBe(true),
		);

		expect(second.harness.session.getActiveToolNames().includes("mcp__docs__search")).toBe(kept);
	});

	// Like extensions that register a loader tool and hide it at session_start: the restore or reload
	// activates the loader as a tool the branch never recorded, and the extension deactivates it again.
	const dropLoader: ExtensionFactory = (nycode) => {
		nycode.registerTool({
			name: "loader",
			label: "loader",
			description: "Loads the extension's tools.",
			parameters: Type.Object({}),
			execute: async () => ({ content: [], details: undefined }),
		});
		nycode.on("session_start", () =>
			nycode.setActiveTools(nycode.getActiveTools().filter((name) => name !== "loader")),
		);
	};

	it("keeps restored tools when an extension deactivates only its own tool before they register", async () => {
		const first = await setup(undefined, [dropLoader]);
		await loadDocsSearch(first.harness);
		const second = await setup(first.harness.sessionManager, [dropLoader]);
		await waitFor(() =>
			expect(second.harness.session.getAllTools().some((tool) => tool.name === "mcp__docs__search")).toBe(true),
		);
		expect(second.harness.session.getActiveToolNames()).toContain("mcp__docs__search");
		expect(second.harness.session.getActiveToolNames()).not.toContain("loader");
	});

	it("keeps tools tool_search loaded after /reload when an extension deactivates only its own tool", async () => {
		const { harness, connected } = await setup(undefined, [dropLoader]);
		await loadDocsSearch(harness);
		await harness.session.reload();
		await waitFor(() => expect(connected).toEqual(["docs", "docs"]));
		await waitFor(() => expect(harness.session.getActiveToolNames()).toContain("mcp__docs__search"));
		expect(harness.session.getActiveToolNames()).not.toContain("loader");
	});

	it("does not activate restored tools that register after the next prompt starts", async () => {
		const first = await setup();
		await loadDocsSearch(first.harness);

		// The first prompt does not wait for servers without direct tools.
		const second = await setup(first.harness.sessionManager, [], 200);
		second.harness.setResponses([fauxAssistantMessage("done")]);
		await second.harness.session.prompt("go");
		await waitFor(() =>
			expect(second.harness.session.getAllTools().some((tool) => tool.name === "mcp__docs__search")).toBe(true),
		);

		expect(second.harness.session.getActiveToolNames()).not.toContain("mcp__docs__search");
	});

	it("declares tools tool_search loaded again after /reload", async () => {
		const { harness, connected } = await setup();
		await loadDocsSearch(harness);

		await harness.session.reload();

		await waitFor(() => expect(connected).toEqual(["docs", "docs"]));
		await waitFor(() => expect(harness.session.getActiveToolNames()).toContain("mcp__docs__search"));
	});

	it("C4: canonicalizes multi-server direct MCP tool order regardless of connection race order", async () => {
		async function runWithDelays(alphaDelayMs: number, zetaDelayMs: number): Promise<string[]> {
			const calls: string[] = [];
			const alphaEntry: McpServerEntry = {
				name: "alpha",
				config: { url: "http://alpha.invalid", exposure: "direct" },
				source: "test",
			};
			const zetaEntry: McpServerEntry = {
				name: "zeta",
				config: { url: "http://zeta.invalid", exposure: "direct" },
				source: "test",
			};
			const mcpExtension = createMcpExtension({
				loadConfig: () => ({ servers: [zetaEntry, alphaEntry], errors: [] }),
				createTransport: (entry) => {
					const pair = createFakeServer(calls, {
						initializeDelayMs: entry.name === "alpha" ? alphaDelayMs : zetaDelayMs,
						listTools: () =>
							entry.name === "alpha"
								? [
										{
											name: "ping",
											description: "Ping alpha.",
											inputSchema: { type: "object", properties: {} },
										},
									]
								: [{ name: "run", description: "Run zeta.", inputSchema: { type: "object", properties: {} } }],
					});
					void pair.server.start();
					return pair.client;
				},
				startupWaitMs: 500,
			});
			const harness = await createHarness({
				initialActiveToolNames: [],
				extensionFactories: [mcpExtension],
			});
			harnesses.push(harness);
			await harness.session.bindExtensions({ uiContext: createTestUiContext() });
			harness.setResponses([fauxAssistantMessage("ok")]);
			await harness.session.prompt("hello");
			const system = harness.session.messages.find((message): message is SystemMessage => message.role === "system");
			return (system?.toolsAdded ?? []).map((tool) => tool.name);
		}

		const alphaSlow = await runWithDelays(50, 0);
		const zetaSlow = await runWithDelays(0, 50);
		expect(alphaSlow).toEqual(["mcp__alpha__ping", "mcp__zeta__run"]);
		expect(zetaSlow).toEqual(["mcp__alpha__ping", "mcp__zeta__run"]);
	});
});
