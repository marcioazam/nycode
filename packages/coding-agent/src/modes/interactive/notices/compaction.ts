// Compaction summary line (green bar) and the pt-BR summary text.

import { type Component, Markdown, type MarkdownTheme } from "@nycode/tui";
import type { MarkdownTransformer } from "../../../core/extensions/types.ts";
import type { CompactionSummaryMessage } from "../../../core/session/messages.ts";
import { createMarkdownTransform } from "../components/markdown/markdown-transform.ts";
import { keyText } from "../components/widgets/keybinding-hints.ts";
import { theme } from "../theme/instance/theme-instance.ts";
import type { Theme } from "../theme/theme.ts";
import {
	type Cell,
	currentUi,
	easeIO,
	hour24,
	INDENT,
	keepRedrawing,
	MIN_INNER_WIDTH,
	noticeColors,
	paintCells,
	reducedMotion,
	structuralView,
	textCells,
} from "./base.ts";

/** The members of the compaction component this module reads (the component keeps them private). */
interface CompactionView {
	message: CompactionSummaryMessage;
	expanded: boolean;
	markdownTheme: MarkdownTheme;
	markdownTransformers: readonly MarkdownTransformer[];
	messageId?: string;
	timestamp?: string;
	setBgFn(bgFn?: (text: string) => string): void;
}

/** 252284 -> "252 mil"; 1250000 -> "1,3 mi". */
export const formatThousands = (n: number): string =>
	n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\./, ",")} mi` : n >= 1e3 ? `${Math.round(n / 1e3)} mil` : String(n);

export function compactionParts(msg: CompactionSummaryMessage, key: string): string[] {
	const arrow = /^(?:dumb|linux)$/.test(process.env.TERM ?? "") || process.env.NYCODE_ASCII_ICONS === "1" ? "->" : "→";
	const tokenSummary = `${formatThousands(msg.tokensBefore)} ${arrow} ~${formatThousands(Math.ceil(msg.summary.length / 4))} tokens`;
	const createdAt = new Date(msg.timestamp);
	return ["compactado", tokenSummary, key, ...(!Number.isNaN(createdAt.getTime()) ? [hour24(createdAt)] : [])];
}

// A Map: a plain object would also answer for `constructor`, `toString` and other inherited keys.
const TITLE_TRANSLATIONS = new Map(
	Object.entries({
		Goal: "Objetivo",
		"Constraints & Preferences": "Restrições e preferências",
		Progress: "Progresso",
		Done: "Feito",
		"In Progress": "Em andamento",
		Blocked: "Bloqueado",
		"Key Decisions": "Decisões",
		"Next Steps": "Próximos passos",
		"Critical Context": "Contexto crítico",
	}),
);

/**
 * Translates `## Title` / `### Title` lines with an exact title match, line by line (linear time). Same output as the
 * former `/^(#{2,3}) (.+?)\s*$/gm` replace: a translated title drops its trailing whitespace and the blank lines after it.
 */
function translateTitles(s: string): string {
	const out: string[] = [];
	let skipBlank = false;
	for (const line of s.split("\n")) {
		if (skipBlank && line.trim() === "") continue;
		skipBlank = false;
		const m = /^(#{2,3}) (.+)$/.exec(line);
		const translated = m?.[2] === undefined ? undefined : TITLE_TRANSLATIONS.get(m[2].trimEnd());
		if (m?.[1] === undefined || !translated) {
			out.push(line);
			continue;
		}
		out.push(`${m[1]} ${translated}`);
		skipBlank = true;
	}
	return out.join("\n");
}

/** Standard summary titles in pt-BR; file lists become sections. Only the exact title is translated. */
export const translateSummary = (s: string): string =>
	translateTitles(s)
		.replace(/<read-files>\n?/g, "### Arquivos lidos\n")
		.replace(/<modified-files>\n?/g, "### Arquivos editados\n")
		.replace(/<\/(read|modified)-files>/g, "");

/** How much the compaction took out of the context, in integer % from 0 to 100 (~4 characters per token). */
export const compactedPercent = (msg: CompactionSummaryMessage): number =>
	msg.tokensBefore > 0
		? Math.max(0, Math.min(100, Math.round((1 - Math.ceil(msg.summary.length / 4) / msg.tokensBefore) * 100)))
		: 0;
export const COMPACTION_FADE_MS = 360;
export const BAR_CELLS = 20;
const bornAt = new WeakMap<object, number>(); // message -> fade start; the fresh one animates once, history is born ready

interface BarParts {
	title: string;
	pct: string;
	bar: Array<{ c: string; ok?: boolean }>;
	rest: string;
}

/** Centered `compactado  98% ▰▰▰▱  252 mil -> ~6 mil tokens · key · hour`; the line rises from the background in COMPACTION_FADE_MS. */
function barLine(t: Theme, msg: CompactionSummaryMessage, key: string, withBackground: boolean): Component {
	const [title = "", tokenSummary = "", ...end] = compactionParts(msg, key);
	const pct = compactedPercent(msg);
	const filled = Math.floor((BAR_CELLS * pct) / 100);
	const C = noticeColors(t);
	const createdAt = new Date(msg.timestamp).getTime();
	if (!bornAt.has(msg))
		bornAt.set(msg, !reducedMotion() && C && Date.now() - createdAt < 3000 ? performance.now() : -Infinity);
	const start = bornAt.get(msg) ?? -Infinity;
	const barParts = (withBar: boolean, n: number): BarParts => {
		const tail = [tokenSummary, ...end].slice(0, n);
		const bar = withBar
			? [{ c: " " }, ...Array.from({ length: BAR_CELLS }, (_, j) => ({ c: j < filled ? "▰" : "▱", ok: j < filled }))]
			: [];
		return { title, pct: `${pct}%`, bar, rest: tail.length ? `  ${tail.join(" · ")}` : "" };
	};
	const barWidth = (p: BarParts) => title.length + 2 + p.pct.length + p.bar.length + p.rest.length;
	return {
		invalidate() {},
		render(w: number): string[] {
			if (w < 1) return [];
			let p = barParts(true, 3);
			for (const [b, n] of [
				[true, 3],
				[true, 2],
				[true, 1],
				[true, 0],
				[false, 0],
			] as const) {
				p = barParts(b, n);
				if (barWidth(p) <= w) break;
			}
			const left = Math.max(0, Math.floor((w - barWidth(p)) / 2));
			if (!C) {
				const bar = p.bar.map((x) => (x.c === " " ? " " : t.fg(x.ok ? "success" : "borderMuted", x.c))).join("");
				return [
					" ".repeat(left) +
						t.fg("dim", `${title}  `) +
						t.fg("success", t.bold(p.pct)) +
						bar +
						t.fg("dim", p.rest),
				];
			}
			const cells: Cell[] = [
				...textCells(" ".repeat(left)),
				...textCells(`${title}  `, C.dim),
				...textCells(p.pct, C.ok, undefined, true),
				...p.bar.map((x): Cell => (x.c === " " ? { c: " " } : { c: x.c, f: x.ok ? C.ok : C.border })),
				...textCells(p.rest, C.dim),
			].slice(0, w);
			// Open box: the box paints customMessageBg on the whole line; unset cells would erase it, so each cell carries it.
			if (withBackground) {
				for (const x of cells) x.b ??= C.box;
				while (cells.length < w) cells.push({ c: " ", b: C.box });
			}
			const a = easeIO((performance.now() - start) / COMPACTION_FADE_MS);
			if (a < 1) keepRedrawing(currentUi(), start + COMPACTION_FADE_MS);
			const reopen = withBackground ? `\x1b[48;2;${C.box.join(";")}m` : "";
			return [(a <= 0 ? " ".repeat(w) : paintCells(cells, C, a)) + reopen];
		},
	};
}

/** Replaces the label/summary content of the compaction message with the bar line (and the pt-BR summary when expanded). */
export function compactionLine(content: { clear(): void; addChild(c: Component): void }, comp: object): void {
	const c = structuralView<CompactionView>(comp);
	const t = theme;
	content.clear();
	c.setBgFn(c.expanded ? (s) => t.bg("customMessageBg", s) : undefined);
	content.addChild(
		barLine(t, c.message, `${keyText("app.tools.expand")} ${c.expanded ? "fecha" : "abre"}`, c.expanded),
	);
	if (!c.expanded) return;
	const transform = createMarkdownTransform("summary", () => false, c.markdownTransformers, c.messageId, c.timestamp);
	const md = new Markdown(
		translateSummary(c.message.summary),
		0,
		0,
		c.markdownTheme,
		{ color: (s) => t.fg("customMessageText", s) },
		{ transform },
	);
	const border = `    ${t.fg("dim", "│")} `; // title column (indent + glyph + space), like the tools output
	content.addChild({
		invalidate: () => md.invalidate?.(),
		render: (w: number) =>
			md.render(Math.max(10, w - 6 - (w - 2 * INDENT >= MIN_INNER_WIDTH ? INDENT : 0))).map((l) => border + l),
	});
}
