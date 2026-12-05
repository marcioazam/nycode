import { replaceControlCharacters, stripTerminalSequences } from "@nycode/tui";

/**
 * Text from outside the process (file names, extension and provider errors, diagnostics) reaches the TUI through `Text`,
 * which keeps escape sequences. These two make it inert: sequences (CSI, OSC such as the OSC 52 clipboard write, APC)
 * are removed, and the remaining control characters become spaces.
 */

/** One line: every control character, newlines included, becomes one space. */
export function sanitizeDisplayLine(text: string): string {
	return replaceControlCharacters(stripTerminalSequences(text));
}

/** Several lines: like {@link sanitizeDisplayLine} for each line, line breaks kept. */
export function sanitizeDisplayLines(text: string): string {
	return stripTerminalSequences(text).split("\n").map(replaceControlCharacters).join("\n");
}
