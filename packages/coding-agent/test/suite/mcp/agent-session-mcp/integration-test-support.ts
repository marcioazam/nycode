// Harnesses (closed after each test), setup and readers of declared tools and prompt sections shared by the AgentSession MCP integration tests of this directory.

import type { SystemMessage } from "@nycode/ai/compat";
import { afterEach, expect } from "vitest";
import type { ExtensionFactory } from "../../../../src/core/extensions/types.ts";
import type { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { createCodemodeExtension } from "../../../../src/extensions/codemode/index.ts";
import type { McpExposure, McpServerEntry } from "../../../../src/extensions/mcp/config.ts";
import { createMcpExtension, MCP_SERVERS_SECTION } from "../../../../src/extensions/mcp/index.ts";
import { createToolSearchExtension } from "../../../../src/extensions/tool-search/index.ts";
import { createHarness, createTestUiContext, type Harness } from "../../harness.ts";
import { createFakeServer, waitFor } from "./agent-session-mcp-test-support.ts";

const harnesses: Harness[] = [];

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

export async function setup(
	exposure: McpExposure,
	listTools?: () => unknown[],
	options: {
		autoEnableCodemode?: boolean;
		autoEnableToolSearch?: boolean;
		builtInTools?: string[];
		/** `--tools` and `--exclude-tools`. */
		allowedToolNames?: string[];
		excludedToolNames?: string[];
		/** Session to continue. */
		sessionManager?: SessionManager;
		/** Whether to wait for `mcp__docs__search` to register. Default: true. */
		waitForTools?: boolean;
		extensionFactories?: ExtensionFactory[];
		toolExposure?: Record<string, McpExposure>;
		resources?: boolean;
		withoutToolSearch?: boolean;
		description?: string;
		instructions?: string;
	} = {},
) {
	const {
		builtInTools,
		allowedToolNames,
		excludedToolNames,
		sessionManager,
		waitForTools = true,
		extensionFactories = [],
		toolExposure,
		resources,
		withoutToolSearch,
		description,
		instructions,
		...configOptions
	} = options;
	const calls: string[] = [];
	const notifications: string[] = [];
	const servers: ReturnType<typeof createFakeServer>["server"][] = [];
	const entry: McpServerEntry = {
		name: "docs",
		config: {
			url: "http://unused.invalid",
			exposure,
			...(toolExposure ? { toolExposure } : {}),
			...(description ? { description } : {}),
		},
		source: "test",
	};
	// `builtInTools` are the built-in tools active at the start. The MCP extension activates codemode
	// or tool_search.
	const harness = await createHarness({
		initialActiveToolNames: allowedToolNames ?? builtInTools ?? [],
		allowedToolNames,
		excludedToolNames,
		sessionManager,
		extensionFactories: [
			...extensionFactories,
			createCodemodeExtension(),
			...(withoutToolSearch ? [] : [createToolSearchExtension()]),
			createMcpExtension({
				loadConfig: () => ({ servers: [entry], errors: [], ...configOptions }),
				createTransport: () => {
					const pair = createFakeServer(calls, { listTools, resources, instructions });
					servers.push(pair.server);
					void pair.server.start();
					return pair.client;
				},
			}),
		],
	});
	harnesses.push(harness);
	await harness.session.bindExtensions({
		uiContext: createTestUiContext({ notify: (message) => notifications.push(message) }),
	});
	// The first prompt waits only for servers with direct tools; wait for the others here.
	if (waitForTools) {
		await waitFor(() =>
			expect(harness.session.getAllTools().some((tool) => tool.name === "mcp__docs__search")).toBe(true),
		);
	}
	return { harness, calls, servers, notifications };
}

export function declaredToolNames(harness: Harness): string[] {
	return harness.session.messages
		.filter((message): message is SystemMessage => message.role === "system")
		.flatMap((message) => (message.toolsAdded ?? []).map((tool) => tool.name));
}

/** The `mcp_servers` prompt section as the model currently has it. */
export function serversSection(harness: Harness): string | null | undefined {
	let section: string | null | undefined;
	for (const message of harness.session.messages) {
		if (message.role === "system" && message.sections && MCP_SERVERS_SECTION in message.sections) {
			section = message.sections[MCP_SERVERS_SECTION];
		}
	}
	return section;
}

export function nestedToolNames(harness: Harness): string[] {
	return harness.session.getCallableToolNames();
}

/** A server named `slow` whose answer to `initialize` takes `initializeDelayMs`, without waiting for it. */
export async function setupSlow(
	config: {
		exposure?: McpExposure;
		toolExposure?: Record<string, McpExposure>;
		name?: string;
		instructions?: string;
	},
	initializeDelayMs: number,
	startupWaitMs?: number,
) {
	const calls: string[] = [];
	const notifications: string[] = [];
	const { name = "slow", instructions, ...serverConfig } = config;
	const entry: McpServerEntry = { name, config: { url: "http://unused.invalid", ...serverConfig }, source: "test" };
	const harness = await createHarness({
		initialActiveToolNames: [],
		extensionFactories: [
			createCodemodeExtension(),
			createToolSearchExtension(),
			createMcpExtension({
				loadConfig: () => ({ servers: [entry], errors: [] }),
				createTransport: () => {
					const pair = createFakeServer(calls, { initializeDelayMs, instructions });
					void pair.server.start();
					return pair.client;
				},
				...(startupWaitMs === undefined ? {} : { startupWaitMs }),
			}),
		],
	});
	harnesses.push(harness);
	await harness.session.bindExtensions({
		uiContext: createTestUiContext({ notify: (message) => notifications.push(message) }),
	});
	return { harness, calls, notifications };
}
