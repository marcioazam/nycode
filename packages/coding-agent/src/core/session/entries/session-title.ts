export const SESSION_TITLE_MAX_BYTES = 160;

const SESSION_TITLE_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x9d[^\x07\x9c]*(?:\x07|\x9c)?/g;
const SESSION_TITLE_CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const SESSION_TITLE_ESC_CTRL_RE = /\x1b[@-_]?|[\x00-\x1f\x7f-\x9f]+/g;
const SESSION_TITLE_BIDI_RE = /[\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/**
 * Strip terminal escape sequences (OSC/CSI/ESC), C0/C1 control characters, and
 * bidirectional/zero-width format controls from a session title, collapsing whitespace
 * and truncating on a full Unicode codepoint boundary within `maxBytes` UTF-8 bytes.
 */
export function sanitizeSessionTitle(raw: string, maxBytes = SESSION_TITLE_MAX_BYTES): string {
	const cleaned = raw
		.replace(SESSION_TITLE_OSC_RE, " ")
		.replace(SESSION_TITLE_CSI_RE, " ")
		.replace(SESSION_TITLE_ESC_CTRL_RE, " ")
		.replace(SESSION_TITLE_BIDI_RE, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!cleaned || maxBytes <= 0) return "";
	if (Buffer.byteLength(cleaned, "utf8") <= maxBytes) return cleaned;
	const ellipsis = maxBytes >= 4 ? "…" : "";
	const budget = maxBytes - Buffer.byteLength(ellipsis, "utf8");
	let acc = "";
	let used = 0;
	for (const cp of cleaned) {
		const len = Buffer.byteLength(cp, "utf8");
		if (used + len > budget) break;
		acc += cp;
		used += len;
	}
	const trimmed = acc.trimEnd();
	return trimmed ? `${trimmed}${ellipsis}` : acc;
}
