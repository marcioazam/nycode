import { setKeybindings } from "@nycode/tui";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../../../../../src/core/keybindings/keybindings.ts";
import { ExtensionInputComponent } from "../../../../../src/modes/interactive/components/extension-dialogs/extension-input.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../../src/text/ansi.ts";

function renderPlain(input: ExtensionInputComponent): string {
	// stripAnsi keeps APC sequences, so drop the TUI's zero-width cursor markers (e.g. \x1b_nycode:fc\x07) first.
	return stripAnsi(
		input
			.render(80)
			.join("\n")
			.replace(/\x1b_[^\x07]*\x07/g, ""),
	);
}

describe("extension input", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	// The extension API's input(title, placeholder) promises the placeholder; the dialog used to drop it.
	it("shows the placeholder while the value is empty, and hides it once there is one", () => {
		const input = new ExtensionInputComponent(
			"Branch name",
			"feature/my-branch",
			() => {},
			() => {},
		);
		expect(renderPlain(input)).toContain("feature/my-branch");

		input.handleInput("x");
		expect(renderPlain(input)).not.toContain("feature/my-branch");
	});

	it("submits the typed value and cancels with the cancel key", () => {
		const submitted: string[] = [];
		let cancelled = 0;
		const input = new ExtensionInputComponent(
			"Name",
			undefined,
			(value) => submitted.push(value),
			() => cancelled++,
			{ initialValue: "ab" },
		);
		input.handleInput("c");
		input.handleInput("\r");
		input.handleInput("\x1b");
		expect(submitted).toEqual(["abc"]);
		expect(cancelled).toBe(1);
	});
});
