import type { Tokens } from "marked";
import { visibleWidth, wrapTextWithAnsi } from "../../ansi-text/ansi-text.ts";
import type { InlineStyleContext, RenderEnv } from "../markdown-types.ts";

function getOrderedListMarker(item: Tokens.ListItem): string | undefined {
	const match = /^(?: {0,3})(\d{1,9}[.)])[ \t]+/.exec(item.raw);
	return match ? `${match[1]} ` : undefined;
}

function getUnorderedListMarker(item: Tokens.ListItem): string | undefined {
	const match = /^(?: {0,3})([-+*])(?:[ \t]+|(?=\r?\n|$))/.exec(item.raw);
	return match ? `${match[1]} ` : undefined;
}

/**
 * Render a list with proper nesting support
 */
export function renderList(
	env: RenderEnv,
	token: Tokens.List,
	depth: number,
	width: number,
	styleContext?: InlineStyleContext,
): string[] {
	const lines: string[] = [];
	const indent = "    ".repeat(depth);
	// Use the list's start property (defaults to 1 for ordered lists)
	const startNumber = typeof token.start === "number" ? token.start : 1;

	for (let i = 0; i < token.items.length; i++) {
		const item = token.items[i];
		if (item === undefined) continue;
		const isLastItem = i === token.items.length - 1;
		const bullet = token.ordered
			? env.options.preserveOrderedListMarkers
				? (getOrderedListMarker(item) ?? `${startNumber + i}. `)
				: `${startNumber + i}. `
			: env.options.preserveOrderedListMarkers
				? (getUnorderedListMarker(item) ?? "- ")
				: "- ";
		const taskMarker = item.task ? `[${item.checked ? "x" : " "}] ` : "";
		const marker = bullet + taskMarker;
		const firstPrefix = indent + env.theme.listBullet(marker) + (styleContext?.stylePrefix ?? "");
		const continuationPrefix = indent + " ".repeat(visibleWidth(marker));
		const itemWidth = Math.max(1, width - visibleWidth(firstPrefix));
		let renderedAnyLine = false;

		for (const itemToken of item.tokens) {
			if (itemToken.type === "list") {
				for (const line of renderList(env, itemToken as Tokens.List, depth + 1, width, styleContext))
					lines.push(line);
				renderedAnyLine = true;
				continue;
			}

			const itemLines = env.renderToken(itemToken, itemWidth, undefined, styleContext);
			for (const line of itemLines) {
				for (const wrappedLine of wrapTextWithAnsi(line, itemWidth)) {
					const linePrefix = renderedAnyLine ? continuationPrefix : firstPrefix;
					lines.push(linePrefix + wrappedLine);
					renderedAnyLine = true;
				}
			}
		}

		if (!renderedAnyLine) {
			lines.push(firstPrefix);
		}

		if (token.loose && !isLastItem) {
			lines.push("");
		}
	}

	return lines;
}
