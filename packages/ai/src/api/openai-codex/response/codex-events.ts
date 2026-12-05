// Mapping of Codex stream events (SSE and WebSocket) to Responses stream events.

import type { ResponseStreamEvent } from "openai/resources/responses/responses.js";
import type { AssistantMessage } from "../../../types/messages.ts";
import type { Model } from "../../../types/model-types.ts";
import type { StreamOptions } from "../../../types/request-options.ts";
import { CodexApiError, ProviderStreamEventCallbackError } from "../codex-errors.ts";
import type { CodexResponseStatus, OpenAICodexResponsesOptions } from "../codex-types.ts";
import { convertWsRateLimitEventToHeaders, notifyCodexRateLimitHeaders } from "./rate-limits.ts";
import { CODEX_TURN_STATE_HEADER, toHeadersInstance } from "./response-header-values.ts";

const CODEX_RESPONSE_STATUSES = new Set<CodexResponseStatus>([
	"completed",
	"incomplete",
	"failed",
	"cancelled",
	"queued",
	"in_progress",
]);

function extractCodexEventError(event: Record<string, unknown>): {
	code?: string | undefined;
	message?: string | undefined;
	status?: number | undefined;
	headers?: Headers | undefined;
} {
	const nested = event.error && typeof event.error === "object" ? (event.error as Record<string, unknown>) : undefined;
	const rawStatus =
		typeof event.status === "number"
			? event.status
			: typeof event.http_status_code === "number"
				? event.http_status_code
				: typeof nested?.status === "number"
					? nested.status
					: typeof nested?.http_status_code === "number"
						? nested.http_status_code
						: undefined;
	const headers = toHeadersInstance(event.headers) ?? toHeadersInstance(nested?.headers) ?? new Headers();
	const retryAfter =
		typeof event.retry_after === "number" || typeof event.retry_after === "string"
			? String(event.retry_after)
			: typeof nested?.retry_after === "number" || typeof nested?.retry_after === "string"
				? String(nested.retry_after)
				: undefined;
	const retryAfterMs =
		typeof event.retry_after_ms === "number" || typeof event.retry_after_ms === "string"
			? String(event.retry_after_ms)
			: typeof nested?.retry_after_ms === "number" || typeof nested?.retry_after_ms === "string"
				? String(nested.retry_after_ms)
				: undefined;
	if (retryAfter && !headers.has("retry-after")) headers.set("retry-after", retryAfter);
	if (retryAfterMs && !headers.has("retry-after-ms")) headers.set("retry-after-ms", retryAfterMs);
	let hasAnyHeader = false;
	headers.forEach(() => {
		hasAnyHeader = true;
	});

	return {
		code: typeof event.code === "string" ? event.code : typeof nested?.code === "string" ? nested.code : undefined,
		message:
			typeof event.message === "string"
				? event.message
				: typeof nested?.message === "string"
					? nested.message
					: undefined,
		status: rawStatus,
		headers: hasAnyHeader ? headers : undefined,
	};
}

export async function* mapCodexEvents(
	events: AsyncIterable<Record<string, unknown>>,
	output: AssistantMessage,
	model: Model<"openai-codex-responses">,
	onProviderStreamEvent: StreamOptions["onProviderStreamEvent"] | undefined,
	eventHooks?: {
		// `| undefined`: the caller forwards optional values and every reader uses `?.`.
		readonly onTurnStateHeaders?:
			| ((headers: Headers | Readonly<Record<string, unknown>> | undefined) => void)
			| undefined;
		readonly onResponse?: OpenAICodexResponsesOptions["onResponse"] | undefined;
		readonly onCodexRateLimits?: OpenAICodexResponsesOptions["onCodexRateLimits"] | undefined;
	},
): AsyncGenerator<ResponseStreamEvent> {
	for await (const event of events) {
		try {
			await onProviderStreamEvent?.(event, model);
		} catch (error) {
			// Keep callback failures out of Codex's WebSocket retry and SSE fallback path.
			throw new ProviderStreamEventCallbackError(error);
		}
		if (typeof event.turn_state === "string" && event.turn_state.trim()) {
			eventHooks?.onTurnStateHeaders?.({ [CODEX_TURN_STATE_HEADER]: event.turn_state.trim() });
		} else if (event.headers && typeof event.headers === "object") {
			eventHooks?.onTurnStateHeaders?.(event.headers as Record<string, unknown>);
		}

		const type = typeof event.type === "string" ? event.type : undefined;
		if (!type) continue;

		if (type === "codex.rate_limits") {
			const synthesized = convertWsRateLimitEventToHeaders(event);
			if (synthesized) {
				await eventHooks?.onResponse?.({ status: 200, headers: synthesized }, model);
				await notifyCodexRateLimitHeaders(synthesized, model, eventHooks?.onCodexRateLimits);
			}
		}

		if (type === "error") {
			const { code, message, status, headers } = extractCodexEventError(event);
			throw new CodexApiError(`Codex error: ${message || code || JSON.stringify(event)}`, {
				code,
				status,
				headers,
				payload: event,
			});
		}

		if (type === "response.failed") {
			const response = (
				event as {
					response?: {
						error?: { code?: string; message?: string; status?: number; retry_after?: number | string };
					};
				}
			).response;
			const code = response?.error?.code;
			const message = response?.error?.message;
			const status = typeof response?.error?.status === "number" ? response.error.status : undefined;
			let headers: Headers | undefined;
			if (response?.error?.retry_after !== undefined) {
				headers = new Headers({ "retry-after": String(response.error.retry_after) });
			}
			throw new CodexApiError(message || "Codex response failed", { code, status, headers, payload: event });
		}

		if (type === "response.done" || type === "response.completed" || type === "response.incomplete") {
			const response = (event as { response?: { status?: unknown; end_turn?: unknown } }).response;
			if (typeof response?.end_turn === "boolean") {
				output.endTurn = response.end_turn;
			}
			const normalizedResponse = response
				? { ...response, status: normalizeCodexStatus(response.status) }
				: response;
			yield { ...event, type: "response.completed", response: normalizedResponse } as ResponseStreamEvent;
			return;
		}

		yield event as unknown as ResponseStreamEvent;
	}
}

function normalizeCodexStatus(status: unknown): CodexResponseStatus | undefined {
	if (typeof status !== "string") return undefined;
	return CODEX_RESPONSE_STATUSES.has(status as CodexResponseStatus) ? (status as CodexResponseStatus) : undefined;
}
