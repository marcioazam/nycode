import { readFileSync } from "node:fs";
import { Spacer } from "../../src/components/spacer.ts";
import { Text } from "../../src/components/text.ts";
import { Image } from "../../src/image/image.ts";
import { getCapabilities, getImageDimensions } from "../../src/image/terminal-image.ts";
import { matchesKey } from "../../src/keyboard/key-matching.ts";
import { ProcessTerminal } from "../../src/terminal/terminal.ts";
import type { Component } from "../../src/tui/component.ts";
import type { TUI } from "../../src/tui/tui.ts";
import { TuiMainScreen } from "../../src/tui/tui-main-screen.ts";

const testImagePath = process.argv[2] || "/tmp/test-image.png";

console.log("Terminal capabilities:", getCapabilities());
console.log("Loading image from:", testImagePath);

let imageBuffer: Buffer;
try {
	imageBuffer = readFileSync(testImagePath);
} catch (_e) {
	console.error(`Failed to load image: ${testImagePath}`);
	console.error("Usage: node test/manual/image-test.ts [path-to-image.png]");
	process.exit(1);
}

const base64Data = imageBuffer.toString("base64");
const dims = getImageDimensions(base64Data, "image/png");

console.log("Image dimensions:", dims);
console.log("");

const terminal = new ProcessTerminal();
const tui: TUI = new TuiMainScreen(terminal);

tui.addChild(new Text("Image Rendering Test", 1, 1));
tui.addChild(new Spacer(1));

if (dims) {
	tui.addChild(
		new Image(base64Data, "image/png", { fallbackColor: (s) => `\x1b[33m${s}\x1b[0m` }, { maxWidthCells: 60 }, dims),
	);
} else {
	tui.addChild(new Text("Could not parse image dimensions", 1, 0));
}

tui.addChild(new Spacer(1));
tui.addChild(new Text("Press Ctrl+C to exit", 1, 0));

const exitOnCtrlC: Component = {
	render: () => [],
	invalidate() {},
	handleInput(data: string) {
		// Raw byte 3 or the Kitty keyboard protocol form.
		if (matchesKey(data, "ctrl+c")) {
			tui.stop();
			process.exit(0);
		}
	},
};

tui.setFocus(exitOnCtrlC);
tui.start();
