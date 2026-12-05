/**
 * Skills empacotadas do Claude → skills INSTALADAS equivalentes, só por digitação do usuário. O comando de extensão reenvia
 * `/skill:<nome> <args>` (expansão de template, argumentos preservados) e o turno de modelo é o mesmo esperado de uma skill.
 */
import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";

/** comando do Claude → skill instalada (equivalência semântica avaliada: revisão de código, auditoria de segurança, pesquisa profunda). */
export const SKILL_MAP: Readonly<Record<string, string>> = {
	simplify: "code-simplification",
	"security-review": "security-audit",
	"deep-research": "deep-search",
};

export interface SkillPromptsCommandContext {
	ui: Pick<ExtensionCommandContext["ui"], "notify">;
	isIdle(): boolean;
}

export interface SkillPromptsRegisterAPI {
	registerCommand(
		name: string,
		options: {
			description?: string;
			handler: (args: string, ctx: SkillPromptsCommandContext) => Promise<void>;
		},
	): void;
	getCommands(): readonly { source: string; name: string }[];
	sendUserMessage(
		content: string,
		options?: { deliverAs?: "steer" | "followUp"; expandPromptTemplates?: boolean },
	): void;
}

export function registerSkillPrompts(nycode: SkillPromptsRegisterAPI): void {
	for (const [cmd, skill] of Object.entries(SKILL_MAP))
		nycode.registerCommand(cmd, {
			description: `Executa a skill ${skill} (equivalente instalado de /${cmd} do Claude) [argumentos]`,
			handler: async (args, ctx) => {
				if (!nycode.getCommands().some((c) => c.source === "skill" && c.name === `skill:${skill}`))
					return ctx.ui.notify(`/${cmd}: a skill "${skill}" não está instalada.`, "error");
				const text = `/skill:${skill}${args.trim() ? ` ${args.trim()}` : ""}`;
				nycode.sendUserMessage(
					text,
					ctx.isIdle() ? { expandPromptTemplates: true } : { deliverAs: "followUp", expandPromptTemplates: true },
				);
			},
		});
}
