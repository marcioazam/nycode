import { type TUI, visibleWidth } from "@nycode/tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ArminComponent } from "../../../../../src/modes/interactive/components/easter-eggs/armin.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";

describe("ArminComponent rain animation", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it("settles all columns and stops its timer instead of running forever", () => {
		vi.useFakeTimers();
		// Select "rain" (index 2 of 7 effects) deterministically while keeping drop offsets deterministic.
		vi.spyOn(Math, "random").mockReturnValue(2 / 7 + 0.001);
		const requestRender = vi.fn();
		const ui = { requestRender } as unknown as TUI;

		const component = new ArminComponent(ui);
		try {
			// Advance plenty of time for rain drops to finish settling at 30 fps.
			vi.advanceTimersByTime(60_000);
			const rendersAfterSettle = requestRender.mock.calls.length;
			expect(rendersAfterSettle).toBeGreaterThan(0);

			// Once settled, the interval must be cleared so no further renders occur.
			vi.advanceTimersByTime(5_000);
			expect(requestRender.mock.calls.length).toBe(rendersAfterSettle);
		} finally {
			component.dispose();
		}
	});
});

describe("ArminComponent width", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	// The TUI cuts and reports a line wider than the terminal (and throws under NYCODE_TUI_STRICT=1).
	it("keeps every line, the closing message included, within a narrow width", () => {
		const component = new ArminComponent({ requestRender: vi.fn() } as unknown as TUI);
		try {
			for (const width of [1, 5, 10, 13]) {
				for (const line of component.render(width))
					expect(visibleWidth(line), `width ${width}`).toBeLessThanOrEqual(width);
			}
		} finally {
			component.dispose();
		}
	});
});
