/** /color (interface.md §5): cor da barra do prompt desta sessão. Persiste só na sessão (appendEntry), nunca em settings. */
import type { ExtensionAPI, SessionStartEvent } from "../../../core/extensions/types.ts";
import { COLOR_NAMES, type ColorName, type Controls, echo, getControls, MISSING } from "./controls.ts";

export const COLOR_ENTRY = "claude-prompt-color";
const VALID = new Set<string>([...COLOR_NAMES, "default"]);
const isColor = (v: unknown): v is ColorName | "default" => typeof v === "string" && VALID.has(v);

export interface ColorDeps {
	controls?: () => Controls | undefined;
	random?: () => number;
}
export type ColorContext = {
	ui: { notify(m: string, t?: "info" | "warning" | "error"): void };
	sessionManager: { getEntries(): unknown[] };
};
export interface ColorRegisterAPI {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: ColorContext) => Promise<void> },
	): void;
	appendEntry(customType: string, data?: unknown): void;
	on(event: "session_start", handler: (event: SessionStartEvent, ctx: ColorContext) => Promise<void> | void): void;
}

/** Última cor válida gravada nas entradas da sessão, ou `"default"`. */
export function savedColor(entries: unknown[]): ColorName | "default" {
	for (let i = entries.length - 1; i >= 0; i--) {
		const raw = entries[i];
		if (!raw || typeof raw !== "object") continue;
		const type: unknown = Reflect.get(raw, "type");
		const customType: unknown = Reflect.get(raw, "customType");
		const data: unknown = Reflect.get(raw, "data");
		const color: unknown = data && typeof data === "object" ? Reflect.get(data, "color") : undefined;
		if (type === "custom" && customType === COLOR_ENTRY && isColor(color)) return color;
	}
	return "default";
}

export async function colorCommand(
	args: string,
	ctx: ColorContext,
	nycode: Pick<ExtensionAPI, "appendEntry">,
	d: ColorDeps = {},
): Promise<void> {
	const controls = (d.controls ?? getControls)();
	if (!controls) return ctx.ui.notify(MISSING, "error");
	const a = args.trim().toLowerCase();
	let pick: ColorName | "default";
	if (a === "") {
		const pool = COLOR_NAMES.filter((c) => c !== controls.getPromptColor());
		const r = (d.random ?? Math.random)();
		const idx = Number.isFinite(r) ? Math.max(0, Math.min(pool.length - 1, Math.floor(r * pool.length))) : 0;
		pick = pool[idx] ?? "default";
	} else if (isColor(a)) pick = a;
	else
		return ctx.ui.notify(`Cor "${echo(args)}" inválida. Cores: ${[...COLOR_NAMES, "default"].join(", ")}.`, "error");
	try {
		controls.setPromptColor(pick);
	} catch (e) {
		return ctx.ui.notify(`Cor não aplicada: ${e instanceof Error ? e.message : String(e)}`, "error");
	}
	nycode.appendEntry(COLOR_ENTRY, { color: pick });
	ctx.ui.notify(
		pick === "default" ? "Barra do prompt restaurada à cor padrão." : `Barra do prompt: ${pick} (só esta sessão).`,
		"info",
	);
}

export function registerColor(nycode: ColorRegisterAPI, d: ColorDeps = {}): void {
	nycode.registerCommand("color", {
		description:
			"Cor da barra do prompt desta sessão: red, blue, green, yellow, purple, orange, pink, cyan ou default; sem argumento sorteia",
		handler: async (args, ctx) => colorCommand(args, ctx, nycode, d),
	});
	nycode.on("session_start", async (_e, ctx) => {
		const controls = (d.controls ?? getControls)();
		if (!controls) return;
		try {
			controls.setPromptColor(savedColor(ctx.sessionManager.getEntries()));
		} catch {
			/* nunca trava a abertura da sessão */
		}
	});
}
