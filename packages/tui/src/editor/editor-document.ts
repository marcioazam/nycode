import { getGraphemeSegmenter, getWordSegmenter } from "../ansi-text/ansi-text.ts";
import { UndoStack } from "../line-editing/undo-stack.ts";
import type { TUI } from "../tui/tui.ts";
import { normalizeText } from "./text/paste-input.ts";
import { expandPasteMarkers, segmentWithMarkers } from "./text/paste-markers.ts";

const graphemeSegmenter = getGraphemeSegmenter();
const wordSegmenter = getWordSegmenter();

export interface EditorState {
	lines: string[];
	cursorLine: number;
	cursorCol: number;
}

/** Undo snapshot: editor text state plus the paste registry. */
interface EditorSnapshot {
	state: EditorState;
	pastes: Map<number, string>;
	pasteCounter: number;
}

/**
 * Base layer of the Editor: text and cursor state, the paste registry, undo and prompt history.
 * The layers above add autocomplete (EditorAutocomplete), cursor motion (EditorCursorMotion), editing
 * (EditorTextEdits) and input/rendering (Editor). They share one instance, so members the upper layers
 * use are protected.
 */
export class EditorDocument {
	protected state: EditorState = {
		lines: [""],
		cursorLine: 0,
		cursorCol: 0,
	};

	protected tui: TUI;

	// Vertical scrolling support
	protected scrollOffset: number = 0;

	// Paste tracking for large pastes
	protected pastes: Map<number, string> = new Map();
	protected pasteCounter: number = 0;

	// Prompt history for up/down navigation
	private history: string[] = [];
	protected historyIndex: number = -1; // -1 = not browsing, 0 = most recent, 1 = older, etc.
	private historyDraft: EditorState | null = null;

	protected lastAction: "kill" | "yank" | "type-word" | null = null;

	// Preferred visual column for vertical cursor movement (sticky column)
	protected preferredVisualCol: number | null = null;

	// When the cursor is snapped to the start of an atomic segment, e.g. a
	// paste marker, cursorCol no longer reflects where the cursor would have
	// landed. This field stores the pre-snap cursorCol so that the next
	// vertical move can resolve it to a visual column on whatever VL it belongs
	// to.
	protected snappedFromCursorCol: number | null = null;

	// Undo support
	protected undoStack = new UndoStack<EditorSnapshot>();

	public onChange?: (text: string) => void;

	constructor(tui: TUI) {
		this.tui = tui;
	}

	/** Segment text with paste-marker awareness, only merging markers with valid IDs. */
	protected segment(text: string, mode: "word" | "grapheme"): Iterable<Intl.SegmentData> {
		return segmentWithMarkers(text, mode === "word" ? wordSegmenter : graphemeSegmenter, this.pastes);
	}

	/**
	 * Add a prompt to history for up/down arrow navigation.
	 * A prompt already in history moves to the most recent position instead of being added twice.
	 * Stored normalized: entries replayed from a session file reach render like any other text.
	 */
	addToHistory(text: string): void {
		const trimmed = normalizeText(text).trim();
		if (!trimmed) return;
		// Callers re-add prompts when re-rendering a session (tree navigation, fork, resume).
		const existing = this.history.indexOf(trimmed);
		if (existing !== -1) this.history.splice(existing, 1);
		this.history.unshift(trimmed);
		// Limit history size
		if (this.history.length > 100) {
			this.history.pop();
		}
	}

	protected isEditorEmpty(): boolean {
		return this.state.lines.length === 1 && this.state.lines[0] === "";
	}

	protected navigateHistory(direction: 1 | -1): void {
		this.lastAction = null;
		if (this.history.length === 0) return;

		const newIndex = this.historyIndex - direction; // Up(-1) increases index, Down(1) decreases
		if (newIndex < -1 || newIndex >= this.history.length) return;

		// Capture state when first entering history browsing mode
		if (this.historyIndex === -1 && newIndex >= 0) {
			this.pushUndoSnapshot();
			this.historyDraft = structuredClone(this.state);
		}

		this.historyIndex = newIndex;

		if (this.historyIndex === -1) {
			const draft = this.historyDraft;
			this.historyDraft = null;
			if (draft) {
				this.state = draft;
				this.preferredVisualCol = null;
				this.snappedFromCursorCol = null;
				this.scrollOffset = 0;
				if (this.onChange) this.onChange(this.getText());
			} else {
				this.setTextInternal("");
			}
		} else {
			this.setTextInternal(this.history[this.historyIndex] ?? "", direction === -1 ? "start" : "end");
		}
	}

	protected exitHistoryBrowsing(): void {
		this.historyIndex = -1;
		this.historyDraft = null;
	}

	/** Internal setText that doesn't reset history state - used by navigateHistory */
	protected setTextInternal(text: string, cursorPlacement: "start" | "end" = "end"): void {
		this.state.lines = text.split("\n");
		this.state.cursorLine = cursorPlacement === "start" ? 0 : this.state.lines.length - 1;
		this.setCursorCol(cursorPlacement === "start" ? 0 : (this.state.lines[this.state.cursorLine]?.length ?? 0));
		// Reset scroll - render() will adjust to show cursor
		this.scrollOffset = 0;

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	getText(): string {
		return this.state.lines.join("\n");
	}

	/**
	 * Get text with paste markers expanded to their actual content.
	 * Use this when you need the full content (e.g., for external editor).
	 */
	getExpandedText(): string {
		return expandPasteMarkers(this.state.lines.join("\n"), this.pastes);
	}

	getLines(): string[] {
		return [...this.state.lines];
	}

	getCursor(): { line: number; col: number } {
		return { line: this.state.cursorLine, col: this.state.cursorCol };
	}

	/** Text of the cursor line before the cursor. */
	protected textBeforeCursor(): string {
		return (this.state.lines[this.state.cursorLine] ?? "").slice(0, this.state.cursorCol);
	}

	/**
	 * Internal text insertion at cursor. Handles single and multi-line text.
	 * Does not push undo snapshots or trigger autocomplete - caller is responsible.
	 * Normalizes line endings and calls onChange once at the end.
	 */
	protected insertTextAtCursorInternal(text: string): void {
		if (!text) return;

		// Normalize line endings and tabs
		const normalized = normalizeText(text);
		const insertedLines = normalized.split("\n");

		const currentLine = this.state.lines[this.state.cursorLine] ?? "";
		const beforeCursor = currentLine.slice(0, this.state.cursorCol);
		const afterCursor = currentLine.slice(this.state.cursorCol);

		if (insertedLines.length === 1) {
			// Single line - insert at cursor position
			this.state.lines[this.state.cursorLine] = beforeCursor + normalized + afterCursor;
			this.setCursorCol(this.state.cursorCol + normalized.length);
		} else {
			const lastInserted = insertedLines.at(-1) ?? "";
			// Multi-line insertion: the first inserted line joins the text before the cursor, the last one the text after it
			this.state.lines = [
				...this.state.lines.slice(0, this.state.cursorLine),
				beforeCursor + insertedLines[0],
				...insertedLines.slice(1, -1),
				lastInserted + afterCursor,
				...this.state.lines.slice(this.state.cursorLine + 1),
			];

			this.state.cursorLine += insertedLines.length - 1;
			this.setCursorCol(lastInserted.length);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	/**
	 * Set cursor column and clear preferredVisualCol.
	 * Use this for all non-vertical cursor movements to reset sticky column behavior.
	 */
	protected setCursorCol(col: number): void {
		this.state.cursorCol = col;
		this.preferredVisualCol = null;
		this.snappedFromCursorCol = null;
	}

	protected pushUndoSnapshot(): void {
		this.undoStack.push({ state: this.state, pastes: this.pastes, pasteCounter: this.pasteCounter });
	}

	protected undo(): void {
		this.exitHistoryBrowsing();
		const snapshot = this.undoStack.pop();
		if (!snapshot) return;
		Object.assign(this.state, snapshot.state);
		this.pastes = snapshot.pastes;
		this.pasteCounter = snapshot.pasteCounter;
		this.lastAction = null;
		this.preferredVisualCol = null;
		this.snappedFromCursorCol = null;
		if (this.onChange) {
			this.onChange(this.getText());
		}
	}
}
