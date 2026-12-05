/** Detection of provider errors that say replayed signed reasoning (thinking signatures) was rejected. */

/** True when a provider error text says the replayed signed reasoning (thinking signature/block) was rejected. */
export function isInvalidSignedReasoningText(text: string): boolean {
	// Word checks per line instead of `a[^\n]*b` regexes: those rescan the line from every `a` (quadratic, CodeQL ReDoS).
	const lower = text.toLowerCase();
	if (/invalid_encrypted_content|redacted_thinking|thinking prefix mismatch/.test(lower)) return true;
	return lower
		.split("\n")
		.some(
			(line) =>
				wordsInOrder(line, "thinking", "signature") ||
				wordsInOrder(line, "signature", "thinking") ||
				wordsInOrder(line, "cannot", "modify", "thinking") ||
				wordsInOrder(line, "invalid", "thinking", "block"),
		);
}

/** Each word occurs after the end of the previous one; earliest occurrences decide, so one forward pass. */
function wordsInOrder(line: string, ...words: string[]): boolean {
	let from = 0;
	for (const word of words) {
		const at = line.indexOf(word, from);
		if (at === -1) return false;
		from = at + word.length;
	}
	return true;
}
