import { describe, expect, it } from "vitest";
import { complete } from "../../../src/compat.ts";
import { MODELS } from "../../../src/models.generated.ts";
import type { AssistantMessage } from "../../../src/types/messages.ts";
import type { Api, Model } from "../../../src/types/model-types.ts";

function assertSmokeResponse(response: Pick<AssistantMessage, "content" | "stopReason">): void {
	expect(response.stopReason).toBe("stop");
	expect(response.content.length).toBeGreaterThan(0);
	const text = response.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("")
		.trim();
	expect(text.length).toBeGreaterThan(0);
}

describe("OpenCode Models Smoke Test assertions", () => {
	it("rejects a stop response with empty or whitespace-only content", () => {
		expect(() => assertSmokeResponse({ content: [], stopReason: "stop" })).toThrow();
		expect(() => assertSmokeResponse({ content: [{ type: "text", text: "   " }], stopReason: "stop" })).toThrow();
	});

	it("accepts a stop response with non-empty text content", () => {
		expect(() =>
			assertSmokeResponse({ content: [{ type: "text", text: "Hello!" }], stopReason: "stop" }),
		).not.toThrow();
	});
});

describe.skipIf(!process.env.OPENCODE_API_KEY)("OpenCode Models Smoke Test", () => {
	const providers = [
		{ key: "opencode", label: "OpenCode Zen" },
		{ key: "opencode-go", label: "OpenCode Go" },
	] as const;

	providers.forEach(({ key, label }) => {
		const providerModels = Object.values(MODELS[key]);
		providerModels.forEach((model) => {
			it(`${label}: ${model.id}`, async () => {
				const response = await complete(model as Model<Api>, {
					messages: [{ role: "user", content: "Say hello.", timestamp: Date.now() }],
				});

				assertSmokeResponse(response);
			}, 60000);
		});
	});
});
