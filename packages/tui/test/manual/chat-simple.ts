/**
 * Simple chat interface demo using tui.ts
 */

import chalk from "chalk";
import { CombinedAutocompleteProvider } from "../../src/autocomplete/autocomplete.ts";
import { Loader } from "../../src/components/loader.ts";
import { Text } from "../../src/components/text.ts";
import { Editor } from "../../src/editor/editor.ts";
import { matchesKey } from "../../src/keyboard/key-matching.ts";
import { Markdown } from "../../src/markdown/markdown.ts";
import { ProcessTerminal } from "../../src/terminal/terminal.ts";
import type { TUI } from "../../src/tui/tui.ts";
import { TuiMainScreen } from "../../src/tui/tui-main-screen.ts";
import { defaultEditorTheme, defaultMarkdownTheme } from "../test-themes.ts";

// Create terminal
const terminal = new ProcessTerminal();

// Create TUI
const tui: TUI = new TuiMainScreen(terminal);

// Create chat container with some initial messages
tui.addChild(
	new Text("Welcome to Simple Chat!\n\nType your messages below. Type '/' for commands. Press Ctrl+C to exit."),
);

// Create editor with autocomplete
const editor = new Editor(tui, defaultEditorTheme);

// Set up autocomplete provider with slash commands and file completion
const autocompleteProvider = new CombinedAutocompleteProvider(
	[
		{ name: "delete", description: "Delete the last message" },
		{ name: "clear", description: "Clear all messages" },
	],
	process.cwd(),
);
editor.setAutocompleteProvider(autocompleteProvider);

tui.addChild(editor);

// Focus the editor
tui.setFocus(editor);

// Track if we're waiting for bot response
let isResponding = false;

// Handle message submission
editor.onSubmit = (value: string) => {
	// Prevent submission if already responding
	if (isResponding) {
		return;
	}

	const trimmed = value.trim();

	// Handle slash commands
	if (trimmed === "/delete") {
		const children = tui.children;
		// children[0] is the welcome Text, children[1..n-2] the messages, children[n-1] the editor.
		if (children.length > 2) {
			children.splice(children.length - 2, 1);
		}
		tui.requestRender();
		return;
	}

	if (trimmed === "/clear") {
		const children = tui.children;
		// Remove all messages but keep the welcome text and editor
		children.splice(1, children.length - 2);
		tui.requestRender();
		return;
	}

	if (trimmed) {
		isResponding = true;
		editor.disableSubmit = true;

		const userMessage = new Markdown(value, 1, 1, defaultMarkdownTheme);

		const children = tui.children;
		children.splice(children.length - 1, 0, userMessage);

		const loader = new Loader(
			tui,
			(s) => chalk.cyan(s),
			(s) => chalk.dim(s),
			"Thinking...",
		);
		children.splice(children.length - 1, 0, loader);

		tui.requestRender();

		setTimeout(() => {
			loader.stop();
			tui.removeChild(loader);

			// Simulate a response
			const responses = [
				"That's interesting! Tell me more.",
				"I see what you mean.",
				"Fascinating perspective!",
				"Could you elaborate on that?",
				"That makes sense to me.",
				"I hadn't thought of it that way.",
				"Great point!",
				"Thanks for sharing that.",
			];
			const randomResponse = responses[Math.floor(Math.random() * responses.length)] ?? "Great point!";

			// Add assistant message with no background (transparent)
			const botMessage = new Markdown(randomResponse, 1, 1, defaultMarkdownTheme);
			children.splice(children.length - 1, 0, botMessage);

			// Re-enable submit
			isResponding = false;
			editor.disableSubmit = false;

			// Request render
			tui.requestRender();
		}, 1000);
	}
};

// Raw mode turns Ctrl+C into input instead of SIGINT, and the Editor does not exit on it.
tui.addInputListener((data) => {
	if (matchesKey(data, "ctrl+c")) {
		tui.stop();
		process.exit(0);
	}
	return undefined;
});

// Start the TUI
tui.start();
