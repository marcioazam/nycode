import {
	backgroundAnsi,
	type Component,
	foregroundAnsi,
	getKeybindings,
	rgbColor,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@nycode/tui";
import { theme } from "../../theme/instance/theme-instance.ts";
import { formatKeyText } from "../widgets/keybinding-hints.ts";
import { BlockRaster, type Box, BRAILLE, DOT_BITS, LOGO_COLOR_STEP, type Pose } from "./easter-egg-3d/block-raster.ts";
import { isLight, mix, type Rgb, toRgb } from "./easter-egg-3d/color.ts";
import { hash } from "./easter-egg-3d/hash.ts";
import { arminModel, type Cell3, DEPTH, type Model, shuffleSteps } from "./easter-egg-3d/model.ts";
import { glyphInk, parseScreen, type ScreenCell } from "./easter-egg-3d/screen-cells.ts";
import {
	clamp01,
	easeOut,
	FLY_DURATION,
	FLY_START,
	PUZZLE_CYCLE,
	PUZZLE_RETURN,
	PUZZLE_START,
	PUZZLE_STEP,
	PUZZLE_STEPS,
	smooth,
	spinAngle,
	spinPhase,
} from "./easter-egg-3d/timeline.ts";
import { valueAt } from "./value-at.ts";

/**
 * Fullscreen 3D Armin (/arminsayshi): a bitmap built from one block per pixel. The current screen dissolves into
 * braille dust spreading out from the center while Armin grows out of a speck there, spins, and its blocks play a
 * sliding puzzle. Leaving plays the same timeline backwards, so the screen reassembles.
 *
 * The blocks are ray cast per braille dot (easter-egg-3d/block-raster.ts). A braille cell holds 2x4 roughly square
 * dots, so one pixel of a half-block bitmap is exactly 2x2 dots.
 */

interface Star {
	/** Braille character with the single dot the star occupies. */
	glyph: string;
	/** Color the star leans toward; it only ever shows a small step from the background toward it. */
	tint: Rgb;
	/** Largest step from the background toward the tint, from 0 to 1. */
	strength: number;
	phase: number;
	/** Flicker speed in radians per second. */
	speed: number;
}

/** Braille dots per pixel when the model appears, growing from a speck at the center. */
const START_SCALE = 0.1;

const FRAME_MS = 1000 / 30;
const DUST_DURATION = 0.35;
const WAVE_SPREAD = 0.55;
const WAVE_JITTER = 0.12;
const DISSOLVE_END = FLY_START + WAVE_SPREAD + WAVE_JITTER + DUST_DURATION;
const BACKGROUND_FADE = 0.5;
const EXIT_DURATION = 1.1;
// A faint starfield fades in behind the model once the screen has dissolved.
const STARS_START = 2.5;
const STARS_FADE = 2;
const STAR_DENSITY = 0.018;
// Star tints: neutral, pale blue, pale gold, and pale rose, each mixed half with the terminal's foreground.
const STAR_TINTS: Rgb[] = [
	[255, 255, 255],
	[170, 195, 255],
	[255, 225, 170],
	[255, 190, 205],
];

// On light backgrounds most of each braille cell shows the bright background, which washes the model out. There,
// the model gets a halo: its colors and coverage blurred into the cell backgrounds, strongest under the model and
// fading out over HALO_RADIUS_X columns and HALO_RADIUS_Y rows (cells are about twice as tall as wide).
const LIGHT_HALO_STRENGTH = 0.3;

const STAR_ALPHA_LEVELS = 8;
const STAR_FLICKER_LEVELS = 3;
const HINT_FADE = 0.5;

let playing = false;

/**
 * Show the animation as a fullscreen overlay until it is dismissed. The overlay takes focus and mouse input and
 * returns focus when hidden, so the rest of the UI keeps running underneath untouched.
 */
export async function playArmin3dOverlay(tui: TUI, screen: readonly string[]): Promise<void> {
	if (playing) return;
	playing = true;
	try {
		await showArmin3dOverlay(tui, screen);
	} catch (error) {
		// Nothing is on screen: a later /arminsayshi must be able to play.
		playing = false;
		throw error;
	}
}

async function showArmin3dOverlay(tui: TUI, screen: readonly string[]): Promise<void> {
	// Fading needs the terminal's actual default colors; the theme only knows its own.
	const reported = await tui.queryTerminalColors({ timeoutMs: 100 });
	const dark = theme.appearance === "dark";
	const toRgbTuple = (rgb: { r: number; g: number; b: number } | undefined, fallback: Rgb): Rgb =>
		rgb ? [rgb.r, rgb.g, rgb.b] : fallback;
	const colors = {
		foreground: toRgbTuple(reported.foreground, toRgb(theme.colors.text)),
		background: toRgbTuple(reported.background, dark ? [0, 0, 0] : [255, 255, 255]),
	};
	if (tui.hasOverlay()) {
		playing = false;
		return;
	}
	const animation = new EasterEgg3dAnimation(tui, screen, arminModel(toRgb(theme.colors.accent)), colors, () => {
		playing = false;
		overlay.hide();
	});
	const overlay = tui.showOverlay(animation, { anchor: "top-left", width: "100%", maxHeight: "100%" });
}

export class EasterEgg3dAnimation implements Component {
	private readonly tui: TUI;
	/** The screen to dissolve, as rendered lines. */
	private readonly screen: readonly string[];
	private readonly model: Model;
	private readonly foreground: Rgb;
	private readonly background: Rgb;
	private readonly onDone: () => void;
	private readonly startTime = performance.now();
	private lastRender = performance.now();
	private timer: ReturnType<typeof setInterval> | undefined;
	private exit:
		| { start: number; time: number; yaw: number; targetYaw: number; offsets: Array<[number, number, number]> }
		| undefined;
	private shuffle: { cycle: number; steps: Cell3[][] } | undefined;
	private screenWidth = -1;
	private screenHeight = -1;
	/** Star per cell index, or undefined. */
	private stars: Array<Star | undefined> = [];
	private cells: ScreenCell[][] = [];
	private readonly ansiCache = new Map<number, string>();
	private readonly raster: BlockRaster;

	constructor(
		tui: TUI,
		screen: readonly string[],
		model: Model,
		colors: { foreground: Rgb; background: Rgb },
		onDone: () => void,
	) {
		this.tui = tui;
		this.screen = screen;
		this.model = model;
		this.raster = new BlockRaster(model.cameraDistance);
		this.foreground = colors.foreground;
		this.background = colors.background;
		this.onDone = onDone;
		this.timer = setInterval(() => {
			// Also stop when no longer rendered, e.g. when Nycode hides all overlays on exit.
			if ((this.exit && this.exitProgress() >= 1) || performance.now() - this.lastRender > 1000) this.finish();
			else this.tui.requestRender();
		}, FRAME_MS);
		this.timer.unref?.();
	}

	/** Play the exit animation. A second call skips it. */
	close(): void {
		if (this.exit) {
			this.finish();
			return;
		}
		const time = this.elapsed();
		const yaw = spinAngle(time);
		const turn = Math.PI * 2;
		this.exit = {
			start: performance.now(),
			time,
			yaw,
			targetYaw: Math.ceil(yaw / turn) * turn,
			offsets: this.blockOffsets(time),
		};
	}

	handleInput(data: string): void {
		const keybindings = getKeybindings();
		if (keybindings.matches(data, "tui.select.cancel") || keybindings.matches(data, "app.clear")) this.close();
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult {
		if (event.type === "click") this.close();
		return { handled: true, render: false };
	}

	invalidate(): void {
		this.screenWidth = -1;
		this.screenHeight = -1;
		this.ansiCache.clear();
	}

	render(width: number): string[] {
		const height = Math.max(1, this.tui.terminal.rows);
		const foreground = this.foreground;
		const background = this.background;
		this.lastRender = performance.now();
		if (width !== this.screenWidth || height !== this.screenHeight) {
			this.screenWidth = width;
			this.screenHeight = height;
			this.cells = this.prepareCells(width, foreground);
			this.stars = this.prepareStars(width, height);
		}

		// Dissolve time runs forward on entry and backward on exit, so the screen reassembles in reverse order.
		let dissolveTime: number;
		let pose: Pose;
		let hintAlpha: number;
		let starAlpha: number;
		let offsets: Array<[number, number, number]>;
		if (this.exit) {
			const progress = this.exitProgress();
			const landing = clamp01(progress / 0.8);
			const settle = 1 - smooth(landing);
			dissolveTime = Math.min(this.exit.time, DISSOLVE_END) * (1 - progress);
			pose = this.pose(width, height, this.flyProgress(this.exit.time) * settle, this.exit.time);
			pose.yaw = this.exit.yaw + (this.exit.targetYaw - this.exit.yaw) * easeOut(landing);
			pose.pitch *= settle;
			pose.roll *= settle;
			hintAlpha = this.hintAlpha(this.exit.time) * (1 - smooth(progress / 0.2));
			starAlpha = this.starAlpha(this.exit.time) * (1 - smooth(progress / 0.3));
			// Blocks are home well before the model lands.
			const gather = 1 - smooth(progress / 0.5);
			offsets = this.exit.offsets.map(([x, y, z]) => [x * gather, y * gather, z * gather]);
		} else {
			const time = this.elapsed();
			dissolveTime = time;
			pose = this.pose(width, height, this.flyProgress(time), time);
			hintAlpha = this.hintAlpha(time);
			starAlpha = this.starAlpha(time);
			offsets = this.blockOffsets(time);
		}

		const { columns, rows } = this.model;
		const boxes: Box[] = this.model.blocks.map((block, index) => {
			const [dx, dy, dz] = valueAt(offsets, index);
			const x = block.home[0] - columns / 2 + dx;
			const y = block.home[1] - rows / 2 + dy;
			return { min: [x, y, dz - DEPTH / 2], max: [x + 1, y + 1, dz + DEPTH / 2], color: block.color };
		});
		const raster = this.raster;
		raster.render(width, height, pose, boxes, background, isLight(background) ? LIGHT_HALO_STRENGTH : 0);
		const halo = (index: number, base: Rgb | undefined): Rgb | undefined => {
			const amount = valueAt(raster.haloAmount, index);
			if (amount <= 0) return base;
			const color = raster.haloRgb;
			return mix(
				base ?? background,
				[valueAt(color, index * 3), valueAt(color, index * 3 + 1), valueAt(color, index * 3 + 2)],
				amount,
			);
		};
		const backgroundFade = smooth(dissolveTime / BACKGROUND_FADE);
		const textFade = smooth(dissolveTime / 0.6) * 0.3;
		// Once the screen has fully dissolved, the text layer is empty and can be skipped.
		const textActive = dissolveTime < DISSOLVE_END || backgroundFade < 1;
		const hint = this.hint(width, height, hintAlpha, background);
		const frame = Math.floor(dissolveTime * 14);
		const now = this.elapsed();
		// Star brightness is quantized, so a row only changes when one of its stars steps to another level
		// instead of on every frame.
		const starLevel = Math.round(starAlpha * STAR_ALPHA_LEVELS) / STAR_ALPHA_LEVELS;
		const starfield = (index: number): { text: string; fg: Rgb } | undefined => {
			if (starLevel <= 0) return undefined;
			const star = this.stars[index];
			if (!star) return undefined;
			const flicker =
				Math.round((0.5 + 0.5 * Math.sin(now * star.speed + star.phase)) * STAR_FLICKER_LEVELS) /
				STAR_FLICKER_LEVELS;
			return {
				text: star.glyph,
				fg: mix(background, mix(foreground, star.tint, 0.5), star.strength * (0.7 + 0.3 * flicker) * starLevel),
			};
		};
		const lines: string[] = [];
		for (let row = 0; row < height; row++) {
			const cells = this.cells[row] ?? [];
			let line = "";
			let currentFg = -1;
			let currentBg = -1;
			const emit = (text: string, fg: Rgb | undefined, bg: Rgb | undefined) => {
				const fgKey = fg ? this.pack(fg) : -1;
				const bgKey = bg ? this.pack(bg) : -1;
				if (fgKey !== currentFg && text !== " ") {
					line += fg ? this.ansi(fgKey, false) : "\x1b[39m";
					currentFg = fgKey;
				}
				if (bgKey !== currentBg) {
					line += bg ? this.ansi(bgKey, true) : "\x1b[49m";
					currentBg = bgKey;
				}
				line += text;
			};
			for (let column = 0; column < width; column++) {
				const index = row * width + column;
				const cell = textActive ? cells[column] : undefined;
				const cellBg = halo(
					index,
					cell?.bg && backgroundFade < 1 ? mix(cell.bg, background, backgroundFade) : undefined,
				);
				if (hint && row === hint.row && column >= hint.start && column < hint.start + hint.text.length) {
					const offset = column - hint.start;
					emit(valueAt(hint.text, offset), offset < hint.keyLength ? hint.keyColor : hint.color, cellBg);
					continue;
				}
				const dots = valueAt(raster.bits, index);
				if (dots) {
					// Quantized so neighboring cells on one face usually share a color and its escape sequence.
					const step = LOGO_COLOR_STEP * valueAt(raster.counts, index);
					const rgb = raster.rgb;
					const color: Rgb = [
						Math.round(valueAt(rgb, index * 3) / step) * LOGO_COLOR_STEP,
						Math.round(valueAt(rgb, index * 3 + 1) / step) * LOGO_COLOR_STEP,
						Math.round(valueAt(rgb, index * 3 + 2) / step) * LOGO_COLOR_STEP,
					];
					emit(valueAt(BRAILLE, dots), color, cellBg);
					continue;
				}
				if (!cell) {
					const star = starfield(index);
					emit(star?.text ?? " ", star?.fg, cellBg);
					continue;
				}
				const dust = (dissolveTime - cell.delay) / DUST_DURATION;
				if (dust < 0 && cell.width === 2 && !raster.bits[index + 1]) {
					emit(cell.text, mix(cell.fg, background, textFade), cellBg);
					column++;
					continue;
				}
				if (dust < 0 && cell.width === 1) {
					emit(cell.text, mix(cell.fg, background, textFade), cellBg);
					continue;
				}
				const dotCount = dust < 0 ? cell.ink : Math.round(cell.ink * (1 - clamp01(dust)));
				if (dotCount <= 0) {
					const star = starfield(index);
					emit(star?.text ?? " ", star?.fg, cellBg);
					continue;
				}
				// Pick `dotCount` distinct dots; the choice changes a few times per second so the dust shimmers.
				let bits = 0;
				let placed = 0;
				for (let attempt = 0; placed < dotCount && attempt < 32; attempt++) {
					const bit = valueAt(DOT_BITS, Math.floor(hash(cell.seed * 7919 + frame * 131 + attempt) * 8));
					if (bits & bit) continue;
					bits |= bit;
					placed++;
				}
				const fade = textFade + (1 - textFade) * clamp01(dust) ** 0.8;
				emit(valueAt(BRAILLE, bits), mix(cell.fg, background, fade), cellBg);
			}
			lines.push(`${line}\x1b[0m`);
		}
		return lines;
	}

	private elapsed(): number {
		return (performance.now() - this.startTime) / 1000;
	}

	private exitProgress(): number {
		return this.exit ? clamp01((performance.now() - this.exit.start) / 1000 / EXIT_DURATION) : 0;
	}

	private finish(): void {
		if (!this.timer) return;
		clearInterval(this.timer);
		this.timer = undefined;
		this.onDone();
	}

	/** Each block's displacement from its place in the model at `time`, in grid units. */
	private blockOffsets(time: number): Array<[number, number, number]> {
		const blocks = this.model.blocks;
		const home = (): Array<[number, number, number]> => blocks.map(() => [0, 0, 0]);
		if (time < PUZZLE_START) return home();
		const cycle = Math.floor((time - PUZZLE_START) / PUZZLE_CYCLE);
		const local = time - PUZZLE_START - cycle * PUZZLE_CYCLE;
		if (this.shuffle?.cycle !== cycle) this.shuffle = { cycle, steps: shuffleSteps(this.model, cycle) };
		const steps = this.shuffle.steps;
		const offset = (position: Cell3, index: number): [number, number, number] => {
			const block = valueAt(blocks, index).home;
			return [position[0] - block[0], position[1] - block[1], position[2] - block[2]];
		};
		const shuffleEnd = PUZZLE_STEP * PUZZLE_STEPS;
		if (local < shuffleEnd) {
			const step = Math.floor(local / PUZZLE_STEP);
			const progress = smooth((local - step * PUZZLE_STEP) / PUZZLE_STEP);
			return valueAt(steps, step).map((from, index) => {
				const a = offset(from, index);
				const b = offset(valueAt(valueAt(steps, step + 1), index), index);
				return [a[0] + (b[0] - a[0]) * progress, a[1] + (b[1] - a[1]) * progress, a[2] + (b[2] - a[2]) * progress];
			});
		}
		if (local < shuffleEnd + PUZZLE_RETURN) {
			// All blocks fly home at once. Alternating arcs in depth keep them from passing through each other.
			const u = (local - shuffleEnd) / PUZZLE_RETURN;
			const remaining = 1 - smooth(u);
			const arc = Math.sin(Math.PI * clamp01(u)) * 0.8;
			return valueAt(steps, PUZZLE_STEPS).map((position, index) => {
				const [x, y, z] = offset(position, index);
				return [x * remaining, y * remaining, z * remaining + (index % 2 === 0 ? arc : -arc)];
			});
		}
		return home();
	}

	private flyProgress(time: number): number {
		return smooth((time - FLY_START) / FLY_DURATION);
	}

	private starAlpha(time: number): number {
		return smooth((time - STARS_START) / STARS_FADE);
	}

	private hintAlpha(time: number): number {
		return smooth((time - FLY_START - FLY_DURATION) / HINT_FADE);
	}

	private pose(width: number, height: number, progress: number, time: number): Pose {
		const { cameraDistance, radius, widthShare } = this.model;
		const reach = radius * (cameraDistance / (cameraDistance - radius));
		const endScale = Math.max(START_SCALE, Math.min(width * 2 * widthShare, (height * 4 - 8) * 0.48) / reach);
		return {
			// The center of the screen, in braille dots.
			centerX: width,
			centerY: height * 2 - 2,
			// Interpolate the zoom geometrically so it feels uniform.
			scale: START_SCALE * (endScale / START_SCALE) ** progress,
			yaw: spinAngle(time),
			// Tilts are zero at whole turns, so the camera looks straight at the front of the reassembled model.
			pitch: 0.3 * Math.sin(spinPhase(time)) * progress,
			roll: 0.06 * Math.sin(2 * spinPhase(time)) * progress,
		};
	}

	private hint(
		width: number,
		height: number,
		alpha: number,
		background: Rgb,
	): { row: number; start: number; text: string; keyLength: number; keyColor: Rgb; color: Rgb } | undefined {
		if (alpha <= 0) return undefined;
		const key = formatKeyText(getKeybindings().getKeys("tui.select.cancel")[0] ?? "escape");
		const text = `${key} to return`;
		if (text.length > width) return undefined;
		return {
			row: height - 2,
			start: Math.floor((width - text.length) / 2),
			text,
			keyLength: key.length,
			keyColor: mix(background, toRgb(theme.colors.muted), alpha),
			color: mix(background, toRgb(theme.colors.dim), alpha),
		};
	}

	/** A sparse, deterministic starfield: one braille dot in about STAR_DENSITY of all cells. */
	private prepareStars(width: number, height: number): Array<Star | undefined> {
		const stars = new Array<Star | undefined>(width * height);
		for (let index = 0; index < width * height; index++) {
			if (hash(index * 3 + 0x51ed) >= STAR_DENSITY) continue;
			const random = (salt: number) => hash(index * 7 + salt * 0x9e37);
			stars[index] = {
				glyph: valueAt(BRAILLE, valueAt(DOT_BITS, Math.floor(random(1) * 8))),
				tint: valueAt(STAR_TINTS, Math.floor(random(2) * STAR_TINTS.length)),
				strength: 0.1 + random(3) * 0.12,
				phase: random(4) * Math.PI * 2,
				speed: 0.4 + random(5) * 0.8,
			};
		}
		return stars;
	}

	private prepareCells(width: number, foreground: Rgb): ScreenCell[][] {
		const cells = parseScreen(this.screen, width, foreground, this.background);
		const height = Math.max(1, this.tui.terminal.rows);
		// The dust spreads out from the center, where the model appears.
		const centerX = width / 2;
		const centerY = height / 2;
		const farthest = Math.hypot(Math.max(centerX, width - centerX), Math.max(centerY, height - centerY) * 2);
		for (const [row, line] of cells.entries()) {
			// Wide graphemes share their first column's timing so both halves change together: parseScreen puts the
			// zero-width second column right after the first.
			let owner: ScreenCell | undefined;
			for (const [column, cell] of line.entries()) {
				if (cell.width !== 0 || owner === undefined) owner = cell;
				const seed = hash(row * 65_537 + column);
				if (cell.width !== 0) {
					const distance = Math.hypot(column - centerX, (row - centerY) * 2) / farthest;
					cell.delay = FLY_START + distance * WAVE_SPREAD + seed * WAVE_JITTER;
				} else {
					cell.delay = owner.delay;
				}
				cell.seed = row * 65_537 + column;
				cell.ink = glyphInk(owner.text, seed);
			}
		}
		return cells;
	}

	private pack(color: Rgb): number {
		return (Math.round(color[0]) << 16) | (Math.round(color[1]) << 8) | Math.round(color[2]);
	}

	private ansi(key: number, isBackground: boolean): string {
		const cacheKey = key * 2 + (isBackground ? 1 : 0);
		let value = this.ansiCache.get(cacheKey);
		if (value === undefined) {
			const color = rgbColor((key >> 16) & 255, (key >> 8) & 255, key & 255);
			const mode = theme.getColorMode();
			value = isBackground ? backgroundAnsi(color, mode) : foregroundAnsi(color, mode);
			this.ansiCache.set(cacheKey, value);
		}
		return value;
	}
}
