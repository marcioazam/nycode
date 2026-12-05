import { MID_PROMPT_COMMAND } from "../../autocomplete/autocomplete.ts";
import type {
	AutocompleteItem,
	AutocompleteProvider,
	AutocompleteSuggestions,
} from "../../autocomplete/autocomplete-types.ts";
import { SelectList, type SelectListTheme } from "../../selection-lists/select-list.ts";
import type { TUI } from "../../tui/tui.ts";
import { EditorDocument } from "../editor-document.ts";
import { stripControlCharacters } from "../text/paste-input.ts";
import {
	ATTACHMENT_AUTOCOMPLETE_DEBOUNCE_MS,
	buildDebouncePattern,
	buildTriggerPattern,
	clampAutocompleteMaxVisible,
	getBestAutocompleteMatchIndex,
	SLASH_COMMAND_SELECT_LIST_LAYOUT,
	triggerCharactersFor,
} from "./autocomplete-triggers.ts";

interface AutocompleteRequestOptions {
	force: boolean;
	explicitTab: boolean;
}

/** Editor layer that owns the autocomplete menu: provider requests, their debounce and ordering, and applying items. */
export class EditorAutocomplete extends EditorDocument {
	private autocompleteProvider?: AutocompleteProvider;
	protected autocompleteTriggerCharacters = triggerCharactersFor([]);
	protected autocompleteTriggerPattern = buildTriggerPattern(this.autocompleteTriggerCharacters);
	private autocompleteDebouncePattern = buildDebouncePattern(this.autocompleteTriggerCharacters);
	protected autocompleteList: SelectList | undefined;
	protected autocompleteState: "regular" | "force" | null = null;
	protected autocompletePrefix: string = "";
	private autocompleteMaxVisible: number;
	private autocompleteAbort: AbortController | undefined;
	private autocompleteDebounceTimer: ReturnType<typeof setTimeout> | undefined;
	private autocompleteRequestTask: Promise<void> = Promise.resolve();
	private autocompleteStartToken: number = 0;
	private autocompleteRequestId: number = 0;
	private selectListTheme: SelectListTheme;

	constructor(tui: TUI, selectListTheme: SelectListTheme, autocompleteMaxVisible: number) {
		super(tui);
		this.selectListTheme = selectListTheme;
		this.autocompleteMaxVisible = clampAutocompleteMaxVisible(autocompleteMaxVisible);
	}

	getAutocompleteMaxVisible(): number {
		return this.autocompleteMaxVisible;
	}

	setAutocompleteMaxVisible(maxVisible: number): void {
		const newMaxVisible = clampAutocompleteMaxVisible(maxVisible);
		if (this.autocompleteMaxVisible !== newMaxVisible) {
			this.autocompleteMaxVisible = newMaxVisible;
			this.tui.requestRender();
		}
	}

	setAutocompleteProvider(provider: AutocompleteProvider): void {
		this.cancelAutocomplete();
		this.autocompleteProvider = provider;
		this.autocompleteTriggerCharacters = triggerCharactersFor(provider.triggerCharacters ?? []);
		this.autocompleteTriggerPattern = buildTriggerPattern(this.autocompleteTriggerCharacters);
		this.autocompleteDebouncePattern = buildDebouncePattern(this.autocompleteTriggerCharacters);
	}

	public isShowingAutocomplete(): boolean {
		return this.autocompleteState !== null;
	}

	// Slash menu only allowed on the first line of the editor
	private isSlashMenuAllowed(): boolean {
		return this.state.cursorLine === 0;
	}

	// Helper method to check if cursor is at start of message (for slash command detection)
	protected isAtStartOfMessage(): boolean {
		if (!this.isSlashMenuAllowed()) return false;
		const beforeCursor = this.textBeforeCursor().trim();
		return beforeCursor === "" || beforeCursor === "/";
	}

	protected isInSlashCommandContext(textBeforeCursor: string): boolean {
		return this.isSlashMenuAllowed() && textBeforeCursor.trimStart().startsWith("/");
	}

	// A command name partway through the prompt: "/" after whitespace, or at the start of a later line ("x /mo").
	protected isInMidPromptCommandToken(): boolean {
		const beforeCursor = this.textBeforeCursor();
		return MID_PROMPT_COMMAND.test(beforeCursor) || (this.state.cursorLine > 0 && /^\/[^\s/]*$/.test(beforeCursor));
	}

	// A slash command name is being typed: "/mo", not "/model cla" or "/open /tm".
	protected isInSlashCommandNameContext(textBeforeCursor: string): boolean {
		return this.isInSlashCommandContext(textBeforeCursor) && !textBeforeCursor.trimStart().includes(" ");
	}

	/** Re-query an open menu, or open one when the text before the cursor is a completable context. */
	protected refreshAutocompleteAfterEdit(): void {
		if (this.autocompleteState) {
			this.updateAutocomplete();
			return;
		}
		const textBeforeCursor = this.textBeforeCursor();
		if (
			this.isInSlashCommandContext(textBeforeCursor) ||
			this.isInMidPromptCommandToken() ||
			this.autocompleteTriggerPattern.test(textBeforeCursor)
		) {
			this.tryTriggerAutocomplete();
		}
	}

	/** Replace the completion prefix with `item` as one undo step; callers close the menu and notify onChange. */
	protected applyCompletionItem(item: AutocompleteItem, prefix: string): void {
		if (!this.autocompleteProvider) return;
		this.pushUndoSnapshot();
		this.lastAction = null;
		const result = this.autocompleteProvider.applyCompletion(
			this.state.lines,
			this.state.cursorLine,
			this.state.cursorCol,
			item,
			prefix,
		);
		// Completions carry provider text such as file names, which may hold any byte; render emits lines raw.
		this.state.lines = result.lines.map(stripControlCharacters);
		this.state.cursorLine = result.cursorLine;
		const cursorLineText = result.lines[result.cursorLine] ?? "";
		this.setCursorCol(stripControlCharacters(cursorLineText.slice(0, result.cursorCol)).length);
	}

	/**
	 * Apply the currently selected autocomplete suggestion.
	 * Returns "none" if no completion was applied, "applied" if inserted without submitting,
	 * or "submit" if a slash command name was completed and should be submitted.
	 */
	protected confirmAutocomplete(): "none" | "applied" | "submit" {
		// Enter runs a slash command only from the command-name menu. Path and argument menus can also have a
		// "/" prefix ("look at /tmp/fi", "/open /tm"), so the prefix alone does not identify the menu. Read the
		// context before applying the completion: the completed "/model " already contains a space.
		const submitsCommand =
			this.autocompletePrefix.startsWith("/") && this.isInSlashCommandNameContext(this.textBeforeCursor());
		if (!this.autocompleteState || !this.acceptAutocompleteSelection()) {
			return "none";
		}

		if (submitsCommand) {
			return "submit";
		}
		this.onChange?.(this.getText());
		return "applied";
	}

	/** Apply the highlighted menu item (Tab, or Enter outside a command name); false when nothing was applied. */
	protected acceptAutocompleteSelection(): boolean {
		const selected = this.autocompleteList?.getSelectedItem();
		if (!(selected && this.autocompleteProvider)) return false;
		this.applyCompletionItem(selected, this.autocompletePrefix);
		this.cancelAutocomplete();
		return true;
	}

	private createAutocompleteList(prefix: string, items: AutocompleteItem[]): SelectList {
		const layout = prefix.startsWith("/") ? SLASH_COMMAND_SELECT_LIST_LAYOUT : undefined;
		const list = new SelectList(items, this.autocompleteMaxVisible, this.selectListTheme, layout);
		list.onSelect = (selected) => {
			if (!this.autocompleteProvider) return;
			this.applyCompletionItem(selected, this.autocompletePrefix);
			this.cancelAutocomplete();
			this.onChange?.(this.getText());
		};
		return list;
	}

	protected tryTriggerAutocomplete(): void {
		this.requestAutocomplete({ force: false, explicitTab: false });
	}

	protected handleTabCompletion(): void {
		if (!this.autocompleteProvider) return;
		// A command name completes like typing; anything else forces file completion.
		const force = !this.isInSlashCommandNameContext(this.textBeforeCursor());
		this.requestAutocomplete({ force, explicitTab: true });
	}

	private requestAutocomplete(options: AutocompleteRequestOptions): void {
		if (!this.autocompleteProvider) return;

		if (options.force) {
			const shouldTrigger =
				!this.autocompleteProvider.shouldTriggerFileCompletion ||
				this.autocompleteProvider.shouldTriggerFileCompletion(
					this.state.lines,
					this.state.cursorLine,
					this.state.cursorCol,
				);
			if (!shouldTrigger) {
				return;
			}
		}

		this.cancelAutocompleteRequest();
		const startToken = ++this.autocompleteStartToken;

		const debounceMs = this.getAutocompleteDebounceMs(options);
		if (debounceMs > 0) {
			this.autocompleteDebounceTimer = setTimeout(() => {
				this.autocompleteDebounceTimer = undefined;
				void this.startAutocompleteRequest(startToken, options);
			}, debounceMs);
			return;
		}

		void this.startAutocompleteRequest(startToken, options);
	}

	private async startAutocompleteRequest(startToken: number, options: AutocompleteRequestOptions): Promise<void> {
		const previousTask = this.autocompleteRequestTask;
		this.autocompleteRequestTask = (async () => {
			// The chain is serialized through this stored promise: a rejection escaping it would both
			// surface as unhandled (the caller voids startAutocompleteRequest) and rethrow at every
			// later `await previousTask`, killing autocomplete for the rest of the editor's life. A
			// failing provider means no suggestions for this request, never a dead chain.
			try {
				await previousTask;
				if (startToken !== this.autocompleteStartToken || !this.autocompleteProvider) {
					return;
				}

				const controller = new AbortController();
				this.autocompleteAbort = controller;
				const requestId = ++this.autocompleteRequestId;
				const snapshotText = this.getText();
				const snapshotLine = this.state.cursorLine;
				const snapshotCol = this.state.cursorCol;

				await this.runAutocompleteRequest(requestId, controller, snapshotText, snapshotLine, snapshotCol, options);
			} catch {
				// A rejected provider call ends this request as no suggestions and the chain survives. Unless a newer
				// request took over, close the menu: it was computed for older text and its prefix no longer matches.
				if (startToken === this.autocompleteStartToken) {
					this.cancelAutocomplete();
					this.tui.requestRender();
				}
			}
		})();
		await this.autocompleteRequestTask;
	}

	private getAutocompleteDebounceMs(options: AutocompleteRequestOptions): number {
		if (options.explicitTab || options.force) {
			return 0;
		}
		return this.autocompleteDebouncePattern.test(this.textBeforeCursor()) ? ATTACHMENT_AUTOCOMPLETE_DEBOUNCE_MS : 0;
	}

	private async runAutocompleteRequest(
		requestId: number,
		controller: AbortController,
		snapshotText: string,
		snapshotLine: number,
		snapshotCol: number,
		options: AutocompleteRequestOptions,
	): Promise<void> {
		if (!this.autocompleteProvider) return;

		const suggestions = await this.autocompleteProvider.getSuggestions(
			this.state.lines,
			this.state.cursorLine,
			this.state.cursorCol,
			{ signal: controller.signal, force: options.force },
		);

		const isCurrent =
			!controller.signal.aborted &&
			requestId === this.autocompleteRequestId &&
			this.getText() === snapshotText &&
			this.state.cursorLine === snapshotLine &&
			this.state.cursorCol === snapshotCol;
		if (!isCurrent) {
			return;
		}

		this.autocompleteAbort = undefined;

		const firstItem = suggestions?.items[0];
		if (!(suggestions && firstItem)) {
			this.cancelAutocomplete();
			this.tui.requestRender();
			return;
		}

		if (options.force && options.explicitTab && suggestions.items.length === 1) {
			this.applyCompletionItem(firstItem, suggestions.prefix);
			if (this.onChange) this.onChange(this.getText());
			this.tui.requestRender();
			return;
		}

		this.applyAutocompleteSuggestions(suggestions, options.force ? "force" : "regular");
		this.tui.requestRender();
	}

	private applyAutocompleteSuggestions(suggestions: AutocompleteSuggestions, state: "regular" | "force"): void {
		this.autocompletePrefix = suggestions.prefix;
		this.autocompleteList = this.createAutocompleteList(suggestions.prefix, suggestions.items);

		const bestMatchIndex = getBestAutocompleteMatchIndex(suggestions.items, suggestions.prefix);
		if (bestMatchIndex >= 0) {
			this.autocompleteList.setSelectedIndex(bestMatchIndex);
		}

		this.autocompleteState = state;
	}

	private cancelAutocompleteRequest(): void {
		this.autocompleteStartToken += 1;
		if (this.autocompleteDebounceTimer) {
			clearTimeout(this.autocompleteDebounceTimer);
			this.autocompleteDebounceTimer = undefined;
		}
		this.autocompleteAbort?.abort();
		this.autocompleteAbort = undefined;
	}

	protected cancelAutocomplete(): void {
		this.cancelAutocompleteRequest();
		this.autocompleteState = null;
		this.autocompleteList = undefined;
		this.autocompletePrefix = "";
	}

	protected updateAutocomplete(): void {
		if (!this.autocompleteState || !this.autocompleteProvider) return;
		this.requestAutocomplete({ force: this.autocompleteState === "force", explicitTab: false });
	}
}
