/** /cd: troca real de diretório na MESMA sessão (docs/specs/claude-code-parity/directory.md). Usa a transição de cwd do core (core/cwd-switch). */
import type { AutocompleteItem } from "@nycode/tui";
import type { ExtensionCommandContext, SessionStartEvent } from "../../../core/extensions/types.ts";
import { completeDirs, resolveTarget } from "./path.ts";

export const MARK = Symbol.for("nycode.session-cwd");
export type CdSwitchInfo = { ok: boolean; cwd?: string; reason?: string; trusted?: boolean; policy?: boolean };
export type CdSwitchResult = { cancelled: boolean; piSessionCwd?: CdSwitchInfo };
export type CdSwitchOptions = {
	piSessionCwd: { cwd: string };
	withSession: (rctx: { ui: Pick<ExtensionCommandContext["ui"], "notify"> }, info?: CdSwitchInfo) => Promise<void>;
};
export type CdContext = {
	cwd: string;
	ui: Pick<ExtensionCommandContext["ui"], "notify">;
	isIdle: ExtensionCommandContext["isIdle"];
	hasPendingMessages: ExtensionCommandContext["hasPendingMessages"];
	sessionManager: Pick<ExtensionCommandContext["sessionManager"], "getSessionFile">;
	switchSession: (sessionPath: string, options: CdSwitchOptions) => Promise<CdSwitchResult>;
};
export type Deps = { patched: () => boolean; resolve: typeof resolveTarget };
const defaults: Deps = {
	patched: () => Boolean(Reflect.get(globalThis, MARK)),
	resolve: resolveTarget,
};

const message = (i: CdSwitchInfo): [string, "info" | "warning" | "error"] =>
	!i.ok
		? [`/cd: ${i.reason ?? "recusado"}`, "error"]
		: i.trusted === false && i.policy
			? [
					`Diretório de trabalho: ${i.cwd}\nConfigs de projeto desativadas por política (--no-approve ou defaultProjectTrust: never): .nycode/, AGENTS e config do projeto NÃO foram carregados.`,
					"warning",
				]
			: i.trusted === false
				? [
						`Diretório de trabalho: ${i.cwd}\nProjeto NÃO confiável: .nycode/, AGENTS e config do projeto NÃO foram carregados (confie pelo prompt nativo ao reabrir ou rode /cd de novo).`,
						"warning",
					]
				: [`Diretório de trabalho: ${i.cwd}`, "info"];

export async function cdCommand(ctx: CdContext, args: string, deps: Deps = defaults): Promise<"moved" | "refused"> {
	const notify = (m: string, t: "info" | "warning" | "error" = "info") => {
		try {
			ctx.ui.notify(m, t);
		} catch {
			/* ctx obsoleto: a troca já avisou pelo withSession */
		}
	};
	const refuse = (m: string): "refused" => {
		notify(`/cd: ${m}`, "error");
		return "refused";
	};
	if (!args.trim()) {
		notify(`Diretório atual: ${ctx.cwd}\nUso: /cd <diretório> (Tab completa; espaços como \\ ou entre aspas)`);
		return "refused";
	}
	if (!deps.patched()) return refuse("a transição de cwd do core não está disponível neste modo; nada foi alterado");
	if (!ctx.isIdle() || ctx.hasPendingMessages()) return refuse("sessão ocupada; aguarde o turno terminar");
	const file = ctx.sessionManager.getSessionFile();
	if (!file) return refuse("sessão efêmera (sem arquivo); inicie o Nycode no diretório desejado");
	const target = deps.resolve(args, ctx.cwd);
	if (!target.ok) return refuse(target.error);
	if (target.dir === ctx.cwd) {
		notify(`Já está em ${target.dir}`);
		return "refused";
	}
	let announced = false;
	const opts: CdSwitchOptions = {
		piSessionCwd: { cwd: target.dir },
		withSession: async (rctx, info) => {
			announced = true;
			const [m, t] = message(info ?? { ok: true, cwd: target.dir });
			rctx.ui.notify(m, t);
		},
	};
	const r = (await ctx.switchSession(file, opts)) ?? {
		cancelled: true,
	};
	if (!r.cancelled) return "moved";
	if (!announced) notify(...message(r.piSessionCwd ?? { ok: false, reason: "cancelado" }));
	return "refused";
}

export interface DirectoryRegisterAPI {
	registerCommand(
		name: string,
		options: {
			description?: string;
			getArgumentCompletions?: (
				argumentPrefix: string,
			) => AutocompleteItem[] | null | Promise<AutocompleteItem[] | null>;
			handler: (args: string, ctx: CdContext) => Promise<void>;
		},
	): void;
	on(event: "session_start", handler: (event: SessionStartEvent, ctx: { cwd: string }) => Promise<void> | void): void;
}

export default function registerDirectory(nycode: DirectoryRegisterAPI): void {
	let sessionCwd = process.cwd(); // o processo não faz chdir: a completação parte do cwd da SESSÃO
	nycode.on("session_start", async (_e, ctx) => {
		sessionCwd = ctx.cwd;
	});
	nycode.registerCommand("cd", {
		description: "Muda o diretório de trabalho desta sessão (mesma conversa e arquivo): /cd <diretório>",
		getArgumentCompletions: (prefix: string) => completeDirs(prefix, sessionCwd),
		handler: async (args, ctx) => {
			await cdCommand(ctx, args);
		},
	});
}
