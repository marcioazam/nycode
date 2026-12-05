// Codex error classes, their classification and the parsing of HTTP error bodies.

import { formatThrownValue } from "../../utils/errors/diagnostics.ts";
import { toHeadersInstance } from "./response/response-header-values.ts";

export const WEBSOCKET_MESSAGE_TOO_BIG_CLOSE_CODE = 1009;

const WEBSOCKET_CONNECTION_LIMIT_REACHED_CODE = "websocket_connection_limit_reached";

const PREVIOUS_RESPONSE_NOT_FOUND_CODE = "previous_response_not_found";

export class CodexApiError extends Error {
	// Optional fields stay `| undefined`: every reader treats undefined as absent (`=== code`, `typeof status`), ADR-0037.
	readonly code?: string | undefined;
	readonly status?: number | undefined;
	readonly headers?: Headers | undefined;
	readonly payload?: Record<string, unknown> | undefined;

	constructor(
		message: string,
		options?: {
			code?: string | undefined;
			status?: number | undefined;
			headers?: Headers | undefined;
			payload?: Record<string, unknown> | undefined;
			cause?: unknown;
		},
	) {
		super(message);
		this.name = "CodexApiError";
		this.code = options?.code;
		this.status = options?.status;
		this.headers = options?.headers;
		this.payload = options?.payload;
		this.cause = options?.cause;
	}
}

export class WebSocketTransportError extends Error {
	readonly status?: number | undefined;
	readonly headers?: Headers | undefined;

	constructor(
		message: string,
		options?: { status?: number | undefined; headers?: Headers | undefined; cause?: unknown },
	) {
		super(message);
		this.name = "WebSocketTransportError";
		this.status = options?.status;
		this.headers = options?.headers;
		this.cause = options?.cause;
	}
}

export class CodexProtocolError extends Error {
	readonly payload?: unknown;

	constructor(message: string, options?: { payload?: unknown; cause?: unknown }) {
		super(message);
		this.name = "CodexProtocolError";
		this.payload = options?.payload;
		this.cause = options?.cause;
	}
}

export class ProviderStreamEventCallbackError extends Error {
	constructor(cause: unknown) {
		super(formatThrownValue(cause));
		this.name = "ProviderStreamEventCallbackError";
		this.cause = cause;
	}
}

export function isCodexNonTransportError(error: unknown): boolean {
	return (
		error instanceof CodexApiError ||
		error instanceof CodexProtocolError ||
		error instanceof ProviderStreamEventCallbackError
	);
}

export function isWebSocketConnectionLimitReachedError(error: unknown): boolean {
	return error instanceof CodexApiError && error.code === WEBSOCKET_CONNECTION_LIMIT_REACHED_CODE;
}

export function isPreviousResponseNotFoundError(error: unknown): boolean {
	return error instanceof CodexApiError && error.code === PREVIOUS_RESPONSE_NOT_FOUND_CODE;
}

export function extractErrorStatus(error: unknown): number | undefined {
	if (!(error instanceof Error)) return undefined;
	// Trust boundary: error objects from WebSocket/HTTP runtimes.
	const status = "status" in error ? error.status : "statusCode" in error ? error.statusCode : undefined;
	return typeof status === "number" && Number.isFinite(status) ? status : undefined;
}

export function extractErrorHeaders(error: unknown): Headers | undefined {
	if (!(error instanceof Error)) return undefined;
	const headers = "headers" in error ? error.headers : undefined;
	return toHeadersInstance(headers);
}

export class WebSocketCloseError extends Error {
	readonly code?: number | undefined;
	readonly closeCode?: number | undefined;
	readonly reason?: string | undefined;
	readonly wasClean?: boolean | undefined;
	readonly status?: number | undefined;
	readonly headers?: Headers | undefined;

	constructor(
		message: string,
		options?: {
			code?: number | undefined;
			reason?: string | undefined;
			wasClean?: boolean | undefined;
			status?: number | undefined;
			headers?: Headers | undefined;
		},
	) {
		super(message);
		this.name = "WebSocketCloseError";
		this.code = options?.code;
		this.closeCode = options?.code;
		this.reason = options?.reason;
		this.wasClean = options?.wasClean;
		this.status = options?.status;
		this.headers = options?.headers;
	}
}

export function parseErrorResponseText(
	raw: string,
	status: number,
	statusText: string,
): { message: string; friendlyMessage?: string | undefined } {
	let message = raw || statusText || "Request failed";
	let friendlyMessage: string | undefined;

	try {
		const parsed = JSON.parse(raw) as {
			error?: { code?: string; type?: string; message?: string; plan_type?: string; resets_at?: number };
		};
		const err = parsed?.error;
		if (err) {
			const code = err.code || err.type || "";
			if (/usage_limit_reached|usage_not_included|rate_limit_exceeded/i.test(code) || status === 429) {
				const plan = err.plan_type ? ` (${err.plan_type.toLowerCase()} plan)` : "";
				const mins = err.resets_at
					? Math.max(0, Math.round((err.resets_at * 1000 - Date.now()) / 60000))
					: undefined;
				const when = mins !== undefined ? ` Try again in ~${mins} min.` : "";
				friendlyMessage = `You have hit your ChatGPT usage limit${plan}.${when}`.trim();
			}
			message = err.message || friendlyMessage || message;
		}
	} catch {
		// The body is not the JSON error envelope (plain text, HTML from a proxy): the raw text stays the message.
	}

	return { message, friendlyMessage };
}
