import assert from "node:assert";
import { describe, it } from "node:test";
import { TuiAltScreen } from "../../src/alt-screen/tui-alt-screen.ts";
import { Text } from "../../src/components/text.ts";
import { getCapabilities, resetCapabilitiesCache, setCapabilities } from "../../src/image/terminal-image.ts";
import { VirtualTerminal } from "../virtual-terminal.ts";

const DISABLE_MOUSE = "\x1b[?1006l\x1b[?1004l\x1b[?1003l\x1b[?1002l\x1b[?1000l";
const ENABLE_AUTOWRAP = "\x1b[?7h";
const EXIT_ALT_SCREEN = "\x1b[?1049l";
const SHOW_CURSOR = "\x1b[?25h";

/** Records every write and the arguments of the last-resort exit restore. */
class ExitTerminal extends VirtualTerminal {
	output = "";
	restore: { before: string; after: string } | undefined;

	override write(data: string): void {
		this.output += data;
		super.write(data);
	}

	restoreOnExit(before: string, after: string): void {
		this.restore = { before, after };
	}
}

class FailingRender {
	fail = false;

	render(): string[] {
		if (this.fail) throw new Error("render boom");
		return ["content"];
	}

	invalidate(): void {}
}

function assertRestored(output: string): void {
	for (const sequence of [DISABLE_MOUSE, ENABLE_AUTOWRAP, EXIT_ALT_SCREEN, SHOW_CURSOR]) {
		assert.ok(output.includes(sequence), `missing ${JSON.stringify(sequence)} in ${JSON.stringify(output)}`);
	}
	assert.ok(output.lastIndexOf(EXIT_ALT_SCREEN) > output.lastIndexOf("\x1b[?1049h"), "alt screen left last");
}

// Mouse reporting, autowrap and the alternate screen must be restored on every exit path. The renderer sets no
// scroll region (DECSTBM), so there is none to reset.
describe("TuiAltScreen exit paths", () => {
	it("restores mouse, autowrap, cursor and the main screen on a normal stop", async () => {
		const terminal = new ExitTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { mouse: true });
		tui.addChild(new Text("hello", 0, 0));
		tui.start();
		await terminal.waitForRender();
		terminal.output = "";
		tui.stop();
		assertRestored(terminal.output);
		assert.ok(!/\x1b\[[0-9;]*r/.test(terminal.output), "no scroll region is set or reset");
	});

	it("restores the terminal and rethrows when the final document render throws during stop", async () => {
		resetCapabilitiesCache();
		const original = getCapabilities();
		setCapabilities({ ...original, images: "iterm2" });
		const terminal = new ExitTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { mouse: true });
		const failing = new FailingRender();
		tui.addChild(failing);
		try {
			tui.start();
			await terminal.waitForRender();
			assert.strictEqual(getCapabilities().images, null, "alt screen disables iTerm2 images while active");
			terminal.output = "";
			failing.fail = true;
			assert.throws(() => tui.stop(), /render boom/);
			assertRestored(terminal.output);
			assert.strictEqual(getCapabilities().images, "iterm2", "saved capabilities are restored");
		} finally {
			resetCapabilitiesCache();
		}
	});

	it("hands the exit handler the mouse, autowrap and alt-screen resets when the process exits without stop", () => {
		const terminal = new ExitTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { mouse: true });
		const before = new Set(process.listeners("exit"));
		tui.start();
		const added = process.listeners("exit").filter((listener) => !before.has(listener));
		try {
			assert.strictEqual(added.length, 1);
			const [handler] = added;
			assert.ok(handler);
			handler(0);
			assert.ok(terminal.restore);
			const { before: prefix, after: suffix } = terminal.restore;
			assert.ok(prefix.includes(DISABLE_MOUSE));
			assert.ok(prefix.includes(ENABLE_AUTOWRAP));
			assert.ok(prefix.startsWith("\x1b[?2026l"), "ends a pending synchronized update first");
			assert.ok(suffix.endsWith(`${EXIT_ALT_SCREEN}${SHOW_CURSOR}`));
		} finally {
			tui.stop();
		}
		assert.ok(!process.listeners("exit").some((listener) => added.includes(listener)), "stop removes the handler");
	});

	it("restores the terminal when SIGTSTP stops the TUI through the suspend handler", async () => {
		const terminal = new ExitTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { mouse: true });
		tui.addChild(new Text("hello", 0, 0));
		tui.setSuspendSignalHandler(() => tui.stop());
		tui.start();
		await terminal.waitForRender();
		terminal.output = "";
		process.emit("SIGTSTP", "SIGTSTP");
		assertRestored(terminal.output);
		assert.strictEqual(process.listenerCount("SIGTSTP"), 0, "the listener goes once the TUI stops");
		tui.setSuspendSignalHandler(undefined);
	});
});
