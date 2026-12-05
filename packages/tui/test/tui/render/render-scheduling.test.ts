import assert from "node:assert";
import { describe, it } from "node:test";
import type { TUI } from "../../../src/tui/tui.ts";
import { TuiMainScreen } from "../../../src/tui/tui-main-screen.ts";
import { VirtualTerminal } from "../../virtual-terminal.ts";
import { BoundedWriteTerminal, InputComponent } from "./render-test-support.ts";

describe("TUI render scheduling", () => {
	it("renders keyboard input without waiting for a throttled frame", async () => {
		const terminal = new VirtualTerminal(40, 10);
		const tui: TUI = new TuiMainScreen(terminal);
		const component = new InputComponent();
		component.lines = ["initial"];
		tui.addChild(component);
		tui.setFocus(component);
		tui.start();
		tui.renderNow();
		const renderCountBeforeInput = component.renderCount;

		// Queue a normal throttled render first. Keyboard input should preempt it.
		component.lines = ["pending"];
		tui.requestRender();
		terminal.sendInput("first");
		terminal.sendInput("second");
		terminal.sendInput("typed");
		await new Promise<void>((resolve) => process.nextTick(resolve));

		assert.strictEqual(component.renderCount, renderCountBeforeInput + 1);
		assert.deepStrictEqual(component.lines, ["typed"]);
		tui.stop();
	});

	it("renders after restart when requestRender was called while stopped", async () => {
		const terminal = new BoundedWriteTerminal();
		const tui = new TuiMainScreen(terminal);
		const component = new InputComponent();
		component.lines = ["initial frame"];
		tui.addChild(component);

		tui.start();
		await new Promise((resolve) => setTimeout(resolve, 40));
		assert.ok(terminal.writes.join("").includes("initial frame"), "initial frame should render");
		const rendersAfterStart = component.renderCount;

		tui.stop();
		component.lines = ["restarted frame"];
		tui.requestRender();
		await new Promise((resolve) => setTimeout(resolve, 25));

		terminal.writes.length = 0;
		tui.start();
		await new Promise((resolve) => setTimeout(resolve, 40));

		assert.ok(component.renderCount > rendersAfterStart, "restart should render the component tree");
		assert.ok(
			terminal.writes.join("").includes("restarted frame"),
			`expected restarted frame to be written after start(), got: ${JSON.stringify(terminal.writes)}`,
		);
		tui.stop();
	});

	it("renders after restart when requestRender(true) was called while stopped", async () => {
		const terminal = new BoundedWriteTerminal();
		const tui = new TuiMainScreen(terminal);
		const component = new InputComponent();
		component.lines = ["before stop"];
		tui.addChild(component);

		tui.start();
		await new Promise((resolve) => setTimeout(resolve, 40));
		assert.ok(terminal.writes.join("").includes("before stop"));

		tui.stop();
		tui.requestRender(true);
		await new Promise((resolve) => setTimeout(resolve, 25));

		terminal.writes.length = 0;
		tui.start();
		await new Promise((resolve) => setTimeout(resolve, 40));

		assert.ok(
			terminal.writes.join("").includes("before stop"),
			`expected frame after restart following stopped forced render, got: ${JSON.stringify(terminal.writes)}`,
		);
		tui.stop();
	});
});
