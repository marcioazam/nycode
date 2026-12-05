import type { Model } from "@nycode/ai";
import type { TerminalCapabilities } from "@nycode/tui";
import { reserveWithSessionLimit } from "../../compaction/triggers/session-limit.ts";
import { parseHttpIdleTimeoutMs } from "../../http/http-dispatcher.ts";
import { SETTINGS_DEFAULTS } from "../settings-defaults.ts";
import type { CompactionModelOverride, Settings } from "../settings-schema.ts";
import { isMergeableObject } from "../store/settings-merge.ts";

// Settings values derived from several keys. The compaction and timeout readers throw on an invalid value instead of
// falling back, so a typo surfaces.

const DEFAULT_COMPACTION_TOKEN_SETTINGS: Required<Pick<CompactionModelOverride, "reserveTokens" | "keepRecentTokens">> =
	{
		reserveTokens: SETTINGS_DEFAULTS.compaction.reserveTokens,
		keepRecentTokens: SETTINGS_DEFAULTS.compaction.keepRecentTokens,
	};

function isTokenCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** A compaction token setting: the model override, then the ordinary setting, then the built-in default. */
export function compactionTokenSetting(
	settings: Settings,
	field: "reserveTokens" | "keepRecentTokens",
	model?: Pick<Model<string>, "provider" | "id">,
): number {
	const compaction = settings.compaction;
	const ordinary = compaction?.[field];
	if (ordinary !== undefined && !isTokenCount(ordinary)) {
		throw new Error(
			`Invalid compaction.${field} setting: ${String(ordinary)}. Expected a non-negative safe integer.`,
		);
	}

	const modelKey = model ? `${model.provider}/${model.id}` : undefined;
	const entry: unknown = modelKey !== undefined ? compaction?.modelOverrides?.[modelKey] : undefined;
	if (entry !== undefined && !isMergeableObject(entry)) {
		throw new Error(
			`Invalid compaction.modelOverrides["${modelKey}"] setting: ${String(entry)}. Expected an object.`,
		);
	}
	const override = entry?.[field];
	if (override === undefined) return ordinary ?? DEFAULT_COMPACTION_TOKEN_SETTINGS[field];
	if (!isTokenCount(override)) {
		throw new Error(
			`Invalid compaction.modelOverrides["${modelKey}"].${field} setting: ${String(override)}. Expected a non-negative safe integer.`,
		);
	}
	return override;
}

/** A timeout setting in milliseconds, or undefined when unset; an invalid value throws. */
export function timeoutSetting(value: unknown, settingName: string): number | undefined {
	const timeoutMs = parseHttpIdleTimeoutMs(value);
	if (timeoutMs !== undefined) return timeoutMs;
	if (value !== undefined) throw new Error(`Invalid ${settingName} setting: ${String(value)}`);
	return undefined;
}

export interface ResolvedCompactionSettings {
	enabled: boolean;
	reserveTokens: number;
	keepRecentTokens: number;
	mode: "llm" | "algorithmic";
	algorithmicFallback: boolean;
	calibrateCharsPerToken: boolean;
}

/** `reserveTokens` with the per-session compaction limit applied. */
export function compactionReserveTokens(
	settings: Settings,
	model?: Pick<Model<string>, "provider" | "id"> & { contextWindow?: number },
): number {
	// nycode: K18 per-session compaction limit (/contexto) moves the native threshold
	return reserveWithSessionLimit(compactionTokenSetting(settings, "reserveTokens", model), model?.contextWindow);
}

/** Resolve each token setting through model override, ordinary setting, then built-in default. */
export function resolveCompactionSettings(
	settings: Settings,
	model?: Pick<Model<string>, "provider" | "id"> & { contextWindow?: number },
): ResolvedCompactionSettings {
	const compaction = settings.compaction;
	const mode = compaction?.mode ?? SETTINGS_DEFAULTS.compaction.mode;
	if (mode !== "llm" && mode !== "algorithmic") {
		throw new Error(`Invalid compaction.mode setting: ${String(mode)}. Expected "llm" or "algorithmic".`);
	}
	return {
		mode,
		algorithmicFallback: compaction?.algorithmicFallback ?? SETTINGS_DEFAULTS.compaction.algorithmicFallback,
		calibrateCharsPerToken: compaction?.calibrateCharsPerToken ?? SETTINGS_DEFAULTS.compaction.calibrateCharsPerToken,
		enabled: compaction?.enabled ?? SETTINGS_DEFAULTS.compaction.enabled,
		reserveTokens: compactionReserveTokens(settings, model),
		keepRecentTokens: compactionTokenSetting(settings, "keepRecentTokens", model),
	};
}

export function retrySettings(settings: Settings): {
	enabled: boolean;
	maxRetries: number;
	baseDelayMs: number;
	maxAgentDelayMs: number;
} {
	const retry = settings.retry;
	return {
		enabled: retry?.enabled ?? SETTINGS_DEFAULTS.retry.enabled,
		maxRetries: retry?.maxRetries ?? SETTINGS_DEFAULTS.retry.maxRetries,
		baseDelayMs: retry?.baseDelayMs ?? SETTINGS_DEFAULTS.retry.baseDelayMs,
		maxAgentDelayMs: retry?.maxAgentDelayMs ?? SETTINGS_DEFAULTS.retry.maxAgentDelayMs,
	};
}

export function providerRetrySettings(settings: Settings): {
	// `| undefined`: both are read with `??` (ADR-0037).
	timeoutMs?: number | undefined;
	maxRetries?: number | undefined;
	maxRetryDelayMs: number;
} {
	const provider = settings.retry?.provider;
	return {
		timeoutMs: provider?.timeoutMs,
		maxRetries: provider?.maxRetries,
		maxRetryDelayMs: provider?.maxRetryDelayMs ?? SETTINGS_DEFAULTS.retry.provider.maxRetryDelayMs,
	};
}

/** Terminal capabilities the user forced in settings; a key left out is detected. */
export function terminalCapabilityOverrides(settings: Settings): Partial<TerminalCapabilities> {
	const terminal = settings.terminal;
	const images = terminal?.images;
	return {
		...(images === "kitty" || images === "iterm2" ? { images } : images === false ? { images: null } : {}),
		...(typeof terminal?.trueColor === "boolean" ? { trueColor: terminal.trueColor } : {}),
		...(typeof terminal?.hyperlinks === "boolean" ? { hyperlinks: terminal.hyperlinks } : {}),
	};
}
