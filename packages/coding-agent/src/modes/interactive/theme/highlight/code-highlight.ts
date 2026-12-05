// Syntax highlighting of code blocks with the current theme.

import {
	getHighlightLanguageCount,
	highlight,
	supportsLanguage,
} from "../../../../syntax-highlight/syntax-highlight.ts";
import { getGlobalTheme, theme } from "../instance/theme-instance.ts";
import type { Theme } from "../theme.ts";

type CliHighlightTheme = Record<string, (s: string) => string>;

let cachedHighlightThemeFor: Theme | undefined;
let cachedCliHighlightTheme: CliHighlightTheme | undefined;

function buildCliHighlightTheme(t: Theme): CliHighlightTheme {
	return {
		default: (s: string) => t.fg("text", s),
		keyword: (s: string) => t.fg("syntaxKeyword", s),
		built_in: (s: string) => t.fg("syntaxType", s),
		literal: (s: string) => t.fg("syntaxNumber", s),
		number: (s: string) => t.fg("syntaxNumber", s),
		regexp: (s: string) => t.fg("syntaxString", s),
		string: (s: string) => t.fg("syntaxString", s),
		subst: (s: string) => t.fg("text", s),
		comment: (s: string) => t.fg("syntaxComment", s),
		doctag: (s: string) => t.fg("syntaxComment", s),
		meta: (s: string) => t.fg("muted", s),
		function: (s: string) => t.fg("syntaxFunction", s),
		title: (s: string) => t.fg("syntaxFunction", s),
		class: (s: string) => t.fg("syntaxType", s),
		type: (s: string) => t.fg("syntaxType", s),
		tag: (s: string) => t.fg("syntaxPunctuation", s),
		name: (s: string) => t.fg("syntaxKeyword", s),
		attr: (s: string) => t.fg("syntaxVariable", s),
		variable: (s: string) => t.fg("syntaxVariable", s),
		params: (s: string) => t.fg("syntaxVariable", s),
		operator: (s: string) => t.fg("syntaxOperator", s),
		punctuation: (s: string) => t.fg("syntaxPunctuation", s),
		emphasis: (s: string) => t.italic(s),
		strong: (s: string) => t.bold(s),
		link: (s: string) => t.underline(s),
		addition: (s: string) => t.fg("toolDiffAdded", s),
		deletion: (s: string) => t.fg("toolDiffRemoved", s),
	};
}

function getCliHighlightTheme(t: Theme): CliHighlightTheme {
	if (cachedHighlightThemeFor !== t || !cachedCliHighlightTheme) {
		cachedHighlightThemeFor = t;
		cachedCliHighlightTheme = buildCliHighlightTheme(t);
	}
	return cachedCliHighlightTheme;
}

/**
 * Highlight code with syntax coloring based on file extension or language.
 * Returns array of highlighted lines.
 */
export function highlightCode(code: string, lang?: string): string[] {
	// Validate language before highlighting to avoid stderr spam from cli-highlight
	const validLang = lang && supportsLanguage(lang) ? lang : undefined;
	// Skip highlighting when no valid language is specified. cli-highlight's
	// auto-detection is unreliable and can misidentify prose as AppleScript,
	// LiveCodeServer, etc., coloring random English words as keywords.
	if (!validLang) {
		return code.split("\n").map((line) => theme.fg("mdCodeBlock", line));
	}
	const opts = {
		language: validLang,
		ignoreIllegals: true,
		theme: getCliHighlightTheme(theme),
	};
	try {
		return highlight(code, opts).split("\n");
	} catch {
		return code.split("\n").map((line) => theme.fg("mdCodeBlock", line));
	}
}

/**
 * Highlights code for one owner, such as a tool row, and reuses the last result while the code, the language, the
 * theme and the registered grammars stay the same. Each owner keeps its own highlighter, so cached results live as long
 * as the code they show instead of in a process-wide cache.
 */
export class CodeHighlighter {
	private last?: {
		code: string;
		lang: string | undefined;
		theme: Theme | undefined;
		languageCount: number;
		lines: readonly string[];
	};

	/** Like {@link highlightCode}. The result is shared with later calls, so callers must not modify it. */
	highlight(code: string, lang: string | undefined): readonly string[] {
		// Renderers cannot tell a theme change from any other redraw, so the highlighter checks what its result depends on.
		const currentTheme = getGlobalTheme();
		const languageCount = getHighlightLanguageCount();
		const last = this.last;
		if (
			last?.code === code &&
			last.lang === lang &&
			last.theme === currentTheme &&
			last.languageCount === languageCount
		) {
			return last.lines;
		}
		const lines = highlightCode(code, lang);
		this.last = { code, lang, theme: currentTheme, languageCount, lines };
		return lines;
	}
}
