import { setKeybindings, type TUI } from "@nycode/tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../../../../../src/core/keybindings/keybindings.ts";
import { BorderedLoader } from "../../../../../src/modes/interactive/components/widgets/bordered-loader.ts";
import { theme } from "../../../../../src/modes/interactive/theme/instance/theme-instance.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";

// The spinners only ask the TUI for a render.
const tui = { requestRender: vi.fn() } as unknown as TUI;

describe("BorderedLoader", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		vi.useFakeTimers();
		setKeybindings(new KeybindingsManager());
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("aborts its signal and calls onAbort on the cancel key when cancellable", () => {
		const loader = new BorderedLoader(tui, theme, "Working");
		const onAbort = vi.fn();
		loader.onAbort = onAbort;
		expect(loader.signal.aborted).toBe(false);
		loader.handleInput("\x1b");
		expect(loader.signal.aborted).toBe(true);
		expect(onAbort).toHaveBeenCalledOnce();
		loader.dispose();
	});

	it("drops onAbort when it is set back to undefined", () => {
		const loader = new BorderedLoader(tui, theme, "Working");
		const onAbort = vi.fn();
		loader.onAbort = onAbort;
		loader.onAbort = undefined;
		loader.handleInput("\x1b");
		expect(loader.signal.aborted).toBe(true);
		expect(onAbort).not.toHaveBeenCalled();
		loader.dispose();
	});

	it("ignores input and keeps a signal that never aborts when not cancellable", () => {
		const loader = new BorderedLoader(tui, theme, "Working", { cancellable: false });
		const onAbort = vi.fn();
		loader.onAbort = onAbort;
		loader.handleInput("\x1b");
		expect(loader.signal.aborted).toBe(false);
		expect(onAbort).not.toHaveBeenCalled();
		loader.dispose();
	});
});
