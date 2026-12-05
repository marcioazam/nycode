/** Rendering of the question overlay (options list, detail panel, editor) and of the result block in the chat. */

import { type Editor, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@nycode/tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { sanitizarTextoPlano } from "../_shared/ui/a11y.ts";
import {
	batchHeader,
	type EditKind,
	isRecommended,
	navFooter,
	type Tab,
	tabsLine,
} from "../_shared/ui/question-nav.ts";
import { type DisplayOption, matchMultiSelectIndices } from "./types.ts";

const safeLine = (s: string): string => sanitizarTextoPlano(s).replace(/[\t\n]+/g, " ");
const safeText = (s: string): string => sanitizarTextoPlano(s).replace(/\t/g, " ");

function checkbox(checked: boolean | undefined): string {
	if (checked === undefined) return "";
	return checked ? "[x] " : "[ ] ";
}

/** Shown in the overlay in place of the free-text option's label; the label itself
 * stays the logic value (`isOther` is what the code keys on). */
const OTHER_LABEL = "Outra resposta…";

/** A trailing "(…)" in a label (e.g. "(Recomendado · ~80%)") is shown as a dim tag after it, not as part of the label. */
const LABEL_TAG = /^(.*\S)\s*\(([^()]*)\)\s*$/;
const tagOf = (text: string): string => text.toLowerCase().replaceAll("recomendado", "recomendada");

/** Question icon: two speech bubbles where a Nerd Font is known to render (kitty or NYCODE_NERD_FONT=1; ASCII request wins), else `?`. */
export const questionGlyph = (env: Record<string, string | undefined> = process.env): string => {
	const ascii = Boolean(env.NYCODE_ASCII_ICONS) || env.TERM === "dumb" || env.TERM === "linux";
	return !ascii && (env.NYCODE_NERD_FONT === "1" || env.TERM === "xterm-kitty" || Boolean(env.KITTY_WINDOW_ID))
		? "\ueac7"
		: "?";
};
/** Space after the glyph: kitty draws a Nerd Font icon over the following cell, so there it takes two to keep a gap. */
const glyphGap = (env: Record<string, string | undefined>): string => {
	const ascii = Boolean(env.NYCODE_ASCII_ICONS) || env.TERM === "dumb" || env.TERM === "linux";
	return !ascii && (env.TERM === "xterm-kitty" || Boolean(env.KITTY_WINDOW_ID)) ? "  " : " ";
};

export interface QuestionView {
	width: number;
	question: string;
	header?: string | undefined;
	options: DisplayOption[];
	optionIndex: number;
	editMode: boolean;
	multiSelect: boolean;
	checked: boolean[];
	editor: Editor;
	theme: Theme;
	/** Claude: "You see a countdown for the last 20 seconds." Undefined the rest of
	 * the idle window, and always when there is no configured timeout at all. */
	countdownSeconds?: number | undefined;
	/** Batch of questions: tabs in the header and the ←→ footer hint. */
	batch?: { tabs: Tab[]; current: number } | undefined;
	/** `e` toggle: every option's description instead of the focused one's. */
	expanded?: boolean | undefined;
	/** What the editor is for; free text when unset. */
	editKind?: EditKind | undefined;
	/** The row of the answer already confirmed (a revisited batch question): green with ✔. */
	confirmed?: number | undefined;
	/** Collapsed to one line while the user scrolls the transcript; the key that expands it again. */
	collapsed?: { key: string } | undefined;
}

/** How a focused option's preview is placed: beside the options from 100 columns, under them below that. */
export type PreviewLayoutMode = "side-by-side" | "stacked";
const SIDE_BY_SIDE_MIN_WIDTH = 100;
const PREVIEW_MAX_ROWS = 12;

/** The preview layout for `width`, or undefined when no option has a preview. */
export function previewLayout(width: number, options: readonly DisplayOption[]): PreviewLayoutMode | undefined {
	if (!options.some((o) => o.preview)) return undefined;
	return width >= SIDE_BY_SIDE_MIN_WIDTH ? "side-by-side" : "stacked";
}

/** The focused option's preview as rows of `width`, padded to the tallest preview so the dialog does not jump. */
function previewRows(options: readonly DisplayOption[], index: number, width: number): string[] {
	const panels = options.map((o) =>
		o.preview ? wrapTextWithAnsi(safeText(o.preview), Math.max(1, width)).slice(0, PREVIEW_MAX_ROWS) : [],
	);
	const height = Math.max(0, ...panels.map((p) => p.length));
	const rows = panels[index] ?? [];
	return Array.from({ length: height }, (_, r) => rows[r] ?? "");
}

export function buildQuestionLines(view: QuestionView): string[] {
	const {
		question,
		header,
		options,
		optionIndex,
		editMode,
		multiSelect,
		checked,
		editor,
		theme,
		countdownSeconds,
		batch,
		expanded,
		editKind = "free",
		confirmed,
	} = view;
	const width = Math.max(0, Math.floor(view.width));
	const lines: string[] = [];
	const add = (s: string) => lines.push(truncateToWidth(s, width));
	if (view.collapsed) {
		add(theme.fg("accent", "─".repeat(width)));
		add(
			` ${theme.fg("accent", questionGlyph())} ${theme.fg("text", safeLine(question))}${theme.fg("dim", ` · ${view.collapsed.key} expande`)}`,
		);
		return lines;
	}
	const layout = previewLayout(width, options);
	// side by side: the options take the left 45%, the preview the rest after a 3-column divider
	const rowWidth = layout === "side-by-side" ? Math.floor(width * 0.45) : width;
	const optionRows: string[] = [];

	// Variant B: a short numbered list (title only), the recommended option marked with a star at the
	// right, and a detail panel with the full description of the focused option only. The panel keeps the height of
	// the tallest description so the dialog does not jump while moving. Nothing is cut with "...".
	const wrapped = (text: string, indent: string): string[] =>
		wrapTextWithAnsi(text, Math.max(1, width - indent.length)).map((row) => indent + row);
	const kind = theme.fg("dim", multiSelect ? "escolha um ou mais" : "escolha uma");
	const safeHeader = header ? safeLine(header) : "";
	const title = ` ${theme.fg("accent", questionGlyph())}${glyphGap(process.env)}${theme.bold("pergunta")}${safeHeader && !batch ? theme.fg("dim", ` · ${safeHeader}`) : ""}`;
	add(theme.fg("accent", "─".repeat(width)));
	if (batch)
		for (const row of batchHeader(
			title,
			tabsLine(
				batch.tabs.map((tab) => ({ ...tab, label: safeLine(tab.label) })),
				batch.current,
				theme,
			),
			theme.fg(
				"dim",
				`${batch.current + 1}/${batch.tabs.length} · ${multiSelect ? "escolha um ou mais" : "escolha uma"}`,
			),
			width,
		))
			add(row);
	else add(`${title}${" ".repeat(Math.max(2, width - visibleWidth(title) - visibleWidth(kind) - 1))}${kind}`);
	for (const row of wrapped(safeText(question), " ")) lines.push(theme.fg("text", row));
	lines.push("");

	const parts = options.map((opt) => {
		const rawLabel = safeLine(opt.label);
		const m = opt.isOther === true ? null : LABEL_TAG.exec(rawLabel);
		const matchedLabel = m?.[1];
		const matchedTag = m?.[2];
		return {
			label: opt.isOther === true ? OTHER_LABEL : (matchedLabel ?? rawLabel),
			tag: matchedTag !== undefined ? tagOf(matchedTag) : "",
		};
	});
	const anyDescription = options.some((o) => o.description);
	for (let i = 0; i < options.length; i++) {
		const opt = options[i];
		const part = parts[i];
		if (!opt || !part) continue;
		const focus = i === optionIndex;
		const box = multiSelect && opt.isOther !== true && opt.isChat !== true ? checkbox(checked[i]) : "";
		const edit = opt.isOther === true && editMode && editKind === "free" ? " ✎" : "";
		const tag = part.tag
			? part.tag.startsWith("recomendada")
				? theme.fg("syntaxType", `★ ${part.tag}`)
				: theme.fg("dim", part.tag)
			: "";
		const done = i === confirmed;
		const label = `${box}${part.label}${edit}${done ? " ✔" : ""}`;
		const tone = done ? "success" : "accent";
		const head = ` ${focus ? theme.fg(tone, theme.bold(`❯ ${i + 1}`)) : `  ${theme.fg("dim", String(i + 1))}`}  ${focus ? theme.fg(tone, theme.bold(label)) : theme.fg(done ? "success" : "text", label)}`;
		const left = head;
		const row = truncateToWidth(
			tag ? `${left}${" ".repeat(Math.max(2, rowWidth - visibleWidth(left) - visibleWidth(tag) - 1))}${tag}` : left,
			rowWidth,
		);
		// Recommended option: system-palette cyan (theme token syntaxType = vars.cyan) on the bluish toolPendingBg across the whole row, focused or not. A reset inside the
		// row (truncation closes colors) would drop it, so it is reopened.
		const paint =
			part.tag.startsWith("recomendada") && typeof theme.bg === "function"
				? (x: string) => theme.bg("toolPendingBg", x)
				: undefined;
		if (!paint) optionRows.push(row);
		else {
			const open = paint("\u0000").split("\u0000")[0] ?? "";
			optionRows.push(
				paint(
					row.replace(/\x1b\[(?:0|49)?m/g, (m) => m + open) +
						" ".repeat(Math.max(0, rowWidth - visibleWidth(row))),
				),
			);
		}
	}
	if (layout === "side-by-side") {
		const preview = previewRows(options, optionIndex, width - rowWidth - 3);
		for (let r = 0; r < Math.max(optionRows.length, preview.length); r++) {
			const left = optionRows[r] ?? "";
			const gap = " ".repeat(Math.max(0, rowWidth - visibleWidth(left)));
			add(`${left}${gap}${theme.fg("dim", " │ ")}${theme.fg("text", preview[r] ?? "")}`);
		}
	} else {
		lines.push(...optionRows);
	}
	if (layout === "stacked") {
		lines.push("");
		add(` ${theme.fg("dim", "─── preview ")}${theme.fg("dim", "─".repeat(Math.max(0, width - 14)))}`);
		for (const row of previewRows(options, optionIndex, width - 1)) lines.push(theme.fg("text", ` ${row}`));
	}

	if (anyDescription && expanded) {
		for (let i = 0; i < options.length; i++) {
			const opt = options[i];
			const part = parts[i];
			if (!opt?.description || !part) continue;
			lines.push("");
			add(` ${theme.fg("accent", part.label)}`);
			for (const row of wrapped(safeText(opt.description), " ")) lines.push(theme.fg("text", row));
		}
	} else if (anyDescription) {
		const panels = options.map((o) => (o.description ? wrapped(safeText(o.description), " ") : []));
		const height = Math.max(0, ...panels.map((p) => p.length));
		const name = parts[optionIndex]?.label ?? "";
		lines.push("");
		add(
			` ${theme.fg("dim", "─── ")}${theme.fg("accent", name)} ${theme.fg("dim", "─".repeat(Math.max(0, width - visibleWidth(name) - 7)))}`,
		);
		const rows = panels[optionIndex] ?? [];
		for (let r = 0; r < height; r++) {
			const row = rows[r];
			lines.push(row !== undefined ? theme.fg("text", row) : "");
		}
	}

	if (editMode) {
		lines.push("");
		add(
			theme.fg(
				"muted",
				editKind === "free" ? " Sua resposta:" : editKind === "note" ? " Nota (opcional):" : " Motivo (opcional):",
			),
		);
		for (const line of editor.render(Math.max(1, width - 2))) {
			add(` ${line}`);
		}
	}

	lines.push("");
	add(
		theme.fg(
			"dim",
			editMode
				? " ⏎ envia · esc sai"
				: navFooter({
						multi: multiSelect,
						count: options.length,
						batch: batch !== undefined,
						rec: options.some(isRecommended),
						width,
					}),
		),
	);
	if (countdownSeconds !== undefined) {
		add(theme.fg("warning", ` Auto-continuing in ${countdownSeconds}s if idle · press any key to stay`));
	}
	add(theme.fg("accent", "─".repeat(width)));

	return lines;
}

/** One option row: a trailing "(…)" in the label moves after it, dim, lowercase, no parentheses. */
function optionRow(label: string, mark: "on" | "off" | "pending", theme: Theme): string {
	const safe = safeLine(label);
	const m = LABEL_TAG.exec(safe);
	const text = m?.[1] ?? safe;
	const suffix = m?.[2] !== undefined ? `  ${theme.fg("dim", tagOf(m[2]))}` : "";
	if (mark === "on") return `  ${theme.fg("success", "●")} ${theme.fg("text", text)}${suffix}`;
	const tone = mark === "pending" ? "muted" : "dim";
	return `  ${theme.fg(tone, "○")} ${theme.fg(tone, text)}${suffix}`;
}

export interface QuestionView1 {
	question: string;
	header?: string | undefined;
	labels: string[];
	multiSelect?: boolean | undefined;
	/** Undefined while awaiting the answer; null when cancelled. */
	answer?: string | null | undefined;
	wasCustom?: boolean | undefined;
	timedOut?: boolean | undefined;
	skipped?: boolean | undefined;
	delegated?: boolean | undefined;
	note?: string | undefined;
	pending?: boolean | undefined;
	chat?: boolean | undefined;
	selectedIndices?: number[] | undefined;
}

/** Result block of one question (variant A): state + icon + title + ANSWER on the header, the question below behind a
 * rail; the option list only when expanded. `hint` is the expand key text. */
function questionBlock(v: QuestionView1, theme: Theme, expanded: boolean, hint: string): string[] {
	// Fixed title; the model's short label (header) follows, dimmed: alone it reads as a stray word.
	const header = v.header ? safeLine(v.header) : "";
	const title = theme.fg("toolTitle", theme.bold("pergunta")) + (header ? ` ${theme.fg("dim", `· ${header}`)}` : "");
	const rawAnswer = v.answer ?? "";
	const answer = safeLine(rawAnswer);
	const note = v.note ? safeLine(v.note) : "";
	const cancelled = v.answer === null;
	const failed = cancelled || (v.timedOut === true && rawAnswer === "");
	const shown = v.wasCustom || v.multiSelect ? answer : (LABEL_TAG.exec(answer)?.[1] ?? answer);
	const outcome = v.chat
		? theme.fg("warning", "quer conversar sobre a pergunta")
		: v.skipped
			? `${theme.fg("dim", "↷ pulada")} ${theme.fg("dim", "· o agente decide")}`
			: v.delegated
				? `${theme.fg("accent", "decide você")}${note ? theme.fg("dim", ` · ${note}`) : ""}`
				: v.pending
					? `${theme.fg("dim", "não respondida")}`
					: cancelled
						? `${theme.fg("warning", "cancelada")} ${theme.fg("dim", "· sem resposta")}`
						: failed
							? `${theme.fg("warning", "tempo esgotado")} ${theme.fg("dim", "· seguiu sem resposta")}`
							: theme.fg("success", shown) + (note ? theme.fg("dim", ` · nota: ${note}`) : "");
	// No state icon in chat: the answer color conveys state; two leading spaces align the icon with the tool column.
	const state = v.answer === undefined ? "" : "  ";
	const rail = theme.fg("dim", "│");
	const asked = safeText(v.question)
		.split("\n")
		.map((row) => `${rail} ${theme.fg("muted", row)}`);
	const lastAsked = asked.at(-1);
	if (lastAsked !== undefined) {
		asked[asked.length - 1] = lastAsked + theme.fg("dim", ` · ${hint} ${expanded ? "fecha" : "abre"}`);
	}
	const lines = [
		`${state}${theme.fg("accent", questionGlyph())}${glyphGap(process.env)}${title}  ${outcome}`,
		...asked,
	];
	if (!expanded) return lines;
	const selectedSet =
		!failed && !v.wasCustom && v.multiSelect
			? v.selectedIndices !== undefined
				? new Set(v.selectedIndices)
				: matchMultiSelectIndices(v.labels, rawAnswer)
			: undefined;
	for (let i = 0; i < v.labels.length; i++) {
		const label = v.labels[i];
		if (label === undefined) continue;
		const hit = failed || v.wasCustom ? false : selectedSet !== undefined ? selectedSet.has(i) : rawAnswer === label;
		lines.push(`${rail} ${optionRow(label, hit ? "on" : "off", theme).trimStart()}`);
	}
	if (v.wasCustom && !failed) lines.push(`${rail} ${theme.fg("success", "●")} ${theme.fg("text", answer)}`);
	return lines;
}

export const blocks = (views: QuestionView1[], theme: Theme, expanded: boolean, hint: string): Text =>
	new Text(views.map((v) => questionBlock(v, theme, expanded, hint).join("\n")).join("\n\n"), 0, 0);
