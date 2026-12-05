import type { CacheRetention } from "../../../providers/models/model-schema.ts";
import type { ProviderEnv, ProviderHeaders, StreamOptions } from "../../../types/request-options.ts";
import { getProviderEnvValue } from "../../../utils/provider-env.ts";
import type { ProviderRetryOptions } from "../../../utils/retry/provider-retry.ts";

function hasHeader(headers: ProviderHeaders | undefined, name: string): boolean {
	if (!headers) return false;
	const expected = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === expected && value !== null && value.trim().length > 0) return true;
	}
	return false;
}

/** The API key for the client; a request that authenticates through its own header sends a placeholder key. */
export function getClientApiKey(
	provider: string,
	apiKey: string | undefined,
	headers: ProviderHeaders | undefined,
): string {
	if (apiKey) return apiKey;
	if (hasHeader(headers, "authorization") || hasHeader(headers, "cf-aig-authorization")) return "unused";
	throw new Error(`No API key for provider: ${provider}`);
}

/** Cache retention of a request: the explicit option, else `NYCODE_CACHE_RETENTION=long`, else "short". */
export function resolveCacheRetention(cacheRetention?: CacheRetention, env?: ProviderEnv): CacheRetention {
	if (cacheRetention) {
		return cacheRetention;
	}
	if (getProviderEnvValue("NYCODE_CACHE_RETENTION", env) === "long") {
		return "long";
	}
	return "short";
}

/** Retry options of a request; an option the caller left unset stays absent (exactOptionalPropertyTypes). */
export function buildRetryOptions(
	options: Pick<StreamOptions, "maxRetries" | "maxRetryDelayMs" | "signal"> | undefined,
	onUnauthorized: ProviderRetryOptions["onUnauthorized"],
	onErrorResponse?: ProviderRetryOptions["onErrorResponse"],
): ProviderRetryOptions {
	return {
		...(options?.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
		...(options?.maxRetryDelayMs === undefined ? {} : { maxRetryDelayMs: options.maxRetryDelayMs }),
		...(options?.signal === undefined ? {} : { signal: options.signal }),
		...(onUnauthorized === undefined ? {} : { onUnauthorized }),
		...(onErrorResponse === undefined ? {} : { onErrorResponse }),
	};
}
