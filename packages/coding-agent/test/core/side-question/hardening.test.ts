import { type KeybindingsManager, visibleWidth } from "@nycode/tui";
import { describe, expect, it, vi } from "vitest";
import { BtwOverlay } from "../../../src/core/side-question/overlay.ts";
import { trimContext } from "../../../src/core/side-question/session.ts";
import type { Theme } from "../../../src/modes/interactive/theme/theme.ts";

function fakeTheme(): Theme {
	return {
		fg: (_color: string, text: string) => text,
		bold: (text: string) => text,
		italic: (text: string) => text,
		strikethrough: (text: string) => text,
		underline: (text: string) => text,
		bg: (_color: string, text: string) => text,
	} as unknown as Theme;
}

describe("Side-question hardening (U01-RA-018)", () => {
	it("U01-RA-018: BtwOverlay shows ellipsis only on active streaming entry, aborts prior stream on begin, and truncates long title/error within width", () => {
		const kb: Pick<KeybindingsManager, "matches" | "getKeys"> = {
			matches: () => false,
			getKeys: () => ["ctrl+g"],
		};
		const overlay = new BtwOverlay(
			fakeTheme(),
			kb,
			"Very long overlay title that would overflow a narrow terminal frame",
			{
				ask: vi.fn(),
				close: vi.fn(),
				releaseFocus: vi.fn(),
				widthChanged: vi.fn(),
			},
			vi.fn(),
		);

		// Earlier entry with empty answer must show "(sem resposta)" while the new active entry shows "…"
		overlay.setHistory([{ question: "earlier empty", answer: "" }]);
		const firstController = new AbortController();
		overlay.begin("first live", firstController);

		const lines = overlay.render(40);
		const joined = lines.join("\n");
		expect(joined).toContain("(sem resposta)");
		expect(joined).toContain("…");
		for (const line of lines) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(40);
		}

		// Calling begin() while already streaming must abort the previous controller
		const secondController = new AbortController();
		overlay.begin("second live", secondController);
		expect(firstController.signal.aborted).toBe(true);
		expect(secondController.signal.aborted).toBe(false);

		// Long error text must also be truncated within the frame width
		overlay.end("A".repeat(120));
		for (const line of overlay.render(40)) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(40);
		}
	});

	it("trimContext keeps the latest suffix within budget", () => {
		expect(trimContext(["aaaa", "bbb", "cc"], 5)).toEqual(["bbb", "cc"]);
		expect(trimContext(["aaaa", "bbb", "cc"], 4)).toEqual(["cc"]);
	});
});
