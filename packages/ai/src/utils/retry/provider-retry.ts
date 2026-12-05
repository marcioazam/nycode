import type { ProviderResponse } from "../../types/request-options.ts";
import { operationSignal } from "../abort/abort.ts";
import { sleep } from "../abort/sleep.ts";
import { headersToRecord } from "../http/headers.ts";
import { isNonRetryableProviderErrorText, isWebSocketOversizeText } from "./error-text.ts";
import {
	CONTENT_FILTER_GUIDANCE,
	DEFAULT_MAX_AGENT_RETRY_DELAY_MS,
	getContentFilterGuidance,
	isOfflineRetryDisabled,
	isPureConnectionErrorText,
	MAX_CONNECTION_RETRY_DELAY_MS,
	type RetryDecision,
} from "./retry.ts";

export { CONTENT_FILTER_GUIDANCE, getContentFilterGuidance, type RetryDecision };

const DEFAULT_MAX_RETRY_DELAY_MS = DEFAULT_MAX_AGENT_RETRY_DELAY_MS;
const RETRY_WAIT_JITTER_RATIO = 0.2;
const RETRY_WAIT_JITTER_MAX_MS = 5_000;

export function retryWaitJitterSpreadMs(waitMs: number): number {
	if (!Number.isFinite(waitMs) || waitMs <= 0) return 0;
	return Math.min(waitMs * RETRY_WAIT_JITTER_RATIO, RETRY_WAIT_JITTER_MAX_MS);
}

export interface ProviderRetryTelemetryInfo {
	readonly attempt: number;
	readonly delayMs: number;
	readonly decision: RetryDecision;
	readonly statusCode?: number | undefined;
}

// Optional fields accept an explicit `undefined` (callers forward optional values): readers treat it as absent.
export interface ProviderRetryOptions {
	maxRetries?: number | undefined;
	maxRetryDelayMs?: number | undefined;
	/**
	 * Optional wall-clock window in ms for pure network/connection drops in long-running
	 * sessions (`/goal`). Strictly disabled when `NYCODE_OFFLINE=1` or `signal?.aborted`.
	 */
	maxConnectionRetryDurationMs?: number | undefined;
	signal?: AbortSignal | undefined;
	/** HTTP statuses that fail at once although the default policy would retry them. */
	noRetryStatuses?: readonly number[] | undefined;
	/** Reactive 1-shot hook invoked on HTTP 401; return `true` when credentials were recovered. */
	onUnauthorized?: ((signal?: AbortSignal) => Promise<boolean>) | undefined;
	/** Optional 1-shot transport switch invoked when `RetryDecision` is `fallback-http`. */
	onFallbackHttp?: ((reason: string) => void | Promise<void>) | undefined;
	/** Optional observer invoked before each scheduled retry sleep. */
	onRetry?: ((info: ProviderRetryTelemetryInfo) => void) | undefined;
	/**
	 * Called for each attempt that failed with an HTTP status, before the retry decision. SDKs reject non-2xx
	 * responses, so this is the only place their status and headers reach the caller's `onResponse`.
	 */
	onErrorResponse?: (response: ProviderResponse) => void | Promise<void>;
}

export interface ProviderError extends Error {
	status: number | undefined;
	headers: Headers | undefined;
}

function isProviderError(error: unknown): error is ProviderError {
	// Trust boundary: SDK/transport error objects have unverified runtime properties.
	if (!(error instanceof Error) || !("status" in error) || !("headers" in error)) return false;
	return (
		(error.status === undefined || typeof error.status === "number") &&
		(error.headers === undefined || error.headers instanceof Headers)
	);
}

function isWebSocketMessageTooLargeError(error: unknown): string | undefined {
	if (!(error instanceof Error)) return undefined;
	// Trust boundary: WebSocket close/error metadata from runtime socket implementations.
	const closeCode = "closeCode" in error ? error.closeCode : undefined;
	const code = "code" in error ? error.code : undefined;
	if (closeCode === 1009 || code === 1009 || code === "WebsocketMessageTooLarge") {
		return error.message || "WebSocket message exceeded frame size limit (1009)";
	}
	return isWebSocketOversizeText(error.message) ? error.message : undefined;
}

function validateServerRetryDelayMs(
	delayMs: number,
	maxRetryDelayMs: number | undefined,
	providerError: ProviderError,
): number {
	const maxDelayMs = maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
	if (maxDelayMs > 0 && delayMs > maxDelayMs) {
		throw new Error(
			`Server requested ${Math.ceil(delayMs / 1000)}s retry delay (max: ${Math.ceil(maxDelayMs / 1000)}s). ${providerError.message}`,
			{ cause: providerError },
		);
	}
	return Math.max(0, delayMs);
}

/** The wait for a server-directed delay: positive jitter so clients told the same delay do not retry in lockstep. */
function jitteredServerDelayMs(delayMs: number, maxRetryDelayMs: number | undefined): number {
	const maxDelayMs = maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
	const jittered = delayMs + Math.random() * retryWaitJitterSpreadMs(delayMs);
	return maxDelayMs > 0 ? Math.min(jittered, maxDelayMs) : jittered;
}

function computeBackoffDelayMs(retryIndex: number, capSeconds: number = 8): number {
	const exponentialDelay = Math.min(0.5 * 2 ** Math.max(0, retryIndex), capSeconds) * 1000;
	return exponentialDelay * (1 - Math.random() * 0.25);
}

function readServerRetryDelayMs(error: ProviderError, maxRetryDelayMs: number | undefined): number | undefined {
	const retryAfterMs = error.headers?.get("retry-after-ms");
	if (retryAfterMs) {
		const value = Number.parseFloat(retryAfterMs);
		if (Number.isFinite(value) && value >= 0) {
			return validateServerRetryDelayMs(value, maxRetryDelayMs, error);
		}
	}

	const retryAfter = error.headers?.get("retry-after");
	if (retryAfter) {
		const seconds = Number.parseFloat(retryAfter);
		const delayMs = Number.isNaN(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1000;
		// A negative number is malformed; a past HTTP date means "now" and is clamped to 0 by the validator.
		if (Number.isFinite(delayMs) && (delayMs >= 0 || Number.isNaN(seconds))) {
			return validateServerRetryDelayMs(delayMs, maxRetryDelayMs, error);
		}
	}

	return undefined;
}

export interface ClassifyProviderErrorOptions {
	readonly retryIndex?: number | undefined;
	readonly maxRetryDelayMs?: number | undefined;
	readonly noRetryStatuses?: readonly number[] | undefined;
	readonly extendedConnectionBackoff?: boolean | undefined;
}

/**
 * Classify a thrown provider/transport error into an explicit tagged `RetryDecision`.
 */
export function classifyProviderError(error: unknown, options?: ClassifyProviderErrorOptions): RetryDecision {
	const wsOversizeReason = isWebSocketMessageTooLargeError(error);
	if (wsOversizeReason !== undefined) {
		return { kind: "fallback-http", reason: wsOversizeReason };
	}

	if (error instanceof Error) {
		const contentFilterGuidance = getContentFilterGuidance(error.message);
		if (contentFilterGuidance !== undefined) {
			return { kind: "content-filter", guidance: contentFilterGuidance };
		}
	}

	if (!isProviderError(error)) {
		if (error instanceof Error && isPureConnectionErrorText(error.message)) {
			const capSeconds = options?.extendedConnectionBackoff ? MAX_CONNECTION_RETRY_DELAY_MS / 1000 : 8;
			return { kind: "backoff", delayMs: computeBackoffDelayMs(options?.retryIndex ?? 0, capSeconds) };
		}
		return { kind: "never", reason: "unrecognized-error" };
	}

	const shouldRetry = error.headers?.get("x-should-retry");
	if (shouldRetry === "false") {
		return { kind: "never", reason: "x-should-retry-false" };
	}
	if (error.status !== undefined && options?.noRetryStatuses?.includes(error.status)) {
		return { kind: "never", reason: `no-retry-status-${error.status}` };
	}
	if (shouldRetry !== "true" && isNonRetryableProviderErrorText(error.message)) {
		return { kind: "never", reason: "fatal-provider-error" };
	}

	const retryableStatus =
		shouldRetry === "true" ||
		error.status === undefined ||
		error.status === 408 ||
		error.status === 409 ||
		error.status === 429 ||
		error.status >= 500;
	if (!retryableStatus) {
		return { kind: "never", reason: error.status !== undefined ? `http-${error.status}` : "non-retryable" };
	}

	const serverDelayMs = readServerRetryDelayMs(error, options?.maxRetryDelayMs);
	if (serverDelayMs !== undefined) {
		return { kind: "server-directed", delayMs: serverDelayMs };
	}

	const capSeconds = options?.extendedConnectionBackoff ? MAX_CONNECTION_RETRY_DELAY_MS / 1000 : 8;
	return { kind: "backoff", delayMs: computeBackoffDelayMs(options?.retryIndex ?? 0, capSeconds) };
}

function createAbortError(): Error {
	const error = new Error("Request aborted");
	error.name = "AbortError";
	return error;
}

/** A backoff sleep that rejects with an `AbortError` (not the signal's reason) when the signal aborts. */
async function abortableSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
	try {
		await sleep(ms, operationSignal(signal));
	} catch {
		throw createAbortError();
	}
}

function isConnectionDropError(error: unknown): boolean {
	if (isProviderError(error)) {
		return error.status === undefined;
	}
	return error instanceof Error && isPureConnectionErrorText(error.message);
}

/**
 * Reproduce the retry behavior used by the OpenAI and Anthropic SDKs while making
 * their backoff sleep interruptible and enforcing structured `RetryDecision` semantics.
 */
export async function retryProviderRequest<T>(
	request: () => Promise<T>,
	options: ProviderRetryOptions = {},
): Promise<T> {
	const maxRetries = options.maxRetries ?? 0;
	let retriesRemaining = maxRetries;
	let retryIndex = 0;
	let attemptedUnauthorizedRecovery = false;
	let attemptedFallbackHttp = false;
	const startedAt = Date.now();
	const connectionWindowMs =
		options.maxConnectionRetryDurationMs !== undefined &&
		options.maxConnectionRetryDurationMs > 0 &&
		!isOfflineRetryDisabled(options.signal)
			? options.maxConnectionRetryDurationMs
			: 0;

	for (;;) {
		try {
			// Each retry is a fresh SDK request, so X-Stainless-Retry-Count remains zero.
			return await request();
		} catch (error) {
			if (options.signal?.aborted) throw createAbortError();
			if (isProviderError(error) && error.status !== undefined) {
				const headers = error.headers ? headersToRecord(error.headers) : {};
				await options.onErrorResponse?.({ status: error.status, headers });
			}

			if (
				!attemptedUnauthorizedRecovery &&
				options.onUnauthorized &&
				isProviderError(error) &&
				error.status === 401
			) {
				attemptedUnauthorizedRecovery = true;
				const recovered = await options.onUnauthorized(options.signal);
				if (options.signal?.aborted) throw createAbortError();
				if (recovered) {
					continue;
				}
				throw error;
			}

			const canExtendConnectionRetry =
				retriesRemaining <= 0 &&
				connectionWindowMs > 0 &&
				!isOfflineRetryDisabled(options.signal) &&
				isConnectionDropError(error);

			const decision = classifyProviderError(error, {
				retryIndex,
				maxRetryDelayMs: options.maxRetryDelayMs,
				noRetryStatuses: options.noRetryStatuses,
				extendedConnectionBackoff: canExtendConnectionRetry,
			});

			switch (decision.kind) {
				case "fallback-http": {
					if (!attemptedFallbackHttp && options.onFallbackHttp) {
						attemptedFallbackHttp = true;
						await options.onFallbackHttp(decision.reason);
						options.onRetry?.({
							attempt: retryIndex + 1,
							delayMs: 0,
							decision,
							statusCode: isProviderError(error) ? error.status : undefined,
						});
						continue;
					}
					throw error;
				}
				case "never":
				case "content-filter":
					throw error;
				case "server-directed":
				case "backoff": {
					if (retriesRemaining <= 0) {
						if (!canExtendConnectionRetry) {
							throw error;
						}
						const cappedDelayMs = Math.min(decision.delayMs, MAX_CONNECTION_RETRY_DELAY_MS);
						if (Date.now() - startedAt + cappedDelayMs > connectionWindowMs) {
							throw error;
						}
						retryIndex += 1;
						options.onRetry?.({
							attempt: retryIndex,
							delayMs: cappedDelayMs,
							decision:
								decision.kind === "backoff"
									? { kind: "backoff", delayMs: cappedDelayMs }
									: { kind: "server-directed", delayMs: cappedDelayMs },
							statusCode: isProviderError(error) ? error.status : undefined,
						});
						await abortableSleep(cappedDelayMs, options.signal);
						continue;
					}

					// Keep exact compatibility with existing callers that pass non-ProviderError objects.
					if (!isProviderError(error) && connectionWindowMs <= 0) {
						throw error;
					}

					retriesRemaining -= 1;
					retryIndex += 1;
					const waitMs =
						decision.kind === "server-directed"
							? jitteredServerDelayMs(decision.delayMs, options.maxRetryDelayMs)
							: decision.delayMs;
					options.onRetry?.({
						attempt: retryIndex,
						delayMs: waitMs,
						decision,
						statusCode: isProviderError(error) ? error.status : undefined,
					});
					await abortableSleep(waitMs, options.signal);
					break;
				}
			}
		}
	}
}
