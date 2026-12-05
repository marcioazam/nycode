/** Classifies MCP call failures and formats stdio stderr diagnostics. */

import { sanitizeErrorText } from "@nycode/ai";
import { JSON_RPC_ERROR_CODES, McpError, McpHttpError, McpSessionExpiredError } from "@nycode/mcp";
import { sliceTail } from "../../../core/tools/truncate.ts";
import { stripAnsi } from "../../../text/ansi.ts";
import { errorMessage } from "../../_shared/util/values.ts";
import type { McpServerEntry } from "../config.ts";

export { errorMessage };

const STDERR_TAIL_CHARS = 2_000;

/** Truncate, strip ANSI/VT escapes, drop a cut leading line, and mask credentials from stdio stderr. */
export function formatSanitizedStderrTail(rawStderr: string, maxChars = STDERR_TAIL_CHARS): string | undefined {
	const cleaned = stripAnsi(rawStderr).trim();
	if (!cleaned) return undefined;
	let tail = sliceTail(cleaned, maxChars);
	if (tail.length < cleaned.length) {
		const firstNewline = tail.indexOf("\n");
		if (firstNewline !== -1 && firstNewline + 1 < tail.length) tail = tail.slice(firstNewline + 1);
	}
	return sanitizeErrorText(tail.trim(), maxChars) || undefined;
}

/**
 * True when an MCP call failed because the server session expired (`McpSessionExpiredError`,
 * JSON-RPC `-32001`, `"Session not found"`) or the idle transport dropped (`ECONNRESET`, `EPIPE`,
 * `UND_ERR_SOCKET`, `"Transport is closed"`) before executing the request, making a single
 * transparent reconnect + retry safe.
 */
export function isRecoverableMcpSessionError(error: unknown): boolean {
	if (isExpiredMcpSession(error)) return true;
	const msg = errorMessage(error);
	return /\b(?:ECONNRESET|EPIPE|ECONNREFUSED|UND_ERR_SOCKET)\b|(?:transport|connection)\s+(?:is\s+)?closed/i.test(msg);
}

/** True when the server rejected the request because it no longer knows the session, so the request never ran. */
export function isExpiredMcpSession(error: unknown): boolean {
	if (error instanceof McpSessionExpiredError) return true;
	if (!(error instanceof McpError)) return false;
	return (
		error.code === -32001 ||
		/\b(?:session\s+(?:not\s+found|expired|invalid|closed)|unknown\s+session)\b/i.test(error.message)
	);
}

/** Network failures and overloaded or restarting servers, which are worth another attempt. */
export function isTransientError(error: unknown): boolean {
	if (error instanceof McpHttpError) {
		return error.status === 408 || error.status === 429 || (error.status >= 500 && error.status !== 501);
	}
	return error instanceof TypeError;
}

/** User-facing message when an MCP server rejects unauthenticated requests. */
export function signInRequiredMessage(entry: McpServerEntry): string {
	const provider = "url" in entry.config ? entry.config.auth?.provider : undefined;
	return `MCP server "${entry.name}" requires sign-in. Run ${provider ? `/login ${provider}` : "/mcp"} to sign in.`;
}

/** Servers that do not implement optional listing methods return `methodNotFound`; map that to `empty`. */
export async function withoutMethodNotFound<T>(list: () => Promise<T>, empty: T): Promise<T> {
	try {
		return await list();
	} catch (error) {
		if (error instanceof McpError && error.code === JSON_RPC_ERROR_CODES.methodNotFound) return empty;
		throw error;
	}
}
