// InteractiveMode stand-ins and theme setup shared by the InteractiveMode status tests of this directory.

import type { Component, Focusable } from "../../../../../../../tui/src/tui/component.ts";
import type { Container } from "../../../../../../../tui/src/tui/container.ts";
import type { TUI } from "../../../../../../../tui/src/tui/tui.ts";
import type { VirtualTerminal } from "../../../../../../../tui/test/virtual-terminal.ts";
import type { SourceInfo } from "../../../../../../src/core/resources/source-info.ts";

export function renderLastLine(container: Container, width = 120): string {
	const last = container.children[container.children.length - 1];
	if (!last) return "";
	return last.render(width).join("\n");
}

export function renderAll(container: Container, width = 120): string {
	return container.children.flatMap((child) => child.render(width)).join("\n");
}

export class TestFocusableComponent implements Component, Focusable {
	focused = false;
	inputs: string[] = [];
	private readonly label: string;
	private text = "";

	constructor(label: string) {
		this.label = label;
	}

	handleInput(data: string): void {
		this.inputs.push(data);
	}

	getText(): string {
		return this.text;
	}

	setText(text: string): void {
		this.text = text;
	}

	render(): string[] {
		return [this.label];
	}

	invalidate(): void {}
}

export async function flushTui(tui: TUI, terminal: VirtualTerminal): Promise<void> {
	tui.requestRender(true);
	await Promise.resolve();
	await terminal.waitForRender();
}

export function normalizeRenderedOutput(container: Container, width = 220): string {
	return renderAll(container, width)
		.replace(/\u001b\[[0-9;]*m/g, "")
		.replace(/\\/g, "/")
		.split("\n")
		.map((line) => line.replace(/\s+$/g, ""))
		.join("\n")
		.trim();
}

export type ExtensionFixture = {
	path: string;
	sourceInfo?: SourceInfo;
};
