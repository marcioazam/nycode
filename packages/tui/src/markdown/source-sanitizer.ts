// Markdown source is untrusted (model output, user paste, tool output). A control sequence that reaches a rendered
// line is executed by the terminal: OSC 52 writes the clipboard, OSC 0 sets the title, CSI moves the cursor. Each
// pattern below stops at the next ESC or at its terminator, so a long run of unterminated sequences is scanned once.
const TERMINAL_SEQUENCE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\/g;
// Whatever remains: C0 controls except tab, newline and carriage return (the lexer normalizes it), DEL and C1.
const CONTROL_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const HAS_CONTROL_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/** Drop terminal control sequences, and the control characters left over, from Markdown source. */
export function sanitizeMarkdownSource(source: string): string {
	return HAS_CONTROL_CHARACTER.test(source)
		? source.replace(TERMINAL_SEQUENCE, "").replace(CONTROL_CHARACTER, "")
		: source;
}
