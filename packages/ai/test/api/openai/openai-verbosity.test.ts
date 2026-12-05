import { describe, expect, it } from "vitest";
import { stream as streamAzure } from "../../../src/api/azure/azure-openai-responses.ts";
import { stream as streamOpenAI } from "../../../src/api/openai/openai-responses.ts";
import { resolveTextVerbosity } from "../../../src/api/openai/openai-verbosity.ts";
import type { Model } from "../../../src/types/model-types.ts";
import type { StreamOptions } from "../../../src/types/request-options.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";

const base: Pick<Model<"openai-responses">, "input" | "reasoning" | "cost" | "contextWindow" | "maxTokens"> = {
	input: ["text"],
	reasoning: true,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 400000,
	maxTokens: 128000,
};

function openaiModel(id: string, provider: "openai" | "xai" | "github-copilot" = "openai"): Model<"openai-responses"> {
	return { ...base, id, name: id, api: "openai-responses", provider, baseUrl: "https://api.openai.com/v1" };
}

function azureModel(id: string): Model<"azure-openai-responses"> {
	return {
		...base,
		id,
		name: id,
		api: "azure-openai-responses",
		provider: "azure",
		baseUrl: "http://127.0.0.1:9/openai/v1",
	};
}

const context = normalizeContext({
	systemPrompt: "",
	messages: [{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 }],
	tools: [],
});

async function capture<TModel extends Model<"openai-responses" | "azure-openai-responses">>(
	run: (model: TModel, ctx: typeof context, options: StreamOptions) => { result(): Promise<unknown> },
	model: TModel,
	options: StreamOptions,
): Promise<Record<string, unknown>> {
	let payload: Record<string, unknown> | undefined;
	await run(model, context, {
		apiKey: "sk-test",
		maxTokens: 1000,
		fetch: async () => new Response(null, { status: 500 }),
		...options,
		onPayload: (params) => {
			payload = params as Record<string, unknown>;
		},
	}).result();
	if (!payload) throw new Error("Request payload was not captured");
	return payload;
}

const captureOpenAI = (model: Model<"openai-responses">, options: StreamOptions) =>
	capture(streamOpenAI, model, options);
const captureAzure = (model: Model<"azure-openai-responses">, options: StreamOptions) =>
	capture(streamAzure, model, options);

describe("resolveTextVerbosity", () => {
	it("returns the request for GPT-5 and later on OpenAI and Azure", () => {
		for (const id of ["gpt-5", "gpt-5.2-codex", "gpt-5-mini", "gpt-6", "gpt-10"]) {
			expect(resolveTextVerbosity(openaiModel(id), "low")).toBe("low");
		}
		expect(resolveTextVerbosity(azureModel("gpt-5.1"), "high")).toBe("high");
	});

	it("returns undefined without a request", () => {
		expect(resolveTextVerbosity(openaiModel("gpt-5"), undefined)).toBeUndefined();
	});

	it("returns undefined for older or non-GPT models", () => {
		for (const id of ["gpt-4o", "gpt-4.1", "o3", "gpt5", "my-gpt-5", "claude-sonnet"]) {
			expect(resolveTextVerbosity(openaiModel(id), "low")).toBeUndefined();
		}
	});

	it("returns undefined for other providers behind the Responses API", () => {
		expect(resolveTextVerbosity(openaiModel("gpt-5", "xai"), "low")).toBeUndefined();
		expect(resolveTextVerbosity(openaiModel("gpt-5", "github-copilot"), "low")).toBeUndefined();
	});
});

describe("OpenAI Responses text.verbosity", () => {
	it("sends nothing without the option", async () => {
		const payload = await captureOpenAI(openaiModel("gpt-5"), {});
		expect(payload).not.toHaveProperty("text");
	});

	it("sends the requested verbosity on GPT-5", async () => {
		expect((await captureOpenAI(openaiModel("gpt-5"), { textVerbosity: "low" })).text).toEqual({ verbosity: "low" });
		expect((await captureOpenAI(openaiModel("gpt-5.2"), { textVerbosity: "high" })).text).toEqual({
			verbosity: "high",
		});
	});

	it("omits it for older models and other providers", async () => {
		expect(await captureOpenAI(openaiModel("gpt-4.1"), { textVerbosity: "low" })).not.toHaveProperty("text");
		expect(await captureOpenAI(openaiModel("gpt-5", "xai"), { textVerbosity: "low" })).not.toHaveProperty("text");
	});

	it("omits it on Sign in with ChatGPT", async () => {
		const payload = await captureOpenAI(openaiModel("gpt-5"), {
			apiKey: "chatgpt-access-token",
			textVerbosity: "low",
		});
		expect(payload).not.toHaveProperty("text");
	});

	it("keeps verbosity next to the output schema format", async () => {
		const payload = await captureOpenAI(openaiModel("gpt-5"), {
			textVerbosity: "low",
			outputSchema: { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
		});
		const text = payload.text as { verbosity?: string; format?: { type?: string } };
		expect(text.verbosity).toBe("low");
		expect(text.format?.type).toBe("json_schema");
	});
});

describe("Azure OpenAI Responses text.verbosity", () => {
	it("sends nothing without the option", async () => {
		expect(await captureAzure(azureModel("gpt-5"), {})).not.toHaveProperty("text");
	});

	it("sends the requested verbosity on GPT-5 and later", async () => {
		expect((await captureAzure(azureModel("gpt-5.1"), { textVerbosity: "low" })).text).toEqual({ verbosity: "low" });
	});

	it("omits it for older models", async () => {
		expect(await captureAzure(azureModel("gpt-4o"), { textVerbosity: "low" })).not.toHaveProperty("text");
	});

	it("keeps verbosity next to the output schema format", async () => {
		const payload = await captureAzure(azureModel("gpt-5"), {
			textVerbosity: "medium",
			outputSchema: { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
		});
		expect((payload.text as { verbosity?: string }).verbosity).toBe("medium");
		expect((payload.text as { format?: unknown }).format).toBeDefined();
	});
});
