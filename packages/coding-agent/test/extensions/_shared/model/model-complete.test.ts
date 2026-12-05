import type { Api, AssistantMessage, Model, Usage } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "../../../../src/core/extensions/types.ts";
import { completeText, setCompleteBackend } from "../../../../src/extensions/_shared/model/model-complete.ts";
import webExtension from "../../../../src/extensions/web/index.ts";

vi.mock("node:dns/promises", () => ({
	lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

vi.mock("../../../../src/extensions/_shared/web/web-transport.ts", () => ({
	httpFetch: vi.fn(
		async () =>
			new Response("<html><body><h1>Full Page</h1><p>Complete body text.</p></body></html>", {
				status: 200,
				headers: { "content-type": "text/html" },
			}),
	),
}));

const EMPTY_USAGE: Usage = {
	input: 10,
	output: 20,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 30,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const FAKE_MODEL: Model<Api> = {
	id: "test-model",
	name: "Test Model",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://example.invalid",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200_000,
	maxTokens: 4096,
};

function assistantMessage(text: string, stopReason: AssistantMessage["stopReason"]): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: FAKE_MODEL.api,
		provider: FAKE_MODEL.provider,
		model: FAKE_MODEL.id,
		usage: EMPTY_USAGE,
		stopReason,
		timestamp: Date.now(),
	};
}

describe("completeText", () => {
	afterEach(() => {
		setCompleteBackend(null);
	});

	it("throws instead of returning truncated partial text when stopReason is length", async () => {
		setCompleteBackend(async () => assistantMessage("Truncated answer prefix...", "length"));

		await expect(completeText(FAKE_MODEL, "summarize")).rejects.toThrow(/length/i);
	});

	it("returns text, usage, and stopReason on normal completion", async () => {
		setCompleteBackend(async () => assistantMessage("Complete answer.", "stop"));

		const result = await completeText(FAKE_MODEL, "summarize");

		expect(result).toEqual({
			text: "Complete answer.",
			usage: EMPTY_USAGE,
			stopReason: "stop",
		});
	});

	it("causes web_fetch to fall back to raw markdown when completeText stops on length", async () => {
		setCompleteBackend(async () => assistantMessage("Truncated partial extraction", "length"));

		let webFetchTool: ToolDefinition | undefined;
		const api = {
			on: () => {},
			registerTool: (tool: ToolDefinition) => {
				if (tool.name === "web_fetch") webFetchTool = tool;
			},
			// web_fetch reads tools.timeouts.web_fetch per call; defaults apply.
			getSettings: () => ({}),
		} as unknown as ExtensionAPI;

		webExtension(api);
		if (webFetchTool === undefined) throw new Error("expected web_fetch tool to be registered");

		const result = await webFetchTool.execute(
			"call-1",
			{ url: "https://example.com/article", prompt: "extract everything" },
			undefined,
			undefined,
			{ model: FAKE_MODEL } as unknown as ExtensionToolContext,
		);

		const textBlock = result.content.find((block) => block.type === "text");
		expect(textBlock?.type).toBe("text");
		const text = textBlock?.type === "text" ? textBlock.text : "";
		expect(text).toContain("Full Page");
		expect(text).toContain("Complete body text.");
		expect(text).not.toContain("Truncated partial extraction");
	});
});
