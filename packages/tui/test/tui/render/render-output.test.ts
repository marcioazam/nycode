import assert from "node:assert";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CURSOR_MARKER } from "../../../src/tui/component.ts";
import type { TUI } from "../../../src/tui/tui.ts";
import { TuiMainScreen } from "../../../src/tui/tui-main-screen.ts";
import { VirtualTerminal } from "../../virtual-terminal.ts";
import {
	BoundedWriteTerminal,
	MAX_RENDER_WRITE_CHARS,
	overrideEnv,
	TestComponent,
	withEnv,
} from "./render-test-support.ts";

describe("TUI debug logging", () => {
	it("writes redraw logs to the provided directory", async () => {
		const logDir = mkdtempSync(join(tmpdir(), "nycode-tui-log-"));
		try {
			await withEnv({ NYCODE_TUI_DEBUG_REDRAW: "1" }, async () => {
				const terminal = new VirtualTerminal(40, 10);
				const tui: TUI = new TuiMainScreen(terminal, undefined, logDir);
				const component = new TestComponent();
				tui.addChild(component);
				component.lines = ["test"];
				tui.start();
				await terminal.waitForRender();

				assert.match(readFileSync(join(logDir, "nycode-tui-debug.log"), "utf-8"), /fullRender: first render/);
				tui.stop();
			});
		} finally {
			rmSync(logDir, { recursive: true, force: true });
		}
	});

	// Render dumps hold transcript text: they go to the configured directory, never a fixed shared one.
	it("writes render dumps to the provided directory", async () => {
		const logDir = mkdtempSync(join(tmpdir(), "nycode-tui-log-"));
		try {
			await withEnv({ NYCODE_TUI_DEBUG: "1" }, async () => {
				const terminal = new VirtualTerminal(40, 10);
				const tui: TUI = new TuiMainScreen(terminal, undefined, logDir);
				const component = new TestComponent();
				tui.addChild(component);
				component.lines = ["one"];
				tui.start();
				await terminal.waitForRender();
				component.lines = ["one", "two"];
				tui.renderNow();
				tui.stop();

				assert.ok(readdirSync(logDir).some((name) => /^render-.*\.log$/.test(name)));
			});
		} finally {
			rmSync(logDir, { recursive: true, force: true });
		}
	});
});

describe("TUI bounded render output", () => {
	it("does not write duplicate cursor markers to the terminal", () => {
		const terminal = new BoundedWriteTerminal();
		const tui = new TuiMainScreen(terminal);
		const component = new TestComponent();
		// Regression for #9257: terminals may render the payload of a leaked APC marker.
		component.lines = [`\x1b[31m界🙂\x1b[0m${CURSOR_MARKER} world${CURSOR_MARKER}`];
		tui.addChild(component);

		tui.renderNow();

		const output = terminal.writes.join("");
		assert.ok(output.includes("\x1b[31m界🙂\x1b[0m world"), "visible styled text should be preserved");
		assert.ok(!output.includes(CURSOR_MARKER), "internal cursor markers must not reach the terminal");
		assert.ok(output.includes("\x1b[5G"), "the first marker should keep the cursor at visible column 4");
	});

	it("does not write cursor markers from other visible or scrollback lines", () => {
		const terminal = new BoundedWriteTerminal();
		terminal.rows = 2;
		const tui = new TuiMainScreen(terminal);
		const component = new TestComponent();
		// Regression for #9257: cursor extraction must not leave markers on other rendered lines.
		component.lines = [`offscreen${CURSOR_MARKER}`, `a${CURSOR_MARKER}`, `visible-b${CURSOR_MARKER}`];
		tui.addChild(component);

		tui.renderNow();

		const output = terminal.writes.join("");
		assert.ok(output.includes("offscreen"), "full renders should preserve scrollback content");
		assert.ok(output.includes("a"), "full renders should preserve other visible lines");
		assert.ok(!output.includes(CURSOR_MARKER), "internal cursor markers must not reach the terminal");
		assert.ok(output.includes("\x1b[10G"), "the bottom visible marker should determine the cursor column");
	});

	it("splits a large full render without changing its output", () => {
		const terminal = new BoundedWriteTerminal();
		const tui = new TuiMainScreen(terminal);
		const component = new TestComponent();
		const kittyLine = `\x1b_Ga=T,f=100;${"A".repeat(1_200_000)}\x1b\\`;
		component.lines = [kittyLine, kittyLine];
		tui.addChild(component);

		tui.renderNow();

		assert.ok(terminal.writes.length > 2, "large output should be split across terminal writes");
		assert.ok(
			terminal.writes.every((write) => write.length <= MAX_RENDER_WRITE_CHARS),
			"each terminal write should stay below the configured limit",
		);
		assert.strictEqual(
			terminal.writes.join(""),
			`\x1b[?2026h${kittyLine}\r\n${kittyLine}\x1b[?2026l`,
			"chunking must preserve the synchronized render output",
		);
	});

	it("splits large differential updates without a full redraw", () => {
		const terminal = new BoundedWriteTerminal();
		const tui = new TuiMainScreen(terminal);
		const component = new TestComponent();
		tui.addChild(component);
		component.lines = ["before"];
		tui.renderNow();
		terminal.writes.length = 0;

		const kittyLine = `\x1b_Ga=T,f=100;${"A".repeat(1_200_000)}\x1b\\`;
		component.lines = ["before", kittyLine, kittyLine];
		tui.renderNow();

		assert.ok(terminal.writes.length > 2, "large output should be split across terminal writes");
		assert.ok(terminal.writes.every((write) => write.length <= MAX_RENDER_WRITE_CHARS));
		const output = terminal.writes.join("");
		assert.ok(output.startsWith("\x1b[?2026h"));
		assert.ok(output.endsWith("\x1b[?2026l"));
		assert.ok(!output.includes("\x1b[2J"), "the update should stay on the differential render path");
	});
});

describe("TUI OSC 133 markers", () => {
	it("does not write OSC 133 prompt markers to the terminal", () => {
		// Terminals read 133;A as a new shell prompt and drop the OSC 7501 program status.
		const terminal = new BoundedWriteTerminal();
		const tui = new TuiMainScreen(terminal);
		const component = new TestComponent();
		tui.addChild(component);
		component.lines = ["\x1b]133;A\x07prompt", "\x1b]133;B\x07\x1b]133;C\x07output"];
		tui.renderNow();
		component.lines = [...component.lines, "\x1b]133;A\x1b\\reply", "\x1b]133;B\x1b\\\x1b]133;C\x1b\\done"];
		tui.renderNow();

		const output = terminal.writes.join("");
		assert.ok(!output.includes("\x1b]133;"), "regular mode must not emit OSC 133 markers");
		for (const text of ["prompt", "output", "reply", "done"]) assert.ok(output.includes(text));
	});
});

describe("TUI line wider than the terminal", () => {
	// Kimi Code audit finding 10: one buggy component must not end the interactive session.
	it("cuts the line to fit, logs once and reports once outside strict mode", async () => {
		const logDir = mkdtempSync(join(tmpdir(), "nycode-tui-overflow-"));
		const restoreStrict = overrideEnv(["NYCODE_TUI_STRICT"], "0");
		try {
			const terminal = new VirtualTerminal(40, 10);
			const tui = new TuiMainScreen(terminal, undefined, logDir);
			const reported: string[] = [];
			tui.onRenderOverflow = (logPath) => reported.push(logPath);
			const component = new TestComponent();
			tui.addChild(component);
			component.lines = ["ok"];
			tui.start();
			await terminal.waitForRender();

			component.lines = ["ok", "x".repeat(60)];
			tui.renderNow();
			component.lines = ["ok", "y".repeat(70)];
			tui.renderNow();
			await Promise.resolve();

			const viewport = await terminal.flushAndGetViewport();
			assert.ok(viewport[1]?.startsWith("y"), "the second overflowing line is drawn");
			assert.ok(viewport[2]?.trim() === "", "the cut line does not wrap onto the next row");
			const logPath = join(logDir, "nycode-tui-crash.log");
			assert.deepStrictEqual(reported, [logPath]);
			const log = readFileSync(logPath, "utf-8");
			assert.match(log, /Terminal width: 40/);
			assert.ok(log.includes("x".repeat(60)), "the dump is the first overflow's frame");
			tui.stop();
		} finally {
			restoreStrict();
			rmSync(logDir, { recursive: true, force: true });
		}
	});

	it("cuts an overflowing line in a full render too", async () => {
		const logDir = mkdtempSync(join(tmpdir(), "nycode-tui-overflow-"));
		const restoreStrict = overrideEnv(["NYCODE_TUI_STRICT"], "0");
		try {
			const terminal = new VirtualTerminal(40, 10);
			const tui = new TuiMainScreen(terminal, undefined, logDir);
			const reported: string[] = [];
			tui.onRenderOverflow = (logPath) => reported.push(logPath);
			const component = new TestComponent();
			tui.addChild(component);
			// The first frame takes the full render path.
			component.lines = ["ok", "x".repeat(60)];
			tui.start();
			await terminal.waitForRender();
			await Promise.resolve();

			const viewport = await terminal.flushAndGetViewport();
			assert.strictEqual(viewport[1], `${"x".repeat(37)}...`);
			assert.strictEqual(viewport[2]?.trim(), "", "the cut line does not wrap onto the next row");
			assert.deepStrictEqual(reported, [join(logDir, "nycode-tui-crash.log")]);
			tui.stop();
		} finally {
			restoreStrict();
			rmSync(logDir, { recursive: true, force: true });
		}
	});
});

describe("TUI crash dump without configured log directory", () => {
	it("writes the crash dump to a private directory under the OS temp directory", async () => {
		// The TUI falls back to a fresh private directory under os.tmpdir() when no log directory is
		// configured, so the dump (transcript text) is neither readable by other users nor a fixed
		// path another user can plant a symlink at. Isolate the test by pointing the temp directory
		// at a fresh directory. os.tmpdir() reads TMPDIR on POSIX and TEMP/TMP on Windows.
		const crashDir = mkdtempSync(join(tmpdir(), "nycode-tui-crash-"));
		const restoreTmpdirEnv = overrideEnv(["TMPDIR", "TEMP", "TMP"], crashDir);
		const restoreStrict = overrideEnv(["NYCODE_TUI_STRICT"], "1");
		try {
			const terminal = new VirtualTerminal(40, 10);
			const tui: TUI = new TuiMainScreen(terminal);
			const component = new TestComponent();
			tui.addChild(component);
			component.lines = ["ok"];
			tui.start();
			await terminal.waitForRender();

			// Width overflow is detected in the differential render path
			component.lines = ["ok", "x".repeat(60)];
			let message = "";
			assert.throws(
				() => tui.renderNow(),
				(error: unknown) => {
					assert.ok(error instanceof Error);
					message = error.message;
					return true;
				},
			);
			const [privateDir, ...others] = readdirSync(crashDir);
			assert.deepStrictEqual(others, []);
			assert.match(privateDir ?? "", /^nycode-tui-/);
			const privatePath = join(crashDir, privateDir ?? "");
			const crashLogPath = join(privatePath, "nycode-tui-crash.log");
			assert.ok(message.includes(crashLogPath), `error message should reference ${crashLogPath}`);
			if (process.platform !== "win32") {
				assert.strictEqual(statSync(privatePath).mode & 0o777, 0o700);
				assert.strictEqual(statSync(crashLogPath).mode & 0o777, 0o600);
			}
			assert.match(readFileSync(crashLogPath, "utf-8"), /Terminal width: 40/);
		} finally {
			restoreStrict();
			restoreTmpdirEnv();
			rmSync(crashDir, { recursive: true, force: true });
		}
	});

	// #10585: a full or unwritable temp dir must not replace the width error.
	it("reports the width error when the crash dump cannot be written", async () => {
		const crashDir = mkdtempSync(join(tmpdir(), "nycode-tui-crash-"));
		const restoreStrict = overrideEnv(["NYCODE_TUI_STRICT"], "1");
		// A regular file where the log directory should be makes the dump fail to write.
		const logDirectory = join(crashDir, "not-a-directory");
		writeFileSync(logDirectory, "");
		try {
			const terminal = new VirtualTerminal(40, 10);
			let terminalStops = 0;
			const stopTerminal = terminal.stop.bind(terminal);
			terminal.stop = () => {
				terminalStops++;
				stopTerminal();
			};
			const tui: TUI = new TuiMainScreen(terminal, false, logDirectory);
			const component = new TestComponent();
			tui.addChild(component);
			component.lines = ["ok"];
			tui.start();
			await terminal.waitForRender();

			component.lines = ["ok", "x".repeat(60)];
			assert.throws(
				() => tui.renderNow(),
				(error: unknown) => {
					assert.ok(error instanceof Error);
					assert.match(error.message, /exceeds terminal width/);
					assert.match(error.message, /Could not write debug log to /);
					return true;
				},
			);
			// The terminal leaves raw mode before the error propagates.
			assert.equal(terminalStops, 1);
		} finally {
			restoreStrict();
			rmSync(crashDir, { recursive: true, force: true });
		}
	});
});
