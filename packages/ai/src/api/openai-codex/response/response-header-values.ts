// Reading header values out of untrusted response, event and error objects.

export const CODEX_TURN_STATE_HEADER = "x-codex-turn-state";

/** The usable text of one header value from an untrusted object: a non-blank string, a finite number or the first non-blank string of an array. */
function headerValueText(value: unknown): string | undefined {
	if (typeof value === "string") return value.trim() || undefined;
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : undefined;
	if (Array.isArray(value)) {
		const first = value.find((item): item is string => typeof item === "string" && item.trim().length > 0);
		return first?.trim();
	}
	return undefined;
}

export function toHeadersInstance(value: unknown): Headers | undefined {
	if (value instanceof Headers) return value;
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const headers = new Headers();
	let count = 0;
	for (const [key, rawVal] of Object.entries(value as Record<string, unknown>)) {
		const text = headerValueText(rawVal);
		if (text === undefined) continue;
		try {
			headers.set(key, text);
			count += 1;
		} catch {
			// Untrusted metadata: a name or value `Headers` rejects (non-Latin-1 text, control characters) is skipped, never fatal.
		}
	}
	return count > 0 ? headers : undefined;
}

export function readHeaderCaseInsensitive(
	headers: Headers | Readonly<Record<string, unknown>> | undefined,
	headerName: string,
): string | undefined {
	if (!headers) return undefined;
	if (headers instanceof Headers) {
		const val = headers.get(headerName);
		return val?.trim() || undefined;
	}
	const target = headerName.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === target && typeof value === "string" && value.trim()) {
			return value.trim();
		}
	}
	return undefined;
}
