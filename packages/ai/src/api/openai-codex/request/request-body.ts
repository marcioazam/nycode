// Codex Responses request body and reasoning-effort resolution.

import type { Model } from "../../../types/model-types.ts";
import type { TranscriptContext } from "../../../types/tools-and-context.ts";
import { prepareResponsesPrompt } from "../../openai/responses/convert-messages.ts";
import {
	buildResponsesOutputSchemaFormat,
	orderResponsesRequestPayload,
} from "../../openai/responses/request-payload.ts";
import type { OpenAICodexResponsesOptions, RequestBody } from "../codex-types.ts";

export const CODEX_TOOL_CALL_PROVIDERS = new Set(["openai", "openai-codex", "opencode"]);

// The Responses API rejects max_output_tokens below 16: https://github.com/earendil-works/pi/issues/6265
const MIN_OUTPUT_TOKENS = 16;

/** Effort to send in configuration_update items, or undefined to send it as reasoning.effort. */
export function getConfigurationUpdateEffort(
	model: Model<"openai-codex-responses">,
	options: OpenAICodexResponsesOptions | undefined,
): string | undefined {
	if (!model.compat?.supportsMidConvoEffort || options?.reasoningEffort === undefined) return undefined;
	return resolveReasoningEffort(model, options.reasoningEffort) ?? undefined;
}

/** Provider-native effort for a requested level; null when the model takes no reasoning field for it. */
function resolveReasoningEffort(
	model: Model<"openai-codex-responses">,
	reasoningEffort: NonNullable<OpenAICodexResponsesOptions["reasoningEffort"]>,
): string | null {
	if (reasoningEffort === "none") {
		return model.thinkingLevelMap?.off === undefined ? "none" : model.thinkingLevelMap.off;
	}
	return model.thinkingLevelMap?.[reasoningEffort] ?? reasoningEffort;
}

export function buildRequestBody(
	model: Model<"openai-codex-responses">,
	context: TranscriptContext,
	options: OpenAICodexResponsesOptions | undefined,
	cacheSessionId: string | undefined,
	grammarToolInputProperties: ReadonlyMap<string, string>,
	configurationUpdateEffort: string | undefined,
): RequestBody {
	const supportsStrictMode = model.compat?.supportsStrictMode ?? true;
	const supportsOpenAIGrammarTools = model.compat?.supportsOpenAIGrammarTools ?? false;
	const supportsAdditionalTools = model.compat?.supportsAdditionalTools ?? false;
	const supportsToolSearch = model.compat?.supportsToolSearch ?? false;
	// Keep the system prompt in a leading developer item, not top-level instructions: GPT-6.2+
	// appends instructions after input, preventing cache reuse across turns (#12273).
	// On the Codex backend, medium + a high update can reason less than request-level high (#12361).
	// Pin the initial effort instead. The public OpenAI Responses API was not implicated.
	const { input, requestTools, requestEffortBaseline } = prepareResponsesPrompt(
		model,
		context,
		CODEX_TOOL_CALL_PROVIDERS,
		{
			grammarToolInputProperties,
			supportsMidConvoSystemMessages: model.compat?.supportsMidConvoSystemMessages ?? false,
			supportsAdditionalTools,
			supportsToolSearch,
			toolOptions: { strict: null, supportsStrictMode, supportsOpenAIGrammarTools },
			...(configurationUpdateEffort === undefined ? {} : { configurationUpdateEffort }),
			effortBaseline: "initial",
		},
	);

	const body: RequestBody = {
		model: model.id,
		store: false,
		stream: true,
		input,
		text: {
			verbosity: options?.textVerbosity || "low",
			...(options?.outputSchema ? { format: buildResponsesOutputSchemaFormat(options.outputSchema) } : {}),
		},
		include: ["reasoning.encrypted_content"],
		...(cacheSessionId === undefined ? {} : { prompt_cache_key: cacheSessionId }),
		tool_choice: options?.toolChoice ?? "auto",
		parallel_tool_calls: true,
	};

	if (options?.maxTokens && (model.compat?.supportsMaxOutputTokens ?? true)) {
		body.max_output_tokens = Math.max(options.maxTokens, MIN_OUTPUT_TOKENS);
	}

	if (options?.temperature !== undefined) {
		body.temperature = options.temperature;
	}

	if (options?.serviceTier !== undefined) {
		body.service_tier = options.serviceTier;
	}

	if (requestTools.length > 0) body.tools = requestTools;

	if (options?.reasoningEffort !== undefined) {
		const effort = requestEffortBaseline ?? resolveReasoningEffort(model, options.reasoningEffort);
		if (effort !== null) {
			body.reasoning = {
				effort,
				summary: options.reasoningSummary ?? "auto",
			};
		}
	} else if (model.reasoning && model.thinkingLevelMap?.off !== null) {
		body.reasoning = { effort: model.thinkingLevelMap?.off ?? "none" };
	}

	return orderResponsesRequestPayload(body);
}
