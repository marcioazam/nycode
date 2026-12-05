import assert from "node:assert";
import { describe, it } from "node:test";
import { TuiAltScreen } from "../../../src/alt-screen/tui-alt-screen.ts";
import { MouseRegion } from "../../../src/components/mouse-region.ts";
import { Text } from "../../../src/components/text.ts";
import { Editor } from "../../../src/editor/editor.ts";
import { ScrollView } from "../../../src/layout/scroll-view.ts";
import { SelectList } from "../../../src/selection-lists/select-list.ts";
import type { TuiMouseEvent } from "../../../src/tui/mouse-events.ts";
import { defaultEditorTheme } from "../../test-themes.ts";
import { VirtualTerminal } from "../../virtual-terminal.ts";
import { InputOverlay, RecordingTerminal } from "./alt-screen-test-support.ts";

describe("TuiAltScreen", () => {
	it("scrolls the transcript on wheel input a focused overlay does not handle", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		const overlay = new InputOverlay();
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;
		tui.showOverlay(overlay, { anchor: "top-left", width: 10 });
		await terminal.waitForRender();
		assert.strictEqual(overlay.focused, true);

		terminal.sendInput("\x1b[<64;3;1M");
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topBefore);
		assert.deepStrictEqual(overlay.inputs, []);
		tui.stop();
	});

	it("focuses and captures drag gestures for mouse-aware components", async () => {
		const terminal = new VirtualTerminal(20, 2);
		const tui = new TuiAltScreen(terminal);
		const events: string[] = [];
		const component = {
			render: () => ["control"],
			invalidate: () => {},
			handleMouse: (event: TuiMouseEvent) => {
				events.push(event.type);
				return event.type === "press" ? { handled: true, capture: true, focus: true } : { handled: true };
			},
		};
		tui.addChild(component);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;5;2M");
		terminal.sendInput("\x1b[<0;5;2m");
		await terminal.waitForRender();

		assert.deepStrictEqual(events, ["press", "drag", "release"]);
		assert.strictEqual(tui.getFocusedComponent(), component);
		tui.stop();
	});

	it("reports consecutive click counts to component-owned controls", async () => {
		const terminal = new VirtualTerminal(20, 1);
		const tui = new TuiAltScreen(terminal);
		const clickCounts: number[] = [];
		tui.addChild({
			render: () => ["control"],
			invalidate: () => {},
			handleMouse: (event) => {
				if (event.type === "press") return { handled: true };
				if (event.type === "click") {
					clickCounts.push(event.clickCount ?? 0);
					return { handled: true };
				}
				return undefined;
			},
		});
		tui.start();
		await terminal.waitForRender();

		for (let count = 0; count < 3; count++) {
			terminal.sendInput("\x1b[<0;1;1M");
			terminal.sendInput("\x1b[<0;1;1m");
		}
		await terminal.waitForRender();
		assert.deepStrictEqual(clickCounts, [1, 2, 3]);
		tui.stop();
	});

	it("does not rerender for handled no-op pointer motion", async () => {
		const terminal = new RecordingTerminal(20, 2);
		const tui = new TuiAltScreen(terminal);
		let renderCount = 0;
		tui.addChild({
			render: () => {
				renderCount += 1;
				return ["hover target"];
			},
			invalidate: () => {},
			handleMouse: (event) => (event.type === "move" ? { handled: true } : undefined),
		});
		tui.start();
		await terminal.waitForRender();
		const renderedBeforeMotion = renderCount;
		const writesBeforeMotion = terminal.events.filter((event) => event.type === "write").length;

		terminal.sendInput("\x1b[<35;1;1M");
		await terminal.waitForRender();
		assert.strictEqual(renderCount, renderedBeforeMotion);
		assert.strictEqual(terminal.events.filter((event) => event.type === "write").length, writesBeforeMotion);
		tui.stop();
	});

	it("lets mouse-aware components consume wheel events before viewport scrolling", async () => {
		const terminal = new VirtualTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		let wheelEvents = 0;
		tui.addChild(
			new MouseRegion(
				new Text(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
				(event) => {
					if (event.type !== "wheel") return undefined;
					wheelEvents += 1;
					return { handled: true };
				},
			),
		);
		tui.start();
		await terminal.waitForRender();
		const viewportTop = tui.viewportTop;

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		assert.strictEqual(wheelEvents, 1);
		assert.strictEqual(tui.viewportTop, viewportTop);
		tui.stop();
	});

	it("restores keyboard state before leaving alt mode and prints the full document", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("first\nsecond\nthird\nfourth\nfifth\nsixth", 0, 0));
		tui.start();
		await terminal.waitForRender();
		tui.stop();

		const startIndex = terminal.events.findIndex((event) => event.type === "start");
		const altScreenEnterIndex = terminal.events.findIndex(
			(event) => event.type === "write" && event.data.includes("\x1b[?1049h"),
		);
		const stopIndex = terminal.events.findIndex((event) => event.type === "stop");
		const mouseDisableIndex = terminal.events.findIndex(
			(event) => event.type === "write" && event.data.includes("\x1b[?1006l"),
		);
		const mainScreenRestoreIndex = terminal.events.findIndex(
			(event) => event.type === "write" && event.data.includes("\x1b[?1049l"),
		);
		assert.ok(altScreenEnterIndex >= 0 && altScreenEnterIndex < startIndex);
		assert.ok(mouseDisableIndex >= 0 && mouseDisableIndex < stopIndex);
		assert.ok(mainScreenRestoreIndex > stopIndex);

		const restoreEvent = terminal.events[mainScreenRestoreIndex];
		assert.strictEqual(restoreEvent?.type, "write");
		if (restoreEvent?.type === "write") {
			assert.ok(restoreEvent.data.includes("first"));
			assert.ok(restoreEvent.data.includes("second"));
			assert.ok(restoreEvent.data.includes("third"));
			assert.ok(restoreEvent.data.includes("fourth"));
			assert.ok(restoreEvent.data.includes("fifth"));
			assert.ok(restoreEvent.data.includes("sixth"));
			assert.ok(restoreEvent.data.indexOf("first") < restoreEvent.data.indexOf("sixth"));
		}
	});

	it("gives viewport keys to a focused overlay", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		const overlay = new InputOverlay();
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;
		const handle = tui.showOverlay(overlay);
		await terminal.waitForRender();
		assert.strictEqual(overlay.focused, true);

		const keys = ["\x1b[5~", "\x1b[6~", "\x1bOH", "\x1bOF"];
		for (const key of keys) terminal.sendInput(key);
		await terminal.waitForRender();

		assert.deepStrictEqual(overlay.inputs, keys);
		assert.strictEqual(tui.viewportTop, topBefore);

		handle.hide();
		await terminal.waitForRender();
		terminal.sendInput("\x1b[5~");
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topBefore);
		tui.stop();
	});

	it("keeps viewport scrolling when an overlay is not focused", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		const editor = new InputOverlay();
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.setFocus(editor);
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;

		const hidden = tui.showOverlay(new InputOverlay());
		hidden.setHidden(true);
		const nonCapturing = new InputOverlay();
		tui.showOverlay(nonCapturing, { nonCapturing: true });
		const unfocused = new InputOverlay();
		const unfocusedHandle = tui.showOverlay(unfocused);
		unfocusedHandle.unfocus();
		await terminal.waitForRender();
		assert.strictEqual(nonCapturing.focused, false);
		assert.strictEqual(unfocused.focused, false);

		terminal.sendInput("\x1b[5~");
		terminal.sendInput("\x1b[<64;10;3M");
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topBefore);
		assert.deepStrictEqual(nonCapturing.inputs, []);
		assert.deepStrictEqual(unfocused.inputs, []);
		tui.stop();
	});

	it("keeps viewport scrolling while transcript search is focused", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;

		terminal.sendInput("\x1b[102;6u");
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("↑ ↓")));

		terminal.sendInput("\x1b[5~");
		terminal.sendInput("\x1b[<64;1;4M");
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topBefore);
		assert.ok(terminal.getViewport().some((line) => line.includes("↑ ↓")));
		tui.stop();
	});

	it("defers viewport keys to a focused list instead of scrolling the transcript (#7629)", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		const list = new SelectList(
			Array.from({ length: 12 }, (_, index) => ({ value: `item-${index}`, label: `item-${index}` })),
			3,
			{
				selectedPrefix: (text) => text,
				selectedText: (text) => text,
				description: (text) => text,
				scrollInfo: (text) => text,
				noMatch: (text) => text,
			},
		);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.addChild(list);
		tui.setFocus(list);
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;

		terminal.sendInput("\x1b[6~"); // PageDown
		terminal.sendInput("\x1b[1;5H"); // Ctrl+Home
		await terminal.waitForRender();
		assert.strictEqual(list.getSelectedItem()?.value, "item-3");
		assert.strictEqual(tui.viewportTop, topBefore);
		tui.stop();
	});

	it("gives viewport keys back to the transcript when editor autocomplete closes (#7629)", async () => {
		const terminal = new VirtualTerminal(40, 8);
		const tui = new TuiAltScreen(terminal);
		const editor = new Editor(tui, defaultEditorTheme);
		let submitted = "";
		editor.onSubmit = (text) => {
			submitted = text;
		};
		editor.setAutocompleteProvider({
			getSuggestions: async () => ({
				items: Array.from({ length: 12 }, (_, index) => ({
					value: `/command-${index}`,
					label: `command-${index}`,
				})),
				prefix: "/",
			}),
			applyCompletion: (lines, cursorLine, _cursorCol, item) => ({
				lines: lines.map((line, index) => (index === cursorLine ? item.value : line)),
				cursorLine,
				cursorCol: item.value.length,
			}),
		});
		tui.addChild(new Text(Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.addChild(editor);
		tui.setFocus(editor);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("/");
		await new Promise((resolve) => setImmediate(resolve));
		await terminal.waitForRender();
		assert.strictEqual(editor.isShowingAutocomplete(), true);
		const topWithMenu = tui.viewportTop;
		terminal.sendInput("\x1b[6~"); // PageDown pages the menu
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, topWithMenu);

		terminal.sendInput("\r");
		await terminal.waitForRender();
		assert.strictEqual(submitted, "/command-5");
		assert.strictEqual(editor.isShowingAutocomplete(), false);
		const topWithoutMenu = tui.viewportTop;
		terminal.sendInput("\x1b[5~"); // PageUp scrolls the transcript again
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topWithoutMenu);
		tui.stop();
	});

	it("keeps fullscreen base rows, selection, and jump-to-end aligned with an overlay taller than the terminal (S06G2R1-001)", async () => {
		const terminal = new VirtualTerminal(80, 24);
		const copied: string[] = [];
		const indicator = " ↓ Jump to end ";
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			scrollToEndIndicator: () => indicator,
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
		});
		const lines = Array.from({ length: 40 }, (_, index) => `row-${String(index + 1).padStart(2, "0")}`);
		const transcript = new ScrollView(new Text(lines.join("\n"), 0, 0), { follow: "end", primary: true });
		tui.setLayoutRoot(transcript);
		tui.start();
		try {
			await terminal.waitForRender();

			// Scroll up so the jump-to-end indicator renders on the last viewport row.
			terminal.sendInput("\x1b[<64;1;1M");
			await terminal.waitForRender();
			assert.strictEqual(transcript.isFollowingEnd, false);

			const beforeViewport = terminal.getViewport();
			const firstBefore = beforeViewport[0]!.slice(0, 6);
			const lastBefore = beforeViewport[23]!.slice(0, 6);
			const indicatorCol = beforeViewport[23]!.indexOf(indicator);
			assert.ok(indicatorCol >= 0, "jump-to-end indicator should be visible on row 23");

			const tallOverlay = {
				render: (width: number) =>
					Array.from({ length: 30 }, (_, index) => `ov-${String(index + 1).padStart(2, "0")}`.padEnd(width, " ")),
				invalidate() {},
			};
			// No maxHeight: overlay renders 30 lines on a 24-row terminal.
			const handle = tui.showOverlay(tallOverlay, { width: "40%", anchor: "right-center" });
			await terminal.waitForRender();

			const withOverlay = terminal.getViewport();
			assert.strictEqual(withOverlay[0]!.slice(0, 6), firstBefore, "top transcript row must not shift off screen");
			assert.strictEqual(
				withOverlay[23]!.slice(0, 6),
				lastBefore,
				"bottom transcript row must stay in place without blank padding rows",
			);
			assert.ok(withOverlay[23]!.includes(indicator), "jump-to-end indicator must remain on the bottom visual row");
			assert.strictEqual(handle.getBounds()?.height, 24, "overlay height must be clamped to terminal rows");

			// Drag-select visible text on row 0 and row 22 outside the overlay (cols 1..6, 1-based).
			terminal.sendInput("\x1b[<0;1;1M");
			terminal.sendInput("\x1b[<32;6;1M");
			terminal.sendInput("\x1b[<0;6;1m");
			await terminal.waitForRender();
			terminal.sendInput("\x1b[<0;1;23M");
			terminal.sendInput("\x1b[<32;6;23M");
			terminal.sendInput("\x1b[<0;6;23m");
			await terminal.waitForRender();
			assert.deepStrictEqual(copied, [withOverlay[0]!.slice(0, 6), withOverlay[22]!.slice(0, 6)]);

			// Clicking the jump-to-end indicator at its displayed row/column scrolls to the end.
			terminal.sendInput(`\x1b[<0;${indicatorCol + 2};24M`);
			terminal.sendInput(`\x1b[<0;${indicatorCol + 2};24m`);
			await terminal.waitForRender();
			assert.strictEqual(transcript.isFollowingEnd, true);

			// Also verify shrinking the terminal below an overlay's top margin never shifts base content.
			handle.hide();
			const marginedHandle = tui.showOverlay(tallOverlay, { width: "40%", margin: 12 });
			await terminal.waitForRender();
			terminal.resize(80, 10);
			await terminal.waitForRender();
			const shrunkViewport = terminal.getViewport();
			assert.strictEqual(shrunkViewport.length, 10);
			assert.strictEqual(shrunkViewport[9]!.slice(0, 6), "row-40");
			marginedHandle.hide();
		} finally {
			tui.stop();
		}
	});
});
