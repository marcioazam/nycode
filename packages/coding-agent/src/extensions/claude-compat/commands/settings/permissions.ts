/**
 * /permissions e /allowed-tools: troca o modo local (ask|auto|plan; aliases default|manual|acceptEdits) e liga/desliga o bypass
 * (`bypass on|off`, independente do modo) pelo controlador e exibe o estado; `tools on|off` só RESTRINGE ferramentas ativas (reversível apenas para o que este comando desligou).
 * A autorização é do motor nativo de permissões (core/permissions); aqui não há decisão de permissão. Auto = acceptEdits.
 */
import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";
import { clearPermissionPolicyCache } from "../../../../core/permissions/policy.ts";
import { listSavedRules, removeSavedRule } from "../../../../core/permissions/saved.ts";
import { echo } from "../../interface/controls.ts";
import type { PermissionModes } from "../../permissions/controller.ts";
import { PLAN_MODE_CHANNEL } from "../../permissions/plan-bridge.ts";
import {
	installPermissionModes,
	type PermissionModesAPI,
	type SinkContext,
	sinkFor,
} from "../../permissions/wiring.ts";

export { PLAN_MODE_CHANNEL };
const MODE_WORDS = ["ask", "default", "manual", "auto", "acceptedits", "plan", "dontask", "dont-ask"];
export interface PermissionsEvents {
	events: { on(channel: string, handler: (data: unknown) => void): unknown };
}

/** Observa o plan mode pelo barramento do Nycode (sem importar o módulo dele). */
export function trackPlanMode(nycode: PermissionsEvents): () => boolean {
	let active = false;
	nycode.events.on(PLAN_MODE_CHANNEL, (d: unknown) => {
		if (d && typeof d === "object") {
			const val: unknown = Reflect.get(d, "active");
			if (typeof val === "boolean") active = val;
		}
	});
	return () => active;
}

export interface PermissionsTools {
	getActiveTools(): string[];
	getAllTools(): readonly { name: string }[];
	setActiveTools(names: string[]): void;
}
export type PermissionsContext = {
	ui: Pick<ExtensionCommandContext["ui"], "notify">;
	cwd: string;
};
type Tools = PermissionsTools;
type Ctx = PermissionsContext;

/** `/permissions rules` lists the regras salvas com "permitir sempre"; `rules remove <n>` apaga a de número n. */
function savedRules(ctx: Ctx, verb: string | undefined, name: string | undefined): void {
	if (verb === "remove") {
		const position = Number(name);
		if (!Number.isInteger(position) || position < 1)
			return void ctx.ui.notify("Uso: /permissions rules remove <n> (n = número da lista)", "error");
		const result = removeSavedRule(ctx.cwd, position);
		if (result.kind === "failed") return void ctx.ui.notify(`Não foi possível remover: ${result.reason}`, "error");
		if (result.kind === "missing") return void ctx.ui.notify(`Não há regra de número ${position}.`, "error");
		clearPermissionPolicyCache();
		return void ctx.ui.notify(`Regra removida: ${result.rule}`, "info");
	}
	if (verb !== undefined) return void ctx.ui.notify("Uso: /permissions rules [remove <n>]", "error");
	const rules = listSavedRules(ctx.cwd);
	ctx.ui.notify(
		rules.length === 0
			? "Nenhuma regra local em .nycode/settings.local.json (permissions.allow)."
			: ["Regras locais (permissions.allow):", ...rules.map((rule, i) => `${i + 1}. ${rule}`)].join("\n"),
		"info",
	);
}

export function createPermissions(
	tools: Tools,
	planActive: () => boolean,
	env: NodeJS.ProcessEnv = process.env,
	modes?: PermissionModes,
) {
	const disabled = new Set<string>();
	return (args: string, ctx: Ctx): void => {
		const [sub, verb, name] = args.trim().split(/\s+/).filter(Boolean);
		const active = tools.getActiveTools();
		// bypassPermissions (legado) = bypass on; o bypass é independente do modo (bypass-orthogonal.md).
		const on =
			sub?.toLowerCase() === "bypasspermissions"
				? true
				: sub?.toLowerCase() === "bypass" && (verb === "on" || verb === "off")
					? verb === "on"
					: undefined;
		if (on !== undefined) {
			if (modes) modes.setBypass(on, { explicit: true });
			else ctx.ui.notify("Controlador de modos indisponível: o bypass não foi alterado.", "error");
			return;
		}
		if (sub?.toLowerCase() === "bypass") {
			ctx.ui.notify("Uso: /permissions bypass on|off", "error");
			return;
		}
		if (sub?.toLowerCase() === "rules") return void savedRules(ctx, verb, name);
		if (sub && MODE_WORDS.includes(sub.toLowerCase())) {
			// O controlador notifica o resultado (sucesso ou erro) pelo sink da sessão.
			if (!modes)
				return void ctx.ui.notify(
					"Controlador de modos indisponível: o modo de permissão não foi alterado.",
					"error",
				);
			modes.select(sub, { explicit: true });
			return;
		}
		if (!sub || sub === "show" || sub === "status") {
			const st = modes?.status();
			const bypass = st ? st.bypass : env.NYCODE_BYPASS_PERMISSIONS === "1";
			return void ctx.ui.notify(
				[
					st
						? `Modo de permissão: ${st.label} · bypass: ${bypass ? "ligado" : "desligado"}${st.bypassAvailable ? "" : " (indisponível: --safe; /permissions bypass on opta)"}`
						: "",
					`Plan mode: ${planActive() ? "ativo" : "inativo"}${st ? "" : ` | bypass: ${bypass ? "ligado (nycode --safe ou /bypass desliga)" : "desligado"}`}`,
					`Ferramentas ativas (${active.length}): ${active.join(", ")}`,
					disabled.size ? `Desligadas por este comando: ${[...disabled].join(", ")}` : "",
					"Uso: /permissions ask|auto|plan|dontAsk|status · bypass on|off · rules [remove <n>] · tools on|off <ferramenta>. Deny, segredos e guardas não mudam em nenhum modo.",
				]
					.filter(Boolean)
					.join("\n"),
				"info",
			);
		}
		if (sub !== "tools" || (verb !== "on" && verb !== "off") || !name)
			return void ctx.ui.notify(
				"Uso: /permissions [status] | ask|auto|plan|dontAsk | bypass on|off | rules [remove <n>] | tools on|off <ferramenta>",
				"error",
			);
		if (planActive()) return void ctx.ui.notify("Plan mode ativo: as ferramentas não podem ser alteradas.", "error");
		if (!tools.getAllTools().some((t) => t.name === name))
			return void ctx.ui.notify(`Ferramenta "${echo(name, 60)}" desconhecida.`, "error");
		if (verb === "off") {
			if (!active.includes(name)) return void ctx.ui.notify(`"${name}" já está inativa.`, "info");
			tools.setActiveTools(active.filter((t) => t !== name));
			disabled.add(name);
			return void ctx.ui.notify(`"${name}" desligada nesta sessão.`, "info");
		}
		if (!disabled.has(name))
			return void ctx.ui.notify(
				`"${name}" não foi desligada por este comando; só o que ele restringiu pode ser religado.`,
				"error",
			);
		tools.setActiveTools([...active, name]);
		disabled.delete(name);
		ctx.ui.notify(`"${name}" religada.`, "info");
	};
}

export type PermissionsCommandContext = PermissionsContext & SinkContext;
export interface PermissionsRegisterAPI extends PermissionsTools, PermissionModesAPI {
	registerCommand(
		name: string,
		options: {
			description?: string;
			handler: (args: string, ctx: PermissionsCommandContext) => Promise<void>;
		},
	): void;
}

export function registerPermissions(nycode: PermissionsRegisterAPI, planActive: () => boolean): void {
	const controller = installPermissionModes(nycode);
	const run = createPermissions(nycode, planActive, process.env, controller);
	for (const n of ["permissions", "allowed-tools"]) {
		nycode.registerCommand(n, {
			description: "Modo de permissão (ask|auto|plan|status), bypass on|off e tools on|off",
			handler: async (a, ctx) => {
				controller.bind(sinkFor(ctx));
				run(a, ctx);
			},
		});
	}
}
