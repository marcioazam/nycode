import { describe, expect, it } from "vitest";
import { enforceProviderImageBudget } from "../../../src/api/transform-messages.ts";
import type { Message } from "../../../src/types/messages.ts";
import type { Model } from "../../../src/types/model-types.ts";

function makeVisionModel(overrides: Partial<Model<"anthropic-messages">> = {}): Model<"anthropic-messages"> {
	return {
		id: "claude-sonnet-4-5",
		name: "Claude Sonnet 4.5",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl: "https://api.anthropic.com",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		contextWindow: 200_000,
		maxTokens: 16_384,
		...overrides,
	};
}

describe("enforceProviderImageBudget", () => {
	it("returns exact array reference when under budget and drops oldest images first when over budget", () => {
		const model = makeVisionModel({
			inputLimits: {
				maxRequestBytes: 1000,
				images: { maxPerMessage: 2, maxPerRequest: 3 },
			},
		});

		const makeImg = (label: string, size = 10) => ({
			type: "image" as const,
			mimeType: "image/png",
			data: label.padEnd(size, "x"),
		});

		const withinBudget: Message[] = [
			{ role: "user", content: [makeImg("a"), makeImg("b")], timestamp: 1 },
			{ role: "user", content: [makeImg("c")], timestamp: 2 },
		];
		expect(enforceProviderImageBudget(withinBudget, model)).toBe(withinBudget);

		const overBudget: Message[] = [
			{ role: "user", content: [makeImg("oldest1"), makeImg("oldest2")], timestamp: 1 },
			{ role: "user", content: [makeImg("msg2_drop"), makeImg("msg2_keep1"), makeImg("msg2_keep2")], timestamp: 2 },
		];
		const enforced = enforceProviderImageBudget(overBudget, model);
		expect(enforced).not.toBe(overBudget);

		const firstContent =
			enforced[0]!.role === "user" && Array.isArray(enforced[0]!.content) ? enforced[0]!.content : [];
		const secondContent =
			enforced[1]!.role === "user" && Array.isArray(enforced[1]!.content) ? enforced[1]!.content : [];

		// maxPerMessage=2 on message 2 keeps its last 2 images ("msg2_keep1", "msg2_keep2") and drops "msg2_drop"
		expect(secondContent.map((b) => (b.type === "image" ? b.data.slice(0, 10) : "omitted"))).toEqual([
			"omitted",
			"msg2_keep1",
			"msg2_keep2",
		]);
		// maxPerRequest=3 leaves room for 1 image in message 1 -> keeps "oldest2", drops "oldest1"
		expect(firstContent.map((b) => (b.type === "image" ? b.data.slice(0, 7) : "omitted"))).toEqual([
			"omitted",
			"oldest2",
		]);
	});
});
