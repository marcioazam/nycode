// Speculative programmatic tool calls for codemode (experimental.codemodeV2, audit finding 16): read-only nested calls
// whose arguments are literals in the script (`tools.read({ path: "src/a.ts" })`) start through the tool pipeline as
// soon as the script is dispatched, alongside the sandbox's start-up, instead of one after another as the script
// awaits them. A result is used only if four invariants hold when the script asks for it: no mutating nested call ran
// since (epoch), the file it read has the same mtime and size, the permission state is the same, and it is taken once.
import { statSync } from "node:fs";
import path from "node:path";
import type { AgentToolCallOutcome } from "@nycode/agent-core";
import type { ExtensionToolContext } from "../extensions/types.ts";
import { permissionStateToken } from "../permissions/bypass-state.ts";
import { decide } from "../permissions/guard/decide.ts";

export const SPECULATIVE_TOOLS: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);
export const MAX_SPECULATIVE_CALLS = 8;

/** A literal read-only call found in a script. */
export interface SpeculativeCall {
	tool: string;
	args: Record<string, string | number | boolean>;
	key: string;
}

/** The file state a speculative `read` saw, compared again when its result is taken. */
export interface FileStamp {
	mtimeMs: number;
	size: number;
}

export type SpeculativeLookup<T> =
	| { kind: "miss"; reason: "not_found" | "epoch_changed" | "stat_changed" | "policy_changed" }
	| { kind: "hit"; result: T };

/** The canonical key of a call: the tool and its arguments with sorted keys. */
export function callKey(tool: string, args: Record<string, unknown>): string {
	return `${tool}:${JSON.stringify(Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b))))}`;
}

// `tools.<name>(` in code (the caller passes source whose strings and comments are blanked).
const CALL = /(?<![\w$.])tools\s*\.\s*([A-Za-z_$][\w$]*)\s*\(\s*\{/g;

/** Literal read-only calls of `code` (at most MAX_SPECULATIVE_CALLS); `blanked` is `code` with literals blanked. */
export function findSpeculativeCalls(code: string, blanked: string): SpeculativeCall[] {
	const calls: SpeculativeCall[] = [];
	const seen = new Set<string>();
	for (const match of blanked.matchAll(CALL)) {
		const tool = match[1] ?? "";
		if (!SPECULATIVE_TOOLS.has(tool)) continue;
		const open = (match.index ?? 0) + match[0].length - 1;
		const args = parseLiteralObject(code, open);
		if (!args) continue;
		const key = callKey(tool, args);
		if (seen.has(key)) continue;
		seen.add(key);
		calls.push({ tool, args, key });
		if (calls.length === MAX_SPECULATIVE_CALLS) break;
	}
	return calls;
}

// One `key: value` pair of a flat object literal whose values are strings, numbers or booleans.
const PAIR =
	/^\s*(?:([A-Za-z_$][\w$]*)|"([^"\\]*)"|'([^'\\]*)')\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(-?\d+(?:\.\d+)?)|(true|false))\s*(?:,|(?=\}))/;

/** The object literal starting at `code[open] === "{"` when every value is a literal, else undefined. */
function parseLiteralObject(code: string, open: number): Record<string, string | number | boolean> | undefined {
	const out: Record<string, string | number | boolean> = {};
	let rest = code.slice(open + 1);
	for (let guard = 0; guard < 32; guard++) {
		if (/^\s*\}/.test(rest)) return Object.keys(out).length > 0 ? out : undefined;
		const m = PAIR.exec(rest);
		if (!m) return undefined;
		const key = m[1] ?? m[2] ?? m[3];
		if (key === undefined || key === "__proto__") return undefined;
		const text = m[4] ?? m[5];
		if (text !== undefined) {
			// A string with escapes other than \" and \' is left to the script, not guessed here.
			if (/\\[^"'\\]/.test(text)) return undefined;
			out[key] = text.replace(/\\(["'\\])/g, "$1");
		} else if (m[6] !== undefined) out[key] = Number(m[6]);
		else out[key] = m[7] === "true";
		rest = rest.slice(m[0].length);
	}
	return undefined;
}

interface Entry<T> {
	result: Promise<T>;
	epoch: number;
	policy: string;
	stamp: FileStamp | undefined;
}

/** Speculative results of one script, each taken at most once. */
export class SpeculationTable<T> {
	private readonly entries = new Map<string, Entry<T>>();

	/** Records a started call; a rejection is kept for the taker, never left unhandled. */
	start(key: string, result: Promise<T>, epoch: number, policy: string, stamp: FileStamp | undefined): void {
		result.catch(() => {});
		this.entries.set(key, { result, epoch, policy, stamp });
	}

	/** The result for `key` when every invariant holds; the entry is removed either way (take-once). */
	take(key: string, epoch: number, policy: string, stamp: FileStamp | undefined): SpeculativeLookup<Promise<T>> {
		const entry = this.entries.get(key);
		if (!entry) return { kind: "miss", reason: "not_found" };
		this.entries.delete(key);
		if (entry.epoch !== epoch) return { kind: "miss", reason: "epoch_changed" };
		if (entry.policy !== policy) return { kind: "miss", reason: "policy_changed" };
		if (entry.stamp?.mtimeMs !== stamp?.mtimeMs || entry.stamp?.size !== stamp?.size)
			return { kind: "miss", reason: "stat_changed" };
		return { kind: "hit", result: entry.result };
	}

	/** Calls started and never taken. */
	get pending(): number {
		return this.entries.size;
	}
}

/** What starting the speculation needs from the session. */
export interface SpeculationHost<T> {
	/** Runs the call through the tool pipeline (validation, hooks, permission). */
	run(tool: string, args: Record<string, unknown>): Promise<T>;
	/** The file stamp of a `read` call's path, undefined for other tools or a missing file. */
	stampOf(tool: string, args: Record<string, unknown>): FileStamp | undefined;
	/** Whether the guard lets the call through without asking: a call that would prompt is never speculated. */
	allows(tool: string, args: Record<string, unknown>): boolean;
	/** The permission state now (bypass-state token). */
	policy(): string;
}

/** Starts the literal read-only calls of a script among `callable` tools; the table answers the script's calls. */
export function speculate<T>(
	code: string,
	blanked: string,
	callable: ReadonlySet<string>,
	host: SpeculationHost<T>,
): SpeculationTable<T> {
	const table = new SpeculationTable<T>();
	for (const call of findSpeculativeCalls(code, blanked)) {
		if (!callable.has(call.tool) || !host.allows(call.tool, call.args)) continue;
		table.start(call.key, host.run(call.tool, call.args), 0, host.policy(), host.stampOf(call.tool, call.args));
	}
	return table;
}

// The guard's tool name and input for each speculative tool.
const GUARD_CALL: Record<string, (args: Record<string, unknown>) => { tool: string; input: Record<string, unknown> }> =
	{
		read: (args) => ({ tool: "Read", input: { file_path: args.path } }),
		grep: (args) => ({ tool: "Grep", input: { path: args.path } }),
		find: (args) => ({ tool: "Find", input: { path: args.path, pattern: args.pattern } }),
		ls: (args) => ({ tool: "LS", input: { path: args.path } }),
	};

/** The host of a script's speculation: the session's tool pipeline, the guard and the file stamps under `ctx.cwd`. */
export function speculationHost(
	ctx: ExtensionToolContext,
	signal: AbortSignal | undefined,
): SpeculationHost<AgentToolCallOutcome> {
	return {
		run: (tool, args) => ctx.executeTool(tool, args, signal === undefined ? {} : { signal }),
		stampOf: (tool, args) => {
			if (tool !== "read" || typeof args.path !== "string") return undefined;
			try {
				const stat = statSync(path.resolve(ctx.cwd, args.path));
				return { mtimeMs: stat.mtimeMs, size: stat.size };
			} catch {
				return undefined; // a missing file has no stamp; it must still be missing when the result is taken
			}
		},
		allows: (tool, args) => {
			const call = GUARD_CALL[tool];
			if (!call) return false;
			try {
				return decide({ ...call(args), cwd: ctx.cwd, project: ctx.cwd, bypass: false }).kind === "allow";
			} catch {
				return false; // a call the guard cannot judge is left to the script
			}
		},
		policy: permissionStateToken,
	};
}
