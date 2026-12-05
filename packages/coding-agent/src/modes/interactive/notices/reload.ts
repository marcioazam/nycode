// /reload screen: the `recarregando` clock, the screen-clearing wrapper and the `recarregado` divider.

import { type Component, Spacer, Text } from "@nycode/tui";
import type { Theme } from "../theme/theme.ts";
import {
	bgRgb,
	blend,
	type Cell,
	easeC,
	easeIO,
	fgRgb,
	hour24,
	keepRedrawing,
	type NoticeColors,
	type NoticeHost,
	nerdFontEnabled,
	noticeColors,
	paintCells,
	readGlobal,
	reducedMotion,
	SGR,
	structuralView,
	textCells,
	textWidth,
	writeGlobal,
} from "./base.ts";

export const DOT_MS = 300;
export const CYCLE_MS = 1600;
export const FRAME_MS = 33;
export const FADE_OUT_MS = 220;
export const READY_MAX_MS = 3000;
export const STABLE_MS = 400;
export const MIN_MS = 600;
export const STABLE_FRAMES = Math.ceil(STABLE_MS / FRAME_MS);
export const DIVIDER_MS = 340;
const SURGE_MS = 280;
const STEP_MS = 110;
export const RELOAD_MAX_MS = 5000; // a reload mark older than this is ignored
export const RELOAD_MARK = Symbol.for("nycode:recarga");

/** The reload mark written by the avisos extension on session_shutdown (reason 'reload'). */
export interface ReloadMark {
	desde: number;
	divisor?: number;
	avisos: Array<{ dist: number }>;
}

type Render = (w: number) => readonly string[];
interface Mutable extends Component {
	render: Render;
	__emptied?: boolean;
	children?: Mutable[];
}

/** Brightness (0..1) of dot i at instant ms of the cycle: lights in DOT_MS one after the other, holds, fades together. */
export function dotBrightness(i: number, ms: number): number {
	const x = ((ms % CYCLE_MS) + CYCLE_MS) % CYCLE_MS;
	const e = (v: number) => {
		const c = Math.min(1, Math.max(0, v));
		return c * c * (3 - 2 * c);
	};
	return x < 1200 ? e((x - i * DOT_MS) / DOT_MS) : 1 - e((x - 1200) / DOT_MS);
}

interface ClearScreenWait {
	nowMs: () => number;
	smooth: boolean;
	frame: (w: number, alpha?: number) => string[];
	t0: number;
}

/** `recarregando  ...` in the exact center of an empty screen; the dots light one by one in a loop. */
export function reloading(host: object, t: Theme, nowMs: () => number = () => performance.now()): Component {
	const h = structuralView<NoticeHost>(host);
	const t0 = nowMs();
	const quieto = reducedMotion();
	const fromRgb = bgRgb(t, "customMessageBg");
	const toRgb = fgRgb(t, "accent");
	const muted = fgRgb(t, "muted");
	const text = fgRgb(t, "text");
	const smooth = !quieto && !!(fromRgb && toRgb && muted && text);
	const dotText = (a: number): string => {
		if (a <= 0.02) return " ";
		if (a >= 1 || !fromRgb || !toRgb) return a >= 0.5 ? t.fg("accent", ".") : " ";
		return `\x1b[38;2;${blend(fromRgb, toRgb, a).join(";")}m.\x1b[39m`;
	};
	// alpha: 1 in the box and while waiting; falls to 0 in FADE_OUT_MS when the screen is ready.
	const frame = (w: number, alpha = 1): string[] => {
		const ms = nowMs() - t0;
		const dotsText = [0, 1, 2].map((i) => dotText(quieto ? 1 : dotBrightness(i, ms) * alpha)).join("");
		let word = t.fg("muted", "recarregando");
		if (smooth && fromRgb && muted && text) {
			const k = 0.6 * (0.5 - 0.5 * Math.cos((ms / CYCLE_MS) * 2 * Math.PI));
			const color = blend(muted, text, k);
			word = `\x1b[38;2;${(alpha >= 1 ? color : blend(fromRgb, color, alpha)).join(";")}mrecarregando\x1b[39m`;
		}
		const txt = w >= 22 ? `${word}  ${dotsText}  ` : `${dotsText}  `;
		const vis = w >= 22 ? 19 : 5;
		const line = " ".repeat(Math.max(0, Math.floor((w - vis) / 2))) + txt;
		const height = Math.max(1, h.ui.terminal?.rows ?? process.stdout.rows ?? 24);
		const above = Math.floor((height - 1) / 2);
		return [...Array<string>(above).fill(""), line, ...Array<string>(height - above - 1).fill("")];
	};
	const comp: Mutable & { frame?: () => void } = {
		invalidate() {},
		render(w: number) {
			// Only this line on screen: the native box rules and spacers vanish (objects discarded after the reload).
			const box = (h.editorContainer.children as Mutable[] | undefined)?.find((c) => c.children?.includes(comp));
			for (const k of box?.children ?? []) {
				if (k !== comp && !k.__emptied) {
					k.render = () => [];
					k.__emptied = true;
				}
			}
			return frame(w);
		},
	};
	const isInside = (c: Mutable | undefined): boolean => c === comp || (c?.children ?? []).some(isInside);
	const screen = clearScreen(host, () => isInside(h.editorContainer as Mutable), { nowMs, smooth, frame, t0 });
	comp.frame = screen.tick;
	// One clock, no new timer: it goes on after the box leaves, until the screen is ready and released.
	const id = setInterval(() => {
		screen.tick();
		if (screen.released()) clearInterval(id);
		else if (!quieto || !isInside(h.editorContainer as Mutable)) h.ui.requestRender();
	}, FRAME_MS);
	id.unref?.();
	return comp;
}

/** /reload clears the screen first: while the box is in the editor, the other TUI children draw nothing; then they come back. */
export function clearScreen(
	host: object,
	showing: () => boolean,
	wait?: ClearScreenWait,
): { tick: () => void; released: () => boolean } {
	const h = structuralView<NoticeHost>(host);
	const tui = h.ui;
	const target = h.editorContainer;
	const hidden: Array<[Mutable, boolean, Render, Render]> = [];
	const all: Array<[Mutable, boolean, Render, Render]> = [];
	const nowMs = wait?.nowMs ?? (() => performance.now());
	let restored = false;
	let released = !wait;
	let tLeft: number | undefined;
	let tErase: number | undefined;
	let prev: string | undefined;
	let same = 0;
	let stableSince = 0;
	const tStart = wait?.t0 ?? nowMs();
	const restore = () => {
		if (restored) return;
		restored = true;
		for (const [c, own, orig, ours] of all) {
			if (c.render === ours) {
				if (own) c.render = orig;
				else Reflect.deleteProperty(c, "render");
			}
		}
		setImmediate(() => tui.requestRender(true));
	};
	const alpha = () => (tErase === undefined ? 1 : 1 - easeIO((nowMs() - tErase) / FADE_OUT_MS));
	const wrap = (c: Mutable, isTarget: boolean): [Mutable, boolean, Render, Render] => {
		const own = Object.hasOwn(c, "render");
		const orig = c.render;
		const ours = function (this: Mutable, w: number): readonly string[] {
			if (isTarget) {
				if (showing()) return orig.call(this, w);
				if (!restored && !released && wait) return wait.frame(w, alpha());
			} else if (!restored && (showing() || !released)) return [];
			restore();
			return orig.call(this, w);
		};
		c.render = ours;
		const reg: [Mutable, boolean, Render, Render] = [c, own, orig, ours];
		all.push(reg);
		return reg;
	};
	// A new child (widget or footer put after the start) also stays hidden until released.
	const cover = () => {
		for (const c of (tui.children ?? []) as Mutable[]) {
			if (typeof c?.render !== "function" || all.some((x) => x[0] === c)) continue;
			if (c === (target as Mutable)) {
				if (wait) wrap(c, true);
			} else hidden.push(wrap(c, false));
		}
	};
	cover();
	const tick = () => {
		if (released || restored || showing()) return;
		const t = nowMs();
		tLeft ??= t;
		if (tErase !== undefined) {
			if (t - tErase >= FADE_OUT_MS) released = true;
			return;
		}
		cover();
		if (hidden.length < 2) {
			released = true;
			return;
		}
		let ready = false;
		try {
			const w = Math.max(1, tui.terminal?.columns ?? process.stdout.columns ?? 80);
			const ls = hidden.map(([c, , orig]) => orig.call(c, w).map((l) => l.replace(SGR, "")));
			const signature = ls.map((l) => l.join("\n")).join("\u0000");
			if (signature === prev) same++;
			else {
				same = 0;
				stableSince = t;
			}
			prev = signature;
			ready =
				!!ls.at(-1)?.some((l) => l.trim() !== "") &&
				same >= STABLE_FRAMES &&
				t - stableSince >= STABLE_MS &&
				t - tStart >= MIN_MS;
		} catch {
			released = true;
			return;
		}
		if (ready || t - tLeft >= READY_MAX_MS) {
			if (wait?.smooth) tErase = t;
			else released = true;
		}
	};
	return { tick, released: () => released || restored };
}

/** Centered dim divider text on one line. */
function dividerText(t: Theme, parts: string[]): Component {
	return {
		invalidate() {},
		render(w: number) {
			if (w < 1) return [];
			const ps = [...parts];
			while (ps.length > 1 && textWidth(ps.join(" · ")) > w) ps.pop();
			const text = ps.join(" · ").slice(0, w);
			return new Text(
				" ".repeat(Math.max(0, Math.floor((w - textWidth(text)) / 2))) + t.fg("dim", text),
				0,
				0,
			).render(w) as string[];
		},
	};
}

function reloadDivider(C: NoticeColors, parts: string[], t0: number): Component {
	const icon = nerdFontEnabled() ? "\uf021" : "↻";
	let cached: { w: number; l: string[] } | undefined;
	return {
		invalidate() {
			cached = undefined;
		},
		render(w: number) {
			if (w < 1) return [];
			if (cached?.w === w) return cached.l.slice();
			const ps = [...parts];
			while (ps.length > 1 && textWidth(ps.join(" · ")) + 8 > w) ps.pop();
			const labelCells = [
				{ c: " " },
				...textCells(`${icon} `, C.accent),
				...textCells(ps.join(" · "), C.muted),
				{ c: " " },
			];
			const side = Math.max(0, Math.floor((w - labelCells.length) / 2));
			const cells: Cell[] = [
				...textCells("─".repeat(side), C.border),
				...labelCells,
				...textCells("─".repeat(Math.max(0, w - side - labelCells.length)), C.border),
			].slice(0, w);
			const p = reducedMotion() ? 1 : easeIO((performance.now() - t0) / DIVIDER_MS);
			const r = (w / 2) * p;
			const l = [
				paintCells(p >= 1 ? cells : cells.map((x, j) => (Math.abs(j + 0.5 - w / 2) <= r ? x : { c: " " })), C),
			];
			if (p >= 1) cached = { w, l };
			return l;
		},
	};
}

/** Hook of the /reload confirmation: the saved-trust note stays as a detail when it fits. */
export function reloaded(host: object, t: Theme, savedImplicitTrust: boolean): void {
	const h = structuralView<NoticeHost>(host);
	h.chatContainer.addChild(new Spacer(1));
	const parts = ["recarregado", hour24(Date.now()), ...(savedImplicitTrust ? ["confiança do projeto salva"] : [])];
	const colors = noticeColors(t);
	if (!colors) h.chatContainer.addChild(dividerText(t, parts));
	else {
		// Divider first: it draws from the center to the ends; the reload notices open after it.
		const g = readGlobal<ReloadMark>(RELOAD_MARK);
		const now = performance.now();
		writeGlobal(RELOAD_MARK, undefined);
		if (g && now - g.desde < RELOAD_MAX_MS) {
			g.divisor = now;
			g.avisos.forEach((a, i) => {
				a.dist = g.avisos.length - i;
			});
		}
		h.chatContainer.addChild(reloadDivider(colors, parts, now));
		keepRedrawing(h, now + DIVIDER_MS + 300 + (g?.avisos.length ?? 0) * STEP_MS + SURGE_MS);
	}
	h.ui.requestRender();
}

// ---- Reload and start-up notices as chips: rules and memory lines drawn as pills, with the entry animation ----
export const OPENING_MARK = Symbol.for("nycode:abertura");
const WAIT_MS = 1500;
const CASCADE_MS = 90;

interface OpeningMark {
	desde: number;
	t0?: number;
	avisos?: number;
}
interface OwnNotice {
	created: number;
	g?: ReloadMark | undefined;
	ab?: OpeningMark | undefined;
	dist: number;
}

/** A memory/rules notice (`icon  label  part · part`) as chips; undefined when it is not in that format. */
export function noticeChips(raw: string, C: NoticeColors): ((w: number) => Cell[]) | undefined {
	const m = /^(\S+)(\s+)(regras|memória)\s{2,}(.+)$/u.exec(raw.replace(SGR, ""));
	if (!m) return undefined;
	const [, , , name, rest] = m;
	if (name === undefined || rest === undefined) return undefined;
	// `Regras: 2 globais · ...` without icon, background or hour; parts separated by `·`.
	const cells = [
		...textCells(name.charAt(0).toUpperCase() + name.slice(1), C.text, undefined, true),
		...textCells(": ", C.dim),
	];
	rest.split(" · ").forEach((p, i) => {
		if (i) cells.push(...textCells(" · ", C.dim));
		const color = p.startsWith("/")
			? C.accent
			: name === "memória" && /projeto$/.test(p)
				? C.accent
				: name === "memória" && /orientação$/.test(p)
					? C.ok
					: /^nenhuma|sem tipo$/.test(p) || !/^\d/.test(p)
						? C.dim
						: C.muted;
		cells.push(...textCells(p, color));
	});
	// Neutral strip: customMessageBg end to end, indent like the neutral cards.
	const strip: Cell = { c: " ", b: C.box };
	const allCells = [strip, strip, ...cells.map((x) => ({ ...x, b: C.box }))];
	return (w) => {
		if (w < 1) return [];
		const l = allCells.slice(0, w);
		while (l.length < w) l.push(strip);
		return l;
	};
}

let lastNotice = { at: -Infinity, i: -1 };

/** Chip notice with its entry animation: after the divider on reload, after the header mark at start, else a 90 ms cascade. */
export function animatedNotice(
	host: Pick<NoticeHost, "ui">,
	cellsOf: (w: number) => Cell[],
	C: NoticeColors,
): Component {
	const now = performance.now();
	const g = readGlobal<ReloadMark>(RELOAD_MARK);
	const ab = readGlobal<OpeningMark>(OPENING_MARK);
	const own: OwnNotice = {
		created: now,
		g: g && now - g.desde < RELOAD_MAX_MS && !g.divisor ? g : undefined,
		dist: 1,
	};
	if (own.g) own.g.avisos.push(own);
	else if (ab && now - ab.desde < RELOAD_MAX_MS) {
		ab.avisos = (ab.avisos ?? 0) + 1;
		own.ab = ab;
		own.dist = ab.avisos;
	}
	lastNotice = { at: now, i: now - lastNotice.at < 300 ? Math.min(3, lastNotice.i + 1) : 0 }; // at most 3 steps of delay
	const i = lastNotice.i;
	const alpha = (t: number): number => {
		if (reducedMotion()) return 1;
		if (own.g?.divisor) return easeC((t - own.g.divisor - 300 - (own.dist - 1) * STEP_MS) / SURGE_MS);
		if (own.ab)
			return own.ab.t0 === undefined
				? t - now < 2 * WAIT_MS
					? 0
					: 1
				: easeC((t - own.ab.t0 - 300 - (own.dist - 1) * STEP_MS) / SURGE_MS);
		if (own.g && t - now < WAIT_MS) return 0; // reload: wait for the divider
		return easeC((t - now - (own.g ? WAIT_MS : i * CASCADE_MS)) / SURGE_MS);
	};
	keepRedrawing(
		host,
		now + (own.g ? WAIT_MS : own.ab ? 2 * WAIT_MS + 300 + own.dist * STEP_MS : i * CASCADE_MS) + SURGE_MS,
	);
	let cached: { w: number; l: string[] } | undefined;
	return {
		invalidate() {
			cached = undefined;
		},
		render(w: number) {
			if (cached?.w === w) return cached.l.slice();
			const a = alpha(performance.now());
			const l = [a <= 0 ? " ".repeat(Math.max(0, w)) : paintCells(cellsOf(w), C, a)];
			if (a >= 1) cached = { w, l };
			return l;
		},
	};
}
