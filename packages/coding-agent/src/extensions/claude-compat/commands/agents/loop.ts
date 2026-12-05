/**
 * /loop <intervalo> <prompt> | /loop stop | /loop: reenvia o prompt como mensagem de usuário comum (mesma política de plan mode/tools)
 * quando o agente está ocioso e o intervalo passou. Limites: mínimo 60 s, máximo 20 execuções; para em shutdown e em plan mode.
 */
import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";

export const MIN_MS = 60_000;
export const MAX_RUNS = 20;
const FIVE_MINUTES_MS = 300_000;
const CACHE_SAFE_5M_TARGET_MS = 285_000;

export interface Clock {
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(t: unknown): void;
	now?: () => number;
}

const UNIT_MS: Readonly<Record<string, number>> = { s: 1000, m: 60_000, h: 3_600_000 };

export function parseInterval(raw: string): number | undefined {
	const m = /^(\d{1,4})(s|m|h)$/.exec(raw);
	if (!m || m[1] === undefined || m[2] === undefined) return undefined;
	const mult = UNIT_MS[m[2]];
	return mult === undefined ? undefined : Number(m[1]) * mult;
}

/**
 * Cache-safe delay for `/loop`: for `5m` (`300_000 ms`), fires at `285_000 ms - lastTurnDurationMs`
 * (clamped at `60_000 ms`) so wall-clock spacing stays below Anthropic's 5-minute prompt-cache TTL.
 * All other intervals are returned unchanged.
 */
export function effectiveLoopDelayMs(intervalMs: number, lastTurnDurationMs = 0): number {
	if (intervalMs !== FIVE_MINUTES_MS) return intervalMs;
	return Math.max(MIN_MS, CACHE_SAFE_5M_TARGET_MS - Math.max(0, lastTurnDurationMs));
}

export interface LoopCommandContext {
	ui: Pick<ExtensionCommandContext["ui"], "notify">;
	isIdle(): boolean;
}

export interface LoopRegisterAPI {
	on(event: "agent_start", handler: () => Promise<void> | void): void;
	on(event: "agent_settled", handler: (event: unknown, ctx: LoopCommandContext) => Promise<void> | void): void;
	on(event: "session_start", handler: () => Promise<void> | void): void;
	on(event: "session_shutdown", handler: () => Promise<void> | void): void;
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: LoopCommandContext) => Promise<void> },
	): void;
	sendUserMessage(content: string): void;
}

export function registerLoop(
	nycode: LoopRegisterAPI,
	planActive: () => boolean,
	clock: Clock = globalThis,
	minMs = MIN_MS,
): void {
	let st: { prompt: string; ms: number; left: number; timer: unknown | undefined; due: boolean } | undefined;
	let notify: (m: string, t?: "info" | "warning" | "error") => void = () => {};
	let idle: (() => boolean) | undefined;
	let turnStartedAt: number | undefined;
	let lastTurnDurationMs = 0;
	const now = () => clock.now?.() ?? Date.now();
	const stop = (why: string) => {
		if (st?.timer !== undefined) clock.clearTimeout(st.timer);
		if (st) notify(`/loop encerrado: ${why}`, "info");
		st = undefined;
	};
	const fire = () => {
		if (!st) return;
		if (planActive()) return stop("plan mode ativo");
		if (idle && !idle()) {
			st.due = true; // espera o próximo agent_settled
			return;
		}
		st.due = false;
		st.left--;
		nycode.sendUserMessage(st.prompt);
		if (st.left <= 0) stop("limite de execuções atingido");
	};
	const arm = () => {
		if (!st || st.timer !== undefined) return;
		const delayMs = effectiveLoopDelayMs(st.ms, lastTurnDurationMs);
		st.timer = clock.setTimeout(() => {
			if (st) st.timer = undefined;
			if (st) st.due = true;
			fire();
		}, delayMs);
	};
	nycode.on("agent_start", async () => {
		turnStartedAt = now();
	});
	nycode.on("agent_settled", async (_e, ctx) => {
		notify = ctx.ui.notify.bind(ctx.ui);
		idle = () => ctx.isIdle();
		if (turnStartedAt !== undefined) {
			lastTurnDurationMs = Math.max(0, now() - turnStartedAt);
			turnStartedAt = undefined;
		}
		if (!st) return;
		if (st.due) fire();
		arm();
	});
	const resetSession = async () => {
		if (st?.timer !== undefined) clock.clearTimeout(st.timer);
		st = undefined;
		turnStartedAt = undefined;
		lastTurnDurationMs = 0;
	};
	nycode.on("session_start", resetSession);
	nycode.on("session_shutdown", resetSession);
	nycode.registerCommand("loop", {
		description: "Repete um prompt: /loop <5m|90s|1h> [--max N] <prompt> | /loop stop",
		handler: async (args, ctx) => {
			notify = ctx.ui.notify.bind(ctx.ui);
			idle = () => ctx.isIdle();
			const a = args.trim();
			if (a === "stop") return st ? stop("parado pelo usuário") : ctx.ui.notify("Nenhum loop ativo.", "info");
			if (!a)
				return ctx.ui.notify(
					st
						? `Loop ativo: "${st.prompt.slice(0, 60)}" a cada ${st.ms / 1000}s, restam ${st.left}.`
						: "Uso: /loop <intervalo 60s+> [--max N] <prompt>",
					"info",
				);
			const m = /^(\S+)\s+(?:--max\s+(\d+)\s+)?([\s\S]+)$/.exec(a);
			const intervalRaw = m?.[1];
			const promptRaw = m?.[3];
			const ms = intervalRaw !== undefined ? parseInterval(intervalRaw) : undefined;
			if (!m || promptRaw === undefined || ms === undefined || ms < minMs)
				return ctx.ui.notify(
					`Intervalo inválido: use Ns/Nm/Nh com no mínimo ${minMs / 1000}s. Uso: /loop 5m <prompt>`,
					"error",
				);
			const max = m[2] ? Number(m[2]) : MAX_RUNS;
			if (max < 1 || max > MAX_RUNS) return ctx.ui.notify(`--max deve estar entre 1 e ${MAX_RUNS}.`, "error");
			if (planActive()) return ctx.ui.notify("Plan mode ativo: /loop recusado.", "error");
			if (!ctx.isIdle()) return ctx.ui.notify("Agente ocupado: aguarde antes de iniciar /loop.", "warning");
			if (st) stop("substituído por novo loop");
			lastTurnDurationMs = 0;
			turnStartedAt = undefined;
			st = { prompt: promptRaw.trim(), ms, left: max, timer: undefined, due: false };
			const effectiveMs = effectiveLoopDelayMs(ms, 0);
			const spacing =
				effectiveMs !== ms
					? `a cada ${ms / 1000}s (efetivo ${effectiveMs / 1000}s para manter cache)`
					: `a cada ${ms / 1000}s`;
			ctx.ui.notify(`Loop iniciado: ${spacing}, até ${max} execuções. /loop stop encerra.`, "info");
			fire();
			arm();
		},
	});
}
