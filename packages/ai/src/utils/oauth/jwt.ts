const BASE64_SEGMENT_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;

export interface DecodeJwtOptions {
	/** Force the Web `atob` + `TextDecoder` path instead of `Buffer.from(..., "base64url")`. */
	readonly preferWebFallback?: boolean;
}

/**
 * Decode a Base64 or Base64URL segment (padded or unpadded) into a UTF-8 string.
 * Uses `Buffer.from(segment, "base64url").toString("utf8")` when available and falls
 * back to `atob` + `TextDecoder("utf-8", { fatal: true })` for browser/edge runtimes.
 */
export function decodeBase64UrlUtf8(segment: string, options?: DecodeJwtOptions): string | null {
	if (!segment || !BASE64_SEGMENT_PATTERN.test(segment)) {
		return null;
	}

	const unpadded = segment.replace(/=+$/, "");
	const padLength = segment.length - unpadded.length;
	if (unpadded.length === 0 || unpadded.length % 4 === 1) {
		return null;
	}
	// Padding, when present, must complete the last quantum exactly (`x=` where `x==` is needed is malformed).
	if (padLength > 2 || (padLength > 0 && segment.length % 4 !== 0)) {
		return null;
	}

	if (!options?.preferWebFallback && typeof Buffer !== "undefined") {
		try {
			const base64Url = unpadded.replace(/\+/g, "-").replace(/\//g, "_");
			const bytes = Buffer.from(base64Url, "base64url");
			return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} catch {
			return null;
		}
	}

	if (typeof atob === "function") {
		try {
			const base64Standard = unpadded.replace(/-/g, "+").replace(/_/g, "/");
			const paddingLength = (4 - (base64Standard.length % 4)) % 4;
			const padded = `${base64Standard}${"=".repeat(paddingLength)}`;
			const binary = atob(padded);
			const bytes = new Uint8Array(binary.length);
			for (let index = 0; index < binary.length; index += 1) {
				bytes[index] = binary.charCodeAt(index);
			}
			return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} catch {
			return null;
		}
	}

	return null;
}

/**
 * Decode the payload object of a 3-part JWT without verifying its cryptographic signature.
 * Safely handles Base64URL (`-`, `_`), omitted `=` padding, standard Base64, and multi-byte UTF-8 claims.
 */
export function decodeJwtPayload<T extends Record<string, unknown> = Record<string, unknown>>(
	jwt: string,
	options?: DecodeJwtOptions,
): T | null {
	const parts = jwt.split(".");
	if (parts.length !== 3) {
		return null;
	}
	const payloadSegment = parts[1];
	if (!payloadSegment) {
		return null;
	}

	const decoded = decodeBase64UrlUtf8(payloadSegment, options);
	if (decoded === null) {
		return null;
	}

	try {
		// Wire boundary: parsed JSON from external JWT payload.
		const parsed: unknown = JSON.parse(decoded);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			return null;
		}
		return parsed as T;
	} catch {
		return null;
	}
}

const OPENAI_AUTH_JWT_CLAIM_PATH = "https://api.openai.com/auth";

/** Extracts `chatgpt_account_id` from an OpenAI Codex OAuth JWT access token. */
export function extractOpenAICodexAccountId(token: string): string | null {
	const payload = decodeJwtPayload(token);
	const auth = payload?.[OPENAI_AUTH_JWT_CLAIM_PATH];
	if (!auth || typeof auth !== "object" || Array.isArray(auth)) return null;
	const accountId = (auth as { chatgpt_account_id?: unknown }).chatgpt_account_id;
	return typeof accountId === "string" && accountId.length > 0 ? accountId : null;
}
