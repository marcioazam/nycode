import { Marked, Tokenizer, type Tokens, type TokensList } from "marked";
import markedCjkFriendly from "marked-cjk-friendly";
import { cjkPunctuationRegex } from "../ansi-text/ansi-text.ts";
import { LATEX_MARKDOWN_EXTENSIONS } from "./latex-tokenizer.ts";
import { removeHtmlCommentBlocks, trimPartialClosingFences } from "./token-cleanup.ts";

const STRICT_STRIKETHROUGH_REGEX = /^(~~)(?=[^\s~])((?:\\.|[^\\])*?(?:\\.|[^\s~\\]))\1(?=[^~]|$)/;

class MarkdownTokenizer extends Tokenizer {
	override url(src: string): Tokens.Link | undefined {
		const token = super.url(src);
		if (!token) return undefined;

		// Bare URLs stop at CJK punctuation; explicit links and angle autolinks
		// use separate tokenizers and can still contain these characters.
		const punctuationIndex = token.raw.search(cjkPunctuationRegex);
		return punctuationIndex < 0 ? token : super.url(token.raw.slice(0, punctuationIndex));
	}

	override del(src: string): Tokens.Del | undefined {
		const match = STRICT_STRIKETHROUGH_REGEX.exec(src);
		if (!match) {
			return undefined;
		}

		const text = match[2];
		if (text === undefined) {
			return undefined;
		}
		return {
			type: "del",
			raw: match[0],
			text,
			tokens: this.lexer.inlineTokens(text),
		};
	}
}

const markdownParser = new Marked();
markdownParser.setOptions({
	tokenizer: new MarkdownTokenizer(),
});
const cjkEmStrong = markedCjkFriendly().tokenizer?.emStrong;
markdownParser.use({
	...(cjkEmStrong ? { tokenizer: { emStrong: cjkEmStrong } } : {}),
	extensions: [...LATEX_MARKDOWN_EXTENSIONS],
});

/** Lex Markdown source into block tokens, trimming streamed partial fences and hiding HTML comments. */
export function parseMarkdown(source: string): TokensList {
	const tokens = markdownParser.lexer(source);
	trimPartialClosingFences(tokens);
	removeHtmlCommentBlocks(tokens);
	return tokens;
}
