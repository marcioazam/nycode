/**
 * Armin says hi! A fun easter egg with animated XBM art.
 */

import type { Component, TUI } from "@nycode/tui";
import { theme } from "../../theme/instance/theme-instance.ts";
import { valueAt } from "./value-at.ts";

// XBM image: 31x36 pixels, LSB first, 1=background, 0=foreground
export const ARMIN_WIDTH = 31;
export const ARMIN_HEIGHT = 36;
const WIDTH = ARMIN_WIDTH;
const HEIGHT = ARMIN_HEIGHT;
const BITS = [
	0xff, 0xff, 0xff, 0x7f, 0xff, 0xf0, 0xff, 0x7f, 0xff, 0xed, 0xff, 0x7f, 0xff, 0xdb, 0xff, 0x7f, 0xff, 0xb7, 0xff,
	0x7f, 0xff, 0x77, 0xfe, 0x7f, 0x3f, 0xf8, 0xfe, 0x7f, 0xdf, 0xff, 0xfe, 0x7f, 0xdf, 0x3f, 0xfc, 0x7f, 0x9f, 0xc3,
	0xfb, 0x7f, 0x6f, 0xfc, 0xf4, 0x7f, 0xf7, 0x0f, 0xf7, 0x7f, 0xf7, 0xff, 0xf7, 0x7f, 0xf7, 0xff, 0xe3, 0x7f, 0xf7,
	0x07, 0xe8, 0x7f, 0xef, 0xf8, 0x67, 0x70, 0x0f, 0xff, 0xbb, 0x6f, 0xf1, 0x00, 0xd0, 0x5b, 0xfd, 0x3f, 0xec, 0x53,
	0xc1, 0xff, 0xef, 0x57, 0x9f, 0xfd, 0xee, 0x5f, 0x9f, 0xfc, 0xae, 0x5f, 0x1f, 0x78, 0xac, 0x5f, 0x3f, 0x00, 0x50,
	0x6c, 0x7f, 0x00, 0xdc, 0x77, 0xff, 0xc0, 0x3f, 0x78, 0xff, 0x01, 0xf8, 0x7f, 0xff, 0x03, 0x9c, 0x78, 0xff, 0x07,
	0x8c, 0x7c, 0xff, 0x0f, 0xce, 0x78, 0xff, 0xff, 0xcf, 0x7f, 0xff, 0xff, 0xcf, 0x78, 0xff, 0xff, 0xdf, 0x78, 0xff,
	0xff, 0xdf, 0x7d, 0xff, 0xff, 0x3f, 0x7e, 0xff, 0xff, 0xff, 0x7f,
];

const BYTES_PER_ROW = Math.ceil(WIDTH / 8);
const DISPLAY_HEIGHT = Math.ceil(HEIGHT / 2); // Half-block rendering
const MESSAGE = "ARMIN SAYS HI";

type Effect = "typewriter" | "scanline" | "rain" | "fade" | "crt" | "glitch" | "dissolve";

const EFFECTS: Effect[] = ["typewriter", "scanline", "rain", "fade", "crt", "glitch", "dissolve"];

/** Grid position: display row and column. */
type Position = [number, number];

/** Each effect's progress, tagged by the effect. */
type EffectState =
	| { kind: "typewriter"; pos: number }
	| { kind: "scanline"; row: number }
	| { kind: "rain"; drops: { y: number; settled: number }[] }
	| { kind: "fade" | "dissolve"; positions: Position[]; idx: number }
	| { kind: "crt"; expansion: number }
	| { kind: "glitch"; phase: number; glitchFrames: number };

// Get pixel at (x, y): true = foreground, false = background. Callers keep x below ARMIN_WIDTH.
export function isArminPixel(x: number, y: number): boolean {
	if (y >= HEIGHT) return false;
	const byteIndex = y * BYTES_PER_ROW + Math.floor(x / 8);
	const bitIndex = x % 8;
	return ((valueAt(BITS, byteIndex) >> bitIndex) & 1) === 0;
}

// Get the character for a cell (2 vertical pixels packed)
function getChar(x: number, row: number): string {
	const upper = isArminPixel(x, row * 2);
	const lower = isArminPixel(x, row * 2 + 1);
	if (upper && lower) return "█";
	if (upper) return "▀";
	if (lower) return "▄";
	return " ";
}

// Build the final image grid
function buildFinalGrid(): string[][] {
	const grid: string[][] = [];
	for (let row = 0; row < DISPLAY_HEIGHT; row++) {
		const line: string[] = [];
		for (let x = 0; x < WIDTH; x++) {
			line.push(getChar(x, row));
		}
		grid.push(line);
	}
	return grid;
}

/** Every grid position in a random order (Fisher-Yates). */
function shuffledPositions(): Position[] {
	const positions: Position[] = [];
	for (let row = 0; row < DISPLAY_HEIGHT; row++) {
		for (let x = 0; x < WIDTH; x++) {
			positions.push([row, x]);
		}
	}
	for (let i = positions.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		const swapped = valueAt(positions, i);
		positions[i] = valueAt(positions, j);
		positions[j] = swapped;
	}
	return positions;
}

export class ArminComponent implements Component {
	private ui: TUI;
	private interval: ReturnType<typeof setInterval> | null = null;
	private state: EffectState;
	private finalGrid: string[][];
	private currentGrid: string[][];
	private cachedLines: string[] = [];
	private cachedWidth = 0;
	private gridVersion = 0;
	private cachedVersion = -1;

	constructor(ui: TUI) {
		this.ui = ui;
		this.finalGrid = buildFinalGrid();
		this.currentGrid = this.createEmptyGrid();
		this.state = this.initEffect(valueAt(EFFECTS, Math.floor(Math.random() * EFFECTS.length)));
		this.startAnimation();
	}

	invalidate(): void {
		this.cachedWidth = 0;
	}

	render(width: number): string[] {
		if (width === this.cachedWidth && this.cachedVersion === this.gridVersion) {
			return this.cachedLines;
		}

		const padding = 1;
		const availableWidth = Math.max(0, width - padding);

		this.cachedLines = this.currentGrid.map((row) => {
			// Clip row to available width before applying color
			const clipped = row.slice(0, availableWidth).join("");
			const padRight = Math.max(0, availableWidth - clipped.length);
			return ` ${theme.fg("accent", clipped)}${" ".repeat(padRight)}`;
		});

		// Add "ARMIN SAYS HI" at the end, clipped like the rows: the TUI cuts a line wider than the terminal.
		const message = MESSAGE.slice(0, availableWidth);
		const msgPadRight = Math.max(0, availableWidth - message.length);
		this.cachedLines.push(` ${theme.fg("accent", message)}${" ".repeat(msgPadRight)}`);

		this.cachedWidth = width;
		this.cachedVersion = this.gridVersion;

		return this.cachedLines;
	}

	private createEmptyGrid(): string[][] {
		return Array.from({ length: DISPLAY_HEIGHT }, () => Array<string>(WIDTH).fill(" "));
	}

	private finalPixel(row: number, x: number): string {
		return valueAt(valueAt(this.finalGrid, row), x);
	}

	/** Show the final image's character at a grid position. */
	private reveal(row: number, x: number): void {
		valueAt(this.currentGrid, row)[x] = this.finalPixel(row, x);
	}

	private initEffect(effect: Effect): EffectState {
		switch (effect) {
			case "typewriter":
				return { kind: "typewriter", pos: 0 };
			case "scanline":
				return { kind: "scanline", row: 0 };
			case "rain":
				// Track falling position for each column; columns without visible pixels are already settled.
				return {
					kind: "rain",
					drops: Array.from({ length: WIDTH }, (_, x) => {
						let hasPixel = false;
						for (let row = 0; row < DISPLAY_HEIGHT; row++) {
							if (this.finalPixel(row, x) !== " ") {
								hasPixel = true;
								break;
							}
						}
						return {
							y: -Math.floor(Math.random() * DISPLAY_HEIGHT * 2),
							settled: hasPixel ? 0 : DISPLAY_HEIGHT,
						};
					}),
				};
			case "fade":
				return { kind: "fade", positions: shuffledPositions(), idx: 0 };
			case "crt":
				return { kind: "crt", expansion: 0 };
			case "glitch":
				return { kind: "glitch", phase: 0, glitchFrames: 8 };
			case "dissolve": {
				// Start with random noise
				const chars = [" ", "░", "▒", "▓", "█", "▀", "▄"];
				this.currentGrid = Array.from({ length: DISPLAY_HEIGHT }, () =>
					Array.from({ length: WIDTH }, () => valueAt(chars, Math.floor(Math.random() * chars.length))),
				);
				// Shuffle positions for gradual resolve
				return { kind: "dissolve", positions: shuffledPositions(), idx: 0 };
			}
		}
	}

	private startAnimation(): void {
		const fps = this.state.kind === "glitch" ? 60 : 30;
		this.interval = setInterval(() => {
			const done = this.tickEffect();
			this.updateDisplay();
			this.ui.requestRender();
			if (done) {
				this.stopAnimation();
			}
		}, 1000 / fps);
		this.interval.unref?.();
	}

	private stopAnimation(): void {
		if (this.interval) {
			clearInterval(this.interval);
			this.interval = null;
		}
	}

	private tickEffect(): boolean {
		const state = this.state;
		switch (state.kind) {
			case "typewriter":
				return this.tickTypewriter(state);
			case "scanline":
				return this.tickScanline(state);
			case "rain":
				return this.tickRain(state);
			case "fade":
				return this.tickReveal(state, 15);
			case "crt":
				return this.tickCrt(state);
			case "glitch":
				return this.tickGlitch(state);
			case "dissolve":
				return this.tickReveal(state, 20);
		}
	}

	private tickTypewriter(state: { pos: number }): boolean {
		const pixelsPerFrame = 3;

		for (let i = 0; i < pixelsPerFrame; i++) {
			const row = Math.floor(state.pos / WIDTH);
			const x = state.pos % WIDTH;
			if (row >= DISPLAY_HEIGHT) return true;
			this.reveal(row, x);
			state.pos++;
		}
		return false;
	}

	private tickScanline(state: { row: number }): boolean {
		if (state.row >= DISPLAY_HEIGHT) return true;

		// Copy row
		for (let x = 0; x < WIDTH; x++) {
			this.reveal(state.row, x);
		}
		state.row++;
		return false;
	}

	private tickRain(state: { drops: { y: number; settled: number }[] }): boolean {
		let allSettled = true;
		this.currentGrid = this.createEmptyGrid();

		for (const [x, drop] of state.drops.entries()) {
			// Draw settled pixels
			for (let row = DISPLAY_HEIGHT - 1; row >= DISPLAY_HEIGHT - drop.settled; row--) {
				if (row >= 0) {
					this.reveal(row, x);
				}
			}

			// Check if this column is done
			if (drop.settled >= DISPLAY_HEIGHT) continue;

			// Find the target row for this column (lowest unsettled non-space pixel)
			let targetRow = -1;
			for (let row = DISPLAY_HEIGHT - 1 - drop.settled; row >= 0; row--) {
				if (this.finalPixel(row, x) !== " ") {
					targetRow = row;
					break;
				}
			}

			if (targetRow < 0) {
				drop.settled = DISPLAY_HEIGHT;
				continue;
			}

			allSettled = false;

			// Move drop down
			drop.y++;

			// Draw falling drop
			if (drop.y >= 0 && drop.y < DISPLAY_HEIGHT) {
				if (drop.y >= targetRow) {
					// Settle
					drop.settled = DISPLAY_HEIGHT - targetRow;
					drop.y = -Math.floor(Math.random() * 5) - 1;
				} else {
					// Still falling
					valueAt(this.currentGrid, drop.y)[x] = "▓";
				}
			}
		}

		return allSettled;
	}

	/** Fade and dissolve: reveal `pixelsPerFrame` positions per frame in the shuffled order. */
	private tickReveal(state: { positions: Position[]; idx: number }, pixelsPerFrame: number): boolean {
		for (let i = 0; i < pixelsPerFrame; i++) {
			if (state.idx >= state.positions.length) return true;
			const [row, x] = valueAt(state.positions, state.idx);
			this.reveal(row, x);
			state.idx++;
		}
		return false;
	}

	private tickCrt(state: { expansion: number }): boolean {
		const midRow = Math.floor(DISPLAY_HEIGHT / 2);

		this.currentGrid = this.createEmptyGrid();

		// Draw from middle expanding outward
		const top = midRow - state.expansion;
		const bottom = midRow + state.expansion;

		for (let row = Math.max(0, top); row <= Math.min(DISPLAY_HEIGHT - 1, bottom); row++) {
			for (let x = 0; x < WIDTH; x++) {
				this.reveal(row, x);
			}
		}

		state.expansion++;
		return state.expansion > DISPLAY_HEIGHT;
	}

	private tickGlitch(state: { phase: number; glitchFrames: number }): boolean {
		if (state.phase < state.glitchFrames) {
			// Glitch phase: show corrupted version
			this.currentGrid = this.finalGrid.map((row) => {
				const offset = Math.floor(Math.random() * 7) - 3;
				const glitchRow = [...row];

				// Random horizontal offset
				if (Math.random() < 0.3) {
					const shifted = glitchRow.slice(offset).concat(glitchRow.slice(0, offset));
					return shifted.slice(0, WIDTH);
				}

				// Random vertical swap
				if (Math.random() < 0.2) {
					const swapRow = Math.floor(Math.random() * DISPLAY_HEIGHT);
					return [...valueAt(this.finalGrid, swapRow)];
				}

				return glitchRow;
			});
			state.phase++;
			return false;
		}

		// Final frame: show clean image
		this.currentGrid = this.finalGrid.map((row) => [...row]);
		return true;
	}

	private updateDisplay(): void {
		this.gridVersion++;
	}

	dispose(): void {
		this.stopAnimation();
	}
}
