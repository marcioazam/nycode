// Codex rate-limit headers and WebSocket rate-limit events.

import type { Model } from "../../../types/model-types.ts";
import type { CodexRateLimitHeaders, OpenAICodexResponsesOptions } from "../codex-types.ts";

/** Window fields of a `codex.rate_limits` event and the header suffix each one maps to. */
const RATE_LIMIT_WINDOW_FIELDS = [
	["used_percent", "used-percent"],
	["window_minutes", "window-minutes"],
	["resets_at", "reset-at"],
] as const;

export function extractCodexRateLimitHeaders(
	headers: Readonly<Record<string, string>>,
): CodexRateLimitHeaders | undefined {
	const raw: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		const lower = key.toLowerCase();
		if (lower.startsWith("x-codex-") && typeof value === "string" && value.trim().length > 0) {
			raw[lower] = value.trim();
		}
	}
	if (Object.keys(raw).length === 0) {
		return undefined;
	}
	const parseNum = (value: string | undefined): number | undefined => {
		if (value === undefined) return undefined;
		const parsed = Number.parseFloat(value);
		return Number.isFinite(parsed) ? parsed : undefined;
	};
	const primaryUsedPercent = parseNum(raw["x-codex-primary-used-percent"]);
	const primaryWindowMinutes = parseNum(raw["x-codex-primary-window-minutes"]);
	const primaryResetAt = parseNum(raw["x-codex-primary-reset-at"] ?? raw["x-codex-primary-resets-at"]);
	const secondaryUsedPercent = parseNum(raw["x-codex-secondary-used-percent"]);
	const secondaryWindowMinutes = parseNum(raw["x-codex-secondary-window-minutes"]);
	const secondaryResetAt = parseNum(raw["x-codex-secondary-reset-at"] ?? raw["x-codex-secondary-resets-at"]);
	const planType = raw["x-codex-plan-type"];
	// CodexRateLimitHeaders is a public type with plain optional fields: absent values are left out, not set to undefined.
	return {
		...(primaryUsedPercent === undefined ? {} : { primaryUsedPercent }),
		...(primaryWindowMinutes === undefined ? {} : { primaryWindowMinutes }),
		...(primaryResetAt === undefined ? {} : { primaryResetAt }),
		...(secondaryUsedPercent === undefined ? {} : { secondaryUsedPercent }),
		...(secondaryWindowMinutes === undefined ? {} : { secondaryWindowMinutes }),
		...(secondaryResetAt === undefined ? {} : { secondaryResetAt }),
		...(planType === undefined ? {} : { planType }),
		raw,
	};
}

export async function notifyCodexRateLimitHeaders(
	headers: Readonly<Record<string, string>>,
	model: Model<"openai-codex-responses">,
	callback: OpenAICodexResponsesOptions["onCodexRateLimits"],
): Promise<void> {
	if (!callback) return;
	const parsed = extractCodexRateLimitHeaders(headers);
	if (parsed) {
		await callback(parsed, model);
	}
}

export function convertWsRateLimitEventToHeaders(event: Record<string, unknown>): Record<string, string> | undefined {
	const rateLimits =
		event.rate_limits && typeof event.rate_limits === "object"
			? (event.rate_limits as Record<string, unknown>)
			: event;
	const headers: Record<string, string> = {};
	const windows = [
		["primary", rateLimits.primary],
		["secondary", rateLimits.secondary],
	] as const;
	for (const [name, window] of windows) {
		if (!window || typeof window !== "object") continue;
		for (const [field, suffix] of RATE_LIMIT_WINDOW_FIELDS) {
			const value = (window as Record<string, unknown>)[field];
			if (typeof value === "number" && Number.isFinite(value)) {
				headers[`x-codex-${name}-${suffix}`] = String(value);
			}
		}
	}
	if (typeof rateLimits.plan_type === "string" && rateLimits.plan_type.trim()) {
		headers["x-codex-plan-type"] = rateLimits.plan_type.trim();
	}
	return Object.keys(headers).length > 0 ? headers : undefined;
}
