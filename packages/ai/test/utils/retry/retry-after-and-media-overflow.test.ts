import { describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "../../../src/providers/faux.ts";
import { isContextOverflow, isMediaPayloadRejected } from "../../../src/utils/errors/overflow.ts";
import { extractRetryAfterMs, isRetryableAssistantError, retryAssistantCall } from "../../../src/utils/retry/retry.ts";

describe("media payload rejections vs context overflow", () => {
	it("excludes explicit image/media size and count errors from context overflow", () => {
		const imgSizeErr = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "400 Bad Request: image exceeds 5 MB maximum",
		});
		const tooManyImgErr = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "413 Request Entity Too Large: too many images in request (max 100)",
		});
		const textOverflowErr = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "413 status code (no body)",
		});

		expect(isMediaPayloadRejected(imgSizeErr)).toBe(true);
		expect(isContextOverflow(imgSizeErr)).toBe(false);

		expect(isMediaPayloadRejected(tooManyImgErr)).toBe(true);
		expect(isContextOverflow(tooManyImgErr)).toBe(false);

		expect(isMediaPayloadRejected(textOverflowErr)).toBe(false);
		expect(isContextOverflow(textOverflowErr)).toBe(true);
	});
});

describe("in-band SSE throttle codes and Retry-After handling", () => {
	it.each([
		'{"type":"error","error":{"type":"throttling_exception","message":"Too many tokens"}}',
		'{"error":{"code":"rate_limit_error","message":"Rate limited"}}',
		'{"error":{"type":"model_overloaded","message":"Try later"}}',
		'{"error":{"code":529,"message":"Overloaded"}}',
	])("classifies in-band SSE throttle error as retryable: %s", (errorMessage) => {
		expect(isRetryableAssistantError(fauxAssistantMessage("", { stopReason: "error", errorMessage }))).toBe(true);
	});

	it("still treats terminal quota exhaustion as non-retryable", () => {
		const quotaErr = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}',
		});
		expect(isRetryableAssistantError(quotaErr)).toBe(false);
	});

	it("parses Retry-After and retry-after-ms from headers and error messages", () => {
		expect(extractRetryAfterMs(undefined, { "retry-after-ms": "1250" })).toBe(1250);
		expect(extractRetryAfterMs(undefined, { "Retry-After": "3" })).toBe(3000);
		expect(
			extractRetryAfterMs(
				undefined,
				{ "Retry-After": "Wed, 21 Oct 2026 07:28:05 GMT" },
				Date.parse("Wed, 21 Oct 2026 07:28:00 GMT"),
			),
		).toBe(5000);
		expect(extractRetryAfterMs("429 Too Many Requests: retry-after: 2.5s")).toBe(2500);
		expect(extractRetryAfterMs("429 error (retry-after-ms=750)")).toBe(750);
		expect(extractRetryAfterMs("retry-after : 3")).toBe(3000);
		expect(extractRetryAfterMs("retry-after = 4 sec")).toBe(4000);
		expect(extractRetryAfterMs("retry after 5 seconds")).toBe(5000);
		expect(extractRetryAfterMs("retry-after:1")).toBe(1000);
		expect(extractRetryAfterMs("retry-after1")).toBeUndefined();
	});

	it("handles pathological whitespace after retry-after in linear time", () => {
		const started = performance.now();
		expect(extractRetryAfterMs(`retry-after${" ".repeat(50_000)}x`)).toBeUndefined();
		expect(extractRetryAfterMs(`retry-after${" ".repeat(25_000)}:${" ".repeat(25_000)}x`)).toBeUndefined();
		expect(performance.now() - started).toBeLessThan(200);
	});

	it("fails fast without sleeping when Retry-After exceeds maxAgentDelayMs", async () => {
		let calls = 0;
		const scheduled = vi.fn();
		const result = await retryAssistantCall(
			async () => {
				calls++;
				return fauxAssistantMessage("", {
					stopReason: "error",
					errorMessage: "429 rate_limit_error: retry-after: 120s",
				});
			},
			{ enabled: true, maxRetries: 3, baseDelayMs: 10, maxAgentDelayMs: 5_000 },
			undefined,
			{ onRetryScheduled: scheduled },
		);
		expect(calls).toBe(1);
		expect(scheduled).not.toHaveBeenCalled();
		expect(result.stopReason).toBe("error");
	});

	it("honors header retry-after-ms when within maxAgentDelayMs", async () => {
		const delays: number[] = [];
		let calls = 0;
		const result = await retryAssistantCall(
			async () => {
				calls++;
				if (calls === 1) {
					return fauxAssistantMessage("", { stopReason: "error", errorMessage: "529 overloaded" });
				}
				return fauxAssistantMessage("recovered");
			},
			{ enabled: true, maxRetries: 2, baseDelayMs: 5, maxAgentDelayMs: 2_000 },
			undefined,
			{
				getRetryHeaders: () => ({ "retry-after-ms": "25" }),
				onRetryScheduled: (_attempt, _max, delayMs) => {
					delays.push(delayMs);
				},
			},
		);
		expect(calls).toBe(2);
		expect(delays).toEqual([25]);
		expect(result.stopReason).toBe("stop");
	});
});
