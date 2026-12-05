/**
 * The `run` tool (local patch): long-running shell commands the agent starts, lists, tails, stops and waits on.
 * Pure of UI: it talks to the registry and shell.ts.
 */

import { type Static, Type } from "typebox";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { stringEnum } from "../_shared/model/string-enum.ts";
import { isMainInteractive } from "../_shared/ui/main-session.ts";
import { displayState, type RunRecord, type RunRegistry } from "./registry.ts";
import { startShell, stopRun } from "./shell.ts";

export const TOOL_NAME = "run";
const MAX_TAIL = 200;
const MAX_WAIT_S = 1800;

const Params = Type.Object({
	action: stringEnum(["start", "list", "tail", "stop", "wait"] as const, {
		description: "start | list | tail | stop | wait",
	}),
	command: Type.Optional(Type.String({ description: "start: shell command (bash -lc)" })),
	cwd: Type.Optional(Type.String({ description: "start: working directory (default: the session cwd)" })),
	name: Type.Optional(Type.String({ description: "start: short label shown in the Run section" })),
	await: Type.Optional(
		Type.Boolean({ description: "start: you will be told when it finishes (a new turn starts); do not poll" }),
	),
	id: Type.Optional(Type.String({ description: "tail, stop, wait: run id (from start or list)" })),
	lines: Type.Optional(Type.Number({ description: `tail: last N lines (default 20, max ${MAX_TAIL})` })),
	cursor: Type.Optional(
		Type.Number({ description: "tail: optional incremental line cursor from a previous tail call" }),
	),
	timeout_s: Type.Optional(Type.Number({ description: `wait: seconds to block (default 300, max ${MAX_WAIT_S})` })),
});
type P = Static<typeof Params>;

export const clock = (ms: number): string => {
	const s = Math.max(0, Math.floor(ms / 1000));
	const h = Math.floor(s / 3600);
	const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
	const ss = String(s % 60).padStart(2, "0");
	return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

export function line(r: RunRecord, now: number): string {
	const end = r.endedAt ?? now;
	const exit =
		r.state === "running"
			? ""
			: r.exitCode !== undefined
				? ` exit ${r.exitCode}`
				: r.signal
					? ` sinal ${r.signal}`
					: " terminou";
	return `${r.id} [${r.kind}] ${displayState(r, now)}${exit} · ${clock(end - r.startedAt)} · ${r.name}${r.awaited ? " · aguardado" : ""}${r.logPath ? ` · log ${r.logPath}` : ""}`;
}

/** State, exit, duration and the last lines: what `wait` and the finish message carry. */
export function summary(r: RunRecord, now: number, lines = 20): string {
	const tail = r.tail.slice(-lines);
	return `${line(r, now)}\n${tail.length ? tail.join("\n") : "(sem output)"}`;
}

const text = (t: string, isError = false) => ({
	content: [{ type: "text" as const, text: t }],
	details: {},
	...(isError ? { isError: true } : {}),
});

/** `handoff` (experimental.runWaitHandoff, main interactive session): a timed-out `wait` leaves a shell run awaited. */
export async function execute(reg: RunRegistry, params: P, cwd: string, signal?: AbortSignal, handoff = false) {
	const now = reg.now();
	const need = (): RunRecord | string => {
		if (!params.id) return "falta id";
		return reg.get(params.id) ?? `run desconhecido: ${params.id}`;
	};
	switch (params.action) {
		case "start": {
			if (!params.command?.trim()) return text("start precisa de command", true);
			try {
				const r = startShell(reg, {
					command: params.command,
					cwd: params.cwd || cwd,
					...(params.name !== undefined ? { name: params.name } : {}),
					...(params.await !== undefined ? { awaited: params.await } : {}),
				});
				const hint = r.awaited
					? "Você será avisado quando terminar (novo turno); não faça polling."
					: "Use run wait/tail para acompanhar.";
				return text(`iniciado ${r.id} (pid ${r.pid})\nlog: ${r.logPath}\n${hint}`);
			} catch (e) {
				return text(e instanceof Error ? e.message : String(e), true);
			}
		}
		case "list": {
			const rows = reg.snapshot();
			return text(rows.length ? rows.map((r) => line(r, now)).join("\n") : "nenhum run");
		}
		case "tail": {
			const r = need();
			if (typeof r === "string") return text(r, true);
			const rawLines = params.lines !== undefined && Number.isFinite(params.lines) ? params.lines : 20;
			const n = Math.max(1, Math.min(MAX_TAIL, Math.floor(rawLines)));
			if (params.cursor !== undefined) {
				if (!Number.isFinite(params.cursor)) return text("cursor inválido", true);
				const requested = Math.max(0, Math.floor(params.cursor));
				const total = r.totalLines ?? r.tail.length;
				const firstRetained = Math.max(0, total - r.tail.length);
				if (requested >= total) {
					return text(
						`${line(r, now)}\n[lines ${total}..${total}; cursor=${total}${r.logPath ? `; log: ${r.logPath}` : ""}]\n(sem novo output)`,
					);
				}
				const from = Math.max(requested, firstRetained);
				const slice = r.tail.slice(from - firstRetained, from - firstRetained + n);
				const nextCursor = from + slice.length;
				const evicted = from > requested ? ` (evicted ${from - requested})` : "";
				return text(
					`${line(r, now)}\n[lines ${from}..${nextCursor}${evicted}; cursor=${nextCursor}${r.logPath ? `; log: ${r.logPath}` : ""}]\n${slice.length ? slice.join("\n") : "(sem novo output)"}`,
				);
			}
			return text(summary(r, now, n));
		}
		case "stop": {
			const r = need();
			if (typeof r === "string") return text(r, true);
			const res = stopRun(reg, r);
			return text(
				res === "stopping"
					? `parando ${r.id}: SIGINT agora, SIGTERM em 7,5 s, SIGKILL em +2,5 s`
					: `${r.id} não está rodando`,
				res !== "stopping",
			);
		}
		case "wait": {
			const r = need();
			if (typeof r === "string") return text(r, true);
			const rawTimeout =
				params.timeout_s !== undefined && Number.isFinite(params.timeout_s) ? params.timeout_s : 300;
			const s = Math.max(1, Math.min(MAX_WAIT_S, rawTimeout));
			const out = (await reg.waitFor(r.id, s * 1000, signal)) ?? r;
			if (out.state !== "running") return text(summary(out, reg.now()));
			// The finish notice replaces the next `run wait`; an interrupted wait arms nothing, and only a shell's
			// finish starts a turn (run/index.ts): an agent run gets no promise.
			const armed = handoff && out.kind === "shell" && !signal?.aborted;
			if (armed) reg.setAwaited(out, true);
			const notice = armed
				? "; você será avisado quando terminar (novo turno): não repita run wait nem faça polling."
				: "";
			return text(`ainda rodando após ${s}s${notice}\n${summary(out, reg.now())}`);
		}
	}
}

export function registerRunTool(nycode: ExtensionAPI, reg: RunRegistry): void {
	nycode.registerTool({
		name: TOOL_NAME,
		label: "Run",
		description:
			"Run long shell commands in the background without blocking. Actions: start {command, cwd?, name?, await?} (returns id and log path at once; at most 8 live), list, tail {id, lines<=200}, stop {id}, wait {id, timeout_s<=1800} (blocks until it ends or times out). Use await:true to be woken when it finishes instead of polling.",
		promptSnippet: "Start and follow long-running shell commands in the background (run start/list/tail/stop/wait)",
		parameters: Params,
		async execute(_id, params, signal, _onUpdate, ctx) {
			// Read before the first await: the session and the flag are those of the moment the call starts.
			const handoff =
				isMainInteractive(ctx.hasUI, process.env) &&
				experimentalEnabled(nycode.getSettings(), process.env, "runWaitHandoff");
			return execute(reg, params, ctx.cwd ?? process.cwd(), signal, handoff);
		},
	});
}

const StopParams = Type.Object({
	task_id: Type.Optional(Type.String({ description: "The ID of the background command or monitor to stop" })),
	shell_id: Type.Optional(Type.String({ description: "Deprecated: use task_id" })),
});

/** Claude Code's TaskStop (`task_stop`) over the run registry: bash `run_in_background` and monitor ids are run ids;
 * the Run section lists them (Nycode's /tasks is the subagent browser). */
export function registerTaskSurface(nycode: ExtensionAPI, reg: RunRegistry): void {
	nycode.registerTool({
		name: "task_stop",
		label: "task_stop",
		description: "Stop a running background bash command or monitor by its ID.",
		promptSnippet: "Stop a background bash command or monitor",
		parameters: StopParams,
		async execute(_id, params) {
			const id = (params.task_id ?? params.shell_id)?.trim();
			if (!id) throw new Error("task_id is required");
			const rec = reg.get(id);
			if (!rec) throw new Error(`No background command with ID ${id}`);
			const outcome = stopRun(reg, rec);
			return text(
				outcome === "stopping" ? `Stopped background command ${id}.` : `Background command ${id} is not running.`,
			);
		},
	});
}
