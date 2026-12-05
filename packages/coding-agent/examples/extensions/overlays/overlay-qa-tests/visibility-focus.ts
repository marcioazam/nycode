// Visibility and focus demos: toggle handle, the passive non-capturing panel and focus cycling.

import type { Theme } from "@nycode/coding-agent";
import type { OverlayHandle, OverlayOptions, TUI } from "@nycode/tui";
import { decodePrintableKey, Input, matchesKey, truncateToWidth } from "@nycode/tui";
import { BaseOverlay } from "./base-overlay.ts";

// Global handle for the toggle demo, set through the onHandle callback (in real code, use a more elegant pattern).
let globalToggleHandle: OverlayHandle | null = null;

/** The overlay-toggle command's onHandle callback publishes the handle here. */
export function setGlobalToggleHandle(handle: OverlayHandle | null): void {
	globalToggleHandle = handle;
}

// Toggle demo - demonstrates OverlayHandle.setHidden() via onHandle callback
export class ToggleDemoComponent extends BaseOverlay {
	private tui: TUI;
	private toggleCount = 0;
	private isToggling = false;
	private done: () => void;

	constructor(tui: TUI, theme: Theme, done: () => void) {
		super(theme);
		this.tui = tui;
		this.done = done;
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			this.done();
		} else if (matchesKey(data, "t") && globalToggleHandle && !this.isToggling) {
			// Demonstrate toggle by hiding for 1 second then showing again
			// (In real usage, a global keybinding would control visibility)
			this.isToggling = true;
			this.toggleCount++;
			globalToggleHandle.setHidden(true);

			// Auto-restore after 1 second to demonstrate the API
			setTimeout(() => {
				if (globalToggleHandle) {
					globalToggleHandle.setHidden(false);
					this.isToggling = false;
					this.tui.requestRender();
				}
			}, 1000);
		}
	}

	render(width: number): string[] {
		const th = this.theme;
		return this.box(
			[
				"",
				th.fg("accent", " Toggle Demo"),
				"",
				" This overlay demonstrates the",
				" onHandle callback API.",
				"",
				` Toggle count: ${th.fg("accent", String(this.toggleCount))}`,
				"",
				th.fg("dim", " Press 't' to hide for 1 second"),
				th.fg("dim", " (demonstrates setHidden API)"),
				"",
				th.fg("dim", " In real usage, a global keybinding"),
				th.fg("dim", " would toggle visibility externally."),
				"",
				th.fg("dim", " Press Esc to close"),
				"",
			],
			width,
			"Toggle Demo",
		);
	}
}

// === Non-capturing passive overlay demo ===

export class PassiveDemoController extends BaseOverlay {
	focused = false;
	private tui: TUI;
	private typed = "";
	private timerComponent: TimerPanel;
	private timerHandle: OverlayHandle | null = null;
	private interval: ReturnType<typeof setInterval> | null = null;
	private inputCount = 0;
	private lastInputDebug = "";
	private done: () => void;

	constructor(tui: TUI, theme: Theme, done: () => void) {
		super(theme);
		this.tui = tui;
		this.done = done;
		this.timerComponent = new TimerPanel(theme);
		this.timerHandle = this.tui.showOverlay(this.timerComponent, {
			nonCapturing: true,
			anchor: "top-right",
			width: 22,
			margin: { top: 1, right: 2 },
		});
		this.interval = setInterval(() => {
			this.timerComponent.tick();
			this.tui.requestRender();
		}, 1000);
	}

	handleInput(data: string): void {
		this.inputCount++;
		this.lastInputDebug = `len=${data.length} c0=${data.charCodeAt(0)}`;
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			this.cleanup();
			this.done();
		} else if (matchesKey(data, "backspace")) {
			this.typed = this.typed.slice(0, -1);
		} else {
			// decodePrintableKey also covers keys sent as Kitty CSI-u or xterm modifyOtherKeys sequences.
			const printable =
				decodePrintableKey(data) ?? (data.length === 1 && data.charCodeAt(0) >= 32 ? data : undefined);
			if (printable !== undefined) this.typed += printable;
		}
	}

	render(width: number): string[] {
		const th = this.theme;
		const display = this.typed.length > 0 ? this.typed : th.fg("dim", "(type here)");
		return this.box(
			[
				"",
				` ${th.fg("dim", `focused=${this.focused} inputs=${this.inputCount}`)}`,
				` ${th.fg("dim", `last: ${this.lastInputDebug || "none"}`)}`,
				"",
				` > ${display}`,
				"",
				th.fg("dim", " Type to prove input goes here."),
				th.fg("dim", " Press Esc to close both."),
				"",
			],
			width,
			"Non-Capturing Demo",
		);
	}

	private cleanup(): void {
		if (this.interval) {
			clearInterval(this.interval);
			this.interval = null;
		}
		this.timerHandle?.hide();
		this.timerHandle = null;
	}

	override dispose(): void {
		this.cleanup();
	}
}

class TimerPanel extends BaseOverlay {
	private seconds = 0;

	tick(): void {
		this.seconds++;
	}

	render(width: number): string[] {
		const th = this.theme;
		const mins = Math.floor(this.seconds / 60);
		const secs = this.seconds % 60;
		const time = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
		return this.box([` ${th.fg("accent", time)}`, th.fg("dim", " nonCapturing: true")], width, "Timer");
	}
}

// === Focus cycling demo ===

type FocusPanelColor = "error" | "success" | "accent";

type FocusPanelConfig = { label: string; color: FocusPanelColor; options: OverlayOptions };

type FocusPanelEntry = { panel: FocusPanel; handle: OverlayHandle };

const FOCUS_PANEL_CONFIGS = [
	{ label: "Alpha", color: "error", options: { row: 2, col: 4, width: 34 } },
	{ label: "Beta", color: "success", options: { row: 5, col: 28, width: 34 } },
	{ label: "Gamma", color: "accent", options: { row: 8, col: 52, width: 34 } },
] satisfies FocusPanelConfig[];

export class FocusDemoController extends BaseOverlay {
	private readonly tui: TUI;
	private entries: FocusPanelEntry[] = [];
	private readonly done: () => void;
	private closed = false;

	constructor(tui: TUI, theme: Theme, done: () => void) {
		super(theme);
		this.tui = tui;
		this.done = done;

		for (const config of FOCUS_PANEL_CONFIGS) {
			const panel = new FocusPanel({ theme, config, controller: this });
			const handle = this.tui.showOverlay(panel, { nonCapturing: true, ...config.options });
			this.entries.push({ panel, handle });
		}

		this.focusFirstOpenPanel();
	}

	focusNext(current: FocusPanel, direction: 1 | -1 = 1): void {
		const openEntries = this.openEntries();
		const currentOpenPosition = openEntries.findIndex((entry) => entry.panel === current);
		if (currentOpenPosition === -1) throw new Error(`Panel ${current.label} is not open`);
		const nextOpenPosition = (currentOpenPosition + direction + openEntries.length) % openEntries.length;
		this.focusEntryAt(openEntries, nextOpenPosition);
	}

	dismiss(panel: FocusPanel): void {
		const openEntries = this.openEntries();
		const currentOpenPosition = openEntries.findIndex((candidate) => candidate.panel === panel);
		if (currentOpenPosition === -1) return;
		const entry = openEntries[currentOpenPosition];
		if (!entry) throw new Error(`Invalid focus panel index ${currentOpenPosition}`);
		const remainingEntries = openEntries.filter((candidate) => candidate.panel !== panel);

		entry.panel.closed = true;
		entry.handle.hide();
		if (remainingEntries.length === 0) {
			this.close();
			return;
		}

		this.focusEntryAt(remainingEntries, currentOpenPosition % remainingEntries.length);
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.hidePanels();
		this.done();
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			this.close();
		} else if (matchesKey(data, "tab")) {
			this.focusFirstOpenPanel();
		}
	}

	render(width: number): string[] {
		const th = this.theme;
		const focused = this.entries.find((entry) => entry.handle.isFocused())?.panel.label ?? "Controller";
		return this.box(
			[
				"",
				` Current focus: ${th.fg("accent", focused)}`,
				"",
				" Three overlapping panels above are",
				` ${th.fg("accent", "nonCapturing")} overlays controlled with`,
				" raw OverlayHandle.focus()/hide().",
				"",
				" Type in the focused panel's input.",
				" Focused panel renders on top.",
				"",
				th.fg("dim", " Tab/Shift+Tab = cycle panels"),
				th.fg("dim", " Esc/Ctrl+D = dismiss panel"),
				th.fg("dim", " Ctrl+C = close all"),
				"",
			],
			width,
			"Focus + Input Demo",
		);
	}

	override dispose(): void {
		if (this.closed) return;
		this.closed = true;
		this.hidePanels();
	}

	private focusFirstOpenPanel(): void {
		const firstOpen = this.openEntries()[0];
		if (firstOpen) {
			firstOpen.handle.focus();
			this.tui.requestRender();
		}
	}

	private focusEntryAt(entries: FocusPanelEntry[], index: number): void {
		const entry = entries[index];
		if (!entry) throw new Error(`Invalid focus panel index ${index}`);
		entry.handle.focus();
		this.tui.requestRender();
	}

	private hidePanels(): void {
		for (const entry of this.entries) {
			if (!entry.panel.closed) {
				entry.panel.closed = true;
				entry.handle.hide();
			}
		}
		this.entries = [];
	}

	private openEntries(): FocusPanelEntry[] {
		return this.entries.filter((entry) => !entry.panel.closed);
	}
}

class FocusPanel extends BaseOverlay {
	focused = false;
	closed = false;
	readonly label: string;
	private readonly color: FocusPanelColor;
	private readonly controller: FocusDemoController;
	private readonly input = new Input();
	private inputs: string[] = [];

	constructor({
		theme,
		config,
		controller,
	}: {
		theme: Theme;
		config: FocusPanelConfig;
		controller: FocusDemoController;
	}) {
		super(theme);
		this.label = config.label;
		this.color = config.color;
		this.controller = controller;
	}

	handleInput(data: string): void {
		if (matchesKey(data, "tab")) {
			this.controller.focusNext(this);
		} else if (matchesKey(data, "shift+tab")) {
			this.controller.focusNext(this, -1);
		} else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+d")) {
			this.controller.dismiss(this);
		} else if (matchesKey(data, "ctrl+c")) {
			this.controller.close();
		} else if (matchesKey(data, "return")) {
			this.inputs.push("Enter");
		} else if (matchesKey(data, "up")) {
			this.inputs.push("↑");
		} else if (matchesKey(data, "down")) {
			this.inputs.push("↓");
		} else if (matchesKey(data, "left")) {
			this.input.handleInput(data);
			this.inputs.push("←");
		} else if (matchesKey(data, "right")) {
			this.input.handleInput(data);
			this.inputs.push("→");
		} else if (matchesKey(data, "backspace")) {
			this.input.handleInput(data);
			this.inputs.push("Backspace");
		} else {
			this.input.handleInput(data);
			this.inputs.push(JSON.stringify(data));
		}
	}

	render(width: number): string[] {
		const th = this.theme;
		const innerW = Math.max(1, width - 2);
		const border = (c: string) => th.fg(this.focused ? this.color : "dim", c);
		const padLine = (s: string) => truncateToWidth(s, innerW, "...", true);
		const recent = this.inputs.length === 0 ? "(none)" : this.inputs.slice(-6).join(" ");
		const lines: string[] = [];

		this.input.focused = this.focused;
		const [inputLine = ""] = this.input.render(Math.max(1, innerW - 8));
		lines.push(border(`╭${"─".repeat(innerW)}╮`));
		lines.push(
			border("│") +
				padLine(
					` ${th.fg(this.color, this.label)} ${this.focused ? th.fg("success", "FOCUSED") : th.fg("dim", "visible")}`,
				) +
				border("│"),
		);
		lines.push(border("│") + padLine("") + border("│"));
		lines.push(border("│") + padLine(` Input: ${inputLine}`) + border("│"));
		lines.push(border("│") + padLine(` Keys: ${recent}`) + border("│"));
		lines.push(border("│") + padLine(th.fg("dim", " Tab/Shift+Tab focus")) + border("│"));
		lines.push(border("│") + padLine(th.fg("dim", " Esc/Ctrl+D dismiss")) + border("│"));
		lines.push(border(`╰${"─".repeat(innerW)}╯`));

		return lines;
	}
}

// === Streaming input panel test (/overlay-streaming) ===
