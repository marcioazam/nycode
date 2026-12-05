/** Slot global do controlador de modos: o UiEditor/outras extensões chamam current()/cycle()/select()/setBypass(). */
import { isBypassOn } from "../../../core/permissions/bypass-state.ts";
import type { ModeResult, PermissionModes } from "./controller.ts";

export type EffectivePermissionMode = "plan" | "bypassPermissions" | "dontAsk" | "auto" | "acceptEdits" | "default";

export const PERMISSION_MODES_SLOT = Symbol.for("nycode.permission-modes");

const isApi = (v: unknown): v is PermissionModes => {
	if (!v || typeof v !== "object") return false;
	return (
		typeof Reflect.get(v, "current") === "function" &&
		typeof Reflect.get(v, "cycle") === "function" &&
		typeof Reflect.get(v, "select") === "function" &&
		typeof Reflect.get(v, "setBypass") === "function" &&
		typeof Reflect.get(v, "status") === "function"
	);
};

/** Registra a API pública; o retorno remove SÓ o slot próprio (um controlador novo pode já ter assumido). */
export function registerPermissionModes(api: PermissionModes): () => void {
	Reflect.set(globalThis, PERMISSION_MODES_SLOT, api);
	return () => {
		if (Reflect.get(globalThis, PERMISSION_MODES_SLOT) === api)
			Reflect.deleteProperty(globalThis, PERMISSION_MODES_SLOT);
	};
}

export function getPermissionModes(): PermissionModes | undefined {
	const v: unknown = Reflect.get(globalThis, PERMISSION_MODES_SLOT);
	return isApi(v) ? v : undefined;
}

/** Atalho para o UiEditor: nunca lança; sem controlador devolve erro explícito (o chamador usa o fallback manual/plan). */
export function cyclePermissionMode(): ModeResult | undefined {
	try {
		return getPermissionModes()?.cycle();
	} catch (e) {
		return { ok: false, error: `Falha ao trocar o modo de permissão: ${e instanceof Error ? e.message : String(e)}` };
	}
}

/** Resolves the live effective permission mode across plan mode, bypass permissions, dontAsk, auto, and acceptEdits. */
export function resolveEffectivePermissionMode(planActive: boolean): EffectivePermissionMode {
	const status = getPermissionModes()?.status();
	if (planActive || status?.mode === "plan") return "plan";
	if (status?.bypass || isBypassOn()) return "bypassPermissions";
	if (status?.mode === "dontAsk") return "dontAsk";
	if (status?.mode === "auto") return "auto";
	if (status?.mode === "acceptEdits") return "acceptEdits";
	return "default";
}
