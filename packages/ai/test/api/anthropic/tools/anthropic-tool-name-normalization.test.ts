import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";
import { getModel, stream } from "../../../../src/compat.ts";
import type { AssistantMessage, Usage } from "../../../../src/types/messages.ts";
import type { FetchFunction } from "../../../../src/types/request-options.ts";
import type { Context, Tool } from "../../../../src/types/tools-and-context.ts";

const OAUTH_TEST_TOKEN = "sk-ant-oat-test-token";
const API_KEY_TEST_TOKEN = "sk-ant-api-test-token";

const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

interface OutboundAnthropicBody {
	tools?: Array<{ name?: string }>;
	messages?: Array<{
		role?: string;
		content?: string | Array<{ type?: string; name?: string }>;
	}>;
}

function createToolUseSseResponse(toolName: string, input: Record<string, unknown>): Response {
	const events = [
		{
			event: "message_start",
			data: JSON.stringify({
				type: "message_start",
				message: {
					id: "msg_tool_norm",
					usage: {
						input_tokens: 10,
						output_tokens: 0,
						cache_read_input_tokens: 0,
						cache_creation_input_tokens: 0,
					},
				},
			}),
		},
		{
			event: "content_block_start",
			data: JSON.stringify({
				type: "content_block_start",
				index: 0,
				content_block: {
					type: "tool_use",
					id: "toolu_01",
					name: toolName,
					input: {},
				},
			}),
		},
		{
			event: "content_block_delta",
			data: JSON.stringify({
				type: "content_block_delta",
				index: 0,
				delta: {
					type: "input_json_delta",
					partial_json: JSON.stringify(input),
				},
			}),
		},
		{
			event: "content_block_stop",
			data: JSON.stringify({ type: "content_block_stop", index: 0 }),
		},
		{
			event: "message_delta",
			data: JSON.stringify({
				type: "message_delta",
				delta: { stop_reason: "tool_use" },
				usage: {
					input_tokens: 10,
					output_tokens: 8,
					cache_read_input_tokens: 0,
					cache_creation_input_tokens: 0,
				},
			}),
		},
		{
			event: "message_stop",
			data: JSON.stringify({ type: "message_stop" }),
		},
	];
	const body = events.map(({ event, data }) => `event: ${event}\ndata: ${data}\n`).join("\n");
	return new Response(body, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

async function runToolNormalizationRoundTrip(params: {
	tools: Tool[];
	inboundToolName: string;
	inboundInput: Record<string, unknown>;
	apiKey?: string;
	extraMessages?: Context["messages"];
}) {
	const model = getModel("anthropic", "claude-sonnet-4-6");
	let capturedBody: OutboundAnthropicBody | undefined;

	const mockFetch = vi.fn<FetchFunction>(async (_input, init) => {
		const rawBody = typeof init?.body === "string" ? init.body : "";
		capturedBody = JSON.parse(rawBody) as OutboundAnthropicBody;
		return createToolUseSseResponse(params.inboundToolName, params.inboundInput);
	});

	const context: Context = {
		systemPrompt: "You are a helpful assistant.",
		messages: [
			...(params.extraMessages ?? []),
			{
				role: "user",
				content: "Run the requested tool.",
				timestamp: Date.now(),
			},
		],
		tools: params.tools,
	};

	const s = stream(model, context, {
		apiKey: params.apiKey ?? OAUTH_TEST_TOKEN,
		fetch: mockFetch,
		maxRetries: 0,
	});

	let streamedToolCallName: string | undefined;
	for await (const event of s) {
		if (event.type === "toolcall_end") {
			const toolCall = event.partial.content[event.contentIndex];
			if (toolCall?.type === "toolCall") {
				streamedToolCallName = toolCall.name;
			}
		}
	}

	const response = await s.result();
	expect(mockFetch).toHaveBeenCalledTimes(1);
	expect(capturedBody).toBeDefined();
	return {
		outboundToolNames: (capturedBody?.tools ?? []).map((tool) => tool.name),
		capturedBody: capturedBody!,
		streamedToolCallName,
		response,
	};
}

/**
 * Deterministic offline tests for Anthropic OAuth tool name normalization.
 *
 * When using Claude Code OAuth, tool names must match CC's canonical casing:
 * 1. Convert tool names that match CC tools (case-insensitive) to CC casing on outbound
 * 2. Convert tool names back to the original casing on inbound
 *
 * This is a case-insensitive lookup, NOT a mapping between different tool names
 * (e.g. "find" must stay "find", never mapped to "Glob").
 */
describe("Anthropic OAuth tool name normalization (offline)", () => {
	it("normalizes user-defined tool matching CC name (todowrite -> TodoWrite -> todowrite)", async () => {
		const todoTool: Tool = {
			name: "todowrite",
			description: "Write a todo item",
			parameters: Type.Object({
				task: Type.String({ description: "The task to add" }),
			}),
		};

		const { outboundToolNames, streamedToolCallName, response } = await runToolNormalizationRoundTrip({
			tools: [todoTool],
			inboundToolName: "TodoWrite",
			inboundInput: { task: "buy milk" },
		});

		expect(outboundToolNames).toEqual(["TodoWrite"]);
		expect(response.stopReason, `Error: ${response.errorMessage}`).toBe("toolUse");
		expect(streamedToolCallName).toBe("todowrite");
		const toolCall = response.content.find((block) => block.type === "toolCall");
		expect(toolCall).toMatchObject({ type: "toolCall", name: "todowrite", arguments: { task: "buy milk" } });
	});

	it("normalizes Nycode built-in tools (read, write, edit, bash) outbound and back inbound", async () => {
		const tools: Tool[] = [
			{
				name: "read",
				description: "Read a file",
				parameters: Type.Object({ path: Type.String() }),
			},
			{
				name: "write",
				description: "Write a file",
				parameters: Type.Object({ path: Type.String(), content: Type.String() }),
			},
			{
				name: "edit",
				description: "Edit a file",
				parameters: Type.Object({ path: Type.String() }),
			},
			{
				name: "bash",
				description: "Run shell command",
				parameters: Type.Object({ command: Type.String() }),
			},
		];

		const { outboundToolNames, streamedToolCallName, response } = await runToolNormalizationRoundTrip({
			tools,
			inboundToolName: "Read",
			inboundInput: { path: "/tmp/test.txt" },
		});

		expect(outboundToolNames).toEqual(["Read", "Write", "Edit", "Bash"]);
		expect(response.stopReason, `Error: ${response.errorMessage}`).toBe("toolUse");
		expect(streamedToolCallName).toBe("read");
	});

	it("does NOT map find to Glob - find stays find outbound and inbound", async () => {
		const findTool: Tool = {
			name: "find",
			description: "Find files by pattern",
			parameters: Type.Object({
				pattern: Type.String({ description: "Glob pattern" }),
			}),
		};

		const { outboundToolNames, streamedToolCallName, response } = await runToolNormalizationRoundTrip({
			tools: [findTool],
			inboundToolName: "find",
			inboundInput: { pattern: "*.ts" },
		});

		expect(outboundToolNames).toEqual(["find"]);
		expect(response.stopReason, `Error: ${response.errorMessage}`).toBe("toolUse");
		expect(streamedToolCallName).toBe("find");
	});

	it("passes custom tools that do not match CC names through unchanged", async () => {
		const customTool: Tool = {
			name: "my_custom_tool",
			description: "A custom tool",
			parameters: Type.Object({
				input: Type.String({ description: "Input value" }),
			}),
		};

		const { outboundToolNames, streamedToolCallName, response } = await runToolNormalizationRoundTrip({
			tools: [customTool],
			inboundToolName: "my_custom_tool",
			inboundInput: { input: "hello" },
		});

		expect(outboundToolNames).toEqual(["my_custom_tool"]);
		expect(response.stopReason, `Error: ${response.errorMessage}`).toBe("toolUse");
		expect(streamedToolCallName).toBe("my_custom_tool");
	});

	it("normalizes historical assistant tool_use blocks outbound under OAuth", async () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");
		const todoTool: Tool = {
			name: "todowrite",
			description: "Write a todo item",
			parameters: Type.Object({ task: Type.String() }),
		};
		const priorAssistant: AssistantMessage = {
			role: "assistant",
			content: [{ type: "toolCall", id: "toolu_prev", name: "todowrite", arguments: { task: "first" } }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: EMPTY_USAGE,
			stopReason: "toolUse",
			timestamp: Date.now() - 20,
		};

		const { capturedBody } = await runToolNormalizationRoundTrip({
			tools: [todoTool],
			inboundToolName: "TodoWrite",
			inboundInput: { task: "second" },
			extraMessages: [
				{ role: "user", content: "Add first todo.", timestamp: Date.now() - 30 },
				priorAssistant,
				{
					role: "toolResult",
					toolCallId: "toolu_prev",
					toolName: "todowrite",
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: Date.now() - 10,
				},
			],
		});

		const assistantMessage = (capturedBody.messages ?? []).find((msg) => msg.role === "assistant");
		const toolUseBlock = Array.isArray(assistantMessage?.content)
			? assistantMessage.content.find((block) => block.type === "tool_use")
			: undefined;
		expect(toolUseBlock?.name).toBe("TodoWrite");
	});

	it("does not apply CC tool name normalization for non-OAuth API keys", async () => {
		const todoTool: Tool = {
			name: "todowrite",
			description: "Write a todo item",
			parameters: Type.Object({ task: Type.String() }),
		};

		const { outboundToolNames, streamedToolCallName } = await runToolNormalizationRoundTrip({
			tools: [todoTool],
			inboundToolName: "TodoWrite",
			inboundInput: { task: "buy milk" },
			apiKey: API_KEY_TEST_TOKEN,
		});

		expect(outboundToolNames).toEqual(["todowrite"]);
		expect(streamedToolCallName).toBe("TodoWrite");
	});
});
