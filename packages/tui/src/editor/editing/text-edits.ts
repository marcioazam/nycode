import { cjkBreakRegex, isWhitespaceChar } from "../../ansi-text/ansi-text.ts";
import { KillRing } from "../../line-editing/kill-ring.ts";
import { sanitizePaste } from "../text/paste-input.ts";
import { hasPasteMarker, pasteMarkerId, renumberPasteMarkers } from "../text/paste-markers.ts";
import { EditorCursorMotion } from "./cursor-motion.ts";

/** Editor layer for text edits: typing, paste, new lines, deletions and the Emacs-style kill ring. */
export class EditorTextEdits extends EditorCursorMotion {
	// Kill ring for Emacs-style kill/yank operations
	private killRing = new KillRing();

	protected insertCharacter(char: string): void {
		this.exitHistoryBrowsing();

		// Undo coalescing (fish-style):
		// - Consecutive word chars coalesce into one undo unit
		// - Space captures state before itself (so undo removes space+following word together)
		// - Each space is separately undoable
		if (isWhitespaceChar(char) || this.lastAction !== "type-word") {
			this.pushUndoSnapshot();
		}
		this.lastAction = "type-word";

		const line = this.state.lines[this.state.cursorLine] ?? "";
		this.state.lines[this.state.cursorLine] =
			line.slice(0, this.state.cursorCol) + char + line.slice(this.state.cursorCol);
		this.setCursorCol(this.state.cursorCol + char.length);

		if (this.onChange) {
			this.onChange(this.getText());
		}

		// Check if we should trigger or update autocomplete
		if (this.autocompleteState) {
			this.updateAutocomplete();
		} else if (char === "/") {
			// Auto-trigger for "/" at the start of the message, or partway through it after whitespace
			if (this.isAtStartOfMessage() || this.isInMidPromptCommandToken()) this.tryTriggerAutocomplete();
		} else if (this.autocompleteTriggerCharacters.includes(char)) {
			// Auto-trigger for symbol-based completion like @, #, or provider triggers at token boundaries
			if (this.autocompleteTriggerPattern.test(this.textBeforeCursor())) this.tryTriggerAutocomplete();
		} else if (/[a-zA-Z0-9.\-_]/.test(char) || cjkBreakRegex.test(char)) {
			// Also auto-trigger when typing letters in a slash command or symbol completion context
			this.refreshAutocompleteAfterEdit();
		}
	}

	protected handlePaste(pastedText: string): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();
		this.lastAction = null;

		this.pushUndoSnapshot();

		const mayReencodeAsCsiU =
			this.tui.terminal.kittyProtocolActive ||
			Boolean(process.env.TMUX) ||
			Boolean(process.env.TERM?.startsWith("tmux"));
		let filteredText = sanitizePaste(pastedText, mayReencodeAsCsiU);

		// If pasting a file path (starts with /, ~, or .) and the character before
		// the cursor is a word character, prepend a space for better readability
		if (/^[/~.]/.test(filteredText) && /\w$/.test(this.textBeforeCursor())) {
			filteredText = ` ${filteredText}`;
		}

		// Check if this is a large paste (> 10 lines or > 1000 characters)
		const lineCount = filteredText.split("\n").length;
		const totalChars = filteredText.length;
		if (lineCount > 10 || totalChars > 1000) {
			// Store the paste and insert a marker like "[paste #1 +123 lines]" or "[paste #1 1234 chars]"
			this.pasteCounter++;
			const pasteId = this.pasteCounter;
			this.pastes.set(pasteId, filteredText);
			this.insertTextAtCursorInternal(
				lineCount > 10 ? `[paste #${pasteId} +${lineCount} lines]` : `[paste #${pasteId} ${totalChars} chars]`,
			);
			return;
		}

		// Insert atomically, without triggering autocomplete during paste
		this.insertTextAtCursorInternal(filteredText);
	}

	protected addNewLine(): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();
		this.lastAction = null;

		this.pushUndoSnapshot();

		const currentLine = this.state.lines[this.state.cursorLine] ?? "";

		// Split current line
		this.state.lines[this.state.cursorLine] = currentLine.slice(0, this.state.cursorCol);
		this.state.lines.splice(this.state.cursorLine + 1, 0, currentLine.slice(this.state.cursorCol));

		// Move cursor to start of new line
		this.state.cursorLine++;
		this.setCursorCol(0);

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	protected handleBackspace(): void {
		this.exitHistoryBrowsing();
		this.lastAction = null;

		if (this.state.cursorCol > 0) {
			this.pushUndoSnapshot();

			// Delete grapheme before cursor (handles emojis, combining characters, etc.)
			const line = this.state.lines[this.state.cursorLine] ?? "";
			const lastGrapheme = [...this.segment(line.slice(0, this.state.cursorCol), "grapheme")].at(-1);
			const graphemeLength = lastGrapheme ? lastGrapheme.segment.length : 1;

			const before = line.slice(0, this.state.cursorCol - graphemeLength);
			const after = line.slice(this.state.cursorCol);
			this.state.lines[this.state.cursorLine] = before + after;
			let nextCursorCol = this.state.cursorCol - graphemeLength;

			// The id of a deleted paste marker, e.g. 4 from [paste #4 +123 lines]
			const targetId = lastGrapheme ? pasteMarkerId(lastGrapheme.segment) : undefined;
			if (targetId !== undefined && !hasPasteMarker(this.state.lines, targetId) && this.pastes.has(targetId)) {
				this.pastes.delete(targetId);
				this.pasteCounter--;

				// Shift registry entries down in ascending id order, independent
				// of marker order in the text ([paste #3] becomes [paste #2] when
				// [paste #1] is removed).
				const higher = [...this.pastes].filter(([id]) => id > targetId).sort(([a], [b]) => a - b);
				for (const [id, content] of higher) {
					this.pastes.set(id - 1, content);
					this.pastes.delete(id);
				}

				// Renumber only markers whose id actually shifted in the registry,
				// leaving typed/pasted lookalikes (e.g. [paste #99 ...]) untouched.
				if (higher.length > 0) {
					const shifted = new Set(higher.map(([id]) => id));
					const renumberedBefore = renumberPasteMarkers(before, shifted);
					const renumberedAfter = renumberPasteMarkers(after, shifted);
					this.state.lines = this.state.lines.map((candidateLine, idx) =>
						idx === this.state.cursorLine
							? renumberedBefore + renumberedAfter
							: renumberPasteMarkers(candidateLine, shifted),
					);
					nextCursorCol = renumberedBefore.length;
				}
			}

			this.setCursorCol(nextCursorCol);
		} else if (this.state.cursorLine > 0) {
			this.pushUndoSnapshot();
			this.joinWithPreviousLine();
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}

		// Update or re-trigger autocomplete after backspace
		this.refreshAutocompleteAfterEdit();
	}

	protected handleForwardDelete(): void {
		this.exitHistoryBrowsing();
		this.lastAction = null;

		const currentLine = this.state.lines[this.state.cursorLine] ?? "";

		if (this.state.cursorCol < currentLine.length) {
			this.pushUndoSnapshot();

			// Delete grapheme at cursor position (handles emojis, combining characters, etc.)
			const firstGrapheme = [...this.segment(currentLine.slice(this.state.cursorCol), "grapheme")][0];
			const graphemeLength = firstGrapheme ? firstGrapheme.segment.length : 1;
			this.state.lines[this.state.cursorLine] =
				currentLine.slice(0, this.state.cursorCol) + currentLine.slice(this.state.cursorCol + graphemeLength);
		} else if (this.state.cursorLine < this.state.lines.length - 1) {
			this.pushUndoSnapshot();
			this.joinWithNextLine();
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}

		// Update or re-trigger autocomplete after forward delete
		this.refreshAutocompleteAfterEdit();
	}

	/** Merge the cursor line into the previous one; the cursor lands at the join. */
	private joinWithPreviousLine(): void {
		const currentLine = this.state.lines[this.state.cursorLine] ?? "";
		const previousLine = this.state.lines[this.state.cursorLine - 1] ?? "";
		this.state.lines[this.state.cursorLine - 1] = previousLine + currentLine;
		this.state.lines.splice(this.state.cursorLine, 1);
		this.state.cursorLine--;
		this.setCursorCol(previousLine.length);
	}

	/** Merge the next line into the cursor line; the cursor stays. */
	private joinWithNextLine(): void {
		const nextLine = this.state.lines[this.state.cursorLine + 1] ?? "";
		this.state.lines[this.state.cursorLine] = (this.state.lines[this.state.cursorLine] ?? "") + nextLine;
		this.state.lines.splice(this.state.cursorLine + 1, 1);
	}

	/** Push killed text to the ring, joining the previous kill when the last action was one. */
	private kill(text: string, prepend: boolean, accumulate = this.lastAction === "kill"): void {
		this.killRing.push(text, { prepend, accumulate });
		this.lastAction = "kill";
	}

	protected deleteToStartOfLine(): void {
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] ?? "";

		if (this.state.cursorCol > 0) {
			this.pushUndoSnapshot();

			// Save the deleted text to the kill ring (backward deletion = prepend), then delete up to the cursor
			this.kill(currentLine.slice(0, this.state.cursorCol), true);
			this.state.lines[this.state.cursorLine] = currentLine.slice(this.state.cursorCol);
			this.setCursorCol(0);
		} else if (this.state.cursorLine > 0) {
			this.pushUndoSnapshot();

			// At start of line - merge with previous line, treating newline as deleted text
			this.kill("\n", true);
			this.joinWithPreviousLine();
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	protected deleteToEndOfLine(): void {
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] ?? "";

		if (this.state.cursorCol < currentLine.length) {
			this.pushUndoSnapshot();

			// Save the deleted text to the kill ring (forward deletion = append), then delete to the line end
			this.kill(currentLine.slice(this.state.cursorCol), false);
			this.state.lines[this.state.cursorLine] = currentLine.slice(0, this.state.cursorCol);
		} else if (this.state.cursorLine < this.state.lines.length - 1) {
			this.pushUndoSnapshot();

			// At end of line - merge with next line, treating newline as deleted text
			this.kill("\n", false);
			this.joinWithNextLine();
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	protected deleteWordBackwards(): void {
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] ?? "";

		// If at start of line, behave like backspace at column 0 (merge with previous line)
		if (this.state.cursorCol === 0) {
			if (this.state.cursorLine > 0) {
				this.pushUndoSnapshot();

				// Treat newline as deleted text (backward deletion = prepend)
				this.kill("\n", true);
				this.joinWithPreviousLine();
			}
		} else {
			this.pushUndoSnapshot();

			// Save lastAction before cursor movement (moveWordBackwards resets it)
			const wasKill = this.lastAction === "kill";

			const oldCursorCol = this.state.cursorCol;
			this.moveWordBackwards();
			const deleteFrom = this.state.cursorCol;
			this.setCursorCol(oldCursorCol);

			this.kill(currentLine.slice(deleteFrom, this.state.cursorCol), true, wasKill);

			this.state.lines[this.state.cursorLine] =
				currentLine.slice(0, deleteFrom) + currentLine.slice(this.state.cursorCol);
			this.setCursorCol(deleteFrom);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	protected deleteWordForward(): void {
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] ?? "";

		// If at end of line, merge with next line (delete the newline)
		if (this.state.cursorCol >= currentLine.length) {
			if (this.state.cursorLine < this.state.lines.length - 1) {
				this.pushUndoSnapshot();

				// Treat newline as deleted text (forward deletion = append)
				this.kill("\n", false);
				this.joinWithNextLine();
			}
		} else {
			this.pushUndoSnapshot();

			// Save lastAction before cursor movement (moveWordForwards resets it)
			const wasKill = this.lastAction === "kill";

			const oldCursorCol = this.state.cursorCol;
			this.moveWordForwards();
			const deleteTo = this.state.cursorCol;
			this.setCursorCol(oldCursorCol);

			this.kill(currentLine.slice(this.state.cursorCol, deleteTo), false, wasKill);

			this.state.lines[this.state.cursorLine] =
				currentLine.slice(0, this.state.cursorCol) + currentLine.slice(deleteTo);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	/**
	 * Yank (paste) the most recent kill ring entry at cursor position.
	 */
	protected yank(): void {
		const text = this.killRing.peek();
		if (text === undefined) return;

		this.pushUndoSnapshot();
		this.insertYankedText(text);
		this.lastAction = "yank";
	}

	/**
	 * Cycle through kill ring (only works immediately after yank or yank-pop).
	 * Replaces the last yanked text with the previous entry in the ring.
	 */
	protected yankPop(): void {
		// Only works if we just yanked and have more than one entry
		if (this.lastAction !== "yank" || this.killRing.length <= 1) return;

		this.pushUndoSnapshot();

		// Delete the previously yanked text (still at end of ring before rotation)
		this.deleteYankedText();

		// Rotate the ring: move end to front, then insert the new most recent entry
		this.killRing.rotate();
		this.insertYankedText(this.killRing.peek() ?? "");

		this.lastAction = "yank";
	}

	/**
	 * Insert text at cursor position (used by yank operations).
	 */
	private insertYankedText(text: string): void {
		this.exitHistoryBrowsing();
		const lines = text.split("\n");
		const currentLine = this.state.lines[this.state.cursorLine] ?? "";
		const before = currentLine.slice(0, this.state.cursorCol);
		const after = currentLine.slice(this.state.cursorCol);

		if (lines.length === 1) {
			// Single line - insert at cursor
			this.state.lines[this.state.cursorLine] = before + text + after;
			this.setCursorCol(this.state.cursorCol + text.length);
		} else {
			const lastLine = lines.at(-1) ?? "";
			// Multi-line insert: the first line merges with the text before the cursor, the last with the text after
			this.state.lines[this.state.cursorLine] = before + (lines[0] ?? "");
			for (let i = 1; i < lines.length - 1; i++) {
				this.state.lines.splice(this.state.cursorLine + i, 0, lines[i] ?? "");
			}
			const lastLineIndex = this.state.cursorLine + lines.length - 1;
			this.state.lines.splice(lastLineIndex, 0, lastLine + after);

			// Update cursor position
			this.state.cursorLine = lastLineIndex;
			this.setCursorCol(lastLine.length);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	/**
	 * Delete the previously yanked text (used by yank-pop).
	 * The yanked text is derived from killRing[end] since it hasn't been rotated yet.
	 */
	private deleteYankedText(): void {
		const yankedText = this.killRing.peek();
		if (!yankedText) return;

		const yankLines = yankedText.split("\n");

		if (yankLines.length === 1) {
			// Single line - delete backward from cursor
			const currentLine = this.state.lines[this.state.cursorLine] ?? "";
			const deleteLen = yankedText.length;
			this.state.lines[this.state.cursorLine] =
				currentLine.slice(0, this.state.cursorCol - deleteLen) + currentLine.slice(this.state.cursorCol);
			this.setCursorCol(this.state.cursorCol - deleteLen);
		} else {
			// Multi-line delete - cursor is at end of last yanked line
			const startLine = this.state.cursorLine - (yankLines.length - 1);
			const startCol = (this.state.lines[startLine] ?? "").length - (yankLines[0] ?? "").length;
			const afterCursor = (this.state.lines[this.state.cursorLine] ?? "").slice(this.state.cursorCol);
			const beforeYank = (this.state.lines[startLine] ?? "").slice(0, startCol);

			// Remove all lines from startLine to cursorLine and replace with merged line
			this.state.lines.splice(startLine, yankLines.length, beforeYank + afterCursor);

			// Update cursor
			this.state.cursorLine = startLine;
			this.setCursorCol(startCol);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}
}
