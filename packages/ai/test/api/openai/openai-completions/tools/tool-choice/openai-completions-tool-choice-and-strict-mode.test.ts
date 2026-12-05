// tool_choice and strict mode

import { Type } from "typebox";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getModel, streamSimple } from "../../../../../../src/compat.ts";
import type { Model } from "../../../../../../src/types/model-types.ts";
import type { Tool } from "../../../../../../src/types/tools-and-context.ts";
import { localOpenAICompletionsModel } from "./tool-choice-support.ts";

const mockState = vi.hoisted(() => ({
	lastParams: undefined as unknown,
	chunks: undefined as
		| Array<null | {
				id?: string;
				choices?: Array<{ delta: Record<string, unknown>; finish_reason: string | null; usage?: unknown }>;
				usage?: {
					prompt_tokens: number;
					completion_tokens: number;
					prompt_tokens_details: { cached_tokens: number; cache_write_tokens?: number };
					completion_tokens_details?: { reasoning_tokens: number };
					reasoning_tokens?: number;
				};
		  }>
		| undefined,
}));

vi.mock("openai", () => {
	class FakeOpenAI {
		chat = {
			completions: {
				create: (params: unknown) => {
					mockState.lastParams = params;
					const stream = {
						async *[Symbol.asyncIterator]() {
							const chunks = mockState.chunks ?? [
								{
									choices: [{ delta: {}, finish_reason: "stop" }],
									usage: {
										prompt_tokens: 1,
										completion_tokens: 1,
										prompt_tokens_details: { cached_tokens: 0 },
										completion_tokens_details: { reasoning_tokens: 0 },
									},
								},
							];
							for (const chunk of chunks) {
								yield chunk;
							}
						},
					};
					const promise = Promise.resolve(stream) as Promise<typeof stream> & {
						withResponse: () => Promise<{
							data: typeof stream;
							response: { status: number; headers: Headers };
						}>;
					};
					promise.withResponse = async () => ({
						data: stream,
						response: { status: 200, headers: new Headers() },
					});
					return promise;
				},
			},
		};
	}

	return { default: FakeOpenAI };
});

beforeEach(() => {
	mockState.lastParams = undefined;
	mockState.chunks = undefined;
});

describe("openai-completions tool_choice", () => {
	it("forwards toolChoice from simple options to payload", async () => {
		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini")!;
		const model = { ...baseModel, api: "openai-completions" } as const;
		const tools: Tool[] = [
			{
				name: "ping",
				description: "Ping tool",
				parameters: Type.Object({
					ok: Type.Boolean(),
				}),
			},
		];
		let payload: unknown;

		await streamSimple(
			model,
			{
				messages: [
					{
						role: "user",
						content: "Call ping with ok=true",
						timestamp: Date.now(),
					},
				],
				tools,
			},
			{
				apiKey: "test",
				toolChoice: "required",
				onPayload: (params: unknown) => {
					payload = params;
				},
			} as unknown as Parameters<typeof streamSimple>[2],
		).result();

		const params = (payload ?? mockState.lastParams) as { tool_choice?: string; tools?: unknown[] };
		expect(params.tool_choice).toBe("required");
		expect(Array.isArray(params.tools)).toBe(true);
		expect(params.tools?.length ?? 0).toBeGreaterThan(0);
	});

	it("includes toolChoice when no tools are provided", async () => {
		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini")!;
		const model = { ...baseModel, api: "openai-completions" } as const;
		let payload: unknown;

		await streamSimple(
			model,
			{
				messages: [{ role: "user", content: "Summarize the conversation", timestamp: Date.now() }],
			},
			{
				apiKey: "test",
				toolChoice: "none",
				onPayload: (params: unknown) => {
					payload = params;
				},
			},
		).result();

		const params = (payload ?? mockState.lastParams) as { tool_choice?: string; tools?: unknown[] };
		expect(params.tool_choice).toBe("none");
		expect(params).not.toHaveProperty("tools");
	});

	it("omits strict when compat disables strict mode", async () => {
		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini")!;
		const model = {
			...baseModel,
			api: "openai-completions",
			compat: { supportsStrictMode: false },
		} as const;
		const tools: Tool[] = [
			{
				name: "ping",
				description: "Ping tool",
				parameters: Type.Object({
					ok: Type.Boolean(),
				}),
			},
		];
		let payload: unknown;

		await streamSimple(
			model,
			{
				messages: [
					{
						role: "user",
						content: "Call ping with ok=true",
						timestamp: Date.now(),
					},
				],
				tools,
			},
			{
				apiKey: "test",
				onPayload: (params: unknown) => {
					payload = params;
				},
			} as unknown as Parameters<typeof streamSimple>[2],
		).result();

		const params = (payload ?? mockState.lastParams) as { tools?: Array<{ function?: Record<string, unknown> }> };
		const tool = params.tools?.[0]?.function;
		expect(tool).toBeTruthy();
		expect(tool?.strict).toBeUndefined();
		expect("strict" in (tool ?? {})).toBe(false);
	});

	it("defaults unknown OpenAI-compatible endpoints to non-strict tools", async () => {
		// Regression test for #9816.
		const model = {
			...localOpenAICompletionsModel,
			id: "local-model",
			name: "Local Model",
		} satisfies Model<"openai-completions">;
		const tool: Tool = {
			name: "ping",
			description: "Ping tool",
			parameters: Type.Object({
				required: Type.String(),
				optional: Type.Optional(Type.String()),
			}),
			constrainedSampling: { type: "json_schema", strict: "prefer" },
		};
		let payload: unknown;

		await streamSimple(
			model,
			{
				messages: [{ role: "user", content: "Call ping", timestamp: Date.now() }],
				tools: [tool],
			},
			{
				apiKey: "test",
				onPayload: (params: unknown) => {
					payload = params;
				},
			},
		).result();

		const params = (payload ?? mockState.lastParams) as {
			tools?: Array<{ function?: { strict?: boolean; parameters?: { required?: string[] } } }>;
		};
		const functionTool = params.tools?.[0]?.function;
		expect(functionTool).not.toHaveProperty("strict");
		expect(functionTool?.parameters?.required).toEqual(["required"]);
	});

	it("preserves strict tools for capable built-in Chat Completions models", async () => {
		const model = getModel("deepseek", "deepseek-v4-pro")!;
		expect(model.compat?.supportsStrictMode).toBe(true);
		const tool: Tool = {
			name: "ping",
			description: "Ping tool",
			parameters: Type.Object({
				required: Type.String(),
				optional: Type.Optional(Type.String()),
			}),
			constrainedSampling: { type: "json_schema", strict: "prefer" },
		};
		let payload: unknown;

		await streamSimple(
			model,
			{
				messages: [{ role: "user", content: "Call ping", timestamp: Date.now() }],
				tools: [tool],
			},
			{
				apiKey: "test",
				onPayload: (params: unknown) => {
					payload = params;
				},
			},
		).result();

		const params = (payload ?? mockState.lastParams) as {
			tools?: Array<{ function?: { strict?: boolean; parameters?: { required?: string[] } } }>;
		};
		const functionTool = params.tools?.[0]?.function;
		expect(functionTool?.strict).toBe(true);
		expect(functionTool?.parameters?.required).toEqual(["required", "optional"]);
	});

	it("sends non-strict tools to Groq, which does not constrain tool call arguments", async () => {
		const model = getModel("groq", "openai/gpt-oss-20b")!;
		expect(model.compat?.supportsStrictMode).toBe(false);
		const tool: Tool = {
			name: "ping",
			description: "Ping tool",
			parameters: Type.Object({
				required: Type.String(),
				optional: Type.Optional(Type.String()),
			}),
			constrainedSampling: { type: "json_schema", strict: "prefer" },
		};
		let payload: unknown;

		await streamSimple(
			model,
			{
				messages: [{ role: "user", content: "Call ping", timestamp: Date.now() }],
				tools: [tool],
			},
			{
				apiKey: "test",
				onPayload: (params: unknown) => {
					payload = params;
				},
			},
		).result();

		const params = (payload ?? mockState.lastParams) as {
			tools?: Array<{ function?: { strict?: boolean; parameters?: { required?: string[] } } }>;
		};
		const functionTool = params.tools?.[0]?.function;
		expect(functionTool).not.toHaveProperty("strict");
		expect(functionTool?.parameters?.required).toEqual(["required"]);
	});

	it("keeps normal reasoning_effort for groq models without compat mapping", async () => {
		const model = getModel("groq", "openai/gpt-oss-20b")!;
		let payload: unknown;

		await streamSimple(
			model,
			{
				messages: [
					{
						role: "user",
						content: "Hi",
						timestamp: Date.now(),
					},
				],
			},
			{
				apiKey: "test",
				reasoning: "medium",
				onPayload: (params: unknown) => {
					payload = params;
				},
			},
		).result();

		const params = (payload ?? mockState.lastParams) as { reasoning_effort?: string };
		expect(params.reasoning_effort).toBe("medium");
	});
});
