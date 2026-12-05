/**
 * Debugger tool over the Debug Adapter Protocol (audit finding 23), opt-in with `NYCODE_DAP=1`.
 * The `debug` tool is `deferred`: it costs no tokens until `tool_search` loads it. Adapters come
 * from built-in defaults (debugpy, lldb-dap) and the user's `<agent dir>/dap.json`, never from the
 * project, so an untrusted repository cannot choose what runs. One debug session at a time.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Static, Type } from "typebox";
import { getAgentDir } from "../../config.ts";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { stringEnum } from "../_shared/model/string-enum.ts";
import { DapClient } from "./client.ts";

/** How to start one debug adapter, plus fields merged into every `launch` request. */
export interface AdapterConfig {
	command: string;
	args: string[];
	launch?: Record<string, unknown>;
}

const DEFAULT_ADAPTERS: Readonly<Record<string, AdapterConfig>> = {
	python: { command: "python3", args: ["-m", "debugpy.adapter"], launch: { justMyCode: true } },
	lldb: { command: "lldb-dap", args: [] },
};

const FORBIDDEN_ADAPTER_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneDefaultAdapters(): Record<string, AdapterConfig> {
	const copy: Record<string, AdapterConfig> = {};
	for (const [name, config] of Object.entries(DEFAULT_ADAPTERS)) {
		copy[name] = {
			command: config.command,
			args: [...config.args],
			...(config.launch ? { launch: { ...config.launch } } : {}),
		};
	}
	return copy;
}

/** Built-in adapters overridden or extended by `<agentDir>/dap.json` (`{"adapters": {name: config}}`). */
export function loadAdapters(agentDir: string): Record<string, AdapterConfig> {
	const adapters = cloneDefaultAdapters();
	const path = join(agentDir, "dap.json");
	if (!existsSync(path)) return adapters;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return adapters;
	}
	if (!isPlainRecord(parsed) || !isPlainRecord(parsed.adapters)) return adapters;
	// User config is a trust boundary of its own: keep only well-formed entries.
	for (const [name, entry] of Object.entries(parsed.adapters)) {
		if (FORBIDDEN_ADAPTER_KEYS.has(name) || !isPlainRecord(entry)) continue;
		if (typeof entry.command !== "string" || entry.command.trim().length === 0) continue;
		const launch = isPlainRecord(entry.launch) ? { ...entry.launch } : undefined;
		adapters[name] = {
			command: entry.command,
			args: Array.isArray(entry.args) ? entry.args.map(String) : [],
			...(launch ? { launch } : {}),
		};
	}
	return adapters;
}

const ACTIONS = [
	"launch",
	"set_breakpoints",
	"continue",
	"next",
	"step_in",
	"step_out",
	"stack",
	"variables",
	"evaluate",
	"stop",
] as const;

const debugParams = Type.Object(
	{
		action: stringEnum(ACTIONS),
		adapter: Type.Optional(Type.String({ description: "Adapter name (python, lldb, or one from dap.json)" })),
		program: Type.Optional(Type.String({ description: "Program to debug" })),
		args: Type.Optional(Type.Array(Type.String())),
		cwd: Type.Optional(Type.String()),
		stopOnEntry: Type.Optional(Type.Boolean()),
		breakpoints: Type.Optional(
			Type.Array(Type.Object({ path: Type.String(), lines: Type.Array(Type.Integer()) }), {
				description: "Breakpoints set before the program starts",
			}),
		),
		path: Type.Optional(Type.String()),
		lines: Type.Optional(Type.Array(Type.Integer())),
		expression: Type.Optional(Type.String()),
		frameId: Type.Optional(Type.Integer()),
	},
	{ additionalProperties: false },
);
type DebugParams = Static<typeof debugParams>;

/** Time to wait for the program to stop after launch or a step before reporting it as running. */
const STOP_WAIT_MS = 10_000;

export default function dapExtension(
	nycode: ExtensionAPI,
	env: Record<string, string | undefined> = process.env,
	agentDir: () => string = getAgentDir,
): void {
	if (env.NYCODE_DAP !== "1") return;
	let session: { client: DapClient; threadId: number } | undefined;

	const stopSession = () => {
		session?.client.kill();
		session = undefined;
	};
	nycode.on("session_shutdown", () => {
		stopSession();
		return undefined;
	});

	nycode.registerTool({
		name: "debug",
		label: "debug",
		description:
			"Debug a program through a Debug Adapter Protocol adapter. Actions: launch {adapter, program, args?, cwd?, stopOnEntry?, breakpoints?}, set_breakpoints {path, lines}, continue, next, step_in, step_out, stack, variables {frameId?}, evaluate {expression, frameId?}, stop. One session at a time. Prefer a failing test when it can show the bug.",
		parameters: debugParams,
		exposure: "deferred",
		executionMode: "sequential",
		annotations: { destructiveHint: true, openWorldHint: false },
		async execute(_id, params, signal, _onUpdate, ctx) {
			const text = await run(params, ctx.cwd, signal);
			return { content: [{ type: "text", text }], details: undefined };
		},
	});

	async function run(params: DebugParams, cwd: string, signal?: AbortSignal): Promise<string> {
		if (params.action === "launch") return launch(params, cwd, signal);
		if (!session) return "No debug session: use action launch first.";
		const { client, threadId } = session;
		switch (params.action) {
			case "set_breakpoints": {
				const path = resolve(cwd, params.path ?? "");
				const lines = params.lines ?? [];
				const body = await client.request(
					"setBreakpoints",
					{
						source: { path },
						breakpoints: lines.map((line) => ({ line })),
					},
					30_000,
					signal,
				);
				return readBreakpoints(body)
					.map((b) => `line ${b.line ?? "?"}: ${b.verified ? "set" : "pending"}`)
					.join("\n");
			}
			case "continue":
			case "next":
			case "step_in":
			case "step_out": {
				const command = { continue: "continue", next: "next", step_in: "stepIn", step_out: "stepOut" }[
					params.action
				];
				await client.request(command, { threadId }, 30_000, signal);
				return await describeStop(client, signal);
			}
			case "stack":
				return await stackText(client, threadId, 20, signal);
			case "variables":
				return await variablesText(client, params.frameId ?? (await topFrame(client, threadId, signal)), signal);
			case "evaluate": {
				const frameId = params.frameId ?? (await topFrame(client, threadId, signal));
				const body = await client.request(
					"evaluate",
					{
						expression: params.expression ?? "",
						frameId,
						context: "repl",
					},
					30_000,
					signal,
				);
				const evaluated = isPlainRecord(body) ? body : {};
				const result = typeof evaluated.result === "string" ? evaluated.result : "";
				const type = typeof evaluated.type === "string" && evaluated.type.length > 0 ? evaluated.type : undefined;
				return `${result}${type ? ` (${type})` : ""}`;
			}
			case "stop":
				await client.request("disconnect", { terminateDebuggee: true }, 5_000, signal).catch(() => undefined);
				stopSession();
				return "Debug session stopped.";
		}
	}

	async function launch(params: DebugParams, cwd: string, signal?: AbortSignal): Promise<string> {
		const name = params.adapter ?? "";
		const adapters = loadAdapters(agentDir());
		const adapter = Object.hasOwn(adapters, name) ? adapters[name] : undefined;
		if (!adapter) return `Unknown adapter "${name}". Known: ${Object.keys(adapters).join(", ")}.`;
		stopSession();
		const runCwd = resolve(cwd, params.cwd ?? ".");
		const client = new DapClient(adapter.command, adapter.args, runCwd);
		try {
			await client.request(
				"initialize",
				{
					clientID: "nycode",
					adapterID: name,
					linesStartAt1: true,
					columnsStartAt1: true,
					pathFormat: "path",
				},
				30_000,
				signal,
			);
			const launchArgs: Record<string, unknown> = {
				...adapter.launch,
				args: params.args ?? [],
				cwd: runCwd,
				stopOnEntry: params.stopOnEntry === true,
			};
			if (params.program !== undefined) {
				launchArgs.program = resolve(runCwd, params.program);
			} else if (typeof launchArgs.program !== "string") {
				launchArgs.program = resolve(runCwd, "");
			}
			// Some adapters answer launch only after configurationDone, so its response is awaited last.
			const launched = client.request("launch", launchArgs, 30_000, signal);
			launched.catch(() => undefined);
			await client.waitForEvent(["initialized"], STOP_WAIT_MS, signal);
			for (const bp of params.breakpoints ?? []) {
				await client.request(
					"setBreakpoints",
					{
						source: { path: resolve(runCwd, bp.path) },
						breakpoints: bp.lines.map((line) => ({ line })),
					},
					30_000,
					signal,
				);
			}
			await client.request("configurationDone", {}, 30_000, signal).catch(() => undefined);
			await launched;
			const threadsBody = await client.request("threads", {}, 30_000, signal);
			session = { client, threadId: readFirstThreadId(threadsBody) ?? 1 };
			return await describeStop(client, signal);
		} catch (error) {
			client.kill();
			const message = error instanceof Error ? error.message : String(error);
			return `Launch failed: ${message}`;
		}
	}

	async function describeStop(client: DapClient, signal?: AbortSignal): Promise<string> {
		const event = await client.waitForEvent(["stopped", "terminated", "exited"], STOP_WAIT_MS, signal);
		const output = client.takeOutput();
		const printed = output ? `\nProgram output:\n${output.slice(-2000)}` : "";
		if (!event) return `Program is running (no stop within ${STOP_WAIT_MS / 1000} s).${printed}`;
		if (event.event !== "stopped") {
			stopSession();
			return `Program ${event.event}${event.body?.exitCode !== undefined ? ` with code ${event.body.exitCode}` : ""}.${printed}`;
		}
		const rawThreadId = event.body?.threadId;
		const threadId =
			typeof rawThreadId === "number" && Number.isFinite(rawThreadId) ? rawThreadId : (session?.threadId ?? 1);
		if (session) session.threadId = threadId;
		return `Stopped (${String(event.body?.reason ?? "unknown")}).\n${await stackText(client, threadId, 5, signal)}${printed}`;
	}
}

type Frame = { id: number; name: string; line: number; sourcePath?: string };

function readBreakpoints(body: unknown): Array<{ verified?: boolean; line?: number }> {
	if (!isPlainRecord(body) || !Array.isArray(body.breakpoints)) return [];
	const out: Array<{ verified?: boolean; line?: number }> = [];
	for (const item of body.breakpoints) {
		if (!isPlainRecord(item)) continue;
		out.push({
			...(typeof item.verified === "boolean" ? { verified: item.verified } : {}),
			...(typeof item.line === "number" ? { line: item.line } : {}),
		});
	}
	return out;
}

function readFirstThreadId(body: unknown): number | undefined {
	if (!isPlainRecord(body) || !Array.isArray(body.threads)) return undefined;
	for (const thread of body.threads) {
		if (isPlainRecord(thread) && typeof thread.id === "number" && Number.isFinite(thread.id)) {
			return thread.id;
		}
	}
	return undefined;
}

function readStackFrames(body: unknown): Frame[] {
	if (!isPlainRecord(body) || !Array.isArray(body.stackFrames)) return [];
	const frames: Frame[] = [];
	for (const raw of body.stackFrames) {
		if (!isPlainRecord(raw)) continue;
		if (typeof raw.id !== "number" || typeof raw.name !== "string" || typeof raw.line !== "number") continue;
		const sourcePath = isPlainRecord(raw.source) && typeof raw.source.path === "string" ? raw.source.path : undefined;
		frames.push({
			id: raw.id,
			name: raw.name,
			line: raw.line,
			...(sourcePath !== undefined ? { sourcePath } : {}),
		});
	}
	return frames;
}

async function stackText(client: DapClient, threadId: number, levels = 20, signal?: AbortSignal): Promise<string> {
	const body = await client.request("stackTrace", { threadId, levels }, 30_000, signal);
	return readStackFrames(body)
		.map((f) => `#${f.id} ${f.name} at ${f.sourcePath ?? "?"}:${f.line}`)
		.join("\n");
}

async function topFrame(client: DapClient, threadId: number, signal?: AbortSignal): Promise<number> {
	const body = await client.request("stackTrace", { threadId, levels: 1 }, 30_000, signal);
	const frame = readStackFrames(body)[0];
	if (!frame) throw new Error("no stack frame: the program is not stopped");
	return frame.id;
}

async function variablesText(client: DapClient, frameId: number, signal?: AbortSignal): Promise<string> {
	const scopesBody = await client.request("scopes", { frameId }, 30_000, signal);
	const rawScopes = isPlainRecord(scopesBody) && Array.isArray(scopesBody.scopes) ? scopesBody.scopes : [];
	const sections: string[] = [];
	for (const rawScope of rawScopes) {
		if (!isPlainRecord(rawScope)) continue;
		if (rawScope.expensive === true) continue;
		if (typeof rawScope.name !== "string" || typeof rawScope.variablesReference !== "number") continue;
		const body = await client.request(
			"variables",
			{ variablesReference: rawScope.variablesReference },
			30_000,
			signal,
		);
		const rawVars = isPlainRecord(body) && Array.isArray(body.variables) ? body.variables : [];
		const vars: string[] = [];
		for (const rawVar of rawVars) {
			if (vars.length >= 50) break;
			if (!isPlainRecord(rawVar) || typeof rawVar.name !== "string" || typeof rawVar.value !== "string") continue;
			const varType = typeof rawVar.type === "string" && rawVar.type.length > 0 ? ` (${rawVar.type})` : "";
			vars.push(`  ${rawVar.name} = ${rawVar.value}${varType}`);
		}
		sections.push(`${rawScope.name}:\n${vars.join("\n")}`);
	}
	return sections.join("\n");
}
