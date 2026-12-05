// Option, rate-limit and request-body types of the Codex Responses adapter.

import type {
	Tool as OpenAITool,
	ResponseCreateParamsStreaming,
	ResponseInput,
} from "openai/resources/responses/responses.js";
import type { Model } from "../../types/model-types.ts";
import type { ProviderEnv, ProviderHeaders, StreamOptions } from "../../types/request-options.ts";
import type { buildResponsesOutputSchemaFormat } from "../openai/responses/request-payload.ts";

export interface CodexRateLimitHeaders {
	readonly primaryUsedPercent?: number;
	readonly primaryWindowMinutes?: number;
	readonly primaryResetAt?: number;
	readonly secondaryUsedPercent?: number;
	readonly secondaryWindowMinutes?: number;
	readonly secondaryResetAt?: number;
	readonly planType?: string;
	readonly raw: Readonly<Record<string, string>>;
}

export interface OpenAICodexResponsesOptions extends StreamOptions {
	reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
	reasoningSummary?: "auto" | "concise" | "detailed" | "off" | "on" | null;
	serviceTier?: ResponseCreateParamsStreaming["service_tier"];
	textVerbosity?: "low" | "medium" | "high";
	toolChoice?: "auto" | "none" | "required";
	/** Optional undici/Node dispatcher forwarded to WebSocket upgrades when supported. */
	dispatcher?: unknown;
	/** Maximum UTF-8 byte size sent over WebSocket before per-request SSE fallback (`8 MiB` default). */
	maxWebSocketPayloadBytes?: number;
	/** Optional observer invoked whenever `x-codex-*` rate-limit headers or WS rate-limit events arrive. */
	onCodexRateLimits?: (
		rateLimits: CodexRateLimitHeaders,
		model: Model<"openai-codex-responses">,
	) => void | Promise<void>;
}

export interface PrewarmOpenAICodexSessionOptions {
	readonly model?: Pick<Model<"openai-codex-responses">, "id" | "provider" | "api" | "baseUrl" | "headers">;
	readonly baseUrl?: string;
	readonly apiKey: string;
	readonly sessionId: string;
	readonly headers?: ProviderHeaders;
	readonly identity?: StreamOptions["identity"];
	readonly env?: ProviderEnv;
	readonly dispatcher?: unknown;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
}

export type CodexResponseStatus = "completed" | "incomplete" | "failed" | "cancelled" | "queued" | "in_progress";

export interface RequestBody {
	model: string;
	store?: boolean;
	stream?: boolean;
	previous_response_id?: string;
	input?: ResponseInput;
	max_output_tokens?: number;
	tools?: OpenAITool[];
	tool_choice?: OpenAICodexResponsesOptions["toolChoice"];
	parallel_tool_calls?: boolean;
	temperature?: number;
	reasoning?: { effort?: string; summary?: string };
	service_tier?: ResponseCreateParamsStreaming["service_tier"];
	text?: { verbosity?: string; format?: ReturnType<typeof buildResponsesOutputSchemaFormat> };
	include?: string[];
	prompt_cache_key?: string;
	[key: string]: unknown;
}
