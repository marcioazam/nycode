import { truncateToWidth, visibleWidth } from "../ansi-text/ansi-text.ts";
import { isImageLine } from "../image/terminal-image.ts";
import { getScrollbarGeometry, getScrollViewBox, type LayoutFrame } from "../layout/layout.ts";
import type { ScrollView } from "../layout/scroll-view.ts";
import { compositeTuiLine } from "../tui/overlay/overlay-compositing.ts";
import { isPrimaryPress, type SgrMouseEvent } from "./mouse/sgr-mouse.ts";

/** Screen cells of the drawn jump-to-end label. */
export interface ScrollToEndIndicatorRect {
	row: number;
	column: number;
	width: number;
}

/**
 * Centers the jump-to-end label on the last visible row of a follow-end scroll view scrolled away from its end.
 * Returns the screen unchanged and no rect when there is nothing to draw.
 */
export function compositeScrollToEndIndicator(
	screen: string[],
	layout: LayoutFrame,
	scrollView: ScrollView,
	indicator: (() => string) | undefined,
	width: number,
): { screen: string[]; rect: ScrollToEndIndicatorRect | undefined } {
	const unchanged = { screen, rect: undefined };
	if (!indicator || !scrollView.followEnd || scrollView.isFollowingEnd) return unchanged;
	const box = getScrollViewBox(layout, scrollView);
	if (!box || box.clip.width <= 0 || box.clip.height <= 0) return unchanged;
	const { clip } = box;
	const row = clip.y + clip.height - 1;
	if (row >= screen.length || isImageLine(screen[row] ?? "")) return unchanged;
	const scrollbarColumn = getScrollbarGeometry(box)?.column;
	const label = truncateToWidth(indicator(), clip.width, "");
	const column = clip.x + Math.floor((clip.width - visibleWidth(label)) / 2);
	const rightEdge = scrollbarColumn ?? clip.x + clip.width;
	const text = truncateToWidth(label, Math.max(0, rightEdge - column), "");
	const textWidth = visibleWidth(text);
	if (textWidth === 0) return unchanged;
	const result = [...screen];
	result[row] = compositeTuiLine(result[row] ?? "", text, column, textWidth, width);
	return { screen: result, rect: { row, column, width: textWidth } };
}

/** Whether a primary press lands on the drawn label. */
export function hitsScrollToEndIndicator(rect: ScrollToEndIndicatorRect | undefined, event: SgrMouseEvent): boolean {
	if (!rect || !isPrimaryPress(event)) return false;
	return event.y === rect.row && event.x >= rect.column && event.x < rect.column + rect.width;
}
