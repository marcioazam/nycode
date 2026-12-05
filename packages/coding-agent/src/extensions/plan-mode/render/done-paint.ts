/** Colors of the plan done-tags (`[DONE:n]` rendering): theme RGB mixing, pill boxes and the live progress comet. */

import type { ExtensionContext } from "../../../core/extensions/types.ts";
import { type DonePaint, plainPaint } from "./done-view.ts";

type Rgb = readonly [number, number, number];

const parseRgb = (ansi: string | undefined): Rgb | undefined => {
	const m = /[34]8;2;(\d+);(\d+);(\d+)/.exec(ansi ?? "");
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};
const relLum = ([r, g, b]: Rgb): number =>
	0.2126 * (r / 255) ** 2.2 + 0.7152 * (g / 255) ** 2.2 + 0.0722 * (b / 255) ** 2.2;
const clampChannel = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));
const tintBox = ([br, bg, bb]: Rgb, [fr, fg, fb]: Rgb, ratio: number): Rgb => {
	const mix: Rgb = [br * (1 - ratio) + fr * ratio, bg * (1 - ratio) + fg * ratio, bb * (1 - ratio) + fb * ratio];
	const f = (relLum([br, bg, bb]) / Math.max(relLum(mix), 1e-6)) ** (1 / 2.2);
	return [clampChannel(mix[0] * f), clampChannel(mix[1] * f), clampChannel(mix[2] * f)];
};
const DARK_PILL_BASE: Rgb = [10, 11, 18];
const pillFrom = (s: string, boxRgb: Rgb | undefined): string => {
	if (!boxRgb) return s;
	const dark = relLum(boxRgb) < 0.25;
	const scale = dark ? 0.64 : 0.92;
	const [r, g, b] = boxRgb;
	const c: Rgb = [
		Math.round(r * scale + (dark ? DARK_PILL_BASE[0] * 0.36 : 0)),
		Math.round(g * scale + (dark ? DARK_PILL_BASE[1] * 0.36 : 0)),
		Math.round(b * scale + (dark ? DARK_PILL_BASE[2] * 0.36 : 0)),
	];
	const open = `\x1b[48;2;${c.join(";")}m`;
	return `${open} ${s.replace(/\x1b\[(?:0|49)?m/g, (m) => m + open)} \x1b[49m`;
};
export const fmtSent = (ms: number): string => {
	const d = new Date(ms);
	const pad2 = (n: number) => String(n).padStart(2, "0");
	return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
/** The done-tag paint for the session theme (plain when there is no theme or the context is stale); `isStreaming` animates the progress bar. */
export function donePaint(ctx: ExtensionContext | undefined, isStreaming: boolean | undefined): DonePaint {
	let paint: DonePaint = plainPaint;
	try {
		const theme = ctx?.ui.theme as unknown as
			| {
					fg: (c: string, s: string) => string;
					bg: (c: string, s: string) => string;
					bold: (s: string) => string;
					getFgAnsi?: (c: string) => string;
					getBgAnsi?: (c: string) => string;
			  }
			| undefined;
		if (theme) {
			const baseRgb = parseRgb(theme.getBgAnsi?.("customMessageBg"));
			const waitRgb = parseRgb(theme.getFgAnsi?.("mdCode"));
			const warnRgb = parseRgb(theme.getFgAnsi?.("warning"));
			const dimRgb = parseRgb(theme.getFgAnsi?.("dim"));
			const cyanRgb = parseRgb(theme.getFgAnsi?.("syntaxType"));
			const waitBgRgb = baseRgb && waitRgb ? tintBox(baseRgb, waitRgb, 0.16) : undefined;
			const warnBgRgb = baseRgb && warnRgb ? tintBox(baseRgb, warnRgb, 0.2) : undefined;
			const cometTarget = cyanRgb ?? waitRgb;
			const liveComet = Boolean(
				isStreaming &&
					dimRgb &&
					cometTarget &&
					!process.env.NYCODE_REDUCED_MOTION &&
					process.env.NO_COLOR === undefined,
			);
			const bar =
				liveComet && dimRgb && cometTarget
					? (filled: number, cells: number): string => {
							const donePart = filled > 0 ? theme.fg("success", "━".repeat(filled)) : "";
							const rem = Math.max(0, cells - filled);
							if (rem === 0) return donePart;
							const [dr, dg, db] = dimRgb;
							const [tr, tg, tb] = cometTarget;
							const pos = rem === 1 ? 0 : ((Math.sin(performance.now() * 0.0048) + 1) / 2) * (rem - 1);
							let tail = "";
							for (let i = 0; i < rem; i++) {
								const g = Math.exp(-((i - pos) ** 2) / 1.15);
								const c = [
									Math.round(dr + (tr - dr) * g),
									Math.round(dg + (tg - dg) * g),
									Math.round(db + (tb - db) * g),
								];
								tail += `\x1b[38;2;${c.join(";")}m${g > 0.62 ? "━" : "╌"}`;
							}
							return `${donePart}${tail}\x1b[39m`;
						}
					: undefined;
			paint = {
				ok: (s) => theme.fg("success", s),
				muted: (s) => theme.fg("muted", s),
				dim: (s) => theme.fg("dim", s),
				text: (s) => theme.fg("text", s),
				run: (s) => theme.fg("syntaxType", s),
				wait: (s) => theme.fg("mdCode", s),
				warn: (s) => theme.fg("warning", s),
				accent: (s) => theme.fg("accent", s),
				bold: (s) => theme.bold(s),
				box: (s) => theme.bg("customMessageBg", s),
				...(waitBgRgb ? { waitBox: (s: string) => `\x1b[48;2;${waitBgRgb.join(";")}m${s}\x1b[49m` } : {}),
				...(warnBgRgb ? { warnBox: (s: string) => `\x1b[48;2;${warnBgRgb.join(";")}m${s}\x1b[49m` } : {}),
				pill: (s, kind) =>
					pillFrom(
						s,
						kind === "wait" ? (waitBgRgb ?? baseRgb) : kind === "warn" ? (warnBgRgb ?? baseRgb) : baseRgb,
					),
				...(bar ? { bar } : {}),
			};
		}
	} catch {
		// stale session context: fall back to plain paint
	}
	return paint;
}

/**
 * When an assistant message was sent: its own timestamp, or, for a streaming message that has none on the first call,
 * the time a message mentioning PLAN was first seen, cached by message id (at most 200 entries).
 */
export function sentTimestamp(
	context: { timestamp?: unknown; messageId?: unknown },
	markdown: string,
	cache: Map<string, number>,
): number {
	const own =
		typeof context.timestamp === "number"
			? context.timestamp
			: context.timestamp
				? Date.parse(String(context.timestamp))
				: Number.NaN;
	if (Number.isFinite(own)) return own;
	const key = String(context.messageId ?? markdown.slice(0, 120));
	const seen = cache.get(key);
	if (seen !== undefined) return seen;
	if (!/PLAN/i.test(markdown) && !/PLANO/i.test(markdown)) return Number.NaN;
	if (cache.size >= 200) cache.clear();
	const now = Date.now();
	cache.set(key, now);
	return now;
}
