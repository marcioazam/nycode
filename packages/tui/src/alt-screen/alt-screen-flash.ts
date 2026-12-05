import {
	replaceControlCharacters,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
} from "../ansi-text/ansi-text.ts";
import type { Component } from "../tui/component.ts";
import { compositeTuiLine } from "../tui/overlay/overlay-compositing.ts";

const DEFAULT_DURATION_MS = 1000;
/** Error flashes stay long enough to read a host error message. */
export const ERROR_FLASH_DURATION_MS = 5000;

export function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

interface FlashEntry {
	id: number;
	message: string;
	timer: NodeJS.Timeout;
}

/** Transient messages composited by the alternate-screen renderer. */
export class AltScreenFlashContainer implements Component {
	private readonly entries: FlashEntry[] = [];
	private nextId = 0;
	private readonly requestRender: () => void;

	constructor(requestRender: () => void) {
		this.requestRender = requestRender;
	}

	flash(message: string, durationMs = DEFAULT_DURATION_MS): void {
		const id = this.nextId++;
		const timer = setTimeout(
			() => {
				const index = this.entries.findIndex((entry) => entry.id === id);
				if (index === -1) return;
				this.entries.splice(index, 1);
				this.requestRender();
			},
			Math.max(0, durationMs),
		);
		timer.unref();
		// Messages can carry host text (clipboard errors), so no terminal sequence or control character passes.
		this.entries.push({ id, message: replaceControlCharacters(stripTerminalSequences(message)), timer });
		this.requestRender();
	}

	dispose(): void {
		for (const entry of this.entries) clearTimeout(entry.timer);
		this.entries.length = 0;
	}

	invalidate(): void {}

	render(width: number): string[] {
		return this.entries.map((entry) => {
			const message = truncateToWidth(` ${entry.message} `, width, "");
			return `\x1b[7m${message}\x1b[27m`;
		});
	}

	/** Draws the newest messages right-aligned over the top rows of a composed screen. */
	composite(screen: string[], width: number, height: number): string[] {
		const flashLines = this.render(width).slice(-height);
		if (flashLines.length === 0) return screen;
		const result = [...screen];
		while (result.length < height) result.push("");
		flashLines.forEach((line, row) => {
			const flashWidth = visibleWidth(line);
			if (flashWidth === 0) return;
			result[row] = compositeTuiLine(result[row] ?? "", line, width - flashWidth, flashWidth, width);
		});
		return result;
	}
}
