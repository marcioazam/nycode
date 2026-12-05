import assert from "node:assert";
import { describe, it } from "node:test";
import type { TUI } from "../../../../src/tui/tui.ts";
import { TuiMainScreen } from "../../../../src/tui/tui-main-screen.ts";
import { VirtualTerminal } from "../../../virtual-terminal.ts";
import { EmptyContent, FocusableOverlay, renderAndFlush } from "./overlay-test-support.ts";

describe("TUI overlay non-capturing", () => {
	describe("no-op guards", () => {
		it("focus() on hidden overlay is a no-op", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const handle = tui.showOverlay(overlay, { nonCapturing: true });
				handle.setHidden(true);
				handle.focus();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(handle.isFocused(), false);
			} finally {
				tui.stop();
			}
		});

		it("focus() after hide() is a no-op", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const handle = tui.showOverlay(overlay, { nonCapturing: true });
				handle.hide();
				handle.focus();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(handle.isFocused(), false);
			} finally {
				tui.stop();
			}
		});

		it("setHidden(false) after hide() is a no-op and does not focus removed overlay", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const handle = tui.showOverlay(overlay);
				handle.setHidden(true);
				handle.hide();
				handle.setHidden(false);
				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(overlay.focused, false);
				assert.strictEqual(handle.isFocused(), false);
				assert.strictEqual(handle.isHidden(), true);
				assert.deepStrictEqual(editor.inputs, ["x"]);
				assert.deepStrictEqual(overlay.inputs, []);
			} finally {
				tui.stop();
			}
		});

		it("hideOverlay() removes the visual-topmost overlay after focus() reordering", async () => {
			const terminal = new VirtualTerminal(20, 6);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlayA = new FocusableOverlay(["A"]);
			const overlayB = new FocusableOverlay(["B"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const aHandle = tui.showOverlay(overlayA, { row: 0, col: 0, width: 1 });
				tui.showOverlay(overlayB, { row: 0, col: 0, width: 1 });
				aHandle.focus();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(terminal.getViewport()[0]?.charAt(0), "A");
				assert.strictEqual(overlayA.focused, true);

				tui.hideOverlay();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(terminal.getViewport()[0]?.charAt(0), "B");
				assert.strictEqual(overlayA.focused, false);
				assert.strictEqual(overlayB.focused, true);

				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);
				assert.deepStrictEqual(overlayA.inputs, []);
				assert.deepStrictEqual(overlayB.inputs, ["x"]);

				// Closing again removes B and restores editor focus.
				tui.hideOverlay();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(tui.hasOverlay(), false);
				assert.strictEqual(editor.focused, true);
			} finally {
				tui.stop();
			}
		});

		it("hideOverlay() preserves creation-order LIFO when focus order was not changed", async () => {
			const terminal = new VirtualTerminal(20, 6);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlayA = new FocusableOverlay(["A"]);
			const overlayB = new FocusableOverlay(["B"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				tui.showOverlay(overlayA, { row: 0, col: 0, width: 1 });
				tui.showOverlay(overlayB, { row: 0, col: 0, width: 1 });
				tui.hideOverlay();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(terminal.getViewport()[0]?.charAt(0), "A");
				assert.strictEqual(overlayA.focused, true);
				assert.strictEqual(overlayB.focused, false);
			} finally {
				tui.stop();
			}
		});

		it("unfocus() when overlay does not have focus is a no-op", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const handle = tui.showOverlay(overlay, { nonCapturing: true });
				handle.unfocus();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(overlay.focused, false);
			} finally {
				tui.stop();
			}
		});

		it("unfocus() with null preFocus clears focus and does not route input back to overlay", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			tui.addChild(new EmptyContent());
			tui.start();
			try {
				const handle = tui.showOverlay(overlay);
				assert.strictEqual(overlay.focused, true);
				handle.unfocus();
				assert.strictEqual(overlay.focused, false);
				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);
				assert.deepStrictEqual(overlay.inputs, []);
				assert.strictEqual(handle.isFocused(), false);
			} finally {
				tui.stop();
			}
		});
	});
});
