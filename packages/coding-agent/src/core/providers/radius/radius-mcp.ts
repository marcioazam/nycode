import path from "node:path";
import { mcpNamespace } from "@nycode/mcp";
import { loadMcpConfig, type McpServerEntry } from "../../../extensions/mcp/config.ts";
import type { McpHttpServerConfig, McpServerConfig } from "../../mcp/mcp-servers.ts";
import { getRadiusMcpUrl } from "./radius.ts";

/** Change to the global mcp.json that points the Radius MCP server at a Radius login. */
export interface RadiusMcpServerPlan {
	mcpPath: string;
	name: string;
	config: McpHttpServerConfig;
}

// `mcpServers` entries are a frozen cross-client JSON format where `type` is optional (`url` vs `command`).
function isHttpMcpServer(config: McpServerConfig): config is McpHttpServerConfig {
	return "url" in config;
}

function isGlobalHttpEntry(server: McpServerEntry): server is McpServerEntry & { config: McpHttpServerConfig } {
	return server.scope === "global" && isHttpMcpServer(server.config);
}

/**
 * The global mcp.json entry that makes the Radius MCP server use the login of `providerId`, adding the server when
 * missing, or undefined when a global server already uses that login, when `managed-mcp.json` exclusively governs
 * MCP servers, or when no Radius gateway is configured.
 */
export function planRadiusMcpServer(
	providerId: string,
	agentDir: string,
	cwd: string,
): RadiusMcpServerPlan | undefined {
	const radiusMcpUrl = getRadiusMcpUrl();
	if (!radiusMcpUrl) return undefined;
	const normalizeUrl = (url: string) => url.replace(/\/+$/u, "");
	const { servers, managedExclusive } = loadMcpConfig({ agentDir, cwd, projectTrusted: false });
	if (managedExclusive) return undefined;
	const existing = servers.find(
		(server): server is McpServerEntry & { config: McpHttpServerConfig } =>
			isGlobalHttpEntry(server) && normalizeUrl(server.config.url) === normalizeUrl(radiusMcpUrl),
	);
	if (existing && existing.config.auth?.provider === providerId) return undefined;

	let name = existing?.name ?? "radius";
	if (!existing) {
		const namespaces = new Set(servers.map((server) => mcpNamespace(server.name)));
		for (let suffix = 1; namespaces.has(mcpNamespace(name)); suffix++) {
			name = suffix === 1 ? "radius-mcp" : `radius-mcp-${suffix}`;
		}
	}
	const config: McpHttpServerConfig = existing
		? { ...existing.config, auth: { provider: providerId } }
		: { url: radiusMcpUrl, auth: { provider: providerId } };
	// `auth` replaces the MCP OAuth sign-in.
	delete config.oauth;
	return { mcpPath: path.join(agentDir, "mcp.json"), name, config };
}
