// Core only, side-effect free: no generated catalogs, no provider factories,
// no api-registry, no OAuth implementations, no compat. Provider factories
// live under "@nycode/ai/providers/*", API implementations under
// "@nycode/ai/api/*", the old global API under
// "@nycode/ai/compat".

export type {
	AttributeValue,
	HistogramOptions,
	InstrumentOptions,
	SpanAttributes,
	StoredMetric,
	TelemetryCounter,
	TelemetryHistogram,
	TelemetryMetricAttributeDefinition,
	TelemetryMetricDefinition,
	TelemetryMetrics,
	TelemetrySchemaDefinition,
	TelemetryUpDownCounter,
	TypedTelemetryMetrics,
} from "@nycode/telemetry";
export {
	createTypedMetrics,
	defineTelemetrySchema,
	NOOP_TELEMETRY_CONTEXT,
	NOOP_TELEMETRY_METRICS,
} from "@nycode/telemetry";
export type {
	OtlpLogRecord,
	OtlpMetricInput,
	OtlpScopeInfo,
	OtlpSpanEventInput,
	OtlpSpanInput,
} from "@nycode/telemetry/render";
export {
	parseOtelHeaders,
	parseOtelResourceAttributes,
	toOtlpLogs,
	toOtlpMetrics,
	toOtlpTraces,
} from "@nycode/telemetry/render";
export type {
	AnthropicEffort,
	AnthropicOptions,
	AnthropicThinkingDisplay,
} from "./api/anthropic/anthropic-messages.ts";
export type { AzureOpenAIResponsesOptions } from "./api/azure/azure-openai-responses.ts";
export type { BedrockOptions, BedrockThinkingDisplay } from "./api/bedrock/bedrock-converse-stream.ts";
export type { GoogleOptions } from "./api/google/google-generative-ai.ts";
export type { GoogleApiThinkingLevel, ResolvedGoogleThinkingLevel } from "./api/google/google-shared.ts";
export type { GoogleVertexOptions } from "./api/google/google-vertex.ts";
export * from "./api/lazy.ts";
export type { MistralOptions } from "./api/mistral/mistral-conversations.ts";
export type {
	NycodeDecisionOptions,
	NycodeDecisionRequest,
	NycodeDecisionResponse,
} from "./api/nycode/nycode-decision.ts";
export type { NycodeImageOptions, NycodeImageRequest, NycodeImageResponse } from "./api/nycode/nycode-image.ts";
export type {
	NycodeMessagesEvent,
	NycodeMessagesOptions,
	NycodeMessagesRewriteImpact,
} from "./api/nycode/nycode-messages.ts";
export type { OpenAICompletionsOptions } from "./api/openai/completions/options.ts";
export type { OpenAIResponsesOptions } from "./api/openai/openai-responses.ts";
export type {
	CodexRateLimitHeaders,
	OpenAICodexResponsesOptions,
	OpenAICodexWebSocketDebugStats,
	PrewarmOpenAICodexSessionOptions,
} from "./api/openai-codex/openai-codex-responses.ts";
export { extractCodexRateLimitHeaders, prewarmOpenAICodexSession } from "./api/openai-codex/openai-codex-responses.ts";
export {
	clampMaxTokensToContext,
	fitOutputTokensToContextWindow,
	MIN_THINKING_BUDGET_TOKENS,
	type OutputFit,
} from "./api/simple-options.ts";
export { enforceProviderImageBudget } from "./api/transform-messages.ts";
export * from "./auth/context.ts";
export * from "./auth/credential-store.ts";
export * from "./auth/helpers.ts";
export type { UnauthorizedRecoveryOptions } from "./auth/resolve.ts";
export { isTerminalOAuthRefreshError, recoverProviderAuthOnUnauthorized } from "./auth/resolve.ts";
export * from "./auth/types.ts";
export type {
	OAuthAuthInfo,
	OAuthDeviceCodeInfo,
	OAuthLoginCallbacks,
	OAuthPrompt,
	OAuthSelectOption,
	OAuthSelectPrompt,
} from "./compat/extension-oauth-types.ts";
export * from "./models/cache-warming.ts";
export * from "./models/leak-heal-stream.ts";
export * from "./models/models.ts";
export * from "./models/models-store.ts";
export * from "./providers/faux.ts";
export type {
	AnthropicAllowedFallbackModel,
	AnthropicMessagesCompat,
	BedrockCompat,
	ChatTemplateKwargValue,
	GoogleCompat,
	MistralConversationsCompat,
	OpenAICompletionsCompat,
	OpenAIResponsesCompat,
	OpenRouterRouting,
	SessionAffinityFormat,
	SystemOneCompat,
	ThinkingTokenBudgetField,
	VercelGatewayRouting,
} from "./providers/models/compat-schema.ts";
export type {
	CacheRetention,
	ModelCost,
	ModelCostRates,
	ModelCostTier,
	ModelImageInputLimits,
	ModelImageResizeOptions,
	ModelInputLimits,
	ModelInputModality,
	ModelPromptCache,
	ModelThinkingLevel,
	ThinkingLevel,
	ThinkingLevelMap,
} from "./providers/models/model-schema.ts";
export * from "./session-resources.ts";
export type {
	AnthropicContextManagementAppliedEdit,
	AnthropicContextManagementClearThinking,
	AnthropicContextManagementClearToolUses,
	AnthropicContextManagementCompact,
	AnthropicContextManagementConfig,
	AnthropicContextManagementDiagnostic,
	AssistantDiagnostic,
} from "./types/anthropic-context-management.ts";
export type {
	AssistantImages,
	ClassifierAnswer,
	ClassifierBoolAnswer,
	ClassifierBoolQuestion,
	ClassifierChoiceAnswer,
	ClassifierChoiceQuestion,
	ClassifierContext,
	ClassifierQuestion,
	ClassifierResult,
	ClassifierScoreAnswer,
	ClassifierScoreQuestion,
	ClassifierStopReason,
	ImagesContext,
	ImagesInputContent,
	ImagesOutputContent,
	ImagesStopReason,
} from "./types/images-and-classifiers.ts";
export type {
	JsonObject,
	JsonRepresentation,
	JsonValue,
} from "./types/json.ts";
export type {
	AssistantMessage,
	AssistantMessageEvent,
	AssistantStopDetails,
	DeferredHandle,
	ImageContent,
	Message,
	NestedToolCallRecord,
	NestedToolCalls,
	StopReason,
	SystemMessage,
	TextContent,
	TextSignatureV1,
	ThinkingContent,
	ToolCall,
	ToolResultMessage,
	Usage,
	UserMessage,
} from "./types/messages.ts";
export type {
	AnyModel,
	Api,
	BaseModel,
	ClassifierApi,
	ClassifierModel,
	ImageApi,
	ImageModel,
	KnownApi,
	KnownClassifierApi,
	KnownImageApi,
	KnownProvider,
	Model,
	ModelType,
	ModelTypeMap,
	ProviderId,
} from "./types/model-types.ts";
export type {
	ApiOptionsMap,
	ApiStreamOptions,
	ClassifierFunction,
	ClassifierOptions,
	DeferredCancelOptions,
	DeferredFetchOptions,
	FetchFunction,
	ImagesFunction,
	ImagesOptions,
	ProviderClassifier,
	ProviderEnv,
	ProviderHeaders,
	ProviderImages,
	ProviderImagesOptions,
	ProviderRequestOptions,
	ProviderResponse,
	ProviderStreamOptions,
	ProviderStreams,
	SamplingParams,
	SamplingParamsByThinkingLevel,
	SimpleStreamOptions,
	StreamFunction,
	StreamOptions,
	ThinkingBudgets,
	ToolChoice,
	Transport,
} from "./types/request-options.ts";
export type {
	ConstrainedSamplingConfig,
	Context,
	CustomToolGrammarFormat,
	GrammarFormat,
	GrammarVariants,
	Tool,
	ToolReference,
	TranscriptContext,
} from "./types/tools-and-context.ts";
export * from "./utils/errors/diagnostics.ts";
export type { CloudflareErrorInput, ReadBoundedResponseOptions } from "./utils/errors/error-body.ts";
export {
	detectCloudflareHtmlError,
	MAX_CATALOG_RESPONSE_BYTES,
	MAX_ERROR_RESPONSE_BYTES,
	ResponseBodyTooLargeError,
	readBoundedErrorResponse,
	readBoundedResponseJson,
	readBoundedResponseText,
} from "./utils/errors/error-body.ts";
export * from "./utils/errors/overflow.ts";
export * from "./utils/identity.ts";
export { sha256Hex } from "./utils/ids/hash.ts";
export { uuidv7 } from "./utils/ids/uuid.ts";
export * from "./utils/json/json-parse.ts";
export * from "./utils/json/streaming-json.ts";
export type { DecodeJwtOptions } from "./utils/oauth/jwt.ts";
export { decodeBase64UrlUtf8, decodeJwtPayload } from "./utils/oauth/jwt.ts";
export type {
	ClassifyProviderErrorOptions,
	ProviderRetryOptions,
	ProviderRetryTelemetryInfo,
} from "./utils/retry/provider-retry.ts";
export { classifyProviderError, retryProviderRequest } from "./utils/retry/provider-retry.ts";
export * from "./utils/retry/retry.ts";
export * from "./utils/retry/stream-replay-retry.ts";
export type { AssistantMessageEventStream } from "./utils/stream/event-stream.ts";
export * from "./utils/stream/event-stream.ts";
export * from "./utils/stream/stream-idle.ts";
export * from "./utils/string-enum.ts";
export * from "./utils/text/leaked-thinking.ts";
export {
	contentText,
	getSystemMessageText,
	renderSystemMessageUpdate,
	SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
	sanitizeErrorText,
} from "./utils/text/text.ts";
export * from "./utils/transcript.ts";
export * from "./utils/validation.ts";
export { NYCODE_AI_VERSION } from "./utils/version.ts";
