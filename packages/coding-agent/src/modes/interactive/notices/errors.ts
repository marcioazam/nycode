// Assistant error, interruption and retry notices: the hooks of the retry flow and of the assistant message.

import { type Component, Spacer, Text } from "@nycode/tui";
import { ThemedText } from "../components/widgets/themed-text.ts";
import type { Theme } from "../theme/theme.ts";
import {
	blend,
	currentUi,
	fgAndBold,
	fgRgb,
	hour24,
	INDENT,
	keepRedrawing,
	luminance,
	MIN_INNER_WIDTH,
	type NoticeHost,
	readGlobal,
	reducedMotion,
	structuralView,
	textWidth,
	writeGlobal,
} from "./base.ts";
import { cancelledRetriesText, classifyCause, errorBlock, interruptedText, PULSE_MS, warningText } from "./causes.ts";

type Render = (w: number) => readonly string[];
interface BlockRecord {
	container: { removeChild(c: Component): void };
	nodes: Component[];
	at: number;
	msg?: string;
}
export interface RetryEvent {
	attempt: number;
	maxAttempts: number;
	errorMessage?: string;
}
export interface RetryEndEvent {
	attempt: number;
	finalError?: string;
}

const WINDOW_MS = 2000; // retryStart/retryEnd follow the message_end that drew the error; older is another round
let abortedBlock: BlockRecord | undefined;
let lastBlock: BlockRecord | undefined;
let retry: { assistantError: string | undefined; max: number; t0: number } | undefined;

/** The error block of the last assistant message (read by the limit card to hide a red error it supersedes). */
export const lastErrorText = (): string | undefined => lastBlock?.msg;

/** Block with a background inside the chat margin: draws at w-2·pad and puts pad plain spaces on both sides. */
export const inMargin =
	(pad: number, render: Render): Render =>
	(w) => {
		if (!(pad > 0) || w - 2 * pad < MIN_INNER_WIDTH) return render(w);
		const m = " ".repeat(pad);
		return render(w - 2 * pad).map((l) => m + l + m);
	};
/** Inner padding of chat blocks: INDENT columns on both sides; `bg` paints the indent. */
export const withIndent =
	(bg: ((s: string) => string) | undefined, render: Render): Render =>
	(w) => {
		if (w - 2 * INDENT < MIN_INNER_WIDTH) return render(w);
		const r = bg ? bg(" ".repeat(INDENT)) : " ".repeat(INDENT);
		return render(w - 2 * INDENT).map((l) => r + l + (bg ? r : ""));
	};
export const errorBackground =
	(t: Theme): ((s: string) => string) =>
	(s) =>
		t.bg("toolErrorBg", s);
const withMargin = (txt: Text, pad: number, bg: (s: string) => string): Text => {
	txt.render = inMargin(pad, withIndent(bg, txt.render.bind(txt)));
	return txt;
};

/** Draws the assistant error (replaces `Error: ...`) and remembers the nodes so a new attempt can hide them. */
export function assistantError(container: NoticeHost["chatContainer"], t: Theme, msg: string, pad: number): void {
	const [fg, bold] = fgAndBold(t);
	const nodes = [
		new Spacer(1),
		withMargin(new Text(errorBlock(msg, fg, bold).join("\n"), pad, 1, errorBackground(t)), pad, errorBackground(t)),
	];
	for (const n of nodes) container.addChild(n);
	lastBlock = { container, nodes, at: Date.now(), msg };
}

/** Esc in the middle of the answer: a discreet red strip. An extension's own message is kept. */
export function interrupted(
	container: NoticeHost["chatContainer"],
	t: Theme,
	msg: string | undefined,
	pad: number,
): void {
	const isDefault =
		!msg || msg === "Operation aborted" || msg === "Request was aborted" || /^Aborted after \d+ retry/.test(msg);
	const line = isDefault
		? interruptedText(
				(c, s) => t.fg(c, s),
				(s) => t.bold(s),
			)
		: t.fg("error", msg);
	const nodes = [
		new Spacer(1),
		withMargin(interruptedStrip(new Text(line, 0, 0, errorBackground(t)), t, line), pad, errorBackground(t)),
	];
	for (const n of nodes) container.addChild(n);
	abortedBlock = { container, nodes, at: Date.now() };
}

/** One line on the error background: `linha` on the left, `esc · hour` dim on the right; pulses red twice when fresh. */
function interruptedStrip(txt: Text, t: Theme, line: string): Text {
	const rightText = `${t.fg("dim", `esc · ${hour24(Date.now())}`)} `;
	const bg = errorBackground(t);
	const base = txt.render.bind(txt);
	const start = performance.now();
	const color = fgRgb(t, "error");
	const open = t.getFgAnsi("error");
	const peak = color && blend(color, luminance(color) < 0.5 ? [255, 255, 255] : [0, 0, 0], 0.45);
	txt.render = (w) => {
		const g = w - textWidth(line) - textWidth(rightText);
		const ls =
			g >= 2
				? [bg(line + " ".repeat(g) + rightText)]
				: textWidth(line) <= w
					? [bg(line + " ".repeat(w - textWidth(line)))]
					: base(w);
		const ms = performance.now() - start;
		if (!color || !peak || reducedMotion() || ms >= PULSE_MS) return ls;
		keepRedrawing(currentUi(), start + PULSE_MS);
		const k = 0.5 - 0.5 * Math.cos((ms / (PULSE_MS / 2)) * 2 * Math.PI);
		return ls.map((l) => l.split(open).join(`\x1b[38;2;${blend(color, peak, k).join(";")}m`));
	};
	return txt;
}

/** Esc during the attempt: the proposal shows only the two cancel lines, so this turn's `interrompido` goes away. */
function hideAborted(): void {
	const a = abortedBlock;
	abortedBlock = undefined;
	if (a && Date.now() - a.at <= WINDOW_MS) for (const n of a.nodes) a.container.removeChild(n);
}

/** Removes the error block that was just drawn (another attempt follows, or the final block replaces it). */
export function hideLastError(): void {
	const u = lastBlock;
	lastBlock = undefined;
	if (u && Date.now() - u.at <= WINDOW_MS) for (const n of u.nodes) u.container.removeChild(n);
}

interface Diag {
	sev: number;
	fonte: string;
	tipo: string;
	msg: string;
	detalhe: string;
	quieto: boolean;
}
/** Reports to the diagnostics sink (if installed); display never breaks because of it. */
function diag(ev: Diag): void {
	try {
		readGlobal<(e: Diag) => void>(Symbol.for("nycode:diag"))?.(ev);
	} catch {
		// The sink is an optional external observer; display must never break because of it.
	}
}

/** auto_retry_start: hides the red error and keeps what the end of the sequence needs. */
export function retryStart(ev: RetryEvent): void {
	hideLastError();
	retry = {
		assistantError: ev.errorMessage,
		max: ev.maxAttempts,
		t0: ev.attempt === 1 || !retry ? Date.now() : retry.t0,
	};
	diag({
		sev: 13,
		fonte: "modelo",
		tipo: "retry",
		msg: classifyCause(ev.errorMessage).label,
		detalhe: `tentativa ${ev.attempt} de ${ev.maxAttempts}\n${ev.errorMessage ?? ""}`,
		quieto: true,
	});
}

/** auto_retry_end without success: cancelled by you (2 lines) or exhausted (3-line block). */
export function retryEnd(host: object, ev: RetryEndEvent, t: Theme): void {
	hideLastError();
	const h = structuralView<NoticeHost>(host);
	const [fg, bold] = fgAndBold(t);
	const add = (fn: () => string) => h.chatContainer.addChild(new ThemedText(fn, h.outputPad, 0));
	h.chatContainer.addChild(new Spacer(1));
	const r = retry; // ThemedText evaluates the function on every render: do not read `retry`, zeroed below
	if (ev.finalError === "Retry cancelled") {
		// agent_settled does not say it was you (aborted=false): the notify extension reads this mark.
		writeGlobal(Symbol.for("nycode:retry-cancelado"), Date.now());
		hideAborted();
		if (r) add(() => warningText(r.assistantError, fg));
		add(() => cancelledRetriesText(ev.attempt, r?.max ?? ev.attempt, fg));
	} else {
		diag({
			sev: 17,
			fonte: "modelo",
			tipo: "retry-esgotado",
			msg: classifyCause(ev.finalError || "Unknown error").label,
			detalhe: `${ev.attempt} tentativas\n${ev.finalError ?? ""}`,
			quieto: true,
		});
		const seconds = r ? Math.round((Date.now() - r.t0) / 1000) : undefined;
		const lines = errorBlock(ev.finalError || "Unknown error", fg, bold, { attempts: ev.attempt, seconds }).join(
			"\n",
		);
		add(() => lines);
	}
	retry = undefined;
}
