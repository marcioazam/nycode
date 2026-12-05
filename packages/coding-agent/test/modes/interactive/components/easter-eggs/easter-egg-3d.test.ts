import type { Component, TUI } from "@nycode/tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	type EasterEgg3dAnimation,
	playArmin3dOverlay,
} from "../../../../../src/modes/interactive/components/easter-eggs/easter-egg-3d.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";

/** The members playArmin3dOverlay and the animation use; the rest of the TUI is not needed. */
function stubTui(queryTerminalColors: () => Promise<object>): { tui: TUI; shown: Component[] } {
	const shown: Component[] = [];
	const tui = {
		queryTerminalColors,
		hasOverlay: () => false,
		showOverlay: (component: Component) => {
			shown.push(component);
			return { hide: vi.fn() };
		},
		requestRender: vi.fn(),
		terminal: { rows: 24 },
	} as unknown as TUI;
	return { tui, shown };
}

describe("playArmin3dOverlay", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	// A failure before the overlay shows must not leave the animation marked as playing for the rest of the session.
	it("plays again after a start that failed", async () => {
		vi.useFakeTimers();
		const failing = stubTui(async () => {
			throw new Error("terminal gone");
		});
		await expect(playArmin3dOverlay(failing.tui, [])).rejects.toThrow("terminal gone");

		const working = stubTui(async () => ({}));
		await playArmin3dOverlay(working.tui, []);
		expect(working.shown).toHaveLength(1);
		const animation = working.shown[0] as EasterEgg3dAnimation;
		// A second close skips the exit animation and stops the frame timer.
		animation.close();
		animation.close();
	});
});
