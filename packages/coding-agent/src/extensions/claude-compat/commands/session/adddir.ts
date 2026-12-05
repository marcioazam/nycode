/**
 * /add-dir: diretórios de trabalho adicionais. Persistido na sessão (appendEntry) e anunciado ao modelo numa seção do prompt.
 * Não amplia permissões: as ferramentas e guardas do Nycode não dependem do cwd.
 */
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";
import type { SessionEntry } from "../../../../core/session/session-manager.ts";
import { addPromptSection, type PromptEvent } from "../../../_shared/commands/prompt-options.ts";
import { findBlockedSecretDir, safeReal } from "../../directory/path.ts";
import { agentDir } from "../settings/store.ts";

export const ENTRY = "claude-add-dir";
export const MAX_DIRS = 16;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Diretórios de segredos/credenciais nunca viram "diretório de trabalho". */
function blocked(real: string, home: string, agent: string): string | undefined {
	if (real === sep) return "a raiz do sistema é ampla demais";
	if (real === safeReal(home)) return "o diretório home inteiro é amplo demais";
	const hit = findBlockedSecretDir(real, home, agent);
	return hit ? `${hit} guarda segredos/credenciais` : undefined;
}

export function validateDir(
	input: string,
	cwd: string,
	home = homedir(),
	agent = agentDir(),
): { ok: true; dir: string } | { ok: false; error: string } {
	if (!input) return { ok: false, error: "informe um diretório" };
	if (CONTROL.test(input)) return { ok: false, error: "caminho com caracteres de controle" };
	const p =
		input === "~"
			? home
			: input.startsWith("~/")
				? join(home, input.slice(2))
				: isAbsolute(input)
					? input
					: resolve(cwd, input);
	let real: string;
	try {
		real = realpathSync(p);
		if (!statSync(real).isDirectory()) return { ok: false, error: `${input} não é um diretório` };
	} catch {
		return { ok: false, error: `${input} não existe ou não é acessível` };
	}
	if (CONTROL.test(real)) return { ok: false, error: "caminho com caracteres de controle" };
	const why = blocked(real, home, agent);
	return why ? { ok: false, error: `recusado: ${why}` } : { ok: true, dir: real };
}

export interface AddDirCommandContext {
	ui: Pick<ExtensionCommandContext["ui"], "notify">;
	cwd: string;
}
export interface AddDirSessionContext {
	sessionManager: { getEntries(): readonly SessionEntry[] };
}
export interface AddDirRegisterAPI {
	appendEntry(customType: string, data?: unknown): void;
	on(event: "session_start", handler: (event: unknown, ctx: AddDirSessionContext) => Promise<void> | void): void;
	on(
		event: "before_agent_start",
		handler: (
			event: PromptEvent,
		) => Promise<{ systemPrompt?: string } | undefined> | { systemPrompt?: string } | undefined,
	): void;
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: AddDirCommandContext) => Promise<void> },
	): void;
}
type Ctx = AddDirCommandContext;

export function registerAddDir(nycode: AddDirRegisterAPI): void {
	let dirs: string[] = [];
	const save = () => nycode.appendEntry(ENTRY, { dirs });
	nycode.on("session_start", async (_e, ctx) => {
		dirs = [];
		for (const e of ctx.sessionManager.getEntries()) {
			if (e.type === "custom" && e.customType === ENTRY) {
				const rawDirs: unknown = e.data && typeof e.data === "object" ? Reflect.get(e.data, "dirs") : undefined;
				if (Array.isArray(rawDirs)) {
					dirs = rawDirs.filter((d): d is string => typeof d === "string" && !CONTROL.test(d));
				}
			}
		}
	});
	nycode.on("before_agent_start", async (event) => {
		if (!dirs.length) return undefined;
		const body = `O usuário adicionou estes diretórios de trabalho (além do cwd):\n${dirs.map((d) => `- ${d}`).join("\n")}`;
		if (addPromptSection(event, "additional-working-directories", body)) return undefined;
		return {
			systemPrompt: `${event.systemPrompt}\n\n<additional-working-directories>\n${body}\n</additional-working-directories>`,
		};
	});
	nycode.registerCommand("add-dir", {
		description: "Adiciona diretório de trabalho: <dir> | list | remove <dir>",
		handler: async (args, ctx: Ctx) => {
			const [sub, ...rest] = args.trim().split(/\s+/);
			if (!args.trim() || sub === "list")
				return ctx.ui.notify(
					dirs.length
						? `Diretórios adicionais:\n${dirs.map((d) => `  ${d}`).join("\n")}`
						: "Nenhum diretório adicional. Uso: /add-dir <dir>",
					"info",
				);
			const remove = sub === "remove";
			const arg = remove ? rest.join(" ") : args.trim();
			const v = validateDir(arg, ctx.cwd);
			if (remove) {
				const target = v.ok ? v.dir : arg;
				if (!dirs.includes(target)) return ctx.ui.notify(`"${arg}" não está na lista.`, "warning");
				dirs = dirs.filter((d) => d !== target);
				save();
				return ctx.ui.notify(`Removido: ${target}`, "info");
			}
			if (!v.ok) return ctx.ui.notify(`/add-dir: ${v.error}`, "error");
			if (dirs.includes(v.dir)) return ctx.ui.notify(`Já adicionado: ${v.dir}`, "info");
			if (dirs.length >= MAX_DIRS) return ctx.ui.notify(`Limite de ${MAX_DIRS} diretórios.`, "error");
			dirs = [...dirs, v.dir];
			save();
			ctx.ui.notify(`Adicionado: ${v.dir}`, "info");
		},
	});
}
