/** Bounded reads of HTTP response bodies: every body comes from a remote server, so its size is untrusted. */

/** How much of an error response is read; the rest is cancelled unread. */
export const MAX_ERROR_BODY_BYTES = 8 * 1024;
const ERROR_MESSAGE_BODY_CHARS = 500;

/** Cancels a body that will not be read, so its connection is released. */
export function discardBody(response: Response): Promise<void> {
	return response.body?.cancel().catch(() => {}) ?? Promise.resolve();
}

/**
 * Reads a response body as text, decoding chunks as they arrive. Once the body exceeds `maxBytes`, the rest is
 * cancelled and the text holds only the first `maxBytes` bytes.
 */
export async function readBodyText(
	response: Response,
	maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
	if (!response.body) return { text: "", truncated: false };
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let remaining = maxBytes;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) return { text: text + decoder.decode(), truncated: false };
			if (value.byteLength > remaining) {
				await reader.cancel().catch(() => {});
				// Decoding a subarray copies only the kept bytes, so the result never references the dropped rest.
				return { text: text + decoder.decode(value.subarray(0, remaining), { stream: true }), truncated: true };
			}
			remaining -= value.byteLength;
			text += decoder.decode(value, { stream: true });
		}
	} finally {
		reader.releaseLock();
	}
}

/** The whole body as text; a body over `maxBytes` fails, since only a whole document can be parsed. */
export async function readWholeBodyText(response: Response, maxBytes: number): Promise<string> {
	const { text, truncated } = await readBodyText(response, maxBytes);
	if (truncated) throw new Error(`HTTP response body exceeds ${maxBytes} bytes`);
	return text;
}

/**
 * `text` with each secret replaced by `[redacted]`, raw, URL-encoded and form-encoded, since a server may echo a
 * request back. Values under 6 characters are kept: replacing them would garble unrelated text.
 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
	let result = text;
	for (const secret of secrets) {
		if (secret.length < 6) continue;
		const formEncoded = new URLSearchParams({ s: secret }).toString().slice(2);
		for (const form of new Set([secret, encodeURIComponent(secret), formEncoded])) {
			result = result.replaceAll(form, "[redacted]");
		}
	}
	return result;
}

/** The start of an error body, short enough for an error message. */
export function errorBodyExcerpt(body: string): string {
	const text = body.trim();
	return text.length > ERROR_MESSAGE_BODY_CHARS ? `${text.slice(0, ERROR_MESSAGE_BODY_CHARS - 3)}...` : text;
}
