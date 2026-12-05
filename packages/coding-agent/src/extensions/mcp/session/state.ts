/**
 * Pure MCP session state shapes, predicates, state labels, and `mcp_servers` system-prompt section rendering.
 */

import { mcpNamespace, mcpServerSummary } from "@nycode/mcp";
import { sliceHead } from "../../../core/tools/truncate.ts";
import type { McpExposure, McpServerEntry } from "../config.ts";
import { LIST_MCP_RESOURCE_TEMPLATES_TOOL, LIST_MCP_RESOURCES_TOOL, READ_MCP_RESOURCE_TOOL } from "../resources.ts";
import type { McpServerConnection } from "../runtime/runtime.ts";
import { isMcpToolModelVisible } from "../tools.ts";

/** What registering a server's tools needs: a live connection, or the catalog cached from the last one. */
export type ToolSource = Pick<McpServerConnection, "entry" | "tools" | "instructions" | "timeoutMs"> &
	Partial<Pick<McpServerConnection, "hasResources">>;

export const RESOURCE_TOOL_NAMES: ReadonlySet<string> = new Set([
	LIST_MCP_RESOURCES_TOOL,
	LIST_MCP_RESOURCE_TEMPLATES_TOOL,
	READ_MCP_RESOURCE_TOOL,
]);

/** A configured server. Disabled servers have no connection. */
export interface McpServer {
	entry: McpServerEntry;
	connection?: McpServerConnection | undefined;
	/** For servers extensions registered: the config as registered, to detect re-registrations. */
	registeredConfig?: string;
	/** Result of the last `/mcp` action that failed, shown in the manager. */
	message?: string | undefined;
	/** Identifies the current connection attempt; disabling or replacing it invalidates earlier work. */
	attempt?: symbol | undefined;
	/** Settles when the connection started for the server connected or failed. */
	ready?: Promise<void> | undefined;
	/** Cleanup of a detached connection; a replacement waits for it before opening a transport. */
	closing?: Promise<void> | undefined;
}

export const EXPOSURE_DESCRIPTIONS: Record<Exclude<McpExposure, "hidden">, string> = {
	codemode: "called from codemode scripts, which find them with searchTools()",
	deferred: "not declared until tool_search loads them, then called directly; no codemode needed",
	direct: "declared to the model like built-in tools",
};

export function isSelectableExposure(value: string): value is Exclude<McpExposure, "hidden"> {
	return value === "codemode" || value === "deferred" || value === "direct";
}

export function canonicalJson(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalJson);
	if (value !== null && typeof value === "object") {
		const record = value as Record<string, unknown>;
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
			if (record[key] !== undefined) out[key] = canonicalJson(record[key]);
		}
		return out;
	}
	return value;
}

export function codeUnitCompare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

export function firstLine(text: string): string {
	return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

export function isEnabled(server: { entry: McpServerEntry }): boolean {
	return server.entry.config.enabled !== false;
}

export function exposureOf(entry: McpServerEntry): McpExposure {
	if (entry.config.alwaysLoad === true) return "direct";
	if (entry.config.alwaysLoad === false && entry.config.exposure === undefined) return "deferred";
	return entry.config.exposure ?? "codemode";
}

/** Exposures the server's tools can have, known from its config before it connects. */
export function configuredExposures(entry: McpServerEntry): Set<McpExposure> {
	return new Set([exposureOf(entry), ...Object.values(entry.config.toolExposure ?? {})]);
}

/** Whether some of the server's tools are declared to the model, so the first prompt waits for them. */
export function hasDirectTools(entry: McpServerEntry): boolean {
	return configuredExposures(entry).has("direct");
}

/** Whether some of the server's tools are reached through codemode or tool_search. */
export function hasIndirectTools(entry: McpServerEntry): boolean {
	const exposures = configuredExposures(entry);
	return exposures.has("codemode") || exposures.has("deferred");
}

/** Name of the system prompt section that lists the servers whose tools are not declared. */
export const MCP_SERVERS_SECTION = "mcp_servers";
/** Characters of a server description in the section, as Codex allows for deferred namespaces. */
const MAX_SERVER_DESCRIPTION_CHARS = 250;
/**
 * Characters of the whole section. Descriptions shrink to fit; when the server lines alone do not
 * fit, the last servers are left out and counted in a closing line.
 */
export const MAX_SERVERS_SECTION_CHARS = 4096;

/** The section's first line. It explains only the ways of reaching tools that the listed servers use. */
function serversSectionIntro(reaches: ReadonlySet<string>): string {
	let intro = "MCP servers whose tools are not declared to you.";
	if (reaches.has("codemode")) intro += " Call the tools of `codemode` servers from codemode scripts.";
	if (reaches.has("tool_search")) intro += " Load the tools of `tool_search` servers with `tool_search`.";
	return intro;
}

function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	return max <= 1 ? "" : `${sliceHead(text, max - 1).trimEnd()}…`;
}

/** What the `mcp_servers` section needs of a server. */
export interface McpServerListing {
	entry: McpServerEntry;
	connection?: { instructions?: string };
}

/**
 * The `mcp_servers` section: every enabled server with codemode or deferred tools, with how its
 * tools are reached and a one-line summary. The model learns of the servers from it, since neither
 * codemode nor tool_search lists them. Undefined when there are no such servers.
 */
export function renderServersSection(servers: readonly McpServerListing[]): string | undefined {
	const listed = servers
		.filter((server) => isEnabled(server) && hasIndirectTools(server.entry))
		.sort((a, b) => a.entry.name.localeCompare(b.entry.name));
	if (listed.length === 0) return undefined;
	const entries = listed.map((server) => {
		const reach = configuredExposures(server.entry).has("codemode") ? "codemode" : "tool_search";
		return { server, reach, head: `- ${mcpNamespace(server.entry.name)} (${reach})` };
	});
	const intro = serversSectionIntro(new Set(entries.map((item) => item.reach)));
	const omitted = (count: number) =>
		count > 0 ? [`- … ${count} more server${count === 1 ? "" : "s"}; find their tools with searchTools()`] : [];
	// Characters of the intro, the first `kept` server lines without descriptions, and the omission line.
	const size = (kept: number) =>
		[intro, ...entries.slice(0, kept).map((item) => item.head), ...omitted(entries.length - kept)].join("\n").length;
	let kept = entries.length;
	while (kept > 0 && size(kept) > MAX_SERVERS_SECTION_CHARS) kept--;
	// Each description also takes a ": " separator.
	const perServer =
		kept === 0
			? 0
			: Math.min(MAX_SERVER_DESCRIPTION_CHARS, Math.floor((MAX_SERVERS_SECTION_CHARS - size(kept)) / kept) - 2);
	const lines = entries.slice(0, kept).map(({ server, head }) => {
		const summary =
			perServer > 0
				? truncate(mcpServerSummary(server.entry.config.description, server.connection?.instructions), perServer)
				: "";
		return summary ? `${head}: ${summary}` : head;
	});
	return [intro, ...lines, ...omitted(entries.length - kept)].join("\n");
}

/**
 * Whether a call that reaches `reach` (see `ToolDefinition.reachesTools`) needs the server: it
 * reaches every tool, or one of its words contains the server's namespace.
 */
export function reachesServer(reach: "all" | readonly string[], server: string): boolean {
	if (reach === "all") return true;
	const namespace = mcpNamespace(server);
	return reach.some((word) => word.includes(namespace));
}

/** Short state for lists and the startup report. `withError` appends the first line of a failure. */
export function describeState(server: McpServer, withError = true): string {
	if (!isEnabled(server)) return "disabled";
	const connection = server.connection;
	if (!connection) return "starting";
	switch (connection.state) {
		case "needs-auth":
			return "needs sign-in";
		case "failed":
			return withError ? `failed: ${firstLine(connection.error ?? "unknown error")}` : "failed";
		case "connected": {
			const tools = connection.tools.filter(isMcpToolModelVisible);
			const { hasResources } = connection;
			return `connected · ${tools.length} tool${tools.length === 1 ? "" : "s"}${hasResources ? " · resources" : ""}`;
		}
		case "connecting":
			return "connecting…";
		default:
			return connection.state;
	}
}

/** Servers that need the user first. */
export function attentionRank(server: McpServer): number {
	if (!isEnabled(server)) return 5;
	switch (server.connection?.state) {
		case "needs-auth":
			return 0;
		case "failed":
			return 1;
		case "disconnected":
			return 2;
		case "connected":
			return 4;
		default:
			return 3;
	}
}

export function describeTransport(entry: McpServerEntry): string {
	const { config } = entry;
	if ("url" in config) return config.url;
	return [config.command, ...(config.args ?? [])].join(" ");
}

export function usesOAuth(server: McpServer): boolean {
	return server.connection?.oauthUrl !== undefined;
}
