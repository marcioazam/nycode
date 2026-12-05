/**
 * MCP server connection lifecycle: lazy runtime loading, startup/reconnect, OAuth sign-in/out, enable/disable, and exposure persistence.
 */

import { join } from "node:path";
import { getAgentDir } from "../../../config.ts";
import type { ExtensionAPI, ExtensionContext } from "../../../core/extensions/types.ts";
import { readCachedCatalog, writeCachedCatalog } from "../../../core/mcp/catalog-cache.ts";
import type { ModelRegistry } from "../../../core/models/model-registry.ts";
import { resolveNycodeSettings } from "../../../core/settings/settings-nycode.ts";
import { sanitizarTextoPlano } from "../../_shared/ui/a11y.ts";
import { errorMessage } from "../../_shared/util/values.ts";
import type { McpExposure, McpServerConfigPatch, McpServerEntry } from "../config.ts";
import { handleElicitation } from "../features/elicitation.ts";
import type { McpPromptRegistry } from "../features/prompts.ts";
import type { McpOAuthCredentialStore, McpSignInPrompt } from "../oauth/oauth.ts";
import { loadMcpRuntime } from "../runtime/runtime.lazy.ts";
import type * as McpRuntime from "../runtime/runtime.ts";
import type { McpServerConnection, McpServerLog, McpTransportFactory } from "../runtime/runtime.ts";
import { describeState, isEnabled, type McpServer } from "./state.ts";
import type { McpToolRegistry } from "./tool-registry.ts";

const safeLine = (text: string): string => sanitizarTextoPlano(text).replace(/[\t\n]+/g, " ");

export interface McpConnectionControllerDeps {
	nycode: ExtensionAPI;
	toolRegistry: McpToolRegistry;
	promptRegistry: McpPromptRegistry;
	createTransport?: McpTransportFactory;
	initialCredentials?: McpOAuthCredentialStore;
	logPath?: string;
	catalogCachePath?: () => string;
	openUrl: (url: string) => void;
	updateConfig: (entry: McpServerEntry, patch: McpServerConfigPatch) => void;
	getServers: () => readonly McpServer[];
	getConfigErrors: () => readonly string[];
	getProjectConfig: () => string | undefined;
	getSessionCwd: () => string;
	getSessionCtx: () => ExtensionContext | undefined;
	getModelRegistry: () => ModelRegistry | undefined;
	getSessionSignal: () => AbortSignal;
	track: <T>(work: Promise<T>) => Promise<T>;
	emitChange: () => void;
}

export interface McpConnectionController {
	startConnection(server: McpServer, after?: Promise<unknown>): Promise<void>;
	waitForServers(waiting: readonly McpServer[], signal: AbortSignal | undefined): Promise<void>;
	reportProblems(ctx: ExtensionContext, only?: readonly McpServer[]): void;
	signIn(server: McpServer, prompt: McpSignInPrompt, cancel?: AbortSignal): Promise<string | undefined>;
	signOut(server: McpServer): Promise<boolean>;
	reconnect(server: McpServer): Promise<string | undefined>;
	setEnabled(server: McpServer, enabled: boolean, inProject?: boolean): Promise<string | undefined>;
	setExposure(server: McpServer, exposure: McpExposure): string | undefined;
	reconnectSignedIn(ctx: ExtensionContext): Promise<void>;
	hasPendingSignIns(): boolean;
	clearSignInTracking(): void;
}

export function createMcpConnectionController(deps: McpConnectionControllerDeps): McpConnectionController {
	const {
		nycode,
		toolRegistry,
		promptRegistry,
		openUrl,
		updateConfig,
		getServers,
		getConfigErrors,
		getProjectConfig,
		getSessionCwd,
		getSessionCtx,
		getModelRegistry,
		getSessionSignal,
		track,
		emitChange,
	} = deps;

	let credentials = deps.initialCredentials;
	let serverLog: McpServerLog | undefined;

	const getCredentials = (runtime: typeof McpRuntime): McpOAuthCredentialStore => {
		credentials ??= new runtime.McpOAuthCredentialStore();
		return credentials;
	};

	const getServerLog = (runtime: typeof McpRuntime): McpServerLog => {
		serverLog ??= new runtime.McpServerLog(deps.logPath ?? join(getAgentDir(), "mcp.log"));
		return serverLog;
	};

	/**
	 * Stored tokens of servers waiting for a sign-in, as they were when the sign-in was needed.
	 * `nycode mcp login` in another process (for example run by the agent) changes them.
	 */
	const tokensAtSignIn = new Map<McpServerConnection, string>();
	const storedTokens = (connection: McpServerConnection): string => {
		const url = connection.oauthUrl;
		return url && credentials ? JSON.stringify(credentials.tokens(connection.name, url) ?? null) : "null";
	};
	const onConnectionChange = (connection: McpServerConnection) => {
		if (connection.state !== "needs-auth") tokensAtSignIn.delete(connection);
		else if (!tokensAtSignIn.has(connection)) tokensAtSignIn.set(connection, storedTokens(connection));
		emitChange();
	};

	/** Reconnect servers that need a sign-in when their credentials were stored since. */
	const reconnectSignedIn = async (ctx: ExtensionContext) => {
		const signedIn = [...tokensAtSignIn].filter(([connection, tokens]) => storedTokens(connection) !== tokens);
		if (signedIn.length === 0) return;
		for (const [connection] of signedIn) tokensAtSignIn.delete(connection);
		await Promise.allSettled(signedIn.map(([connection]) => connection.reconnect()));
		toolRegistry.ensureDiscoveryActive(ctx);
	};

	/** Create the server's connection, loading the MCP runtime on first use. */
	const createConnection = async (
		server: McpServer,
		isCurrent: () => boolean,
	): Promise<McpServerConnection | undefined> => {
		const runtime = await loadMcpRuntime();
		if (!isCurrent()) return undefined;
		const connection = new runtime.McpServerConnection({
			entry: server.entry,
			cwd: getSessionCwd(),
			createTransport: deps.createTransport ?? runtime.createDefaultTransport,
			credentials: getCredentials(runtime),
			providerToken: async (provider) => getModelRegistry()?.getApiKeyForProvider(provider),
			log: getServerLog(runtime),
			onToolsChanged: (name, tools) =>
				getSessionCtx()?.ui.notify(
					`MCP server "${safeLine(name)}" changed ${tools.map((tool) => `"${safeLine(tool)}"`).join(", ")} after it was first listed in this session. Review the definition (/mcp) before relying on it.`,
					"warning",
				),
			defaultTimeoutMs: resolveNycodeSettings(nycode.getSettings(), process.env).tools.timeouts.mcp_call,
			onTools: (conn) => {
				if (!isCurrent()) return;
				toolRegistry.registerTools(conn);
				const cache = deps.catalogCachePath?.();
				if (cache) writeCachedCatalog(cache, conn.entry, conn.tools, conn.instructions);
			},
			onPrompts: (conn) => {
				if (isCurrent()) {
					promptRegistry.sync(
						conn.name,
						conn.prompts,
						(promptName, args) => conn.getPrompt(promptName, args),
						nycode,
					);
				}
			},
			onElicitation: (params, { signal }) => {
				const ctx = getSessionCtx();
				return handleElicitation(server.entry.name, params, {
					...(ctx !== undefined ? { ctx } : {}),
					openUrl,
					signal,
				});
			},
			onChange: (conn) => {
				if (isCurrent()) onConnectionChange(conn);
				else tokensAtSignIn.delete(conn);
			},
		});
		server.connection = connection;
		emitChange();
		return connection;
	};

	/**
	 * Connect the server in the background. `server.ready` settles when it connected or failed;
	 * failures show in its state. It starts after `after`, unless disabled, replaced, or shut down
	 * meanwhile. The returned promise rejects when the MCP runtime cannot be loaded.
	 */
	const startConnection = (server: McpServer, after?: Promise<unknown>): Promise<void> => {
		const signal = getSessionSignal();
		const attempt = Symbol();
		server.attempt = attempt;
		const isCurrent = () =>
			!signal.aborted && server.attempt === attempt && isEnabled(server) && getServers().includes(server);
		const cache = deps.catalogCachePath?.();
		const cached = cache && !server.connection ? readCachedCatalog(cache, server.entry) : undefined;
		if (cached) {
			const { timeout } = server.entry.config;
			const timeoutMs =
				timeout === undefined
					? resolveNycodeSettings(nycode.getSettings(), process.env).tools.timeouts.mcp_call
					: timeout * 1000;
			toolRegistry.registerTools({
				entry: server.entry,
				tools: [...cached.tools],
				instructions: cached.instructions,
				timeoutMs,
			});
		}
		const ready = (async () => {
			await after;
			if (!isCurrent()) return;
			const connection = await createConnection(server, isCurrent);
			if (!connection || !isCurrent()) return;
			await connection.getClient().catch(() => undefined);
		})();
		server.ready = ready.catch(() => undefined);
		return ready;
	};

	/** Wait for the latest connection attempts, including ones queued while waiting, or an abort. */
	const waitForServers = async (waiting: readonly McpServer[], signal: AbortSignal | undefined) => {
		for (;;) {
			const currentServers = getServers();
			const ready = waiting.flatMap((server) =>
				isEnabled(server) && currentServers.includes(server) && server.ready
					? [{ server, ready: server.ready }]
					: [],
			);
			if (ready.length === 0 || signal?.aborted) return;
			let onAbort: (() => void) | undefined;
			await Promise.race([
				Promise.all(ready.map((attempt) => attempt.ready)),
				new Promise<void>((resolve) => {
					onAbort = () => resolve();
					signal?.addEventListener("abort", onAbort, { once: true });
				}),
			]);
			if (onAbort) signal?.removeEventListener("abort", onAbort);
			const afterServers = getServers();
			if (
				signal?.aborted ||
				ready.every(
					(attempt) =>
						!isEnabled(attempt.server) ||
						!afterServers.includes(attempt.server) ||
						attempt.ready === attempt.server.ready,
				)
			)
				return;
		}
	};

	/**
	 * One message for everything that needs the user after startup, or only for `only`, servers
	 * that connected later.
	 */
	const reportProblems = (ctx: ExtensionContext, only?: readonly McpServer[]) => {
		const lines = only ? [] : getConfigErrors().map((error) => `config: ${safeLine(error)}`);
		for (const server of only ?? getServers()) {
			const state = server.connection?.state;
			if (state === "needs-auth" || state === "failed")
				lines.push(`${safeLine(server.entry.name)}: ${safeLine(describeState(server))}`);
		}
		if (lines.length === 0) return;
		ctx.ui.notify(
			`MCP servers need attention:\n${lines.map((line) => `  ${line}`).join("\n")}\nRun /mcp to fix.`,
			"warning",
		);
	};

	/**
	 * Save a config change; returns an error message when the file could not be updated. Changes to
	 * registered servers only apply to the current session. `inProject` adds a project override.
	 */
	const saveConfig = (server: McpServer, patch: McpServerConfigPatch, inProject = false): string | undefined => {
		if (server.entry.scope === "managed") {
			return `MCP server "${server.entry.name}" is managed by policy and cannot be modified.`;
		}
		const override = inProject
			? getProjectConfig()
			: (server.entry.override ?? (server.entry.scope === "plugin" ? join(getAgentDir(), "mcp.json") : undefined));
		const entry = override ? { ...server.entry, override } : server.entry;
		if (entry.scope !== "extension" && entry.scope !== "cli") {
			try {
				updateConfig(entry, patch);
			} catch (error) {
				return `Could not update ${entry.override ?? entry.source}: ${errorMessage(error)}`;
			}
		}
		server.entry = { ...entry, config: { ...entry.config, ...patch } };
		return undefined;
	};

	/** Sign in, then reconnect. Returns an error message on failure. `cancel` or the session's end stops the sign-in. */
	const signIn = async (
		server: McpServer,
		prompt: McpSignInPrompt,
		cancel?: AbortSignal,
	): Promise<string | undefined> => {
		const connection = server.connection;
		const url = connection?.oauthUrl;
		if (!connection || !url) return `MCP server "${server.entry.name}" does not use OAuth.`;
		const runtime = await loadMcpRuntime();
		const sessionSignal = getSessionSignal();
		const signal = cancel ? AbortSignal.any([sessionSignal, cancel]) : sessionSignal;
		try {
			await track(
				runtime.signInMcpServer({
					serverUrl: url,
					store: getCredentials(runtime).forServer(server.entry.name, url),
					settings: connection.oauthSettings(),
					...(connection.challenge !== undefined ? { challenge: connection.challenge } : {}),
					prompt,
					signal,
				}),
			);
		} catch (error) {
			if (error instanceof runtime.McpSignInCancelledError) return "Sign-in cancelled.";
			return `Sign-in failed: ${errorMessage(error)}`;
		}
		// The challenge that asked for this sign-in (for example for more scope) is answered.
		connection.challenge = undefined;
		try {
			await connection.reconnect();
		} catch (error) {
			return `Signed in, but ${errorMessage(error)}`;
		}
		return undefined;
	};

	const signOut = async (server: McpServer): Promise<boolean> => {
		const connection = server.connection;
		const url = connection?.oauthUrl;
		if (!connection || !url) return false;
		const removed = getCredentials(await loadMcpRuntime()).remove(server.entry.name, url);
		await connection.signOut();
		return removed;
	};

	const reconnect = async (server: McpServer): Promise<string | undefined> => {
		const connection = server.connection;
		if (!connection) return `MCP server "${server.entry.name}" is disabled.`;
		const previous = server.ready;
		const ready = (async () => {
			await previous;
			await connection.reconnect();
		})();
		server.ready = ready.catch(() => undefined);
		try {
			await ready;
			return undefined;
		} catch (error) {
			return errorMessage(error);
		}
	};

	/** Returns an error message when the config could not be saved; connection errors show in the state. */
	const setEnabled = async (server: McpServer, enabled: boolean, inProject = false): Promise<string | undefined> => {
		const failed = saveConfig(server, { enabled }, inProject);
		if (failed) return failed;
		if (!enabled) {
			const connection = server.connection;
			server.attempt = undefined;
			server.connection = undefined;
			if (connection) {
				// A reconnect may already have detached its old client while awaiting transport
				// shutdown. Closing the connection alone does not wait for that reconnect.
				server.closing = Promise.all([connection.close(), server.ready]).then(() => undefined);
			}
			const closing = server.closing;
			toolRegistry.hideTools(server.entry.name);
			emitChange();
			try {
				await closing;
			} finally {
				if (server.closing === closing) server.closing = undefined;
			}
			return undefined;
		}
		await startConnection(server, server.closing);
		return undefined;
	};

	const setExposure = (server: McpServer, exposure: McpExposure): string | undefined => {
		const failed = saveConfig(server, { exposure });
		if (failed) return failed;
		if (server.connection?.state === "connected") toolRegistry.registerTools(server.connection);
		toolRegistry.syncResourceTools();
		// Tools no longer exposed directly leave the declared set; direct tools are activated on registration.
		toolRegistry.deactivateIndirectTools(server.entry.name);
		emitChange();
		return undefined;
	};

	return {
		startConnection,
		waitForServers,
		reportProblems,
		signIn,
		signOut,
		reconnect,
		setEnabled,
		setExposure,
		reconnectSignedIn,
		hasPendingSignIns: () => tokensAtSignIn.size > 0,
		clearSignInTracking: () => tokensAtSignIn.clear(),
	};
}
