import type { Token } from "marked";

export function trimPartialClosingFences(tokens: readonly Token[]): void {
	const token = tokens.at(-1);
	if (token?.type === "list") {
		trimPartialClosingFences(token.items[token.items.length - 1]?.tokens ?? []);
		return;
	}
	if (token?.type === "blockquote") {
		trimPartialClosingFences(token.tokens ?? []);
		return;
	}
	if (token?.type !== "code") {
		return;
	}

	// Trim streamed partial closing fences so code blocks do not shrink/flicker
	// when the final fence character arrives. See https://github.com/earendil-works/pi/issues/5825.
	const marker = /^(`{3,}|~{3,})/.exec(token.raw)?.[1];
	const lastLine = token.raw.split("\n").pop();
	if (!marker || !lastLine || lastLine.length >= marker.length || lastLine !== marker[0]?.repeat(lastLine.length)) {
		return;
	}

	token.text = token.text.slice(0, -lastLine.length).replace(/\n$/, "");
}

// An unclosed comment runs to the end of an HTML block, as in CommonMark, so streamed comments stay hidden.
const HTML_COMMENT_REGEX = /<!--[\s\S]*?(?:-->|$)/g;

export function stripHtmlComments(html: string): string {
	return html.replace(HTML_COMMENT_REGEX, "");
}

/**
 * Remove block HTML tokens that hold only comments, so they render no line. A removed comment between two blank
 * lines, or at the start or end, also drops a blank line, so it leaves no extra gap.
 * See https://github.com/earendil-works/pi/issues/11710.
 */
export function removeHtmlCommentBlocks(tokens: Token[]): void {
	for (let i = tokens.length - 1; i >= 0; i--) {
		const token = tokens[i];
		if (token === undefined) continue;
		if (token.type === "list") {
			for (const item of token.items) removeHtmlCommentBlocks(item.tokens);
		} else if (token.type === "blockquote") {
			removeHtmlCommentBlocks(token.tokens ?? []);
		} else if (token.type === "html" && stripHtmlComments(token.raw).trim() === "") {
			tokens.splice(i, 1);
			if (tokens[i]?.type === "space" && (i === 0 || tokens[i - 1]?.type === "space")) {
				tokens.splice(i, 1);
			} else if (i === tokens.length && tokens[i - 1]?.type === "space") {
				tokens.splice(--i, 1);
			}
		}
	}
}
