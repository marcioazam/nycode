// Pasted text is untrusted: a terminal sequence that reaches the value is shown, and later submitted, raw.
// ESC-introduced strings stop at the next ESC, and the C1 CSI classes cannot overlap, so this pattern is linear.
const ESCAPE_SEQUENCE =
	/\u001b(?:\][^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)|[P^_X][^\u001b\u009c]*(?:\u001b\\|\u009c)|\[[0-9:;<=>?]*[ -/]*[@-~])|\u009b[0-9:;<=>?]*[ -/]*[@-~]/g;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/g;

/** DCS, SOS, OSC, PM and APC in their one-byte C1 form. */
function isC1StringIntroducer(code: number): boolean {
	return code === 0x90 || code === 0x98 || (code >= 0x9d && code <= 0x9f);
}

/** Index just past the terminator (BEL, C1 ST or ESC \) that closes a string started before `from`, or -1. */
function endOfC1String(text: string, from: number): { end: number; blockedUntil: number } {
	for (let i = from; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code === 0x07 || code === 0x9c) return { end: i + 1, blockedUntil: -1 };
		if (code === 0x1b) {
			return text.charCodeAt(i + 1) === 0x5c ? { end: i + 2, blockedUntil: -1 } : { end: -1, blockedUntil: i };
		}
	}
	return { end: -1, blockedUntil: text.length };
}

/**
 * Remove C1 strings (introducer up to the first BEL, ST or ESC \). A regular expression with an unbounded body
 * rescans from every introducer of a long run; here an introducer that finds no terminator blocks every later
 * introducer before the same barrier, so each character is read a bounded number of times.
 */
function stripC1Strings(text: string): string {
	let kept = "";
	let copied = 0;
	let blockedUntil = 0;
	for (let i = 0; i < text.length; i++) {
		if (i < blockedUntil || !isC1StringIntroducer(text.charCodeAt(i))) continue;
		const found = endOfC1String(text, i + 1);
		if (found.end < 0) {
			blockedUntil = found.blockedUntil;
			continue;
		}
		kept += text.slice(copied, i);
		copied = found.end;
		i = found.end - 1;
	}
	return copied === 0 ? text : kept + text.slice(copied);
}

/** Single-line paste text: line breaks removed, tabs expanded, terminal sequences and control characters dropped. */
export function sanitizePaste(text: string): string {
	return stripC1Strings(
		text
			.replace(/[\r\n]/g, "")
			.replace(/\t/g, "    ")
			.replace(ESCAPE_SEQUENCE, ""),
	).replace(CONTROL_CHARACTER, "");
}
