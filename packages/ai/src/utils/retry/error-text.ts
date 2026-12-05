// Provider error texts that no retry can fix, shared by retry.ts and provider-retry.ts. Kept out of retry.ts, which
// the package root re-exports whole, so these stay internal.

export function buildProviderErrorPattern(patterns: readonly string[]): RegExp {
	return new RegExp(patterns.join("|"), "i");
}

export const NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN = buildProviderErrorPattern([
	// OpenCode Go/free-tier limits returned as 429 JSON error types by OpenCode's
	// Zen API. These are subscription/account limits, not transient throttles.
	"GoUsageLimitError",
	"FreeUsageLimitError",

	// OpenCode Go subscription-limit text asks users to enable available-balance
	// usage after rolling/weekly/monthly limits are reached.
	"Monthly usage limit reached",
	"available balance",

	// Generic quota/budget/billing exhaustion. `insufficient_quota` is OpenAI's
	// quota/billing error code; the other strings cover common gateway wording.
	"insufficient_quota",
	"out of budget",
	"quota exceeded",
	"billing",

	// Sign in with ChatGPT: the subscription's shared usage limit, which resets
	// after hours rather than seconds.
	"subscription_sharing_usage_limit_exceeded",
	// Sign in with ChatGPT on a ChatGPT Business plan: a usage limit set by the
	// workspace admin. Only the admin can raise it.
	"subscription_sharing_workplace_individual_usage_limit_exceeded",

	// Zhipu/Z.ai (open.bigmodel.cn) error code 1308: the plan's usage limit is
	// reached, sent as HTTP 429. It resets after hours, not seconds (#11537).
	'"code"\\s*:\\s*"?1308(?![0-9])',
]);

export const NON_RETRYABLE_FATAL_ERROR_PATTERN = buildProviderErrorPattern([
	"ContextWindowExceeded",
	"context_length_exceeded",
	"context.?window.?exceeded",
	"maximum context length",
	"prompt is too long",
	"input is too long",
	"invalid_api_key",
	"authentication_error",
	"invalid_grant",
	"auth.?denial",
	"invalid_json_schema",
	"schema.?validation.?failed",
	"invalid_function_parameters",
]);

export const WEBSOCKET_MESSAGE_TOO_LARGE_PATTERN = buildProviderErrorPattern([
	"WebsocketMessageTooLarge",
	"websocket_message_too_large",
	"message.?too.?(?:big|large)",
	"frame.?too.?large",
	"payload.?too.?large",
	"close\\s*code\\s*1009\\b",
]);

/**
 * True when the text reports a WebSocket message over the frame size limit (close code 1009).
 * The "websocket ... 1009" form is checked per line: `websocket[^\n]*1009` rescans the line from every "websocket".
 */
export function isWebSocketOversizeText(text: string): boolean {
	if (WEBSOCKET_MESSAGE_TOO_LARGE_PATTERN.test(text)) return true;
	for (const line of text.split("\n")) {
		const at = line.toLowerCase().indexOf("websocket");
		if (at >= 0 && /\b1009\b/.test(line.slice(at))) return true;
	}
	return false;
}

/** Quota, billing, context-overflow, auth and schema failures: a retry cannot fix them. */
export function isNonRetryableProviderErrorText(errorMessage: string): boolean {
	return (
		NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN.test(errorMessage) ||
		NON_RETRYABLE_FATAL_ERROR_PATTERN.test(errorMessage)
	);
}
