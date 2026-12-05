import { clampThinkingLevel } from "../models/models.ts";
import type { ModelThinkingLevel, ThinkingLevel } from "../providers/models/model-schema.ts";
import type { Api, Model } from "../types/model-types.ts";
import type { SamplingParams, SimpleStreamOptions, StreamOptions, ThinkingBudgets } from "../types/request-options.ts";
import type { TranscriptContext } from "../types/tools-and-context.ts";
import { estimateContextTokens } from "../utils/usage/estimate.ts";

const CONTEXT_SAFETY_TOKENS = 4096;
// OpenRouter counts the input with its own tokenizer and rejects input + max_tokens above the
// window before routing. It counted prose up to 12% above the provider's count (#10497).
const CONTEXT_SAFETY_RATIO = 0.15;
// The 15% margin is kept only while it leaves at least this much output. Otherwise (a nearly full
// large window, or any small window such as a 32k local model) only the fixed margin is kept, and
// output is capped at this size so an OpenRouter overcount still fits for a while before compaction.
const MIN_OUTPUT_WITH_RATIO_MARGIN = 32768;
const MIN_MAX_TOKENS = 1;
// Anthropic and Bedrock reject budget-based thinking below this budget.
export const MIN_THINKING_BUDGET_TOKENS = 1024;

/** Fit maxTokens into the context window, leaving room for the input being counted higher than estimated. */
export function clampMaxTokensToContext(model: Model<Api>, context: TranscriptContext, maxTokens: number): number {
	if (maxTokens <= 0) return 0;
	if (model.contextWindow <= 0) return Math.max(MIN_MAX_TOKENS, maxTokens);
	const input = estimateContextTokens(context).tokens;
	const margin = Math.max(CONTEXT_SAFETY_TOKENS, Math.ceil(input * CONTEXT_SAFETY_RATIO));
	let room = model.contextWindow - input - margin;
	if (room < MIN_OUTPUT_WITH_RATIO_MARGIN) {
		room = Math.min(MIN_OUTPUT_WITH_RATIO_MARGIN, model.contextWindow - input - CONTEXT_SAFETY_TOKENS);
	}
	return Math.min(maxTokens, Math.max(MIN_MAX_TOKENS, room));
}

/** Output budget of one request after fitting it into the remaining context window. */
export type OutputFit =
	| { kind: "plain"; maxTokens: number }
	| { kind: "thinking"; maxTokens: number; thinkingBudgetTokens: number }
	// The window leaves no room for a valid thinking budget plus an answer: send the request without
	// thinking instead of a budget the provider rejects with HTTP 400.
	| { kind: "thinking-dropped"; maxTokens: number };

/**
 * Fit `requestedMaxTokens` into the context window (same margin as `clampMaxTokensToContext`) and,
 * when a thinking budget is given, shrink it so `MIN_ANSWER_TOKENS` stay for the answer.
 */
export function fitOutputTokensToContextWindow(
	model: Model<Api>,
	context: TranscriptContext,
	requestedMaxTokens: number,
	thinkingBudgetTokens?: number,
): OutputFit {
	const maxTokens = clampMaxTokensToContext(model, context, requestedMaxTokens);
	if (thinkingBudgetTokens === undefined) return { kind: "plain", maxTokens };
	const budget = Math.min(thinkingBudgetTokens, maxTokens - MIN_ANSWER_TOKENS);
	if (budget < MIN_THINKING_BUDGET_TOKENS) return { kind: "thinking-dropped", maxTokens };
	return { kind: "thinking", maxTokens, thinkingBudgetTokens: budget };
}

export function resolveSamplingParams(
	model: Model<Api>,
	thinkingLevel: ModelThinkingLevel,
	requestParams?: SamplingParams,
): SamplingParams | undefined {
	const effectiveThinkingLevel = clampThinkingLevel(model, thinkingLevel);
	const thinkingLevelParams = model.samplingParamsByThinkingLevel?.[effectiveThinkingLevel];
	return model.samplingParams || thinkingLevelParams || requestParams
		? { ...model.samplingParams, ...thinkingLevelParams, ...requestParams }
		: undefined;
}

export function buildBaseOptions(
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
	apiKey?: string,
): StreamOptions {
	const simpleOptions: SimpleStreamOptions = options ?? {};
	// The simple-only fields are consumed by each adapter itself and are not part of StreamOptions. Rest keeps an
	// absent key absent, which `exactOptionalPropertyTypes` and later spreads over defaults depend on.
	const {
		toolChoice: _toolChoice,
		reasoning,
		deferred: _deferred,
		thinkingBudgets: _thinkingBudgets,
		fallbackModels: _fallbackModels,
		contextManagement: _contextManagement,
		...streamOptions
	} = simpleOptions;
	const samplingParams = resolveSamplingParams(model, reasoning ?? "off", simpleOptions.samplingParams);
	const resolvedApiKey = apiKey || simpleOptions.apiKey;
	return {
		...streamOptions,
		...(samplingParams === undefined ? {} : { samplingParams }),
		maxTokens: fitOutputTokensToContextWindow(model, context, simpleOptions.maxTokens ?? model.maxTokens).maxTokens,
		...(resolvedApiKey === undefined ? {} : { apiKey: resolvedApiKey }),
	};
}

/** Tokens always left for the answer when a thinking budget shares the response ceiling. */
export const MIN_ANSWER_TOKENS = 1024;

export const DEFAULT_THINKING_BUDGETS: Required<ThinkingBudgets> = {
	minimal: 1024,
	low: 2048,
	medium: 8192,
	high: 16384,
};

export function clampReasoning(effort: ThinkingLevel): Exclude<ThinkingLevel, "xhigh" | "max">;
export function clampReasoning(effort: ThinkingLevel | undefined): Exclude<ThinkingLevel, "xhigh" | "max"> | undefined;
export function clampReasoning(effort: ThinkingLevel | undefined): Exclude<ThinkingLevel, "xhigh" | "max"> | undefined {
	return effort === "xhigh" || effort === "max" ? "high" : effort;
}

export function thinkingBudgetForLevel(reasoningLevel: ThinkingLevel, customBudgets?: ThinkingBudgets): number {
	const level = clampReasoning(reasoningLevel);
	// `??` and not a spread: a custom level explicitly set to undefined falls back to its default.
	return customBudgets?.[level] ?? DEFAULT_THINKING_BUDGETS[level];
}

/** Cap a thinking budget so at least MIN_ANSWER_TOKENS remain under a shared response ceiling. */
export function clampThinkingBudgetToAnswerRoom(thinkingBudget: number, ceiling: number): number {
	return Math.min(thinkingBudget, Math.max(0, ceiling - MIN_ANSWER_TOKENS));
}

export function adjustMaxTokensForThinking(
	// Undefined means no explicit caller cap. Use the model cap and fit thinking inside it.
	baseMaxTokens: number | undefined,
	modelMaxTokens: number,
	reasoningLevel: ThinkingLevel,
	customBudgets?: ThinkingBudgets,
): { maxTokens: number; thinkingBudget: number } {
	let thinkingBudget = thinkingBudgetForLevel(reasoningLevel, customBudgets);
	const maxTokens =
		baseMaxTokens === undefined ? modelMaxTokens : Math.min(baseMaxTokens + thinkingBudget, modelMaxTokens);

	if (maxTokens <= thinkingBudget) {
		thinkingBudget = clampThinkingBudgetToAnswerRoom(thinkingBudget, maxTokens);
	}

	return { maxTokens, thinkingBudget };
}
