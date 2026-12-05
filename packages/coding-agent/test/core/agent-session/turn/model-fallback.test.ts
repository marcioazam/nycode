import type { Api, AssistantMessage, Model } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import {
	decideModelFallback,
	isOverloadFallbackError,
	isRecoverableRefusal,
	resolveDefaultRefusalFallback,
	resolveFallbackPattern,
} from "../../../../src/core/agent-session/turn/model-fallback.ts";

function makeModel(provider: string, id: string, contextWindow = 200_000): Model<Api> {
	return {
		id,
		name: id,
		api: "anthropic-messages",
		provider,
		baseUrl: "https://api.anthropic.com",
		reasoning: true,
		input: ["text"],
		cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		contextWindow,
		maxTokens: 16_384,
	};
}

function makeAssistantMessage(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-opus-5",
		usage: {
			input: 100,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 100,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "error",
		timestamp: 1,
		...overrides,
	};
}

const opus5 = makeModel("anthropic", "claude-opus-5");
const fable52 = makeModel("anthropic", "claude-fable-5-2");
const mythos = makeModel("anthropic", "claude-mythos-preview");
const sonnet45Dated = makeModel("anthropic", "claude-sonnet-4-5-20250929");
const sonnet45 = makeModel("anthropic", "claude-sonnet-4-5");
const sonnet46 = makeModel("anthropic", "claude-sonnet-4-6");
const sonnet55 = makeModel("anthropic", "claude-sonnet-5-5");
const haiku45 = makeModel("anthropic", "claude-haiku-4-5");
const gptModel = makeModel("openai", "gpt-5.4");

describe("model-fallback", () => {
	describe("refusal and sensitive fallback", () => {
		it("falls back to latest Anthropic claude-sonnet-* for Opus/Mythos/Fable refusal when unconfigured", () => {
			const available = [opus5, fable52, mythos, sonnet45Dated, sonnet45, sonnet46, sonnet55, haiku45];
			const msg = makeAssistantMessage({
				rawStopReason: "refusal",
				stopDetails: { type: "refusal", category: "cyber", explanation: "Blocked by cyber safeguards" },
				errorMessage: "Blocked by cyber safeguards",
			});

			for (const currentModel of [opus5, fable52, mythos]) {
				const decision = decideModelFallback({
					currentModel,
					message: msg,
					refusalPolicy: "turn",
					availableModels: available,
					alreadyFellBackThisTurn: false,
					env: {},
				});
				expect(decision).toEqual({
					kind: "switch",
					target: sonnet55,
					reason: "refusal",
					scope: "turn",
					refusalCategory: "cyber",
				});
			}
		});

		it("prefers non-dated alias over dated snapshot at the same version", () => {
			const target = resolveDefaultRefusalFallback(opus5, [opus5, sonnet45Dated, sonnet45]);
			expect(target).toBe(sonnet45);
		});

		it("handles sensitive stop reason with session scope and explicit refusalTargetPattern", () => {
			const msg = makeAssistantMessage({
				rawStopReason: "sensitive",
				errorMessage: "Provider stopped with: sensitive",
			});
			const decision = decideModelFallback({
				currentModel: opus5,
				message: msg,
				refusalPolicy: "session",
				refusalTargetPattern: "anthropic/claude-sonnet-4-6",
				availableModels: [opus5, sonnet46, sonnet55],
				alreadyFellBackThisTurn: false,
				env: {},
			});
			expect(decision).toEqual({
				kind: "switch",
				target: sonnet46,
				reason: "sensitive",
				scope: "session",
				refusalCategory: null,
			});
		});

		it("uses configuredFallback on refusal when refusalTargetPattern is omitted", () => {
			const msg = makeAssistantMessage({
				rawStopReason: "refusal",
				stopDetails: { type: "refusal", category: "cyber", explanation: "blocked" },
			});
			const decision = decideModelFallback({
				currentModel: sonnet55,
				message: msg,
				configuredFallback: sonnet46,
				refusalPolicy: "session",
				availableModels: [sonnet55, sonnet46],
				alreadyFellBackThisTurn: false,
				env: {},
			});
			expect(decision).toEqual({
				kind: "switch",
				target: sonnet46,
				reason: "refusal",
				scope: "session",
				refusalCategory: "cyber",
			});
		});

		it("respects refusalPolicy: off and NYCODE_REFUSAL_FALLBACK=0", () => {
			const msg = makeAssistantMessage({ rawStopReason: "refusal" });
			expect(
				decideModelFallback({
					currentModel: opus5,
					message: msg,
					refusalPolicy: "off",
					availableModels: [opus5, sonnet46],
					alreadyFellBackThisTurn: false,
					env: {},
				}),
			).toEqual({ kind: "none" });

			expect(
				decideModelFallback({
					currentModel: opus5,
					message: msg,
					refusalPolicy: "turn",
					availableModels: [opus5, sonnet46],
					alreadyFellBackThisTurn: false,
					env: { NYCODE_REFUSAL_FALLBACK: "0" },
				}),
			).toEqual({ kind: "none" });
		});
	});

	describe("overload fallback", () => {
		it("switches to configuredFallback for 0-delta 529/overloaded errors with turn scope", () => {
			for (const errorMessage of [
				"HTTP 529 overloaded_error",
				"HTTP 529",
				"503 Service temporarily unavailable",
				"429 rate limit exceeded",
			]) {
				const decision = decideModelFallback({
					currentModel: opus5,
					message: makeAssistantMessage({ errorMessage }),
					configuredFallback: sonnet46,
					refusalPolicy: "off",
					availableModels: [opus5, sonnet46],
					alreadyFellBackThisTurn: false,
					env: {},
				});
				expect(decision).toEqual({
					kind: "switch",
					target: sonnet46,
					reason: "overload",
					scope: "turn",
				});
			}
		});

		it("does NOT fall back on overload when partial output already streamed", () => {
			const msg = makeAssistantMessage({
				errorMessage: "529 overloaded_error",
				content: [{ type: "text", text: "partial answer" }],
			});
			expect(isOverloadFallbackError(msg, opus5.contextWindow)).toBe(false);
			expect(
				decideModelFallback({
					currentModel: opus5,
					message: msg,
					configuredFallback: sonnet46,
					refusalPolicy: "turn",
					availableModels: [opus5, sonnet46],
					alreadyFellBackThisTurn: false,
					env: {},
				}),
			).toEqual({ kind: "none" });
		});

		it("does NOT fall back on context overflow, auth errors, or without configuredFallback", () => {
			const overflowMsg = makeAssistantMessage({
				errorMessage: "prompt is too long: 210000 tokens > 200000 maximum",
			});
			const authMsg = makeAssistantMessage({ errorMessage: "401 unauthorized invalid api key" });
			const overloadMsg = makeAssistantMessage({ errorMessage: "529 overloaded_error" });

			for (const message of [overflowMsg, authMsg]) {
				expect(
					decideModelFallback({
						currentModel: opus5,
						message,
						configuredFallback: sonnet46,
						refusalPolicy: "turn",
						availableModels: [opus5, sonnet46],
						alreadyFellBackThisTurn: false,
						env: {},
					}),
				).toEqual({ kind: "none" });
			}

			expect(
				decideModelFallback({
					currentModel: opus5,
					message: overloadMsg,
					refusalPolicy: "turn",
					availableModels: [opus5, sonnet46],
					alreadyFellBackThisTurn: false,
					env: {},
				}),
			).toEqual({ kind: "none" });
		});
	});

	describe("safety guardrails", () => {
		it("never falls back more than once per turn, on aborted, or after a toolCall", () => {
			const refusal = makeAssistantMessage({ rawStopReason: "refusal" });
			expect(
				decideModelFallback({
					currentModel: opus5,
					message: refusal,
					configuredFallback: sonnet46,
					refusalPolicy: "turn",
					availableModels: [opus5, sonnet46],
					alreadyFellBackThisTurn: true,
					env: {},
				}),
			).toEqual({ kind: "none" });

			expect(
				decideModelFallback({
					currentModel: opus5,
					message: makeAssistantMessage({ stopReason: "aborted", rawStopReason: "refusal" }),
					configuredFallback: sonnet46,
					refusalPolicy: "turn",
					availableModels: [opus5, sonnet46],
					alreadyFellBackThisTurn: false,
					env: {},
				}),
			).toEqual({ kind: "none" });

			const withToolCall = makeAssistantMessage({
				rawStopReason: "refusal",
				content: [{ type: "toolCall", id: "tc_1", name: "bash", arguments: {} }],
			});
			expect(isRecoverableRefusal(withToolCall)).toBe(false);
			expect(
				decideModelFallback({
					currentModel: opus5,
					message: withToolCall,
					configuredFallback: sonnet46,
					refusalPolicy: "turn",
					availableModels: [opus5, sonnet46],
					alreadyFellBackThisTurn: false,
					env: {},
				}),
			).toEqual({ kind: "none" });
		});

		it("enforces NYCODE_MODEL_LOCK (allowing permitted candidates, blocking disallowed ones, failing closed on invalid JSON)", () => {
			const refusal = makeAssistantMessage({ rawStopReason: "refusal" });
			const lockOnlySonnet46 = JSON.stringify({
				version: 1,
				models: { "anthropic/claude-opus-5": ["high"], "anthropic/claude-sonnet-4-6": ["high"] },
			});
			// sonnet55 is blocked by lock, so default refusal picks sonnet46 instead!
			const allowed = decideModelFallback({
				currentModel: opus5,
				message: refusal,
				refusalPolicy: "turn",
				availableModels: [opus5, sonnet55, sonnet46],
				alreadyFellBackThisTurn: false,
				env: { NYCODE_MODEL_LOCK: lockOnlySonnet46 },
			});
			expect(allowed).toEqual({
				kind: "switch",
				target: sonnet46,
				reason: "refusal",
				scope: "turn",
				refusalCategory: null,
			});

			// Configured overload fallback not in lock -> none
			const blocked = decideModelFallback({
				currentModel: opus5,
				message: makeAssistantMessage({ errorMessage: "529 overloaded_error" }),
				configuredFallback: sonnet55,
				refusalPolicy: "off",
				availableModels: [opus5, sonnet55, sonnet46],
				alreadyFellBackThisTurn: false,
				env: { NYCODE_MODEL_LOCK: lockOnlySonnet46 },
			});
			expect(blocked).toEqual({ kind: "none" });

			// Invalid NYCODE_MODEL_LOCK -> fail closed
			const invalid = decideModelFallback({
				currentModel: opus5,
				message: refusal,
				configuredFallback: sonnet46,
				refusalPolicy: "turn",
				availableModels: [opus5, sonnet46],
				alreadyFellBackThisTurn: false,
				env: { NYCODE_MODEL_LOCK: "{not-json" },
			});
			expect(invalid).toEqual({ kind: "none" });
		});

		it("skips candidates whose contextWindow cannot hold current contextTokens and never switches to same model", () => {
			const smallSonnet = makeModel("anthropic", "claude-sonnet-4-6", 50_000);
			expect(
				decideModelFallback({
					currentModel: opus5,
					message: makeAssistantMessage({ rawStopReason: "refusal" }),
					configuredFallback: smallSonnet,
					refusalPolicy: "turn",
					availableModels: [opus5, smallSonnet],
					alreadyFellBackThisTurn: false,
					contextTokens: 80_000,
					env: {},
				}),
			).toEqual({ kind: "none" });

			expect(
				decideModelFallback({
					currentModel: opus5,
					message: makeAssistantMessage({ errorMessage: "529 overloaded_error" }),
					configuredFallback: opus5,
					refusalPolicy: "off",
					availableModels: [opus5],
					alreadyFellBackThisTurn: false,
					env: {},
				}),
			).toEqual({ kind: "none" });
		});

		it("resolves fallback patterns across provider/id, exact id, and substring", () => {
			const models = [opus5, sonnet46, sonnet55, gptModel];
			expect(resolveFallbackPattern("openai/gpt-5.4", models, "anthropic")).toBe(gptModel);
			expect(resolveFallbackPattern("claude-sonnet-4-6", models, "anthropic")).toBe(sonnet46);
			expect(resolveFallbackPattern("sonnet", models, "anthropic")).toBe(sonnet55);
			expect(resolveFallbackPattern("  ", models, "anthropic")).toBeUndefined();
		});
	});
});
