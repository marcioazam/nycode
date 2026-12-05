import { beforeEach, describe, expect, it, vi } from "vitest";

const googleGenAiMock = vi.hoisted(() => ({
	streamChunks: [] as Array<Record<string, unknown>>,
}));

vi.mock("@google/genai", () => {
	class GoogleGenAI {
		models = {
			generateContentStream: async function* () {
				yield* googleGenAiMock.streamChunks;
			},
		};
	}

	return {
		FinishReason: {
			STOP: "STOP",
			MAX_TOKENS: "MAX_TOKENS",
		},
		FunctionCallingConfigMode: {
			AUTO: "AUTO",
			NONE: "NONE",
			ANY: "ANY",
			VALIDATED: "VALIDATED",
		},
		GoogleGenAI,
		ResourceScope: {
			COLLECTION: "COLLECTION",
		},
		ThinkingLevel: {
			THINKING_LEVEL_UNSPECIFIED: "THINKING_LEVEL_UNSPECIFIED",
			MINIMAL: "MINIMAL",
			LOW: "LOW",
			MEDIUM: "MEDIUM",
			HIGH: "HIGH",
		},
	};
});

import { stream as streamGoogleGenerativeAi } from "../../../src/api/google/google-generative-ai.ts";
import { convertMessages } from "../../../src/api/google/google-shared.ts";
import { stream as streamGoogleVertex } from "../../../src/api/google/google-vertex.ts";
import { getModel, normalizeContext } from "../../../src/compat.ts";

const SIG_1 = "AAAAAAAAAAAAAAAAAAAAAA==";
const SIG_2 = "BBBBBBBBBBBBBBBBBBBBBB==";

beforeEach(() => {
	googleGenAiMock.streamChunks = [];
});

const initialContext = normalizeContext({
	messages: [{ role: "user", content: "hello", timestamp: Date.now() }],
});

describe("Google streaming signed part boundaries (S03R0-001)", () => {
	const googleModel = getModel("google", "gemini-3-flash-preview");
	const vertexModel = getModel("google-vertex", "gemini-3-flash-preview");

	const adapters = [
		{
			name: "Google Generative AI",
			model: googleModel,
			run: () =>
				streamGoogleGenerativeAi(googleModel, initialContext, {
					apiKey: ["test", "key"].join("-"),
				}).result(),
		},
		{
			name: "Google Vertex",
			model: vertexModel,
			run: () =>
				streamGoogleVertex(vertexModel, initialContext, {
					project: "test-project",
					location: "us-central1",
				}).result(),
		},
	];

	it.each(adapters)("keeps an unsigned text part separate from a trailing empty signed text part for $name", async ({
		model,
		run,
	}) => {
		googleGenAiMock.streamChunks = [
			{ candidates: [{ content: { parts: [{ text: "hello" }] } }] },
			{ candidates: [{ content: { parts: [{ text: "", thoughtSignature: SIG_1 }] }, finishReason: "STOP" }] },
		];

		const assistant = await run();
		expect(assistant.content).toEqual([
			{ type: "text", text: "hello" },
			{ type: "text", text: "", textSignature: SIG_1 },
		]);

		const replayed = convertMessages(
			model,
			normalizeContext({
				messages: [{ role: "user", content: "hello", timestamp: 1 }, assistant],
			}),
		);
		const modelTurn = replayed.find((c) => c.role === "model");
		expect(modelTurn?.parts).toEqual([{ text: "hello" }, { text: "", thoughtSignature: SIG_1 }]);
	});

	it.each(adapters)("keeps consecutive signed text parts and following unsigned parts separate for $name", async ({
		model,
		run,
	}) => {
		googleGenAiMock.streamChunks = [
			{
				candidates: [
					{
						content: {
							parts: [
								{ text: "first", thoughtSignature: SIG_1 },
								{ text: "second", thoughtSignature: SIG_2 },
								{ text: "tail" },
							],
						},
						finishReason: "STOP",
					},
				],
			},
		];

		const assistant = await run();
		expect(assistant.content).toEqual([
			{ type: "text", text: "first", textSignature: SIG_1 },
			{ type: "text", text: "second", textSignature: SIG_2 },
			{ type: "text", text: "tail" },
		]);

		const replayed = convertMessages(
			model,
			normalizeContext({
				messages: [{ role: "user", content: "hello", timestamp: 1 }, assistant],
			}),
		);
		const modelTurn = replayed.find((c) => c.role === "model");
		expect(modelTurn?.parts).toEqual([
			{ text: "first", thoughtSignature: SIG_1 },
			{ text: "second", thoughtSignature: SIG_2 },
			{ text: "tail" },
		]);
	});

	it.each(adapters)("keeps consecutive signed thinking parts separate for $name", async ({ model, run }) => {
		googleGenAiMock.streamChunks = [
			{ candidates: [{ content: { parts: [{ thought: true, text: "step 1", thoughtSignature: SIG_1 }] } }] },
			{
				candidates: [
					{
						content: { parts: [{ thought: true, text: "step 2", thoughtSignature: SIG_2 }] },
						finishReason: "STOP",
					},
				],
			},
		];

		const assistant = await run();
		expect(assistant.content).toEqual([
			{ type: "thinking", thinking: "step 1", thinkingSignature: SIG_1 },
			{ type: "thinking", thinking: "step 2", thinkingSignature: SIG_2 },
		]);

		const replayed = convertMessages(
			model,
			normalizeContext({
				messages: [{ role: "user", content: "hello", timestamp: 1 }, assistant],
			}),
		);
		const modelTurn = replayed.find((c) => c.role === "model");
		expect(modelTurn?.parts).toEqual([
			{ thought: true, text: "step 1", thoughtSignature: SIG_1 },
			{ thought: true, text: "step 2", thoughtSignature: SIG_2 },
		]);
	});

	it.each(adapters)("still coalesces consecutive unsigned text deltas for $name", async ({ run }) => {
		googleGenAiMock.streamChunks = [
			{ candidates: [{ content: { parts: [{ text: "hel" }] } }] },
			{ candidates: [{ content: { parts: [{ text: "lo" }] }, finishReason: "STOP" }] },
		];

		const assistant = await run();
		expect(assistant.content).toEqual([{ type: "text", text: "hello" }]);
	});
});
