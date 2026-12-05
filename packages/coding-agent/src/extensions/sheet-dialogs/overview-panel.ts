/** Comando /painel: visão geral do que está ligado; Enter leva o comando da linha ao campo de texto. */

import { basename } from "node:path";
import type { ExtensionUIContext } from "../../core/extensions/types.ts";
import { isBypassOn } from "../../core/permissions/bypass-state.ts";
import { sanitizarTextoPlano } from "../_shared/ui/a11y.ts";
import { OVERLAY } from "./info.ts";
import { bar, type Line, Sheet, type SheetModel, type ThemeLike } from "./sheet.ts";

export type PainelData = {
	model?: string;
	thinking?: string;
	usage?: { tokens: number | null; contextWindow: number; percent: number | null };
	bypass: boolean;
	trusted?: boolean;
	project: string;
};

const plain: ThemeLike = { fg: (_c, s) => s, bg: (_c, s) => s, bold: (s) => s };
const LABEL = 13;
const BAR_WIDTH = 20;

/** 4800 → 4,8k; 32000 → 32k; 1500000 → 1,5M. */
export function compact(n: number): string {
	const f = (v: number, u: string) => `${(Math.round(v * 10) / 10).toLocaleString("pt-BR")}${u}`;
	if (n >= 1e6) return f(n / 1e6, "M");
	if (n >= 1e3) return f(n / 1e3, "k");
	return String(n);
}

export function painelModel(d: PainelData, t: ThemeLike = plain): SheetModel {
	const row = (label: string, text: string, value: string): Line => ({
		kind: "row",
		left: `${label.padEnd(LABEL)}${text}`,
		right: value,
		value,
	});
	const lines: Line[] = [];
	const clean = (s: string) => sanitizarTextoPlano(s).replace(/[\r\n\t]+/g, " ");
	if (d.model) {
		const modelText = clean(d.model);
		const thinkingText = d.thinking ? clean(d.thinking) : "";
		lines.push(row("Modelo", thinkingText ? `${modelText} · raciocínio ${thinkingText}` : modelText, "/model"));
	}
	const u = d.usage;
	if (u && u.contextWindow > 0) {
		if (u.tokens === null) lines.push(row("Contexto", `janela de ${compact(u.contextWindow)}`, "/context"));
		else {
			const pct = u.percent === null ? "" : ` · ${Math.round(u.percent)}%`;
			const b = u.percent === null ? "" : `${bar(t, BAR_WIDTH, u.percent)}  `;
			lines.push(row("Contexto", `${b}${compact(u.tokens)} de ${compact(u.contextWindow)}${pct}`, "/context"));
		}
	}
	lines.push(row("Permissões", d.bypass ? "▲ bypass ligado: age sem perguntar" : "pergunta antes de agir", "/bypass"));
	if (d.trusted !== undefined)
		lines.push(
			row(
				"Confiança",
				d.trusted ? "✓ projeto confiável" : "▲ projeto não confiável · a configuração dele não carrega",
				"/trust",
			),
		);
	lines.push({ kind: "group", text: "Gerenciar" });
	for (const [label, cmd] of [
		["Memória", "/memory"],
		["MCP", "/mcp"],
		["Agentes", "/agents"],
		["Hooks", "/hooks"],
		["Ajustes", "/settings"],
	] as const) {
		lines.push(row(label, "", cmd));
	}
	return {
		title: "Visão geral",
		right: clean(d.project),
		lines,
		footer: "↑↓ escolher · ⏎ levar ao campo · esc fechar",
	};
}

const attempt = <T>(f: () => T): T | undefined => {
	try {
		return f();
	} catch {
		return undefined;
	}
};

export interface PainelContext {
	hasUI: boolean;
	cwd?: string;
	model?: { name?: string; id?: string; contextWindow?: number };
	getContextUsage?: () => { tokens?: number | null; contextWindow?: number; percent?: number | null } | undefined;
	isProjectTrusted?: () => boolean;
	ui: {
		custom: <T>(
			factory: (
				tui: { requestRender(): void },
				theme: ThemeLike,
				keybindings: unknown,
				done: (v: T) => void,
			) => Sheet,
			options?: Parameters<ExtensionUIContext["custom"]>[1],
		) => Promise<T>;
		setEditorText?: (text: string) => void;
	};
}

export interface PainelNycode {
	registerCommand: (
		name: string,
		options: { description: string; handler: (args: string, ctx: PainelContext) => Promise<void> },
	) => void;
	getThinkingLevel?: () => string | undefined;
}

export function registerPainel(nycode: PainelNycode): void {
	nycode.registerCommand("painel", {
		description: "Visão geral do que está ligado",
		handler: async (_args: string, ctx: PainelContext) => {
			if (!ctx.hasUI) return;
			const u = attempt(() => ctx.getContextUsage?.());
			const model = attempt(() => ctx.model?.name ?? ctx.model?.id);
			const thinking = attempt(() => nycode.getThinkingLevel?.());
			const trusted = attempt(() => ctx.isProjectTrusted?.());
			const data: PainelData = {
				...(model !== undefined ? { model } : {}),
				...(thinking !== undefined ? { thinking } : {}),
				...(u !== undefined
					? {
							usage: {
								tokens: u.tokens ?? null,
								contextWindow: u.contextWindow ?? ctx.model?.contextWindow ?? 0,
								percent: u.percent ?? null,
							},
						}
					: {}),
				bypass: isBypassOn(),
				...(trusted !== undefined ? { trusted } : {}),
				project: basename(ctx.cwd ?? ""),
			};
			const chosen = await ctx.ui.custom<string | undefined>(
				(tui, theme, _kb, done) => new Sheet(theme, painelModel(data, theme), done, () => tui.requestRender()),
				OVERLAY,
			);
			if (chosen !== undefined) ctx.ui.setEditorText?.(chosen);
		},
	});
}
