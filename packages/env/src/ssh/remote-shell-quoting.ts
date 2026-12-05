/** A PowerShell invocation of `script`, encoded so that no shell on the way reads its characters. */
export function encodedPowerShell(script: string): string {
	return `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`;
}

/** `text` as one word of a POSIX shell command. */
export function quotePosix(text: string): string {
	return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * `text` as a PowerShell string literal. PowerShell ends a single-quoted string at U+2018..U+201B as well as at `'`,
 * and reads any of them doubled as that character.
 */
export function quotePowerShell(text: string): string {
	return `'${text.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
}
