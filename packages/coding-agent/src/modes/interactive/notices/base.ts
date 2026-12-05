// Shared pieces of the pt-BR notices (K17): theme access, color math, the animation clock and the cell painter.

import { type Component, visibleWidth } from "@nycode/tui";
import type { Theme } from "../theme/theme.ts";
import type { ThemeBg, ThemeColor } from "../theme/theme-tokens.ts";

export type Rgb = [number, number, number];

/** What the notices read from the interactive mode; it keeps these members private, so callers pass `this` as `object`. */
export interface NoticeHost {
	chatContainer: { addChild(c: Component): void; removeChild(c: Component): void };
	editorContainer: Component & { children?: Component[] };
	ui: {
		requestRender(force?: boolean): void;
		terminal?: { rows?: number; columns?: number };
		children?: Component[];
	};
	outputPad: number;
}

/** Reads a private-member host through its structural shape (the one cast of the module; the shape is the contract). */
export const structuralView = <T>(host: object): T => host as T;

/** Set by the embedded `avisos` extension when it loads; without it (or with NYCODE_AVISOS=0) the upstream texts stay. */
const ACTIVE_SYMBOL = Symbol.for("nycode:avisos-ativos");
export const noticesActive = (): boolean =>
	process.env.NYCODE_AVISOS !== "0" && readGlobal<boolean>(ACTIVE_SYMBOL) === true;
/** Turns the notices on (the avisos extension) or off (tests). */
export const setNoticesActive = (enabled: boolean): void => writeGlobal(ACTIVE_SYMBOL, enabled);

export const SGR = /\x1b\[[0-9;:]*m/g;
export const TUI_SYMBOL = Symbol.for("nycode:tui");
const MOTION_SYMBOL = Symbol.for("nycode:movimento");

const global = globalThis as Record<symbol, unknown>;
export const readGlobal = <T>(key: symbol): T | undefined => global[key] as T | undefined;
export const writeGlobal = (key: symbol, value: unknown): void => {
	global[key] = value;
};

export const fgAndBold = (t: Theme): [(color: ThemeColor, s: string) => string, (s: string) => string] => [
	(color, s) => t.fg(color, s),
	(s) => t.bold(s),
];

/** Visible column width including wide/CJK characters and terminal escape sequences. */
export const textWidth = (s: string): number => visibleWidth(s);
export const hour24 = (ts: number | Date): string =>
	new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export const reducedMotion = (): boolean => {
	const e = process.env;
	const enabled = (v: string | undefined) => v !== undefined && v !== "" && v !== "0" && v !== "false";
	const motion = readGlobal<string>(MOTION_SYMBOL);
	return (
		e.TERM === "dumb" ||
		(e.NO_PROGRESS ?? "") !== "" ||
		enabled(e.NYCODE_REDUCED_MOTION) ||
		e.TERM === "linux" ||
		motion === "reduzido" ||
		motion === "desligado"
	);
};
export const nerdFontEnabled = (): boolean =>
	!(process.env.NYCODE_ASCII_ICONS || /^(?:dumb|linux)$/.test(process.env.TERM ?? "")) &&
	(process.env.NYCODE_NERD_FONT === "1" || process.env.TERM === "xterm-kitty" || !!process.env.KITTY_WINDOW_ID);

export const easeC = (x: number): number => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
export const easeIO = (t: number): number => {
	const x = Math.min(1, Math.max(0, t));
	return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
};
const mix = (from: number, to: number, p: number): number => Math.round(from + (to - from) * p);
export const blend = ([r1, g1, b1]: Rgb, [r2, g2, b2]: Rgb, p: number): Rgb => [
	mix(r1, r2, p),
	mix(g1, g2, p),
	mix(b1, b2, p),
];

export const parseRgb = (ansi: string | undefined): Rgb | undefined => {
	const m = /[34]8;2;(\d+);(\d+);(\d+)/.exec(ansi ?? "");
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};
export const luminance = ([r, g, b]: Rgb): number =>
	0.2126 * (r / 255) ** 2.2 + 0.7152 * (g / 255) ** 2.2 + 0.0722 * (b / 255) ** 2.2;

export const fgRgb = (t: Theme, color: ThemeColor): Rgb | undefined => parseRgb(t.getFgAnsi(color));
export const bgRgb = (t: Theme, color: ThemeBg): Rgb | undefined => parseRgb(t.getBgAnsi(color));

export interface NoticeColors {
	box: Rgb;
	accent: Rgb;
	text: Rgb;
	muted: Rgb;
	dim: Rgb;
	ok: Rgb;
	border: Rgb;
	chat: Rgb;
}

/** Theme colors in RGB; undefined without truecolor (the plain drawing stays). */
export function noticeColors(t: Theme): NoticeColors | undefined {
	try {
		const box = bgRgb(t, "customMessageBg");
		const accent = fgRgb(t, "accent");
		const text = fgRgb(t, "text");
		const muted = fgRgb(t, "muted");
		const dim = fgRgb(t, "dim");
		const ok = fgRgb(t, "success");
		const border = fgRgb(t, "borderMuted");
		if (!box || !accent || !text || !muted || !dim || !ok || !border) return undefined;
		const chat = blend(box, luminance(box) < 0.5 ? [0, 0, 0] : [255, 255, 255], 0.35); // estimated chat background: the terminal does not say
		return { box, accent, text, muted, dim, ok, border, chat };
	} catch {
		return undefined;
	}
}

// One 16 ms frame clock while some block animates, with a deadline.
let deadline = 0;
let clock: ReturnType<typeof setInterval> | undefined;
let ceiling = 0;
/** Keeps redrawing the UI until `ate` (performance.now clock); never longer than 3 s after the last request. */
export function keepRedrawing(host: Pick<NoticeHost, "ui">, until: number): void {
	if (reducedMotion()) return;
	deadline = Math.max(deadline, until);
	ceiling = Date.now() + 3000;
	if (clock) return;
	clock = setInterval(() => {
		host.ui.requestRender();
		if (performance.now() > deadline + 32 || Date.now() > ceiling) {
			clearInterval(clock);
			clock = undefined;
		}
	}, 16);
	clock.unref?.();
}

/** The TUI recorded by the header extension, or a no-op renderer. */
export const currentUi = (): Pick<NoticeHost, "ui"> => ({
	ui: readGlobal<NoticeHost["ui"]>(TUI_SYMBOL) ?? { requestRender() {} },
});

export interface Cell {
	c: string;
	f?: Rgb | undefined;
	b?: Rgb | undefined;
	bo?: boolean | undefined;
}

/** Cells to a line with SGR only where it changes; `a` blends the colors into the chat background (0 = erased). */
export function paintCells(cells: Cell[], C: NoticeColors, a = 1): string {
	let s = "";
	let cf = "";
	let cb = "";
	let cbo = false;
	const blended = (k: Rgb): Rgb => (a >= 1 ? k : blend(C.chat, k, a));
	for (const x of cells) {
		const nf = x.f ? `\x1b[38;2;${blended(x.f).join(";")}m` : "\x1b[39m";
		const nb = x.b ? `\x1b[48;2;${blended(x.b).join(";")}m` : "\x1b[49m";
		if (nf !== cf) {
			cf = nf;
			s += nf;
		}
		if (nb !== cb) {
			cb = nb;
			s += nb;
		}
		if (!!x.bo !== cbo) {
			cbo = !!x.bo;
			s += cbo ? "\x1b[1m" : "\x1b[22m";
		}
		s += x.c;
	}
	return `${s}\x1b[0m`;
}
export const textCells = (s: string, f?: Rgb, b?: Rgb, bo?: boolean): Cell[] => [...s].map((c) => ({ c, f, b, bo }));

export const MIN_INNER_WIDTH = 20;
export const INDENT = 2;
