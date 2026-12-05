import { sliceByColumn, visibleWidth } from "../ansi-text/ansi-text.ts";
import { matchesKey } from "../keyboard/key-matching.ts";
import { getKeybindings } from "../keyboard/keybindings.ts";
import { decodePrintableKey } from "../keyboard/protocol/kitty-protocol.ts";
import type { SelectListTheme } from "../selection-lists/select-list.ts";
import { type Component, CURSOR_MARKER, type Focusable, renderFakeCursor } from "../tui/component.ts";
import type { TuiMouseEvent, TuiMouseEventResult } from "../tui/mouse-events.ts";
import type { TUI } from "../tui/tui.ts";
import { EditorTextEdits } from "./editing/text-edits.ts";
import { CONTROL_CHARACTER_REGEX, normalizeText } from "./text/paste-input.ts";
import { expandPasteMarkers } from "./text/paste-markers.ts";
import { isLastRowOfLine, layoutText } from "./text/visual-lines.ts";

export interface EditorTheme {
	borderColor: (str: string) => string;
	selectList: SelectListTheme;
}

export interface EditorOptions {
	paddingX?: number;
	autocompleteMaxVisible?: number;
}

function createScrollBorder(direction: "↑" | "↓", hiddenLineCount: number, width: number): string {
	const availableWidth = Math.max(0, width);
	const label = ` ${direction} ${hiddenLineCount} more `;
	const labelWidth = visibleWidth(label);
	if (labelWidth + 2 <= availableWidth) {
		const leftWidth = Math.floor((availableWidth - labelWidth) / 2);
		return "─".repeat(leftWidth) + label + "─".repeat(availableWidth - leftWidth - labelWidth);
	}

	const indicator = `─── ${direction} ${hiddenLineCount} more `;
	const remaining = availableWidth - visibleWidth(indicator);
	if (remaining >= 0) return indicator + "─".repeat(remaining);

	const ellipsis = "...".slice(0, availableWidth);
	const indicatorWidth = availableWidth - visibleWidth(ellipsis);
	return sliceByColumn(indicator, 0, indicatorWidth, true) + ellipsis;
}

/** Text a key event types (a decoded CSI-u or modifyOtherKeys key, else the chunk); undefined if it holds a control. */
function typedText(data: string): string | undefined {
	const text = decodePrintableKey(data) ?? data;
	return text && !CONTROL_CHARACTER_REGEX.test(text) ? text : undefined;
}

/** Horizontal padding: a whole number >= 0, 0 when not finite. */
function clampPaddingX(padding: number): number {
	return Number.isFinite(padding) ? Math.max(0, Math.floor(padding)) : 0;
}

/**
 * Multi-line prompt editor. The behavior is layered over one instance: EditorDocument (text, paste
 * registry, undo, history), EditorAutocomplete, EditorCursorMotion, EditorTextEdits, and this class
 * (key dispatch, mouse, rendering, submit).
 */
export class Editor extends EditorTextEdits implements Component, Focusable {
	/** Focusable interface - set by TUI when focus changes */
	focused: boolean = false;

	/** The open autocomplete menu receives fullscreen viewport keys, such as PageUp/PageDown. */
	get capturesViewportInput(): boolean {
		return this.autocompleteState !== null;
	}

	private paddingX: number = 0;

	// Store last render geometry for mouse hit-testing.
	private renderedVisibleLineCount = 1;
	private renderedAutocompleteHeight = 0;

	// Border color (can be changed dynamically)
	public borderColor: (str: string) => string;

	// Bracketed paste mode buffering
	private pasteBuffer: string = "";
	private isInPaste: boolean = false;

	// Character jump mode
	private jumpMode: "forward" | "backward" | null = null;

	/** `text` has paste markers expanded; `raw` is what the editor showed, markers included. */
	public onSubmit?: (text: string, raw?: string) => void;
	public disableSubmit: boolean = false;

	constructor(tui: TUI, theme: EditorTheme, options: EditorOptions = {}) {
		super(tui, theme.selectList, options.autocompleteMaxVisible ?? 5);
		this.borderColor = theme.borderColor;
		this.paddingX = clampPaddingX(options.paddingX ?? 0);
	}

	getPaddingX(): number {
		return this.paddingX;
	}

	setPaddingX(padding: number): void {
		const newPadding = clampPaddingX(padding);
		if (this.paddingX !== newPadding) {
			this.paddingX = newPadding;
			this.tui.requestRender();
		}
	}

	/** Padding actually drawn at `width`: never more than half of the columns beyond the first. */
	private renderPaddingX(width: number): number {
		return Math.min(this.paddingX, Math.max(0, Math.floor((width - 1) / 2)));
	}

	invalidate(): void {
		// No cached state to invalidate currently
	}

	protected renderTopBorder(width: number, hiddenLineCount: number): string {
		const border = hiddenLineCount > 0 ? createScrollBorder("↑", hiddenLineCount, width) : "─".repeat(width);
		return this.borderColor(border);
	}

	protected renderBottomBorder(width: number, hiddenLineCount: number): string {
		const border = hiddenLineCount > 0 ? createScrollBorder("↓", hiddenLineCount, width) : "─".repeat(width);
		return this.borderColor(border);
	}

	render(width: number): string[] {
		const paddingX = this.renderPaddingX(width);
		const contentWidth = Math.max(1, width - paddingX * 2);

		// Layout width: with padding the cursor can overflow into it,
		// without padding we reserve 1 column for the cursor.
		const layoutWidth = Math.max(1, contentWidth - (paddingX ? 0 : 1));

		// Store for cursor navigation (must match wrapping width)
		this.lastWidth = layoutWidth;

		// Layout the text
		const layoutLines = layoutText(
			this.state.lines,
			this.state.cursorLine,
			this.state.cursorCol,
			layoutWidth,
			(line) => [...this.segment(line, "grapheme")],
		);

		const maxVisibleLines = this.maxVisibleLines();

		// Find the cursor line index in layoutLines
		let cursorLineIndex = layoutLines.findIndex((line) => line.hasCursor);
		if (cursorLineIndex === -1) cursorLineIndex = 0;

		// Adjust scroll offset to keep cursor visible
		if (cursorLineIndex < this.scrollOffset) {
			this.scrollOffset = cursorLineIndex;
		} else if (cursorLineIndex >= this.scrollOffset + maxVisibleLines) {
			this.scrollOffset = cursorLineIndex - maxVisibleLines + 1;
		}

		// Clamp scroll offset to valid range
		const maxScrollOffset = Math.max(0, layoutLines.length - maxVisibleLines);
		this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, maxScrollOffset));

		// Get visible lines slice
		const visibleLines = layoutLines.slice(this.scrollOffset, this.scrollOffset + maxVisibleLines);
		this.renderedVisibleLineCount = visibleLines.length;

		const result: string[] = [];
		const leftPadding = " ".repeat(paddingX);
		const rightPadding = leftPadding;

		// Render top border (with scroll indicator if scrolled down)
		result.push(this.renderTopBorder(width, this.scrollOffset));

		// Render each visible layout line
		// Emit hardware cursor marker when focused so TUI can position the
		// hardware cursor for IME candidate-window placement even while
		// autocomplete (e.g. slash-command menu) is visible.
		const emitCursorMarker = this.focused;

		for (const layoutLine of visibleLines) {
			let displayText = layoutLine.text;
			let lineVisibleWidth = visibleWidth(layoutLine.text);
			let cursorInPadding = false;

			// Add cursor if this line has it
			if (layoutLine.hasCursor && layoutLine.cursorPos !== undefined) {
				const before = displayText.slice(0, layoutLine.cursorPos);
				const after = displayText.slice(layoutLine.cursorPos);

				// Hardware cursor marker (zero-width, emitted before fake cursor for IME positioning)
				const marker = emitCursorMarker ? CURSOR_MARKER : "";

				if (after.length > 0) {
					// Cursor is on a character (grapheme) - replace it with highlighted version
					const firstGrapheme = [...this.segment(after, "grapheme")][0]?.segment ?? "";
					const restAfter = after.slice(firstGrapheme.length);
					displayText = before + marker + renderFakeCursor(firstGrapheme) + restAfter;
					// lineVisibleWidth stays the same - we're replacing, not adding
				} else {
					// Cursor is at the end - add highlighted space
					displayText = before + marker + renderFakeCursor(" ");
					lineVisibleWidth = lineVisibleWidth + 1;
					// If cursor overflows content width into the padding, flag it
					if (lineVisibleWidth > contentWidth && paddingX > 0) {
						cursorInPadding = true;
					}
				}
			}

			// Calculate padding based on actual visible width
			const padding = " ".repeat(Math.max(0, contentWidth - lineVisibleWidth));
			const lineRightPadding = cursorInPadding ? rightPadding.slice(1) : rightPadding;

			// Render the line (no side borders, just horizontal lines above and below)
			result.push(`${leftPadding}${displayText}${padding}${lineRightPadding}`);
		}

		// Render bottom border (with scroll indicator if more content below)
		const linesBelow = layoutLines.length - (this.scrollOffset + visibleLines.length);
		result.push(this.renderBottomBorder(width, linesBelow));

		// Add autocomplete list if active
		this.renderedAutocompleteHeight = 0;
		if (this.autocompleteState && this.autocompleteList) {
			const autocompleteResult = this.autocompleteList.render(contentWidth);
			this.renderedAutocompleteHeight = autocompleteResult.length;
			for (const line of autocompleteResult) {
				const linePadding = " ".repeat(Math.max(0, contentWidth - visibleWidth(line)));
				result.push(`${leftPadding}${line}${linePadding}${rightPadding}`);
			}
		}

		return result;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const paddingX = this.renderPaddingX(event.width);
		const autocompleteStartRow = this.renderedVisibleLineCount + 2;
		if (
			this.autocompleteState &&
			this.autocompleteList &&
			event.y >= autocompleteStartRow &&
			event.y < autocompleteStartRow + this.renderedAutocompleteHeight
		) {
			const result = this.autocompleteList.handleMouse?.({
				...event,
				x: event.x - paddingX,
				y: event.y - autocompleteStartRow,
				width: Math.max(1, event.width - paddingX * 2),
				height: this.renderedAutocompleteHeight,
			});
			return result ? { ...result, focus: true } : undefined;
		}

		// Leave press/drag/release unhandled so the renderer's screen-level text
		// selection can run over the editor rows (drag to select, release to copy).
		// The renderer synthesizes a click when press and release land on the same
		// cell without movement, which is the gesture that positions the cursor.
		if (event.type !== "click" || event.button !== "left") return undefined;
		if (event.y <= 0 || event.y > this.renderedVisibleLineCount) return { handled: true, focus: true };

		const visualLines = this.buildVisualLines();
		const visualLineIndex = this.scrollOffset + event.y - 1;
		const visualLine = visualLines[visualLineIndex];
		if (!visualLine) return { handled: true, focus: true };
		const logicalLine = this.state.lines[visualLine.logicalLine] ?? "";
		const chunkEnd = visualLine.startCol + visualLine.length;
		const targetColumn = Math.max(0, event.x - paddingX);
		let visibleColumn = 0;
		let targetIndex = chunkEnd;
		let lastSegmentStart = visualLine.startCol;
		// Segment the whole logical line: a paste marker wrapped across visual lines stays one unit, so a click on
		// its tail resolves to the marker start instead of a column inside it.
		for (const seg of this.segment(logicalLine, "grapheme")) {
			const segEnd = seg.index + seg.segment.length;
			if (segEnd <= visualLine.startCol) continue;
			if (seg.index >= chunkEnd) break;
			const shown = logicalLine.slice(Math.max(seg.index, visualLine.startCol), Math.min(segEnd, chunkEnd));
			const nextColumn = visibleColumn + visibleWidth(shown);
			lastSegmentStart = seg.index;
			if (targetColumn < nextColumn) {
				targetIndex = seg.index;
				break;
			}
			visibleColumn = nextColumn;
		}
		if (!isLastRowOfLine(visualLines, visualLineIndex) && targetIndex === chunkEnd && visualLine.length > 0) {
			targetIndex = lastSegmentStart;
		}

		this.state.cursorLine = visualLine.logicalLine;
		this.setCursorCol(targetIndex);
		this.lastAction = null;
		this.exitHistoryBrowsing();
		if (this.autocompleteState) this.updateAutocomplete();
		return { handled: true, focus: true };
	}

	handleInput(data: string): void {
		const kb = getKeybindings();

		// Handle character jump mode (awaiting next character to jump to)
		if (this.jumpMode !== null) {
			// Cancel if the hotkey is pressed again
			if (kb.matches(data, "tui.editor.jumpForward") || kb.matches(data, "tui.editor.jumpBackward")) {
				this.jumpMode = null;
				return;
			}

			const printable = typedText(data);
			if (printable !== undefined) {
				// Printable character - perform the jump
				const direction = this.jumpMode;
				this.jumpMode = null;
				this.jumpToChar(printable, direction);
				return;
			}

			// Control character - cancel and fall through to normal handling
			this.jumpMode = null;
		}

		// Handle bracketed paste mode
		if (data.includes("\x1b[200~")) {
			this.isInPaste = true;
			this.pasteBuffer = "";
			data = data.replace("\x1b[200~", "");
		}

		if (this.isInPaste) {
			this.pasteBuffer += data;
			const endIndex = this.pasteBuffer.indexOf("\x1b[201~");
			if (endIndex !== -1) {
				const pasteContent = this.pasteBuffer.substring(0, endIndex);
				if (pasteContent.length > 0) {
					this.handlePaste(pasteContent);
				}
				this.isInPaste = false;
				const remaining = this.pasteBuffer.substring(endIndex + 6);
				this.pasteBuffer = "";
				if (remaining.length > 0) {
					this.handleInput(remaining);
				}
			}
			return;
		}

		// Ctrl+C - let parent handle (exit/clear)
		if (kb.matches(data, "tui.input.copy")) {
			return;
		}

		// Undo
		if (kb.matches(data, "tui.editor.undo")) {
			this.undo();
			return;
		}

		// Handle autocomplete mode
		if (this.autocompleteState && this.autocompleteList) {
			if (kb.matches(data, "tui.select.cancel")) {
				this.cancelAutocomplete();
				return;
			}

			if (
				kb.matches(data, "tui.select.up") ||
				kb.matches(data, "tui.select.down") ||
				kb.matches(data, "tui.select.pageUp") ||
				kb.matches(data, "tui.select.pageDown")
			) {
				this.autocompleteList.handleInput(data);
				return;
			}

			if (kb.matches(data, "tui.input.tab")) {
				if (this.acceptAutocompleteSelection()) this.onChange?.(this.getText());
				return;
			}

			if (kb.matches(data, "tui.select.confirm")) {
				if (this.confirmAutocomplete() === "applied") {
					return;
				}
				// "submit" or "none": fall through to submit
			}
		}

		// Tab - trigger completion
		if (kb.matches(data, "tui.input.tab") && !this.autocompleteState) {
			this.handleTabCompletion();
			return;
		}

		// Deletion actions
		if (kb.matches(data, "tui.editor.deleteToLineEnd")) {
			this.deleteToEndOfLine();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteToLineStart")) {
			this.deleteToStartOfLine();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteWordBackward")) {
			this.deleteWordBackwards();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteWordForward")) {
			this.deleteWordForward();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteCharBackward")) {
			this.handleBackspace();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteCharForward")) {
			this.handleForwardDelete();
			return;
		}

		// Kill ring actions
		if (kb.matches(data, "tui.editor.yank")) {
			this.yank();
			return;
		}
		if (kb.matches(data, "tui.editor.yankPop")) {
			this.yankPop();
			return;
		}

		// Dedicated history actions always browse entries instead of moving the cursor.
		if (kb.matches(data, "tui.editor.historyPrevious")) {
			this.cancelAutocomplete();
			this.navigateHistory(-1);
			return;
		}
		if (kb.matches(data, "tui.editor.historyNext")) {
			this.cancelAutocomplete();
			this.navigateHistory(1);
			return;
		}

		// Cursor movement actions
		if (kb.matches(data, "tui.editor.cursorLineStart")) {
			this.moveToLineStart();
			return;
		}
		if (kb.matches(data, "tui.editor.cursorLineEnd")) {
			this.moveToLineEnd();
			return;
		}
		if (kb.matches(data, "tui.editor.cursorWordLeft")) {
			this.moveWordBackwards();
			return;
		}
		if (kb.matches(data, "tui.editor.cursorWordRight")) {
			this.moveWordForwards();
			return;
		}

		// New line
		if (
			kb.matches(data, "tui.input.newLine") ||
			(data.charCodeAt(0) === 10 && data.length > 1) ||
			data === "\x1b\r" ||
			data === "\x1b[13;2~" ||
			(data.length > 1 && data.includes("\x1b") && data.includes("\r")) ||
			data === "\n"
		) {
			if (this.shouldSubmitOnBackslashEnter(data, kb)) {
				this.handleBackspace();
				this.submitValue();
				return;
			}
			this.addNewLine();
			return;
		}

		// Submit (Enter)
		if (kb.matches(data, "tui.input.submit")) {
			if (this.disableSubmit) return;

			// Workaround for terminals without Shift+Enter support:
			// If char before cursor is \, delete it and insert newline instead of submitting.
			if (this.textBeforeCursor().endsWith("\\")) {
				this.handleBackspace();
				this.addNewLine();
				return;
			}

			this.submitValue();
			return;
		}

		// Arrow key navigation (with history support)
		if (kb.matches(data, "tui.editor.cursorUp")) {
			if (
				this.isOnFirstVisualLine() &&
				(this.isEditorEmpty() || this.historyIndex > -1 || this.state.cursorCol === 0)
			) {
				this.navigateHistory(-1);
			} else if (this.isOnFirstVisualLine()) {
				// Already at top - jump to start of line
				this.moveToLineStart();
			} else {
				this.moveCursor(-1, 0);
			}
			return;
		}
		if (kb.matches(data, "tui.editor.cursorDown")) {
			if (this.historyIndex > -1 && this.isOnLastVisualLine()) {
				this.navigateHistory(1);
			} else if (this.isOnLastVisualLine()) {
				// Already at bottom - jump to end of line
				this.moveToLineEnd();
			} else {
				this.moveCursor(1, 0);
			}
			return;
		}
		if (kb.matches(data, "tui.editor.cursorRight")) {
			this.moveCursor(0, 1);
			return;
		}
		if (kb.matches(data, "tui.editor.cursorLeft")) {
			this.moveCursor(0, -1);
			return;
		}

		// Page up/down - scroll by page and move cursor
		if (kb.matches(data, "tui.editor.pageUp")) {
			this.pageScroll(-1);
			return;
		}
		if (kb.matches(data, "tui.editor.pageDown")) {
			this.pageScroll(1);
			return;
		}

		// Character jump mode triggers
		if (kb.matches(data, "tui.editor.jumpForward")) {
			this.jumpMode = "forward";
			return;
		}
		if (kb.matches(data, "tui.editor.jumpBackward")) {
			this.jumpMode = "backward";
			return;
		}

		// Shift+Space - insert regular space
		if (matchesKey(data, "shift+space")) {
			this.insertCharacter(" ");
			return;
		}

		// Like Input, drop chunks with control bytes (e.g. a paste tail after a spoofed end marker): render emits text raw.
		const printable = typedText(data);
		if (printable !== undefined) this.insertCharacter(printable);
	}

	setText(text: string): void {
		this.cancelAutocomplete();
		this.lastAction = null;
		this.exitHistoryBrowsing();
		const normalized = normalizeText(text);
		// Push undo snapshot if content differs (makes programmatic changes undoable)
		if (this.getText() !== normalized) {
			this.pushUndoSnapshot();
		}
		this.pastes.clear();
		this.pasteCounter = 0;
		this.setTextInternal(normalized);
	}

	// nycode: K16 semantic editor actions and one-step undo groups for built-in extensions (claude-compat vim)
	private undoGroupDepth = 0;

	/** Runs a native editor action by name, independent of any key map. */
	runEditorAction(action: "left" | "right" | "deleteForward" | "undo"): void {
		switch (action) {
			case "left":
				this.moveCursor(0, -1);
				return;
			case "right":
				this.moveCursor(0, 1);
				return;
			case "deleteForward":
				this.handleForwardDelete();
				return;
			case "undo":
				if (this.undoGroupDepth > 0) throw new Error("runEditorAction(undo) is unavailable inside withUndoGroup");
				this.undo();
				return;
		}
	}

	/**
	 * Runs a synchronous edit as ONE undo step (nested groups join the outermost). Native undo, also through a remapped
	 * key, is refused inside the group. A failing callback keeps its edits as one undoable group and rethrows.
	 */
	withUndoGroup<T>(edit: () => T): T {
		if (edit.constructor?.name === "AsyncFunction") throw new TypeError("withUndoGroup rejects async callbacks");
		const thenable = (r: unknown): boolean =>
			r !== null &&
			(typeof r === "object" || typeof r === "function") &&
			typeof (r as { then?: unknown }).then === "function";
		const bad = "withUndoGroup callback returned a thenable; the synchronous edit is kept as one undo group";
		if (this.undoGroupDepth > 0) {
			const r = edit();
			if (thenable(r)) throw new TypeError(bad);
			return r;
		}
		const base = this.undoStack.length;
		const before = structuredClone({ state: this.state, pastes: this.pastes, pasteCounter: this.pasteCounter });
		const key = (): string => JSON.stringify([this.state.lines, [...this.pastes], this.pasteCounter]);
		const sig = key();
		// Scoped guard on the instance, restored in finally (own or inherited); installed before the depth so a
		// non-configurable own `undo` fails with nothing changed and the callback never runs.
		const own = Object.getOwnPropertyDescriptor(this, "undo");
		Object.defineProperty(this, "undo", {
			configurable: true,
			writable: true,
			value() {
				throw new Error("undo is unavailable inside withUndoGroup");
			},
		});
		let result: T | undefined;
		let error: unknown;
		let failed = false;
		let restored: { error: unknown } | undefined;
		const restore = (): { error: unknown } | undefined => {
			try {
				if (own) Object.defineProperty(this, "undo", own);
				else if (!Reflect.deleteProperty(this, "undo")) throw new TypeError("withUndoGroup could not restore undo");
				return undefined;
			} catch (e) {
				return { error: e };
			}
		};
		this.undoGroupDepth = 1;
		try {
			result = edit();
		} catch (e) {
			failed = true;
			error = e;
		} finally {
			this.undoGroupDepth = 0;
			restored = restore();
		}
		if (restored) throw restored.error;
		if (this.undoStack.length >= base) {
			while (this.undoStack.length > base) this.undoStack.pop();
			if (key() !== sig) this.undoStack.push(before);
		}
		this.lastAction = null;
		if (failed) throw error;
		if (thenable(result)) throw new TypeError(bad);
		return result as T;
	}

	/**
	 * Insert text at the current cursor position.
	 * Used for programmatic insertion (e.g., clipboard image markers).
	 * This is atomic for undo - single undo restores entire pre-insert state.
	 */
	insertTextAtCursor(text: string): void {
		if (!text) return;
		this.cancelAutocomplete();
		this.pushUndoSnapshot();
		this.lastAction = null;
		this.exitHistoryBrowsing();
		this.insertTextAtCursorInternal(text);
	}

	private shouldSubmitOnBackslashEnter(data: string, kb: ReturnType<typeof getKeybindings>): boolean {
		if (this.disableSubmit) return false;
		if (!matchesKey(data, "enter")) return false;
		const submitKeys = kb.getKeys("tui.input.submit");
		const hasShiftEnter = submitKeys.includes("shift+enter") || submitKeys.includes("shift+return");
		return hasShiftEnter && this.textBeforeCursor().endsWith("\\");
	}

	private submitValue(): void {
		this.cancelAutocomplete();
		const raw = this.state.lines.join("\n").trim();
		const result = expandPasteMarkers(raw, this.pastes).trim();

		this.state = { lines: [""], cursorLine: 0, cursorCol: 0 };
		this.pastes.clear();
		this.pasteCounter = 0;
		this.exitHistoryBrowsing();
		this.scrollOffset = 0;
		this.undoStack.clear();
		this.lastAction = null;

		if (this.onChange) this.onChange("");
		if (this.onSubmit) this.onSubmit(result, raw);
	}
}
