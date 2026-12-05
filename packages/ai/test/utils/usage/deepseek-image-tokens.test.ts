import { describe, expect, it } from "vitest";
import {
	deepSeekImageTokens,
	deepSeekRequestImageDimensions,
	estimateMessageTokens,
	estimateTextTokens,
} from "../../../src/utils/usage/estimate.ts";

describe("DeepSeek V4.1 vision token calculator and configurable token estimator", () => {
	it("enforces the 1024-token ceiling and 544x544 floor across geometries", () => {
		expect(deepSeekImageTokens(0, 100)).toBe(0);
		// Small icon is scaled up to the 544x544 pixel floor before 14px*3 grid projection.
		const smallTokens = deepSeekImageTokens(64, 64);
		expect(smallTokens).toBeGreaterThan(100);
		expect(smallTokens).toBeLessThanOrEqual(1024);

		// Huge 4K and extreme aspect ratios stay strictly within 1024 tokens.
		expect(deepSeekImageTokens(3840, 2160)).toBeLessThanOrEqual(1024);
		expect(deepSeekImageTokens(8000, 120)).toBeLessThanOrEqual(1024);
		expect(deepSeekImageTokens(120, 8000)).toBeLessThanOrEqual(1024);
	});

	it("never enlarges small images in deepSeekRequestImageDimensions and downscales huge ones", () => {
		expect(deepSeekRequestImageDimensions(320, 240)).toEqual({ width: 320, height: 240 });
		const projected = deepSeekRequestImageDimensions(4000, 3000);
		expect(projected.width).toBeLessThan(4000);
		expect(projected.height).toBeLessThan(3000);
		expect(deepSeekImageTokens(projected.width, projected.height)).toBeLessThanOrEqual(1024);
	});

	it("supports custom charsPerToken and imageTokens callbacks in estimateMessageTokens", () => {
		expect(estimateTextTokens("abcd", 4)).toBe(1);
		expect(estimateTextTokens("abcd", 3.5)).toBe(2);
		const tokens = estimateMessageTokens(
			{
				role: "user",
				content: [
					{ type: "text", text: "12345678" },
					{ type: "image", data: "AAAA", mimeType: "image/png" },
				],
				timestamp: 1,
			},
			{
				charsPerToken: 4,
				imageTokens: () => deepSeekImageTokens(1024, 1024),
			},
		);
		expect(tokens).toBe(2 + deepSeekImageTokens(1024, 1024));
	});
});
