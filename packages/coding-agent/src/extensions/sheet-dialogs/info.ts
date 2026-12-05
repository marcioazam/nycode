/**
 * Saídas informativas do Nycode (/context, /memory, /agents, /hooks) viram folha. parseInfo só casa
 * os formatos reais (Nycode 1.7.0); qualquer outro texto segue para o notify original.
 */

import { dirname } from "node:path";
import type { ExtensionUIContext } from "../../core/extensions/types.ts";
import { bar, type Line, MAX_ROWS, Sheet, type SheetModel, type ThemeLike } from "./sheet.ts";

const plain: ThemeLike = { fg: (_c, s) => s, bg: (_c, s) => s, bold: (s) => s };
const BAR_WIDTH = 30;

const abbrev = (dir: string, home: string) =>
	home && (dir === home || dir.startsWith(`${home}/`)) ? `~${dir.slice(home.length)}` : dir;
const num = (s: string) => Number(s.replace(/,/g, ""));
const brNum = (n: number) => n.toLocaleString("pt-BR");
const footer = (lines: Line[]) => (lines.length > MAX_ROWS ? "↑↓ rolar · esc fechar" : "esc fechar");

// context-usage/breakdown.ts CATEGORY_LABELS
const CONTEXT_BREAKDOWN_LABELS: Record<string, string> = {
	System: "Sistema",
	"Project docs": "Docs do projeto",
	Skills: "Skills",
	"Tools (built-in)": "Ferramentas (embutidas)",
	"Tools (MCP)": "Ferramentas (MCP)",
	"Tools (extensions)": "Ferramentas (extensões)",
	"User messages": "Mensagens do usuário",
	Assistant: "Assistente",
	Thinking: "Raciocínio",
	"Tool I/O": "E/S de ferramentas",
	"Compaction reserve": "Reserva de compactação",
};
const MAP_MODES: Record<string, string> = { window: "janela", fit: "ajuste" };

// context-usage.ts:19 formatContextUsage
function parseContext(lines: string[], t: ThemeLike): SheetModel | undefined {
	const used = /^ {2}Used: +([\d,]+) tokens(?: \(([\d.]+)%\))?$/.exec(lines[1] ?? "");
	const usedTokens = used?.[1];
	if (lines[0] !== "Context usage" || usedTokens === undefined) return undefined;
	const rows: Line[] = [];
	const usedPct = used?.[2];
	if (usedPct !== undefined)
		rows.push({
			kind: "text",
			text: `${bar(t, BAR_WIDTH, Number(usedPct))} ${Number(usedPct).toLocaleString("pt-BR", { minimumFractionDigits: 1 })}%`,
		});
	rows.push({ kind: "row", left: "Usado", right: `${brNum(num(usedTokens))} tokens` });
	const rest = lines.slice(2);
	const win = /^ {2}Window: +([\d,]+) tokens$/.exec(rest[0] ?? "");
	const free = /^ {2}Free: +([\d,]+) tokens$/.exec(rest[1] ?? "");
	if (free && !win) return undefined;
	const headerCount = win ? (free ? 2 : 1) : 0;
	if (win?.[1] !== undefined) rows.push({ kind: "row", left: "Janela", right: `${brNum(num(win[1]))} tokens` });
	if (free?.[1] !== undefined) rows.push({ kind: "row", left: "Livre", right: `${brNum(num(free[1]))} tokens` });
	for (const extraLine of rest.slice(headerCount)) {
		const map = /^ {2}Map \((window|fit)\): (\S+)$/.exec(extraLine);
		if (map?.[1] !== undefined && map[2] !== undefined && Object.hasOwn(MAP_MODES, map[1])) {
			rows.push({ kind: "text", text: `Mapa (${MAP_MODES[map[1]]}): ${map[2]}` });
			continue;
		}
		const legend = /^ {2}Legend: (.+)$/.exec(extraLine);
		if (legend?.[1] !== undefined) {
			rows.push({ kind: "text", text: legend[1] });
			continue;
		}
		const category = /^ {2}([^:]+): +([\d,]+) tokens$/.exec(extraLine);
		const catName = category?.[1];
		const catCount = category?.[2];
		const label =
			catName !== undefined && Object.hasOwn(CONTEXT_BREAKDOWN_LABELS, catName)
				? CONTEXT_BREAKDOWN_LABELS[catName]
				: undefined;
		if (catCount === undefined || label === undefined) return undefined;
		rows.push({ kind: "row", left: label, right: `${brNum(num(catCount))} tokens` });
	}
	return { title: "Contexto", lines: rows, footer: footer(rows) };
}

// memory.ts:579-587 showMemoryLocations
function parseMemory(lines: string[], home: string): SheetModel | undefined {
	const auto = /^ {2}Auto memory: (on|off)$/.exec(lines[1] ?? "");
	const idx = /^ {2}Index: +(\S.*)$/.exec(lines[3] ?? "");
	const idxPath = idx?.[1];
	const last = lines.at(-1) ?? "";
	if (
		lines[0] !== "Memory" ||
		!auto ||
		!/^ {2}Store: +\S/.test(lines[2] ?? "") ||
		idxPath === undefined ||
		!last.startsWith("Edit one with /memory edit")
	)
		return undefined;
	const files = [idxPath];
	for (const l of lines.slice(4, -1)) {
		const f = /^ {2}[^:]+(?:\([^)]*\))?: (\/\S.*)$/.exec(l);
		const rawPath = f?.[1];
		if (rawPath === undefined) return undefined;
		const target = rawPath.split(" -> ")[0];
		if (target === undefined) return undefined;
		files.push(target);
	}
	if (files.length < 2) return undefined;
	const rows: Line[] = files.map((f) => ({
		kind: "row",
		left: f.slice(f.lastIndexOf("/") + 1),
		right: abbrev(dirname(f), home),
	}));
	return {
		title: "Memória",
		right: auto[1] === "on" ? "● automática ligada" : "○ automática desligada",
		lines: rows,
		footer: footer(rows),
	};
}

const AGENT_GROUPS: Record<string, string> = {
	builtin: "Embutidos",
	user: "Seus",
	project: "Do projeto",
	plugin: "De plugins",
};
const AGENTS_HINT = "Add agents as markdown files under ~/.nycode/agent/agents (user) or .nycode/agents (project).";

// subagent/registry-text.ts:151 agentsListText
function parseAgents(message: string, home: string): SheetModel | undefined {
	if (!message.endsWith(`\n\n${AGENTS_HINT}`)) return undefined;
	const rows: Line[] = [];
	let n = 0;
	for (const l of message.slice(0, -AGENTS_HINT.length - 2).split("\n")) {
		const head = /^(builtin|plugin|user|project):$/.exec(l);
		const entry = /^ {2}(\S.*?) - (.+)$/.exec(l);
		if (head?.[1] !== undefined && Object.hasOwn(AGENT_GROUPS, head[1])) {
			const groupText = AGENT_GROUPS[head[1]];
			if (groupText !== undefined) rows.push({ kind: "group", text: groupText });
		} else if (entry?.[1] !== undefined && entry[2] !== undefined && rows.length) {
			n++;
			const p = entry[2];
			rows.push({ kind: "row", left: entry[1], right: p.includes("/") ? abbrev(dirname(p), home) : undefined });
		} else return undefined;
	}
	if (!n) return undefined;
	return { title: "Agentes", right: n === 1 ? "1 disponível" : `${n} disponíveis`, lines: rows, footer: footer(rows) };
}

// claude-hooks/config.ts:351 formatHooksSummary
function parseHooks(lines: string[]): SheetModel | undefined {
	const rows: Line[] = [];
	let n = 0;
	for (const l of lines) {
		const ev = /^(\S.*):$/.exec(l);
		const hook = /^ {2}\[(.*?)\] (.+)$/.exec(l);
		if (ev?.[1] !== undefined) rows.push({ kind: "group", text: ev[1] });
		else if (hook?.[1] !== undefined && hook[2] !== undefined && rows.length) {
			n++;
			const src = /^(.*\S) \(([^()\s]+)\)$/.exec(hook[2]);
			const what = (src?.[1] ?? hook[2]).replace(/^command: /, "");
			const matcher = hook[1] === ".*" || hook[1] === "*" ? "qualquer ferramenta" : hook[1];
			rows.push({ kind: "row", left: `${matcher} → ${what}`, right: src?.[2] });
		} else return undefined;
	}
	if (!n) return undefined;
	return { title: "Hooks", right: n === 1 ? "1 ativo" : `${n} ativos`, lines: rows, footer: footer(rows) };
}

/** Modelo da folha para um dos quatro formatos; undefined para o resto. `t` só pinta a barra do contexto. */
export function parseInfo(message: string, home: string, t: ThemeLike = plain): SheetModel | undefined {
	const lines = message.split("\n");
	return parseContext(lines, t) ?? parseMemory(lines, home) ?? parseAgents(message, home) ?? parseHooks(lines);
}

const MARK = Symbol.for("nycode.folha.notify");
export const OVERLAY = {
	overlay: true,
	overlayOptions: { anchor: "bottom-center", width: "100%", maxHeight: "70%" },
} as const;

type NotifyType = "info" | "warning" | "error";
type CustomOptions = Parameters<ExtensionUIContext["custom"]>[1];

export interface NotifyUI {
	notify?: (message: string, type?: NotifyType) => void;
	custom?: <T>(
		factory: (tui: { requestRender(): void }, theme: ThemeLike, keybindings: unknown, done: (v: T) => void) => Sheet,
		options?: CustomOptions,
	) => Promise<T>;
	[MARK]?: boolean;
}

export function installNotify(ui: NotifyUI | null | undefined, home: string): void {
	if (!ui || ui[MARK] || typeof ui.notify !== "function") return;
	const original = ui.notify.bind(ui);
	ui.notify = (message: string, type?: NotifyType) => {
		const fallback = () => original(message, type);
		if ((type !== undefined && type !== "info") || typeof ui.custom !== "function") return fallback();
		try {
			const initialModel = parseInfo(message, home);
			if (!initialModel) return fallback();
			const shown = ui.custom<string | undefined>(
				(tui, theme, _kb, done) =>
					new Sheet(theme, parseInfo(message, home, theme) ?? initialModel, done, () => tui.requestRender()),
				OVERLAY,
			);
			Promise.resolve(shown).catch(fallback);
		} catch {
			return fallback();
		}
	};
	ui[MARK] = true;
}
