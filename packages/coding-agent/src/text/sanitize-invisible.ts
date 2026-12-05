/**
 * Shared sanitization helpers for invisible Unicode smuggling characters,
 * bidirectional display spoofing (Trojan Source), reserved XML-like tags,
 * hidden HTML comments outside code spans/fences, binary output and unsafe prompt paths.
 */

const INVISIBLE_UNICODE_RE =
	/(?:[\u200B\u200C\u2060\uFEFF\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\u{E0000}-\u{E007F}]|\u200D|[\uFE00-\uFE0F]|[\u{E0100}-\u{E01EF}])/gu;

// C0/C1 controls (tab included) and the Unicode line and paragraph separators, plus `<` and `>`.
const UNSAFE_PROMPT_PATH_CHAR_RE = /[<>\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

const SYSTEM_REMINDER_TAG_RE = /<(\/?system-reminder\b[^>]*)>/gi;

/** Strip invisible Unicode tag, zero-width, variation-selector, and bidi control characters. */
export function stripInvisibleChars(text: string): string {
	return text.replace(INVISIBLE_UNICODE_RE, "");
}

/** Whether a raw path is safe to embed verbatim in prompt/comment text without escaping or stripping. */
export function isSafePromptPath(rawPath: string): boolean {
	return !UNSAFE_PROMPT_PATH_CHAR_RE.test(rawPath) && stripInvisibleChars(rawPath) === rawPath;
}

/**
 * Sanitize binary output for display/storage.
 * Removes characters that crash string-width or cause display issues:
 * - Control characters (except tab, newline, carriage return)
 * - Unicode interlinear annotation characters U+FFF9..U+FFFB (crash string-width due to a bug)
 */
export function sanitizeBinaryOutput(str: string): string {
	// All removed characters are single UTF-16 code units, so surrogate pairs are never split.
	return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFF9-\uFFFB]/g, "");
}

/**
 * Neutralize `<system-reminder>` and `</system-reminder>` tags in untrusted text
 * (hooks, memory, subagent outputs), after stripping invisible chars that could split the tag name.
 */
export function escapeSystemReminderTags(text: string): string {
	return stripInvisibleChars(text).replace(SYSTEM_REMINDER_TAG_RE, "&lt;$1&gt;");
}

/**
 * `escapeSystemReminderTags` for tool output (MCP, web): text without a reminder tag comes back unchanged, so a
 * BOM or a zero-width joiner the model must reproduce in a later edit survives.
 */
export function neutralizeSystemReminderTags(text: string): string {
	const stripped = stripInvisibleChars(text);
	const escaped = stripped.replace(SYSTEM_REMINDER_TAG_RE, "&lt;$1&gt;");
	return escaped === stripped ? text : escaped;
}

/**
 * Strip `<!-- ... -->` HTML comments from markdown text while preserving comments
 * inside fenced code blocks (``` or ~~~) and inline backtick code spans.
 */
export function stripHiddenHtmlComments(markdown: string): string {
	const lines = markdown.split("\n");
	const out: string[] = [];
	let inFence = false;
	let fenceChar = "";
	let fenceLen = 0;

	// Track multi-line HTML comments outside code blocks.
	let inComment = false;

	for (const line of lines) {
		if (!inComment) {
			const trimmed = line.trimStart();
			const ticks = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
			if (ticks !== undefined) {
				if (!inFence) {
					inFence = true;
					fenceChar = ticks.charAt(0);
					fenceLen = ticks.length;
					out.push(line);
					continue;
				}
				if (
					ticks.charAt(0) === fenceChar &&
					ticks.length >= fenceLen &&
					trimmed.slice(ticks.length).trim() === ""
				) {
					inFence = false;
					out.push(line);
					continue;
				}
			}
		}

		if (inFence) {
			out.push(line);
			continue;
		}

		let result = "";
		let i = 0;
		let inlineTicks = 0;
		while (i < line.length) {
			if (inComment) {
				const endIdx = line.indexOf("-->", i);
				if (endIdx === -1) {
					i = line.length;
					break;
				}
				inComment = false;
				i = endIdx + 3;
				continue;
			}

			if (line[i] === "`") {
				let j = i;
				while (j < line.length && line[j] === "`") j++;
				const count = j - i;
				if (inlineTicks === 0) inlineTicks = count;
				else if (inlineTicks === count) inlineTicks = 0;
				result += line.slice(i, j);
				i = j;
				continue;
			}

			if (inlineTicks === 0 && line.startsWith("<!--", i)) {
				const endIdx = line.indexOf("-->", i + 4);
				if (endIdx === -1) {
					inComment = true;
					i = line.length;
					break;
				}
				i = endIdx + 3;
				continue;
			}

			result += line.charAt(i);
			i++;
		}
		out.push(result);
	}

	return out.join("\n");
}
