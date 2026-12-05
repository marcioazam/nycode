/**
 * Test that BashExecutionComponent's collapsed output respects the render-time width,
 * not a stale captured width. Regression test for #2569.
 */
import { setKeybindings, type TUI, visibleWidth } from "@nycode/tui";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../../../../../src/core/keybindings/keybindings.ts";
import { BashExecutionComponent } from "../../../../../src/modes/interactive/components/tool-output/bash-execution.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";

/** Minimal TUI stub that only exposes terminal.columns */
function createTuiStub(columns: number): { columns: number; stub: TUI } {
	const state = { columns };
	const stub = {
		terminal: {
			get columns() {
				return state.columns;
			},
			get rows() {
				return 24;
			},
		},
		// Loader calls ui.addInterval / ui.removeInterval
		addInterval: (_cb: () => void, _ms: number) => ({ dispose: () => {} }),
		removeInterval: () => {},
		requestRender: () => {},
	};
	// Only the members BashExecutionComponent and its Loader read; the rest of the TUI is not needed.
	return { columns: state.columns, stub: stub as unknown as TUI };
}

describe("BashExecutionComponent width handling (#2569)", () => {
	beforeAll(() => {
		initTheme(undefined, false);
	});

	it("collapsed preview lines respect render-time width, not construction-time width", () => {
		const wideWidth = 200;
		const narrowWidth = 80;

		const { stub } = createTuiStub(wideWidth);
		const component = new BashExecutionComponent("pwd", stub);

		// Add output with long lines that will wrap differently at different widths
		const longLine = "x".repeat(150);
		component.appendOutput(`${longLine}\n${longLine}\n`);

		// Complete the command so it enters collapsed mode
		component.setComplete(0, false);

		// Render at the narrow width (simulating a resize or split pane)
		const lines = component.render(narrowWidth);

		// Every rendered line must fit within the narrow width
		for (const [i, line] of lines.entries()) {
			const w = visibleWidth(line);
			expect(w, `Line ${i} visibleWidth=${w} > ${narrowWidth}`).toBeLessThanOrEqual(narrowWidth);
		}
	});

	it("re-computes lines when width changes between renders", () => {
		const { stub } = createTuiStub(200);
		const component = new BashExecutionComponent("echo hello", stub);

		const longLine = "abcdefghij".repeat(20); // 200 chars
		component.appendOutput(`${longLine}\n`);
		component.setComplete(0, false);

		// First render at width 200
		const lines200 = component.render(200);
		for (const line of lines200) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(200);
		}

		// Second render at width 60 (split pane scenario)
		const lines60 = component.render(60);
		for (const [i, line] of lines60.entries()) {
			const w = visibleWidth(line);
			expect(w, `Line ${i} visibleWidth=${w} > 60`).toBeLessThanOrEqual(60);
		}
	});
});

describe("BashExecutionComponent output sanitization", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	// Output returned by an extension or restored from a session does not pass through the bash executor's sanitizer.
	it("drops escape sequences and control characters from appended output", () => {
		const component = new BashExecutionComponent("cmd", createTuiStub(80).stub);
		component.appendOutput("a\x07b\x1b]52;c;ZXZpbA==\x07c\x1b[2Jd\x08e\n");
		component.setComplete(0, false);
		expect(component.getOutput()).toBe("abcde\n");
		const output = component.render(80).join("\n");
		expect(output).not.toContain("\x1b]52");
		expect(output).not.toContain("\x07");
		expect(output).not.toContain("\x08");
	});
});

// Regression test for https://github.com/earendil-works/pi/issues/12517
describe("BashExecutionComponent cancel hint", () => {
	beforeAll(() => {
		initTheme(undefined, false);
	});

	afterEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	function runningHint(): string | undefined {
		const component = new BashExecutionComponent("sleep 30", createTuiStub(120).stub);
		return component.render(120).find((line) => line.includes("Running..."));
	}

	it("names the interrupt key, which is the key that cancels the command", () => {
		setKeybindings(new KeybindingsManager());

		expect(runningHint()).toContain("Running... (escape to cancel)");
	});

	it("follows a remapped interrupt key", () => {
		setKeybindings(new KeybindingsManager({ "app.interrupt": "ctrl+g" }));

		expect(runningHint()).toContain("Running... (ctrl+g to cancel)");
	});
});
