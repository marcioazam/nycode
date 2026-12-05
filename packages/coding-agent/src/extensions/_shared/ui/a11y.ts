/**
 * Accessibility: NO_COLOR (no-color.org) selects the mono theme; `movimento()` is the single
 * animation policy (Wave 10, P01): normal, reduced (no sweeps; short color swap only), or off
 * (static text). The built-in colorless header and disabled logo click under NO_COLOR live in
 * core (K10, interactive-mode.ts), not this extension.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "../../../config.ts";
import type { ExtensionAPI } from "../../../core/extensions/types.ts";
import { resolveNycodeSettings } from "../../../core/settings/settings-nycode.ts";
import { escapeBidiControls } from "../../../text/ansi.ts";
import { stripHiddenHtmlComments } from "../../../text/sanitize-invisible.ts";
import { atomicWriteFileSync } from "../util/atomic-write.ts";
import { errorMessage, isRecord } from "../util/values.ts";

/** Single spinner (cli-spinners 'dots', 80 ms), used by working.ts; terminal title does not animate. */
export const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

type Env = Record<string, string | undefined>;

export const noColor = (env: Env = process.env): boolean => (env.NO_COLOR ?? "") !== "";

const SEQ_TERMINAL =
	/\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[P^_][^\u001b]*\u001b\\|\[[0-9:;<=>?]*[ -/]*[@-~])/g;
/** Display text from untrusted sources: strip OSC, DCS, and C0/C1 and escape bidi controls.
 * SGR (`\x1b[...m`) is kept because code highlighting is our own. */
export const sanitizarExibicao = (texto: string): string =>
	escapeBidiControls(
		String(texto)
			.replace(SEQ_TERMINAL, (seq) => (seq.startsWith("\u001b[") && seq.endsWith("m") ? seq : ""))
			.replace(/\u001b(?!\[[0-9:;<=>?]*m)/g, "")
			.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f\u007f-\u009f]/g, ""),
	);

/** Strip hidden HTML comments outside code blocks and apply display sanitization. */
export const sanitizarTextoMarkdown = (texto: string): string => sanitizarExibicao(stripHiddenHtmlComments(texto));

const SEQ_TERMINAL_TODAS =
	/\u001b(?:\][^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)|[P^_X][^\u001b\u009c]*(?:\u001b\\|\u009c)|\[[0-9:;<=>?]*[ -/]*[@-~])|\u009b[0-9:;<=>?]*[ -/]*[@-~]|\u009d[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)/g;
/** Plain text from untrusted sources: strip all terminal escape sequences (incl. SGR, OSC, DCS, C1)
 * and C0/C1/DEL, escape bidi controls, keeping only `\t` and `\n`. */
export const sanitizarTextoPlano = (texto: string): string =>
	escapeBidiControls(
		String(texto)
			.replace(SEQ_TERMINAL_TODAS, "")
			.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ""),
	);

export const MOVIMENTOS = ["normal", "reduzido", "desligado"] as const;
export type Movimento = (typeof MOVIMENTOS)[number];
// Each extension has its own module copy (uncached jiti): user choice lives on globalThis.
const CHAVE = Symbol.for("nycode:movimento");
const nivel = (v: unknown): number => (v === "desligado" ? 2 : v === "reduzido" ? 1 : 0);
/** Saved `movimento` key (ui-state.json via /movimento, or settings.json); invalid values fall back to `normal`. */
export const definirMovimento = (v: unknown): void => {
	(globalThis as Record<symbol, unknown>)[CHAVE] = MOVIMENTOS[nivel(v)] ?? "normal";
};
const ligada = (v: string | undefined): boolean => v !== undefined && v !== "" && v !== "0" && v !== "false";
/** Effective motion level: the strictest of environment (TERM=dumb and NO_PROGRESS disable;
 * NYCODE_REDUCED_MOTION and TERM=linux reduce) and the saved setting. */
export const movimento = (
	env: Env = process.env,
	chave: unknown = (globalThis as Record<symbol, unknown>)[CHAVE],
): Movimento => {
	const amb =
		env.TERM === "dumb" || (env.NO_PROGRESS ?? "") !== ""
			? 2
			: ligada(env.NYCODE_REDUCED_MOTION) || env.TERM === "linux"
				? 1
				: 0;
	return MOVIMENTOS[Math.max(amb, nivel(chave))] ?? "normal";
};
/** Reduced or disabled motion, or terminal.reducedMotion (env NYCODE_REDUCED_MOTION > settings.json). */
export const reducedMotion = (nycode: ExtensionAPI, env: Env = process.env): boolean =>
	resolveNycodeSettings(nycode.getSettings(), env).terminal.reducedMotion || movimento(env) !== "normal";

const agentDir = () => getAgentDir();
const uiState = () => process.env.NYCODE_UI_STATE || join(agentDir(), "ui-state.json"); // same file as STATE_PATH in ui/editor.ts
const lerJson = (p: string): Record<string, unknown> => {
	try {
		const v: unknown = JSON.parse(readFileSync(p, "utf8"));
		return isRecord(v) ? v : {};
	} catch {
		return {};
	}
};
/** User interface state (ui-state.json): read and merge without dropping sibling keys. */
export const lerEstado = (): Record<string, unknown> => lerJson(uiState());
export const gravarEstado = (patch: Record<string, unknown>): void => {
	const target = uiState();
	mkdirSync(dirname(target), { recursive: true });
	atomicWriteFileSync(target, `${JSON.stringify({ ...lerJson(target), ...patch }, null, 2)}\n`);
};
/** Saved key: /movimento (ui-state.json) overrides settings.json; missing defaults to normal. */
export const movimentoSalvo = (): unknown =>
	lerJson(uiState()).movimento ?? lerJson(join(agentDir(), "settings.json")).movimento;

interface WorkingIndicatorUi {
	theme?: { fg?: (color: "accent", text: string) => string };
	setWorkingIndicator: (options: { frames: string[]; intervalMs?: number }) => void;
}

const indicador = (ui: WorkingIndicatorUi): void => {
	ui.setWorkingIndicator(
		movimento() === "normal"
			? { frames: FRAMES.map((f) => ui.theme?.fg?.("accent", f) ?? f), intervalMs: 80 }
			: { frames: ["●"] },
	);
};

export default function (nycode: ExtensionAPI) {
	nycode.registerCommand?.("movimento", {
		description: "Movimento da interface: normal, reduzido (sem varredura) ou desligado (texto fixo)",
		getArgumentCompletions: (p: string) =>
			MOVIMENTOS.filter((m) => m.startsWith(p.trim())).map((m) => ({ value: m, label: m })),
		handler: async (args, ctx) => {
			const pedido = args.trim();
			if (!pedido)
				return ctx.ui.notify(`Movimento: ${movimento()} (uso: /movimento ${MOVIMENTOS.join("|")})`, "info");
			if (!(MOVIMENTOS as readonly string[]).includes(pedido))
				return ctx.ui.notify(`Movimento desconhecido: ${pedido} (use ${MOVIMENTOS.join(", ")})`, "warning");
			definirMovimento(pedido);
			try {
				gravarEstado({ movimento: pedido });
			} catch (e) {
				ctx.ui.notify(`ui-state.json não gravado: ${errorMessage(e)}`, "warning");
			}
			indicador(ctx.ui);
			const ef = movimento();
			ctx.ui.notify(
				ef === pedido ? `Movimento: ${ef}` : `Movimento: ${ef} (o ambiente pede ${ef}; ${pedido} fica salvo)`,
				"info",
			);
		},
	});
	nycode.on("session_start", (_event, ctx) => {
		definirMovimento(movimentoSalvo());
		if (!ctx.hasUI) return;
		if (noColor()) {
			// Pass the theme object, not its name: setTheme(name) persists `theme` in settings.json and strips color from future sessions.
			const mono = ctx.ui.getTheme("mono");
			const r = mono ? ctx.ui.setTheme(mono) : { success: false, error: "tema não encontrado" };
			if (!r.success) ctx.ui.notify(`NO_COLOR: tema mono indisponível (${r.error ?? "erro"})`, "warning");
		}
		if (movimento() !== "normal") ctx.ui.setWorkingIndicator({ frames: ["●"] });
	});
}
