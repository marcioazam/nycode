import type { Token } from "marked";
import { getCapabilities, hyperlink, isSafeHyperlinkTarget } from "../../image/terminal-image.ts";
import { renderLatex } from "../latex/render-latex.ts";
import type { InlineStyleContext, LatexToken, RenderEnv } from "../markdown-types.ts";

export function renderInlineTokens(env: RenderEnv, tokens: Token[], styleContext?: InlineStyleContext): string {
	let result = "";
	const resolvedStyleContext = styleContext ?? env.defaultInlineStyleContext();
	const { applyText, stylePrefix } = resolvedStyleContext;
	const applyTextWithNewlines = (text: string): string => {
		const segments: string[] = text.split("\n");
		return segments.map((segment: string) => applyText(segment)).join("\n");
	};

	// After a skipped HTML comment, drop the next text's leading space if the text before ended with one,
	// so "a <!-- c --> b" renders as "a b".
	let dropLeadingSpace = false;
	for (let i = 0; i < tokens.length; i++) {
		const original = tokens[i];
		if (original === undefined) continue;
		let token: Token = original;
		if (dropLeadingSpace && token.type === "text" && !token.tokens?.length && /^[ \t]/.test(token.text)) {
			token = { ...token, text: token.text.replace(/^[ \t]+/, "") };
		}
		dropLeadingSpace = false;
		switch (token.type) {
			case "latex": {
				const latexToken = token as LatexToken;
				const rendered =
					!latexToken.pending && env.options.renderLatex !== false
						? (renderLatex(latexToken.text) ?? latexToken.raw)
						: latexToken.raw;
				result += applyTextWithNewlines(rendered);
				break;
			}

			case "escape":
				result += applyTextWithNewlines(env.options.preserveBackslashEscapes ? token.raw : token.text);
				break;

			case "text":
				// Text tokens in list items can have nested tokens for inline formatting
				if (token.tokens && token.tokens.length > 0) {
					result += renderInlineTokens(env, token.tokens, resolvedStyleContext);
				} else {
					result += applyTextWithNewlines(token.text);
				}
				break;

			case "paragraph":
				// Paragraph tokens contain nested inline tokens
				result += renderInlineTokens(env, token.tokens || [], resolvedStyleContext);
				break;

			case "strong": {
				const boldContent = renderInlineTokens(env, token.tokens || [], resolvedStyleContext);
				result += env.theme.bold(boldContent) + stylePrefix;
				break;
			}

			case "em": {
				const italicContent = renderInlineTokens(env, token.tokens || [], resolvedStyleContext);
				result += env.theme.italic(italicContent) + stylePrefix;
				break;
			}

			case "codespan":
				result += env.theme.code(token.text) + stylePrefix;
				break;

			case "link": {
				const linkText = renderInlineTokens(env, token.tokens || [], resolvedStyleContext);
				const styledLink = env.theme.link(env.theme.underline(linkText));
				if (getCapabilities().hyperlinks && isSafeHyperlinkTarget(token.href)) {
					// OSC 8: render as a clickable hyperlink. The URL is not printed inline,
					// so we always show only the link text regardless of whether it matches href.
					result += hyperlink(styledLink, token.href) + stylePrefix;
				} else {
					// Fallback, also for a target the terminal must not open (relative path, #anchor, javascript:): it has
					// no OSC 8 link, so the text alone would hide where the link goes.
					// Print URL in parentheses when text differs from href.
					// Compare raw token.text (not styled) against href for the equality check.
					// For mailto: links strip the prefix (autolinked emails use text="foo@bar.com"
					// but href="mailto:foo@bar.com").
					const hrefForComparison = token.href.startsWith("mailto:") ? token.href.slice(7) : token.href;
					if (token.text === token.href || token.text === hrefForComparison) {
						result += styledLink + stylePrefix;
					} else {
						result += styledLink + env.theme.linkUrl(` (${token.href})`) + stylePrefix;
					}
				}
				break;
			}

			case "br":
				result += "\n";
				break;

			case "del": {
				const delContent = renderInlineTokens(env, token.tokens || [], resolvedStyleContext);
				result += env.theme.strikethrough(delContent) + stylePrefix;
				break;
			}

			case "html":
				// Render inline HTML as plain text; comments are hidden
				if (token.raw.startsWith("<!--")) {
					dropLeadingSpace = i === 0 || /[ \t]$/.test(tokens[i - 1]?.raw ?? "");
				} else {
					result += applyTextWithNewlines(token.raw);
				}
				break;

			case "image":
				// The alt text stands for the image
				result += applyTextWithNewlines(token.text);
				break;

			default:
				// Other token types hold no inline text
				break;
		}
	}

	while (stylePrefix && result.endsWith(stylePrefix)) {
		result = result.slice(0, -stylePrefix.length);
	}

	return result;
}
