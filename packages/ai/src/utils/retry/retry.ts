import type { AssistantMessage } from "../../types/messages.ts";
import { operationSignal } from "../abort/abort.ts";
import { sleep } from "../abort/sleep.ts";
import { isOfflineEnvValue } from "../provider-env.ts";
import {
	buildProviderErrorPattern,
	isNonRetryableProviderErrorText,
	isWebSocketOversizeText,
	NON_RETRYABLE_FATAL_ERROR_PATTERN,
	NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN,
} from "./error-text.ts";

const RETRYABLE_PROVIDER_ERROR_PATTERN = buildProviderErrorPattern([
	// Generic provider load, HTTP status, and server-side transient failures.
	"overloaded",
	"throttling_exception",
	"rate_limit_error",
	"model_overloaded",
	"high_demand",
	'"code"\\s*:\\s*"?(?:429|500|502|503|504|529)(?![0-9])',
	"server_busy",
	"servers are currently busy",
	"currently experiencing high demand",
	"model is at capacity",
	// A request that waited too long in the provider's queue, e.g. sference's "waited 73.4s in
	// queue, reaching this model's admission ceiling of 60s; retry after the hinted delay".
	"admission ceiling",
	"rate.?limit",
	"too many requests",
	// formatBedrockError uses this prefix for ThrottlingException.
	"^throttling error:",
	// OpenAI 429 `slow_down` (Codex) and Alibaba Qwen throttle wording (#12240, #2952).
	"rate increased too quickly",
	// Status codes must not be part of a longer word or number, e.g. a request id or byte count (#11057).
	// 520, 524 and 525 are Cloudflare's: an unknown error, a timeout, and a failed TLS
	// handshake between Cloudflare and the provider's origin, usually while it restarts.
	"(?<![a-z0-9])(?:429|500|502|503|504|520|524|525)(?![a-z0-9])",
	// Also matches "The service is temporarily unavailable" (#10965).
	"service.?(?:is.?)?(?:temporarily.?)?unavailable",
	// Gateway wording such as "The provider is temporarily unavailable. Retry shortly." (#12227).
	// "temporarily" is required: a plain "provider unavailable" is often a lasting routing error.
	"provider.?(?:is.?)?temporarily.?unavailable",
	"server.?error",
	"internal.?error",

	// Wrapper/provider text for transient upstream failures, including OpenRouter
	// "Provider returned error" responses (#2264) and gateway wording such as
	// "The upstream provider returned an error" (#10842).
	"provider.?returned.?(?:an.?)?error",
	// Anthropic's internal error, which it sends as HTTP 500 before streaming and as an event
	// without a status once the stream has started, e.g. {"type":"error","error":{"type":
	// "api_error","message":"Unable to complete this request right now. Please try again."}}.
	// Gateways that copy Anthropic's format use it for their own upstream failures as well.
	'"type"\\s*:\\s*"api_error"',
	"exceeded request buffer limit while retrying upstream",
	// Gateway failure relaying the upstream response stream, sent as an OpenAI
	// Responses `response.failed` event without an error code (#10920).
	"unable to forward upstream",
	// Other gateway upstream failures relayed as `response.failed` error codes (#10920).
	"upstream.?request.?failed",
	"upstream_stream_read_error",
	"stream was interrupted",
	"http/?2 stream failed",
	// e.g. "upstream_error: upstream SSE stream failed" (#12605).
	"upstream.?sse.?stream.?failed",

	// Network, proxy, and fetch transport failures. This includes OpenAI Codex
	// raw-fetch failures such as "upstream connect", "connection refused", and
	// "reset before headers" (#733), plus OpenRouter connection drops (#3317).
	"network.?error",
	"connection.?error",
	"connection.?refused",
	"connection.?lost",
	// A gateway's mid-stream drop, e.g. "Connection closed." (#12064).
	"connection.?closed",
	"other side closed",
	"fetch failed",
	// node-fetch system errors, e.g. the Google ADC OAuth token refresh used by
	// google-vertex. The reason is often empty (#10996).
	"request to \\S+ failed, reason:",
	"getaddrinfo",
	// Bare Node socket error codes, e.g. "read ECONNRESET", "write EPIPE", or
	// "connect ETIMEDOUT 1.2.3.4:443" when a transport reports only the code (#12128).
	// The codes must not be part of a longer identifier.
	"(?<![a-z0-9_])(?:ECONNRESET|ECONNABORTED|ECONNREFUSED|ETIMEDOUT|EPIPE)(?![a-z0-9_])",
	"connection reset by peer",
	"ENOTFOUND",
	"EAI_AGAIN",
	"upstream.?connect",
	"reset before headers",
	"socket hang up",
	"socket connection was closed",
	"timed? out",
	"timeout",
	"terminated",

	// WebSocket transports can report close/error text instead of HTTP/fetch text.
	"websocket.?closed",
	"websocket.?error",
	// Codex 60-minute WebSocket lifetime limit, as code `websocket_connection_limit_reached` or as
	// text "Responses websocket connection limit reached". A retry opens a fresh connection (#12124).
	"websocket.?connection.?limit.?reached",

	// Premature stream endings from SDKs and transports. Anthropic can throw
	// "stream ended without ..." and "Anthropic stream ended before message_stop"
	// (#4433); Bedrock/Smithy can throw an HTTP/2 no-response error (#3594).
	"ended without",
	"stream ended before message_stop",
	"stream ended before a terminal response event",
	"http2 request did not get a response",
	// An OpenAI-compatible stream that ended with `finish_reason: "error"`, which OpenRouter
	// sends when its provider fails mid-stream; see `mapStopReason` in openai-completions.ts.
	"provider finish_reason: error",
	// Mistral's `finish_reason: "error"` for a transient server failure; see `mapChatStopReason`
	// in mistral-conversations.ts (#10487).
	"provider stopped with: error",
	// Gemini's transient `MALFORMED_RESPONSE` stop on native google-generative-ai and google-vertex
	// adapters (#12622).
	"provider stopped with: malformed_response",
	// OpenRouter: "Provider returned an empty response", and its wrapper for a provider that
	// gave up, e.g. "Upstream error from Relace: The model stopped before completing the response."
	"returned an empty response",
	"stopped before completing the response",
	// Codex CLI mid-stream disconnect, relayed by proxies that wrap the Codex CLI,
	// e.g. "stream disconnected before completion: stream closed before response.completed" (#11057).
	"stream disconnected before completion",
	// Magpie gateway relaying a dropped upstream Anthropic stream, e.g.
	// "Claude Code's stream from Anthropic was cut short after the reply had begun" (#11879).
	"cut short after the reply had begun",
	// Gateway mid-stream failures relayed as SSE `event: error` frames without a
	// status code, e.g. "The provider ended the response before it was complete." (#12227).
	"ended the response before it was complete",
	"connection to the provider was reset",
	"reported a failure while generating the response",
	// Node ERR_HTTP2_STREAM_CANCEL: the HTTP/2 session died before the request was
	// sent, e.g. after the Bedrock SDK's 5-minute session timeout (#10379).
	"pending stream has been canceled",

	// Provider-requested retry delay cap failures should flow through the outer
	// retry policy so callers can surface/abort the backoff (#1123).
	"retry delay",

	// Explicit retry guidance emitted mid-stream by OpenAI Responses and Bedrock
	// stream exceptions (#6019).
	"you can retry your request",
	"try your request again",
	"please retry your request",
	// recursive: "Unable to process request. Repeat the request later."
	"repeat the request later",

	// gRPC based providers (e.g. NVIDIA NIM)
	"ResourceExhausted",

	// Sign in with ChatGPT: usage or user data temporarily unavailable. Usage
	// failures can arrive mid-stream without an HTTP 503 in the message.
	"subscription_sharing_usage_unavailable",
	"subscription_sharing_user_unavailable",
]);

/**
 * Retry policy: bounded attempts with exponential backoff (`baseDelayMs * 2^(attempt-1)`).
 * `maxAgentDelayMs` caps each computed delay and defaults to 60 seconds.
 * Matches `settings.retry` (`enabled`, `maxRetries`, `baseDelayMs`, `maxAgentDelayMs`) in coding-agent; kept
 * here so the classifier and the policy-driven retry loop live together and stay reusable
 * by the SDK and other callers.
 */
export interface RetryPolicy {
	enabled: boolean;
	/** Max retry attempts (0 = no retries). The initial call never counts as a retry. */
	maxRetries: number;
	/** Base delay in ms. Per-attempt delay is `baseDelayMs * 2^(attempt-1)` before jitter. */
	baseDelayMs: number;
	/** Optional cap for agent-level retry delays in ms. Defaults to 60 seconds. */
	maxAgentDelayMs?: number;
	/**
	 * Optional wall-clock window in ms for pure network/connection drops in long-running
	 * sessions (`/goal`). Strictly disabled when `NYCODE_OFFLINE=1` or `signal?.aborted`.
	 */
	maxConnectionRetryDurationMs?: number;
}

export const DEFAULT_MAX_AGENT_RETRY_DELAY_MS = 60_000;
export const MAX_CONNECTION_RETRY_DELAY_MS = 60_000;

export const CONTENT_FILTER_GUIDANCE =
	"The previous response was blocked by the provider's content safety filter. Rephrase the response or tool arguments in neutral, technical terms without reproducing policy-triggering strings, and continue fulfilling the user's request.";

export type RetryDecision =
	| { readonly kind: "never"; readonly reason?: string }
	| { readonly kind: "server-directed"; readonly delayMs: number }
	| { readonly kind: "backoff"; readonly delayMs: number }
	| { readonly kind: "fallback-http"; readonly reason: string }
	| { readonly kind: "content-filter"; readonly guidance: string };

const CONTENT_FILTER_ERROR_PATTERN = buildProviderErrorPattern([
	"content_filter",
	"content.?management.?policy",
	"output blocked by content filtering",
	"blocked by[^\\n]*safety.?filter",
]);

const PURE_CONNECTION_ERROR_PATTERN = buildProviderErrorPattern([
	"network.?error",
	"connection.?error",
	"connection.?refused",
	"connection.?lost",
	"connection.?closed",
	"other side closed",
	"fetch failed",
	"getaddrinfo",
	"(?<![a-z0-9_])(?:ECONNRESET|ECONNABORTED|ECONNREFUSED|ETIMEDOUT|EPIPE)(?![a-z0-9_])",
	"connection reset by peer",
	"ENOTFOUND",
	"EAI_AGAIN",
	"upstream.?connect",
	"reset before headers",
	"socket hang up",
	"socket connection was closed",
	"stream was interrupted",
	"stream disconnected before completion",
	"websocket.?closed",
	"websocket.?error",
	"websocket.?connection.?limit.?reached",
]);

const SERVER_DIRECTED_HINT_PATTERN = /(?:try again in|retry after)\s+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)\b/i;

export function getContentFilterGuidance(errorMessage?: string): string | undefined {
	if (errorMessage !== undefined && !CONTENT_FILTER_ERROR_PATTERN.test(errorMessage)) {
		return undefined;
	}
	return CONTENT_FILTER_GUIDANCE;
}

export function isOfflineRetryDisabled(signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	return typeof process === "object" && process !== null && isOfflineEnvValue(process.env?.NYCODE_OFFLINE);
}

export function isPureConnectionErrorText(errorMessage: string): boolean {
	if (!errorMessage) return false;
	if (isNonRetryableProviderErrorText(errorMessage)) return false;
	return PURE_CONNECTION_ERROR_PATTERN.test(errorMessage);
}

/**
 * Classify an assistant message outcome into an explicit tagged `RetryDecision`.
 */
export function classifyAssistantRetry(
	message: AssistantMessage,
	options?: { readonly baseDelayMs?: number; readonly maxDelayMs?: number; readonly attempt?: number },
): RetryDecision {
	if (message.stopReason !== "error" || !message.errorMessage) {
		return { kind: "never", reason: "not-error" };
	}
	const text = message.errorMessage;
	if (isWebSocketOversizeText(text)) {
		return { kind: "fallback-http", reason: "WebSocket message exceeded frame size limit" };
	}
	if (CONTENT_FILTER_ERROR_PATTERN.test(text)) {
		return { kind: "content-filter", guidance: CONTENT_FILTER_GUIDANCE };
	}
	if (NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN.test(text)) {
		return { kind: "never", reason: "quota-or-limit" };
	}
	if (NON_RETRYABLE_FATAL_ERROR_PATTERN.test(text)) {
		return { kind: "never", reason: "fatal-request-or-auth" };
	}
	// Same order as isRetryableAssistantError: a structured gateway code outranks the text patterns.
	const businessVerdict = classifyProviderBusinessCode(text);
	if (businessVerdict === false) {
		return { kind: "never", reason: "non-retryable" };
	}
	if (businessVerdict === undefined && !RETRYABLE_PROVIDER_ERROR_PATTERN.test(text)) {
		return { kind: "never", reason: "non-retryable" };
	}

	const serverHintMatch = text.match(SERVER_DIRECTED_HINT_PATTERN);
	if (serverHintMatch) {
		const [, amount = "", unit = ""] = serverHintMatch;
		const hintedMs = unit.toLowerCase() === "ms" ? Number.parseFloat(amount) : Number.parseFloat(amount) * 1000;
		if (Number.isFinite(hintedMs) && hintedMs >= 0) {
			const maxDelay = options?.maxDelayMs ?? DEFAULT_MAX_AGENT_RETRY_DELAY_MS;
			return { kind: "server-directed", delayMs: maxDelay > 0 ? Math.min(hintedMs, maxDelay) : hintedMs };
		}
	}

	const delayMs = retryDelayMs(
		{
			baseDelayMs: options?.baseDelayMs ?? 1000,
			maxAgentDelayMs: options?.maxDelayMs ?? DEFAULT_MAX_AGENT_RETRY_DELAY_MS,
		},
		options?.attempt ?? 1,
	);
	return { kind: "backoff", delayMs };
}

export function retryDelayMs(policy: Pick<RetryPolicy, "baseDelayMs" | "maxAgentDelayMs">, attempt: number): number {
	const delay = policy.baseDelayMs * 2 ** Math.max(0, attempt - 1);
	const safeDelay = Number.isSafeInteger(delay) ? delay : Number.MAX_SAFE_INTEGER;
	return Math.min(safeDelay, policy.maxAgentDelayMs ?? DEFAULT_MAX_AGENT_RETRY_DELAY_MS);
}

/** Optional callbacks emitted by {@link retryAssistantCall} around each retry. */
export interface RetryCallbacks {
	/** Optional response headers lookup for `Retry-After` / `retry-after-ms` hints. */
	getRetryHeaders?: (response: AssistantMessage) => Record<string, string | undefined> | undefined;
	/** Emitted before the backoff sleep of each retry attempt (1-indexed). */
	onRetryScheduled?: (
		attempt: number,
		maxAttempts: number,
		delayMs: number,
		errorMessage: string,
	) => void | Promise<void>;
	/** Emitted after the backoff sleep, immediately before the retried call starts. */
	onRetryAttemptStart?: () => void | Promise<void>;
	/** Emitted once when the loop ends: success if a later call completed normally. */
	onRetryFinished?: (success: boolean, attempt: number, finalError?: string) => void | Promise<void>;
}

/**
 * Parse a server-requested retry delay from `retry-after-ms` / `Retry-After` headers
 * (numeric seconds or HTTP-date) or explicit `retry-after` hints in `errorMessage`.
 */
export function extractRetryAfterMs(
	errorMessage: string | undefined,
	headers?: Record<string, string | undefined>,
	now = Date.now(),
): number | undefined {
	if (headers) {
		for (const [key, rawValue] of Object.entries(headers)) {
			if (rawValue === undefined) continue;
			const trimmed = rawValue.trim();
			if (!trimmed) continue;
			const lower = key.toLowerCase();
			if (lower === "retry-after-ms") {
				const ms = Number(trimmed);
				if (Number.isFinite(ms) && ms >= 0) return Math.ceil(ms);
			} else if (lower === "retry-after") {
				if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
					return Math.ceil(Number(trimmed) * 1000);
				}
				const parsedDate = Date.parse(trimmed);
				if (!Number.isNaN(parsedDate)) {
					return Math.max(0, parsedDate - now);
				}
			}
		}
	}
	if (!errorMessage) return undefined;
	const msMatch = /\bretry-after-ms\s*[:=]\s*(\d+(?:\.\d+)?)\b/i.exec(errorMessage);
	if (msMatch) return Math.ceil(Number(msMatch[1]));
	const textMatch = /\bretry[- ]after(?:[:=]\s*|\s+(?:[:=]\s*)?)(\d+(?:\.\d+)?)(?:\s*([a-z]+))?/i.exec(errorMessage);
	if (textMatch) return Math.ceil(Number(textMatch[1]) * retryAfterUnitMs(textMatch[2] ?? ""));
	return undefined;
}

/** Milliseconds per unit word of a "retry after 5 <unit>" hint; a missing or unknown word means seconds. */
function retryAfterUnitMs(unit: string): number {
	switch (unit.toLowerCase()) {
		case "ms":
		case "millisecond":
		case "milliseconds":
			return 1;
		case "m":
		case "min":
		case "mins":
		case "minute":
		case "minutes":
			return 60_000;
		case "h":
		case "hr":
		case "hrs":
		case "hour":
		case "hours":
			return 3_600_000;
		default:
			return 1000;
	}
}

/**
 * Run a single assistant-producing call with bounded retry on transient errors.
 *
 * Behavior:
 * - A successful response is returned immediately. Aborts are terminal and never
 *   retried, but reported as unsuccessful if they happen after a retry was scheduled.
 *   Aborts during the backoff sleep are normalized to an aborted `AssistantMessage`
 *   too, so callers do not need to care when cancellation happened.
 * - A non-retryable error (per {@link isRetryableAssistantError}, including quota/
 *   billing exhaustion) is returned immediately so deterministic errors fail fast.
 * - Otherwise retries up to `maxRetries` times with exponential backoff, emitting
 *   `onRetryScheduled` before each sleep, `onRetryAttemptStart` after each sleep before
 *   the retried call starts, and `onRetryFinished` once at the end (whether the loop
 *   ends in success, exhausted retries, or an aborted backoff).
 *
 * When `policy` is undefined or disabled, the first response is returned unchanged
 * (equivalent to calling `produce()` directly).
 */
export async function retryAssistantCall(
	produce: () => Promise<AssistantMessage>,
	policy: RetryPolicy | undefined,
	signal: AbortSignal | undefined,
	callbacks?: RetryCallbacks,
): Promise<AssistantMessage> {
	const maxAttempts = policy?.enabled ? policy.maxRetries : 0;
	const connectionWindowMs =
		policy?.enabled &&
		policy.maxConnectionRetryDurationMs !== undefined &&
		policy.maxConnectionRetryDurationMs > 0 &&
		!isOfflineRetryDisabled(signal)
			? policy.maxConnectionRetryDurationMs
			: 0;
	const startedAt = Date.now();

	let attempt = 0;
	let lastRetry: { attempt: number; errorMessage: string } | undefined;
	for (;;) {
		const response = await produce();

		// Abort: terminal but not successful. Never retry an aborted message.
		if (response.stopReason === "aborted") {
			if (lastRetry) await callbacks?.onRetryFinished?.(false, lastRetry.attempt);
			return response;
		}

		// Success: non-error, non-abort responses return as-is.
		if (response.stopReason !== "error") {
			if (lastRetry) await callbacks?.onRetryFinished?.(true, lastRetry.attempt);
			return response;
		}

		const nextAttempt = attempt + 1;
		const canRetryNormal = attempt < maxAttempts && isRetryableAssistantError(response);
		const policyDelayMs = policy ? retryDelayMs(policy, nextAttempt) : 0;
		const candidateDelayMs = Math.min(policyDelayMs, MAX_CONNECTION_RETRY_DELAY_MS);
		const canRetryExtendedConnection =
			!canRetryNormal &&
			connectionWindowMs > 0 &&
			!isOfflineRetryDisabled(signal) &&
			Boolean(response.errorMessage && isPureConnectionErrorText(response.errorMessage)) &&
			Date.now() - startedAt + candidateDelayMs <= connectionWindowMs;

		// Non-retryable, or budget exhausted: return the final error message.
		if (!canRetryNormal && !canRetryExtendedConnection) {
			if (lastRetry) await callbacks?.onRetryFinished?.(false, lastRetry.attempt, response.errorMessage);
			return response;
		}

		const hintedDelayMs = extractRetryAfterMs(response.errorMessage, callbacks?.getRetryHeaders?.(response));
		const maxDelay = policy?.maxAgentDelayMs ?? DEFAULT_MAX_AGENT_RETRY_DELAY_MS;
		if (hintedDelayMs !== undefined && maxDelay > 0 && hintedDelayMs > maxDelay) {
			if (lastRetry) await callbacks?.onRetryFinished?.(false, lastRetry.attempt, response.errorMessage);
			return response;
		}

		attempt = nextAttempt;
		lastRetry = { attempt, errorMessage: response.errorMessage || "Unknown error" };
		const computedDelayMs = canRetryNormal ? policyDelayMs : candidateDelayMs;
		const delayMs =
			hintedDelayMs === undefined
				? computedDelayMs
				: maxDelay > 0
					? Math.min(maxDelay, Math.max(computedDelayMs, hintedDelayMs))
					: Math.max(computedDelayMs, hintedDelayMs);
		const effectiveMaxAttempts = canRetryNormal ? maxAttempts : Math.max(maxAttempts, attempt);
		await callbacks?.onRetryScheduled?.(attempt, effectiveMaxAttempts, delayMs, lastRetry.errorMessage);

		// Normalize aborts during retry backoff to the same AssistantMessage shape as
		// provider stream aborts, so callers do not need to care when cancellation happened.
		try {
			await sleep(delayMs, operationSignal(signal));
		} catch (error) {
			await callbacks?.onRetryFinished?.(false, attempt, lastRetry.errorMessage);
			if (signal?.aborted) {
				const { errorMessage: _errorMessage, ...rest } = response;
				return { ...rest, stopReason: "aborted" };
			}
			throw error;
		}
		await callbacks?.onRetryAttemptStart?.();
	}
}

/** A structured `code`/`error_code` field of 3-5 digits in a JSON error body. */
const BUSINESS_CODE_PATTERN = /"(?:error_)?code"\s*:\s*"?([0-9]{3,5})(?![0-9])/gi;

/**
 * Structured gateway business error codes emitted in JSON bodies by OpenAI/Anthropic-compatible
 * gateways (Z.ai/BigModel, MiniMax, Qwen, DeepSeek, corporate relays).
 *
 * - `true`: transient upstream/rate-limit/network code, safe to retry
 * - `false`: deterministic auth, quota, parameter, or unknown-model failure, fail immediately
 */
const PROVIDER_BUSINESS_CODE_RETRYABLE: Readonly<Record<string, boolean>> = {
	// Server / upstream internal error wrapped in HTTP 200/400/500 JSON payload
	"500": true,
	// Z.ai / BigModel / gateway auth & credential failures
	"1001": false,
	"1002": false,
	"1003": false,
	"1004": false,
	"1006": false,
	// Account arrears / quota / plan exhaustion
	"1113": false,
	"1308": false,
	"1309": false,
	// Invalid request parameters / unsupported field
	"1210": false,
	"1214": false,
	// Encapsulated upstream network / rate-limit / concurrency / overload
	"1234": true,
	"1302": true,
	"1303": true,
	"1305": true,
	// Model not found or offline
	"3006": false,
	"3007": false,
};

/** Whether a gateway business code in the error makes it retryable: false on any deterministic code, true on a
 * transient one, undefined when no known code appears. */
export function classifyProviderBusinessCode(errorMessage: string): boolean | undefined {
	let sawRetryable = false;
	for (const match of errorMessage.matchAll(BUSINESS_CODE_PATTERN)) {
		const code = match[1];
		if (!code) continue;
		const verdict = PROVIDER_BUSINESS_CODE_RETRYABLE[code];
		if (verdict === false) return false;
		if (verdict === true) sawRetryable = true;
	}
	return sawRetryable ? true : undefined;
}

/**
 * Classifies whether a failed assistant message looks like a transient provider
 * or transport error, so callers can decide if the last assistant turn should be
 * restarted.
 *
 * This does not implement retry policy. Callers should first handle context
 * overflow separately, then apply their own retry budget, backoff, and reporting
 * before restarting the assistant turn.
 */
export function isRetryableAssistantError(message: AssistantMessage): boolean {
	if (message.stopReason !== "error" || !message.errorMessage) return false;
	const errorMessage = message.errorMessage;
	if (NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN.test(errorMessage)) return false;
	if (NON_RETRYABLE_FATAL_ERROR_PATTERN.test(errorMessage)) return false;
	const businessVerdict = classifyProviderBusinessCode(errorMessage);
	if (businessVerdict !== undefined) return businessVerdict;
	return RETRYABLE_PROVIDER_ERROR_PATTERN.test(errorMessage);
}
