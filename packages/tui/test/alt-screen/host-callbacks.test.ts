import assert from "node:assert";
import { describe, it } from "node:test";
import { TuiAltScreen } from "../../src/alt-screen/tui-alt-screen.ts";
import { Text } from "../../src/components/text.ts";
import { VirtualTerminal } from "../virtual-terminal.ts";

class RecordingTerminal extends VirtualTerminal {
	output = "";

	override write(data: string): void {
		this.output += data;
		super.write(data);
	}
}

function nextTurn(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

function osc8(text: string, url: string): string {
	return `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
}

async function withPlatform(platform: NodeJS.Platform, run: () => Promise<void>): Promise<void> {
	const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
	const termProgram = process.env.TERM_PROGRAM;
	assert.ok(descriptor);
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
	delete process.env.TERM_PROGRAM;
	try {
		await run();
	} finally {
		Object.defineProperty(process, "platform", descriptor);
		if (termProgram !== undefined) process.env.TERM_PROGRAM = termProgram;
	}
}

// Host callbacks (clipboard, URL opener, paste) are external code: their failures and their text must not
// crash the process or reach the terminal raw.
describe("TuiAltScreen host callbacks", () => {
	it("flashes a failure instead of leaking a rejection when the host copySelection rejects", async () => {
		const rejections: unknown[] = [];
		const onRejection = (reason: unknown): void => {
			rejections.push(reason);
		};
		process.on("unhandledRejection", onRejection);
		const terminal = new RecordingTerminal(40, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copySelection: async () => {
				throw new Error("clipboard gone");
			},
		});
		tui.addChild(new Text("alpha\nbeta", 0, 0));
		try {
			tui.start();
			await terminal.waitForRender();
			terminal.sendInput("\x1b[<0;1;1M");
			terminal.sendInput("\x1b[<32;4;2M");
			terminal.sendInput("\x1b[<0;4;2m");
			await nextTurn();
			await nextTurn();
			await terminal.waitForRender();
			assert.deepStrictEqual(rejections, []);
			assert.ok(terminal.getViewport().some((line) => line.includes("Copy failed: clipboard gone")));
			assert.strictEqual(await tui.copyActiveSelectionToClipboard(), false);
		} finally {
			tui.stop();
			process.off("unhandledRejection", onRejection);
		}
	});

	it("strips terminal sequences and control characters from flash messages", async () => {
		const terminal = new RecordingTerminal(40, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copySelection: async () => "bad\x1b]0;pwned\x07 news\x07here",
		});
		tui.addChild(new Text("alpha\nbeta", 0, 0));
		try {
			tui.start();
			await terminal.waitForRender();
			terminal.output = "";
			terminal.sendInput("\x1b[<0;1;1M");
			terminal.sendInput("\x1b[<32;4;2M");
			terminal.sendInput("\x1b[<0;4;2m");
			await nextTurn();
			await terminal.waitForRender();
			assert.ok(!terminal.output.includes("\x1b]0;pwned"), "an OSC from the host must not reach the terminal");
			assert.ok(!terminal.output.includes("\x07here"), "a bare BEL from the host must not reach the terminal");
			assert.ok(terminal.getViewport().some((line) => line.includes("bad news here")));
		} finally {
			tui.stop();
		}
	});

	it("opens only safe OSC 8 targets from the transcript", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const opened: string[] = [];
		const tui = new TuiAltScreen(terminal, undefined, undefined, { openUrl: (url) => opened.push(url) });
		tui.addChild(new Text(`${osc8("bad", "javascript:alert(1)")}\n${osc8("good", "https://example.com")}`, 0, 0));
		try {
			tui.start();
			await terminal.waitForRender();
			terminal.sendInput("\x1b[<0;2;1M");
			terminal.sendInput("\x1b[<0;2;1m");
			terminal.sendInput("\x1b[<0;2;2M");
			terminal.sendInput("\x1b[<0;2;2m");
			await terminal.waitForRender();
			assert.deepStrictEqual(opened, ["https://example.com"]);
		} finally {
			tui.stop();
		}
	});

	it("flashes the error when the host URL opener throws", async () => {
		const terminal = new RecordingTerminal(40, 3);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			openUrl: () => {
				throw new Error("no browser");
			},
		});
		tui.addChild(new Text(osc8("link", "https://example.com"), 0, 0));
		try {
			tui.start();
			await terminal.waitForRender();
			terminal.sendInput("\x1b[<0;2;1M");
			terminal.sendInput("\x1b[<0;2;1m");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("Open link failed: no browser")));
		} finally {
			tui.stop();
		}
	});

	it("flashes the error when the host right-click paste throws", async () => {
		await withPlatform("win32", async () => {
			const terminal = new RecordingTerminal(40, 3);
			const tui = new TuiAltScreen(terminal, undefined, undefined, {
				onRightClickPaste: () => {
					throw new Error("no clipboard");
				},
			});
			try {
				tui.start();
				await terminal.waitForRender();
				terminal.sendInput("\x1b[<2;1;1M");
				await terminal.waitForRender();
				assert.ok(terminal.getViewport().some((line) => line.includes("Paste failed: no clipboard")));
			} finally {
				tui.stop();
			}
		});
	});
});
