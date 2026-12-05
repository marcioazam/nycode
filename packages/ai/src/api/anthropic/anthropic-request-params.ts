// Anthropic Messages request building: options, compat, cache control, beta features and the request body.

import type Anthropic from "@anthropic-ai/sdk";
import type {
	BetaTool,
	BetaCacheControlEphemeral as CacheControlEphemeral,
	MessageCreateParamsStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import { ANTHROPIC_MODELS } from "../../providers/models/labs/anthropic.models.ts";
import type { CacheRetention } from "../../providers/models/model-schema.ts";
import type { AnthropicContextManagementConfig } from "../../types/anthropic-context-management.ts";
import type { Api, Model } from "../../types/model-types.ts";
import type { ProviderEnv, StreamOptions } from "../../types/request-options.ts";
import type { Tool } from "../../types/tools-and-context.ts";
import { baseUrlHostIs } from "../../utils/http/host.ts";
import { getProviderEnvValue } from "../../utils/provider-env.ts";
import { sanitizeSurrogates } from "../../utils/text/sanitize-unicode.ts";
import { getSystemMessageText } from "../../utils/text/text.ts";
import { getCurrentTools, getInitialSystemMessage, type TranscriptContext } from "../../utils/transcript.ts";
import { prefersJsonSchemaStrictSampling } from "../constrained-sampling.ts";
import { transformMessages } from "../transform-messages.ts";
import {
	buildContextManagementParam,
	COMPACT_BETA_V1,
	CONTEXT_MANAGEMENT_BETA,
} from "./anthropic-context-management.ts";
import {
	ANTHROPIC_MAX_CACHE_BREAKPOINTS,
	type AnthropicEffort,
	buildAnthropicSystemBlocks,
	convertMessages,
	convertTools,
	insertThinkingLevelMessages,
	normalizeToolCallId,
} from "./anthropic-convert.ts";

/**
 * Resolve cache retention preference.
 * Defaults to "short" and uses NYCODE_CACHE_RETENTION for backward compatibility.
 */
export function resolveCacheRetention(cacheRetention?: CacheRetention, env?: ProviderEnv): CacheRetention {
	if (cacheRetention) {
		return cacheRetention;
	}
	if (getProviderEnvValue("NYCODE_CACHE_RETENTION", env) === "long") {
		return "long";
	}
	return "short";
}

function getCacheControl(
	model: Model<"anthropic-messages">,
	cacheRetention?: CacheRetention,
	env?: ProviderEnv,
): { retention: CacheRetention; cacheControl?: CacheControlEphemeral } {
	const retention = resolveCacheRetention(cacheRetention, env);
	if (retention === "none") {
		return { retention };
	}
	const ttl = retention === "long" && getAnthropicCompat(model).supportsLongCacheRetention ? "1h" : undefined;
	return {
		retention,
		cacheControl: { type: "ephemeral", ...(ttl && { ttl }) },
	};
}

export type AnthropicThinkingDisplay = "summarized" | "omitted";

const FINE_GRAINED_TOOL_STREAMING_BETA = "fine-grained-tool-streaming-2025-05-14";

const INTERLEAVED_THINKING_BETA = "interleaved-thinking-2025-05-14";

const SERVER_SIDE_FALLBACK_BETA = "server-side-fallback-2026-07-01";

const MID_CONVERSATION_OUTPUT_CONFIG_BETA = "mid-conversation-output-config-2026-07-01";

const THINKING_BINDING_CONTROLS_BETA = "thinking-binding-controls-2026-08-01";

const INLINE_TOOLS_BETA = "inline-tools-2026-09-15";

const MESSAGE_THREADS_BETA = "message-threads-2026-08-12";

/**
 * Stable deferred tool declared whenever native tool changes are in use. Anthropic adds
 * hidden prompt scaffolding for mid-conversation tool changes; declaring this placeholder
 * from the first request keeps that scaffolding in the cached prefix, so the first tool
 * change does not invalidate the cache (measured: full miss without it). It is never
 * activated and the model cannot see it.
 */
const DEFERRED_TOOL_PLACEHOLDER: BetaTool = {
	name: "__nycode_deferred_placeholder__",
	description: "Reserved placeholder. Never available. Never call this.",
	input_schema: { type: "object", properties: {}, required: [] },
	defer_loading: true,
};

function collectFallbackModels(model: Model<"anthropic-messages">, options?: AnthropicOptions): string[] {
	const seen = new Set<string>();
	const ids: string[] = [];
	const push = (id: string | undefined): void => {
		const trimmed = id?.trim();
		if (!trimmed || trimmed === model.id || seen.has(trimmed)) return;
		seen.add(trimmed);
		ids.push(trimmed);
	};
	for (const fallback of model.compat?.allowedFallbackModels ?? []) {
		push(fallback.model);
	}
	for (const id of options?.fallbackModels ?? []) {
		push(id);
	}
	return ids;
}

function shouldUseServerSideFallbackBeta(model: Model<"anthropic-messages">, options?: AnthropicOptions): boolean {
	return collectFallbackModels(model, options).length > 0;
}

export function resolveEffectivePricingModel(
	model: Model<"anthropic-messages">,
	responseModel: string | undefined,
	options?: AnthropicOptions,
): Model<"anthropic-messages"> {
	if (!responseModel || responseModel === model.id) return model;
	const allowedFallbackCost = model.compat?.allowedFallbackModels?.find(
		(fallback) => fallback.provider === model.provider && fallback.model === responseModel,
	)?.cost;
	if (allowedFallbackCost) {
		return { ...model, id: responseModel, cost: allowedFallbackCost };
	}
	if (options?.fallbackModels?.includes(responseModel)) {
		const catalogModel = (ANTHROPIC_MODELS as Record<string, Model<Api> | undefined>)[responseModel];
		if (catalogModel?.cost) {
			return { ...model, id: responseModel, cost: catalogModel.cost };
		}
	}
	return model;
}

export function getAnthropicCompat(model: Model<"anthropic-messages">) {
	const isOpenRouter = model.provider === "openrouter" || baseUrlHostIs(model.baseUrl, "openrouter.ai");
	return {
		supportsEagerToolInputStreaming: model.compat?.supportsEagerToolInputStreaming ?? true,
		supportsLongCacheRetention: model.compat?.supportsLongCacheRetention ?? true,
		sendSessionAffinityHeaders: model.compat?.sendSessionAffinityHeaders ?? isOpenRouter,
		sessionAffinityFormat: model.compat?.sessionAffinityFormat ?? (isOpenRouter ? "openrouter" : undefined),
		supportsCacheControlOnTools: model.compat?.supportsCacheControlOnTools ?? true,
		supportsTemperature: model.compat?.supportsTemperature ?? true,
		allowEmptySignature: model.compat?.allowEmptySignature ?? false,
		supportsStrictTools: model.compat?.supportsStrictTools ?? false,
		supportsMidConvoSystemMessages: model.compat?.supportsMidConvoSystemMessages ?? false,
		supportsMidConvoToolChanges: model.compat?.supportsMidConvoToolChanges ?? false,
		// Gateways that drop unknown request fields would silently turn a `continue` into a request
		// without the earlier conversation, so the default is limited to Anthropic's own endpoint.
		// Widen or remove this restriction once proxies generally forward the `thread` field.
		supportsMessageThreads: model.compat?.supportsMessageThreads ?? baseUrlHostIs(model.baseUrl, "api.anthropic.com"),
	};
}

export interface AnthropicOptions extends StreamOptions {
	/**
	 * Enable extended thinking.
	 * For adaptive thinking models: the model decides when/how much to think.
	 * For older models: uses budget-based thinking with thinkingBudgetTokens.
	 * Default: undefined (thinking is omitted unless `streamSimple()` maps
	 * a simple reasoning level to this option, or callers set it explicitly).
	 */
	thinkingEnabled?: boolean;
	/**
	 * Token budget for extended thinking (older models only).
	 * Ignored for adaptive thinking models.
	 * Default: 1024 when `thinkingEnabled` is true and no budget is provided.
	 */
	thinkingBudgetTokens?: number;
	/**
	 * Effort level for adaptive thinking models.
	 * Controls how much thinking Claude allocates:
	 * - "max": Always thinks with no constraints (Opus 4.6 only)
	 * - "xhigh": Highest reasoning level (Opus 4.7+, Fable 5)
	 * - "high": Always thinks, deep reasoning
	 * - "medium": Moderate thinking, may skip for simple queries
	 * - "low": Minimal thinking, skips for simple tasks
	 * Ignored for older models.
	 * Default: omitted unless `streamSimple()` maps a simple reasoning
	 * level to this option.
	 */
	effort?: AnthropicEffort;
	/**
	 * Controls how thinking content is returned in API responses.
	 * - "summarized": Thinking blocks contain summarized thinking text.
	 * - "omitted": Thinking blocks return an empty thinking field; the encrypted
	 *   signature still travels back for multi-turn continuity. Use for faster
	 *   time-to-first-text-token when your UI does not surface thinking.
	 *
	 * Note: Anthropic's API default for Claude Opus 4.7 and Claude Mythos Preview
	 * is "omitted". We default to "summarized" here to keep behavior consistent
	 * with older Claude 4 models. Set this explicitly to "omitted" to opt in.
	 * Default: "summarized" when thinking is enabled.
	 */
	thinkingDisplay?: AnthropicThinkingDisplay;
	/**
	 * Whether to request the interleaved thinking beta header for non-adaptive
	 * thinking models. Adaptive thinking models have interleaved thinking built in,
	 * so the header is skipped for them regardless of this setting.
	 * Default: true.
	 */
	interleavedThinking?: boolean;
	/**
	 * Anthropic tool choice behavior. String values map to Anthropic's built-in
	 * choices; `{ type: "tool", name }` forces a specific tool.
	 * Default: omitted (Anthropic default behavior, currently equivalent to auto).
	 */
	toolChoice?: "auto" | "any" | "none" | { type: "tool"; name: string };
	/**
	 * Optional server-side fallback model IDs sent via Anthropic's `fallbacks` parameter
	 * (merged with `model.compat?.allowedFallbackModels`, deduplicated, excluding `model.id`).
	 */
	fallbackModels?: string[];
	/**
	 * Optional server-side context editing configuration (`context-management-2025-06-27`).
	 */
	contextManagement?: AnthropicContextManagementConfig;
	/**
	 * Pre-built Anthropic client instance. When provided, skips internal client
	 * construction entirely. Use this to inject alternative SDK clients such as
	 * `AnthropicVertex` that shares the same messaging API.
	 */
	client?: Anthropic;
}

interface BetaFeatureFlags {
	isOAuthToken: boolean;
	/** Tool changes are sent as native `tool_addition` / `tool_removal` blocks. */
	nativeToolChanges: boolean;
	/** The session uses message threads. */
	messageThreads: boolean;
	/** Context management edits (`clear_tool_uses_20250919` / `clear_thinking_20251015`) are sent. */
	contextManagement: boolean;
	/** Server-side compaction (`compact_20260112`) is sent. */
	serverCompaction: boolean;
}

function getBetaFeatures(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options: AnthropicOptions | undefined,
	{ isOAuthToken, nativeToolChanges, messageThreads, contextManagement, serverCompaction }: BetaFeatureFlags,
): NonNullable<MessageCreateParamsStreaming["betas"]> {
	let configuredFeatures: string | null | undefined;
	for (const headers of [model.headers, options?.headers]) {
		for (const [name, value] of Object.entries(headers ?? {})) {
			if (name.toLowerCase() === "anthropic-beta") configuredFeatures = value;
		}
	}
	if (configuredFeatures === null) return [];
	if (configuredFeatures !== undefined) {
		return [
			...new Set(
				configuredFeatures
					.split(",")
					.map((feature) => feature.trim())
					.filter((feature) => feature.length > 0),
			),
		];
	}

	const features: NonNullable<MessageCreateParamsStreaming["betas"]> = [];
	if (isOAuthToken) features.push("claude-code-20250219", "oauth-2025-04-20");
	if (shouldUseFineGrainedToolStreamingBeta(model, context)) features.push(FINE_GRAINED_TOOL_STREAMING_BETA);
	if (
		model.reasoning &&
		options?.thinkingEnabled === true &&
		(options.interleavedThinking ?? true) &&
		model.compat?.forceAdaptiveThinking !== true
	) {
		features.push(INTERLEAVED_THINKING_BETA);
	}
	if (shouldUseServerSideFallbackBeta(model, options)) features.push(SERVER_SIDE_FALLBACK_BETA);
	if (model.compat?.supportsMidConvoEffort === true) {
		features.push(MID_CONVERSATION_OUTPUT_CONFIG_BETA, THINKING_BINDING_CONTROLS_BETA);
	}
	if (nativeToolChanges) features.push(INLINE_TOOLS_BETA);
	if (messageThreads) features.push(MESSAGE_THREADS_BETA);
	if (contextManagement) features.push(CONTEXT_MANAGEMENT_BETA);
	if (serverCompaction) features.push(COMPACT_BETA_V1);
	return [...new Set(features)];
}

interface BuildParamsFlags {
	/** Send `strict: "prefer"` tools without strict schemas, after Anthropic rejected them in this request or session. */
	disablePreferredStrictTools: boolean;
	/** Omit `context_management` and its betas after the endpoint rejected them with 400. */
	disableContextManagement: boolean;
	/** The session uses message threads, so the threads beta is sent. */
	messageThreads: boolean;
}

export function buildParams(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	isOAuthToken: boolean,
	options: AnthropicOptions | undefined,
	flags: BuildParamsFlags,
): {
	params: MessageCreateParamsStreaming;
	hasPreferredStrictTools: boolean;
	hasContextManagement: boolean;
	/** Effort of the final effort marker, recorded on the reply so later requests can replay it. */
	providerThinkingLevel: AnthropicEffort | undefined;
} {
	const { cacheControl } = getCacheControl(model, options?.cacheRetention, options?.env);
	const compat = getAnthropicCompat(model);
	const initialSystemMessage = getInitialSystemMessage(context.messages);
	const initialSystemText = initialSystemMessage ? getSystemMessageText(initialSystemMessage) : "";
	const transformedMessages = transformMessages(context.messages, model, normalizeToolCallId);
	const conversationMessages = initialSystemMessage ? transformedMessages.slice(1) : transformedMessages;
	// Native tool changes keep the request-level tool list fixed and define every later tool
	// by value in a `tool_addition` block, which also expresses same-name redefinitions.
	// Anthropic rejects a tool list where every tool is deferred, so there must be an initial
	// active tool to anchor the placeholder. Otherwise the current tool list is sent.
	let hasPreferredStrictTools = false;
	const convertToolDefinitions = (tools: Tool[], toolCacheControl?: CacheControlEphemeral): BetaTool[] => {
		const definitions = convertTools(
			tools,
			isOAuthToken,
			compat.supportsEagerToolInputStreaming,
			compat.supportsStrictTools,
			toolCacheControl,
			flags.disablePreferredStrictTools,
		);
		const prefersStrict = definitions.some((definition, index) => {
			const tool = tools[index];
			return definition.strict === true && tool !== undefined && prefersJsonSchemaStrictSampling(tool);
		});
		if (prefersStrict) {
			hasPreferredStrictTools = true;
		}
		return definitions;
	};
	const initialTools = initialSystemMessage?.toolsAdded ?? [];
	const nativeToolChanges =
		compat.supportsMidConvoSystemMessages && compat.supportsMidConvoToolChanges && initialTools.length > 0;
	const thinkingDisabled =
		model.reasoning && options?.thinkingEnabled === false && model.thinkingLevelMap?.off !== null;
	// Effort cannot change between messages while thinking is disabled, so "off" sends no effort markers.
	const effortMessages = model.compat?.supportsMidConvoEffort === true && !thinkingDisabled;
	const toolCacheControl = compat.supportsCacheControlOnTools ? cacheControl : undefined;
	const requestTools = nativeToolChanges ? initialTools : getCurrentTools(context.messages);
	const sanitizedInitialSystem = initialSystemText ? sanitizeSurrogates(initialSystemText) : "";
	const systemBlocks = buildAnthropicSystemBlocks(sanitizedInitialSystem, isOAuthToken, cacheControl);
	const systemCacheBreakpoints = systemBlocks.filter((block) => block.cache_control !== undefined).length;
	const toolCacheBreakpoints = toolCacheControl && requestTools.length > 0 ? 1 : 0;
	const maxMessageCacheBreakpoints = cacheControl
		? Math.max(0, ANTHROPIC_MAX_CACHE_BREAKPOINTS - systemCacheBreakpoints - toolCacheBreakpoints)
		: 0;
	const converted = convertMessages(
		conversationMessages,
		isOAuthToken,
		cacheControl,
		compat.allowEmptySignature,
		effortMessages ? model.provider : undefined,
		nativeToolChanges ? convertToolDefinitions : undefined,
		maxMessageCacheBreakpoints,
	);
	const activeEffort = options?.effort ?? "high";
	const contextManagementBuilt = flags.disableContextManagement
		? null
		: buildContextManagementParam(options?.contextManagement);
	const betaFeatures = getBetaFeatures(model, context, options, {
		isOAuthToken,
		nativeToolChanges,
		messageThreads: flags.messageThreads,
		contextManagement: contextManagementBuilt?.needsContextManagementBeta === true,
		serverCompaction: contextManagementBuilt?.needsCompactBeta === true,
	});
	const params: MessageCreateParamsStreaming = {
		model: model.id,
		messages: effortMessages ? insertThinkingLevelMessages(converted, activeEffort) : converted.messages,
		max_tokens: options?.maxTokens ?? model.maxTokens,
		stream: true,
		...(betaFeatures.length > 0 ? { betas: betaFeatures } : {}),
		...(contextManagementBuilt ? { context_management: contextManagementBuilt.param } : {}),
	};

	if (systemBlocks.length > 0) {
		params.system = systemBlocks;
	}

	// Temperature is incompatible with extended thinking and unsupported on Claude Opus 4.7+.
	if (
		options?.temperature !== undefined &&
		!options?.thinkingEnabled &&
		model.compat?.supportsMidConvoEffort !== true &&
		compat.supportsTemperature
	) {
		params.temperature = options.temperature;
	}

	if (nativeToolChanges) {
		// Initial tools stay active with the cache breakpoint on the last one, followed by the
		// placeholder. The list never changes afterwards: later tools are defined by value in
		// `tool_addition` blocks and withdrawn by `tool_removal`, so the cached prefix survives
		// every tool change.
		params.tools = [...convertToolDefinitions(initialTools, toolCacheControl), DEFERRED_TOOL_PLACEHOLDER];
	} else if (requestTools.length > 0) {
		params.tools = convertToolDefinitions(requestTools, toolCacheControl);
	}

	if (thinkingDisabled) {
		// No effort is sent, so the model default applies. Anthropic rejects `block_binding`
		// with disabled thinking.
		params.thinking = { type: "disabled" };
	} else if (effortMessages) {
		// Managed effort models use adaptive thinking so prefix mismatches can
		// be dropped instead of surfacing as persistent 400 responses.
		params.thinking = {
			type: "adaptive",
			display: options?.thinkingDisplay ?? "summarized",
			block_binding: { prefix_mismatch_behavior: "drop_block" },
		};
		// Effort markers set the level for every reply. The top-level effort is part of the cached
		// prompt, so it stays fixed. It is "low" because organizations can cap effort and reject
		// requests containing any level above the cap.
		params.output_config = { effort: "low" };
	} else if (model.reasoning && options?.thinkingEnabled) {
		// Default to "summarized" so Opus 4.7 and Mythos Preview behave like
		// older Claude 4 models (whose API default is also "summarized").
		const display: AnthropicThinkingDisplay = options.thinkingDisplay ?? "summarized";
		if (model.compat?.forceAdaptiveThinking === true) {
			// Adaptive thinking: Claude decides when and how much to think.
			params.thinking = { type: "adaptive", display };
			if (options.effort) {
				params.output_config = { effort: options.effort };
			}
		} else {
			// Budget-based thinking for older models
			params.thinking = {
				type: "enabled",
				budget_tokens: options.thinkingBudgetTokens || 1024,
				display,
			};
		}
	}

	if (options?.metadata) {
		const userId = options.metadata.user_id;
		if (typeof userId === "string") {
			params.metadata = { user_id: userId };
		}
	}

	if (options?.toolChoice) {
		if (typeof options.toolChoice === "string") {
			params.tool_choice = { type: options.toolChoice };
		} else {
			params.tool_choice = options.toolChoice;
		}
	}

	const fallbackModels = collectFallbackModels(model, options);
	if (fallbackModels.length > 0) {
		params.fallbacks = fallbackModels.map((fallbackModel) => ({ model: fallbackModel }));
	}

	return {
		params,
		hasPreferredStrictTools,
		hasContextManagement: contextManagementBuilt !== null,
		providerThinkingLevel: effortMessages ? activeEffort : undefined,
	};
}

function shouldUseFineGrainedToolStreamingBeta(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
): boolean {
	return getCurrentTools(context.messages).length > 0 && !getAnthropicCompat(model).supportsEagerToolInputStreaming;
}
