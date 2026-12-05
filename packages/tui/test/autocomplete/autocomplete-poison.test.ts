// Regression: one rejected autocomplete request must neither escape as an unhandled rejection
// nor poison the serialized request chain — later keystrokes still get their suggestions.
import assert from "node:assert";
import { describe, it } from "node:test";
import type { AutocompleteProvider } from "../../src/autocomplete/autocomplete-types.ts";
import { Editor } from "../../src/editor/editor.ts";
import type { TUI } from "../../src/tui/tui.ts";
import { TuiMainScreen } from "../../src/tui/tui-main-screen.ts";
import { defaultEditorTheme } from "../test-themes.ts";
import { VirtualTerminal } from "../virtual-terminal.ts";

function createTestTUI(): TUI {
	return new TuiMainScreen(new VirtualTerminal(80, 24));
}

async function flushAutocomplete(): Promise<void> {
	await Promise.resolve();
	await new Promise((resolve) => setImmediate(resolve));
}

async function type(editor: Editor, text: string): Promise<void> {
	for (const ch of text) {
		editor.handleInput(ch);
		await flushAutocomplete();
	}
}

describe("Editor autocomplete request chain", () => {
	it("a rejecting provider neither escapes nor poisons later requests", async () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		let calls = 0;
		// Reject while the text is short, succeed once it is longer: every early request fails,
		// and recovery must follow on later keystrokes no matter how many requests each keystroke makes.
		const provider: AutocompleteProvider = {
			getSuggestions: async (lines: string[]) => {
				calls++;
				if ((lines[0] ?? "").length < 4) throw new Error("provider exploded");
				return { items: [{ value: "model", label: "model" }], prefix: "/m" };
			},
			applyCompletion: (lines: string[]) => ({ lines, cursorLine: 0, cursorCol: 0 }),
		};
		editor.setAutocompleteProvider(provider);

		// The early requests reject. An unhandled rejection here fails the test process;
		// a poisoned chain fails the assertions below.
		await type(editor, "/m");
		const earlyCalls = calls;
		assert.ok(earlyCalls >= 1, "the first requests reached the provider");
		await flushAutocomplete();

		// Later input must still produce requests and open the menu.
		await type(editor, "odel");
		assert.ok(calls > earlyCalls, "later requests still reach the provider after the rejections");
		assert.strictEqual(editor.isShowingAutocomplete(), true, "the menu opens once the provider recovers");
	});

	it("rejections in a row still do not escape, and the chain keeps issuing requests", async () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		let calls = 0;
		const provider: AutocompleteProvider = {
			getSuggestions: async () => {
				calls++;
				throw new Error("provider exploded");
			},
			applyCompletion: (lines: string[]) => ({ lines, cursorLine: 0, cursorCol: 0 }),
		};
		editor.setAutocompleteProvider(provider);

		await type(editor, "/mo");
		await flushAutocomplete();
		const midCalls = calls;
		await type(editor, "d");
		assert.ok(calls > midCalls, "the chain keeps issuing requests through repeated rejections");
	});
});
