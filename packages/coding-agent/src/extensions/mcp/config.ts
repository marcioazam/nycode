/**
 * MCP server configuration.
 *
 * Servers are read from enabled plugins' `.mcp.json`, `mcp.json` in the agent directory, and, for
 * trusted projects, `<projectRoot>/.mcp.json` and `<project>/.nycode/mcp.json`. All use the
 * `mcpServers` shape shared by other MCP clients, so existing configurations can be copied over.
 * User `mcp.json` overrides plugin defaults, and trusted project entries override plugin and global
 * entries with the same name (with `.nycode/mcp.json` taking highest file precedence).
 *
 * An entry without `command`, `url`, or `type` overrides only `enabled`, `exposure`, and
 * `toolExposure` of an earlier server with the same name, for example to turn it off in one project:
 * `{ "mcpServers": { "internal-tools": { "enabled": false } } }`. The rest of the earlier entry is kept,
 * including credentials a project could not set itself.
 *
 * ```json
 * {
 *   "mcpServers": {
 *     "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] },
 *     "docs": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" } },
 *     "sentry": { "url": "https://mcp.sentry.dev/mcp" }
 *   }
 * }
 * ```
 *
 * HTTP servers without an `Authorization` header use OAuth when they answer 401 (sign in with `/mcp`).
 * `"auth": { "provider": "<provider>" }` sends the token of a `/login` provider instead. Only the
 * global `<agentDir>/mcp.json` may set `auth`, so a repository or plugin cannot pick where credentials go.
 *
 * The top-level `autoEnableCodemode` (default true) activates the codemode tool when a server
 * with `codemode` exposure connects. A project value overrides the global one.
 * The top-level `autoEnableToolSearch` (default false) also activates tool_search for such servers
 * (hybrid: single calls through tool_search, chains through codemode scripts). `NYCODE_MCP_TOOL_SEARCH=1`
 * turns it on over the files (bench arms). `NYCODE_MCP_AUTO_CODEMODE=0` turns `autoEnableCodemode` off over the
 * files; with `NYCODE_MCP_TOOL_SEARCH=1` that is the tool_search-only arm.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isMcpServerOverride, mcpNamespace } from "@nycode/mcp";
import { CONFIG_DIR_NAME, ENV_AGENT_DIR, getAgentDir } from "../../config.ts";
import { type McpExposure, type McpServerConfig, validateMcpServerConfig } from "../../core/mcp/mcp-servers.ts";
import { writeFileAtomicSync } from "../../fs/atomic-write.ts";
import { stripBom } from "../../text/bom.ts";
import { checkoutRoot, isHome } from "../_shared/project/project-root.ts";
import { managedMcpPath, readManagedSettings } from "../_shared/settings/managed-settings.ts";
import {
	type InstalledPlugin,
	installedPlugins,
	pluginComponentPath,
	substitutePluginVars,
} from "../_shared/settings/plugins.ts";
import { isRecord } from "../_shared/util/values.ts";
import {
	filterMcpServersByPolicy,
	loadManagedMcpFile,
	type ManagedMcpPolicy,
	parseManagedMcpPolicy,
} from "./policy.ts";

export type {
	McpExposure,
	McpHttpServerConfig,
	McpOAuthConfig,
	McpServerConfig,
	McpStdioServerConfig,
} from "../../core/mcp/mcp-servers.ts";
export { getMcpToolExposure } from "../../core/mcp/mcp-servers.ts";

export type McpScope = "plugin" | "global" | "project" | "extension" | "cli" | "managed";

export interface McpServerEntry {
	name: string;
	config: McpServerConfig;
	/** Config file that defined the entry, or the path of the extension that registered it. */
	source: string;
	/**
	 * The plugin, global, or project `mcp.json` / `.mcp.json`, `cli` for `--mcp-config`, `managed` for
	 * `managed-mcp.json`, or `extension` for servers registered with `nycode.registerMcpServer()`.
	 * Changes to extension servers are not saved.
	 */
	scope?: McpScope;
	/** User or project `mcp.json` with an override of an earlier server's `enabled`, `exposure`, or `toolExposure`. */
	override?: string;
}

export interface LoadedMcpConfig {
	servers: McpServerEntry[];
	/** Activate the codemode tool when `codemode` servers connect. Default: true. */
	autoEnableCodemode?: boolean;
	/** Also activate tool_search for `codemode` servers. Default: false. */
	autoEnableToolSearch?: boolean;
	errors: string[];
	/** The project `mcp.json` when the project is trusted, where `/mcp` saves project overrides. */
	projectConfig?: string;
	/** True when `managed-mcp.json` is active and exclusively governs MCP servers. */
	managedExclusive?: boolean;
	/** True when `--strict-mcp-config` or fail-closed CLI errors exclude non-CLI servers. */
	strictCli?: boolean;
	/** Effective managed policy parsed from `managed-settings.json`. */
	managedPolicy?: ManagedMcpPolicy;
}

export interface LoadMcpConfigOptions {
	agentDir: string;
	cwd: string;
	projectTrusted: boolean;
	/** Custom global MCP config path (from settings.mcp.configPath). */
	configPath?: string;
	/** CLI `--mcp-config` / `--strict-mcp-config` payload. */
	cliMcp?: { servers: Record<string, unknown>; strict: boolean };
	/** CLI flag validation errors; when non-empty, fail closed. */
	cliErrors?: readonly string[];
	/** Allowed settings sources (`--setting-sources`). Defaults to all sources. */
	settingSources?: ReadonlySet<"user" | "project" | "local">;
	/** Override path to `managed-mcp.json` (defaults to `managedMcpPath()`). */
	managedMcpFile?: string;
	/** Override managed settings object (defaults to `readManagedSettings()`). */
	managedSettings?: Record<string, unknown>;
	/** When true (`--bare`), skip user/project MCP auto-discovery while preserving managed and `--mcp-config`. */
	bare?: boolean;
}

/** The fields a project entry without `command`, `url`, or `type` may override. */
export const OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure", "alwaysLoad"];
const jsonEscape = (value: string): string => JSON.stringify(value).slice(1, -1);

interface McpConfigState {
	servers: Map<string, McpServerEntry>;
	autoEnableCodemode?: boolean;
	autoEnableToolSearch?: boolean;
	errors: string[];
}

function applyServerEntries(
	entries: Record<string, unknown>,
	path: string,
	scope: "plugin" | "global" | "project" | "cli",
	state: McpConfigState,
): void {
	const { servers, errors } = state;
	for (const [name, value] of Object.entries(entries)) {
		const base =
			servers.get(name) ??
			[...servers.values()].find(
				(entry) => entry.scope === "plugin" && mcpNamespace(entry.name) === mcpNamespace(name),
			);
		// A broken entry for a server defined earlier removes that server instead of falling back to it: an override
		// meant to disable or restrict it must not leave it running unrestricted (fail closed).
		const reject = (message: string) => {
			if (base && scope !== "plugin") {
				servers.delete(base.name);
				errors.push(`${message}; server "${base.name}" stays off until the entry is fixed`);
			} else errors.push(message);
		};
		if (
			isRecord(value) &&
			isMcpServerOverride(value) &&
			(scope === "project" || (scope === "global" && base !== undefined))
		) {
			const extra = Object.keys(value).filter((key) => !OVERRIDE_KEYS.includes(key));
			if (!base) {
				errors.push(`${path}: server "${name}" needs "command" or "url", or a global server to override`);
			} else if (extra.length > 0) {
				reject(`${path}: server "${name}": an override can only set ${OVERRIDE_KEYS.join(", ")}`);
			} else {
				const config = validateMcpServerConfig(base.name, { ...base.config, ...value });
				if (typeof config === "string") reject(`${path}: ${config}`);
				else servers.set(base.name, { ...base, config, override: path });
			}
			continue;
		}
		const config = validateMcpServerConfig(name, value);
		if (typeof config === "string") {
			reject(`${path}: ${config}`);
			continue;
		}
		// A valid redefinition that may not carry auth keeps the user's global server: only a broken entry fails closed.
		if ((scope === "project" || scope === "plugin") && "url" in config && config.auth) {
			errors.push(`${path}: server "${name}": auth is only allowed in the global mcp.json`);
			continue;
		}
		if (scope === "plugin" && servers.has(name)) continue;
		// Names that differ only in `-` and `_` would share a namespace.
		const clash = [...servers.keys()].find((other) => other !== name && mcpNamespace(other) === mcpNamespace(name));
		if (clash) {
			if (scope === "plugin") continue;
			if (servers.get(clash)?.scope === "plugin") {
				servers.delete(clash);
			} else {
				errors.push(`${path}: server "${name}" conflicts with "${clash}"`);
				continue;
			}
		}
		servers.set(name, { name, config, source: path, scope });
	}
}

function readConfigFile(path: string, scope: "global" | "project", state: McpConfigState): void {
	const { errors } = state;
	if (!existsSync(path)) return;
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(readFileSync(path, "utf8")));
	} catch (error) {
		errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
		return;
	}
	if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
		errors.push(`${path}: expected an object with an "mcpServers" object`);
		return;
	}
	if (typeof parsed.autoEnableCodemode === "boolean") state.autoEnableCodemode = parsed.autoEnableCodemode;
	else if (parsed.autoEnableCodemode !== undefined) errors.push(`${path}: autoEnableCodemode must be a boolean`);
	if (typeof parsed.autoEnableToolSearch === "boolean") state.autoEnableToolSearch = parsed.autoEnableToolSearch;
	else if (parsed.autoEnableToolSearch !== undefined) errors.push(`${path}: autoEnableToolSearch must be a boolean`);
	applyServerEntries(parsed.mcpServers ?? {}, path, scope, state);
}

function discoverEnabledPlugins(agentDir: string): InstalledPlugin[] {
	if (resolve(agentDir) === resolve(getAgentDir())) return installedPlugins(homedir());
	const previous = process.env[ENV_AGENT_DIR];
	process.env[ENV_AGENT_DIR] = agentDir;
	try {
		return installedPlugins(agentDir);
	} finally {
		if (previous === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = previous;
	}
}

function parsePluginMcpJson(raw: string, source: string, plugin: InstalledPlugin, state: McpConfigState): void {
	let parsed: unknown;
	try {
		parsed = JSON.parse(substitutePluginVars(stripBom(raw), plugin, jsonEscape));
	} catch (error) {
		state.errors.push(`${source}: ${error instanceof Error ? error.message : String(error)}`);
		return;
	}
	if (!isRecord(parsed)) {
		state.errors.push(`${source}: expected an object with an "mcpServers" object`);
		return;
	}
	if (parsed.mcpServers !== undefined) {
		if (!isRecord(parsed.mcpServers)) {
			state.errors.push(`${source}: expected an object with an "mcpServers" object`);
			return;
		}
		applyServerEntries(parsed.mcpServers, source, "plugin", state);
		return;
	}
	// Claude plugins may omit the outer `mcpServers` wrapper and map server names directly at top level.
	const values = Object.values(parsed);
	if (values.length === 0) return;
	if (values.every(isRecord)) {
		applyServerEntries(parsed, source, "plugin", state);
		return;
	}
	state.errors.push(`${source}: expected an object with an "mcpServers" object`);
}

function loadPluginMcpConfigs(agentDir: string, state: McpConfigState): void {
	for (const plugin of discoverEnabledPlugins(agentDir)) {
		const declared = plugin.manifest.mcpServers;
		const entries: unknown[] = [".mcp.json"];
		if (Array.isArray(declared)) entries.push(...declared);
		else if (declared !== undefined && declared !== null) entries.push(declared);

		const loadedFiles = new Set<string>();
		for (const entry of entries) {
			if (isRecord(entry)) {
				parsePluginMcpJson(JSON.stringify({ mcpServers: entry }), `${plugin.name} (plugin.json)`, plugin, state);
				continue;
			}
			if (typeof entry !== "string") continue;
			const file = pluginComponentPath(plugin, entry);
			if (!file || loadedFiles.has(file) || !existsSync(file)) continue;
			loadedFiles.add(file);
			try {
				parsePluginMcpJson(readFileSync(file, "utf8"), file, plugin, state);
			} catch {
				// Unreadable plugin MCP file contributes nothing.
			}
		}
	}
}

function projectDotMcpFiles(cwd: string): string[] {
	const root = checkoutRoot(cwd);
	const files: string[] = [];
	if (!isHome(root)) files.push(join(root, ".mcp.json"));
	if (resolve(root) !== resolve(cwd) && !isHome(cwd)) files.push(join(cwd, ".mcp.json"));
	return files;
}

/**
 * Load MCP configuration with full enterprise and CLI precedence:
 * 1. `managed-mcp.json` (exclusive, fail-closed on parse errors)
 * 2. CLI flag validation errors (fail-closed)
 * 3. `--strict-mcp-config` (CLI servers only)
 * 4. Standard merge: enabled plugin `.mcp.json` defaults -> global `<agentDir>/mcp.json` -> trusted project
 *    `.mcp.json` files -> trusted `.nycode/mcp.json` -> `--mcp-config`
 * Finally applies `managed-settings.json` policy (`allowManagedMcpServersOnly`, `allowedMcpServers`, `deniedMcpServers`).
 * Disabled servers are included with `enabled: false`, so they can be enabled again.
 */
export function loadMcpConfig(options: LoadMcpConfigOptions): LoadedMcpConfig {
	const managedFile = options.managedMcpFile ?? managedMcpPath();
	const managedSettings = options.managedSettings ?? readManagedSettings();
	const managedPolicy = parseManagedMcpPolicy(managedSettings);
	const autoEnableToolSearchEnv = process.env.NYCODE_MCP_TOOL_SEARCH === "1" ? true : undefined;
	const autoEnableCodemodeEnv = process.env.NYCODE_MCP_AUTO_CODEMODE === "0" ? false : undefined;
	const envAutoEnable = {
		...(autoEnableCodemodeEnv === undefined ? {} : { autoEnableCodemode: autoEnableCodemodeEnv }),
		...(autoEnableToolSearchEnv === undefined ? {} : { autoEnableToolSearch: autoEnableToolSearchEnv }),
	};

	const managed = loadManagedMcpFile(managedFile);
	if (managed.exclusive) {
		const filtered = filterMcpServersByPolicy(managed.servers, managedPolicy);
		return {
			servers: filtered.allowed,
			...envAutoEnable,
			errors: managed.errors,
			managedExclusive: true,
			managedPolicy,
		};
	}

	if (options.cliErrors && options.cliErrors.length > 0) {
		return {
			servers: [],
			...envAutoEnable,
			errors: [...options.cliErrors],
			strictCli: true,
			managedPolicy,
		};
	}

	const state: McpConfigState = { servers: new Map(), errors: [] };
	if (options.cliMcp?.strict === true) {
		applyServerEntries(options.cliMcp.servers, "--mcp-config", "cli", state);
		const filtered = filterMcpServersByPolicy([...state.servers.values()], managedPolicy);
		return {
			servers: filtered.allowed,
			...envAutoEnable,
			errors: state.errors,
			strictCli: true,
			managedPolicy,
		};
	}

	const allowUser = !options.bare && (options.settingSources === undefined || options.settingSources.has("user"));
	const allowProject =
		!options.bare && (options.settingSources === undefined || options.settingSources.has("project"));
	if (allowUser) {
		loadPluginMcpConfigs(options.agentDir, state);
		const globalPath =
			process.env.NYCODE_MCP_CONFIG?.trim() || options.configPath?.trim() || join(options.agentDir, "mcp.json");
		readConfigFile(globalPath, "global", state);
	}
	const projectConfig =
		options.projectTrusted && allowProject ? join(options.cwd, CONFIG_DIR_NAME, "mcp.json") : undefined;
	if (options.projectTrusted && allowProject) {
		for (const dotMcp of projectDotMcpFiles(options.cwd)) {
			readConfigFile(dotMcp, "project", state);
		}
	}
	if (projectConfig) readConfigFile(projectConfig, "project", state);
	if (options.cliMcp) {
		applyServerEntries(options.cliMcp.servers, "--mcp-config", "cli", state);
	}

	const filtered = filterMcpServersByPolicy([...state.servers.values()], managedPolicy);
	const autoEnableCodemode = autoEnableCodemodeEnv ?? state.autoEnableCodemode;
	const autoEnableToolSearch = autoEnableToolSearchEnv ?? state.autoEnableToolSearch;
	return {
		servers: filtered.allowed,
		...(autoEnableCodemode === undefined ? {} : { autoEnableCodemode }),
		...(autoEnableToolSearch === undefined ? {} : { autoEnableToolSearch }),
		errors: state.errors,
		...(projectConfig ? { projectConfig } : {}),
		managedPolicy,
	};
}

/** Settings `/mcp` changes. `enabled: true` and `exposure: "codemode"` are the defaults and remove the key. */
export interface McpServerConfigPatch {
	enabled?: boolean;
	exposure?: McpExposure;
}

/**
 * Change one server's settings in the `mcp.json` that defines or overrides it. With `override`, a
 * missing entry is added as an override. Overrides keep default values, since they replace the global
 * server's. Other content is kept; the file is rewritten with its indentation.
 */
export function updateMcpServerConfig(
	path: string,
	name: string,
	patch: McpServerConfigPatch,
	options: { override?: boolean } = {},
): void {
	editMcpServers(path, (servers, parsed) => {
		let server = servers && Object.hasOwn(servers, name) ? servers[name] : undefined;
		if (server === undefined && options.override) {
			server = {};
			parsed.mcpServers = { ...servers, [name]: server };
		}
		if (!isRecord(server)) throw new Error(`${path} does not define MCP server "${name}"`);
		const keepDefaults = isMcpServerOverride(server);
		if (patch.enabled !== undefined) {
			if (patch.enabled && !keepDefaults) delete server.enabled;
			else server.enabled = patch.enabled;
		}
		if (patch.exposure !== undefined) {
			if (patch.exposure === "codemode" && !keepDefaults) delete server.exposure;
			else server.exposure = patch.exposure;
		}
		return true;
	});
}

/**
 * Add a server to an `mcp.json`, creating the file when missing. An existing entry with the same
 * name is replaced. Returns true when an entry was replaced.
 */
export function addMcpServerConfig(path: string, name: string, config: McpServerConfig): boolean {
	let replaced = false;
	editMcpServers(path, (servers, parsed) => {
		const target = servers ?? {};
		replaced = Object.hasOwn(target, name) && target[name] !== undefined;
		target[name] = config;
		parsed.mcpServers = target;
		return true;
	});
	return replaced;
}

/** Remove a server from an `mcp.json`. Returns false when the file does not define it. */
export function removeMcpServerConfig(path: string, name: string): boolean {
	if (!existsSync(path)) return false;
	let removed = false;
	editMcpServers(path, (servers) => {
		if (!servers || !Object.hasOwn(servers, name) || servers[name] === undefined) return false;
		delete servers[name];
		removed = true;
		return true;
	});
	return removed;
}

/**
 * Read an `mcp.json` (an empty config when missing), let `edit` change its `mcpServers`, and write
 * it back with its indentation when `edit` returns true. Other content is kept.
 */
function editMcpServers(
	path: string,
	edit: (servers: Record<string, unknown> | undefined, parsed: Record<string, unknown>) => boolean,
): void {
	const text = existsSync(path) ? stripBom(readFileSync(path, "utf8")) : undefined;
	const parsed: unknown = text === undefined ? {} : JSON.parse(text);
	if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
		throw new Error(`${path}: expected an object with an "mcpServers" object`);
	}
	const servers = isRecord(parsed.mcpServers) ? parsed.mcpServers : undefined;
	if (!edit(servers, parsed)) return;
	const indent = (text && /^([ \t]+)\S/m.exec(text)?.[1]) || "  ";
	mkdirSync(dirname(path), { recursive: true });
	writeFileAtomicSync(path, `${JSON.stringify(parsed, null, indent)}\n`, 0o600);
}
