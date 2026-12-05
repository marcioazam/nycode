import { APP_NAME } from "../../../../config.ts";
import { sanitizeDisplayLine } from "../display-text/sanitize-display-text.ts";

// Error codes on stdin, stdout or stderr that mean the terminal is gone:
// EIO: tty reads/ioctls from an orphaned background process group, or writes after hangup.
// ENOTTY: the tty was revoked (macOS) and stdin is no longer a terminal.
// EPIPE: writes after the reader closed. On Windows this is how a dead console host (conhost,
// OpenConsole) shows up: no signal is sent, every later write fails and input stops.
const DEAD_TERMINAL_ERROR_CODES = new Set(["EIO", "EPIPE", "ENOTCONN", "ENOTTY"]);

/** True for the errno codes a terminal that went away raises; the interactive mode then exits instead of drawing. */
export function isDeadTerminalError(error: unknown): boolean {
	if (!error || typeof error !== "object" || !("code" in error)) {
		return false;
	}
	return typeof error.code === "string" && DEAD_TERMINAL_ERROR_CODES.has(error.code);
}

// How long session cleanup may run after the terminal is lost. Nobody is left to press Ctrl+C or
// close the window, so a hung session_shutdown handler must not keep a headless nycode alive (#4144).
export const TERMINAL_LOST_EXIT_TIMEOUT_MS = 5000;

export function formatCrashExtensionHint(extensionMatches: readonly string[] | undefined): string | undefined {
	// The matches are extension paths from a stack trace, so they are sanitized before they reach the terminal.
	const matches = (extensionMatches ?? []).map(sanitizeDisplayLine).filter((match) => match.trim().length > 0);
	if (matches.length === 0) return undefined;
	const quoted = matches.map((match) => `\`${match}\``);
	const labels =
		quoted.length === 1
			? quoted[0]
			: quoted.length === 2
				? quoted.join(" and ")
				: `${quoted.slice(0, -1).join(", ")}, and ${quoted[quoted.length - 1]}`;
	const noun = matches.length === 1 ? "extension" : "extensions";
	const pronoun = matches.length === 1 ? "it" : "them";
	return `A stack frame came from loaded ${noun} ${labels}, which may be involved. Try disabling ${pronoun} with \`${APP_NAME} config\`, or run \`${APP_NAME} -ne\` to confirm.`;
}
