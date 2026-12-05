/**
 * Declarative fallback chains extension.
 *
 * Registers virtual models from `settings.retry.fallbackChains` and configures
 * per-provider max in-flight concurrency from `settings.retry.provider.maxInFlightRequests`.
 * Failover is strictly disabled when `/travar-modelos` (`NYCODE_MODEL_LOCK`), `NYCODE_BENCH=1`,
 * or `NYCODE_NO_FALLBACK=1` is set so benchmark runs never silently switch models.
 */
import { type Api, type AssistantMessage, isRetryableAssistantError, type Model } from "@nycode/ai";
import { estimateContextTokens } from "../../core/compaction/index.ts";
import type { ExtensionAPI, ExtensionContext, SessionStartEvent } from "../../core/extensions/types.ts";
import type { ModelRegistry } from "../../core/models/model-registry.ts";
import type { ModelRoute, ModelRouteRequest, VirtualModelDefinition } from "../../core/models/virtual-models.ts";

export const DEFAULT_FALLBACK_COOLDOWN_MS = 60_000;

export interface FallbackChainConfig {
	models: string[];
	cooldownMs?: number;
}

export interface FallbackChainState {
	cooldownUntil: Record<string, number>;
}

/** Parse `"provider/modelId"` (splitting only on the first slash). */
export function parseModelSelector(selector: string, defaultProvider = "virtual"): { provider: string; id: string } {
	const trimmed = selector.trim();
	const slashIndex = trimmed.indexOf("/");
	if (slashIndex <= 0 || slashIndex === trimmed.length - 1) {
		return { provider: defaultProvider, id: trimmed };
	}
	return {
		provider: trimmed.slice(0, slashIndex),
		id: trimmed.slice(slashIndex + 1),
	};
}

/** True when model lock or benchmark isolation forbids automatic cross-model failover. */
export function isFallbackChainsBlocked(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
	return Boolean(env.NYCODE_MODEL_LOCK?.trim()) || env.NYCODE_BENCH === "1" || env.NYCODE_NO_FALLBACK === "1";
}

function isEligibleFallbackFailure(message: AssistantMessage): boolean {
	if (message.stopReason !== "error" || !message.errorMessage) return false;
	if (isRetryableAssistantError(message)) return true;
	return /\b(?:429|500|502|503|504|529|overloaded|unavailable)\b/i.test(message.errorMessage);
}

function normalizeChainConfig(raw: unknown): FallbackChainConfig | undefined {
	if (Array.isArray(raw)) {
		const models = raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
		return models.length > 0 ? { models } : undefined;
	}
	if (!raw || typeof raw !== "object") return undefined;
	const rawModels: unknown = Reflect.get(raw, "models");
	if (!Array.isArray(rawModels)) return undefined;
	const models = rawModels.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
	if (models.length === 0) return undefined;
	const rawCooldown: unknown = Reflect.get(raw, "cooldownMs");
	const cooldownMs =
		typeof rawCooldown === "number" && Number.isSafeInteger(rawCooldown) && rawCooldown >= 0
			? rawCooldown
			: undefined;
	return cooldownMs === undefined ? { models } : { models, cooldownMs };
}

export interface CreateFallbackVirtualModelOptions {
	chainKey: string;
	config: FallbackChainConfig;
	registry: Pick<ModelRegistry, "find" | "hasConfiguredAuth">;
	env?: Readonly<Record<string, string | undefined>>;
	now?: () => number;
}

export function createFallbackVirtualModel(
	options: CreateFallbackVirtualModelOptions,
): VirtualModelDefinition<FallbackChainState> {
	const { provider, id } = parseModelSelector(options.chainKey, "virtual");
	const cooldownMs = options.config.cooldownMs ?? DEFAULT_FALLBACK_COOLDOWN_MS;
	const nowFn = options.now ?? Date.now;
	const env = options.env ?? process.env;

	return {
		provider,
		id,
		name: `${provider}/${id} (fallback chain)`,
		thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
		route(request: ModelRouteRequest<FallbackChainState>): ModelRoute<FallbackChainState> {
			const now = nowFn();
			const previousCooldowns = request.state?.cooldownUntil ?? {};
			const cooldownUntil: Record<string, number> = {};
			for (const [key, until] of Object.entries(previousCooldowns)) {
				if (until > now) cooldownUntil[key] = until;
			}

			const resolveCandidate = (selector: string): Model<Api> | undefined => {
				const parsed = parseModelSelector(selector);
				return options.registry.find(parsed.provider, parsed.id);
			};

			// Under NYCODE_MODEL_LOCK or NYCODE_BENCH, never fail over across models.
			if (isFallbackChainsBlocked(env)) {
				const primarySelector = options.config.models[0];
				if (!primarySelector) {
					throw new Error(`Fallback chain "${options.chainKey}" has no configured models.`);
				}
				const primary = resolveCandidate(primarySelector);
				if (!primary) {
					throw new Error(`Fallback chain primary model "${primarySelector}" not found.`);
				}
				return request.state === undefined
					? { model: primary, thinkingLevel: request.thinkingLevel }
					: { model: primary, thinkingLevel: request.thinkingLevel, state: request.state };
			}

			if (request.reason === "retry" && request.failed && isEligibleFallbackFailure(request.failed.message)) {
				const failedKey = `${request.failed.model.provider}/${request.failed.model.id}`;
				cooldownUntil[failedKey] = now + cooldownMs;
			}

			const estimatedTokens = estimateContextTokens([...request.messages]).tokens;
			let firstAvailable: Model<Api> | undefined;

			for (const selector of options.config.models) {
				const candidate = resolveCandidate(selector);
				if (!candidate || !options.registry.hasConfiguredAuth(candidate)) continue;
				firstAvailable ??= candidate;
				const candidateKey = `${candidate.provider}/${candidate.id}`;
				if ((cooldownUntil[candidateKey] ?? 0) > now) continue;
				if (candidate.contextWindow > 0 && estimatedTokens > candidate.contextWindow) continue;
				return {
					model: candidate,
					thinkingLevel: request.thinkingLevel,
					state: { cooldownUntil },
				};
			}

			if (firstAvailable) {
				return {
					model: firstAvailable,
					thinkingLevel: request.thinkingLevel,
					state: { cooldownUntil },
				};
			}

			throw new Error(
				`No configured physical model with credentials available in fallback chain "${options.chainKey}".`,
			);
		},
	};
}

export interface FallbackExtensionContext {
	hasUI: boolean;
	ui: Pick<ExtensionContext["ui"], "notify">;
	modelRegistry: Pick<
		ModelRegistry,
		"find" | "hasConfiguredAuth" | "registerVirtualModel" | "unregisterVirtualModel" | "setMaxInFlightRequests"
	>;
}

export interface FallbackExtensionAPI {
	getSettings: ExtensionAPI["getSettings"];
	on(event: "session_start", handler: (event: SessionStartEvent, ctx: FallbackExtensionContext) => void): void;
}

export default function fallbackChainsExtension(nycode: FallbackExtensionAPI): void {
	const registeredVirtualModels: Array<{ provider: string; id: string }> = [];

	nycode.on("session_start", (_event, ctx) => {
		const settings = nycode.getSettings();
		ctx.modelRegistry.setMaxInFlightRequests(settings.retry?.provider?.maxInFlightRequests);

		for (const prev of registeredVirtualModels.splice(0)) {
			ctx.modelRegistry.unregisterVirtualModel(prev.provider, prev.id);
		}

		const chains = settings.retry?.fallbackChains;
		if (!chains || isFallbackChainsBlocked(process.env)) return;

		for (const [chainKey, rawConfig] of Object.entries(chains)) {
			const normalized = normalizeChainConfig(rawConfig);
			if (!normalized) continue;
			const definition = createFallbackVirtualModel({
				chainKey,
				config: normalized,
				registry: ctx.modelRegistry,
			});
			if (!definition.provider || !definition.id) continue;
			try {
				ctx.modelRegistry.registerVirtualModel(definition);
				registeredVirtualModels.push({ provider: definition.provider, id: definition.id });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				if (ctx.hasUI) {
					ctx.ui.notify(`Skipped fallback chain "${chainKey}": ${message}`, "warning");
				}
			}
		}
	});
}
