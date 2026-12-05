import type { PromptResponse } from "@agentclientprotocol/sdk/unstable";
import type { Context } from "@nycode/ai";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { AntigravityAcpConnection } from "../../../src/extensions/antigravity-acp/acp/protocol/connection.ts";
import { PERMISSION_RESULT_KIND, PERMISSION_TOOL_NAME } from "../../../src/extensions/antigravity-acp/constants.ts";
import { findPermissionResult } from "../../../src/extensions/antigravity-acp/runtime/bindings.ts";
import { AntigravityRuntime } from "../../../src/extensions/antigravity-acp/runtime/runtime.ts";
import { quotaFromPrompt } from "../../../src/extensions/antigravity-acp/runtime/status.ts";
import { usageFromPrompt } from "../../../src/extensions/antigravity-acp/stream/usage.ts";

describe("antigravity-acp runtime hardening", () => {
	it("omits invalid numeric reset timestamps in quotaFromPrompt instead of throwing RangeError", () => {
		const cases = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e20];
		for (const resetTimestamp of cases) {
			const response = {
				stopReason: "end_turn",
				_meta: { quota: { remaining: 5, limit: 10, resetTimestamp } },
			} as unknown as PromptResponse;
			expect(quotaFromPrompt(response)).toEqual({ remaining: 5, limit: 10 });
		}
		const validResponse = {
			stopReason: "end_turn",
			_meta: { quota: { remaining: 5, limit: 10, resetTimestamp: 1_700_000_000 } },
		} as unknown as PromptResponse;
		expect(quotaFromPrompt(validResponse)).toEqual({
			remaining: 5,
			limit: 10,
			resetAt: new Date(1_700_000_000 * 1000).toISOString(),
		});
	});

	it("denies permission results with non-string optionId in findPermissionResult", () => {
		const context: Context = {
			messages: [
				{
					role: "toolResult",
					toolCallId: "req-1",
					toolName: PERMISSION_TOOL_NAME,
					content: [{ type: "text", text: "ok" }],
					details: {
						kind: PERMISSION_RESULT_KIND,
						requestId: "req-1",
						cancelled: false,
						optionId: 123,
					},
					isError: false,
					timestamp: 1,
				},
			],
		};
		expect(findPermissionResult(context, "req-1")).toEqual({
			kind: PERMISSION_RESULT_KIND,
			requestId: "req-1",
			cancelled: true,
		});
	});

	it("aborts verifyApiKey immediately when signal is already aborted and forwards signal to initialize", async () => {
		const initialize = vi.fn(async (_signal?: AbortSignal) => ({
			protocolVersion: 1,
			authMethods: [{ id: "gemini-api-key", name: "Gemini API key" }],
		}));
		const close = vi.fn(async () => {});
		const factory = vi.fn(
			() =>
				({
					initialize,
					authenticate: vi.fn(async () => {}),
					newSession: vi.fn(async () => ({ sessionId: "s1" })),
					close,
					process: { exited: new Promise(() => {}) },
				}) as unknown as AntigravityAcpConnection,
		);
		const runtime = new AntigravityRuntime(factory);
		try {
			const aborted = new AbortController();
			aborted.abort();
			await expect(runtime.verifyApiKey("AIzaTestKey12345678", aborted.signal)).rejects.toThrow(/aborted/i);
			expect(factory).not.toHaveBeenCalled();

			const active = new AbortController();
			await runtime.verifyApiKey("AIzaTestKey12345678", active.signal);
			expect(initialize).toHaveBeenCalledWith(active.signal);
		} finally {
			await runtime.close();
		}
	});
});

describe("antigravity-acp property tests (runtime status & usage)", () => {
	it("quotaFromPrompt never throws on arbitrary numeric or string reset values", () => {
		fc.assert(
			fc.property(
				fc.oneof(fc.double({ noNaN: false }), fc.string({ maxLength: 40 }), fc.constant(undefined)),
				fc.option(fc.double({ noNaN: false }), { nil: undefined }),
				(resetTimestamp, remaining) => {
					const response = {
						stopReason: "end_turn",
						_meta: { quota: { resetTimestamp, remaining } },
					} as unknown as PromptResponse;
					const snapshot = quotaFromPrompt(response);
					if (snapshot?.remaining !== undefined) {
						expect(Number.isFinite(snapshot.remaining)).toBe(true);
						expect(snapshot.remaining).toBeGreaterThanOrEqual(0);
					}
				},
			),
		);
	});

	it("usageFromPrompt always produces non-negative totals matching component sum", () => {
		const tokenArb = fc.option(fc.integer({ min: -5, max: 1_000_000 }), { nil: undefined });
		fc.assert(
			fc.property(
				tokenArb,
				tokenArb,
				tokenArb,
				tokenArb,
				tokenArb,
				tokenArb,
				(inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens) => {
					const response = {
						stopReason: "end_turn",
						usage: {
							...(inputTokens !== undefined ? { inputTokens } : {}),
							...(outputTokens !== undefined ? { outputTokens } : {}),
							...(cachedReadTokens !== undefined ? { cachedReadTokens } : {}),
							...(cachedWriteTokens !== undefined ? { cachedWriteTokens } : {}),
							...(thoughtTokens !== undefined ? { thoughtTokens } : {}),
							...(totalTokens !== undefined ? { totalTokens } : {}),
						},
					} as unknown as PromptResponse;
					const usage = usageFromPrompt(response);
					expect(usage.input).toBeGreaterThanOrEqual(0);
					expect(usage.output).toBeGreaterThanOrEqual(0);
					expect(usage.cacheRead).toBeGreaterThanOrEqual(0);
					expect(usage.cacheWrite).toBeGreaterThanOrEqual(0);
					expect(usage.totalTokens).toBe(usage.input + usage.output + usage.cacheRead + usage.cacheWrite);
				},
			),
		);
	});
});
