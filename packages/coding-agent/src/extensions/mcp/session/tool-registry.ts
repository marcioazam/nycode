/**
 * Registers, hides, fingerprints, and exposes MCP server tools, resource tools, aliases, and discovery tools.
 */

import { createMcpToolName, isValidMcpToolNameLength, mcpNamespace } from "@nycode/mcp";
import type { TSchema } from "typebox";
import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "../../../core/extensions/types.ts";
import { setToolRequiresUserInteraction } from "../../../core/permissions/gate.ts";
import { MCP_TOOLS_CHANNEL, type McpToolAlias } from "../../_shared/events/mcp-alias.ts";
import { CODEMODE_TOOL_NAME } from "../../codemode/execute/declarations.ts";
import { TOOL_SEARCH_TOOL_NAME } from "../../tool-search/tool.ts";
import { getMcpToolExposure, type McpExposure } from "../config.ts";
import type { McpPromptRegistry } from "../features/prompts.ts";
import { createMcpResourceToolDefinitions } from "../resources.ts";
import type { McpServerConnection } from "../runtime/runtime.ts";
import {
	createMcpToolDefinition,
	createMcpToolRenderers,
	isMcpToolModelVisible,
	type McpToolDetails,
	readRequiresUserInteraction,
} from "../tools.ts";
import {
	canonicalJson,
	codeUnitCompare,
	configuredExposures,
	exposureOf,
	isEnabled,
	type McpServer,
	type ToolSource,
} from "./state.ts";

export interface McpToolRegistryDeps {
	nycode: ExtensionAPI;
	promptRegistry: McpPromptRegistry;
	getServers: () => readonly McpServer[];
	findServer: (name: string) => McpServer | undefined;
	getDiscoveryFlags: () => { autoEnableCodemode: boolean; autoEnableToolSearch: boolean };
}

export interface McpToolRegistry {
	registerTools(connection: ToolSource): void;
	hideTools(server: string): void;
	syncResourceTools(): void;
	ensureDiscoveryActive(ctx: ExtensionContext): void;
	deactivateIndirectTools(serverName: string): void;
	ownerOf(toolName: string): string | undefined;
	resetSession(): void;
	clearForShutdown(): void;
}

export function createMcpToolRegistry(deps: McpToolRegistryDeps): McpToolRegistry {
	const { nycode, promptRegistry, getServers, findServer, getDiscoveryFlags } = deps;

	/** Nycode tool name to the `<server>\0<tool>` it was assigned to, so names stay unique and stable. */
	const toolOwners = new Map<string, string>();
	/** Tool names currently offered by each server. */
	const serverTools = new Map<string, Set<string>>();
	/** Tool aliases currently offered by each server, published on `MCP_TOOLS_CHANNEL`. */
	const serverAliases = new Map<string, McpToolAlias[]>();
	/** Canonical fingerprint of the last registered tool set per server (skips no-op refreshes). */
	const serverFingerprints = new Map<string, string>();
	/** Last definition registered under each tool name, to re-register withdrawn tools as hidden. */
	const definitions = new Map<string, ToolDefinition<TSchema, McpToolDetails>>();
	/** Exposure the resource tools were last registered with; undefined until a server has resources. */
	let resourceToolsExposure: McpExposure | undefined;
	/** Whether the "codemode tools unreachable" warning was shown since the session started. */
	let warnedUnreachable = false;

	const publishToolAliases = () => {
		nycode.events.emit(MCP_TOOLS_CHANNEL, [...serverAliases.values()].flat());
	};

	// A resumed session renders calls to MCP tools before their server connected, if it ever does.
	nycode.registerToolRenderer((toolName, next) => {
		const match = /^mcp__(.+?)__(.+)$/.exec(toolName);
		return next() ?? (match ? createMcpToolRenderers(`${match[1]}/${match[2]}`) : undefined);
	});

	/** Enabled servers with resources whose exposure is not `hidden`, which the resource tools reach. */
	const serversWithResources = (): McpServer[] =>
		getServers().filter(
			(server) => server.connection?.hasResources && isEnabled(server) && exposureOf(server.entry) !== "hidden",
		);
	const resourceServers = (): McpServerConnection[] =>
		serversWithResources().flatMap((server) => (server.connection ? [server.connection] : []));

	/**
	 * Register the resource tools with the widest exposure of the servers they reach: `direct` when
	 * one of them is direct, and so on. They are hidden when no server has resources.
	 */
	const syncResourceTools = () => {
		const exposures = new Set(serversWithResources().map((server) => exposureOf(server.entry)));
		const exposure = (["direct", "codemode", "deferred"] as const).find((candidate) => exposures.has(candidate));
		const next = exposure ?? "hidden";
		if (next === resourceToolsExposure || (resourceToolsExposure === undefined && next === "hidden")) return;
		const wasDirect = resourceToolsExposure === "direct";
		resourceToolsExposure = next;
		const resourceDefinitions = createMcpResourceToolDefinitions({ exposure: next, servers: resourceServers });
		for (const definition of resourceDefinitions) nycode.registerTool(definition);
		if (wasDirect) {
			const names = new Set(resourceDefinitions.map((definition) => definition.name));
			nycode.setActiveTools(nycode.getActiveTools().filter((name) => !names.has(name)));
		}
	};

	const registerTools = (connection: ToolSource) => {
		const server = connection.entry.name;
		const entry = findServer(server)?.entry ?? connection.entry;
		const description = entry.config.description?.trim();
		const namespace = {
			name: mcpNamespace(server),
			// `describeNamespace("docs")` finds `mcp__docs`.
			aliases: [server],
			...(description ? { description } : {}),
			...(connection.instructions ? { instructions: connection.instructions } : {}),
		};
		const previous = serverTools.get(server) ?? new Set<string>();
		const current = new Set<string>();
		const visibleTools = connection.tools.filter(isMcpToolModelVisible);
		const aliases: McpToolAlias[] = [];
		const sortedTools = [...visibleTools].sort((a, b) => codeUnitCompare(a.name, b.name));
		const fingerprint = JSON.stringify(
			canonicalJson({
				namespace,
				hasResources: connection.hasResources ?? false,
				tools: sortedTools.map((tool) => ({
					tool,
					exposure: getMcpToolExposure(entry.config, tool.name),
				})),
			}),
		);
		if (serverFingerprints.get(server) === fingerprint) return;
		serverFingerprints.set(server, fingerprint);
		// Like Codex, all tools whose names sanitize to the same name get the hash suffix, so which
		// one would keep the plain name does not depend on the order of the list.
		const plain = [...new Set(sortedTools.map((tool) => tool.name))].map((tool) => createMcpToolName(server, tool));
		const assignName = (tool: string, owner: string) => {
			const name = createMcpToolName(server, tool, (candidate) => {
				const existing = toolOwners.get(candidate);
				return (
					(existing !== undefined && existing !== owner) ||
					current.has(candidate) ||
					plain.indexOf(candidate) !== plain.lastIndexOf(candidate)
				);
			});
			toolOwners.set(name, owner);
			current.add(name);
			return name;
		};
		for (const tool of sortedTools) {
			const owner = `${server}\0${tool.name}`;
			const qualifiedName = assignName(tool.name, owner);
			if (!isValidMcpToolNameLength(qualifiedName)) {
				current.delete(qualifiedName);
				if (toolOwners.get(qualifiedName) === owner) toolOwners.delete(qualifiedName);
				continue;
			}
			const exposure = getMcpToolExposure(entry.config, tool.name);
			const definition = createMcpToolDefinition({
				server,
				tool,
				name: qualifiedName,
				exposure,
				namespace,
				timeoutMs: connection.timeoutMs,
				getClient: async () => {
					// A prepared call can outlive this definition's connection while the readiness
					// hook waits for a disable/re-enable. Resolve the replacement at execution time.
					const currentServer = findServer(server);
					if (!currentServer || !isEnabled(currentServer)) throw new Error(`MCP server "${server}" is disabled.`);
					const client = currentServer.connection;
					if (!client) throw new Error(`MCP server "${server}" is still starting.`);
					if (
						getMcpToolExposure(currentServer.entry.config, tool.name) === "hidden" ||
						(client.state === "connected" &&
							!client.tools.some((offered) => offered.name === tool.name && isMcpToolModelVisible(offered)))
					) {
						throw new Error(`MCP tool "${server}/${tool.name}" is no longer available.`);
					}
					return client;
				},
				readableResources: () => resourceServers().some((currentServer) => currentServer.name === server),
			});
			setToolRequiresUserInteraction(definition.name, readRequiresUserInteraction(tool));
			definitions.set(definition.name, definition);
			nycode.registerTool(definition);
			if (exposure !== "hidden") {
				aliases.push({ nycode: definition.name, claude: `mcp__${server}__${tool.name}` });
			}
		}
		serverTools.set(server, current);
		serverAliases.set(server, aliases);
		// Tools cannot be unregistered, so tools the server dropped are re-registered as hidden. When
		// the server offers them again they are registered with their configured exposure above.
		for (const name of previous) {
			const definition = definitions.get(name);
			if (!current.has(name) && definition) {
				setToolRequiresUserInteraction(name, false);
				nycode.registerTool({ ...definition, exposure: "hidden" });
			}
		}
		publishToolAliases();
		syncResourceTools();
	};

	/** Make a disabled server's tools unreachable. */
	const hideTools = (server: string) => {
		for (const name of serverTools.get(server) ?? []) {
			setToolRequiresUserInteraction(name, false);
			const definition = definitions.get(name);
			if (definition) nycode.registerTool({ ...definition, exposure: "hidden" });
		}
		serverTools.set(server, new Set());
		promptRegistry.clearServer(server, nycode);
		serverAliases.delete(server);
		serverFingerprints.delete(server);
		publishToolAliases();
		syncResourceTools();
	};

	/**
	 * Tools that are not declared to the model are reached through the codemode tool (scripts call
	 * them) or the tool_search tool (it declares them). Either reaches every such tool. Activate the
	 * one the tools' exposure asks for: codemode for `codemode` unless `autoEnableCodemode` is false,
	 * tool_search for `deferred` or, with `autoEnableToolSearch`, for `codemode` too.
	 */
	const ensureDiscoveryActive = (ctx: ExtensionContext) => {
		const { autoEnableCodemode, autoEnableToolSearch } = getDiscoveryFlags();
		// From the config, so the tool is active before the servers connect. Resource tools share
		// their server's exposure.
		const exposures = new Set<McpExposure>();
		for (const server of getServers()) {
			if (isEnabled(server)) for (const exposure of configuredExposures(server.entry)) exposures.add(exposure);
		}
		const needsCodemode = exposures.has("codemode");
		// Hybrid: codemode servers also get tool_search (single calls direct, chains in scripts).
		const needsToolSearch = exposures.has("deferred") || (needsCodemode && autoEnableToolSearch);
		if (!needsCodemode && !needsToolSearch) return;
		// Only a tool of these names that declares `reachesTools` can reach MCP tools; another
		// extension's tool of the same name without it is never activated.
		const tools = nycode.getAllTools();
		const hasReachingTool = (name: string) => tools.some((tool) => tool.name === name && tool.reachesTools);
		const hasCodemode = hasReachingTool(CODEMODE_TOOL_NAME);
		const hasToolSearch = hasReachingTool(TOOL_SEARCH_TOOL_NAME);
		const active = nycode.getActiveTools();
		const activate: string[] = [];
		if (needsCodemode && hasCodemode && autoEnableCodemode && !active.includes(CODEMODE_TOOL_NAME)) {
			activate.push(CODEMODE_TOOL_NAME);
		}
		if (needsToolSearch && hasToolSearch && !active.includes(TOOL_SEARCH_TOOL_NAME)) {
			activate.push(TOOL_SEARCH_TOOL_NAME);
		}
		if (activate.length > 0) nycode.setActiveTools([...active, ...activate]);
		const reachable = [...active, ...activate];
		if (hasCodemode && reachable.includes(CODEMODE_TOOL_NAME)) return;
		if (hasToolSearch && reachable.includes(TOOL_SEARCH_TOOL_NAME)) return;
		if (warnedUnreachable) return;
		warnedUnreachable = true;
		const reason = needsCodemode && hasCodemode && !autoEnableCodemode ? " (autoEnableCodemode is false)" : "";
		ctx.ui.notify(
			`MCP tools are only reachable from the codemode or tool_search tool, but neither is active${reason}; they cannot be called.`,
			"warning",
		);
	};

	const deactivateIndirectTools = (serverName: string) => {
		const indirect = new Set(
			nycode
				.getAllTools()
				.filter((tool) => tool.exposure !== "direct")
				.map((tool) => tool.name),
		);
		const tools = serverTools.get(serverName) ?? new Set<string>();
		nycode.setActiveTools(nycode.getActiveTools().filter((name) => !tools.has(name) || !indirect.has(name)));
	};

	return {
		registerTools,
		hideTools,
		syncResourceTools,
		ensureDiscoveryActive,
		deactivateIndirectTools,
		ownerOf: (toolName: string) => toolOwners.get(toolName)?.split("\0", 1)[0],
		resetSession: () => {
			warnedUnreachable = false;
			serverAliases.clear();
			publishToolAliases();
		},
		clearForShutdown: () => {
			serverAliases.clear();
			serverFingerprints.clear();
			publishToolAliases();
		},
	};
}
