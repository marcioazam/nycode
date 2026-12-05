import { autocompleteBoundaryRegex, autocompleteSeparatorRegex, isWhitespaceChar } from "../../ansi-text/ansi-text.ts";
import type { SelectListLayoutOptions } from "../../selection-lists/select-list.ts";

export const SLASH_COMMAND_SELECT_LIST_LAYOUT: SelectListLayoutOptions = {
	minPrimaryColumnWidth: 12,
	maxPrimaryColumnWidth: 32,
};

export const ATTACHMENT_AUTOCOMPLETE_DEBOUNCE_MS = 20;
const DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS = ["@", "#"];
// Unquoted completions end at whitespace or CJK punctuation; quoted paths may contain either.
const unquotedAutocompleteSuffixRegex = new RegExp(`(?:(?!${autocompleteSeparatorRegex.source}).)*`, "u");
// Trigger tokens may be wrapped in prose, e.g. "(@src/foo" or "`@src/foo".
const autocompleteTokenStartSource = `${autocompleteBoundaryRegex.source}[([{<\`]*`;

function escapeCharacterClass(value: string): string {
	return value.replace(/[\\^$.*+?()[\]{}|-]/g, "\\$&");
}

/** Matches text before the cursor that ends in a trigger token, e.g. "see @src/fo". */
export function buildTriggerPattern(triggerCharacters: string[]): RegExp {
	return new RegExp(
		`${autocompleteTokenStartSource}(?:@"[^"]*|[${triggerCharacters.map(escapeCharacterClass).join("")}]${unquotedAutocompleteSuffixRegex.source})$`,
		"u",
	);
}

/** Matches trigger tokens whose requests are debounced (attachment-style lookups). */
export function buildDebouncePattern(triggerCharacters: string[]): RegExp {
	const escapedWithoutAt = triggerCharacters.filter((character) => character !== "@").map(escapeCharacterClass);
	return new RegExp(
		`${autocompleteTokenStartSource}(?:@(?:"[^"]*|${unquotedAutocompleteSuffixRegex.source})|[${escapedWithoutAt.join("")}]${unquotedAutocompleteSuffixRegex.source})$`,
		"u",
	);
}

/** Default triggers plus the provider's single-character ones; "/" and whitespace are never triggers. */
export function triggerCharactersFor(providerCharacters: readonly string[]): string[] {
	const next = [...DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS];
	for (const character of providerCharacters) {
		if (character.length !== 1 || character === "/" || isWhitespaceChar(character) || next.includes(character)) {
			continue;
		}
		next.push(character);
	}
	return next;
}

/** Visible menu rows: a whole number in [3, 20], 5 when not finite. */
export function clampAutocompleteMaxVisible(maxVisible: number): number {
	return Number.isFinite(maxVisible) ? Math.max(3, Math.min(20, Math.floor(maxVisible))) : 5;
}

/**
 * Find the best autocomplete item index for the given prefix.
 * Returns -1 if no match is found.
 *
 * Match priority:
 * 1. Exact match (prefix === item.value) -> always selected
 * 2. Prefix match -> first item whose value starts with prefix
 * 3. No match -> -1 (keep default highlight)
 *
 * Matching is case-sensitive and checks item.value only.
 */
export function getBestAutocompleteMatchIndex(items: ReadonlyArray<{ value: string }>, prefix: string): number {
	if (!prefix) return -1;
	const exact = items.findIndex((item) => item.value === prefix);
	return exact !== -1 ? exact : items.findIndex((item) => item.value.startsWith(prefix));
}
