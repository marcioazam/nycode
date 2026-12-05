import type { Terminal } from "../../terminal/terminal.ts";
import { describeError, ERROR_FLASH_DURATION_MS } from "../alt-screen-flash.ts";

/** Host clipboard writer: `true` on success, an error message or `false` on failure. */
export type CopySelection = (text: string) => Promise<boolean | string>;

/**
 * Copies text with the host clipboard when one is injected, else with an OSC 52 write, and flashes the outcome.
 *
 * The injected path (native clipboard plus platform tools with a verified success path) is preferred: a bare
 * OSC 52 write can show "Copied!" while leaving the system clipboard untouched (macOS Terminal.app, tmux without
 * OSC 52 passthrough), so only the injected path reports a real failure.
 */
export async function copyTextToClipboard(
	text: string,
	copySelection: CopySelection | undefined,
	terminal: Terminal,
	flash: (message: string, durationMs?: number) => void,
): Promise<boolean> {
	if (!copySelection) {
		terminal.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
		flash("Copied!");
		return true;
	}
	let result: string | boolean;
	try {
		result = await copySelection(text);
	} catch (error) {
		result = `Copy failed: ${describeError(error)}`;
	}
	if (result === true) {
		flash("Copied!");
		return true;
	}
	flash(typeof result === "string" ? result : "Copy failed", ERROR_FLASH_DURATION_MS);
	return false;
}
