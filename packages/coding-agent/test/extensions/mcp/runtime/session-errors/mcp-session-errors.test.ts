import { McpError, McpHttpError, McpSessionExpiredError } from "@nycode/mcp";
import { describe, expect, it } from "vitest";
import {
	errorMessage,
	isExpiredMcpSession,
	isRecoverableMcpSessionError,
	isTransientError,
} from "../../../../../src/extensions/mcp/runtime/session-errors.ts";

describe("MCP call failure classification", () => {
	it("errorMessage reads an Error's message and stringifies anything else", () => {
		expect(errorMessage(new Error("boom"))).toBe("boom");
		expect(errorMessage("plain")).toBe("plain");
		expect(errorMessage(42)).toBe("42");
	});

	describe("isExpiredMcpSession: the server no longer knows the session, so the request never ran", () => {
		it("accepts the typed expiry error, JSON-RPC -32001 and the session wordings", () => {
			expect(isExpiredMcpSession(new McpSessionExpiredError())).toBe(true);
			expect(isExpiredMcpSession(new McpError(-32001, "whatever"))).toBe(true);
			for (const message of [
				"Session not found",
				"session expired",
				"Session invalid",
				"session closed",
				"Unknown session",
			]) {
				expect(isExpiredMcpSession(new McpError(-32000, message))).toBe(true);
			}
		});

		it("rejects other JSON-RPC errors, and session wording on a non-MCP error", () => {
			expect(isExpiredMcpSession(new McpError(-32601, "Method not found"))).toBe(false);
			expect(isExpiredMcpSession(new McpError(-32602, "Invalid params"))).toBe(false);
			expect(isExpiredMcpSession(new Error("Session not found"))).toBe(false);
			expect(isExpiredMcpSession("Session not found")).toBe(false);
			expect(isExpiredMcpSession(undefined)).toBe(false);
		});
	});

	describe("isRecoverableMcpSessionError: a reconnect and one retry is safe", () => {
		it("accepts an expired session and the dropped-transport wordings", () => {
			expect(isRecoverableMcpSessionError(new McpSessionExpiredError())).toBe(true);
			for (const message of [
				"read ECONNRESET",
				"write EPIPE",
				"connect ECONNREFUSED 127.0.0.1:1",
				"UND_ERR_SOCKET: other side closed",
				"Transport is closed",
				"connection closed",
				"Transport closed",
			]) {
				expect(isRecoverableMcpSessionError(new Error(message))).toBe(true);
			}
			expect(isRecoverableMcpSessionError("ECONNRESET")).toBe(true);
		});

		it("rejects failures the server may already have acted on or that a reconnect cannot fix", () => {
			for (const message of ["tool exploded", "ECONNRESETX", "timed out", "Invalid params"]) {
				expect(isRecoverableMcpSessionError(new Error(message))).toBe(false);
			}
			expect(isRecoverableMcpSessionError(new McpError(-32602, "Invalid params"))).toBe(false);
			expect(isRecoverableMcpSessionError(undefined)).toBe(false);
		});
	});

	describe("isTransientError: worth another attempt", () => {
		it("accepts 408, 429 and 5xx other than 501, and network TypeErrors", () => {
			for (const status of [408, 429, 500, 502, 503, 504, 599]) {
				expect(isTransientError(new McpHttpError(status, "x"))).toBe(true);
			}
			expect(isTransientError(new TypeError("fetch failed"))).toBe(true);
		});

		it("rejects 501, other 4xx, non-HTTP errors and non-errors", () => {
			for (const status of [400, 401, 403, 404, 407, 501]) {
				expect(isTransientError(new McpHttpError(status, "x"))).toBe(false);
			}
			expect(isTransientError(new Error("fetch failed"))).toBe(false);
			expect(isTransientError(new McpError(-32603, "internal"))).toBe(false);
			expect(isTransientError("500")).toBe(false);
		});
	});
});
