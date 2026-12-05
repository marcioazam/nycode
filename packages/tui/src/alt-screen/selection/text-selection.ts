import {
	extractAnsiCode,
	getGraphemeCellRange,
	getOsc8LinkAtColumn,
	getWordSegmenter,
	sliceByColumn,
	stripTerminalSequences,
	visibleWidth,
} from "../../ansi-text/ansi-text.ts";
import { isImageLine, isSafeHyperlinkTarget } from "../../image/terminal-image.ts";
import { getScrollViewBox, getScrollViewsAt, type LayoutFrame } from "../../layout/layout.ts";
import type { ScrollView } from "../../layout/scroll-view.ts";
import type { Terminal } from "../../terminal/terminal.ts";
import type { SgrMouseEvent } from "../mouse/sgr-mouse.ts";

export const DOUBLE_CLICK_INTERVAL_MS = 500;
// Regular mode delegates double-click selection to the terminal emulator. Fullscreen owns mouse selection,
// so it uses iTerm2's default "characters considered part of a word" set:
// https://github.com/gnachman/iTerm2/blob/7f4ff739721f95d0b93003d8701c4523a7edf261/sources/Settings/iTermPreferences.m#L743
const TERMINAL_WORD_SELECTION_JOINERS = new Set(["/", "-", "+", "\\", "~", "_", "."]);
const wordSegmenter = getWordSegmenter();

interface SelectionPoint {
	row: number;
	col: number;
	scrollView?: ScrollView | undefined;
	/** Whether this point lies between terminal cells rather than on a cell. */
	boundary?: boolean;
}

interface SelectionRange {
	start: SelectionPoint;
	end: SelectionPoint;
}

type SelectionGranularity = "character" | "word" | "line";

interface ClickTarget {
	timestamp: number;
	count: number;
	row: number;
	scrollView: ScrollView | undefined;
	wordStart: number;
	wordEnd: number;
}

interface WordSegment {
	start: number;
	end: number;
	selectable: boolean;
	joiner: boolean;
}

export interface TextSelectionHost {
	readonly terminal: Terminal;
	getLayout(): LayoutFrame | undefined;
	/** The lines of the last rendered frame, one per terminal row. */
	getScreen(): readonly string[];
	hasOverlay(): boolean;
	requestRender(): void;
	requestViewRender(): void;
	/** Open a safe OSC 8 target clicked in the transcript; undefined when the host opens no links. */
	readonly openLink: ((url: string) => void) | undefined;
	/** Dispatch a click to components: undefined when none handled it, else whether to render. */
	dispatchClick(event: SgrMouseEvent, clickCount: number): boolean | undefined;
	/** A drag or click selection ended on a mouse release. */
	onSelectionReleased(): void;
}

function canJoin(left: WordSegment, right: WordSegment): boolean {
	return left.selectable && right.selectable && (left.joiner || right.joiner);
}

function applySelectionHighlight(text: string): string {
	let result = "\x1b[7m";
	let index = 0;
	while (index < text.length) {
		const ansi = extractAnsiCode(text, index);
		if (!ansi) {
			result += text[index];
			index += 1;
			continue;
		}
		result += ansi.code;
		if (ansi.code.endsWith("m")) result += "\x1b[7m";
		index += ansi.length;
	}
	return `${result}\x1b[27m`;
}

function getSelectionColumns(
	line: string,
	row: number,
	selection: SelectionRange,
	minColumn = 0,
	maxColumn = visibleWidth(line),
): { start: number; end: number } {
	const lineWidth = visibleWidth(line);
	let start = Math.max(0, minColumn);
	let end = Math.min(lineWidth, maxColumn);
	if (row === selection.start.row) {
		start = getGraphemeCellRange(line, selection.start.col)?.start ?? Math.min(selection.start.col, lineWidth);
	}
	if (row === selection.end.row) {
		end = selection.end.boundary
			? Math.min(selection.end.col, lineWidth)
			: (getGraphemeCellRange(line, selection.end.col)?.end ?? Math.min(selection.end.col + 1, lineWidth));
	}
	return { start: Math.max(minColumn, start), end: Math.min(maxColumn, end) };
}

/** Application-owned mouse text selection (character, word and line granularity) with drag auto-scroll. */
export class TextSelection {
	private readonly host: TextSelectionHost;
	private anchor: SelectionPoint | undefined;
	private focus: SelectionPoint | undefined;
	private granularity: SelectionGranularity = "character";
	private initialRange: SelectionRange | undefined;
	private lastClick: ClickTarget | undefined;
	private dragPointer: { x: number; y: number } | undefined;
	private autoScrollDirection: -1 | 0 | 1 = 0;
	private autoScrollTimer: NodeJS.Timeout | undefined;
	private pressActive = false;
	private pressedUrl: string | undefined;
	private dragged = false;

	constructor(host: TextSelectionHost) {
		this.host = host;
	}

	/** Whether a primary-button press that may extend the selection is in progress. */
	get isPressActive(): boolean {
		return this.pressActive;
	}

	/** Ends a press gesture without dropping the selection. */
	endPress(): void {
		this.stopAutoScroll();
		this.pressActive = false;
	}

	clear(): void {
		this.endPress();
		this.anchor = undefined;
		this.focus = undefined;
		this.granularity = "character";
		this.initialRange = undefined;
		this.pressedUrl = undefined;
		this.dragged = false;
	}

	/** Clears the selection and the multi-click history. */
	reset(): void {
		this.clear();
		this.lastClick = undefined;
	}

	/** Cancels the gesture when the terminal loses focus; true when a visible selection was dropped. */
	cancelOnFocusOut(): boolean {
		const hadActiveSelection = this.pressActive;
		const hadNonEmptyActiveSelection = hadActiveSelection && this.getBounds() !== undefined;
		this.endPress();
		this.pressedUrl = undefined;
		this.dragged = false;
		if (hadActiveSelection) {
			this.anchor = undefined;
			this.focus = undefined;
			this.granularity = "character";
			this.initialRange = undefined;
		}
		this.lastClick = undefined;
		return hadNonEmptyActiveSelection;
	}

	private getScrollPoint(scrollView: ScrollView, x: number, y: number): SelectionPoint | undefined {
		const layout = this.host.getLayout();
		if (!layout) return undefined;
		const box = getScrollViewBox(layout, scrollView);
		if (!box || box.rect.height <= 0 || box.clip.height <= 0) return undefined;
		const visibleTop = Math.max(0, box.rect.y, box.clip.y);
		const visibleBottom = Math.min(
			this.host.terminal.rows - 1,
			box.rect.y + box.rect.height - 1,
			box.clip.y + box.clip.height - 1,
		);
		if (visibleBottom < visibleTop) return undefined;
		const pointerRow = Math.max(visibleTop, Math.min(visibleBottom, y));
		const maxContentRow = Math.max(0, (box.scrollContentLines?.length ?? 1) - 1);
		return {
			row: Math.max(0, Math.min(maxContentRow, scrollView.scrollTop + pointerRow - box.rect.y)),
			col: Math.max(0, Math.min(box.rect.width - 1, x - box.rect.x)),
			scrollView,
		};
	}

	private getPoint(event: SgrMouseEvent, scrollView: ScrollView | undefined): SelectionPoint {
		if (scrollView) {
			const point = this.getScrollPoint(scrollView, event.x, event.y);
			if (point) return point;
		}
		return {
			row: Math.max(0, Math.min(this.host.terminal.rows - 1, event.y)),
			col: Math.max(0, Math.min(this.host.terminal.columns - 1, event.x)),
		};
	}

	private getSourceLine(point: SelectionPoint): string {
		const layout = this.host.getLayout();
		if (point.scrollView && layout) {
			const lines = getScrollViewBox(layout, point.scrollView)?.scrollContentLines;
			if (lines) return lines[point.row] ?? "";
		}
		return this.host.getScreen()[point.row] ?? "";
	}

	private getWordSelection(point: SelectionPoint): SelectionRange | undefined {
		const line = stripTerminalSequences(this.getSourceLine(point));
		const segments: WordSegment[] = [];
		let start = 0;
		for (const segment of wordSegmenter.segment(line)) {
			const end = start + visibleWidth(segment.segment);
			const joiner = TERMINAL_WORD_SELECTION_JOINERS.has(segment.segment);
			segments.push({ start, end, selectable: segment.isWordLike === true || joiner, joiner });
			start = end;
		}
		const clickedIndex = segments.findIndex((segment) => point.col >= segment.start && point.col < segment.end);
		const clicked = segments[clickedIndex];
		if (!clicked) return undefined;

		let first = clicked;
		for (let index = clickedIndex - 1; index >= 0; index--) {
			const previous = segments[index];
			if (!previous || !canJoin(previous, first)) break;
			first = previous;
		}
		let last = clicked;
		for (let index = clickedIndex + 1; index < segments.length; index++) {
			const next = segments[index];
			if (!next || !canJoin(last, next)) break;
			last = next;
		}
		return {
			start: { ...point, col: first.start },
			end: { ...point, col: last.end, boundary: true },
		};
	}

	private getLineSelection(point: SelectionPoint): SelectionRange {
		return {
			start: { ...point, col: 0 },
			end: { ...point, col: visibleWidth(this.getSourceLine(point)), boundary: true },
		};
	}

	private updateFocus(point: SelectionPoint): void {
		if (this.granularity === "character" || !this.initialRange) {
			this.focus = point;
			return;
		}
		const range = this.granularity === "word" ? this.getWordSelection(point) : this.getLineSelection(point);
		if (!range) return;
		const initial = this.initialRange;
		const targetBeforeInitial =
			range.start.row < initial.start.row ||
			(range.start.row === initial.start.row && range.start.col < initial.start.col);
		if (targetBeforeInitial) {
			this.anchor = initial.end;
			this.focus = range.start;
		} else {
			this.anchor = initial.start;
			this.focus = range.end;
		}
	}

	private getClickCount(point: SelectionPoint, word: SelectionRange | undefined): number {
		const now = Date.now();
		const previous = this.lastClick;
		const count =
			word &&
			previous &&
			now - previous.timestamp <= DOUBLE_CLICK_INTERVAL_MS &&
			previous.row === point.row &&
			previous.scrollView === point.scrollView &&
			previous.wordStart === word.start.col &&
			previous.wordEnd === word.end.col
				? (previous.count % 3) + 1
				: 1;
		this.lastClick = word
			? {
					timestamp: now,
					count,
					row: point.row,
					scrollView: point.scrollView,
					wordStart: word.start.col,
					wordEnd: word.end.col,
				}
			: undefined;
		return count;
	}

	private updateAutoScroll(event: SgrMouseEvent): void {
		const scrollView = this.anchor?.scrollView;
		const layout = this.host.getLayout();
		if (!scrollView || !layout) {
			this.stopAutoScroll();
			return;
		}
		const box = getScrollViewBox(layout, scrollView);
		if (!box || box.rect.height <= 0 || box.clip.height <= 0) {
			this.stopAutoScroll();
			return;
		}
		const visibleTop = Math.max(0, box.rect.y, box.clip.y);
		const visibleBottom = Math.min(
			this.host.terminal.rows - 1,
			box.rect.y + box.rect.height - 1,
			box.clip.y + box.clip.height - 1,
		);
		this.dragPointer = { x: event.x, y: event.y };
		this.autoScrollDirection = event.y <= visibleTop ? -1 : event.y >= visibleBottom ? 1 : 0;
		if (this.autoScrollDirection === 0) {
			this.stopAutoScroll();
			return;
		}
		if (this.autoScrollTimer) return;
		this.autoScrollTimer = setInterval(() => this.autoScroll(), 50);
		this.autoScrollTimer.unref();
	}

	private autoScroll(): void {
		const scrollView = this.anchor?.scrollView;
		const pointer = this.dragPointer;
		const direction = this.autoScrollDirection;
		if (!scrollView || !pointer || direction === 0) {
			this.stopAutoScroll();
			return;
		}
		const remaining = scrollView.scrollBy(direction);
		if (remaining === direction) {
			this.stopAutoScroll();
			return;
		}
		const point = this.getScrollPoint(scrollView, pointer.x, pointer.y);
		if (point) this.updateFocus(point);
		// Selection is painted onto the screen after layout, so it needs no new component output.
		this.host.requestViewRender();
	}

	private stopAutoScroll(): void {
		if (this.autoScrollTimer) {
			clearInterval(this.autoScrollTimer);
			this.autoScrollTimer = undefined;
		}
		this.autoScrollDirection = 0;
		this.dragPointer = undefined;
	}

	handleMouseEvent(event: SgrMouseEvent): void {
		const button = event.button & 3;
		if (button !== 0 && !(event.release && button === 3)) return;
		const point = this.getPoint(event, this.anchor?.scrollView);
		if (event.release) {
			this.handleRelease(event, point);
			return;
		}
		if ((event.button & 32) !== 0) {
			if (!this.pressActive || !this.anchor) return;
			this.dragged = true;
			this.lastClick = undefined;
			this.pressedUrl = undefined;
			this.updateFocus(point);
			this.updateAutoScroll(event);
			this.host.requestRender();
			return;
		}
		this.stopAutoScroll();
		this.pressActive = true;
		const layout = this.host.getLayout();
		const scrollView = !this.host.hasOverlay() && layout ? getScrollViewsAt(layout, event.x, event.y)[0] : undefined;
		const anchor = this.getPoint(event, scrollView);
		const word = this.getWordSelection(anchor);
		const clickCount = this.getClickCount(anchor, word);
		const range = clickCount === 2 ? word : clickCount === 3 ? this.getLineSelection(anchor) : undefined;
		this.granularity = range ? (clickCount === 2 ? "word" : "line") : "character";
		this.initialRange = range;
		this.anchor = range?.start ?? anchor;
		this.focus = range?.end ?? anchor;
		this.dragged = false;
		const { rows, columns } = this.host.terminal;
		this.pressedUrl = range
			? undefined
			: getOsc8LinkAtColumn(
					this.host.getScreen()[Math.max(0, Math.min(rows - 1, event.y))] ?? "",
					Math.max(0, Math.min(columns - 1, event.x)),
				);
		this.host.requestRender();
	}

	private handleRelease(event: SgrMouseEvent, point: SelectionPoint): void {
		if (!this.pressActive) return;
		this.endPress();
		if (!this.anchor) return;
		this.updateFocus(point);
		const isClick =
			!this.dragged &&
			this.anchor.scrollView === point.scrollView &&
			this.anchor.row === point.row &&
			this.anchor.col === point.col;
		const clickedUrl = isClick ? this.pressedUrl : undefined;
		this.pressedUrl = undefined;
		// Link targets come from transcript content (model output), so unsafe schemes are plain text here too.
		if (clickedUrl && this.host.openLink && isSafeHyperlinkTarget(clickedUrl)) {
			this.anchor = undefined;
			this.focus = undefined;
			this.host.openLink(clickedUrl);
			this.host.requestRender();
			return;
		}
		if (isClick) {
			const render = this.host.dispatchClick(event, this.lastClick?.count ?? 1);
			if (render !== undefined) {
				this.clear();
				if (render) this.host.requestRender();
				return;
			}
		}
		this.host.onSelectionReleased();
		this.host.requestRender();
	}

	private getBounds(): SelectionRange | undefined {
		const anchor = this.anchor;
		const focus = this.focus;
		if (!anchor || !focus || anchor.scrollView !== focus.scrollView) return undefined;
		if (anchor.row === focus.row && anchor.col === focus.col) return undefined;
		const anchorBeforeFocus = anchor.row < focus.row || (anchor.row === focus.row && anchor.col < focus.col);
		return anchorBeforeFocus ? { start: anchor, end: focus } : { start: focus, end: anchor };
	}

	/** The selected text without styling, or undefined when nothing is selected. */
	getText(): string | undefined {
		const selection = this.getBounds();
		if (!selection) return undefined;
		let sourceLines: readonly string[] = this.host.getScreen();
		if (selection.start.scrollView) {
			const layout = this.host.getLayout();
			if (!layout) return undefined;
			const box = getScrollViewBox(layout, selection.start.scrollView);
			if (!box?.scrollContentLines) return undefined;
			sourceLines = box.scrollContentLines;
		}
		const lines: string[] = [];
		for (let row = selection.start.row; row <= selection.end.row; row++) {
			const line = sourceLines[row] ?? "";
			const columns = getSelectionColumns(line, row, selection);
			lines.push(
				stripTerminalSequences(
					sliceByColumn(line, columns.start, Math.max(0, columns.end - columns.start), true),
				).trimEnd(),
			);
		}
		const text = lines.join("\n");
		return text.length === 0 ? undefined : text;
	}

	/** Paints the selection in reverse video onto a composed screen. */
	apply(screen: string[], layout: LayoutFrame | undefined): string[] {
		const selection = this.getBounds();
		if (!selection) return screen;
		let screenSelection = selection;
		let minRow = 0;
		let maxRow = screen.length - 1;
		let minColumn = 0;
		let maxColumn = this.host.terminal.columns;
		if (selection.start.scrollView) {
			if (!layout) return screen;
			const box = getScrollViewBox(layout, selection.start.scrollView);
			if (!box) return screen;
			minRow = Math.max(0, box.rect.y, box.clip.y);
			maxRow = Math.min(screen.length - 1, box.rect.y + box.rect.height - 1, box.clip.y + box.clip.height - 1);
			minColumn = Math.max(0, box.rect.x, box.clip.x);
			maxColumn = Math.min(this.host.terminal.columns, box.rect.x + box.rect.width, box.clip.x + box.clip.width);
			const scrollTop = selection.start.scrollView.scrollTop;
			screenSelection = {
				start: {
					...selection.start,
					row: box.rect.y + selection.start.row - scrollTop,
					col: box.rect.x + selection.start.col,
				},
				end: {
					...selection.end,
					row: box.rect.y + selection.end.row - scrollTop,
					col: box.rect.x + selection.end.col,
				},
			};
		}
		return screen.map((line, row) => {
			if (
				row < minRow ||
				row > maxRow ||
				row < screenSelection.start.row ||
				row > screenSelection.end.row ||
				isImageLine(line)
			) {
				return line;
			}
			const lineWidth = visibleWidth(line);
			const columns = getSelectionColumns(line, row, screenSelection, minColumn, maxColumn);
			if (columns.end <= columns.start) return line;
			const before = sliceByColumn(line, 0, columns.start, true);
			const selected = sliceByColumn(line, columns.start, columns.end - columns.start, true);
			const after = sliceByColumn(line, columns.end, Math.max(0, lineWidth - columns.end), true);
			return `${before}${applySelectionHighlight(selected)}${after}`;
		});
	}
}
