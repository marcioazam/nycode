// Cause table and the plain-text formatters of the provider notices (contract shared with the avisos extension).

import type { Theme } from "../theme/theme.ts";
import type { fgAndBold } from "./base.ts";

type Fg = ReturnType<typeof fgAndBold>[0];
type Bold = ReturnType<typeof fgAndBold>[1];

export interface CauseInfo {
	label: string;
	title: string;
	action: string;
}
export type CauseId = "limite" | "conta" | "pedido" | "fora" | "rede" | "outro";

/** Cause table: single contract with the avisos extension (copy the texts literally). */
export const CAUSES: Record<CauseId, CauseInfo> = {
	limite: {
		label: "limite de uso do provedor",
		title: "O provedor está limitando o uso",
		action: "↑ traz o pedido de volta · /model troca de modelo",
	},
	conta: {
		label: "conta não reconhecida pelo provedor",
		title: "O provedor não reconheceu a sua conta",
		action: "/login entra de novo",
	},
	pedido: {
		label: "pedido recusado pelo provedor",
		title: "O provedor recusou o pedido",
		action: "↑ traz o pedido de volta · /bug relata ao Nycode",
	},
	fora: { label: "provedor fora do ar", title: "O provedor está fora do ar", action: "↑ traz o pedido de volta" },
	rede: {
		label: "sem conexão com o provedor",
		title: "Sem conexão com o provedor",
		action: "↑ traz o pedido de volta",
	},
	outro: { label: "falha no Nycode", title: "Algo falhou no Nycode", action: "/bug relata ao Nycode" },
};

const BY_STATUS: Record<string, CauseId> = {
	"429": "limite",
	"401": "conta",
	"403": "conta",
	"400": "pedido",
	"404": "pedido",
	"413": "pedido",
	"422": "pedido",
};
const KEYWORDS: Array<[CauseId, string[]]> = [
	// Provider texts without an HTTP status (Codex, Devin, Antigravity) must not fall to "outro" (falha no Nycode).
	["limite", ["rate_limit", "rate limit", "usage limit", "quota", "resource_exhausted"]],
	["conta", ["authentication", "unauthorized", "permission_error", "invalid_grant"]],
	["pedido", ["invalid_request", "invalid_argument", "terms of service", "rejected", "thin client"]],
	["fora", ["overloaded", "timed out", "timeout", "stalled", "temporarily unavailable", "server error"]],
	["rede", ["econnrefused", "econnreset", "enotfound", "etimedout", "fetch failed", "network", "socket"]],
];

export interface Cause extends CauseInfo {
	id: CauseId;
	code: string;
	message: string;
}

type Json = Record<string, unknown>;
const nonEmptyString = (v: unknown): string => (typeof v === "string" && v.trim() ? v.trim() : "");

function parseEmbeddedJson(s: string): Json | null {
	const i = s.indexOf("{");
	if (i < 0) return null;
	try {
		const j: unknown = JSON.parse(s.slice(i));
		return j && typeof j === "object" ? (j as Json) : null;
	} catch {
		return null;
	}
}

/** Classifies the error text (`Error: <status>: <json>` or free text): HTTP status first, then keywords. */
export function classifyCause(input: string | undefined): Cause {
	const original = String(input ?? "")
		.trim()
		.replace(/^error:\s*/i, "");
	const status = /^(\d{3})\b/.exec(original)?.[1] ?? "";
	const json = parseEmbeddedJson(original);
	const inner = json?.error && typeof json.error === "object" ? (json.error as Json) : json;
	const errorTypeOf = (o: Json | null): string =>
		nonEmptyString(o?.type) && o?.type !== "error" ? nonEmptyString(o?.type) : "";
	const errorType = errorTypeOf(inner) || errorTypeOf(json);
	const message =
		nonEmptyString(inner?.message) || nonEmptyString(json?.message) || nonEmptyString(json?.error) || original;
	const lower = original.toLowerCase();
	let id: CauseId | "" = BY_STATUS[status] ?? (/^5\d\d$/.test(status) ? "fora" : "");
	if (!id) id = KEYWORDS.find(([, ps]) => ps.some((p) => lower.includes(p)))?.[0] ?? "outro";
	return { id, ...CAUSES[id], code: [status, errorType].filter(Boolean).join(" "), message };
}

const suffix = (c: Cause) => (c.code ? ` · ${c.code}` : "");

/** Indicator line while waiting (the warning color comes from the indicator). */
export const retryLine = (
	errorText: string | undefined,
	attempt: number,
	max: number,
	seconds: number,
	key: string,
): string =>
	`${classifyCause(errorText).label} · nova tentativa em ${seconds}s · ${attempt} de ${max} · ${key === "escape" ? "esc" : key} cancela`;

/** Three-line block; `exhausted` when it came from an exhausted retry. No state icon in the chat: the title carries the error color. */
export function errorBlock(
	input: string | undefined,
	fg: Fg,
	bold: Bold,
	exhausted?: { attempts: number; seconds?: number | undefined },
): string[] {
	const c = classifyCause(input);
	const middle = exhausted
		? `Tentei ${exhausted.attempts} vezes${exhausted.seconds === undefined ? "" : ` em ${exhausted.seconds}s`} e parei.`
		: c.message;
	return [
		`${fg("error", bold(c.title))}${c.code ? ` ${fg("dim", `· ${c.code}`)}` : ""}`,
		`  ${middle}`,
		`  ${fg("dim", c.action)}`,
	];
}

export const warningText = (input: string | undefined, fg: Fg): string =>
	fg("warning", `${classifyCause(input).label}${suffix(classifyCause(input))}`);

export const STOP_ICON = "▪";
export const interruptedText = (fg: Fg, bold: Bold = (s) => s): string =>
	fg("error", process.env.NYCODE_ASCII_ICONS ? "" : `${STOP_ICON} `) +
	fg("error", bold("interrompido por você")) +
	fg("dim", " · o que já foi escrito ficou");
export const PULSE_MS = 1200;
export const cancelledRetriesText = (n: number, max: number, fg: Fg): string =>
	fg("dim", `novas tentativas canceladas por você · ${n} de ${max}`);

export type { Theme };
