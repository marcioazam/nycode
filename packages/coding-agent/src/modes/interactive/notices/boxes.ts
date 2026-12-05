// Neutral boxes and one-liners: compacted-session meter, untrusted project, informational extension notices.

import { type Component, Spacer, Text } from "@nycode/tui";
import type { Theme } from "../theme/theme.ts";
import {
	bgRgb,
	blend,
	easeIO,
	fgRgb,
	keepRedrawing,
	luminance,
	type NoticeColors,
	type NoticeHost,
	nerdFontEnabled,
	noticeColors,
	paintCells,
	type Rgb,
	readGlobal,
	reducedMotion,
	structuralView,
	textCells,
	textWidth,
} from "./base.ts";
import { hideLastError, lastErrorText, withIndent } from "./errors.ts";
import { animatedNotice, noticeChips } from "./reload.ts";

export const MAX_DOTS = 10;
export const COMPACTED_MS = 360;
export const TRUST_MS = 450;
export const BOX_MARK = "\u2063";
const times = (n: number) => `${n} ${n === 1 ? "vez" : "vezes"}`;
const LOSS_NOTE = "cada compactação perde detalhe do contexto";
const HINT = "/new recomeça limpo";

/** Text without RGB (theme colors only). */
export const compactedText = (
	fg: (c: "warning" | "dim" | "muted", s: string) => string,
	bold: (s: string) => string,
	n: number,
): string =>
	`${fg("warning", bold("compactada "))}${fg("warning", "●".repeat(Math.min(n, MAX_DOTS)))}${n > MAX_DOTS ? fg("dim", ` +${n - MAX_DOTS}`) : ""}${fg("dim", `  ${times(n)}`)}\n${fg("muted", LOSS_NOTE)}${n >= 3 ? fg("dim", ` · ${HINT}`) : ""}`;

/** Hook of renderInitialMessages: replaces the "Session compacted N times" status. */
export function compactedSession(host: object, t: Theme, n: number): void {
	const h = structuralView<NoticeHost>(host);
	h.chatContainer.addChild(new Spacer(1));
	const C = noticeColors(t);
	const warn = fgRgb(t, "warning");
	if (!C || !warn)
		h.chatContainer.addChild(
			new Text(
				compactedText(
					(c, s) => t.fg(c, s),
					(s) => t.bold(s),
					n,
				),
				0,
				0,
			),
		);
	else h.chatContainer.addChild(compactedMeter(h, C, warn, n));
	h.ui.requestRender();
}

function compactedMeter(host: NoticeHost, C: NoticeColors, warn: Rgb, n: number): Component {
	const m = Math.min(n, MAX_DOTS);
	const dots = Array.from({ length: m }, (_, j) => ({
		c: "●",
		f: blend(C.muted, warn, m === 1 ? 1 : j / (m - 1)),
	}));
	const title = [
		...textCells("compactada ", warn, undefined, true),
		...dots,
		...(n > MAX_DOTS ? textCells(` +${n - MAX_DOTS}`, C.dim) : []),
		...textCells(`  ${times(n)}`, C.dim),
	];
	const loss = textCells(LOSS_NOTE, C.muted);
	const hint = n >= 3 ? textCells(HINT, C.dim) : undefined;
	let start: number | undefined;
	return {
		invalidate() {},
		render(w: number) {
			if (w < 1) return [];
			if (start === undefined) start = reducedMotion() ? -Infinity : performance.now();
			const a = easeIO((performance.now() - start) / COMPACTED_MS);
			if (a < 1) keepRedrawing(host, start + COMPACTED_MS);
			const ls = !hint
				? [title, loss]
				: loss.length + 3 + hint.length <= w
					? [title, [...loss, ...textCells(" · ", C.dim), ...hint]]
					: [title, loss, hint];
			return ls.map((l) => (a <= 0 ? " ".repeat(w) : paintCells(l.slice(0, w), C, a)));
		},
	};
}

export const untrustedText = (fg: (c: "warning" | "dim" | "accent", s: string) => string, icon = ""): string =>
	`${icon ? `${fg("warning", icon)} ` : ""}${fg("warning", "projeto não confiável")}${fg("dim", " · recursos .nycode do projeto ignorados · ")}${fg("accent", "/trust")}${fg("dim", " salva a decisão (reinicie)")}`;

/** Hook of renderProjectTrustWarningIfNeeded: replaces the English text; same indent as the original. */
export function untrustedProject(host: object, t: Theme): Component {
	const h = structuralView<NoticeHost>(host);
	const txt = new Text(
		untrustedText((c, s) => t.fg(c, s), nerdFontEnabled() ? "\uf071" : "!"),
		1,
		0,
	);
	const base = txt.render.bind(txt);
	const C = noticeColors(t);
	let start: number | undefined;
	txt.render = (w) => {
		const ls = base(w);
		if (!C) return ls;
		if (start === undefined) start = reducedMotion() ? -Infinity : performance.now();
		const a = easeIO((performance.now() - start) / TRUST_MS);
		if (a >= 1) return ls;
		keepRedrawing(h, start + TRUST_MS);
		return ls.map((l) =>
			l.replace(
				/38;2;(\d+);(\d+);(\d+)m/g,
				(_, r: string, g: string, b: string) => `38;2;${blend(C.chat, [+r, +g, +b], a).join(";")}m`,
			),
		);
	};
	return txt;
}

/** Warning background: same math as transcript-rendering/icons.ts (warnBgRgb, WARN_TINT 0,20); the core does not import the extension. */
const warningBackground = (t: Theme): ((x: string) => string) => {
	const base = bgRgb(t, "customMessageBg");
	const warn = fgRgb(t, "warning");
	if (!base || !warn) return (x) => t.bg("customMessageBg", x);
	const mix: Rgb = [base[0] * 0.8 + warn[0] * 0.2, base[1] * 0.8 + warn[1] * 0.2, base[2] * 0.8 + warn[2] * 0.2];
	const f = (luminance(base) / Math.max(luminance(mix), 1e-6)) ** (1 / 2.2);
	const open = `\x1b[48;2;${mix.map((v) => Math.max(0, Math.min(255, Math.round(v * f)))).join(";")}m`;
	return (x) => `${open}${x}\x1b[49m`;
};

const LIMIT_SIGNAL = Symbol.for("nycode:cartao-limite");
interface LimitCard {
	erro: string;
	hora: string;
	encerrado(): boolean;
	linhas(t: Theme): string[];
	redesenhar?: () => void;
}

/** Only the synchronous notify of the active wait delivers the card; the resume instruction does not come through here. */
function showLimitCard(h: NoticeHost, t: Theme, card: LimitCard): true {
	const pad = h.outputPad;
	const warningBg = warningBackground(t);
	h.chatContainer.addChild(new Spacer(1));
	h.chatContainer.addChild({
		invalidate() {},
		render(w: number) {
			const encerrado = card.encerrado();
			const bg = encerrado ? (x: string) => t.bg("customMessageBg", x) : warningBg;
			return withIndent(bg, (width) => {
				const linhas = card.linhas(t);
				const gap = width - 2 * pad - textWidth(linhas[0] ?? "") - textWidth(card.hora);
				if (!encerrado && gap >= 2) linhas[0] += " ".repeat(gap) + t.fg("dim", card.hora);
				return new Text(linhas.join("\n"), pad, 1, bg).render(width);
			})(w);
		},
	});
	// If there was no wait (give-up, child or missing patch), the red error stays visible.
	const last = lastErrorText();
	if (last && (last === card.erro || card.erro.endsWith(`: ${last}`))) hideLastError();
	card.redesenhar = () => h.ui.requestRender();
	return true;
}

/** Start of showExtensionNotify: U+2063 becomes a neutral box; with a double mark, a warning. Returns true when handled. */
export function neutralBox(host: object, t: Theme, message: string, type?: "info" | "warning" | "error"): boolean {
	const h = structuralView<NoticeHost>(host);
	if (!message.startsWith(BOX_MARK) || type === "error" || type === "warning") return false;
	const isWarning = message.startsWith(BOX_MARK + BOX_MARK);
	const limitCard = isWarning ? readGlobal<LimitCard>(LIMIT_SIGNAL) : undefined;
	if (limitCard) return showLimitCard(h, t, limitCard);
	const raw = message.slice(BOX_MARK.length * (isWarning ? 2 : 1));
	const C = isWarning ? undefined : noticeColors(t);
	const chips = C && noticeChips(raw, C);
	if (C && chips) {
		h.chatContainer.addChild(new Spacer(1));
		h.chatContainer.addChild(animatedNotice(h, chips, C));
		h.ui.requestRender();
		return true;
	}
	h.chatContainer.addChild(new Spacer(1));
	const [title = "", ...rest] = raw.split("\n");
	const text = isWarning ? t.fg("warning", t.bold(title.replace(/:$/, ""))) : title;
	const body = rest.map((l) => `\n${isWarning ? t.fg("muted", l) : l}`).join("");
	const bg = isWarning ? warningBackground(t) : (x: string) => t.bg("customMessageBg", x);
	const hora = t.fg("dim", new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }));
	const pad = h.outputPad;
	h.chatContainer.addChild({
		invalidate() {},
		// Hour alone on the right of the first line, like the other signals; narrow: the Text wraps.
		render: withIndent(bg, (w) =>
			new Text(
				`${text}${" ".repeat(Math.max(2, w - 2 * pad - textWidth(text) - textWidth(hora)))}${hora}${body}`,
				pad,
				1,
				bg,
			).render(w),
		),
	});
	h.ui.requestRender();
	return true;
}
