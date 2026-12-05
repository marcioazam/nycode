/**
 * /copy-pick (de `/copy <args>`; `/copy` sem argumentos segue nativo): N-ésima resposta, texto, seletor de blocos.
 * Extração de blocos própria (autocontida: o layout instalado usa symlinks por arquivo; dev-commands/copy-code.ts tem a mesma regra para /copy-code).
 */

import { copyToClipboard } from "../../../../clipboard/clipboard.ts";
import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";
import { echo } from "../../interface/controls.ts";

export interface Block {
	lang: string;
	code: string;
}

export function assistantTexts(branch: readonly unknown[]): string[] {
	const out: string[] = [];
	for (const raw of branch) {
		if (!raw || typeof raw !== "object" || Reflect.get(raw, "type") !== "message") continue;
		const msg: unknown = Reflect.get(raw, "message");
		if (!msg || typeof msg !== "object" || Reflect.get(msg, "role") !== "assistant") continue;
		const c: unknown = Reflect.get(msg, "content");
		if (typeof c === "string") {
			out.push(c);
		} else if (Array.isArray(c)) {
			const parts: string[] = [];
			for (const p of c) {
				if (p && typeof p === "object" && Reflect.get(p, "type") === "text") {
					const text: unknown = Reflect.get(p, "text");
					parts.push(typeof text === "string" ? text : "");
				}
			}
			out.push(parts.join("\n"));
		} else {
			out.push("");
		}
	}
	return out;
}

/** Closing fence: up to 3 spaces, a run of the opening character at least as long, then only whitespace. */
const isClosingFence = (line: string, ch: string, len: number): boolean => {
	const run = /^ {0,3}(`+|~+)\s*$/.exec(line)?.[1];
	return run !== undefined && run[0] === ch && run.length >= len;
};

export function blocksOf(text: string): Block[] {
	const blocks: Block[] = [];
	let open: { ch: string; len: number; lang: string; lines: string[] } | undefined;
	for (const line of text.split("\n")) {
		if (!open) {
			const m = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
			const fence = m?.[1];
			const ch = fence?.[0];
			if (fence !== undefined && ch !== undefined) {
				open = { ch, len: fence.length, lang: m?.[2] ?? "", lines: [] };
			}
		} else if (isClosingFence(line, open.ch, open.len)) {
			blocks.push({ lang: open.lang, code: open.lines.join("\n") });
			open = undefined;
		} else open.lines.push(line);
	}
	if (open) blocks.push({ lang: open.lang, code: open.lines.join("\n") });
	return blocks;
}

export type CopyContext = Pick<ExtensionCommandContext, "ui" | "hasUI"> & {
	sessionManager: { getBranch(): readonly unknown[] };
};
export type Copier = (text: string) => Promise<void>;
const defaultCopy: Copier = (t) => copyToClipboard(t);
const label = (b: Block, i: number) =>
	`${i + 1} · ${b.lang || "texto"} · ${(b.code.split("\n")[0] ?? "").slice(0, 40)}`;

export async function copyCommand(args: string, ctx: CopyContext, copy: Copier = defaultCopy): Promise<void> {
	const [first = "", second] = args.trim().split(/\s+/).filter(Boolean);
	const mode = first === "text" || first === "blocks" ? first : "nth";
	const nArg = mode === "nth" ? first : second;
	const n = nArg === undefined || nArg === "" ? 1 : Number(nArg);
	const texts = assistantTexts(ctx.sessionManager.getBranch());
	if (!texts.length) return ctx.ui.notify("Nenhuma resposta do assistente nesta conversa.", "info");
	if (!Number.isInteger(n) || n < 1 || n > texts.length)
		return ctx.ui.notify(
			`N inválido "${echo(nArg ?? "", 60)}". Use 1 a ${texts.length} (1 = a mais recente). Uso: /copy [N] | /copy text [N] | /copy blocks [N]`,
			"error",
		);
	const text = texts[texts.length - n];
	if (text === undefined) return;
	let out = text;
	if (mode === "blocks") {
		const blocks = blocksOf(text);
		const firstBlock = blocks[0];
		if (!firstBlock) return ctx.ui.notify("Essa resposta não tem blocos de código.", "info");
		if (blocks.length === 1) out = firstBlock.code;
		else if (!ctx.hasUI)
			return ctx.ui.notify(`Vários blocos; use /copy blocks com UI:\n${blocks.map(label).join("\n")}`, "info");
		else {
			const labels = blocks.map(label);
			const pick = await ctx.ui.select("Copiar qual bloco?", labels);
			if (pick === undefined) return ctx.ui.notify("Cópia cancelada.", "info");
			const idx = labels.indexOf(pick);
			const picked = idx >= 0 ? blocks[idx] : undefined;
			if (!picked) return ctx.ui.notify("Cópia cancelada.", "info");
			out = picked.code;
		}
	}
	try {
		await copy(out);
		ctx.ui.notify(`Copiado: ${out.length} caracteres.`, "info");
	} catch (e) {
		ctx.ui.notify(`Falha ao copiar: ${e instanceof Error ? e.message : String(e)}`, "error");
	}
}

export interface CopyRegisterAPI {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: CopyContext) => Promise<void> },
	): void;
}

export function registerCopy(nycode: CopyRegisterAPI, copy?: Copier): void {
	nycode.registerCommand("copy-pick", {
		description: "Copia a N-ésima resposta | text [N] | blocks [N] (seletor de blocos)",
		handler: async (a, ctx) => copyCommand(a, ctx, copy),
	});
}
