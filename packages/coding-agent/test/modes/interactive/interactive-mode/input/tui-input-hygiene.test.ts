// Audit 27: pasted text never runs as a local shell command, typeahead cannot answer a permission prompt,
// secrets are not echoed, and OSC notifications pass through tmux.
import { setKeybindings, type TUI } from "@nycode/tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../../../../../src/core/keybindings/keybindings.ts";
import { criarNotificador, tmuxPassthrough } from "../../../../../src/extensions/notify/turn-notification.ts";
import { ExtensionSelectorComponent } from "../../../../../src/modes/interactive/components/extension-dialogs/extension-selector.ts";
import { LoginDialogComponent } from "../../../../../src/modes/interactive/components/login/login-dialog.ts";
import { InteractiveMode } from "../../../../../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../../src/text/ansi.ts";

initTheme("dark");

type SubmitContext = {
	defaultEditor: { onSubmit?: (text: string, raw?: string) => Promise<void> | void };
	editor: { addToHistory: (text: string) => void; setText: (text: string) => void };
	session: { isCompacting: boolean; isStreaming: boolean; isBashRunning: boolean; prompt: () => Promise<void> };
	flushPendingBashComponents: () => void;
	handleBashCommand: (command: string, excluded: boolean) => Promise<void>;
	updateEditorBorderColor: () => void;
	isBashMode: boolean;
	pendingUserInputs: string[];
};

function submitContext(): SubmitContext {
	const context: SubmitContext = {
		defaultEditor: {},
		editor: { addToHistory: vi.fn(), setText: vi.fn() },
		session: { isCompacting: false, isStreaming: false, isBashRunning: false, prompt: vi.fn(async () => {}) },
		flushPendingBashComponents: vi.fn(),
		handleBashCommand: vi.fn(async () => {}),
		updateEditorBorderColor: vi.fn(),
		isBashMode: false,
		pendingUserInputs: [],
	};
	(
		InteractiveMode.prototype as unknown as { setupEditorSubmitHandler(this: SubmitContext): void }
	).setupEditorSubmitHandler.call(context);
	return context;
}

afterEach(() => {
	vi.useRealTimers();
});

describe("submitted text starting with !", () => {
	it("runs the shell only when the user typed the !", async () => {
		const context = submitContext();
		await context.defaultEditor.onSubmit?.("!ls -la", "!ls -la");
		expect(context.handleBashCommand).toHaveBeenCalledWith("ls -la", false);
	});

	it("sends pasted text that starts with ! to the model instead", async () => {
		const context = submitContext();
		await context.defaultEditor.onSubmit?.("!rm -rf ~\nmore log", "[paste #1 +2 lines]");
		expect(context.handleBashCommand).not.toHaveBeenCalled();
		expect(context.pendingUserInputs).toEqual(["!rm -rf ~\nmore log"]);
	});
});

describe("permission prompt typeahead guard", () => {
	it("ignores Enter right after the prompt opens and accepts it afterwards", () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const onSelect = vi.fn();
		const selector = new ExtensionSelectorComponent("Allow?", ["Yes", "No"], onSelect, vi.fn(), {
			confirmGuardMs: 400,
		});
		selector.handleInput("\r");
		expect(onSelect).not.toHaveBeenCalled();
		vi.advanceTimersByTime(401);
		selector.handleInput("\r");
		expect(onSelect).toHaveBeenCalledWith("Yes");
	});
});

describe("notifications inside tmux", () => {
	it("wrap OSC sequences in DCS passthrough and leave the bell alone", () => {
		const written: string[] = [];
		const notifier = criarNotificador((s) => written.push(s), { TMUX: "/tmp/tmux-1/default,1,0" });
		notifier.enviar("ambos", "terminou", "nycode");
		expect(written[0]?.startsWith("\x1bPtmux;\x1b\x1b]777;notify;")).toBe(true);
		expect(written[0]?.endsWith("\x07\x1b\\")).toBe(true);
		expect(written.at(-1)).toBe("\x07");
	});

	it("doubles every ESC inside the passthrough", () => {
		expect(tmuxPassthrough("\x1b]9;hi\x1b\\")).toBe("\x1bPtmux;\x1b\x1b]9;hi\x1b\x1b\\\x1b\\");
	});
});

describe("secret login prompts", () => {
	const key = ["sk", "live", "abcdef123456"].join("-");
	const render = (dialog: LoginDialogComponent): string => stripAnsi(dialog.render(120).join("\n"));

	it("mask the typed key while editing and after submit", async () => {
		setKeybindings(new KeybindingsManager());
		const dialog = new LoginDialogComponent({ requestRender: vi.fn() } as unknown as TUI, "p", vi.fn());
		dialog.focused = true;
		const answer = dialog.showPrompt("API key", undefined, true);
		for (const ch of key) dialog.handleInput(ch);
		expect(render(dialog)).not.toContain(key);
		dialog.handleInput("\r");
		await expect(answer).resolves.toBe(key);
		expect(render(dialog)).not.toContain(key);
		expect(render(dialog)).toContain("*".repeat(key.length));
	});

	it("show a non-secret prompt in clear text", async () => {
		setKeybindings(new KeybindingsManager());
		const dialog = new LoginDialogComponent({ requestRender: vi.fn() } as unknown as TUI, "p", vi.fn());
		dialog.focused = true;
		void dialog.showPrompt("Domain");
		for (const ch of "example.com") dialog.handleInput(ch);
		expect(render(dialog)).toContain("example.com");
	});
});
