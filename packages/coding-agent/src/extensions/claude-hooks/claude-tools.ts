/**
 * Claude-vocabulary translation for hook payloads on Nycode's built-in tools.
 *
 * Claude-written hook scripts branch on documented names ("Bash", "Edit") and read
 * documented input shapes (`tool_input.file_path`); Nycode's tools carry their own
 * names (`bash`, `edit`) and shapes (`path`, `edits[]`). Payloads report the
 * Claude form, exactly as MCP aliases and user_bash already do, and the decision
 * outputs that reference input/output shapes (`updatedInput`, `updatedToolOutput`)
 * are translated back. Mappings against Nycode's schemas in
 * packages/coding-agent/src/core/tools and Claude's hooks
 * reference (per-tool input tables, PostToolUse response shapes).
 *
 * NAMES and SHAPES cover different sets on purpose. Names come from
 * _shared/rules/claude-tool-names.ts and cover every Nycode tool the tools reference has a
 * counterpart for, because a hook matcher written in Claude's vocabulary has to fire.
 * Shapes are translated only for the file and shell tools below, because those are
 * the only tools the hooks reference gives a per-tool input table for; for the rest
 * there is no documented Claude shape to conform to, so the Nycode input passes through
 * unchanged and a hook reads the fields Nycode's own schema defines.
 *
 * Translation choices the shapes force, each documented on its function:
 * - Nycode's multi-entry `edits[]` maps to Claude's single Edit with the first entry in
 *   `old_string`/`new_string` and the full array carried alongside as `edits`.
 * - Bash `timeout` converts between Nycode's seconds and Claude's milliseconds.
 * - Nycode's bash output is one combined stream, so the Bash response reports it all as
 *   `stdout` with an empty `stderr`.
 */

import * as path from "node:path";
import { parseStructuredPath } from "../../core/structured-read/index.ts";
import { claudeToolName } from "../_shared/rules/claude-tool-names.ts";
import { asNycodeReadsIt } from "../_shared/rules/tool-target.ts";
import { isRecord } from "../_shared/util/values.ts";

export { claudeToolName };

/** Claude file-tool paths are always absolute before hooks run, and resolved the way Nycode's
 * tools resolve them (a leading @ stripped, `~` expanded, a file:// URL decoded), so a
 * path guard judges the file Nycode opens rather than another spelling of it. */
function absolutePath(value: unknown, cwd: string): unknown {
	if (typeof value !== "string" || value.length === 0) return value;
	return path.resolve(cwd, asNycodeReadsIt(value));
}

const record = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined);

/** Only the entries whose value passes the filter, so optional fields stay absent
 * rather than arriving as explicit undefined. */
function pick(entries: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));
}

type InputMapper = (raw: Record<string, unknown>, cwd: string) => Record<string, unknown>;

const TO_CLAUDE_INPUT: Record<string, InputMapper> = {
	// Nycode timeout is seconds, Claude's is milliseconds.
	bash: (raw) =>
		pick({ command: raw.command, timeout: typeof raw.timeout === "number" ? raw.timeout * 1000 : undefined }),
	powershell: (raw) =>
		pick({ command: raw.command, timeout: typeof raw.timeout === "number" ? raw.timeout * 1000 : undefined }),
	write: (raw, cwd) => ({ file_path: absolutePath(raw.path, cwd), content: raw.content }),
	// A structured read (`db.sqlite:t`, `x.json?q=.a`, `p.zip:m`) opens the file part: judge that file.
	read: (raw, cwd) =>
		pick({
			file_path: absolutePath(
				typeof raw.path === "string" ? (parseStructuredPath(raw.path)?.file ?? raw.path) : raw.path,
				cwd,
			),
			offset: raw.offset,
			limit: raw.limit,
		}),
	// Claude's Edit is a single replacement; Nycode's edit call carries one or more. The
	// documented fields expose the first entry, and the full array rides along as
	// `edits` so a hook auditing the whole call loses nothing.
	edit: (raw, cwd) => {
		const edits = Array.isArray(raw.edits) ? raw.edits : [];
		const first = record(edits[0]) ?? {};
		return {
			file_path: absolutePath(raw.path, cwd),
			old_string: first.oldText ?? "",
			new_string: first.newText ?? "",
			replace_all: false,
			...(edits.length > 1 ? { edits } : {}),
		};
	},
	grep: (raw, cwd) =>
		pick({
			pattern: raw.pattern,
			path: raw.path === undefined ? undefined : absolutePath(raw.path, cwd),
			glob: raw.glob,
			type: raw.type,
			output_mode: raw.outputMode ?? raw.output_mode,
			multiline: raw.multiline === true ? true : undefined,
			offset: raw.offset,
			"-A": raw.afterContext,
			"-B": raw.beforeContext,
			"-i": raw.ignoreCase === true ? true : undefined,
		}),
	find: (raw, cwd) =>
		pick({ pattern: raw.pattern, path: raw.path === undefined ? undefined : absolutePath(raw.path, cwd) }),
	notebook_edit: (raw, cwd) =>
		pick({
			notebook_path: absolutePath(raw.notebook_path ?? raw.path, cwd),
			cell_id: raw.cell_id,
			cell_number: raw.cell_number,
			new_source: raw.new_source,
			cell_type: raw.cell_type,
			edit_mode: raw.edit_mode,
		}),
};

/** Nycode input -> Claude `tool_input` for the translated built-ins; undefined keeps the
 * Nycode shape (MCP and unknown tools). */
export function claudeToolInput(nycodeName: string, input: unknown, cwd: string): Record<string, unknown> | undefined {
	const raw = record(input);
	if (!raw) return undefined;
	return TO_CLAUDE_INPUT[nycodeName]?.(raw, cwd);
}

/** The Claude name and `tool_input` a PreToolUse hook and the permission gate judge a call by. `run` with a `command`
 * (action `start`) executes `bash -lc <command>`, so it is judged as Bash with that command; `powershell` is also
 * surfaced as Bash for Bash-matched hooks; every other call keeps its own translation. */
export function claudePreCall(
	nycodeName: string,
	input: unknown,
	cwd: string,
): { name: string | undefined; input: Record<string, unknown> | undefined } {
	const raw = record(input);
	// Claude Code: Monitor "uses the same permission rules as Bash", so the guard and Bash-matched hooks judge its
	// command as a Bash call.
	if ((nycodeName === "run" || nycodeName === "monitor") && typeof raw?.command === "string")
		return { name: "Bash", input: { command: raw.command } };
	if (nycodeName === "powershell") return { name: "Bash", input: claudeToolInput("powershell", input, cwd) };
	// Hashline mode's edit_lines (NYCODE_EDIT_MODE=hashline) rewrites a line range: judged as an Edit of its file.
	if (nycodeName === "edit_lines" && raw)
		return {
			name: "Edit",
			input: {
				file_path: absolutePath(raw.path, cwd),
				old_string: "",
				new_string: raw.newText ?? "",
				replace_all: false,
			},
		};
	// The debug tool (NYCODE_DAP) starts `program args` through its adapter: judged as that Bash command.
	if (nycodeName === "debug" && raw?.action === "launch" && typeof raw.program === "string") {
		const args = Array.isArray(raw.args) ? raw.args.map(String) : [];
		return { name: "Bash", input: { command: [raw.program, ...args].map(posixQuote).join(" ") } };
	}
	return { name: claudeToolName(nycodeName), input: claudeToolInput(nycodeName, input, cwd) };
}

/** One shell word: bare when it has only safe characters, single-quoted otherwise. */
function posixQuote(word: string): string {
	return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

type RewriteMapper = (updated: Record<string, unknown>) => Record<string, unknown> | undefined;

const FROM_CLAUDE_INPUT: Record<string, RewriteMapper> = {
	run: (updated) => (typeof updated.command === "string" ? { command: updated.command } : undefined),
	monitor: (updated) => (typeof updated.command === "string" ? { command: updated.command } : undefined),
	bash: (updated) =>
		typeof updated.command === "string"
			? pick({
					command: updated.command,
					timeout: typeof updated.timeout === "number" ? updated.timeout / 1000 : undefined,
				})
			: undefined,
	powershell: (updated) =>
		typeof updated.command === "string"
			? pick({
					command: updated.command,
					timeout: typeof updated.timeout === "number" ? updated.timeout / 1000 : undefined,
				})
			: undefined,
	write: (updated) =>
		typeof updated.file_path === "string" && typeof updated.content === "string"
			? { path: updated.file_path, content: updated.content }
			: undefined,
	read: (updated) =>
		typeof updated.file_path === "string"
			? pick({ path: updated.file_path, offset: updated.offset, limit: updated.limit })
			: undefined,
	edit: (updated) => {
		if (typeof updated.file_path !== "string") return undefined;
		if (Array.isArray(updated.edits)) return { path: updated.file_path, edits: updated.edits };
		if (typeof updated.old_string !== "string" || typeof updated.new_string !== "string") return undefined;
		return { path: updated.file_path, edits: [{ oldText: updated.old_string, newText: updated.new_string }] };
	},
	grep: (updated) =>
		typeof updated.pattern === "string"
			? pick({
					pattern: updated.pattern,
					path: updated.path,
					glob: updated.glob,
					type: updated.type,
					outputMode: updated.output_mode ?? updated.outputMode,
					multiline: updated.multiline === true ? true : undefined,
					offset: updated.offset,
					afterContext: updated["-A"] ?? updated.afterContext,
					beforeContext: updated["-B"] ?? updated.beforeContext,
					ignoreCase: updated["-i"] === true ? true : undefined,
				})
			: undefined,
	find: (updated) =>
		typeof updated.pattern === "string" ? pick({ pattern: updated.pattern, path: updated.path }) : undefined,
	notebook_edit: (updated) =>
		typeof updated.notebook_path === "string" || typeof updated.path === "string"
			? pick({
					notebook_path: updated.notebook_path ?? updated.path,
					cell_id: updated.cell_id,
					cell_number: updated.cell_number,
					new_source: updated.new_source,
					cell_type: updated.cell_type,
					edit_mode: updated.edit_mode,
				})
			: undefined,
};

/** Claude-shaped `updatedInput` back into Nycode's input shape for a translated tool.
 * Returns undefined when the rewrite is missing the tool's required fields, so the
 * caller keeps the ORIGINAL input rather than handing Nycode a corrupted one; for an
 * untranslated tool the caller applies the rewrite verbatim. Claude's Edit
 * `replace_all` has no Nycode counterpart (Nycode requires a unique oldText) and is dropped. */
export function nycodeToolInput(
	nycodeName: string,
	updated: Record<string, unknown>,
): Record<string, unknown> | undefined {
	return FROM_CLAUDE_INPUT[nycodeName]?.(updated);
}

/** Nycode result -> Claude `tool_response` where the docs pin a shape: Bash's structured
 * object (Nycode's single combined stream reported as stdout) and Write's
 * `{filePath, success}`. Other tools keep Nycode's `{content, details, isError}`. */
export function claudeToolResponse(
	nycodeName: string,
	input: unknown,
	text: string,
	isError: boolean,
	cwd: string,
): Record<string, unknown> | undefined {
	const raw = record(input);
	switch (nycodeName) {
		case "bash":
			return { stdout: text, stderr: "", interrupted: false, isImage: false };
		case "write":
			return { filePath: absolutePath(raw?.path, cwd), success: !isError };
		default:
			return undefined;
	}
}

/** A hook's `updatedToolOutput` back into Nycode text content. Claude validates built-in
 * replacements against the tool's output schema and ignores mismatches (returns
 * undefined here, keeping the original); MCP output passes through unvalidated. */
export function nycodeToolOutput(nycodeName: string, value: unknown, isMcp: boolean): string | undefined {
	if (isMcp) {
		if (typeof value === "string") return value;
		return value === undefined ? undefined : JSON.stringify(value);
	}
	if (nycodeName === "bash") {
		const raw = record(value);
		if (!raw || typeof raw.stdout !== "string") return undefined;
		const stderr = typeof raw.stderr === "string" && raw.stderr.length > 0 ? `\n${raw.stderr}` : "";
		return `${raw.stdout}${stderr}`;
	}
	// Nycode's other tool outputs are text content, so a string replacement is
	// shape-valid; a structured value has no Nycode counterpart and is ignored.
	return typeof value === "string" ? value : undefined;
}
