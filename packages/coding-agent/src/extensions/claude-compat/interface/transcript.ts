/** /transcript e Ctrl+O (interface.md §4): abre a visão rolável sobre a sessão ativa; o rascunho do editor não é tocado. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "../../../core/extensions/types.ts";
import { buildBlocks } from "./transcript-model.ts";
import { TranscriptView } from "./transcript-view.ts";

export interface Stoppable {
	stop(): void;
	start(): void;
	requestRender(force?: boolean): void;
}
export interface TranscriptDeps {
	env?: NodeJS.ProcessEnv;
	run?: (cmd: string, args: string[]) => { status: number | null; error?: Error };
}

/** Fluxo do editor externo nativo: tui.stop → editor → tui.start; arquivo 0600 em diretório 0700, apagado, nunca relido. */
export function openExternal(text: string, tui: Stoppable, d: TranscriptDeps = {}): string {
	const editor = ((d.env ?? process.env).VISUAL || (d.env ?? process.env).EDITOR || "").trim();
	if (!editor) return "Sem $VISUAL/$EDITOR configurado: nada foi aberto.";
	const [cmd, ...pre] = editor.split(/\s+/);
	if (!cmd) return "Sem $VISUAL/$EDITOR configurado: nada foi aberto.";
	const dir = mkdtempSync(join(tmpdir(), "nycode-transcript-"));
	const file = join(dir, "transcript.txt");
	try {
		writeFileSync(file, text, { mode: 0o600 });
		tui.stop();
		try {
			const r = (d.run ?? ((c, a) => spawnSync(c, a, { stdio: "inherit" })))(cmd, [...pre, file]);
			return r.error
				? `Editor falhou: ${r.error.message}`
				: r.status === 0
					? "Editor externo fechado."
					: `Editor saiu com código ${r.status}.`;
		} finally {
			tui.start();
			tui.requestRender(true);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export interface TranscriptContext {
	hasUI: boolean;
	sessionManager: { getBranch(): unknown[] };
	ui: Pick<ExtensionContext["ui"], "notify" | "custom">;
}

export async function openTranscript(ctx: TranscriptContext, d: TranscriptDeps = {}): Promise<void> {
	if (!ctx.hasUI) return ctx.ui.notify("A transcrição precisa da interface interativa.", "error");
	const { blocks, dropped } = buildBlocks(ctx.sessionManager.getBranch());
	if (!blocks.length) return ctx.ui.notify("A conversa ainda está vazia.", "info");
	await ctx.ui.custom<void>(
		(tui, _theme, _kb, done) =>
			new TranscriptView(blocks, dropped, {
				rows: () => tui.terminal.rows || 24,
				done: () => done(),
				requestRender: () => tui.requestRender(),
				openFull: (text) => openExternal(text, tui, d),
			}),
		{ overlay: true, overlayOptions: { width: "100%", maxHeight: "100%" } },
	);
}

export function registerTranscript(nycode: ExtensionAPI, d: TranscriptDeps = {}): void {
	nycode.registerCommand("transcript", {
		description: "Transcrição rolável da conversa (ferramentas, resultados, raciocínio); ? ajuda, q fecha",
		handler: async (_args, ctx) => openTranscript(ctx, d),
	});
	nycode.registerShortcut("ctrl+o", {
		description: "Transcrição da conversa",
		handler: (ctx) => openTranscript(ctx, d),
	});
}
