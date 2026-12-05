import type { OpenAICompletionsCompat } from "../../../src/providers/models/compat-schema.ts";
import type { ThinkingLevelMap } from "../../../src/providers/models/model-schema.ts";
import type { Model } from "../../../src/types/model-types.ts";
import { addMissing, defineProvider, modelsDevClassifiers, modelsDevModels } from "../../define.ts";
import { getEffortThinkingLevelMap } from "../../reasoning.ts";

const BASE_COMPAT: OpenAICompletionsCompat = {
	supportsStore: false,
	supportsReasoningEffort: false,
	supportsUsageInStreaming: true,
	maxTokensField: "max_tokens",
	supportsStrictMode: true,
	// Baseten automatic prompt caching needs session affinity so related
	// requests land on the same replica. See:
	// https://docs.baseten.co/inference/model-apis/pricing-and-limits
	sendSessionAffinityHeaders: true,
	supportsLongCacheRetention: false,
};
const REASONING_EFFORT_COMPAT: OpenAICompletionsCompat = {
	...BASE_COMPAT,
	supportsReasoningEffort: true,
	thinkingFormat: "openai",
};
const TOGGLE_REASONING_COMPAT: OpenAICompletionsCompat = {
	...BASE_COMPAT,
	thinkingFormat: "baseten",
	chatTemplateArgs: { enable_thinking: { $var: "thinking.enabled" } },
};
const TOGGLE_REASONING_EFFORT_COMPAT: OpenAICompletionsCompat = {
	...REASONING_EFFORT_COMPAT,
	thinkingFormat: "baseten",
	chatTemplateArgs: { enable_thinking: { $var: "thinking.enabled" } },
};
const TOGGLE_LEVELS: ThinkingLevelMap = {
	off: "off",
	minimal: null,
	low: null,
	medium: null,
	high: "high",
	xhigh: null,
	max: null,
};
const GLM_52_LEVELS: ThinkingLevelMap = {
	off: "none",
	minimal: null,
	low: null,
	medium: null,
	high: "high",
	xhigh: null,
	max: "max",
};
const GLM_52_MODEL_IDS = new Set(["zai-org/GLM-5.2", "zai-org/GLM-5.2-Fast"]);
const GLM_52_FAST_FALLBACK: Model<"openai-completions"> = {
	id: "zai-org/GLM-5.2-Fast",
	name: "GLM 5.2 Fast",
	api: "openai-completions",
	provider: "baseten",
	baseUrl: "https://inference.baseten.co/v1",
	reasoning: true,
	input: ["text"],
	cost: { input: 1.4, output: 4.4, cacheRead: 0.14, cacheWrite: 0 },
	contextWindow: 1048576,
	maxTokens: 262144,
	thinkingLevelMap: GLM_52_LEVELS,
	compat: TOGGLE_REASONING_EFFORT_COMPAT,
};

export default defineProvider({
	id: "baseten",
	models: (ctx) =>
		addMissing(
			modelsDevModels(ctx, "baseten", {
				api: "openai-completions",
				baseUrl: "https://inference.baseten.co/v1",
				skipDeprecated: true,
				recordReasoning: false,
				map: (model, source) => {
					const options = source.reasoningOptions ?? [];
					const isGlm52 = GLM_52_MODEL_IDS.has(model.id);
					const supportsToggle = isGlm52 || options.some((option) => option.type === "toggle");
					const supportsEffort = isGlm52 || options.some((option) => option.type === "effort");
					const compat =
						supportsToggle && supportsEffort
							? TOGGLE_REASONING_EFFORT_COMPAT
							: supportsToggle
								? TOGGLE_REASONING_COMPAT
								: supportsEffort
									? REASONING_EFFORT_COMPAT
									: BASE_COMPAT;
					const thinkingLevelMap = isGlm52
						? GLM_52_LEVELS
						: supportsToggle
							? TOGGLE_LEVELS
							: getEffortThinkingLevelMap(options);
					return {
						...model,
						...(thinkingLevelMap ? { thinkingLevelMap } : {}),
						// Baseten's GLM-5.2 endpoints are text-only despite models.dev reporting image input.
						input: !isGlm52 && source.imageInput ? ["text", "image"] : ["text"],
						compat,
					};
				},
			}),
			[structuredClone(GLM_52_FAST_FALLBACK)],
		),
	// Baseten's decision models, on its TypeSafe-compatible System One endpoint. Images go into the
	// state as data URL parts. https://docs.baseten.co/reference/inference-api/system-one
	classifiers: (ctx) =>
		modelsDevClassifiers(ctx, "baseten", {
			api: "typesafe-system-one",
			protocol: "systemone",
			compat: { imageInput: "state-image-urls", sendImageOptInHeader: false },
		}),
	compat: { "openai-completions": { supportsStrictMode: true } },
});
