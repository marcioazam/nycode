/**
 * Built-in MCP client extension. Connects to servers configured in `~/.nycode/agent/mcp.json` and
 * the trusted project's `.nycode/mcp.json` (plus servers extensions register with
 * `nycode.registerMcpServer`), registers their tools, and refreshes them when a server changes its
 * list.
 *
 * The MCP client and its transports live behind `runtime.lazy.ts`, loaded only when at least one
 * server is enabled, so sessions without MCP servers do not import them at startup.
 */

import { join } from "node:path";
import { mcpNamespace } from "@nycode/mcp";
import { openBrowser } from "../../browser/open-browser.ts";
import { isBareMode } from "../../cli/args/bare-mode.ts";
import { getAgentDir } from "../../config.ts";
import type { ExtensionAPI, ExtensionContext, ExtensionFactory } from "../../core/extensions/types.ts";
import type { ModelRegistry } from "../../core/models/model-registry.ts";
import { cliSettings } from "../_shared/settings/cli-settings.ts";
import { managedMcpPath, readManagedSettings } from "../_shared/settings/managed-settings.ts";
import { sanitizarTextoPlano } from "../_shared/ui/a11y.ts";
import { errorMessage } from "../_shared/util/values.ts";
import { sharedRegistry } from "../run/registry.ts";
import {
	type LoadedMcpConfig,
	loadMcpConfig,
	type McpServerConfigPatch,
	type McpServerEntry,
	updateMcpServerConfig,
} from "./config.ts";
import { handleElicitation } from "./features/elicitation.ts";
import { McpPromptRegistry } from "./features/prompts.ts";
import { McpTaskManager } from "./features/tasks.ts";
import type { McpOAuthCredentialStore } from "./oauth/oauth.ts";
import { filterMcpServersByPolicy, type ManagedMcpPolicy, parseManagedMcpPolicy } from "./policy.ts";
import { loadMcpRuntime } from "./runtime/runtime.lazy.ts";
import type { McpTransportFactory } from "./runtime/runtime.ts";
import { registerMcpCommand } from "./session/commands.ts";
import { createMcpConnectionController } from "./session/connections.ts";
import { createMcpManagerUi } from "./session/manager-ui.ts";
import {
	codeUnitCompare,
	hasDirectTools,
	isEnabled,
	MAX_SERVERS_SECTION_CHARS,
	MCP_SERVERS_SECTION,
	type McpServer,
	type McpServerListing,
	RESOURCE_TOOL_NAMES,
	reachesServer,
	renderServersSection,
} from "./session/state.ts";
import { createMcpToolRegistry } from "./session/tool-registry.ts";

export type { McpTransportFactory } from "./runtime/runtime.ts";
export { MAX_SERVERS_SECTION_CHARS, MCP_SERVERS_SECTION, type McpServerListing, renderServersSection };

export interface McpExtensionOptions {
	/** Defaults to reading `mcp.json` from the agent directory and the trusted project. */
	loadConfig?: (ctx: ExtensionContext) => LoadedMcpConfig;
	/** Defaults to stdio and streamable HTTP transports built from the server config. */
	createTransport?: McpTransportFactory;
	/** Defaults to `mcp-auth.json` in the agent directory. */
	credentials?: McpOAuthCredentialStore;
	/** File server log messages are appended to. Defaults to `mcp.log` in the agent directory. */
	logPath?: string;
	/** Opens the OAuth authorization URL. Defaults to the platform browser. */
	openUrl?: (url: string) => void;
	/**
	 * Saves `/mcp` changes to the server's config file: its project `override` when set, else its
	 * `source`. Defaults to editing that `mcp.json`.
	 */
	updateConfig?: (entry: McpServerEntry, patch: McpServerConfigPatch) => void;
	/**
	 * How long the first prompt waits for servers with `direct` tools that are still connecting at
	 * startup, in milliseconds. Their tools become available when they connect. Other servers are
	 * waited for when a script or search needs them. Default: 10000.
	 */
	startupWaitMs?: number;
	/**
	 * File of the tool catalog cache: a server's cached tools register before it connects and the live list replaces
	 * them. Off when unset; the extension Nycode loads uses `mcp-cache.json` in the agent directory.
	 */
	catalogCachePath?: () => string;
}

const DEFAULT_STARTUP_WAIT_MS = 10_000;
const safeLine = (text: string): string => sanitizarTextoPlano(text).replace(/[\t\n]+/g, " ");

export function createMcpExtension(options: McpExtensionOptions = {}): ExtensionFactory {
	return (nycode: ExtensionAPI) => {
		let servers: McpServer[] = [];
		/** Servers from `mcp.json`, which take precedence over registered servers of the same name. */
		let configuredEntries: McpServerEntry[] = [];
		let configErrors: string[] = [];
		/** The trusted project's `mcp.json`, where `/mcp` saves project overrides of global servers. */
		let projectConfig: string | undefined;
		let managedExclusive = false;
		let strictCli = false;
		let managedPolicy: ManagedMcpPolicy = {};
		/** Registered servers that `mcp.json` overrides, shown in `/mcp`. */
		let overridden: string[] = [];
		let autoEnableCodemode = true;
		let autoEnableToolSearch = false;
		let pending: Promise<unknown> | undefined;
		/** Whether a prompt already waited for the startup connections since the session started. */
		let waitedForStartup = false;
		const startupWaitMs = options.startupWaitMs ?? DEFAULT_STARTUP_WAIT_MS;
		/** Working directory of the session, for stdio servers. */
		let sessionCwd = process.cwd();
		let sessionCtx: ExtensionContext | undefined;
		let taskManager: McpTaskManager | undefined;
		const promptRegistry = new McpPromptRegistry();
		/** The session's model registry, which resolves `auth.provider` tokens. */
		let modelRegistry: ModelRegistry | undefined;
		const openUrl = options.openUrl ?? openBrowser;
		const updateConfig =
			options.updateConfig ??
			((entry, patch) =>
				updateMcpServerConfig(entry.override ?? entry.source, entry.name, patch, {
					override: entry.override !== undefined,
				}));

		let session = new AbortController();
		session.abort();
		/** Work registered with `track`: manager actions opening or closing connections, and sign-ins. */
		const backgroundActions = new Set<Promise<void>>();
		const track = <T>(work: Promise<T>): Promise<T> => {
			const task = work.then(
				() => undefined,
				() => undefined,
			);
			backgroundActions.add(task);
			void task.finally(() => backgroundActions.delete(task));
			return work;
		};
		const listeners = new Set<() => void>();
		const emitChange = () => {
			for (const listener of listeners) listener();
		};
		const subscribe = (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		};

		const connections = () => servers.flatMap((server) => (server.connection ? [server.connection] : []));
		const findServer = (name: string) => servers.find((server) => server.entry.name === name);

		const toolRegistry = createMcpToolRegistry({
			nycode,
			promptRegistry,
			getServers: () => servers,
			findServer,
			getDiscoveryFlags: () => ({ autoEnableCodemode, autoEnableToolSearch }),
		});

		const controller = createMcpConnectionController({
			nycode,
			toolRegistry,
			promptRegistry,
			...(options.createTransport !== undefined ? { createTransport: options.createTransport } : {}),
			...(options.credentials !== undefined ? { initialCredentials: options.credentials } : {}),
			...(options.logPath !== undefined ? { logPath: options.logPath } : {}),
			...(options.catalogCachePath !== undefined ? { catalogCachePath: options.catalogCachePath } : {}),
			openUrl,
			updateConfig,
			getServers: () => servers,
			getConfigErrors: () => configErrors,
			getProjectConfig: () => projectConfig,
			getSessionCwd: () => sessionCwd,
			getSessionCtx: () => sessionCtx,
			getModelRegistry: () => modelRegistry,
			getSessionSignal: () => session.signal,
			track,
			emitChange,
		});

		/** Servers extensions registered, except names `mcp.json` defines or policy/strict excludes. */
		const registeredServers = (): { servers: McpServer[]; overridden: string[] } => {
			if (managedExclusive || strictCli) return { servers: [], overridden: [] };
			const registered: McpServer[] = [];
			const overriddenNames: string[] = [];
			for (const { name, config, extensionPath } of nycode.getMcpServers()) {
				const configured = configuredEntries.find((entry) => mcpNamespace(entry.name) === mcpNamespace(name));
				if (configured) {
					overriddenNames.push(
						`"${name}" registered by ${extensionPath} is overridden by "${configured.name}" in ${configured.source}`,
					);
					continue;
				}
				const candidate: McpServerEntry = { name, config, source: extensionPath, scope: "extension" };
				if (filterMcpServersByPolicy([candidate], managedPolicy).allowed.length === 0) continue;
				registered.push({ entry: candidate, registeredConfig: JSON.stringify(config) });
			}
			return { servers: registered, overridden: overriddenNames };
		};

		const managerUi = createMcpManagerUi({
			getServers: () => servers,
			findServer,
			getNotices: () => [
				...configErrors.map((error) => `config: ${error}`),
				...overridden.map((line) => `overridden: ${line}`),
			],
			getProjectConfig: () => projectConfig,
			getSessionSignal: () => session.signal,
			subscribe,
			emitChange,
			openUrl,
			track,
			signIn: controller.signIn,
			signOut: controller.signOut,
			reconnect: controller.reconnect,
			setEnabled: controller.setEnabled,
			setExposure: controller.setExposure,
			ensureDiscoveryActive: (ctx) => toolRegistry.ensureDiscoveryActive(ctx),
		});

		registerMcpCommand({
			nycode,
			getServers: () => servers,
			findServer,
			getConfigErrors: () => configErrors,
			getOverridden: () => overridden,
			getPending: () => pending,
			getSessionSignal: () => session.signal,
			openUrl,
			signIn: controller.signIn,
			signOut: controller.signOut,
			reconnect: controller.reconnect,
			ensureDiscoveryActive: (ctx) => toolRegistry.ensureDiscoveryActive(ctx),
			manage: managerUi.manage,
			signInWithUi: managerUi.signInWithUi,
		});

		nycode.on("session_start", (_event, ctx) => {
			const loaded = (options.loadConfig ?? ((c) => defaultLoadConfig(c, nycode)))(ctx);
			configErrors = loaded.errors;
			projectConfig = loaded.projectConfig;
			managedExclusive = loaded.managedExclusive === true;
			strictCli = loaded.strictCli === true;
			managedPolicy = loaded.managedPolicy ?? parseManagedMcpPolicy(readManagedSettings());
			autoEnableCodemode = loaded.autoEnableCodemode ?? true;
			autoEnableToolSearch = loaded.autoEnableToolSearch ?? false;
			waitedForStartup = false;
			pending = undefined;
			sessionCwd = ctx.cwd;
			sessionCtx = ctx;
			modelRegistry = ctx.modelRegistry;
			taskManager?.dispose();
			const sessionId = ctx.sessionManager?.getSessionId?.() ?? "default";
			taskManager = new McpTaskManager({
				agentDir: getAgentDir(),
				sessionId,
				cwd: ctx.cwd,
				runRegistry: sharedRegistry(),
				onElicitation: (serverName, params) =>
					handleElicitation(serverName, params, {
						...(sessionCtx !== undefined ? { ctx: sessionCtx } : {}),
						openUrl,
					}),
			});
			session = new AbortController();
			const { signal } = session;
			configuredEntries = loaded.servers;
			const registered = registeredServers();
			overridden = registered.overridden;
			servers = [...loaded.servers.map((entry) => ({ entry })), ...registered.servers];
			controller.clearSignInTracking();
			toolRegistry.resetSession();
			emitChange();
			toolRegistry.ensureDiscoveryActive(ctx);
			const enabled = servers.filter(isEnabled);
			if (enabled.length === 0) {
				controller.reportProblems(ctx);
				return;
			}
			// The MCP client loads only now, so sessions without servers never pay for it. Waiting one
			// event loop turn lets the first render happen before loading and connecting.
			const runtime = new Promise((resolve) => setImmediate(resolve)).then(() => loadMcpRuntime());
			pending = Promise.all(enabled.map((server) => controller.startConnection(server, runtime)))
				.then(() => {
					if (!signal.aborted) {
						controller.reportProblems(ctx);
						taskManager?.resumeAll(async (serverName) => {
							const found = findServer(serverName);
							return found?.connection ? await found.connection.getClient().catch(() => undefined) : undefined;
						});
					}
				})
				.catch((error: unknown) => {
					try {
						ctx.ui.notify(`MCP failed to load: ${safeLine(errorMessage(error))}`, "error");
					} catch {}
				});
		});

		const waitForDirectServers = async (ctx: ExtensionContext) => {
			if (waitedForStartup) return;
			waitedForStartup = true;
			const ready = servers.flatMap((server) =>
				isEnabled(server) && hasDirectTools(server.entry) && server.ready ? [server.ready] : [],
			);
			if (ready.length === 0) return;
			let timer: NodeJS.Timeout | undefined;
			const finished = await Promise.race([
				Promise.all(ready).then(() => true),
				new Promise<boolean>((resolve) => {
					timer = setTimeout(() => resolve(false), startupWaitMs);
				}),
			]);
			clearTimeout(timer);
			// Canonicalize active direct MCP tool order once after initial startup wait so racy
			// multi-server connection timing never permutes the initial prompt-cache tool prefix.
			const active = nycode.getActiveTools();
			const sortedDirectMcp = active.filter((name) => name.startsWith("mcp__")).sort(codeUnitCompare);
			if (sortedDirectMcp.length > 1) {
				let idx = 0;
				const normalized = active.map((name) =>
					name.startsWith("mcp__") ? (sortedDirectMcp[idx++] ?? name) : name,
				);
				if (normalized.some((name, i) => name !== active[i])) {
					nycode.setActiveTools(normalized);
				}
			}
			if (!finished) {
				ctx.ui.notify("MCP servers are still connecting; their tools become available once connected.", "info");
			}
		};

		nycode.on("before_agent_start", async (event, ctx) => {
			await waitForDirectServers(ctx);
			const { sections } = event.systemPromptOptions;
			const section = renderServersSection(servers);
			if (section) sections[MCP_SERVERS_SECTION] = section;
			else delete sections[MCP_SERVERS_SECTION];
		});

		nycode.on("tool_call", async (event, ctx) => {
			const tool = nycode.getAllTools().find((candidate) => candidate.name === event.toolName);
			if (!tool) return;
			const readyServers = servers.filter((server) => isEnabled(server) && server.ready);
			if (readyServers.length === 0) return;
			let waiting: McpServer[] = [];
			const reach = tool.reachesTools?.(event.input);
			if (reach !== undefined) {
				waiting = readyServers.filter((server) => reachesServer(reach, server.entry.name));
			} else if (RESOURCE_TOOL_NAMES.has(tool.name)) {
				waiting = readyServers;
			} else {
				const owner = toolRegistry.ownerOf(event.toolName);
				waiting = readyServers.filter((server) => server.entry.name === owner);
			}
			await controller.waitForServers(waiting, ctx.signal);
		});

		nycode.on("turn_start", async (_event, ctx) => {
			if (controller.hasPendingSignIns()) await controller.reconnectSignedIn(ctx);
		});

		nycode.on("mcp_servers_change", async (_event, ctx) => {
			const { signal } = session;
			if (signal.aborted) return;
			const registered = registeredServers();
			overridden = registered.overridden;
			const next = new Map(registered.servers.map((server) => [server.entry.name, server]));
			const removed = servers.filter(
				(server) =>
					server.entry.scope === "extension" &&
					next.get(server.entry.name)?.registeredConfig !== server.registeredConfig,
			);
			servers = servers.filter((server) => !removed.includes(server));
			for (const server of removed) toolRegistry.hideTools(server.entry.name);
			const added = registered.servers.filter((server) => !findServer(server.entry.name));
			servers.push(...added);
			emitChange();
			toolRegistry.ensureDiscoveryActive(ctx);
			await Promise.all(removed.map((server) => server.connection?.close()));
			const connecting = added.filter(isEnabled);
			if (signal.aborted || connecting.length === 0) return;
			try {
				await Promise.all(connecting.map((server) => controller.startConnection(server)));
				if (signal.aborted) {
					await Promise.all(connecting.map((server) => server.connection?.close()));
					return;
				}
			} catch (error) {
				ctx.ui.notify(`MCP failed to load: ${safeLine(errorMessage(error))}`, "error");
				return;
			}
			if (signal.aborted) return;
			controller.reportProblems(ctx, connecting);
		});

		nycode.on("session_shutdown", async () => {
			session.abort();
			pending = undefined;
			taskManager?.dispose();
			taskManager = undefined;
			sessionCtx = undefined;
			const closing = connections();
			for (const server of servers) promptRegistry.clearServer(server.entry.name, nycode);
			servers = [];
			controller.clearSignInTracking();
			toolRegistry.clearForShutdown();
			emitChange();
			await Promise.all([...backgroundActions, ...closing.map((connection) => connection.close())]);
		});
	};
}

function defaultLoadConfig(ctx: ExtensionContext, nycode?: ExtensionAPI): LoadedMcpConfig {
	const cli = cliSettings();
	const configPath = nycode?.getSettings().mcp?.configPath;
	return loadMcpConfig({
		agentDir: getAgentDir(),
		cwd: ctx.cwd,
		projectTrusted: ctx.isProjectTrusted(),
		...(configPath !== undefined ? { configPath } : {}),
		...(cli.mcp !== undefined ? { cliMcp: cli.mcp } : {}),
		cliErrors: cli.errors,
		...(cli.sources !== undefined ? { settingSources: cli.sources } : {}),
		managedMcpFile: managedMcpPath(),
		managedSettings: readManagedSettings(),
		bare: isBareMode(),
	});
}

export default createMcpExtension({ catalogCachePath: () => join(getAgentDir(), "mcp-cache.json") });
