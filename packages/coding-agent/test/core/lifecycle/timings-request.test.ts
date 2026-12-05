import { afterEach, describe, expect, it, vi } from "vitest";

describe("timeRequest (K11)", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.resetModules();
		vi.restoreAllMocks();
	});

	it("prints first-token and stream time only when NYCODE_TIMING=1", async () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		vi.stubEnv("NYCODE_TIMING", "1");
		vi.resetModules();
		const on = await import("../../../src/core/lifecycle/timings.ts");
		on.timeRequest({ firstTokenMs: 120, streamMs: 900 });
		on.timeRequest({ streamMs: 5 });
		on.timeRequest({});
		expect(spy.mock.calls.map((c) => c[0])).toEqual([
			"  request: first token 120ms, stream 900ms",
			"  request: first token n/a, stream 5ms",
		]);

		spy.mockClear();
		vi.stubEnv("NYCODE_TIMING", "0");
		vi.resetModules();
		const off = await import("../../../src/core/lifecycle/timings.ts");
		off.timeRequest({ firstTokenMs: 1, streamMs: 2 });
		expect(spy).not.toHaveBeenCalled();
	});
});
