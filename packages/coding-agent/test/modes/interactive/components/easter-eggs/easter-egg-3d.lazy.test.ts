import { type TUI, TuiAltScreen } from "@nycode/tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { playArmin3d } from "../../../../../src/modes/interactive/components/easter-eggs/easter-egg-3d.lazy.ts";

const { playArmin3dOverlay } = vi.hoisted(() => ({ playArmin3dOverlay: vi.fn(async () => {}) }));

vi.mock("../../../../../src/modes/interactive/components/easter-eggs/easter-egg-3d.ts", () => ({ playArmin3dOverlay }));

/** A fullscreen TUI with no overlay open: the members playArmin3d reads. */
function fullscreenTui(): TUI {
	const tui = Object.create(TuiAltScreen.prototype) as TuiAltScreen;
	return Object.assign(tui, { hasOverlay: () => false, getScreenLines: () => ["screen"] });
}

describe("playArmin3d", () => {
	afterEach(() => {
		playArmin3dOverlay.mockReset();
		playArmin3dOverlay.mockImplementation(async () => {});
	});

	it("plays the inline Armin at once when the terminal is not in fullscreen mode", () => {
		const playInline = vi.fn();
		playArmin3d({} as TUI, playInline);
		expect(playInline).toHaveBeenCalledOnce();
		expect(playArmin3dOverlay).not.toHaveBeenCalled();
	});

	it("shows the 3D overlay with the screen captured before loading", async () => {
		const playInline = vi.fn();
		playArmin3d(fullscreenTui(), playInline);
		await vi.waitFor(() => expect(playArmin3dOverlay).toHaveBeenCalledWith(expect.anything(), ["screen"]));
		expect(playInline).not.toHaveBeenCalled();
	});

	// A failure to start the overlay is not swallowed: the user still gets Armin, inline.
	it("falls back to the inline Armin when the overlay fails to start", async () => {
		playArmin3dOverlay.mockRejectedValueOnce(new Error("terminal gone"));
		const playInline = vi.fn();
		playArmin3d(fullscreenTui(), playInline);
		await vi.waitFor(() => expect(playInline).toHaveBeenCalledOnce());
	});
});
