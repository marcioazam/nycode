import assert from "node:assert";
import { describe, it } from "node:test";
import { TuiAltScreen } from "../../../src/alt-screen/tui-alt-screen.ts";
import { Text } from "../../../src/components/text.ts";
import { ScrollView } from "../../../src/layout/scroll-view.ts";
import { VStack } from "../../../src/layout/v-stack.ts";
import { CURSOR_MARKER } from "../../../src/tui/component.ts";
import { VirtualTerminal } from "../../virtual-terminal.ts";
import { lineAt, RecordingTerminal } from "./alt-screen-test-support.ts";

describe("TuiAltScreen", () => {
	it("writes nothing for a frame that changes neither a row nor the cursor", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { copyOnSelect: false });
		let text = "idle";
		let caret = "";
		tui.addChild({ render: () => [`${text}${caret}`], invalidate() {} });
		tui.start();
		await terminal.waitForRender();
		const writesSince = (from: number) => terminal.events.slice(from).filter((event) => event.type === "write");

		// A poll that asks for a frame every second must not wake the terminal (it also restarts the cursor blink).
		let mark = terminal.events.length;
		tui.requestRender();
		await terminal.waitForRender();
		assert.deepStrictEqual(writesSince(mark), []);

		mark = terminal.events.length;
		text = "busy";
		tui.requestRender();
		await terminal.waitForRender();
		assert.strictEqual(writesSince(mark).length, 1, "a changed row is still drawn");

		// Same rows, the hardware cursor appears: that alone is a frame.
		mark = terminal.events.length;
		caret = CURSOR_MARKER;
		tui.requestRender();
		await terminal.waitForRender();
		assert.strictEqual(writesSince(mark).length, 1, "a cursor change is still written");

		mark = terminal.events.length;
		tui.requestRender(true);
		await terminal.waitForRender();
		assert.strictEqual(writesSince(mark).length, 1, "a forced render always redraws");
		tui.stop();
	});

	it("does not leak cursor markers while selecting after the caret", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { copyOnSelect: false });
		// Regression for #9257 and #9332: selection slicing must not duplicate cursor markers.
		tui.addChild({
			render: () => [`ab${CURSOR_MARKER}cdefghij`],
			invalidate() {},
		});

		tui.start();
		await terminal.waitForRender();
		const eventCount = terminal.events.length;

		terminal.sendInput("\x1b[<0;5;1M");
		terminal.sendInput("\x1b[<32;7;1M");
		await terminal.waitForRender();

		const output = terminal.events
			.slice(eventCount)
			.filter((event) => event.type === "write")
			.map((event) => event.data)
			.join("");
		assert.ok(output.includes("\x1b[7m"), "dragged text should be highlighted");
		assert.ok(!output.includes(CURSOR_MARKER), "internal cursor markers must not reach the terminal");
		terminal.sendInput("\x1b[<0;7;1m");
		tui.stop();
	});

	it("renders a terminal-height viewport and preserves manual scroll position", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		const text = new Text(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0);
		tui.addChild(text);
		tui.start();
		await terminal.waitForRender();

		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 7", "line 8", "line 9", "line 10"],
		);
		assert.strictEqual(tui.isFollowingOutput, true);

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 6", "line 7", "line 8", "line 9"],
		);
		assert.strictEqual(tui.viewportTop, 5);
		assert.strictEqual(tui.isFollowingOutput, false);

		text.setText(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"));
		tui.requestRender();
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 6", "line 7", "line 8", "line 9"],
		);

		tui.stop();
	});

	it("shows a clickable jump-to-end indicator on the transcript's last row while scrolled up", async () => {
		const terminal = new VirtualTerminal(30, 6);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			scrollToEndIndicator: () => "\x1b[7m ↓ Jump to end \x1b[27m",
		});
		const transcript = new ScrollView(
			new Text(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{ follow: "end", primary: true },
		);
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: new Text("editor\nfooter", 0, 0), basis: "auto", minSize: 1 },
			]),
		);
		tui.start();
		await terminal.waitForRender();
		assert.ok(!terminal.getViewport().some((line) => line.includes("Jump to end")));

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		assert.strictEqual(transcript.isFollowingEnd, false);
		assert.strictEqual(terminal.getViewport()[3], "line 7  ↓ Jump to end         ");
		assert.strictEqual(terminal.getViewport()[4]?.trimEnd(), "editor");

		// Pressing next to the label starts a selection instead of jumping.
		terminal.sendInput("\x1b[<0;2;4M");
		terminal.sendInput("\x1b[<0;2;4m");
		await terminal.waitForRender();
		assert.strictEqual(transcript.isFollowingEnd, false);

		terminal.sendInput("\x1b[<0;15;4M");
		terminal.sendInput("\x1b[<0;15;4m");
		await terminal.waitForRender();
		assert.strictEqual(transcript.isFollowingEnd, true);
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 5", "line 6", "line 7", "line 8", "editor", "footer"],
		);
		tui.stop();
	});

	it("keeps the jump-to-end indicator centered as the auto scrollbar hides and reappears", async () => {
		// Regression test for #9136: auto scrollbar visibility must not move the indicator.
		const terminal = new VirtualTerminal(80, 6);
		const label = " ↓ Jump to latest message · End ";
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			scrollToEndIndicator: () => label,
		});
		const transcript = new ScrollView(
			new Text(Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{ follow: "end", primary: true, scrollbar: "auto", scrollbarHideDelayMs: 0 },
		);
		tui.setLayoutRoot(transcript);
		tui.start();
		try {
			await terminal.waitForRender();

			// Scrolling over the track keeps the scrollbar visible until the pointer leaves.
			terminal.sendInput("\x1b[<64;80;1M");
			await terminal.waitForRender();
			assert.strictEqual(transcript.isScrollbarVisible, true);
			assert.strictEqual(transcript.isFollowingEnd, false);
			const scrollTop = transcript.scrollTop;
			const visibleColumn = lineAt(terminal.getViewport(), 5).indexOf(label);

			// Leaving the track lets the auto-hide timer expire without changing the content.
			terminal.sendInput("\x1b[<35;79;1M");
			await terminal.waitForRender();
			assert.strictEqual(transcript.isScrollbarVisible, false);
			assert.strictEqual(transcript.scrollTop, scrollTop);
			const hiddenColumn = lineAt(terminal.getViewport(), 5).indexOf(label);

			terminal.sendInput("\x1b[<35;80;1M");
			await terminal.waitForRender();
			assert.strictEqual(transcript.isScrollbarVisible, true);
			assert.strictEqual(transcript.scrollTop, scrollTop);
			const revealedColumn = lineAt(terminal.getViewport(), 5).indexOf(label);

			assert.deepStrictEqual([visibleColumn, hiddenColumn, revealedColumn], [24, 24, 24]);
		} finally {
			tui.stop();
		}
	});

	it("leaves the scrollbar visible and clickable when the jump-to-end indicator spans the transcript", async () => {
		// Regression coverage for #9136: centering must not paint or capture clicks over the scrollbar.
		const terminal = new VirtualTerminal(30, 6);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			scrollToEndIndicator: () => "↓".repeat(30),
		});
		const transcript = new ScrollView(
			new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{ follow: "end", primary: true, scrollbar: "always" },
		);
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: new Text("editor\nfooter", 0, 0), basis: "auto", minSize: 1 },
			]),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		assert.strictEqual(transcript.isFollowingEnd, false);

		// The indicator must not intercept a press on the scrollbar's last column.
		assert.strictEqual(terminal.getViewport()[3], `${"↓".repeat(29)}┃`);
		terminal.sendInput("\x1b[<0;30;4M");
		terminal.sendInput("\x1b[<0;30;4m");
		await terminal.waitForRender();
		assert.strictEqual(transcript.isFollowingEnd, false);
		tui.stop();
	});

	it("never shows the jump-to-end indicator for a primary scroll view without follow-end", async () => {
		const terminal = new VirtualTerminal(30, 3);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			scrollToEndIndicator: () => " ↓ Jump to end ",
		});
		const transcript = new ScrollView(new Text("one\ntwo\nthree\nfour\nfive", 0, 0), { primary: true });
		tui.setLayoutRoot(transcript);
		tui.start();
		await terminal.waitForRender();

		assert.strictEqual(transcript.isFollowingEnd, false);
		assert.ok(!terminal.getViewport().some((line) => line.includes("Jump to end")));
		tui.stop();
	});

	it("keeps an explicit dock fixed while the transcript scrolls", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		const transcriptText = new Text(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0);
		const transcript = new ScrollView(transcriptText, { follow: "end", primary: true });
		const dock = new VStack([new Text("editor", 0, 0), new Text("footer", 0, 0)]);
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: dock, basis: "auto", minSize: 1 },
			]),
		);
		tui.start();
		await terminal.waitForRender();

		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 5", "line 6", "line 7", "line 8", "editor", "footer"],
		);

		// Wheel over the dock falls back to the primary transcript scroll view.
		terminal.sendInput("\x1b[<64;1;6M");
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 4", "line 5", "line 6", "line 7", "editor", "footer"],
		);
		assert.strictEqual(transcript.isFollowingEnd, false);

		transcriptText.setText(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"));
		tui.requestRender();
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 4", "line 5", "line 6", "line 7", "editor", "footer"],
		);

		tui.scrollToBottom();
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 7", "line 8", "line 9", "line 10", "editor", "footer"],
		);
		tui.stop();
	});

	it("invalidates overlays with an explicit layout root", () => {
		const tui = new TuiAltScreen(new VirtualTerminal());
		const overlay = new Text("overlay", 0, 0);
		let invalidated = false;
		overlay.invalidate = () => {
			invalidated = true;
		};
		tui.setLayoutRoot(new Text("root", 0, 0));
		tui.showOverlay(overlay);

		tui.invalidate();

		assert.strictEqual(invalidated, true);
		tui.stop();
	});
});
