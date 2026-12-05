import type { Component, Focusable } from "../../../../src/tui/component.ts";
import type { TUI } from "../../../../src/tui/tui.ts";
import type { VirtualTerminal } from "../../../virtual-terminal.ts";

export class StaticOverlay implements Component {
	private lines: string[];

	constructor(lines: string[]) {
		this.lines = lines;
	}

	render(): string[] {
		return this.lines;
	}

	invalidate(): void {}
}

export class EmptyContent implements Component {
	render(): string[] {
		return [];
	}
	invalidate(): void {}
}

export class FocusableOverlay implements Component, Focusable {
	focused = false;
	inputs: string[] = [];
	private lines: string[];

	constructor(lines: string[]) {
		this.lines = lines;
	}

	handleInput(data: string): void {
		this.inputs.push(data);
	}

	render(): string[] {
		return this.lines;
	}

	invalidate(): void {}
}

export async function renderAndFlush(tui: TUI, terminal: VirtualTerminal): Promise<void> {
	tui.requestRender(true);
	await new Promise<void>((resolve) => process.nextTick(resolve));
	await terminal.waitForRender();
}
