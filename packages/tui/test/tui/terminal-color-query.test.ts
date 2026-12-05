import assert from "node:assert";
import { describe, it } from "node:test";
import type { TUI } from "../../src/tui/tui.ts";
import { TuiMainScreen } from "../../src/tui/tui-main-screen.ts";
import { VirtualTerminal } from "../virtual-terminal.ts";

class RecordingTerminal extends VirtualTerminal {
	readonly writes: string[] = [];

	override write(data: string): void {
		this.writes.push(data);
		super.write(data);
	}
}

const DA1 = "\x1b[?62c";
const ENABLE_COLOR_SCHEME_REPORTS = "\x1b[?2031h";

describe("TUI terminal color queries and reports", () => {
	it("enables color scheme reports only once the TUI owns the terminal", () => {
		const terminal = new RecordingTerminal();
		const tui: TUI = new TuiMainScreen(terminal);
		tui.setTerminalColorSchemeNotifications(true);
		assert.deepStrictEqual(terminal.writes, []);
		tui.start();
		try {
			assert.strictEqual(terminal.writes.filter((data) => data === ENABLE_COLOR_SCHEME_REPORTS).length, 1);
		} finally {
			tui.stop();
		}
	});

	it("stop() settles unanswered color queries so they cannot take a later query's replies", async () => {
		const terminal = new RecordingTerminal();
		const tui: TUI = new TuiMainScreen(terminal);
		tui.start();
		const stale = tui.queryTerminalColors({ timeoutMs: 200 });
		tui.stop();
		tui.start();
		try {
			const fresh = tui.queryTerminalColors({ timeoutMs: 200 });
			terminal.sendInput("\x1b]11;#000000\x07");
			terminal.sendInput(DA1);
			assert.deepStrictEqual((await fresh).background, { r: 0, g: 0, b: 0 });
			assert.deepStrictEqual(await stale, { foreground: undefined, background: undefined, palette: undefined });
		} finally {
			tui.stop();
		}
	});
});
