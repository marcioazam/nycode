/** /clone-as <nome> (de `/branch <nome>`; `/branch` sem nome segue /clone): fork no ponto atual e nome na nova sessão. */
import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";

const PENDING = Symbol.for("claude-compat.pending-branch-name");

export function validName(raw: string): string | undefined {
	const n = raw.trim();
	return n && n.length <= 80 && !/[\u0000-\u001f\u007f]/.test(n) ? n : undefined;
}

export interface BranchCommandContext {
	ui: Pick<ExtensionCommandContext["ui"], "notify">;
	isIdle(): boolean;
	sessionManager: { getLeafId(): string | null };
	fork(entryId: string, options?: { position?: "before" | "at" }): Promise<{ cancelled: boolean }>;
}

export interface BranchRegisterAPI {
	on(event: "session_start", handler: (event: { reason?: string }) => Promise<void> | void): void;
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: BranchCommandContext) => Promise<void> },
	): void;
	setSessionName(name: string): void;
}

export function registerBranch(nycode: BranchRegisterAPI): void {
	// O fork recarrega as extensões: o nome atravessa a troca por globalThis e é aplicado no session_start 'fork'.
	nycode.on("session_start", async (event) => {
		if (event.reason !== "fork") return;
		const raw: unknown = Reflect.get(globalThis, PENDING);
		Reflect.deleteProperty(globalThis, PENDING);
		if (typeof raw === "string" && raw) nycode.setSessionName(raw);
	});
	nycode.registerCommand("clone-as", {
		description: "Cria uma cópia da conversa no ponto atual com nome: /branch <nome>",
		handler: async (args, ctx) => {
			const name = validName(args);
			if (!name)
				return ctx.ui.notify(
					"Nome inválido (1-80 caracteres, sem controle). Sem nome use /branch (= /clone).",
					"error",
				);
			if (!ctx.isIdle()) return ctx.ui.notify("Agente ocupado: interrompa (Esc) antes de /branch.", "warning");
			const leaf = ctx.sessionManager.getLeafId();
			if (!leaf) return ctx.ui.notify("A sessão ainda não tem mensagens para copiar.", "error");
			Reflect.set(globalThis, PENDING, name);
			try {
				const { cancelled } = await ctx.fork(leaf, { position: "at" });
				if (cancelled) {
					Reflect.deleteProperty(globalThis, PENDING);
					ctx.ui.notify("/branch cancelado; a sessão atual foi mantida.", "info");
				}
			} catch (e) {
				Reflect.deleteProperty(globalThis, PENDING);
				ctx.ui.notify(`/branch falhou: ${e instanceof Error ? e.message : String(e)}`, "error");
			}
		},
	});
}
