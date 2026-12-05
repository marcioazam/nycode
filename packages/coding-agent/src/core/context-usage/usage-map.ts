// A one-line proportional map of the context: each category takes cells in proportion to its tokens. `window` scales to
// the model's whole window, so free space shows; `fit` scales to 115% of what is used (at least 10,000 tokens), so a
// small session in a 1M window is still readable.
import type { CategoryUsage, ContextCategoryId } from "./breakdown.ts";

export type UsageMapMode = "window" | "fit";

/** The cell glyph of each category; free space is `·`. */
const GLYPHS: Readonly<Record<ContextCategoryId, string>> = {
	"system-base": "S",
	"project-docs": "D",
	capabilities: "K",
	"tools-builtin": "T",
	"tools-mcp": "M",
	"tools-extension": "X",
	"messages-user": "U",
	"messages-assistant": "A",
	thinking: "H",
	"tool-io": "I",
	"compaction-reserve": "R",
};
const FREE = "·";
const FIT_FLOOR = 10_000;
const FIT_HEADROOM = 1.15;

/** The tokens one map spans: the window, or (fit) the used tokens plus headroom with a floor. */
export function mapScale(mode: UsageMapMode, used: number, window: number): number {
	if (mode === "window" && window > 0) return window;
	return Math.max(Math.ceil(used * FIT_HEADROOM), FIT_FLOOR);
}

/**
 * `width` cells: every category with tokens gets at least one cell, the rest of the scale is free space, and the
 * compaction reserve sits at the end, where it is kept back.
 */
export function usageMap(categories: readonly CategoryUsage[], scale: number, width: number): string {
	const safeWidth = Math.floor(width);
	if (safeWidth <= 0 || !Number.isFinite(scale) || scale <= 0) return "";
	const shown = categories.filter((c) => Number.isFinite(c.tokens) && c.tokens > 0);
	const ordered = [
		...shown.filter((c) => c.id !== "compaction-reserve"),
		...shown.filter((c) => c.id === "compaction-reserve"),
	];
	const cells = ordered.map((c) => Math.max(1, Math.round((c.tokens / scale) * safeWidth)));
	// shrink the largest runs until the categories fit, so no category disappears and the line keeps its width
	while (cells.reduce((a, b) => a + b, 0) > safeWidth && cells.some((n) => n > 1)) {
		const largest = cells.indexOf(Math.max(...cells));
		const current = cells[largest];
		if (current === undefined || current <= 1) break;
		cells[largest] = current - 1;
	}
	const used = cells.reduce((a, b) => a + b, 0);
	const reserveAt = ordered.findIndex((c) => c.id === "compaction-reserve");
	const runs = ordered.map((c, i) => GLYPHS[c.id].repeat(cells[i] ?? 0));
	const free = FREE.repeat(Math.max(0, safeWidth - used));
	if (reserveAt < 0) return runs.join("") + free;
	return runs.slice(0, reserveAt).join("") + free + (runs[reserveAt] ?? "");
}

/** The legend of the glyphs that appear in a map. */
export function mapLegend(categories: readonly CategoryUsage[]): string {
	return categories
		.filter((c) => c.tokens > 0)
		.map((c) => `${GLYPHS[c.id]} ${c.label}`)
		.concat(`${FREE} free`)
		.join(", ");
}
