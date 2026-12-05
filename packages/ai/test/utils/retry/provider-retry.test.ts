import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderResponse } from "../../../src/types/request-options.ts";
import {
	classifyProviderError,
	retryProviderRequest,
	retryWaitJitterSpreadMs,
} from "../../../src/utils/retry/provider-retry.ts";

function providerError(status: number | undefined, headers?: Record<string, string>): Error {
	return Object.assign(new Error(`Provider error: ${status}`), {
		status,
		headers: new Headers(headers),
	});
}

describe("provider request retries", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it("retries retryable provider errors", async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, "random").mockReturnValue(0);
		const request = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(providerError(429, { "retry-after-ms": "1000" }))
			.mockResolvedValue("ok");

		const result = retryProviderRequest(request, { maxRetries: 1 });
		await vi.advanceTimersByTimeAsync(999);
		expect(request).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);

		await expect(result).resolves.toBe("ok");
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("adds positive jitter up to min(waitMs * 0.2, 5000) capped by maxRetryDelayMs", async () => {
		expect(retryWaitJitterSpreadMs(0)).toBe(0);
		expect(retryWaitJitterSpreadMs(1000)).toBe(200);
		expect(retryWaitJitterSpreadMs(60_000)).toBe(5_000);

		vi.useFakeTimers();
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		const request = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(providerError(429, { "retry-after-ms": "1000" }))
			.mockResolvedValue("ok");

		const result = retryProviderRequest(request, { maxRetries: 1 });
		// 1000ms + 0.5 * 200ms = 1100ms
		await vi.advanceTimersByTimeAsync(1099);
		expect(request).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		await expect(result).resolves.toBe("ok");
		expect(request).toHaveBeenCalledTimes(2);

		// Capped at maxRetryDelayMs when jitter would exceed the ceiling
		vi.spyOn(Math, "random").mockReturnValue(1);
		const cappedReq = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(providerError(429, { "retry-after-ms": "950" }))
			.mockResolvedValue("capped-ok");
		const cappedResult = retryProviderRequest(cappedReq, { maxRetries: 1, maxRetryDelayMs: 1000 });
		await vi.advanceTimersByTimeAsync(999);
		expect(cappedReq).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		await expect(cappedResult).resolves.toBe("capped-ok");
	});

	it("does not retry errors the provider marks as non-retryable", async () => {
		const error = providerError(429, { "x-should-retry": "false" });
		const request = vi.fn<() => Promise<string>>().mockRejectedValue(error);

		await expect(retryProviderRequest(request, { maxRetries: 2 })).rejects.toBe(error);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("does not retry statuses listed in noRetryStatuses", async () => {
		const error = providerError(504, { "retry-after-ms": "0" });
		const request = vi.fn<() => Promise<string>>().mockRejectedValue(error);

		await expect(retryProviderRequest(request, { maxRetries: 2, noRetryStatuses: [504] })).rejects.toBe(error);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("rejects a provider-requested retry delay above the limit", async () => {
		const request = vi.fn<() => Promise<string>>().mockRejectedValue(providerError(429, { "retry-after": "277403" }));

		await expect(retryProviderRequest(request, { maxRetries: 1, maxRetryDelayMs: 1000 })).rejects.toThrow(
			"Server requested 277403s retry delay (max: 1s)",
		);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("allows disabling the provider-requested retry delay cap", async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, "random").mockReturnValue(0);
		const request = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(providerError(429, { "retry-after": "2" }))
			.mockResolvedValue("ok");

		const result = retryProviderRequest(request, { maxRetries: 1, maxRetryDelayMs: 0 });
		await vi.advanceTimersByTimeAsync(1999);
		expect(request).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);

		await expect(result).resolves.toBe("ok");
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("aborts a provider-requested retry delay", async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const request = vi.fn<() => Promise<string>>().mockRejectedValue(providerError(429, { "retry-after": "277403" }));

		const result = retryProviderRequest(request, { maxRetries: 2, maxRetryDelayMs: 0, signal: controller.signal });
		await vi.advanceTimersByTimeAsync(0);
		expect(request).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(1);

		controller.abort();

		await expect(result).rejects.toMatchObject({ name: "AbortError" });
		expect(request).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("provider error classification", () => {
	// The assistant-level classifier already treated these as fatal; the provider-level one had its own shorter list.
	it.each([
		"subscription_sharing_usage_limit_exceeded",
		"Your account has no available balance",
		"Update your billing details",
	])("does not retry a 429 whose body is a plan or billing limit: %s", (body) => {
		const error = Object.assign(new Error(body), { status: 429, headers: new Headers() });
		expect(classifyProviderError(error)).toEqual({ kind: "never", reason: "fatal-provider-error" });
	});

	it("ignores a negative Retry-After instead of retrying at once", () => {
		const decision = classifyProviderError(providerError(429, { "retry-after": "-5" }));
		expect(decision.kind).toBe("backoff");
		const decisionMs = classifyProviderError(providerError(429, { "retry-after-ms": "-5" }));
		expect(decisionMs.kind).toBe("backoff");
	});

	it("treats a Retry-After date in the past as a zero wait", () => {
		const past = new Date(Date.now() - 60_000).toUTCString();
		expect(classifyProviderError(providerError(429, { "retry-after": past }))).toEqual({
			kind: "server-directed",
			delayMs: 0,
		});
	});
});

describe("provider retry backoff abort", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("rejects with an AbortError when the signal aborts during the backoff sleep", async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const request = vi.fn<() => Promise<string>>().mockRejectedValue(providerError(429));
		const pending = retryProviderRequest(request, {
			maxRetries: 2,
			signal: controller.signal,
			onRetry: () => controller.abort(),
		});
		const assertion = expect(pending).rejects.toMatchObject({ name: "AbortError", message: "Request aborted" });
		await vi.advanceTimersByTimeAsync(10_000);
		await assertion;
		expect(request).toHaveBeenCalledTimes(1);
	});
});

// #12376
describe("provider request error responses", () => {
	it("reports each failed attempt's status and headers before retrying", async () => {
		const responses: ProviderResponse[] = [];
		const request = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(providerError(429, { "retry-after-ms": "0" }))
			.mockRejectedValueOnce(providerError(503, { "retry-after-ms": "0" }))
			.mockResolvedValue("ok");

		const result = await retryProviderRequest(request, {
			maxRetries: 2,
			onErrorResponse: (response) => void responses.push(response),
		});

		expect(result).toBe("ok");
		expect(responses).toEqual([
			{ status: 429, headers: { "retry-after-ms": "0" } },
			{ status: 503, headers: { "retry-after-ms": "0" } },
		]);
	});

	it("reports the final non-retryable failure", async () => {
		const responses: ProviderResponse[] = [];
		const error = providerError(400, { "x-request-id": "req-1" });
		const request = vi.fn<() => Promise<string>>().mockRejectedValue(error);

		await expect(
			retryProviderRequest(request, { maxRetries: 2, onErrorResponse: (response) => void responses.push(response) }),
		).rejects.toBe(error);
		expect(responses).toEqual([{ status: 400, headers: { "x-request-id": "req-1" } }]);
	});

	it("does not report failures without an HTTP status", async () => {
		const onErrorResponse = vi.fn();
		const request = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("Connection error."));

		await expect(retryProviderRequest(request, { onErrorResponse })).rejects.toThrow("Connection error.");
		expect(onErrorResponse).not.toHaveBeenCalled();
	});

	it("fails the request with the callback's error when the callback throws", async () => {
		const request = vi.fn<() => Promise<string>>().mockRejectedValue(providerError(429, { "retry-after-ms": "0" }));

		await expect(
			retryProviderRequest(request, {
				maxRetries: 2,
				onErrorResponse: () => {
					throw new Error("callback failed");
				},
			}),
		).rejects.toThrow("callback failed");
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("does not report a failure after the request was aborted", async () => {
		const controller = new AbortController();
		const onErrorResponse = vi.fn();
		const request = vi.fn<() => Promise<string>>().mockImplementation(async () => {
			controller.abort();
			throw providerError(429);
		});

		await expect(retryProviderRequest(request, { signal: controller.signal, onErrorResponse })).rejects.toMatchObject(
			{
				name: "AbortError",
			},
		);
		expect(onErrorResponse).not.toHaveBeenCalled();
	});
});
