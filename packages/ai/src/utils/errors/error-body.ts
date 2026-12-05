// Shared normalization and bounded body readers for provider HTTP responses and error objects.
//
// Endpoints behind a proxy / gateway may return a non-2xx response whose body
// the provider SDK cannot fold into `error.message`. The SDK error object still
// carries the HTTP status and the raw/parsed body, but under SDK-specific field
// names. Provider catch blocks that read only `error.message` therefore drop
// the body and surface opaque messages like `"403 status code (no body)"` or
// collapse to `"Unknown: UnknownError"`.

import { ownedSlice } from "../text/text.ts";

export const MAX_PROVIDER_ERROR_BODY_CHARS = 4000;
export const MAX_ERROR_RESPONSE_BYTES = 256 * 1024;
export const MAX_CATALOG_RESPONSE_BYTES = 16 * 1024 * 1024;

export class ResponseBodyTooLargeError extends Error {
	readonly maxBytes: number;
	declare readonly status?: number;

	constructor(maxBytes: number, status?: number) {
		super(
			`Response body exceeded maximum allowed size of ${maxBytes} bytes${status !== undefined ? ` (HTTP ${status})` : ""}`,
		);
		this.name = "ResponseBodyTooLargeError";
		this.maxBytes = maxBytes;
		if (status !== undefined) this.status = status;
	}
}

// Optional fields accept an explicit `undefined`: every reader treats it as absent (ADR-0037).
export interface ReadBoundedResponseOptions {
	readonly maxBytes?: number | undefined;
	readonly signal?: AbortSignal | undefined;
	/** When true, truncates at `maxBytes` instead of throwing `ResponseBodyTooLargeError`. */
	readonly truncate?: boolean | undefined;
}

type HeaderBag = Headers | Readonly<Record<string, unknown>> | undefined;

function readHeaderValue(headers: HeaderBag, lowerName: string): string | undefined {
	if (!headers) return undefined;
	if (headers instanceof Headers) {
		const value = headers.get(lowerName);
		return value?.trim() || undefined;
	}
	for (const [key, rawValue] of Object.entries(headers)) {
		if (key.toLowerCase() !== lowerName) continue;
		if (typeof rawValue === "string" && rawValue.trim()) return rawValue.trim();
		if (Array.isArray(rawValue)) {
			const first = rawValue.find((item): item is string => typeof item === "string" && item.trim().length > 0);
			if (first) return first.trim();
		}
	}
	return undefined;
}

const HTML_DOCUMENT_PATTERN = /(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<title[\s>])/i;
const CLOUDFLARE_HTML_MARKER_PATTERN =
	/(?:cloudflare|__cf_chl|cf-ray|cf-error-details|attention required!?\s*\|\s*cloudflare|just a moment\.{3})/i;
const CLOUDFLARE_CHALLENGE_PATTERN =
	/(?:__cf_chl|just a moment\.{3}|attention required!?\s*\|\s*cloudflare|enable javascript and cookies to continue|verify you are human)/i;
// Unambiguous quantifiers: `\s*[:#]?\s*` and `[^>]*` backtrack quadratically on hostile HTML bodies.
const HTML_CF_RAY_PATTERN = /(?:ray id\s*(?:[:#]\s*)?|<strong[^<>]*>|data-ray=["'])([0-9a-f]{12,32}(?:-[A-Z]{2,6})?)/i;

export interface CloudflareErrorInput {
	readonly status?: number | undefined;
	readonly body?: string | undefined;
	readonly headers?: HeaderBag;
}

/**
 * Detect Cloudflare HTML challenge / gateway error pages (403, 429, 5xx) and return a concise
 * diagnostic containing HTTP status and `cf-ray` / `x-request-id` instead of raw HTML.
 */
export function detectCloudflareHtmlError(input: CloudflareErrorInput): string | undefined {
	const { status, body, headers } = input;
	if (status !== undefined && status !== 403 && status !== 429 && status < 500) {
		return undefined;
	}
	if (!body) return undefined;

	const contentType = readHeaderValue(headers, "content-type")?.toLowerCase() ?? "";
	const isHtml = contentType.includes("text/html") || HTML_DOCUMENT_PATTERN.test(body);
	if (!isHtml) return undefined;

	const cfRayHeader = readHeaderValue(headers, "cf-ray");
	const serverHeader = readHeaderValue(headers, "server")?.toLowerCase() ?? "";
	const isCloudflare =
		Boolean(cfRayHeader) || serverHeader.includes("cloudflare") || CLOUDFLARE_HTML_MARKER_PATTERN.test(body);
	if (!isCloudflare) return undefined;

	const cfRay = cfRayHeader ?? body.match(HTML_CF_RAY_PATTERN)?.[1];
	const requestId = readHeaderValue(headers, "x-request-id") ?? readHeaderValue(headers, "request-id");
	const kind = CLOUDFLARE_CHALLENGE_PATTERN.test(body) ? "challenge/block page" : "HTML error page";
	const details = [
		status !== undefined ? `status ${status}` : undefined,
		cfRay ? `cf-ray: ${cfRay}` : undefined,
		requestId ? `x-request-id: ${requestId}` : undefined,
	].filter((part): part is string => part !== undefined);

	return `Cloudflare ${kind}${details.length > 0 ? ` (${details.join(", ")})` : ""}`;
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
	if (chunks.length === 0) return new Uint8Array(0);
	if (chunks.length === 1) return chunks[0]!;
	const combined = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return combined;
}

/**
 * Stream a `Response` body with a strict byte ceiling so oversized error or catalog responses
 * cannot exhaust process memory before UTF-8 decoding or JSON parsing.
 */
export async function readBoundedResponseText(
	response: Response,
	options?: ReadBoundedResponseOptions,
): Promise<string> {
	const maxBytes = options?.maxBytes ?? MAX_ERROR_RESPONSE_BYTES;
	const truncate = options?.truncate ?? false;
	options?.signal?.throwIfAborted();

	const contentLengthRaw = response.headers.get("content-length");
	if (!truncate && contentLengthRaw) {
		const declaredLength = Number.parseInt(contentLengthRaw, 10);
		if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
			await response.body?.cancel().catch(() => {});
			throw new ResponseBodyTooLargeError(maxBytes, response.status);
		}
	}

	if (!response.body) {
		const fallbackText = await response.text();
		const encoded = new TextEncoder().encode(fallbackText);
		if (encoded.byteLength <= maxBytes) return fallbackText;
		if (!truncate) throw new ResponseBodyTooLargeError(maxBytes, response.status);
		const sliced = new TextDecoder("utf-8", { fatal: false }).decode(encoded.subarray(0, maxBytes));
		return `${ownedSlice(sliced, 0, sliced.length)}... [truncated after ${maxBytes} bytes]`;
	}

	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	let truncated = false;

	const onAbort = () => {
		void reader.cancel().catch(() => {});
	};
	options?.signal?.addEventListener("abort", onAbort, { once: true });

	try {
		while (true) {
			options?.signal?.throwIfAborted();
			const { done, value } = await reader.read();
			if (done) break;
			if (!value || value.byteLength === 0) continue;

			const remaining = maxBytes - totalBytes;
			if (value.byteLength > remaining) {
				if (!truncate) {
					await reader.cancel().catch(() => {});
					throw new ResponseBodyTooLargeError(maxBytes, response.status);
				}
				if (remaining > 0) {
					chunks.push(value.slice(0, remaining));
					totalBytes += remaining;
				}
				truncated = true;
				await reader.cancel().catch(() => {});
				break;
			}

			chunks.push(value);
			totalBytes += value.byteLength;
		}
		// An abort cancels the reader, which ends `read()` like the end of the body: never return that partial body.
		options?.signal?.throwIfAborted();
	} finally {
		options?.signal?.removeEventListener("abort", onAbort);
		reader.releaseLock();
	}

	const decoded = new TextDecoder("utf-8", { fatal: false }).decode(concatChunks(chunks, totalBytes));
	if (truncated) {
		return `${ownedSlice(decoded, 0, decoded.length)}... [truncated after ${maxBytes} bytes]`;
	}
	return decoded;
}

/**
 * Read and parse a JSON `Response` body capped at `maxBytes` (defaults to `16 MiB` for catalogs).
 */
export async function readBoundedResponseJson<T = unknown>(
	response: Response,
	options?: Omit<ReadBoundedResponseOptions, "truncate">,
): Promise<T> {
	const text = await readBoundedResponseText(response, {
		maxBytes: options?.maxBytes ?? MAX_CATALOG_RESPONSE_BYTES,
		signal: options?.signal,
		truncate: false,
	});
	return JSON.parse(text) as T;
}

/**
 * Read an HTTP error body capped at `256 KiB` (truncating rather than throwing on oversize),
 * collapsing Cloudflare HTML challenge/error pages into a concise diagnostic.
 */
export async function readBoundedErrorResponse(
	response: Response,
	options?: Omit<ReadBoundedResponseOptions, "truncate">,
): Promise<string> {
	const rawText = await readBoundedResponseText(response, {
		maxBytes: options?.maxBytes ?? MAX_ERROR_RESPONSE_BYTES,
		signal: options?.signal,
		truncate: true,
	}).catch(() => "");
	const cloudflareSummary = detectCloudflareHtmlError({
		status: response.status,
		body: rawText,
		headers: response.headers,
	});
	if (cloudflareSummary) {
		return cloudflareSummary;
	}
	return truncateErrorText(rawText.trim(), MAX_PROVIDER_ERROR_BODY_CHARS);
}

export interface NormalizedProviderError {
	/** HTTP status code, when one could be extracted from the SDK error object. */
	status?: number | undefined;
	/** Raw HTTP body reason, already trimmed and truncated to the cap. */
	body?: string | undefined;
	/** `error.message`, or `safeJsonStringify(error)` for a non-`Error` throw. */
	message: string;
	/** True when `message` already contains the body (no separate body to add). */
	messageCarriesBody: boolean;
}

type SdkErrorShape = Error & {
	statusCode?: unknown;
	status?: unknown;
	body?: unknown;
	error?: unknown;
	headers?: unknown;
	$metadata?: { httpStatusCode?: unknown };
	$response?: { statusCode?: unknown; body?: unknown; headers?: unknown };
};

function extractHeaders(error: SdkErrorShape): HeaderBag {
	if (error.headers instanceof Headers) return error.headers;
	if (typeof error.headers === "object" && error.headers !== null) {
		return error.headers as Record<string, unknown>;
	}
	if (error.$response?.headers instanceof Headers) return error.$response.headers;
	if (typeof error.$response?.headers === "object" && error.$response.headers !== null) {
		return error.$response.headers as Record<string, unknown>;
	}
	return undefined;
}

export function normalizeProviderError(error: unknown): NormalizedProviderError {
	if (!(error instanceof Error)) {
		return { message: safeJsonStringify(error), messageCarriesBody: false };
	}

	const sdkError = error as SdkErrorShape;
	const status = extractStatus(sdkError);
	const headers = extractHeaders(sdkError);
	const rawBody = extractBody(sdkError);
	const cloudflareFromBody = detectCloudflareHtmlError({
		status,
		body: rawBody ?? error.message,
		headers,
	});
	if (cloudflareFromBody) {
		return {
			status,
			body: cloudflareFromBody,
			message: HTML_DOCUMENT_PATTERN.test(error.message) ? cloudflareFromBody : error.message,
			messageCarriesBody: HTML_DOCUMENT_PATTERN.test(error.message),
		};
	}

	const body = rawBody;
	const messageCarriesBody = body === undefined || error.message.includes(body);
	const message = status === undefined && body === undefined ? withCauseDetail(error) : error.message;

	return {
		status,
		body,
		message,
		messageCarriesBody,
	} satisfies NormalizedProviderError;
}

const MAX_CAUSE_DEPTH = 5;

/**
 * Connection-level failures carry no status or body, and SDKs replace the
 * reason with a generic message (`openai`: `"Connection error."`). The real
 * reason sits in the `cause` chain, often two levels deep (undici's
 * `"fetch failed"` wraps `connect ECONNREFUSED ...`). Append the deepest
 * cause so callers that surface only the message keep the reason.
 */
export function withCauseDetail(error: Error): string {
	let deepest: Error | undefined;
	let current: unknown = error.cause;
	for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
		deepest = current;
		current = current.cause;
	}
	if (!deepest) return error.message;
	let detail = (deepest.message || deepest.name).trim();
	const code = (deepest as Error & { code?: unknown }).code;
	if ((typeof code === "string" || typeof code === "number") && !detail.includes(String(code))) {
		detail = detail ? `${detail} (${code})` : String(code);
	}
	if (!detail || error.message.includes(detail)) return error.message;
	return error.message ? `${error.message}: ${detail}` : detail;
}

/**
 * Probe the HTTP status, first numeric hit wins, in SDK-field order:
 * `statusCode` (Mistral) → `status` (`openai`, `@google/genai`) →
 * `$metadata.httpStatusCode` (Bedrock) → `$response.statusCode` (Bedrock).
 */
function extractStatus(error: SdkErrorShape): number | undefined {
	if (typeof error.statusCode === "number") return error.statusCode;
	if (typeof error.status === "number") return error.status;
	if (typeof error.$metadata?.httpStatusCode === "number") return error.$metadata.httpStatusCode;
	if (typeof error.$response?.statusCode === "number") return error.$response.statusCode;
	return undefined;
}

function extractBody(error: SdkErrorShape): string | undefined {
	const bodyText = pickBodyText(error);
	if (bodyText === undefined) return undefined;
	const trimmed = bodyText.trim();
	if (trimmed.length === 0) return undefined;
	return truncateErrorText(trimmed, MAX_PROVIDER_ERROR_BODY_CHARS);
}

function pickBodyText(error: SdkErrorShape): string | undefined {
	if (typeof error.body === "string") return error.body;
	if (isPlainNonEmptyObject(error.error)) return safeJsonStringify(error.error);
	const responseBody = error.$response?.body;
	if (typeof responseBody === "string") return responseBody;
	if (isReadableStreamLike(responseBody)) return undefined;
	if (isPlainNonEmptyObject(responseBody)) return safeJsonStringify(responseBody);
	return undefined;
}

function isReadableStreamLike(value: unknown): boolean {
	// Feature detection on untyped SDK response body wrapper.
	return typeof value === "object" && value !== null && "pipe" in value && typeof value.pipe === "function";
}

function isPlainNonEmptyObject(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	return Object.keys(value).length > 0;
}

export function formatProviderError(norm: NormalizedProviderError, prefix?: string): string {
	if (norm.messageCarriesBody || norm.status === undefined || norm.body === undefined) {
		return prefix !== undefined && norm.status !== undefined
			? `${prefix} (${norm.status}): ${norm.message}`
			: norm.message;
	}
	return prefix !== undefined ? `${prefix} (${norm.status}): ${norm.body}` : `${norm.status}: ${norm.body}`;
}

export function truncateErrorText(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	return `${ownedSlice(text, 0, maxChars)}... [truncated ${text.length - maxChars} chars]`;
}

export function safeJsonStringify(value: unknown): string {
	try {
		const serialized = JSON.stringify(value);
		return serialized === undefined ? String(value) : serialized;
	} catch {
		return String(value);
	}
}
