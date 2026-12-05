/** Liga o controlador a uma instância do nycode: slot global, sink da UI, evento do plan mode e limpeza no shutdown. */
import type { ExtensionAPI, SessionShutdownEvent, SessionStartEvent } from "../../../core/extensions/types.ts";
import type { ThemeColor } from "../../../modes/interactive/theme/theme-tokens.ts";
import { type Controller, createController, type Sink, type StatusParte } from "./controller.ts";
import { getPlanControl, PLAN_MODE_CHANNEL } from "./plan-bridge.ts";
import { registerPermissionModes } from "./slot.ts";

const STATUS_KEY = "permission-mode";
/** Cores dos modos: ask verde, auto azul, plan roxo (bashMode é o roxo dos temas nycode-*), bypass vermelho. */
export const COR: Record<StatusParte["tipo"], ThemeColor> = {
	default: "success",
	acceptEdits: "accent",
	auto: "accent",
	plan: "bashMode",
	dontAsk: "warning",
	bypass: "error",
};

export interface SinkContext {
	hasUI: boolean;
	ui?: {
		notify(message: string, level?: "info" | "warning" | "error"): void;
		setStatus(key: string, value: string | undefined): void;
		theme: { fg(color: ThemeColor, text: string): string };
	};
}

export interface PermissionModesAPI {
	events: { on(channel: string, listener: (data: unknown) => void): (() => void) | undefined };
	on(event: "session_start", handler: (event: SessionStartEvent, ctx: SinkContext) => Promise<void> | void): void;
	on(event: "session_shutdown", handler: (event: SessionShutdownEvent) => Promise<void> | void): void;
}

export function sinkFor(ctx: SinkContext): Sink | undefined {
	if (!ctx.hasUI || !ctx.ui) return undefined;
	const ui = ctx.ui;
	return {
		notify: (m, l) => {
			try {
				ui.notify(m, l);
			} catch {
				/* contexto de sessão antiga */
			}
		},
		status: (partes) => {
			try {
				const t = ui.theme;
				const pinta = (p: StatusParte) => (process.env.NO_COLOR ? p.texto : t.fg(COR[p.tipo], p.texto));
				ui.setStatus(
					STATUS_KEY,
					partes?.length ? partes.map(pinta).join(process.env.NO_COLOR ? " · " : t.fg("dim", " · ")) : undefined,
				);
			} catch {
				/* contexto de sessão antiga */
			}
		},
	};
}

export function installPermissionModes(
	nycode: ExtensionAPI | PermissionModesAPI,
	env: NodeJS.ProcessEnv = process.env,
): Controller {
	const controller = createController(env, getPlanControl);
	const unregister = registerPermissionModes({
		current: controller.current,
		cycle: controller.cycle,
		select: controller.select,
		setBypass: controller.setBypass,
		status: controller.status,
	});
	const off = nycode.events.on(PLAN_MODE_CHANNEL, (d: unknown) => {
		const a: unknown = d && typeof d === "object" ? Reflect.get(d, "active") : undefined;
		controller.reconcile(typeof a === "boolean" ? a : undefined);
	});
	nycode.on("session_start", async (_e, ctx) => {
		controller.bind(sinkFor(ctx));
		controller.reconcile();
	});
	nycode.on("session_shutdown", async () => {
		controller.dispose();
		unregister();
		if (typeof off === "function") off();
	});
	return controller;
}
