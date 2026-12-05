/**
 * The part of the MCP integration that talks to servers: connections, transports, and OAuth
 * sign-in. It pulls in the MCP client, so index.ts loads it through runtime.lazy.ts only when a
 * server is configured.
 */

import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
	type AuthProvider,
	type CallToolResult,
	type ElicitationHandler,
	type GetPromptResult,
	type ListResourcesResult,
	type ListResourceTemplatesResult,
	McpAuthRequiredError,
	McpClient,
	McpConnectionClosedError,
	McpError,
	McpHttpError,
	type McpProtocolMode,
	type McpRequestOptions,
	type Tool as McpTool,
	type McpTransport,
	type Prompt,
	type ReadResourceResult,
	type Resource,
	type ResourceTemplate,
	STATELESS_PROTOCOL_VERSION,
	StdioTransport,
	StreamableHttpTransport,
} from "@nycode/mcp";
import {
	type McpAuthProvider,
	McpOAuthAuthorizationRequiredError,
	type McpOAuthSettings,
	type OAuthChallenge,
} from "@nycode/mcp/oauth";
import { VERSION } from "../../../config.ts";
import { resolveConfigValueOrThrow, resolveHeadersOrThrow } from "../../../core/auth/resolve-config-value.ts";
import { mcpEnvFilterEnabled, sanitizeCliChildEnv } from "../../../core/exec/child-env.ts";
import { TOOL_TIMEOUTS_MS } from "../../../core/tools/timeouts.ts";
import type { McpServerEntry } from "../config.ts";
import type { McpServerLog } from "../log.ts";
import { createMcpAuthProvider, type McpOAuthCredentialStore } from "../oauth/oauth.ts";
import type { McpResourceServer } from "../resources.ts";
import type { McpCallToolOptions, McpToolCaller } from "../tools.ts";
import { collectMcpSecrets, redactMcpText } from "./redact.ts";
import {
	errorMessage,
	formatSanitizedStderrTail,
	isExpiredMcpSession,
	isRecoverableMcpSessionError,
	isTransientError,
	signInRequiredMessage,
	withoutMethodNotFound,
} from "./session-errors.ts";
import { RESTART_CONNECT_TIMEOUT_MS, shouldRestartStateless, watchToolChanges } from "./stateless.ts";
import { canonicalizeMcpTools, mcpToolsFingerprint } from "./tool-canonical.ts";
import { McpToolPins, reportChangedTools } from "./tool-pins.ts";

export { McpSignInCancelledError } from "@nycode/mcp/oauth";
export { McpServerLog } from "../log.ts";
export { McpOAuthCredentialStore, signInMcpServer } from "../oauth/oauth.ts";
export { collectMcpSecrets, redactMcpText } from "./redact.ts";
export { formatSanitizedStderrTail, isRecoverableMcpSessionError } from "./session-errors.ts";
export { canonicalizeMcpTools, mcpToolsFingerprint } from "./tool-canonical.ts";

const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;

function resolveStartupTimeoutMs(requestTimeoutMs: number, overrideMs?: number): number {
	if (overrideMs !== undefined && overrideMs > 0) return overrideMs;
	const envRaw = process.env.NYCODE_MCP_STARTUP_TIMEOUT_MS;
	if (envRaw) {
		const parsed = Number.parseInt(envRaw, 10);
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
	}
	return Math.min(requestTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS);
}

/** How long a reconnected server has to answer the ping that precedes the retry of a dropped tool call. */
const PING_TIMEOUT_MS = 5_000;
/** Delays between attempts to connect to an HTTP server that failed with a transient error. */
const CONNECT_RETRY_DELAYS_MS = [250, 1_000];
/** Disconnect an unused server after discovery (tools/instructions stay cached; first use reconnects; used servers stay up). */
const UNUSED_CLOSE_MS = 30_000;
/** Coalesce window for bursts of `notifications/tools/list_changed` per client. */
const DEFAULT_TOOLS_REFRESH_COALESCE_MS = 250;

interface ToolRefreshState {
	requestedRevision: number;
	completedRevision: number;
	appliedRevision: number;
	running: Promise<void> | undefined;
	timer: ReturnType<typeof setTimeout> | undefined;
	burstCount: number;
	lastFinishedAt: number;
	closed: boolean;
}

/** `disconnected`: the connection dropped (e.g. stdio exited); the next call reconnects. */
type ServerState = "connecting" | "connected" | "disconnected" | "needs-auth" | "failed" | "closed";

export type McpTransportFactory = (
	entry: McpServerEntry,
	cwd: string,
	authProvider: AuthProvider | undefined,
) => McpTransport;

/** HTTP servers authenticate with OAuth unless the config supplies an `Authorization` header or `auth`. */
function usesOAuth(entry: McpServerEntry): boolean {
	const { config } = entry;
	if (!("url" in config) || config.auth) return false;
	return !Object.keys(config.headers ?? {}).some((header) => header.toLowerCase() === "authorization");
}

/** `~` and `~/…` (also `~\…` on Windows) name the home directory, like in a shell. */
function expandHome(value: string): string {
	if (value === "~") return homedir();
	if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) {
		return join(homedir(), value.slice(2));
	}
	return value;
}

export function createDefaultTransport(
	entry: McpServerEntry,
	cwd: string,
	authProvider: AuthProvider | undefined,
): McpTransport {
	const { config, name } = entry;
	if ("url" in config) {
		const resolvedHeaders = resolveHeadersOrThrow(config.headers, `MCP server "${name}"`);
		const clientSecret =
			config.oauth?.clientSecret === undefined
				? undefined
				: resolveConfigValueOrThrow(config.oauth.clientSecret, `MCP server "${name}" oauth.clientSecret`);
		const secrets = collectMcpSecrets([...Object.values(resolvedHeaders ?? {}), clientSecret]);
		return new StreamableHttpTransport({
			url: config.url,
			...(resolvedHeaders !== undefined ? { headers: resolvedHeaders } : {}),
			...(authProvider !== undefined ? { authProvider } : {}),
			sanitizeError: (text) => redactMcpText(text, secrets),
			...(config.allowCrossOriginRedirects !== undefined
				? { allowCrossOriginRedirects: config.allowCrossOriginRedirects }
				: {}),
		});
	}
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(config.env ?? {})) {
		env[key] = resolveConfigValueOrThrow(value, `MCP server "${name}" env "${key}"`);
	}
	// NYCODE_MCP_ENV_FILTER=1 (audit finding 20): the server gets the sanitized environment plus its declared `env`.
	const filtered = mcpEnvFilterEnabled();
	return new StdioTransport({
		command: expandHome(config.command),
		...(config.args !== undefined ? { args: config.args.map(expandHome) } : {}),
		cwd: resolve(cwd, expandHome(config.cwd ?? ".")),
		env: filtered ? { ...sanitizeCliChildEnv(process.env), ...env } : env,
		...(filtered ? { inheritEnv: false } : {}),
		stderr: "pipe",
	});
}

function listTemplates(client: McpClient, options: McpRequestOptions = {}): Promise<ResourceTemplate[]> {
	return withoutMethodNotFound(() => client.listResourceTemplates(options), []);
}

/** One configured server. Reconnects lazily when a call finds the connection gone. */
export class McpServerConnection implements McpToolCaller, McpResourceServer {
	readonly entry: McpServerEntry;
	state: ServerState = "connecting";
	error: string | undefined;
	tools: McpTool[] = [];
	prompts: Prompt[] = [];
	/**
	 * Whether the server offers resources, which the resource tools list and read on demand. They are
	 * not listed at connect: listing every resource can take long (a large drive, say).
	 */
	hasResources = false;
	/** Server instructions from `initialize`, describing its tools as a group. */
	instructions: string | undefined;
	/** Last OAuth challenge from the server; sign-in uses its resource metadata URL and scope. */
	challenge: OAuthChallenge | undefined;
	private client: McpClient | undefined;
	private opening: Promise<McpClient> | undefined;
	/** Aborted by `close()`; cancels a connect in progress, including the wait between retries. */
	private readonly shutdown = new AbortController();
	/** Stderr of the last stdio server that failed to connect. */
	private stderrTail: string | undefined;
	private readonly cwd: string;
	private readonly createTransport: McpTransportFactory;
	private readonly authProvider: McpAuthProvider | undefined;
	private readonly onTools: (connection: McpServerConnection) => void;
	private readonly onPrompts: ((connection: McpServerConnection) => void) | undefined;
	private readonly onElicitation: ElicitationHandler | undefined;
	private readonly onChange: ((connection: McpServerConnection) => void) | undefined;
	private readonly log: McpServerLog | undefined;
	private readonly toolPins: McpToolPins;
	/** Whether a call or resource request reached this server; see UNUSED_CLOSE_MS. */
	private used = false;
	private unusedTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly unusedCloseMs: number;
	/** Resolved secrets (headers, env, OAuth clientSecret, active token) redacted from errors. */
	private activeSecrets: string[] = [];
	private readonly startupTimeoutMs: number | undefined;
	private readonly toolsRefreshCoalesceMs: number;
	private readonly defaultTimeoutMs: number;

	constructor(options: {
		entry: McpServerEntry;
		cwd: string;
		createTransport: McpTransportFactory;
		credentials: McpOAuthCredentialStore;
		/** The current token of a Nycode provider, for servers with `auth.provider`. */
		providerToken?: (provider: string) => Promise<string | undefined>;
		onTools: (connection: McpServerConnection) => void;
		/** Called when the server's prompt list is discovered or updated. */
		onPrompts?: (connection: McpServerConnection) => void;
		/** Handles server-initiated `elicitation/create` requests. */
		onElicitation?: ElicitationHandler;
		/** Called when `state`, `error`, or `tools` change. */
		onChange?: (connection: McpServerConnection) => void;
		/** Receives the server's log messages (`notifications/message`). */
		log?: McpServerLog;
		/** Tools whose definition changed or that appeared after the first listing, once per tool (audit Q-06). */
		onToolsChanged?: (server: string, names: readonly string[]) => void;
		/** Request timeout for a server without its own `timeout` (`tools.timeouts.mcp_call`). */
		defaultTimeoutMs?: number;
		/** Overrides UNUSED_CLOSE_MS (tests). */
		unusedCloseMs?: number;
		/** Overrides initial startup discovery timeout in milliseconds (tests). */
		startupTimeoutMs?: number;
		/** Coalesce window in milliseconds for `notifications/tools/list_changed` bursts. Default: 250. */
		toolsRefreshCoalesceMs?: number;
	}) {
		this.unusedCloseMs = options.unusedCloseMs ?? UNUSED_CLOSE_MS;
		this.startupTimeoutMs = options.startupTimeoutMs;
		this.toolsRefreshCoalesceMs = options.toolsRefreshCoalesceMs ?? DEFAULT_TOOLS_REFRESH_COALESCE_MS;
		this.defaultTimeoutMs = options.defaultTimeoutMs ?? TOOL_TIMEOUTS_MS.mcp_call.defaultMs;
		this.entry = options.entry;
		this.toolPins = new McpToolPins((names) =>
			reportChangedTools(options.entry.name, names, options.log, options.onToolsChanged),
		);
		this.cwd = options.cwd;
		this.createTransport = options.createTransport;
		this.onTools = options.onTools;
		this.onPrompts = options.onPrompts;
		this.onElicitation = options.onElicitation;
		this.onChange = options.onChange;
		this.log = options.log;
		const url = this.oauthUrl;
		const provider = "url" in this.entry.config ? this.entry.config.auth?.provider : undefined;
		const baseProvider = url
			? createMcpAuthProvider({
					serverUrl: url,
					store: options.credentials.forServer(this.entry.name, url),
					settings: () => this.oauthSettings(),
					onChallenge: (challenge) => {
						this.challenge = challenge;
					},
				})
			: provider
				? // Read on every request, so the provider's refreshes apply; MCP stores no copy.
					{ token: async () => options.providerToken?.(provider), settled: async () => {} }
				: undefined;
		this.authProvider = baseProvider
			? {
					...baseProvider,
					token: async () => {
						const tok = await baseProvider.token();
						if (tok) this.recordSecrets([tok]);
						return tok;
					},
				}
			: undefined;
		this.refreshConfiguredSecrets();
	}

	private recordSecrets(extra: Iterable<string | undefined>): void {
		this.activeSecrets = collectMcpSecrets([...this.activeSecrets, ...extra]);
	}

	private refreshConfiguredSecrets(): void {
		const raw: Array<string | undefined> = [];
		const { config, name } = this.entry;
		if ("url" in config) {
			try {
				const headers = resolveHeadersOrThrow(config.headers, `MCP server "${name}"`);
				if (headers) raw.push(...Object.values(headers));
			} catch {
				// Config resolution errors are surfaced during connect().
			}
			if (config.oauth?.clientSecret !== undefined) {
				try {
					raw.push(
						resolveConfigValueOrThrow(config.oauth.clientSecret, `MCP server "${name}" oauth.clientSecret`),
					);
				} catch {
					// Config resolution errors are surfaced during connect()/signIn().
				}
			}
		} else {
			for (const [key, val] of Object.entries(config.env ?? {})) {
				try {
					raw.push(resolveConfigValueOrThrow(val, `MCP server "${name}" env "${key}"`));
				} catch {
					// Config resolution errors are surfaced during connect().
				}
			}
		}
		this.activeSecrets = collectMcpSecrets([...this.activeSecrets, ...raw]);
	}

	redactErrorText(text: string): string {
		return redactMcpText(text, this.activeSecrets);
	}

	get name(): string {
		return this.entry.name;
	}

	private get closed(): boolean {
		return this.shutdown.signal.aborted;
	}

	get timeoutMs(): number {
		const { timeout } = this.entry.config;
		return timeout === undefined ? this.defaultTimeoutMs : timeout * 1000;
	}

	/** Server URL when the server authenticates with OAuth. */
	get oauthUrl(): string | undefined {
		return usesOAuth(this.entry) && "url" in this.entry.config ? this.entry.config.url : undefined;
	}

	oauthSettings(): McpOAuthSettings {
		const oauth = "url" in this.entry.config ? this.entry.config.oauth : undefined;
		if (!oauth) return {};
		const secret =
			oauth.clientSecret === undefined
				? undefined
				: resolveConfigValueOrThrow(oauth.clientSecret, `MCP server "${this.entry.name}" oauth.clientSecret`);
		return {
			...(oauth.clientId !== undefined ? { clientId: oauth.clientId } : {}),
			...(secret !== undefined ? { clientSecret: secret } : {}),
			...(oauth.callbackPort !== undefined ? { callbackPort: oauth.callbackPort } : {}),
			...(oauth.callbackUrl !== undefined ? { callbackUrl: oauth.callbackUrl } : {}),
			...(oauth.scope !== undefined ? { scope: oauth.scope } : {}),
			...(oauth.clientName !== undefined ? { clientName: oauth.clientName } : {}),
			...(oauth.clientRegistration !== undefined ? { clientRegistration: oauth.clientRegistration } : {}),
			...(oauth.authServerMetadataUrl ? { authServerMetadataUrl: new URL(oauth.authServerMetadataUrl) } : {}),
		};
	}

	getClient(): Promise<McpClient> {
		if (this.closed) return Promise.reject(new Error(`MCP server "${this.entry.name}" is shut down`));
		if (this.client?.connectionState === "connected") return Promise.resolve(this.client);
		this.opening ??= this.open().finally(() => {
			this.opening = undefined;
		});
		return this.opening;
	}

	callTool(name: string, args: Record<string, unknown>, options: McpCallToolOptions = {}): Promise<CallToolResult> {
		return this.withClient(
			(client) => client.callTool(name, args, options),
			() => {
				if (options.retryOnTransportDrop !== undefined) return options.retryOnTransportDrop;
				const offered = this.tools.find((tool) => tool.name === name);
				return Boolean(offered?.annotations?.readOnlyHint || offered?.annotations?.idempotentHint);
			},
			true,
		);
	}

	getPrompt(name: string, args?: Record<string, string>, options: McpRequestOptions = {}): Promise<GetPromptResult> {
		return this.withClient((client) => client.getPrompt(name, args, options), true);
	}

	readResource(uri: string, options: McpRequestOptions): Promise<ReadResourceResult> {
		return this.withClient((client) => client.readResource(uri, options), true);
	}

	resourcesPage(cursor: string | undefined, options: McpRequestOptions): Promise<ListResourcesResult> {
		return this.withClient((client) => client.listResourcesPage(cursor, options), true);
	}

	resourceTemplatesPage(cursor: string | undefined, options: McpRequestOptions): Promise<ListResourceTemplatesResult> {
		return this.withClient(
			(client) =>
				withoutMethodNotFound(() => client.listResourceTemplatesPage(cursor, options), { resourceTemplates: [] }),
			true,
		);
	}

	allResources(options: McpRequestOptions): Promise<Resource[]> {
		return this.withClient((client) => client.listResources(options), true);
	}

	allResourceTemplates(options: McpRequestOptions): Promise<ResourceTemplate[]> {
		return this.withClient((client) => listTemplates(client, options), true);
	}

	/**
	 * Run a request, reconnecting when needed. `readOnly` requests are retried once after a transient
	 * HTTP error; tool calls are not, since they may have run.
	 */
	private async withClient<T>(
		run: (client: McpClient) => Promise<T>,
		readOnly: boolean | (() => boolean) = false,
		pingBeforeRetry = false,
	): Promise<T> {
		this.used = true;
		clearTimeout(this.unusedTimer);
		// Set when a retry follows a transport drop of a call that is safe to repeat: the fresh connection must answer
		// a ping first. Never retry a call the server may have run: only `allowRetry` calls (read-only, idempotent or
		// opted in) are retried at all, and only after a transport failure, never after a JSON-RPC error result.
		let dropped: unknown;
		for (let attempt = 1; ; attempt++) {
			// A failed reconnect keeps its own error and state (`needs-auth`, `failed`): only the ping can mark down.
			const client = await this.getClient();
			if (dropped !== undefined) {
				try {
					await client.ping({ timeoutMs: PING_TIMEOUT_MS });
				} catch (pingError) {
					// A JSON-RPC error reply (e.g. method not found) means the server answered: it is alive.
					if (!(pingError instanceof McpError)) {
						await this.markDown(dropped);
						if (dropped instanceof Error) dropped.message = this.redactErrorText(dropped.message);
						throw dropped;
					}
				}
			}
			const allowRetry = typeof readOnly === "function" ? readOnly() : readOnly;
			try {
				return await run(client);
			} catch (error) {
				if (allowRetry && attempt === 1 && error instanceof McpHttpError && isTransientError(error)) {
					await sleep(CONNECT_RETRY_DELAYS_MS[0] ?? 250, undefined, { signal: this.shutdown.signal }).catch(
						() => undefined,
					);
					if (this.closed) throw error;
					continue;
				}
				if (
					allowRetry &&
					attempt === 1 &&
					(error instanceof McpConnectionClosedError || error instanceof TypeError)
				) {
					if (this.client === client) this.client = undefined;
					if (pingBeforeRetry) dropped = error;
					continue;
				}
				if (attempt === 1 && (allowRetry ? isRecoverableMcpSessionError(error) : isExpiredMcpSession(error))) {
					// The server no longer knows the session (restart, deploy) or the idle transport dropped
					// before answering, so retry once on a fresh connection. A dropped transport may have run a
					// mutable tool call, so only read-only requests retry it. The old client is detached but not
					// closed: closing would fail its other in-flight calls, which instead retry the same way.
					if (this.client === client) this.client = undefined;
					if (pingBeforeRetry && allowRetry && !isExpiredMcpSession(error)) dropped = error;
					continue;
				}
				if (!this.needsSignIn(error)) {
					if (error instanceof Error) {
						error.message = this.redactErrorText(error.message);
					}
					throw error;
				}
				await this.dropClient(client);
				this.markNeedsAuth();
				throw new Error(signInRequiredMessage(this.entry));
			}
		}
	}

	/** The server did not answer the ping after a drop: close the new connection and show why in the status. */
	private async markDown(error: unknown): Promise<void> {
		if (this.client) await this.dropClient(this.client);
		if (this.closed) return;
		this.state = "disconnected";
		this.error = this.redactErrorText(errorMessage(error));
		this.changed();
	}

	/** Connect again with fresh credentials, for example after signing in. */
	async reconnect(): Promise<void> {
		await this.opening?.catch(() => undefined);
		if (this.client) await this.dropClient(this.client);
		await this.getClient();
	}

	/** Disconnect after the stored credentials were removed. */
	async signOut(): Promise<void> {
		await this.opening?.catch(() => undefined);
		if (this.client) await this.dropClient(this.client);
		if (!this.closed) this.markNeedsAuth();
	}

	/** OAuth servers that still reject the request after a refresh need the user to sign in again. */
	private needsSignIn(error: unknown): boolean {
		return (
			error instanceof McpOAuthAuthorizationRequiredError ||
			(this.authProvider !== undefined && error instanceof McpAuthRequiredError)
		);
	}

	private markNeedsAuth(): void {
		this.state = "needs-auth";
		this.error = undefined;
		this.changed();
	}

	private changed(): void {
		this.onChange?.(this);
	}

	private async dropClient(client: McpClient): Promise<void> {
		if (this.client === client) this.client = undefined;
		await client.close().catch(() => undefined);
	}

	private async open(): Promise<McpClient> {
		this.state = "connecting";
		this.changed();
		const retries = "url" in this.entry.config ? CONNECT_RETRY_DELAYS_MS : [];
		let protocol: McpProtocolMode = this.entry.config.protocol ?? "auto";
		/** Set once a stdio server was started again with the stateless revision; reported if that fails too. */
		let rejected: Error | undefined;
		for (let attempt = 0; ; ) {
			this.stderrTail = undefined;
			try {
				return await this.connectOnce(protocol, rejected ? RESTART_CONNECT_TIMEOUT_MS : undefined);
			} catch (error) {
				if (shouldRestartStateless(this.entry, error, rejected !== undefined) && !this.closed) {
					rejected = error;
					protocol = STATELESS_PROTOCOL_VERSION;
					continue;
				}
				const reported = rejected ?? error;
				const delay = retries[attempt++];
				if (this.closed || delay === undefined || !isTransientError(error)) {
					throw this.connectFailed(reported);
				}
				await sleep(delay, undefined, { signal: this.shutdown.signal }).catch(() => undefined);
				if (this.closed) throw this.connectFailed(reported);
			}
		}
	}

	private async connectOnce(protocol: McpProtocolMode, connectTimeoutMs?: number): Promise<McpClient> {
		const log = this.log;
		const client = new McpClient({
			name: "nycode",
			version: VERSION,
			protocol,
			requestTimeoutMs: this.timeoutMs,
			...(connectTimeoutMs === undefined ? {} : { connectTimeoutMs: Math.min(connectTimeoutMs, this.timeoutMs) }),
			roots: [{ uri: pathToFileURL(this.cwd).href, name: basename(this.cwd) }],
			...(this.onElicitation ? { onElicitation: this.onElicitation } : {}),
			// Servers on the stateless revision send log messages only for requests that ask for them.
			...(log ? { logLevel: "info" as const } : {}),
		});
		if (log)
			client.onNotification("notifications/message", (params) =>
				log.write(this.entry.name, params, (text) => this.redactErrorText(text)),
			);
		// Closing the client fails its pending initialize or discovery requests and closes the transport.
		// Memoized: a second `client.close()` returns before the first finished closing the transport.
		const refreshState: ToolRefreshState = {
			requestedRevision: 0,
			completedRevision: 0,
			appliedRevision: 0,
			running: undefined,
			timer: undefined,
			burstCount: 0,
			lastFinishedAt: 0,
			closed: false,
		};
		const stopRefresh = () => {
			refreshState.closed = true;
			clearTimeout(refreshState.timer);
			refreshState.timer = undefined;
		};
		let closing: Promise<void> | undefined;
		const closeClient = () => {
			stopRefresh();
			closing ??= client.close().catch(() => undefined);
			return closing;
		};
		this.shutdown.signal.addEventListener("abort", closeClient, { once: true });
		let transport: McpTransport | undefined;
		let startupTimer: ReturnType<typeof setTimeout> | undefined;
		try {
			const createdTransport = this.createTransport(this.entry, this.cwd, this.authProvider);
			transport = createdTransport;
			let finishInitialList = () => {};
			const runHandshake = async () => {
				await client.connect(createdTransport);
				refreshState.running = new Promise<void>((resolve) => {
					finishInitialList = resolve;
				});
				client.onNotification("notifications/tools/list_changed", () => {
					this.scheduleToolsRefresh(client, refreshState);
				});
				client.onNotification("notifications/prompts/list_changed", () => {
					void this.refreshPrompts(client);
				});
				const stdio = transport instanceof StdioTransport ? transport : undefined;
				client.onClose(() => {
					stopRefresh();
					this.handleClientClose(client, stdio);
				});
				// Servers without the tools capability (prompts or resources only) do not answer tools/list.
				return client.serverCapabilities?.tools ? canonicalizeMcpTools(await client.listTools()) : [];
			};
			const tools = !this.used
				? await Promise.race([
						runHandshake(),
						new Promise<never>((_, reject) => {
							const budgetMs = resolveStartupTimeoutMs(this.timeoutMs, this.startupTimeoutMs);
							startupTimer = setTimeout(() => {
								void closeClient();
								reject(new Error(`MCP startup timed out after ${budgetMs}ms`));
							}, budgetMs);
							startupTimer.unref?.();
						}),
					])
				: await runHandshake();
			const prompts =
				client.serverCapabilities?.prompts && this.onPrompts
					? await withoutMethodNotFound(() => client.listPrompts(), []).catch(() => [])
					: [];
			if (this.closed) throw new Error("shut down while connecting");
			if (client.connectionState !== "connected") throw new Error("connection closed during setup");
			this.client = client;
			this.tools = tools;
			this.toolPins.check(tools);
			this.prompts = prompts;
			this.hasResources = client.serverCapabilities?.resources !== undefined;
			this.instructions = client.instructions?.trim() || undefined;
			this.state = "connected";
			this.error = undefined;
			this.onTools(this);
			if (prompts.length > 0) this.onPrompts?.(this);
			this.changed();
			refreshState.running = undefined;
			finishInitialList();
			if (refreshState.completedRevision < refreshState.requestedRevision) {
				this.startToolsRefresh(client, refreshState);
			}
			if (client.protocolVersion === STATELESS_PROTOCOL_VERSION && client.serverCapabilities?.tools?.listChanged) {
				const current = () => this.client === client && !this.closed && client.connectionState === "connected";
				const refresh = () => this.scheduleToolsRefresh(client, refreshState);
				void watchToolChanges(client, current, refresh, this.shutdown.signal);
			}
			if (!this.used) this.closeWhenUnused(client);
			return client;
		} catch (error) {
			await closeClient();
			if (transport instanceof StdioTransport) {
				const tail = formatSanitizedStderrTail(transport.stderr);
				this.stderrTail = tail === undefined ? undefined : this.redactErrorText(tail);
			}
			throw error;
		} finally {
			if (startupTimer !== undefined) clearTimeout(startupTimer);
			this.shutdown.signal.removeEventListener("abort", closeClient);
		}
	}

	private closeWhenUnused(client: McpClient): void {
		clearTimeout(this.unusedTimer);
		this.unusedTimer = setTimeout(() => {
			this.unusedTimer = undefined;
			if (!this.used && this.client === client) void this.dropClient(client);
		}, this.unusedCloseMs);
		this.unusedTimer.unref?.();
	}

	private connectFailed(error: unknown): Error {
		this.refreshConfiguredSecrets();
		if (this.needsSignIn(error) && !this.closed) {
			this.markNeedsAuth();
			return new Error(signInRequiredMessage(this.entry));
		}
		this.state = this.closed ? "closed" : "failed";
		const rawError = this.stderrTail ? `${errorMessage(error)}\n${this.stderrTail}` : errorMessage(error);
		this.error = this.redactErrorText(rawError);
		this.changed();
		return new Error(`MCP server "${this.entry.name}" failed to connect: ${this.error}`);
	}

	/** The transport dropped. The next call reconnects; until then the status shows why. */
	private handleClientClose(client: McpClient, stdio: StdioTransport | undefined): void {
		if (this.client !== client || this.closed) return;
		this.client = undefined;
		this.state = "disconnected";
		const stderrTail = stdio ? formatSanitizedStderrTail(stdio.stderr) : undefined;
		const stderr = stderrTail === undefined ? undefined : this.redactErrorText(stderrTail);
		this.error = stderr ? `Connection closed\n${stderr}` : "Connection closed";
		this.changed();
	}

	private scheduleToolsRefresh(client: McpClient, state: ToolRefreshState): void {
		if (state.closed || this.closed) return;
		state.requestedRevision++;
		if (state.running || state.timer) return;
		if (Date.now() - state.lastFinishedAt >= this.toolsRefreshCoalesceMs) state.burstCount = 0;
		if (state.burstCount >= 2 && this.toolsRefreshCoalesceMs > 0) {
			this.armToolsRefreshTimer(client, state);
			return;
		}
		this.startToolsRefresh(client, state);
	}

	private armToolsRefreshTimer(client: McpClient, state: ToolRefreshState): void {
		if (state.timer || state.closed || this.closed) return;
		state.timer = setTimeout(() => {
			state.timer = undefined;
			state.burstCount = 0;
			if (state.closed || this.closed || this.client !== client) return;
			if (state.completedRevision < state.requestedRevision && !state.running) this.startToolsRefresh(client, state);
		}, this.toolsRefreshCoalesceMs);
		state.timer.unref?.();
	}

	private startToolsRefresh(client: McpClient, state: ToolRefreshState): void {
		if (state.closed || this.closed) return;
		const targetRevision = state.requestedRevision;
		state.running = this.refreshTools(client, state, targetRevision).finally(() => {
			state.running = undefined;
			state.completedRevision = Math.max(state.completedRevision, targetRevision);
			state.lastFinishedAt = Date.now();
			state.burstCount++;
			if (state.closed || this.closed || this.client !== client) return;
			if (state.completedRevision >= state.requestedRevision) return;
			if (this.toolsRefreshCoalesceMs > 0) this.armToolsRefreshTimer(client, state);
			else this.startToolsRefresh(client, state);
		});
	}

	private async refreshTools(client: McpClient, state: ToolRefreshState, revision: number): Promise<void> {
		try {
			const tools = canonicalizeMcpTools(await client.listTools());
			if (state.closed || this.client !== client || this.closed || revision < state.appliedRevision) return;
			state.appliedRevision = revision;
			if (mcpToolsFingerprint(tools) === mcpToolsFingerprint(this.tools)) return;
			this.tools = tools;
			this.toolPins.check(tools);
			this.onTools(this);
		} catch (error) {
			if (state.closed || this.client !== client || this.closed) return;
			this.error = `Failed to refresh tools: ${this.redactErrorText(errorMessage(error))}`;
		}
		this.changed();
	}

	private async refreshPrompts(client: McpClient): Promise<void> {
		try {
			const prompts = await withoutMethodNotFound(() => client.listPrompts(), []);
			if (this.client !== client || this.closed) return;
			this.prompts = prompts;
			this.onPrompts?.(this);
		} catch (error) {
			if (this.client !== client || this.closed) return;
			this.error = `Failed to refresh prompts: ${this.redactErrorText(errorMessage(error))}`;
		}
		this.changed();
	}

	/** Resolves once no transport of this server is open, including one that was still connecting. */
	async close(): Promise<void> {
		clearTimeout(this.unusedTimer);
		this.shutdown.abort();
		this.state = "closed";
		this.changed();
		const client = this.client;
		this.client = undefined;
		await Promise.all([client?.close().catch(() => undefined), this.opening?.catch(() => undefined)]);
		// A refresh the server already answered may have rotated the refresh token; exiting before the
		// new tokens are saved would lose the grant.
		await this.authProvider?.settled();
	}
}
