// What counts as a secret in an OAuth payload. The two patterns below repeat these keys (the form pattern omits the
// bare `token`): change all three together.
const SENSITIVE_OAUTH_KEYS = new Set([
	"access_token",
	"refresh_token",
	"id_token",
	"api_key",
	"token",
	"client_secret",
	"authorization_code",
	"code_verifier",
	"device_code",
	"device_auth_id",
]);

const JSON_SECRET_FIELD_PATTERN =
	/("(?:access_token|refresh_token|id_token|api_key|token|client_secret|authorization_code|code_verifier|device_code|device_auth_id)"\s*:\s*)"(?:\\.|[^"\\])*"/gi;
const FORM_SECRET_FIELD_PATTERN =
	/\b((?:access_token|refresh_token|id_token|api_key|client_secret|authorization_code|code_verifier|device_code|device_auth_id)=)[^&\s"']+/gi;
const BEARER_TOKEN_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi;

export function isPositiveFiniteSeconds(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function redactOAuthValue(value: unknown): unknown {
	// Wire boundary: untrusted OAuth JSON payload.
	if (Array.isArray(value)) {
		return value.map((item) => redactOAuthValue(item));
	}
	if (typeof value === "object" && value !== null) {
		const redacted: Record<string, unknown> = {};
		for (const [key, entryValue] of Object.entries(value)) {
			if (SENSITIVE_OAUTH_KEYS.has(key.toLowerCase())) {
				// Whatever the type (a nested object or array may carry tokens too); only absent values stay visible.
				redacted[key] =
					entryValue === null || entryValue === undefined || entryValue === "" ? entryValue : "[REDACTED]";
			} else {
				redacted[key] = redactOAuthValue(entryValue);
			}
		}
		return redacted;
	}
	return value;
}

export function stringifyRedactedOAuthPayload(value: unknown): string {
	return JSON.stringify(redactOAuthValue(value));
}

export function redactOAuthText(text: string): string {
	if (!text) return text;
	const trimmed = text.trim();
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			return JSON.stringify(redactOAuthValue(parsed));
		} catch {
			// Fall through to pattern redaction when JSON is truncated or malformed.
		}
	}
	return text
		.replace(JSON_SECRET_FIELD_PATTERN, '$1"[REDACTED]"')
		.replace(FORM_SECRET_FIELD_PATTERN, "$1[REDACTED]")
		.replace(BEARER_TOKEN_PATTERN, "$1[REDACTED]");
}

export interface ValidatedOAuthTokens {
	readonly accessToken: string;
	readonly refreshToken: string;
	readonly expiresInSeconds: number;
	readonly scope?: string;
}

export interface ValidateOAuthTokensOptions {
	readonly provider: string;
	readonly operation: string;
	/** Fallback refresh token preserved when RFC 6749 §6 refresh omits `refresh_token`. */
	readonly previousRefreshToken?: string | undefined;
}

/**
 * Validate an RFC 6749 token endpoint JSON object without leaking raw token values in errors.
 */
export function validateOAuthTokenResponse(raw: unknown, options: ValidateOAuthTokensOptions): ValidatedOAuthTokens {
	// Wire boundary: external OAuth token endpoint JSON body.
	const record =
		typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	const accessToken =
		typeof record?.access_token === "string" && record.access_token.trim().length > 0
			? record.access_token
			: undefined;
	const explicitRefreshToken =
		typeof record?.refresh_token === "string" && record.refresh_token.trim().length > 0
			? record.refresh_token
			: undefined;
	const refreshToken =
		explicitRefreshToken ??
		((record?.refresh_token === undefined || record?.refresh_token === null) &&
		options.previousRefreshToken &&
		options.previousRefreshToken.trim().length > 0
			? options.previousRefreshToken
			: undefined);
	const expiresInSeconds = record?.expires_in;

	if (!accessToken || !refreshToken || !isPositiveFiniteSeconds(expiresInSeconds)) {
		// Names only: the payload carries the tokens, and this error reaches logs.
		const missing = [
			...(accessToken ? [] : ["access_token"]),
			...(refreshToken ? [] : ["refresh_token"]),
			...(isPositiveFiniteSeconds(expiresInSeconds) ? [] : ["expires_in"]),
		];
		throw new Error(`${options.provider} token ${options.operation} response missing fields: ${missing.join(", ")}`);
	}

	const scope = typeof record?.scope === "string" ? record.scope : undefined;
	return {
		accessToken,
		refreshToken,
		expiresInSeconds,
		...(scope !== undefined ? { scope } : {}),
	};
}
