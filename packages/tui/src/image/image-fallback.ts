// Plain-text image fallback and safe OSC 8 hyperlinks.

import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { ImageDimensions } from "./image-dimensions.ts";
import { getCapabilities } from "./terminal-capabilities.ts";

/** Longest URL that {@link hyperlink} wraps in an OSC 8 sequence. Real links are far shorter. */
const MAX_HYPERLINK_URL_LENGTH = 8192;

/**
 * Wrap text in an OSC 8 hyperlink sequence.
 * The text is rendered as a clickable hyperlink in terminals that support OSC 8
 * (Ghostty, Kitty, WezTerm, iTerm2, VSCode, and others).
 * In terminals that do not support OSC 8, the escape sequences are ignored
 * and only the plain text is displayed.
 *
 * URLs longer than {@link MAX_HYPERLINK_URL_LENGTH} are not linked: wrapping re-opens the link on
 * every line with the full URL, so a multi-megabyte URL would grow memory quadratically.
 *
 * @param text - The visible text to display
 * @param url - The URL to link to
 */
export function hyperlink(text: string, url: string): string {
	return isSafeHyperlinkTarget(url) ? `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\` : text;
}

const HYPERLINK_SCHEMES = new Set(["http:", "https:", "file:", "mailto:"]);

/**
 * Whether `url` may become an OSC 8 target: no control characters (an ESC or BEL would end the sequence and send
 * the rest to the terminal as commands), bounded length, and a scheme a terminal opens safely. Link targets come
 * from model output (Markdown), so `javascript:` or custom URL handlers are shown as plain text. A target without a
 * scheme is refused too: host openers (xdg-open, open, rundll32) read `-x` as an option and a bare path as a file.
 */
export function isSafeHyperlinkTarget(url: string): boolean {
	if (url.length === 0 || url.length > MAX_HYPERLINK_URL_LENGTH) return false;
	if (/[\u0000-\u001f\u007f-\u009f]/.test(url)) return false;
	const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(url)?.[1]?.toLowerCase();
	return scheme !== undefined && HYPERLINK_SCHEMES.has(scheme);
}

/** Shorten home-prefixed absolute paths to ~/... for compact display. */
function shortenImagePath(filename: string): string {
	const home = homedir();
	if (home && (filename === home || filename.startsWith(`${home}/`) || filename.startsWith(`${home}\\`))) {
		return `~${filename.slice(home.length)}`;
	}
	return filename;
}

/**
 * Text fallback when the terminal cannot render inline images.
 * Absolute paths are shown shortened (~/...) and, when OSC 8 hyperlinks are
 * available, linked to file:// so the full path remains openable.
 */
export function imageFallback(mimeType: string, dimensions?: ImageDimensions, filename?: string): string {
	const parts: string[] = [];
	if (filename) {
		const display = shortenImagePath(filename);
		if (getCapabilities().hyperlinks && isAbsolute(filename)) {
			parts.push(hyperlink(display, pathToFileURL(filename).href));
		} else {
			parts.push(display);
		}
	}
	parts.push(`[${mimeType}]`);
	if (dimensions) parts.push(`${dimensions.widthPx}x${dimensions.heightPx}`);
	return `[Image: ${parts.join(" ")}]`;
}
