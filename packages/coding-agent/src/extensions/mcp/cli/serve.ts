import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AgentTool } from "@nycode/agent-core";
import {
	type CallToolResult,
	type ContentBlock,
	createStdioMcpServer,
	type McpServerToolDefinition,
	type StdioMcpServer,
} from "@nycode/mcp";
import { APP_NAME, VERSION } from "../../../config.ts";
import type { ExtensionContext } from "../../../core/extensions/types.ts";
import { validateMcpServerConfig } from "../../../core/mcp/mcp-servers.ts";
import { type GateHost, gateToolCall } from "../../../core/permissions/gate.ts";
import { createWriteTool } from "../../../core/tools/file-mutation/write.ts";
import {
	createBashTool,
	createEditTool,
	createFindTool,
	createGrepTool,
	createLsTool,
	createReadTool,
} from "../../../core/tools/index.ts";
import { ProjectTrustStore } from "../../../core/trust/trust-manager.ts";
import { addMcpServerConfig, type LoadedMcpConfig, type McpServerEntry } from "../config.ts";

export interface ServeMcpOptions {
	readonly cwd: string;
	readonly tools?: readonly string[];
	readonly input?: NodeJS.ReadableStream;
	readonly output?: NodeJS.WritableStream;
	readonly onError?: (err: Error) => void;
}

const DEFAULT_SERVE_TOOLS = ["read", "grep", "find", "ls", "edit", "write", "bash"] as const;

function buildGateHost(cwd: string): GateHost {
	const ctx = {
		cwd,
		hasUI: false,
		mode: "print",
		isProjectTrusted: () => false,
		ui: {
			confirm: async () => false,
			select: async () => undefined,
			input: async () => undefined,
			notify: () => {},
		},
	} as unknown as ExtensionContext;
	return { runner: { createContext: () => ctx } };
}

function toMcpBlocks(
	content: readonly { type: string; text?: string; data?: string; mimeType?: string }[],
): ContentBlock[] {
	const blocks: ContentBlock[] = [];
	for (const item of content) {
		if (item.type === "text" && typeof item.text === "string") {
			blocks.push({ type: "text", text: item.text });
		} else if (item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string") {
			blocks.push({ type: "image", data: item.data, mimeType: item.mimeType });
		}
	}
	return blocks;
}

function buildLocalTools(cwd: string, allowedNames: ReadonlySet<string>): AgentTool[] {
	const all: AgentTool[] = [
		createReadTool(cwd) as unknown as AgentTool,
		createGrepTool(cwd) as unknown as AgentTool,
		createFindTool(cwd) as unknown as AgentTool,
		createLsTool(cwd) as unknown as AgentTool,
		createEditTool(cwd) as unknown as AgentTool,
		createWriteTool(cwd) as unknown as AgentTool,
		createBashTool(cwd) as unknown as AgentTool,
	];
	return all.filter((tool) => allowedNames.has(tool.name));
}

/** Build `McpServerToolDefinition` wrappers over built-in local tools gated by `gateToolCall`. */
export function createServeTools(options: { cwd: string; tools?: readonly string[] }): McpServerToolDefinition[] {
	const cwd = resolve(options.cwd);
	const allowed = new Set(options.tools && options.tools.length > 0 ? options.tools : [...DEFAULT_SERVE_TOOLS]);
	const host = buildGateHost(cwd);
	const localTools = buildLocalTools(cwd, allowed);

	return localTools.map((tool): McpServerToolDefinition => {
		const isReadOnly = tool.name === "read" || tool.name === "grep" || tool.name === "find" || tool.name === "ls";
		return {
			name: tool.name,
			title: tool.label,
			description: tool.description,
			inputSchema: tool.parameters as unknown as Record<string, unknown>,
			annotations: {
				readOnlyHint: isReadOnly,
				destructiveHint: !isReadOnly,
				idempotentHint: isReadOnly,
			},
			async execute(args, { signal }): Promise<CallToolResult> {
				const decision = await gateToolCall(tool.name, args, host);
				if (decision?.block) {
					return {
						content: [
							{ type: "text", text: decision.reason ?? `Tool "${tool.name}" denied by permission gate.` },
						],
						isError: true,
					};
				}
				try {
					const result = await tool.execute(`mcp-serve-${Date.now()}`, args, signal);
					const details = result.details as { fullOutputPath?: string } | undefined;
					const blocks = toMcpBlocks(result.content);
					return {
						content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }],
						...(details?.fullOutputPath
							? { structuredContent: { backgroundOutputPath: details.fullOutputPath } }
							: {}),
					};
				} catch (err) {
					return {
						content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
						isError: true,
					};
				}
			},
		};
	});
}

export function createNycodeMcpStdioServer(options: ServeMcpOptions): StdioMcpServer {
	const tools = createServeTools({
		cwd: options.cwd,
		...(options.tools !== undefined ? { tools: options.tools } : {}),
	});
	return createStdioMcpServer({
		serverInfo: { name: APP_NAME, version: VERSION },
		tools,
		...(options.input !== undefined ? { input: options.input } : {}),
		...(options.output !== undefined ? { output: options.output } : {}),
		...(options.onError !== undefined ? { onError: options.onError } : {}),
	});
}

/** Run `nycode mcp serve [--cwd <dir>] [--tools <a,b,c>]` until stdin closes. */
export async function serveMcpStdio(options: ServeMcpOptions): Promise<number> {
	const cwd = resolve(options.cwd);
	if (!existsSync(cwd)) {
		options.onError?.(new Error(`Working directory does not exist: ${cwd}`));
		return 1;
	}
	const input = options.input ?? process.stdin;
	const server = createNycodeMcpStdioServer({ ...options, cwd, input });
	server.start();
	await new Promise<void>((resolveDone) => {
		let finished = false;
		const finish = () => {
			if (finished) return;
			finished = true;
			input.off("end", finish);
			input.off("close", finish);
			void server.stop().finally(resolveDone);
		};
		input.once("end", finish);
		input.once("close", finish);
	});
	return 0;
}

export function runAddJsonCommand(params: {
	name: string | undefined;
	rawJson: string | undefined;
	extraCount: number;
	project: boolean;
	projectConfig: string;
	agentDir: string;
	stdinText?: string;
	helpHint: string;
	log: (line: string) => void;
	error: (line: string) => void;
}): number {
	const { name, rawJson, extraCount, project, projectConfig, agentDir, stdinText, helpHint, log, error } = params;
	if (!name || !rawJson || extraCount > 0) {
		error(`Usage: ${APP_NAME} mcp add-json <server> <json|-> [-l]\n${helpHint}`);
		return 1;
	}
	let jsonText = rawJson;
	if (rawJson === "-") {
		try {
			jsonText = stdinText ?? readFileSync(0, "utf8");
		} catch (readErr) {
			error(`Could not read JSON from stdin: ${readErr instanceof Error ? readErr.message : String(readErr)}`);
			return 1;
		}
	}
	let parsedConfig: unknown;
	try {
		parsedConfig = JSON.parse(jsonText);
	} catch (parseErr) {
		error(`Invalid JSON for server "${name}": ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`);
		return 1;
	}
	const validated = validateMcpServerConfig(name, parsedConfig);
	if (typeof validated === "string") {
		error(validated);
		return 1;
	}
	const path = project ? projectConfig : join(agentDir, "mcp.json");
	const scope = project ? "project" : "global";
	try {
		const replaced = addMcpServerConfig(path, name, validated);
		log(`${replaced ? "Replaced" : "Added"} ${scope} MCP server "${name}" in ${path}.`);
		return 0;
	} catch (addErr) {
		error(`Could not update ${path}: ${addErr instanceof Error ? addErr.message : String(addErr)}`);
		return 1;
	}
}

export function runGetServerCommand(params: {
	name: string | undefined;
	extraCount: number;
	json: boolean;
	loaded: LoadedMcpConfig;
	untrustedNote?: string;
	helpHint: string;
	describeTransport: (entry: McpServerEntry) => string;
	log: (line: string) => void;
	error: (line: string) => void;
}): number {
	const { name, extraCount, json, loaded, untrustedNote, helpHint, describeTransport, log, error } = params;
	if (!name || extraCount > 0) {
		error(`Usage: ${APP_NAME} mcp get <server> [--json]\n${helpHint}`);
		return 1;
	}
	const entry = loaded.servers.find((server) => server.name === name);
	if (!entry) {
		error(`No MCP server named "${name}".${untrustedNote ? ` ${untrustedNote}` : ""}`);
		return 1;
	}
	const info = {
		name: entry.name,
		scope: entry.scope ?? "global",
		source: entry.source,
		...(entry.override ? { override: entry.override } : {}),
		config: entry.config,
	};
	if (json) {
		log(JSON.stringify(info, null, 2));
	} else {
		log(`${entry.name} (${info.scope}): ${describeTransport(entry)}`);
		log(`  source: ${entry.source}`);
		log(`  exposure: ${entry.config.alwaysLoad ? "direct (alwaysLoad)" : (entry.config.exposure ?? "codemode")}`);
		log(`  enabled: ${entry.config.enabled !== false}`);
	}
	return 0;
}

export function runResetProjectChoicesCommand(agentDir: string, cwd: string, log: (line: string) => void): number {
	const store = new ProjectTrustStore(agentDir);
	const existing = store.getEntry(cwd);
	store.set(cwd, null);
	if (existing && existing.path !== cwd) store.set(existing.path, null);
	log(`Reset project MCP choices and trust state for ${cwd}.`);
	return 0;
}
