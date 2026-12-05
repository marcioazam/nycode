// Per-session WebSocket pool: acquire, release, expiry, prewarm and close.

import type { ResponseInput } from "openai/resources/responses/responses.js";
import { registerSessionResourceCleanup } from "../../../session-resources.ts";
import type { Api, Model } from "../../../types/model-types.ts";
import type { ProviderEnv } from "../../../types/request-options.ts";
import { getIdentityHeaders } from "../../../utils/identity.ts";
import { uuidv7 } from "../../../utils/ids/uuid.ts";
import { getProviderEnvValue, isOfflineEnvValue } from "../../../utils/provider-env.ts";
import { clampOpenAIPromptCacheKey } from "../../openai/openai-prompt-cache.ts";
import type { PrewarmOpenAICodexSessionOptions, RequestBody } from "../codex-types.ts";
import { buildWebSocketHeaders, computeAuthRevision, extractAccountId } from "../request/request-auth-headers.ts";
import { DEFAULT_CODEX_BASE_URL, resolveCodexWebSocketUrl } from "../request/request-urls.ts";
import { normalizeTimeoutMs } from "../request/retry-and-timeouts.ts";
import {
	closeWebSocketSilently,
	connectWebSocket,
	DEFAULT_WEBSOCKET_CONNECT_TIMEOUT_MS,
	isWebSocketReusable,
	type WebSocketLike,
} from "./websocket-connection.ts";
import { resetOpenAICodexWebSocketDebugStats } from "./websocket-debug-stats.ts";

const SESSION_WEBSOCKET_CACHE_TTL_MS = 5 * 60 * 1000;

// The server closes a socket after 60 minutes, even mid-response, and the in-flight response is lost.
// New requests open a fresh socket after 45 minutes, leaving 15 minutes for long responses.
const SESSION_WEBSOCKET_MAX_AGE_MS = 45 * 60 * 1000;

export interface CachedWebSocketContinuationState {
	lastRequestBody: RequestBody;
	lastResponseId: string;
	lastResponseItems: ResponseInput;
}

export interface CachedWebSocketConnection {
	socket: WebSocketLike;
	busy: boolean;
	createdAt: number;
	accountId: string;
	url: string;
	authRevision: string;
	// `| undefined`: both are cleared by assignment and read as absent (`if (entry.idleTimer)`), ADR-0037.
	idleTimer?: ReturnType<typeof setTimeout> | undefined;
	continuation?: CachedWebSocketContinuationState | undefined;
}

const websocketSessionCache = new Map<string, Map<string, CachedWebSocketConnection>>();

function buildWebSocketPoolKey(accountId: string, url: string, authRevision: string): string {
	return `${accountId}\0${url}\0${authRevision}`;
}

export function closeOpenAICodexWebSocketSessions(sessionId?: string): void {
	const closeEntry = (entry: CachedWebSocketConnection) => {
		if (entry.idleTimer) clearTimeout(entry.idleTimer);
		closeWebSocketSilently(entry.socket, 1000, "debug_close");
	};
	if (sessionId) {
		for (const entry of websocketSessionCache.get(sessionId)?.values() ?? []) closeEntry(entry);
		websocketSessionCache.delete(sessionId);
		// The debug counters and the fallback cooldown belong to the session too: keeping them would grow without bound.
		resetOpenAICodexWebSocketDebugStats(sessionId);
		return;
	}
	for (const poolEntries of websocketSessionCache.values()) {
		for (const entry of poolEntries.values()) closeEntry(entry);
	}
	websocketSessionCache.clear();
}

registerSessionResourceCleanup(closeOpenAICodexWebSocketSessions);

/** Removes `entry` from the pool when it is still the one stored under `poolKey`, dropping the session map when empty. */
function removePoolEntry(sessionId: string, poolKey: string, entry: CachedWebSocketConnection): void {
	const poolEntries = websocketSessionCache.get(sessionId);
	if (poolEntries?.get(poolKey) === entry) poolEntries.delete(poolKey);
	if (poolEntries?.size === 0) websocketSessionCache.delete(sessionId);
}

/** Ends one use of a pooled socket: it goes back to the idle pool when `keep` and still open, else it is closed and removed. */
function releasePooledWebSocket(
	sessionId: string,
	poolKey: string,
	entry: CachedWebSocketConnection,
	keep: boolean | undefined,
): void {
	if (!keep || !isWebSocketReusable(entry.socket)) {
		closeWebSocketSilently(entry.socket);
		if (entry.idleTimer) clearTimeout(entry.idleTimer);
		removePoolEntry(sessionId, poolKey, entry);
		return;
	}
	entry.busy = false;
	scheduleSessionWebSocketExpiry(sessionId, poolKey, entry);
}

function isWebSocketSessionExpired(entry: CachedWebSocketConnection): boolean {
	return Date.now() - entry.createdAt >= SESSION_WEBSOCKET_MAX_AGE_MS;
}

function scheduleSessionWebSocketExpiry(sessionId: string, poolKey: string, entry: CachedWebSocketConnection): void {
	if (entry.idleTimer) {
		clearTimeout(entry.idleTimer);
	}
	entry.idleTimer = setTimeout(() => {
		if (entry.busy) return;
		closeWebSocketSilently(entry.socket, 1000, "idle_timeout");
		removePoolEntry(sessionId, poolKey, entry);
	}, SESSION_WEBSOCKET_CACHE_TTL_MS);
}

function evictStaleAuthEntries(
	sessionId: string,
	poolEntries: Map<string, CachedWebSocketConnection>,
	accountId: string,
	url: string,
	authRevision: string,
): void {
	for (const [key, existing] of poolEntries.entries()) {
		if (
			existing.accountId === accountId &&
			existing.url === url &&
			existing.authRevision !== authRevision &&
			!existing.busy
		) {
			if (existing.idleTimer) clearTimeout(existing.idleTimer);
			closeWebSocketSilently(existing.socket, 1000, "auth_rotated");
			poolEntries.delete(key);
		}
	}
	if (poolEntries.size === 0) {
		websocketSessionCache.delete(sessionId);
	}
}

export async function acquireWebSocket(
	url: string,
	headers: Headers,
	sessionId: string | undefined,
	accountId: string,
	authRevision: string,
	signal?: AbortSignal,
	connectTimeoutMs?: number,
	env?: ProviderEnv,
	dispatcher?: unknown,
): Promise<{
	socket: WebSocketLike;
	handshakeHeaders?: Record<string, string> | undefined;
	entry?: CachedWebSocketConnection;
	reused: boolean;
	release: (options?: { keep?: boolean }) => void;
}> {
	if (!sessionId) {
		const connected = await connectWebSocket(url, headers, signal, connectTimeoutMs, env, dispatcher);
		return {
			socket: connected.socket,
			handshakeHeaders: connected.handshakeHeaders,
			reused: false,
			release: () => closeWebSocketSilently(connected.socket),
		};
	}

	const poolKey = buildWebSocketPoolKey(accountId, url, authRevision);
	let poolEntries = websocketSessionCache.get(sessionId);
	if (poolEntries) {
		evictStaleAuthEntries(sessionId, poolEntries, accountId, url, authRevision);
		poolEntries = websocketSessionCache.get(sessionId);
	}

	const cached = poolEntries?.get(poolKey);
	if (cached) {
		if (cached.idleTimer) {
			clearTimeout(cached.idleTimer);
			cached.idleTimer = undefined;
		}
		if (!cached.busy && isWebSocketSessionExpired(cached)) {
			closeWebSocketSilently(cached.socket, 1000, "connection_age_limit");
			poolEntries?.delete(poolKey);
			if (poolEntries?.size === 0) websocketSessionCache.delete(sessionId);
		} else if (!cached.busy && isWebSocketReusable(cached.socket)) {
			cached.busy = true;
			return {
				socket: cached.socket,
				entry: cached,
				reused: true,
				release: ({ keep } = {}) => releasePooledWebSocket(sessionId, poolKey, cached, keep),
			};
		}
		if (cached.busy) {
			const connected = await connectWebSocket(url, headers, signal, connectTimeoutMs, env, dispatcher);
			return {
				socket: connected.socket,
				handshakeHeaders: connected.handshakeHeaders,
				reused: false,
				release: () => {
					closeWebSocketSilently(connected.socket);
				},
			};
		}
		if (!isWebSocketReusable(cached.socket)) {
			closeWebSocketSilently(cached.socket);
			poolEntries?.delete(poolKey);
			if (poolEntries?.size === 0) websocketSessionCache.delete(sessionId);
		}
	}

	const connected = await connectWebSocket(url, headers, signal, connectTimeoutMs, env, dispatcher);
	const entry: CachedWebSocketConnection = {
		socket: connected.socket,
		busy: true,
		createdAt: Date.now(),
		accountId,
		url,
		authRevision,
	};
	poolEntries = websocketSessionCache.get(sessionId);
	if (!poolEntries) {
		poolEntries = new Map();
		websocketSessionCache.set(sessionId, poolEntries);
	}
	poolEntries.set(poolKey, entry);
	return {
		socket: connected.socket,
		handshakeHeaders: connected.handshakeHeaders,
		entry,
		reused: false,
		release: ({ keep } = {}) => releasePooledWebSocket(sessionId, poolKey, entry, keep),
	};
}

function isPrewarmOffline(env?: ProviderEnv, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	const offlineVal = env?.NYCODE_OFFLINE ?? getProviderEnvValue("NYCODE_OFFLINE", env);
	return isOfflineEnvValue(offlineVal);
}

/**
 * Asynchronously warm a reusable WebSocket connection in `websocketSessionCache` with `0` token
 * cost (handshake only). Strictly no-ops when `NYCODE_OFFLINE=1` or `signal` is aborted, and
 * swallows background handshake/network errors safely.
 */
export async function prewarmOpenAICodexSession(options: PrewarmOpenAICodexSessionOptions): Promise<boolean> {
	if (isPrewarmOffline(options.env, options.signal)) {
		return false;
	}
	if (!options.apiKey || !options.sessionId) {
		return false;
	}

	try {
		const accountId = extractAccountId(options.apiKey);
		const authRevision = computeAuthRevision(options.apiKey);
		const baseUrl = options.baseUrl ?? options.model?.baseUrl;
		const url = resolveCodexWebSocketUrl(baseUrl);
		const poolKey = buildWebSocketPoolKey(accountId, url, authRevision);

		const existingEntries = websocketSessionCache.get(options.sessionId);
		const existing = existingEntries?.get(poolKey);
		if (existing && !isWebSocketSessionExpired(existing) && isWebSocketReusable(existing.socket)) {
			return true;
		}

		const codexSessionId = clampOpenAIPromptCacheKey(options.sessionId) || uuidv7();
		const identityModel = {
			id: options.model?.id ?? "codex",
			provider: options.model?.provider ?? "openai-codex",
			api: (options.model?.api ?? "openai-codex-responses") as Api,
			baseUrl: baseUrl ?? DEFAULT_CODEX_BASE_URL,
		} as Model<"openai-codex-responses">;
		const identityHeaders = { originator: "nycode", ...getIdentityHeaders(identityModel, options.identity) };
		const wsHeaders = buildWebSocketHeaders(
			identityHeaders,
			options.model?.headers,
			options.headers,
			accountId,
			options.apiKey,
			codexSessionId,
		);
		const timeoutMs = normalizeTimeoutMs(options.timeoutMs) ?? DEFAULT_WEBSOCKET_CONNECT_TIMEOUT_MS;
		const connected = await connectWebSocket(
			url,
			wsHeaders,
			options.signal,
			timeoutMs,
			options.env,
			options.dispatcher,
		);
		if (options.signal?.aborted) {
			closeWebSocketSilently(connected.socket, 1000, "aborted");
			return false;
		}

		let poolEntries = websocketSessionCache.get(options.sessionId);
		if (poolEntries) {
			evictStaleAuthEntries(options.sessionId, poolEntries, accountId, url, authRevision);
			const raced = poolEntries.get(poolKey);
			if (raced && (raced.busy || (!isWebSocketSessionExpired(raced) && isWebSocketReusable(raced.socket)))) {
				closeWebSocketSilently(connected.socket, 1000, "duplicate_prewarm");
				return true;
			}
		} else {
			poolEntries = new Map();
			websocketSessionCache.set(options.sessionId, poolEntries);
		}

		const entry: CachedWebSocketConnection = {
			socket: connected.socket,
			busy: false,
			createdAt: Date.now(),
			accountId,
			url,
			authRevision,
		};
		poolEntries.set(poolKey, entry);
		scheduleSessionWebSocketExpiry(options.sessionId, poolKey, entry);
		return true;
	} catch {
		// Warm-up is best effort (see above): a failed handshake leaves the pool as it was and reports false.
		return false;
	}
}
