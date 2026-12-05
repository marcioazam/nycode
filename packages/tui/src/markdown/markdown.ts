import type { Token, Tokens, TokensList } from "marked";
import { applyBackgroundToLine, flattenLines, visibleWidth, wrapTextWithAnsi } from "../ansi-text/ansi-text.ts";
import { isImageLine } from "../image/terminal-image.ts";
import type { Component } from "../tui/component.ts";
import { renderInlineTokens } from "./blocks/markdown-inline.ts";
import { renderList } from "./blocks/markdown-lists.ts";
import { renderTable } from "./blocks/markdown-tables.ts";
import { renderLatex } from "./latex/render-latex.ts";
import { parseMarkdown } from "./markdown-parser.ts";
import type {
	DefaultTextStyle,
	InlineStyleContext,
	LatexToken,
	MarkdownOptions,
	MarkdownTheme,
	RenderEnv,
} from "./markdown-types.ts";
import { sanitizeMarkdownSource } from "./source-sanitizer.ts";
import { stripHtmlComments } from "./token-cleanup.ts";

/** A top-level block of the last render, keyed by its source, reused by the next render. */
interface RenderedBlock {
	/** Width and type of the following block (which decides the spacing) that the lines were rendered for. */
	width: number;
	nextTokenType: string | undefined;
	lines: string[];
	/** Highlighted lines of the block's code, keyed by language and source; they survive a resize or new spacing. */
	highlightedCode: Map<string, string[]>;
}

export class Markdown implements Component {
	private text: string;
	private paddingX: number; // Left/right padding
	private paddingY: number; // Top/bottom padding
	private defaultTextStyle?: DefaultTextStyle | undefined;
	private theme: MarkdownTheme;
	private options: MarkdownOptions;
	private defaultStylePrefix?: string | undefined;

	// Cache for rendered output
	private cachedText?: string | undefined;
	private cachedWidth?: number | undefined;
	private cachedLines?: string[] | undefined;
	// Parsed tokens depend only on the source, so they survive theme and width invalidation. Held weakly: a token tree is
	// about ten times the size of its source, and every message of a long transcript keeps a Markdown component. The
	// tokens survive a burst of re-renders, such as a theme preview, and are collected afterwards.
	private cachedTokens?: WeakRef<{ source: string; tokens: TokensList }> | undefined;
	// The last render's top-level blocks. While a message streams only its last block changes, so a render styles and
	// wraps only that block. Each render keeps only the blocks it used, which drops a streamed block's earlier versions.
	// Held weakly like the tokens: the blocks repeat the source in their keys and the code in their highlighting, and
	// only a burst of renders, such as streaming or a resize, needs them.
	private blocks?: WeakRef<Map<string, RenderedBlock>> | undefined;
	// Highlighted code of the block being rendered, only set while renderBlock runs.
	private blockHighlightedCode?: Map<string, string[]> | undefined;
	private readonly env: RenderEnv;

	constructor(
		text: string,
		paddingX: number,
		paddingY: number,
		theme: MarkdownTheme,
		defaultTextStyle?: DefaultTextStyle,
		options?: MarkdownOptions,
	) {
		this.text = text;
		this.paddingX = paddingX;
		this.paddingY = paddingY;
		this.theme = theme;
		this.defaultTextStyle = defaultTextStyle;
		this.options = options ? { ...options } : {};
		this.env = {
			theme: this.theme,
			options: this.options,
			defaultInlineStyleContext: () => this.getDefaultInlineStyleContext(),
			renderToken: (token, width, nextTokenType, styleContext) =>
				this.renderToken(token, width, nextTokenType, styleContext),
		};
	}

	setText(text: string): void {
		this.text = text;
		this.clearRenderCache();
	}

	invalidate(): void {
		this.clearRenderCache();
		// The theme may have changed, which changes every styled line and the default style's prefix.
		this.blocks = undefined;
		this.defaultStylePrefix = undefined;
	}

	private clearRenderCache(): void {
		this.cachedText = undefined;
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): readonly string[] {
		// Check cache
		if (this.cachedLines && this.cachedText === this.text && this.cachedWidth === width) {
			return this.cachedLines;
		}

		// The margins never take the last column: at a width the padding does not fit, a clamped content width would
		// overflow the line.
		const paddingX = Math.min(this.paddingX, Math.max(0, Math.floor((width - 1) / 2)));
		const contentWidth = Math.max(1, width - paddingX * 2);
		const source = sanitizeMarkdownSource(this.text);
		const text = this.options.transform?.(source, contentWidth) ?? source;

		// Don't render anything if there's no actual text
		if (!text || text.trim() === "") {
			this.blocks = undefined;
			const result: string[] = [];
			// Update cache
			this.cachedText = this.text;
			this.cachedWidth = width;
			this.cachedLines = result;
			return result;
		}

		// Replace tabs with 3 spaces for consistent rendering
		const normalizedText = text.replace(/\t/g, "   ");

		let contentLines: string[];
		try {
			contentLines = this.renderBlocks(normalizedText, width, paddingX, contentWidth);
		} catch (error) {
			// Nesting deeper than the stack, in the lexer or in a renderer, throws RangeError. Show the source as plain
			// text instead; any other error is a defect and propagates.
			if (!(error instanceof RangeError)) throw error;
			this.blocks = undefined;
			this.cachedTokens = undefined;
			contentLines = this.renderPlainText(normalizedText, width, paddingX, contentWidth);
		}

		// Add top/bottom padding (empty lines)
		const bgFn = this.defaultTextStyle?.bgColor;
		const emptyLine = " ".repeat(width);
		const emptyLines: string[] = [];
		for (let i = 0; i < this.paddingY; i++) {
			const line = bgFn ? applyBackgroundToLine(emptyLine, width, bgFn) : emptyLine;
			emptyLines.push(line);
		}
		flattenLines(emptyLines);

		// Combine top padding, content, and bottom padding
		const result = emptyLines.concat(contentLines, emptyLines);

		// Update cache
		this.cachedText = this.text;
		this.cachedWidth = width;
		this.cachedLines = result;

		return result.length > 0 ? result : [""];
	}

	/** Lex the text and render its top-level blocks, reusing the blocks of the last render that did not change. */
	private renderBlocks(normalizedText: string, width: number, paddingX: number, contentWidth: number): string[] {
		// Parse markdown to HTML-like tokens
		const cached = this.cachedTokens?.deref();
		let tokens = cached?.source === normalizedText ? cached.tokens : undefined;
		if (!tokens) {
			tokens = parseMarkdown(normalizedText);
			this.cachedTokens = new WeakRef({ source: normalizedText, tokens });
		}

		// A reference link resolves through a definition anywhere in the text, so blocks with the same source can render
		// differently; such texts are rare in practice and render without reusing blocks.
		const reuseBlocks = Object.keys(tokens.links).length === 0;
		const previousBlocks = this.blocks?.deref();
		const blocks = new Map<string, RenderedBlock>();
		this.blocks = new WeakRef(blocks);
		const contentLines: string[] = [];
		for (const [i, token] of tokens.entries()) {
			const nextTokenType = tokens[i + 1]?.type;
			const reused = reuseBlocks ? (blocks.get(token.raw) ?? previousBlocks?.get(token.raw)) : undefined;
			const block = reused ?? { width: -1, nextTokenType, lines: [], highlightedCode: new Map() };
			if (block.width !== width || block.nextTokenType !== nextTokenType) {
				this.renderBlock(block, token, nextTokenType, width, paddingX, contentWidth);
			}
			if (reuseBlocks) blocks.set(token.raw, block);
			for (const line of block.lines) {
				contentLines.push(line);
			}
		}
		return contentLines;
	}

	private renderPlainText(text: string, width: number, paddingX: number, contentWidth: number): string[] {
		const block: RenderedBlock = { width: -1, nextTokenType: undefined, lines: [], highlightedCode: new Map() };
		const token: Token = { type: "paragraph", raw: text, text, tokens: [{ type: "text", raw: text, text }] };
		this.renderBlock(block, token, undefined, width, paddingX, contentWidth);
		return block.lines;
	}

	/** Render one top-level block to output lines: wrapped, with margins, and padded or backgrounded to the width. */
	private renderBlock(
		block: RenderedBlock,
		token: Token,
		nextTokenType: string | undefined,
		width: number,
		paddingX: number,
		contentWidth: number,
	): void {
		this.blockHighlightedCode = block.highlightedCode;
		const margin = " ".repeat(paddingX);
		const bgFn = this.defaultTextStyle?.bgColor;
		const lines: string[] = [];
		// Image lines skip wrapping, so split them here: hard breaks after an image must stay separate rows.
		const tokenLines = this.renderToken(token, contentWidth, nextTokenType).flatMap((line) =>
			isImageLine(line) ? line.split("\n") : [line],
		);
		for (const line of tokenLines) {
			if (isImageLine(line)) {
				lines.push(line);
				continue;
			}
			for (const wrappedLine of wrapTextWithAnsi(line, contentWidth)) {
				const lineWithMargins = margin + wrappedLine + margin;
				if (bgFn) {
					lines.push(applyBackgroundToLine(lineWithMargins, width, bgFn));
				} else {
					// No background - just pad to width
					const paddingNeeded = Math.max(0, width - visibleWidth(lineWithMargins));
					lines.push(lineWithMargins + " ".repeat(paddingNeeded));
				}
			}
		}
		this.blockHighlightedCode = undefined;
		flattenLines(lines);
		block.lines = lines;
		block.width = width;
		block.nextTokenType = nextTokenType;
	}

	/**
	 * Apply default text style to a string.
	 * This is the base styling applied to all text content.
	 * NOTE: Background color is NOT applied here - it's applied at the padding stage
	 * to ensure it extends to the full line width.
	 */
	/** Style plain block text with the enclosing context (e.g. a blockquote's), else the default text style. */
	private applyBlockTextStyle(text: string, styleContext?: InlineStyleContext): string {
		return styleContext ? styleContext.applyText(text) : this.applyDefaultStyle(text);
	}

	private applyDefaultStyle(text: string): string {
		if (!this.defaultTextStyle) {
			return text;
		}

		let styled = text;

		// Apply foreground color (NOT background - that's applied at padding stage)
		if (this.defaultTextStyle.color) {
			styled = this.defaultTextStyle.color(styled);
		}

		// Apply text decorations using this.theme
		if (this.defaultTextStyle.bold) {
			styled = this.theme.bold(styled);
		}
		if (this.defaultTextStyle.italic) {
			styled = this.theme.italic(styled);
		}
		if (this.defaultTextStyle.strikethrough) {
			styled = this.theme.strikethrough(styled);
		}
		if (this.defaultTextStyle.underline) {
			styled = this.theme.underline(styled);
		}

		return styled;
	}

	private getDefaultStylePrefix(): string {
		if (!this.defaultTextStyle) {
			return "";
		}

		if (this.defaultStylePrefix !== undefined) {
			return this.defaultStylePrefix;
		}

		const sentinel = "\u0000";
		let styled = sentinel;

		if (this.defaultTextStyle.color) {
			styled = this.defaultTextStyle.color(styled);
		}

		if (this.defaultTextStyle.bold) {
			styled = this.theme.bold(styled);
		}
		if (this.defaultTextStyle.italic) {
			styled = this.theme.italic(styled);
		}
		if (this.defaultTextStyle.strikethrough) {
			styled = this.theme.strikethrough(styled);
		}
		if (this.defaultTextStyle.underline) {
			styled = this.theme.underline(styled);
		}

		const sentinelIndex = styled.indexOf(sentinel);
		this.defaultStylePrefix = sentinelIndex >= 0 ? styled.slice(0, sentinelIndex) : "";
		return this.defaultStylePrefix;
	}

	private getStylePrefix(styleFn: (text: string) => string): string {
		const sentinel = "\u0000";
		const styled = styleFn(sentinel);
		const sentinelIndex = styled.indexOf(sentinel);
		return sentinelIndex >= 0 ? styled.slice(0, sentinelIndex) : "";
	}

	private getDefaultInlineStyleContext(): InlineStyleContext {
		return {
			applyText: (text: string) => this.applyDefaultStyle(text),
			stylePrefix: this.getDefaultStylePrefix(),
		};
	}

	private renderToken(
		token: Token,
		width: number,
		nextTokenType?: string,
		styleContext?: InlineStyleContext,
	): string[] {
		const lines: string[] = [];

		switch (token.type) {
			case "heading": {
				const headingLevel = token.depth;
				const headingPrefix = `${"#".repeat(headingLevel)} `;

				// Build a heading-specific style context so inline tokens (codespan, bold, etc.)
				// restore heading styling after their own ANSI resets instead of falling back to
				// the default text style.
				let headingStyleFn: (text: string) => string;
				if (headingLevel === 1) {
					headingStyleFn = (text: string) => this.theme.heading(this.theme.bold(this.theme.underline(text)));
				} else {
					headingStyleFn = (text: string) => this.theme.heading(this.theme.bold(text));
				}

				const headingStyleContext: InlineStyleContext = {
					applyText: headingStyleFn,
					stylePrefix: this.getStylePrefix(headingStyleFn),
				};

				const headingText = renderInlineTokens(this.env, token.tokens || [], headingStyleContext);
				const styledHeading = headingLevel >= 3 ? headingStyleFn(headingPrefix) + headingText : headingText;
				lines.push(styledHeading);
				if (nextTokenType && nextTokenType !== "space") {
					lines.push(""); // Add spacing after headings (unless space token follows)
				}
				break;
			}

			case "paragraph": {
				const paragraphText = renderInlineTokens(this.env, token.tokens || [], styleContext);
				lines.push(paragraphText);
				// Don't add spacing if next token is space or list
				if (nextTokenType && nextTokenType !== "list" && nextTokenType !== "space") {
					lines.push("");
				}
				break;
			}

			case "text":
				lines.push(renderInlineTokens(this.env, [token], styleContext));
				break;

			case "latexBlock": {
				const latexToken = token as LatexToken;
				let rendered =
					!latexToken.pending && this.options.renderLatex !== false
						? renderLatex(latexToken.text, { display: true })
						: undefined;
				// A 2D layout cannot be wrapped row by row; fall back to the raw source when it does not fit.
				if (rendered === undefined || rendered.split("\n").some((line) => visibleWidth(line) > width)) {
					rendered = latexToken.raw.trim();
				}
				for (const line of rendered.split("\n")) {
					lines.push(this.applyBlockTextStyle(line, styleContext));
				}
				if (nextTokenType && nextTokenType !== "space") {
					lines.push("");
				}
				break;
			}

			case "code": {
				const indent = this.theme.codeBlockIndent ?? "  ";
				lines.push(this.theme.codeBlockBorder(`\`\`\`${token.lang || ""}`));
				if (this.theme.highlightCode) {
					const key = `${token.lang ?? ""}\0${token.text}`;
					let highlighted = this.blockHighlightedCode?.get(key);
					if (!highlighted) {
						highlighted = this.theme.highlightCode(token.text, token.lang);
						this.blockHighlightedCode?.set(key, highlighted);
					}
					for (const hlLine of highlighted) {
						lines.push(`${indent}${hlLine}`);
					}
				} else {
					// Split code by newlines and style each line
					const codeLines = token.text.split("\n");
					for (const codeLine of codeLines) {
						lines.push(`${indent}${this.theme.codeBlock(codeLine)}`);
					}
				}
				lines.push(this.theme.codeBlockBorder("```"));
				if (nextTokenType && nextTokenType !== "space") {
					lines.push(""); // Add spacing after code blocks (unless space token follows)
				}
				break;
			}

			case "list": {
				for (const line of renderList(this.env, token as Tokens.List, 0, width, styleContext)) lines.push(line);
				// Don't add spacing after lists if a space token follows
				// (the space token will handle it)
				break;
			}

			case "table": {
				for (const line of renderTable(this.env, token as Tokens.Table, width, nextTokenType, styleContext)) {
					lines.push(line);
				}
				break;
			}

			case "blockquote": {
				const quoteStyle = (text: string) => this.theme.quote(this.theme.italic(text));
				const quoteStylePrefix = this.getStylePrefix(quoteStyle);
				const applyQuoteStyle = (line: string): string => {
					if (!quoteStylePrefix) {
						return quoteStyle(line);
					}
					const lineWithReappliedStyle = line.replace(/\x1b\[0m/g, `\x1b[0m${quoteStylePrefix}`);
					return quoteStyle(lineWithReappliedStyle);
				};

				// With no room for another border ("│ " plus at least one content column), render the
				// nested content without one. Otherwise each extra level re-wraps every child line at
				// width 1 and the output grows exponentially with nesting depth.
				if (width < 3) {
					const quoteTokens = token.tokens || [];
					for (const [i, quoteToken] of quoteTokens.entries()) {
						for (const line of this.renderToken(quoteToken, width, quoteTokens[i + 1]?.type, styleContext)) {
							lines.push(line);
						}
					}
					break;
				}

				// Calculate available width for quote content (subtract border "│ " = 2 chars)
				const quoteContentWidth = width - 2;

				// Blockquotes contain block-level tokens (paragraph, list, code, etc.), so render
				// children with renderToken() instead of renderInlineTokens().
				// Default message style should not apply inside blockquotes.
				const quoteInlineStyleContext: InlineStyleContext = {
					applyText: (text: string) => text,
					stylePrefix: quoteStylePrefix,
				};
				const quoteTokens = token.tokens || [];
				const renderedQuoteLines: string[] = [];
				for (const [i, quoteToken] of quoteTokens.entries()) {
					const nextQuoteToken = quoteTokens[i + 1];
					for (const line of this.renderToken(
						quoteToken,
						quoteContentWidth,
						nextQuoteToken?.type,
						quoteInlineStyleContext,
					)) {
						renderedQuoteLines.push(line);
					}
				}

				// Avoid rendering an extra empty quote line before the outer blockquote spacing.
				while (renderedQuoteLines.length > 0 && renderedQuoteLines[renderedQuoteLines.length - 1] === "") {
					renderedQuoteLines.pop();
				}

				for (const quoteLine of renderedQuoteLines) {
					const styledLine = applyQuoteStyle(quoteLine);
					const wrappedLines = wrapTextWithAnsi(styledLine, quoteContentWidth);
					for (const wrappedLine of wrappedLines) {
						lines.push(this.theme.quoteBorder("│ ") + wrappedLine);
					}
				}
				if (nextTokenType && nextTokenType !== "space") {
					lines.push(""); // Add spacing after blockquotes (unless space token follows)
				}
				break;
			}

			case "hr":
				lines.push(this.theme.hr("─".repeat(Math.min(width, 80))));
				if (nextTokenType && nextTokenType !== "space") {
					lines.push(""); // Add spacing after horizontal rules (unless space token follows)
				}
				break;

			case "html":
				// Render HTML as plain text (escaped for terminal), without its comments
				lines.push(this.applyBlockTextStyle(stripHtmlComments(token.raw).trim(), styleContext));
				break;

			case "space":
				// Space tokens represent blank lines in markdown
				lines.push("");
				break;

			default:
				// Link definitions and checkboxes hold no text; the blocks above are all the lexer emits to render
				break;
		}

		return lines;
	}
}
