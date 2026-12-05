import assert from "node:assert";
import { describe, it } from "node:test";
import { Container } from "../../../../src/tui/container.ts";
import type { TUI } from "../../../../src/tui/tui.ts";
import { TuiMainScreen } from "../../../../src/tui/tui-main-screen.ts";
import { VirtualTerminal } from "../../../virtual-terminal.ts";
import { EmptyContent, FocusableOverlay, renderAndFlush } from "./overlay-test-support.ts";

describe("TUI overlay non-capturing", () => {
	describe("focus management", () => {
		it("non-capturing overlay preserves focus on creation", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				tui.showOverlay(overlay, { nonCapturing: true });
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(overlay.focused, false);
			} finally {
				tui.stop();
			}
		});

		it("focus() transfers focus to the overlay", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const handle = tui.showOverlay(overlay, { nonCapturing: true });
				handle.focus();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, false);
				assert.strictEqual(overlay.focused, true);
				assert.strictEqual(handle.isFocused(), true);
			} finally {
				tui.stop();
			}
		});

		it("unfocus() restores previous focus", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const handle = tui.showOverlay(overlay, { nonCapturing: true });
				handle.focus();
				handle.unfocus();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(overlay.focused, false);
				assert.strictEqual(handle.isFocused(), false);
			} finally {
				tui.stop();
			}
		});

		it("setHidden(false) on non-capturing overlay does not auto-focus", async () => {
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
				handle.setHidden(false);
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(overlay.focused, false);
			} finally {
				tui.stop();
			}
		});

		it("hide() when overlay is not focused does not change focus", async () => {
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
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
			} finally {
				tui.stop();
			}
		});

		it("hide() when focused restores focus correctly", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const handle = tui.showOverlay(overlay, { nonCapturing: true });
				handle.focus();
				handle.hide();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(overlay.focused, false);
			} finally {
				tui.stop();
			}
		});

		it("capturing overlay removed with non-capturing below restores focus to editor", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const nonCapturing = new FocusableOverlay(["NC"]);
			const capturing = new FocusableOverlay(["CAP"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				tui.showOverlay(nonCapturing, { nonCapturing: true });
				const handle = tui.showOverlay(capturing);
				assert.strictEqual(capturing.focused, true);
				handle.hide();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(nonCapturing.focused, false);
			} finally {
				tui.stop();
			}
		});

		it("sub-overlay cleanup then hideOverlay restores focus and input to editor", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const timer = new FocusableOverlay(["TIMER"]);
			const controller = new FocusableOverlay(["CTRL"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const timerHandle = tui.showOverlay(timer, { nonCapturing: true });
				tui.showOverlay(controller);
				assert.strictEqual(controller.focused, true);
				assert.strictEqual(editor.focused, false);
				timerHandle.hide();
				tui.hideOverlay();
				await renderAndFlush(tui, terminal);
				assert.strictEqual(editor.focused, true);
				assert.strictEqual(controller.focused, false);
				assert.strictEqual(timer.focused, false);
				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);
				assert.deepStrictEqual(editor.inputs, ["x"]);
				assert.deepStrictEqual(controller.inputs, []);
				assert.deepStrictEqual(timer.inputs, []);
			} finally {
				tui.stop();
			}
		});

		it("removed focused child overlay does not become parent overlay fallback", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const child = new FocusableOverlay(["CHILD"]);
			const parent = new FocusableOverlay(["PARENT"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				const childHandle = tui.showOverlay(child, { nonCapturing: true });
				childHandle.focus();
				const parentHandle = tui.showOverlay(parent);
				assert.strictEqual(parent.focused, true);

				childHandle.hide();
				parentHandle.hide();
				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);

				assert.deepStrictEqual(editor.inputs, ["x"]);
				assert.deepStrictEqual(child.inputs, []);
				assert.deepStrictEqual(parent.inputs, []);
				assert.strictEqual(editor.focused, true);
			} finally {
				tui.stop();
			}
		});

		it("microtask-deferred sub-overlay pattern (showExtensionCustom simulation) restores focus", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const timer = new FocusableOverlay(["TIMER"]);
			const controller = new FocusableOverlay(["CTRL"]);
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				// Simulate showExtensionCustom: factory creates timer synchronously,
				// then .then() pushes controller as a microtask
				let timerHandle: ReturnType<typeof tui.showOverlay> | null = null;
				let doneFn: () => void = () => {
					throw new Error("doneFn was not initialized");
				};

				const overlayPromise = new Promise<void>((resolve) => {
					doneFn = () => {
						if (!timerHandle) throw new Error("timerHandle was not initialized");
						timerHandle.hide();
						tui.hideOverlay();
						resolve();
					};
					timerHandle = tui.showOverlay(timer, { nonCapturing: true });
					// .then() runs as microtask — same as showExtensionCustom
					void Promise.resolve(controller).then((c) => {
						tui.showOverlay(c);
					});
				});

				await Promise.resolve();
				await renderAndFlush(tui, terminal);

				assert.strictEqual(controller.focused, true);
				assert.strictEqual(editor.focused, false);

				// Simulate Esc: cleanup + close (from inside handleInput)
				doneFn();
				// Now await the promise (simulating showExtensionCustom resolving)
				await overlayPromise;
				await renderAndFlush(tui, terminal);

				assert.strictEqual(editor.focused, true, "editor should regain focus");
				assert.strictEqual(controller.focused, false);
				assert.strictEqual(timer.focused, false);

				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);
				assert.deepStrictEqual(editor.inputs, ["x"], "editor should receive input after close");
				assert.deepStrictEqual(controller.inputs, []);
			} finally {
				tui.stop();
			}
		});

		it("handleInput redirection skips non-capturing overlays when focused overlay becomes invisible", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const fallbackCapturing = new FocusableOverlay(["FALLBACK"]);
			const nonCapturing = new FocusableOverlay(["NC"]);
			const primary = new FocusableOverlay(["PRIMARY"]);
			let isVisible = true;
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				tui.showOverlay(fallbackCapturing);
				tui.showOverlay(nonCapturing, { nonCapturing: true });
				tui.showOverlay(primary, { visible: () => isVisible });
				assert.strictEqual(primary.focused, true);
				isVisible = false;
				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);
				assert.deepStrictEqual(primary.inputs, []);
				assert.deepStrictEqual(nonCapturing.inputs, []);
				assert.deepStrictEqual(fallbackCapturing.inputs, ["x"]);
				assert.strictEqual(fallbackCapturing.focused, true);
			} finally {
				tui.stop();
			}
		});

		it("active base focus replacement receives close input before overlay restore", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const replacement = new FocusableOverlay(["REPLACEMENT"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			overlay.handleInput = (data: string) => {
				overlay.inputs.push(data);
				if (data === "b") {
					tui.setFocus(replacement);
				}
			};
			replacement.handleInput = (data: string) => {
				replacement.inputs.push(data);
				if (data === "\r") {
					tui.setFocus(editor);
				}
			};
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				tui.showOverlay(overlay);
				assert.strictEqual(overlay.focused, true);
				terminal.sendInput("b");
				await renderAndFlush(tui, terminal);
				assert.strictEqual(replacement.focused, true);

				terminal.sendInput("\r");
				await renderAndFlush(tui, terminal);
				assert.deepStrictEqual(replacement.inputs, ["\r"]);
				assert.deepStrictEqual(overlay.inputs, ["b"]);
				assert.strictEqual(overlay.focused, true);

				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);
				assert.deepStrictEqual(overlay.inputs, ["b", "x"]);
			} finally {
				tui.stop();
			}
		});

		it("active replacement still receives input when it is another overlay preFocus", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const editor = new FocusableOverlay(["EDITOR"]);
			const replacement = new FocusableOverlay(["REPLACEMENT"]);
			const passive = new FocusableOverlay(["PASSIVE"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			overlay.handleInput = (data: string) => {
				overlay.inputs.push(data);
				if (data === "b") {
					tui.setFocus(replacement);
				}
			};
			replacement.handleInput = (data: string) => {
				replacement.inputs.push(data);
				if (data === "\r") {
					tui.setFocus(editor);
				}
			};
			tui.addChild(new EmptyContent());
			tui.setFocus(editor);
			tui.start();
			try {
				tui.setFocus(replacement);
				tui.showOverlay(passive, { nonCapturing: true });
				tui.setFocus(editor);
				tui.showOverlay(overlay);
				terminal.sendInput("b");
				await renderAndFlush(tui, terminal);
				assert.strictEqual(replacement.focused, true);

				terminal.sendInput("1");
				terminal.sendInput("\r");
				await renderAndFlush(tui, terminal);
				assert.deepStrictEqual(replacement.inputs, ["1", "\r"]);
				assert.deepStrictEqual(overlay.inputs, ["b"]);
				assert.strictEqual(overlay.focused, true);
			} finally {
				tui.stop();
			}
		});

		it("blocked replacement can move focus internally before overlay restore", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const base = new Container();
			const editor = new FocusableOverlay(["EDITOR"]);
			const firstReplacement = new FocusableOverlay(["FIRST"]);
			const secondReplacement = new FocusableOverlay(["SECOND"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			overlay.handleInput = (data: string) => {
				overlay.inputs.push(data);
				if (data === "b") tui.setFocus(firstReplacement);
			};
			firstReplacement.handleInput = (data: string) => {
				firstReplacement.inputs.push(data);
				if (data === "n") tui.setFocus(secondReplacement);
			};
			secondReplacement.handleInput = (data: string) => {
				secondReplacement.inputs.push(data);
				if (data === "\r") {
					base.clear();
					base.addChild(editor);
					tui.setFocus(editor);
				}
			};
			base.addChild(editor);
			base.addChild(firstReplacement);
			base.addChild(secondReplacement);
			tui.addChild(base);
			tui.setFocus(editor);
			tui.start();
			try {
				tui.showOverlay(overlay);
				terminal.sendInput("b");
				await renderAndFlush(tui, terminal);
				terminal.sendInput("n");
				await renderAndFlush(tui, terminal);
				terminal.sendInput("2");
				terminal.sendInput("\r");
				await renderAndFlush(tui, terminal);

				assert.deepStrictEqual(overlay.inputs, ["b"]);
				assert.deepStrictEqual(firstReplacement.inputs, ["n"]);
				assert.deepStrictEqual(secondReplacement.inputs, ["2", "\r"]);
				assert.strictEqual(overlay.focused, true);
			} finally {
				tui.stop();
			}
		});

		it("removed replacement restores overlay even when overlay preFocus differs from next focus", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const base = new Container();
			const editor = new FocusableOverlay(["EDITOR"]);
			const palette = new FocusableOverlay(["PALETTE"]);
			const replacement = new FocusableOverlay(["REPLACEMENT"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			overlay.handleInput = (data: string) => {
				overlay.inputs.push(data);
				if (data === "b") tui.setFocus(replacement);
			};
			replacement.handleInput = (data: string) => {
				replacement.inputs.push(data);
				if (data === "\r") {
					base.clear();
					base.addChild(editor);
					tui.setFocus(editor);
				}
			};
			base.addChild(editor);
			base.addChild(palette);
			base.addChild(replacement);
			tui.addChild(base);
			tui.setFocus(palette);
			tui.start();
			try {
				tui.showOverlay(overlay);
				terminal.sendInput("b");
				await renderAndFlush(tui, terminal);
				terminal.sendInput("\r");
				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);

				assert.deepStrictEqual(overlay.inputs, ["b", "x"]);
				assert.deepStrictEqual(replacement.inputs, ["\r"]);
				assert.deepStrictEqual(editor.inputs, []);
				assert.strictEqual(overlay.focused, true);
			} finally {
				tui.stop();
			}
		});

		it("unfocus target releases a blocked overlay while replacement remains focused", async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new TuiMainScreen(terminal);
			const fallback = new FocusableOverlay(["FALLBACK"]);
			const target = new FocusableOverlay(["TARGET"]);
			const replacement = new FocusableOverlay(["REPLACEMENT"]);
			const overlay = new FocusableOverlay(["OVERLAY"]);
			replacement.handleInput = (data: string) => {
				replacement.inputs.push(data);
				if (data === "\r") tui.setFocus(fallback);
			};
			tui.addChild(new EmptyContent());
			tui.start();
			try {
				const overlayHandle = tui.showOverlay(overlay);
				overlay.handleInput = (data: string) => {
					overlay.inputs.push(data);
					if (data === "b") {
						tui.setFocus(replacement);
						overlayHandle.unfocus({ target });
					}
				};

				terminal.sendInput("b");
				await renderAndFlush(tui, terminal);
				assert.strictEqual(replacement.focused, true);
				terminal.sendInput("\r");
				terminal.sendInput("x");
				await renderAndFlush(tui, terminal);

				assert.deepStrictEqual(overlay.inputs, ["b"]);
				assert.deepStrictEqual(replacement.inputs, ["\r"]);
				assert.deepStrictEqual(fallback.inputs, []);
				assert.deepStrictEqual(target.inputs, ["x"]);
			} finally {
				tui.stop();
			}
		});
	});
});
