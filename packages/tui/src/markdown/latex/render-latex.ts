import { LatexParser } from "./latex-parser.ts";
import { type LayoutNode, PROTECTED_SPACE, RESERVED_CHARACTER_PATTERN, renderLayout } from "./math-layout.ts";

export interface RenderLatexOptions {
	/** Stack fractions and operator limits vertically for display math (default: false). */
	display?: boolean;
}

/**
 * Render a basic LaTeX math expression as terminal-friendly Unicode text.
 * Returns undefined when the expression contains unsupported or malformed syntax.
 */
export function renderLatex(source: string, options: RenderLatexOptions = {}): string | undefined {
	if (RESERVED_CHARACTER_PATTERN.test(source)) {
		return undefined;
	}
	const layoutNodes: LayoutNode[] = [];
	const rendered = new LatexParser(source, layoutNodes, options.display === true).render();
	if (rendered === undefined) {
		return undefined;
	}
	if (layoutNodes.length === 0) {
		return rendered.replaceAll(PROTECTED_SPACE, " ");
	}
	const lines = renderLayout(rendered, layoutNodes).lines;
	let indentation = Number.POSITIVE_INFINITY;
	for (const line of lines) {
		if (line.trim()) indentation = Math.min(indentation, line.length - line.trimStart().length);
	}
	const output = lines
		.map((line) => line.slice(indentation).trimEnd())
		.join("\n")
		.trimEnd()
		.replaceAll(PROTECTED_SPACE, " ");
	return /[\u{f0000}-\u{f0005}]/u.test(output) ? undefined : output;
}
