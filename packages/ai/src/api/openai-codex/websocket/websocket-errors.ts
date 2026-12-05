// Errors built from WebSocket error and close events.

import { WEBSOCKET_MESSAGE_TOO_BIG_CLOSE_CODE, WebSocketCloseError, WebSocketTransportError } from "../codex-errors.ts";
import { toHeadersInstance } from "../response/response-header-values.ts";

const HTTP_STATUS_IN_MESSAGE_PATTERN = /(?:unexpected server response:\s*|http\s+|status(?:\s+code)?[:\s]+)(\d{3})\b/i;

function parseHttpStatusFromText(message: string | undefined): number | undefined {
	if (!message) return undefined;
	const match = message.match(HTTP_STATUS_IN_MESSAGE_PATTERN);
	if (!match) return undefined;
	const parsed = Number.parseInt(match[1] ?? "", 10);
	return parsed >= 100 && parsed <= 599 ? parsed : undefined;
}

function extractWebSocketEventMetadata(event: unknown): {
	status?: number | undefined;
	headers?: Headers | undefined;
} {
	if (!event || typeof event !== "object") return {};
	const record = event as Record<string, unknown>;
	const nestedError =
		record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : undefined;
	const responseObj =
		record.response && typeof record.response === "object"
			? (record.response as Record<string, unknown>)
			: nestedError?.response && typeof nestedError.response === "object"
				? (nestedError.response as Record<string, unknown>)
				: undefined;

	const rawStatus =
		typeof record.status === "number"
			? record.status
			: typeof record.statusCode === "number"
				? record.statusCode
				: typeof responseObj?.status === "number"
					? responseObj.status
					: typeof responseObj?.statusCode === "number"
						? responseObj.statusCode
						: typeof nestedError?.status === "number"
							? nestedError.status
							: typeof nestedError?.statusCode === "number"
								? nestedError.statusCode
								: undefined;
	const headers =
		toHeadersInstance(record.headers) ??
		toHeadersInstance(responseObj?.headers) ??
		toHeadersInstance(nestedError?.headers);
	return { status: rawStatus, headers };
}

export function extractWebSocketError(event: unknown): Error {
	const metadata = extractWebSocketEventMetadata(event);
	if (event && typeof event === "object") {
		const message = "message" in event ? (event as { message?: unknown }).message : undefined;
		if (typeof message === "string" && message.length > 0) {
			const status = metadata.status ?? parseHttpStatusFromText(message);
			if (status !== undefined || metadata.headers !== undefined) {
				return new WebSocketTransportError(message, { status, headers: metadata.headers });
			}
			return new Error(message);
		}

		const nestedError = "error" in event ? (event as { error?: unknown }).error : undefined;
		if (nestedError instanceof Error && nestedError.message.length > 0) {
			const status = metadata.status ?? parseHttpStatusFromText(nestedError.message);
			if (status !== undefined || metadata.headers !== undefined) {
				return new WebSocketTransportError(nestedError.message, {
					status,
					headers: metadata.headers,
					cause: nestedError,
				});
			}
			return nestedError;
		}
		if (nestedError && typeof nestedError === "object" && "message" in nestedError) {
			const nestedMessage = (nestedError as { message?: unknown }).message;
			if (typeof nestedMessage === "string" && nestedMessage.length > 0) {
				const status = metadata.status ?? parseHttpStatusFromText(nestedMessage);
				if (status !== undefined || metadata.headers !== undefined) {
					return new WebSocketTransportError(nestedMessage, { status, headers: metadata.headers });
				}
				return new Error(nestedMessage);
			}
		}
	}
	if (metadata.status !== undefined || metadata.headers !== undefined) {
		return new WebSocketTransportError(`WebSocket error (HTTP ${metadata.status ?? "unknown"})`, {
			status: metadata.status,
			headers: metadata.headers,
		});
	}
	return new Error("WebSocket error");
}

export function extractWebSocketCloseError(event: unknown): Error {
	const metadata = extractWebSocketEventMetadata(event);
	if (event && typeof event === "object") {
		const code = "code" in event ? (event as { code?: unknown }).code : undefined;
		const reason = "reason" in event ? (event as { reason?: unknown }).reason : undefined;
		const wasClean = "wasClean" in event ? (event as { wasClean?: unknown }).wasClean : undefined;
		const codeText = typeof code === "number" ? ` ${code}` : "";
		let reasonText = typeof reason === "string" && reason.length > 0 ? ` ${reason}` : "";
		if (!reasonText && code === WEBSOCKET_MESSAGE_TOO_BIG_CLOSE_CODE) {
			reasonText = " message too big";
		}
		const status = metadata.status ?? (typeof reason === "string" ? parseHttpStatusFromText(reason) : undefined);
		return new WebSocketCloseError(`WebSocket closed${codeText}${reasonText}`.trim(), {
			code: typeof code === "number" ? code : undefined,
			reason: typeof reason === "string" && reason.length > 0 ? reason : undefined,
			wasClean: typeof wasClean === "boolean" ? wasClean : undefined,
			status,
			headers: metadata.headers,
		});
	}
	return new Error("WebSocket closed");
}
