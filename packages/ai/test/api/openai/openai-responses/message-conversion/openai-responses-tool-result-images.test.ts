import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import type { ResponseFunctionCallOutputItemList } from "openai/resources/responses/responses.js";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";
import type {
	Api,
	AssistantMessage,
	Context,
	FetchFunction,
	Model,
	Tool,
	ToolResultMessage,
	Usage,
} from "../../../../../src/compat.ts";
import { complete, getModel } from "../../../../../src/compat.ts";
import type { ProviderStreamOptions } from "../../../../../src/types/request-options.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const getImageSchema = Type.Object({});
const getImageTool: Tool<typeof getImageSchema> = {
	name: "get_circle_with_description",
	description: "Returns a red circle image with a short text description.",
	parameters: getImageSchema,
};

type CapturedResponsePayload = { input?: unknown[] };
type FunctionCallOutputItem = {
	type: "function_call_output";
	call_id: string;
	output: string | ResponseFunctionCallOutputItemList;
};
type InputTextItem = { type: "input_text"; text: string };
type InputImageItem = { type: "input_image"; image_url: string; detail?: string };

function createCodexTestToken(accountId = "acc_test"): string {
	const payload = Buffer.from(
		JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } }),
		"utf8",
	).toString("base64");
	return `header.${payload}.signature`;
}

function createResponsesSseResponse(replyText: string): Response {
	const events = [
		`data: ${JSON.stringify({
			type: "response.output_item.added",
			item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] },
		})}`,
		`data: ${JSON.stringify({ type: "response.content_part.added", part: { type: "output_text", text: "" } })}`,
		`data: ${JSON.stringify({ type: "response.output_text.delta", delta: replyText })}`,
		`data: ${JSON.stringify({
			type: "response.output_item.done",
			item: {
				type: "message",
				id: "msg_1",
				role: "assistant",
				status: "completed",
				content: [{ type: "output_text", text: replyText }],
			},
		})}`,
		`data: ${JSON.stringify({
			type: "response.completed",
			response: {
				status: "completed",
				usage: {
					input_tokens: 10,
					output_tokens: 5,
					total_tokens: 15,
					input_tokens_details: { cached_tokens: 0 },
				},
			},
		})}`,
	];
	return new Response(`${events.join("\n\n")}\n\n`, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function decodeRequestBody(body: RequestInit["body"] | undefined): CapturedResponsePayload {
	if (typeof body === "string") {
		return JSON.parse(body) as CapturedResponsePayload;
	}
	if (body instanceof Uint8Array) {
		return JSON.parse(Buffer.from(zstdDecompressSync(body)).toString("utf8")) as CapturedResponsePayload;
	}
	throw new Error(`Unexpected request body type: ${typeof body}`);
}

const IMAGE_PATH = join(__dirname, "../../../../data", "red-circle.png");
const BASE64_IMAGE = readFileSync(IMAGE_PATH).toString("base64");
const TOOL_TEXT = "A red circle with a diameter of 100 pixels.";

function buildSyntheticToolResultContext<TApi extends Api>(model: Model<TApi>): Context {
	const now = Date.now();
	const syntheticAssistantToolCall: AssistantMessage = {
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: "call_circle_1|fc_circle_1",
				name: getImageTool.name,
				arguments: {},
			},
		],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: EMPTY_USAGE,
		stopReason: "toolUse",
		timestamp: now - 10,
	};

	return {
		systemPrompt: "You are a helpful assistant.",
		messages: [
			{
				role: "user",
				content: "Call get_circle_with_description and describe the returned image.",
				timestamp: now - 20,
			},
			syntheticAssistantToolCall,
			{
				role: "toolResult",
				toolCallId: "call_circle_1|fc_circle_1",
				toolName: getImageTool.name,
				content: [
					{ type: "text", text: TOOL_TEXT },
					{ type: "image", data: BASE64_IMAGE, mimeType: "image/png" },
				],
				isError: false,
				timestamp: now,
			} satisfies ToolResultMessage,
		],
		tools: [getImageTool],
	};
}

function assertToolResultImagePayload(payload: CapturedResponsePayload | undefined) {
	expect(Array.isArray(payload?.input)).toBe(true);
	const responseInput = payload?.input;
	if (!responseInput) throw new Error("Expected a captured request input");

	const functionCallOutputIndex = responseInput.findIndex(
		(item) => (item as { type?: unknown } | null)?.type === "function_call_output",
	);
	expect(functionCallOutputIndex).toBeGreaterThanOrEqual(0);
	const functionCallOutput = responseInput[functionCallOutputIndex] as FunctionCallOutputItem;
	expect(functionCallOutput.call_id).toBe("call_circle_1");
	expect(Array.isArray(functionCallOutput.output)).toBe(true);

	const outputItems = functionCallOutput.output as ResponseFunctionCallOutputItemList;
	const textItem = outputItems.find((item) => item.type === "input_text") as InputTextItem | undefined;
	const imageItem = outputItems.find((item) => item.type === "input_image") as InputImageItem | undefined;

	expect(textItem).toBeDefined();
	expect(imageItem).toBeDefined();
	expect(textItem?.text).toContain(TOOL_TEXT);
	expect(imageItem?.image_url).toBe(`data:image/png;base64,${BASE64_IMAGE}`);

	const laterUserMessages = responseInput
		.slice(functionCallOutputIndex + 1)
		.filter((item) => (item as { role?: unknown } | null)?.role === "user");
	expect(laterUserMessages).toHaveLength(0);
}

async function verifyToolResultImagesStayInFunctionCallOutputOffline<TApi extends Api>(
	model: Model<TApi>,
	options: ProviderStreamOptions,
) {
	expect(model.input).toContain("image");
	let capturedWireBody: CapturedResponsePayload | undefined;
	let capturedOnPayload: CapturedResponsePayload | undefined;

	const mockFetch = vi.fn<FetchFunction>(async (_input, init) => {
		capturedWireBody = decodeRequestBody(init?.body);
		return createResponsesSseResponse("It is a red circle.");
	});

	const response = await complete(model, buildSyntheticToolResultContext(model), {
		...options,
		fetch: mockFetch,
		maxRetries: 0,
		onPayload: (payload) => {
			capturedOnPayload = payload as CapturedResponsePayload;
		},
	});

	expect(mockFetch).toHaveBeenCalledTimes(1);
	expect(response.stopReason, `Error: ${response.errorMessage}`).toBe("stop");
	expect(response.errorMessage).toBeFalsy();

	assertToolResultImagePayload(capturedOnPayload);
	assertToolResultImagePayload(capturedWireBody);
}

describe("Responses API tool result images (offline)", () => {
	it("OpenAI Responses Provider (gpt-5-mini) keeps text and image inside function_call_output", async () => {
		const model = getModel("openai", "gpt-5-mini");
		await verifyToolResultImagesStayInFunctionCallOutputOffline(model, {
			apiKey: "sk-test-openai",
			reasoningEffort: "low",
		});
	});

	it("Azure OpenAI Responses Provider (gpt-4o-mini) keeps text and image inside function_call_output", async () => {
		const model = getModel("azure", "gpt-4o-mini");
		await verifyToolResultImagesStayInFunctionCallOutputOffline(model, {
			apiKey: "test-azure-key",
			azureBaseUrl: "https://azure.test/openai/v1",
			azureDeploymentName: "gpt-4o-mini",
		});
	});

	it("GitHub Copilot Responses Provider (gpt-6-luna) keeps text and image inside function_call_output", async () => {
		const model = getModel("github-copilot", "gpt-6-luna");
		await verifyToolResultImagesStayInFunctionCallOutputOffline(model, {
			apiKey: "test-copilot-token",
			reasoningEffort: "low",
		});
	});

	it("OpenAI Codex Responses Provider (gpt-6.1-sol) keeps text and image inside function_call_output", async () => {
		const model = getModel("openai-codex", "gpt-6.1-sol");
		await verifyToolResultImagesStayInFunctionCallOutputOffline(model, {
			apiKey: createCodexTestToken(),
			reasoningEffort: "low",
			transport: "sse",
		});
	});

	it("omits input_image when the model does not accept image inputs", async () => {
		const baseModel = getModel("openai", "gpt-5-mini");
		const textOnlyModel: Model<"openai-responses"> = { ...baseModel, input: ["text"] };
		let capturedWireBody: CapturedResponsePayload | undefined;

		const mockFetch = vi.fn<FetchFunction>(async (_input, init) => {
			capturedWireBody = decodeRequestBody(init?.body);
			return createResponsesSseResponse("Described text only.");
		});

		const response = await complete(textOnlyModel, buildSyntheticToolResultContext(textOnlyModel), {
			apiKey: "sk-test-openai",
			fetch: mockFetch,
			maxRetries: 0,
		});

		expect(response.stopReason).toBe("stop");
		const responseInput = capturedWireBody?.input ?? [];
		const functionCallOutputIndex = responseInput.findIndex(
			(item) => (item as { type?: unknown } | null)?.type === "function_call_output",
		);
		expect(functionCallOutputIndex).toBeGreaterThanOrEqual(0);
		const functionCallOutput = responseInput[functionCallOutputIndex] as FunctionCallOutputItem;
		expect(functionCallOutput.output).toBe(`${TOOL_TEXT}\n(tool image omitted: model does not support images)`);
		const laterUserMessages = responseInput
			.slice(functionCallOutputIndex + 1)
			.filter((item) => (item as { role?: unknown } | null)?.role === "user");
		expect(laterUserMessages).toHaveLength(0);
	});
});
