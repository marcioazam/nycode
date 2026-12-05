import type { SettingItem } from "@nycode/tui";

/** A settings row and what a new value does: the list reports a string, each entry turns it back into its own type. */
export interface SettingEntry {
	item: SettingItem;
	apply?: (value: string) => void;
}

interface EntryText {
	id: string;
	label: string;
	description: string;
}

/** A row that cycles through fixed values; a value outside them (none can come from the list) is ignored. */
export function choice<T extends string>(
	text: EntryText,
	current: T,
	values: readonly T[],
	onChange: (value: T) => void,
): SettingEntry {
	return {
		item: { ...text, currentValue: current, values: [...values] },
		apply: (value) => {
			const picked = values.find((candidate) => candidate === value);
			if (picked !== undefined) onChange(picked);
		},
	};
}

/** A true/false row. */
export function toggle(text: EntryText, current: boolean, onChange: (enabled: boolean) => void): SettingEntry {
	return choice(text, current ? "true" : "false", ["true", "false"], (value) => onChange(value === "true"));
}

/** A row that cycles through fixed numbers. */
export function numberChoice<T extends number>(
	text: EntryText,
	current: T,
	values: readonly T[],
	onChange: (value: T) => void,
): SettingEntry {
	return {
		item: { ...text, currentValue: String(current), values: values.map(String) },
		apply: (value) => {
			const picked = values.find((candidate) => String(candidate) === value);
			if (picked !== undefined) onChange(picked);
		},
	};
}

/** A row whose values are labels for other values (a label shown, its value applied). */
export function labeledChoice<T>(
	text: EntryText,
	currentLabel: string,
	options: ReadonlyArray<{ label: string; value: T }>,
	onChange: (value: T) => void,
): SettingEntry {
	return {
		item: { ...text, currentValue: currentLabel, values: options.map((option) => option.label) },
		apply: (label) => {
			const picked = options.find((option) => option.label === label);
			if (picked !== undefined) onChange(picked.value);
		},
	};
}
