// Per-session WebSocket debug counters and the SSE-fallback cooldown.

import { formatThrownValue } from "../../../utils/errors/diagnostics.ts";
import { CodexApiError, WEBSOCKET_MESSAGE_TOO_BIG_CLOSE_CODE, WebSocketCloseError } from "../codex-errors.ts";

const WEBSOCKET_TRANSIENT_BASE_COOLDOWN_MS = 5_000;

const WEBSOCKET_TRANSIENT_MAX_COOLDOWN_MS = 30_000;

interface WebSocketTransientCooldownState {
	consecutiveFailures: number;
	cooldownUntil: number;
}

export interface OpenAICodexWebSocketDebugStats {
	requests: number;
	connectionsCreated: number;
	connectionsReused: number;
	cachedContextRequests: number;
	storeTrueRequests: number;
	fullContextRequests: number;
	deltaRequests: number;
	lastInputItems: number;
	lastDeltaInputItems?: number;
	lastPreviousResponseId?: string;
	websocketFailures: number;
	sseFallbacks: number;
	websocketFallbackActive?: boolean;
	lastWebSocketError?: string;
}

const websocketDebugStats = new Map<string, OpenAICodexWebSocketDebugStats>();

const websocketTransientCooldowns = new Map<string, WebSocketTransientCooldownState>();

export function getOrCreateWebSocketDebugStats(sessionId: string): OpenAICodexWebSocketDebugStats {
	let stats = websocketDebugStats.get(sessionId);
	if (!stats) {
		stats = {
			requests: 0,
			connectionsCreated: 0,
			connectionsReused: 0,
			cachedContextRequests: 0,
			storeTrueRequests: 0,
			fullContextRequests: 0,
			deltaRequests: 0,
			lastInputItems: 0,
			websocketFailures: 0,
			sseFallbacks: 0,
		};
		websocketDebugStats.set(sessionId, stats);
	}
	return stats;
}

export function getOpenAICodexWebSocketDebugStats(sessionId: string): OpenAICodexWebSocketDebugStats | undefined {
	const stats = websocketDebugStats.get(sessionId);
	if (!stats) return undefined;
	return {
		...stats,
		...(stats.websocketFallbackActive !== undefined
			? { websocketFallbackActive: isWebSocketSseFallbackActive(sessionId) }
			: {}),
	};
}

export function resetOpenAICodexWebSocketDebugStats(sessionId?: string): void {
	if (sessionId) {
		websocketDebugStats.delete(sessionId);
		websocketTransientCooldowns.delete(sessionId);
		return;
	}
	websocketDebugStats.clear();
	websocketTransientCooldowns.clear();
}

function isWebSocketMessageTooLargeFailure(error: unknown): boolean {
	if (error instanceof WebSocketCloseError && error.code === WEBSOCKET_MESSAGE_TOO_BIG_CLOSE_CODE) {
		return true;
	}
	if (error instanceof CodexApiError && error.code === "WebsocketMessageTooLarge") {
		return true;
	}
	if (error instanceof Error) {
		return /WebsocketMessageTooLarge|websocket_message_too_large|message too big|frame.*too large|\b1009\b/i.test(
			error.message,
		);
	}
	return false;
}

export function isWebSocketSseFallbackActive(sessionId: string | undefined): boolean {
	if (!sessionId) return false;
	const state = websocketTransientCooldowns.get(sessionId);
	if (!state) return false;
	if (Date.now() >= state.cooldownUntil) {
		websocketTransientCooldowns.delete(sessionId);
		return false;
	}
	return true;
}

export function recordWebSocketSuccess(sessionId: string | undefined): void {
	if (!sessionId) return;
	websocketTransientCooldowns.delete(sessionId);
	const stats = websocketDebugStats.get(sessionId);
	if (stats && stats.websocketFallbackActive !== undefined) {
		stats.websocketFallbackActive = false;
	}
}

export function recordWebSocketSseFallback(sessionId: string | undefined): void {
	if (!sessionId) return;
	const stats = getOrCreateWebSocketDebugStats(sessionId);
	stats.sseFallbacks++;
	stats.websocketFallbackActive = isWebSocketSseFallbackActive(sessionId);
}

export function recordWebSocketFailure(sessionId: string | undefined, error: unknown): void {
	if (!sessionId) return;
	const stats = getOrCreateWebSocketDebugStats(sessionId);
	stats.websocketFailures++;
	stats.lastWebSocketError = formatThrownValue(error);

	// Message-too-large (1009) falls back to zstd SSE for this single request only without poisoning the session.
	if (isWebSocketMessageTooLargeFailure(error)) {
		stats.websocketFallbackActive = isWebSocketSseFallbackActive(sessionId);
		return;
	}

	const previous = websocketTransientCooldowns.get(sessionId);
	const consecutiveFailures = (previous?.consecutiveFailures ?? 0) + 1;
	const cooldownMs = Math.min(
		WEBSOCKET_TRANSIENT_MAX_COOLDOWN_MS,
		WEBSOCKET_TRANSIENT_BASE_COOLDOWN_MS * 2 ** (consecutiveFailures - 1),
	);
	websocketTransientCooldowns.set(sessionId, {
		consecutiveFailures,
		cooldownUntil: Date.now() + cooldownMs,
	});
	stats.websocketFallbackActive = true;
}
