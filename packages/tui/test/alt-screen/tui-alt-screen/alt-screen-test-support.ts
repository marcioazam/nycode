import assert from "node:assert";
import { VirtualTerminal } from "../../virtual-terminal.ts";

export const OSC133_ZONE_START = "\x1b]133;A\x07";

/** The line at `index`, failing the test when it is missing. */
export function lineAt(lines: readonly string[], index: number): string {
	const line = lines[index];
	assert.ok(line !== undefined, `missing line ${index}`);
	return line;
}

export class InputOverlay {
	focused = false;
	inputs: string[] = [];

	handleInput(data: string): void {
		this.inputs.push(data);
	}

	render(): string[] {
		return ["overlay"];
	}

	invalidate(): void {}
}

export class RecordingTerminal extends VirtualTerminal {
	readonly events: Array<{ type: "write"; data: string } | { type: "start" } | { type: "stop" }> = [];

	override start(onInput: (data: string) => void, onResize: () => void): void {
		this.events.push({ type: "start" });
		super.start(onInput, onResize);
	}

	override write(data: string): void {
		this.events.push({ type: "write", data });
		super.write(data);
	}

	override stop(): void {
		this.events.push({ type: "stop" });
		super.stop();
	}
}
