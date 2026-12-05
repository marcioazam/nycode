import { describe, expect, it } from "vitest";
import { openRouterCost } from "../../../src/providers/models/openrouter-api.ts";

describe("openRouterCost", () => {
	it("converts $/token to $/1M tokens", () => {
		expect(openRouterCost({ prompt: "0.000001", completion: "0.000002" })).toEqual({
			input: 1,
			output: 2,
			cacheRead: 0,
			cacheWrite: 0,
		});
	});

	it("treats a negative router price as the fallback", () => {
		expect(openRouterCost({ prompt: "-1", completion: "-1" })).toEqual({
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		});
	});

	it("treats an infinite price as the fallback instead of an infinite cost", () => {
		expect(openRouterCost({ prompt: "1e999", completion: "Infinity" })).toEqual({
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		});
	});
});
