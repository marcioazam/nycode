import { describe, expect, it } from "vitest";
import type { CategoryUsage } from "../../../src/core/context-usage/breakdown.ts";
import { usageMap } from "../../../src/core/context-usage/usage-map.ts";

describe("usageMap", () => {
	const sample: CategoryUsage[] = [
		{ id: "system-base", label: "System", tokens: 500 },
		{ id: "messages-user", label: "User messages", tokens: 1_500 },
		{ id: "compaction-reserve", label: "Compaction reserve", tokens: 2_000 },
	];

	it("returns an empty map without hanging when scale or width is non-positive or non-finite", () => {
		expect(usageMap(sample, 0, 40)).toBe("");
		expect(usageMap(sample, -1_000, 40)).toBe("");
		expect(usageMap(sample, Number.NaN, 40)).toBe("");
		expect(usageMap(sample, Number.POSITIVE_INFINITY, 40)).toBe("");
		expect(usageMap(sample, 10_000, 0)).toBe("");
		expect(usageMap(sample, 10_000, -10)).toBe("");
	});

	it("renders proportional cells within the requested width", () => {
		const line = usageMap(sample, 10_000, 20);
		expect(line).toHaveLength(20);
		expect(line).toContain("S");
		expect(line).toContain("U");
		expect(line.endsWith("R")).toBe(true);
	});
});
