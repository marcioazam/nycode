import { type TUI, TuiAltScreen } from "@nycode/tui";

/**
 * Plays the 3D Armin (see easter-egg-3d.ts), which loads on first use. Only fullscreen mode can show it, because it
 * dissolves the rendered screen; the screen is captured before loading. Anywhere else, and when loading or starting
 * the overlay fails, `playInline` plays the inline Armin instead. Nothing plays while another overlay is open.
 */
export function playArmin3d(tui: TUI, playInline: () => void): void {
	if (!(tui instanceof TuiAltScreen)) {
		playInline();
		return;
	}
	if (tui.hasOverlay()) return;
	const screen = tui.getScreenLines();
	import("./easter-egg-3d.ts").then((module) => module.playArmin3dOverlay(tui, screen)).catch(() => playInline());
}
