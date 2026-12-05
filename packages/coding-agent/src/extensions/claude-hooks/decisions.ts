/**
 * Turning hook output into decisions: parsing a hook's exit code / JSON into a
 * block-or-allow verdict, running the gated PreToolUse and UserPromptSubmit passes,
 * and shaping the PostToolUse feedback and system messages surfaced to the user.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sanitizeErrorText } from "@nycode/ai";
import type { ToolCallEventResult } from "../../core/extensions/types.ts";
import { escapeSystemReminderTags, stripInvisibleChars } from "../../text/sanitize-invisible.ts";
import { claudeToolAliases } from "../_shared/rules/claude-tool-names.ts";
import type { PathAnchors } from "../_shared/rules/path-rules.ts";
import { errorMessage, isRecord } from "../_shared/util/values.ts";
import { claudePreCall, nycodeToolInput } from "./claude-tools.ts";
import type { HookCommand, HooksConfig } from "./config.ts";
import { allCommands, matchingCommands, passesIfFilter } from "./matcher.ts";
import {
	HOOK_FEEDBACK_MAX_CHARS,
	type HookRunner,
	type HookRunResult,
	MAX_HOOK_CONTEXT_CHARS,
	timeoutMs,
} from "./runners.ts";

/** Truncate oversized hook feedback keeping head + tail around a clear marker. */
export function truncateHookText(text: string, maxChars: number = HOOK_FEEDBACK_MAX_CHARS): string {
	if (text.length <= maxChars) return text;
	const half = Math.floor(maxChars / 2);
	const dropped = text.length - maxChars;
	return `${text.slice(0, half)}\n… [truncated ${dropped} chars] …\n${text.slice(text.length - (maxChars - half))}`;
}

/** Escape `<system-reminder>` tags / invisible Unicode and cap hook feedback/error text. */
export function sanitizeHookFeedback(text: string, maxChars: number = HOOK_FEEDBACK_MAX_CHARS): string {
	return truncateHookText(escapeSystemReminderTags(text), maxChars);
}

/** Escape `<system-reminder>` tags / invisible Unicode and cap hook `additionalContext`. */
export function sanitizeHookContext(text: string, maxChars: number = MAX_HOOK_CONTEXT_CHARS): string {
	const clean = escapeSystemReminderTags(text);
	if (clean.length <= maxChars) return clean;
	return `${clean.slice(0, maxChars)}\n[... hook output truncated at ${maxChars} chars]`;
}

// ~2,500 tokens of hook context reach the model; the rest is written to a file the model can read.
const HOOK_CONTEXT_MAX_CHARS = 10_000;
const HOOK_CONTEXT_EDGE_CHARS = 4_000;

/**
 * Hook context (additionalContext, plain stdout) as the model sees it. With NYCODE_HOOK_OUTPUT_SPILL=1 an oversized
 * text becomes a head and tail preview plus the path of a temp file holding all of it; off by default because it
 * changes what the model reads.
 */
export function capHookContext(text: string): string {
	if (process.env.NYCODE_HOOK_OUTPUT_SPILL !== "1" || text.length <= HOOK_CONTEXT_MAX_CHARS) return text;
	const omitted = text.length - 2 * HOOK_CONTEXT_EDGE_CHARS;
	try {
		const dir = join(tmpdir(), "nycode-hook-outputs");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const file = join(dir, `${randomUUID()}.txt`);
		writeFileSync(file, text, { mode: 0o600, flag: "wx" });
		return `${text.slice(0, HOOK_CONTEXT_EDGE_CHARS)}\n[… ${omitted} characters omitted; full output: ${file}]\n${text.slice(-HOOK_CONTEXT_EDGE_CHARS)}`;
	} catch {
		return `${text.slice(0, HOOK_CONTEXT_EDGE_CHARS)}\n[… ${omitted} characters omitted]\n${text.slice(-HOOK_CONTEXT_EDGE_CHARS)}`;
	}
}

/** The continuation for a round of Stop verdicts: every blocking reason joined, or none when any hook stops. */
export function combinedStopBlock(
	verdicts: ReadonlyArray<{ block: boolean; reason?: string; stop?: boolean }>,
): { block: true; reason: string } | undefined {
	if (verdicts.some((verdict) => verdict.stop)) return undefined;
	const reasons = verdicts.filter((verdict) => verdict.block).map((verdict) => verdict.reason ?? "");
	return reasons.length > 0 ? { block: true, reason: reasons.join("\n\n") } : undefined;
}

export { MAX_HOOK_CONTEXT_CHARS };

const HOOK_CONTEXT_PREVIEW_CHARS = 2_000;
const SYSTEM_REMINDER_TAG = /<(\/?system-reminder\b)/gi;

/** Escape `<system-reminder>` spoofing tags and spill oversized model-bound hook context (>10k chars) to disk. */
export function boundHookContext(text: string, spillDir = tmpdir()): string {
	const escaped = stripInvisibleChars(text).replace(SYSTEM_REMINDER_TAG, "\\<$1");
	if (escaped.length <= MAX_HOOK_CONTEXT_CHARS) return escaped;
	const preview = escaped.slice(0, HOOK_CONTEXT_PREVIEW_CHARS);
	try {
		mkdirSync(spillDir, { recursive: true, mode: 0o700 });
		const filePath = join(spillDir, `nycode-hook-ctx-${randomUUID()}.txt`);
		writeFileSync(filePath, escaped, { encoding: "utf-8", mode: 0o600, flag: "wx" });
		return `${preview}\n[Hook output truncated (${escaped.length} chars); full output saved to ${filePath}]`;
	} catch {
		return `${preview}\n[Hook output truncated (${escaped.length} chars)]`;
	}
}

export interface HookDecision {
	block: boolean;
	reason?: string;
	/** Claude's `permissionDecision: "ask"`: the caller should prompt the user and
	 * block only on decline. `block` stays true as the no-UI fallback. */
	ask?: boolean;
	/** Claude's `permissionDecision: "defer"`, which ends the turn rather than letting the
	 * model react to the block. */
	defer?: boolean;
	/** Claude's `continue: false`: stop the agent run once this call is decided. It never
	 * decides the call: the other fields do, so an allowed call still runs first. */
	stop?: boolean;
	/** The "Message shown to the user" when the run stops. */
	stopReason?: string;
}

/** Claude's stdout shape rule: only output that starts with `{` and ends with `}`
 * (ignoring surrounding whitespace) is read as JSON output; a JSON array, a quoted
 * string, or a bare number is plain text. Multi-line output whose lines each parse
 * as JSON on their own with no output field set is plain text too (that case
 * arrives here as a parse failure and hookJsonError sorts it from a real error). */
export interface ParsedHookSpecificOutput {
	permissionDecision?: string;
	permissionDecisionReason?: string;
	additionalContext?: string;
	updatedInput?: unknown;
	suppressOriginalPrompt?: boolean;
	updatedToolOutput?: unknown;
	updatedMCPToolOutput?: unknown;
	retry?: boolean;
	worktreePath?: string;
	watchPaths?: string[];
	decision?: { behavior?: string; message?: string };
}

export interface ParsedHookJson {
	hookSpecificOutput?: ParsedHookSpecificOutput;
	decision?: string;
	reason?: string;
	continue?: boolean;
	stopReason?: string;
	systemMessage?: string;
	ok?: boolean;
	impossible?: boolean;
}

function parseSpecificOutput(raw: Record<string, unknown>): ParsedHookSpecificOutput {
	const out: ParsedHookSpecificOutput = {};
	if (typeof raw.permissionDecision === "string") out.permissionDecision = raw.permissionDecision;
	if (typeof raw.permissionDecisionReason === "string") out.permissionDecisionReason = raw.permissionDecisionReason;
	if (typeof raw.additionalContext === "string") out.additionalContext = raw.additionalContext;
	if (raw.updatedInput !== undefined) out.updatedInput = raw.updatedInput;
	if (typeof raw.suppressOriginalPrompt === "boolean") out.suppressOriginalPrompt = raw.suppressOriginalPrompt;
	if (raw.updatedToolOutput !== undefined) out.updatedToolOutput = raw.updatedToolOutput;
	if (raw.updatedMCPToolOutput !== undefined) out.updatedMCPToolOutput = raw.updatedMCPToolOutput;
	if (typeof raw.retry === "boolean") out.retry = raw.retry;
	if (typeof raw.worktreePath === "string") out.worktreePath = raw.worktreePath;
	if (Array.isArray(raw.watchPaths))
		out.watchPaths = raw.watchPaths.filter((entry): entry is string => typeof entry === "string");
	if (isRecord(raw.decision)) {
		const nested: { behavior?: string; message?: string } = {};
		if (typeof raw.decision.behavior === "string") nested.behavior = raw.decision.behavior;
		if (typeof raw.decision.message === "string") nested.message = raw.decision.message;
		out.decision = nested;
	}
	return out;
}

export function tryParseJson(text: string): ParsedHookJson | undefined {
	const trimmed = text.trim();
	if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		if (!isRecord(parsed)) return undefined;
		const out: ParsedHookJson = {};
		if (isRecord(parsed.hookSpecificOutput)) out.hookSpecificOutput = parseSpecificOutput(parsed.hookSpecificOutput);
		if (typeof parsed.decision === "string") out.decision = parsed.decision;
		if (typeof parsed.reason === "string") out.reason = parsed.reason;
		if (typeof parsed.continue === "boolean") out.continue = parsed.continue;
		if (typeof parsed.stopReason === "string") out.stopReason = parsed.stopReason;
		if (typeof parsed.systemMessage === "string") out.systemMessage = parsed.systemMessage;
		if (typeof parsed.ok === "boolean") out.ok = parsed.ok;
		if (typeof parsed.impossible === "boolean") out.impossible = parsed.impossible;
		return out;
	} catch {
		return undefined;
	}
}

/** Top-level JSON output fields; a multi-line output where a line sets one of
 * these is a parse failure rather than plain text, as Claude documents. */
const OUTPUT_FIELDS = new Set([
	"decision",
	"reason",
	"continue",
	"stopReason",
	"systemMessage",
	"suppressOutput",
	"hookSpecificOutput",
	"ok",
	"impossible",
]);

/** Claude reports a `<hook> hook error` notice when {..}-shaped stdout cannot be
 * read as JSON output, and does not treat that stdout as plain text. Returns the
 * error message for that case; undefined for valid JSON output and for output the
 * shape rule already reads as plain text (including the multi-line case). */
export function hookJsonError(text: string): string | undefined {
	const trimmed = text.trim();
	if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined;
	let parseError: string;
	try {
		JSON.parse(trimmed);
		return undefined;
	} catch (error) {
		parseError = errorMessage(error);
	}
	const lines = trimmed
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
	if (lines.length >= 2 && !multiLineSetsOutputField(lines)) return undefined;
	return `invalid JSON output: ${parseError}`;
}

/** Whether every line parses as JSON and at least one sets an output field; a
 * non-JSON line means the multi-line rule does not apply (still a parse error). */
function multiLineSetsOutputField(lines: string[]): boolean {
	let setsField = false;
	for (const line of lines) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			return true; // not all-JSON: the whole output is a parse failure
		}
		if (parsed !== null && typeof parsed === "object" && Object.keys(parsed).some((key) => OUTPUT_FIELDS.has(key)))
			setsField = true;
	}
	return setsField;
}

/** The reason a JSON body's blocking decision carries, whichever spelling made it. */
function jsonBlockingReason(parsed: ReturnType<typeof tryParseJson>): string | undefined {
	if (parsed?.hookSpecificOutput?.permissionDecision === "deny")
		return parsed.hookSpecificOutput.permissionDecisionReason;
	if (parsed?.decision === "block") return parsed.reason;
	if (parsed?.continue === false) return parsed.stopReason;
	return undefined;
}

/** A blocking verdict in any of the JSON spellings a hook can answer with: the
 * command-hook fields, and the prompt/agent reply schemas (`permissionDecision:
 * "deny"` from Nycode's prompt-hook system prompt, `ok: false` from Claude's documented
 * prompt-hook response). Undefined when the body renders no block. */
export function jsonBlockVerdict(
	parsed: ReturnType<typeof tryParseJson>,
	fallback: string,
): { reason: string } | undefined {
	if (parsed?.decision === "block") return { reason: parsed.reason ?? fallback };
	if (parsed?.hookSpecificOutput?.permissionDecision === "deny")
		return { reason: parsed.hookSpecificOutput.permissionDecisionReason ?? fallback };
	if (parsed?.ok === false) return { reason: parsed.reason ?? fallback };
	return undefined;
}

/** Map a hook's exit code / output to a block-or-allow decision. */
export function interpretHookResult(code: number, stdout: string, stderr: string): HookDecision {
	const parsed = tryParseJson(stdout);
	// Claude: on exit 2 the blocking message is the JSON blocking decision's reason
	// when it makes one, and the stderr text otherwise.
	// Claude reads the JSON on every exit code, so a continue false still stops the run.
	const rawDecision: HookDecision =
		code === 2
			? { block: true, reason: jsonBlockingReason(parsed) ?? (stderr.trim() || "Blocked by hook") }
			: fieldDecision(parsed);
	const decision: HookDecision =
		rawDecision.reason !== undefined
			? { ...rawDecision, reason: sanitizeHookFeedback(rawDecision.reason) }
			: rawDecision;
	// Claude: continue false "stops processing entirely after the hook runs" and "takes
	// precedence over any event-specific decision fields": measured on 2.1.295, the run
	// stops whatever those fields say, while they still decide this call. Claude
	// documents no default stopReason, so a neutral message stands in.
	if (parsed?.continue === false)
		return { ...decision, stop: true, stopReason: sanitizeHookFeedback(parsed.stopReason ?? "Stopped by hook") };
	return decision;
}

/** The call's verdict from the event-specific fields, continue aside. */
function fieldDecision(parsed: ReturnType<typeof tryParseJson>): HookDecision {
	const specific = parsed?.hookSpecificOutput;
	// Claude's "ask" prompts the user; the tool_call handler turns this into a
	// ctx.ui.confirm and blocks only on decline. block:true is the fallback for a
	// headless run with no dialog to show, which is the safe reading on a gated path.
	if (specific?.permissionDecision === "ask")
		return {
			block: true,
			ask: true,
			reason: specific.permissionDecisionReason ?? "A hook asks you to confirm this tool call.",
		};
	if (specific?.permissionDecision === "deny")
		return { block: true, reason: specific.permissionDecisionReason ?? "Blocked by hook" };
	if (specific?.permissionDecision === "defer")
		return {
			block: true,
			defer: true,
			reason:
				specific.permissionDecisionReason ??
				"Tool call deferred by hook; pause for approval and resume with --resume.",
		};
	if (parsed?.decision === "block") return { block: true, reason: parsed.reason ?? "Blocked by hook" };
	return { block: false };
}

/** Claude's updatedInput replaces the whole tool_input, and Nycode's tool_call contract is
 * in-place mutation, so the target object is emptied and refilled rather than reassigned. */
function replaceRecord(target: Record<string, unknown>, next: Record<string, unknown>): void {
	for (const key of Object.keys(target)) delete target[key];
	Object.assign(target, next);
}

/** Hook commands and their stderr reach the model and the UI in failure messages; a command line or a traceback can
 * carry a token or key, so both are masked with the redaction crash logs use, untruncated (ZCode audit finding 25). */
const redacted = (text: string): string => sanitizeErrorText(text, Number.MAX_SAFE_INTEGER);

/** The first stderr line of a failed hook, masked. */
const firstStderrLine = (result: HookRunResult): string => redacted(result.stderr.trim().split("\n")[0] ?? "");

/** Claude surfaces a hook error notice; on ungated events the action proceeds, while
 * PreToolUse and UserPromptSubmit additionally fail closed on the same results (see
 * their spawnFailed checks). Silence would hide that a guard never ran. */
function surfaceHookFailures(commands: HookCommand[], results: HookRunResult[], notify?: SystemMessageSink): void {
	if (!notify) return;
	for (const [i, result] of results.entries()) {
		const command = commands[i];
		if (!command) continue;
		if (result.spawnFailed) notify(spawnFailure(command, result));
		// Claude shows a `<hook> hook error` notice when {..}-shaped stdout cannot be
		// read as JSON output (exit 2 still blocks and reads its own channels).
		const jsonError = result.code === 2 ? undefined : hookJsonError(result.stdout);
		if (jsonError !== undefined) {
			notify(`${redacted(command.command)} hook error: ${jsonError}`);
			continue;
		}
		// A non-zero exit that is neither a block (2) nor a timeout, with nothing parseable
		// on stdout, is Claude's non-blocking error: the action proceeds and the notice
		// carries the first line of stderr. Without it a mistyped path in settings.json
		// leaves a policy hook silently disabled, since the shell exits 127 and says so only
		// on stderr. A spawn failure is reported above and skipped here.
		if (!result.spawnFailed && !result.timedOut && result.code !== 0 && result.code !== 2)
			notify(
				`${redacted(command.command)} hook error: Failed with non-blocking status code: ${firstStderrLine(result) || result.code}`,
			);
	}
}

/** What PreToolUse resolved to: the decision, plus any additionalContext strings
 * the hooks contributed, delivered alongside the eventual tool result. */
export interface PreToolUseOutcome extends HookDecision {
	context?: string[];
	/** A hook's updatedInput replaced the tool input, which the permission gate has not judged yet. */
	rewritten?: boolean;
}

/** Apply a hook's updatedInput rewrite in place, translating a built-in rewrite
 * back to the Nycode shape; an incomplete built-in rewrite keeps the original input
 * rather than corrupting it. Returns whether the input was replaced. */
function applyUpdatedInput(toolName: string, toolInput: unknown, translated: boolean, stdout: string): boolean {
	const updated = tryParseJson(stdout)?.hookSpecificOutput?.updatedInput;
	if (!isRecord(updated) || !isRecord(toolInput)) return false;
	const replacement = translated ? nycodeToolInput(toolName, updated) : updated;
	if (!replacement) return false;
	// run and monitor hand hooks only their command (as Bash): the rewrite replaces that, and their own fields stay.
	const kept = translated && (toolName === "run" || toolName === "monitor") ? { ...toolInput } : {};
	replaceRecord(toolInput, { ...kept, ...replacement });
	return true;
}

/** The fail-closed reason of a hook that never spawned, masked. */
function spawnFailure(command: HookCommand, result: HookRunResult): string {
	return `Hook failed to run: ${redacted(command.command)}: ${redacted(result.stderr.trim()) || "unknown error"}`;
}

/** The fail-closed reason of a killed hook, masked. */
function timeoutFailure(command: HookCommand): string {
	return `Hook timed out after ${timeoutMs(command)}ms: ${redacted(command.command)}`;
}

/** Claude's `onFailure: "block"`: an exit other than 0 and 2 (2 is the hook's own block) fails the
 * call closed. Timeout and spawn failure are handled by the callers. */
function onFailureBlock(command: HookCommand, result: HookRunResult): string | undefined {
	if (command.onFailure !== "block" || result.timedOut || result.spawnFailed || result.code === 0 || result.code === 2)
		return undefined;
	const firstLine = firstStderrLine(result);
	return `Hook failed (exit ${result.code}, onFailure: block): ${redacted(command.command)}${firstLine ? `: ${firstLine}` : ""}`;
}

/** The fail-closed scan for the gated events: a timed-out or never-spawned hook
 * reached no verdict, and its silence must not read as an allow. */
function failClosedVerdict(commands: HookCommand[], results: HookRunResult[]): HookDecision | undefined {
	for (const [i, result] of results.entries()) {
		const command = commands[i];
		if (!command) continue;
		// A killed hook never reached its verdict, and SIGKILL leaves a null exit code
		// that would otherwise read as a clean allow.
		if (result.timedOut) return { block: true, reason: timeoutFailure(command) };
		// A hook that never spawned (EMFILE, missing /bin/sh) reached no verdict either;
		// its code 0 must fail closed like a timeout, not read as an allow exactly when
		// the machine is degraded.
		if (result.spawnFailed) return { block: true, reason: sanitizeHookFeedback(spawnFailure(command, result)) };
		if (result.flooded)
			return {
				block: true,
				reason: sanitizeHookFeedback(
					`Hook output flood aborted: ${redacted(command.command)}: ${redacted(result.stderr.trim()) || "flood limit exceeded"}`,
				),
			};
		if (result.stdoutTruncated && tryParseJson(result.stdout) === undefined)
			return {
				block: true,
				reason: sanitizeHookFeedback(
					`Hook output was truncated and could not be parsed as JSON: ${redacted(command.command)}`,
				),
			};
		const failed = onFailureBlock(command, result);
		if (failed) return { block: true, reason: sanitizeHookFeedback(failed) };
	}
	return undefined;
}

/** additionalContext strings the PreToolUse hooks contributed; delivered alongside
 * the tool result, so a deferring hook's context is discarded, as Claude documents. */
function preToolContexts(results: HookRunResult[]): string[] {
	return results.flatMap((result) => {
		const parsed = tryParseJson(result.stdout);
		if (parsed?.hookSpecificOutput?.permissionDecision === "defer") return [];
		const text = parsed?.hookSpecificOutput?.additionalContext;
		return typeof text === "string" && text.length > 0 ? [sanitizeHookContext(capHookContext(text))] : [];
	});
}

/** Run PreToolUse hooks for a tool, in parallel as Claude does; the first blocking
 * verdict in config order wins. The payload reports the Claude vocabulary: the MCP
 * alias for MCP tools, and the documented name and tool_input shape for Nycode's
 * built-ins (see claude-tools). Every hook sees the original tool input;
 * hookSpecificOutput.updatedInput replaces the input in place as each hook
 * completes, translated back to the Nycode shape for a built-in (an incomplete rewrite
 * keeps the original input rather than corrupting it), so with several rewrites
 * the last to finish takes effect (the docs leave multi-rewrite ordering
 * unspecified). */
export async function runPreToolUse(
	config: HooksConfig,
	toolName: string,
	toolInput: unknown,
	runner: HookRunner,
	claudeName?: string,
	onSystemMessage?: SystemMessageSink,
	anchors?: PathAnchors,
): Promise<PreToolUseOutcome> {
	const cwd = anchors?.cwd ?? process.cwd();
	const call = claudePreCall(toolName, toolInput, cwd);
	const translatedName = claudeName ?? call.name;
	// A built-in's payload input is the translated Claude shape; MCP and unknown
	// tools keep the Nycode shape (MCP input passes through untranslated in Claude too).
	const translatedInput = claudeName === undefined ? call.input : undefined;
	const names = translatedName ? [toolName, translatedName, ...claudeToolAliases(toolName)] : [toolName];
	const target = anchors
		? {
				nycodeName: toolName,
				...(translatedName !== undefined ? { claudeName: translatedName } : {}),
				input: toolInput,
				anchors,
			}
		: undefined;
	const commands = matchingCommands(config.PreToolUse, names).filter((command) => passesIfFilter(command, target));
	const payload = {
		hook_event_name: "PreToolUse",
		tool_name: translatedName ?? toolName,
		tool_input: translatedInput ?? toolInput,
	};
	let rewritten = false;
	const results = await Promise.all(
		commands.map((command) =>
			runner(command, payload, timeoutMs(command)).then((result) => {
				if (applyUpdatedInput(toolName, toolInput, translatedInput !== undefined, result.stdout)) rewritten = true;
				return result;
			}),
		),
	);
	surfaceHookFailures(commands, results, onSystemMessage);
	const failClosed = failClosedVerdict(commands, results);
	if (failClosed) return failClosed;
	if (onSystemMessage) surfaceSystemMessages(results, onSystemMessage);
	const context = preToolContexts(results);
	const decisions = results.map((result) => interpretHookResult(result.code, result.stdout, result.stderr));
	const outcome = combinePreToolDecisions(decisions, context);
	return rewritten ? { ...outcome, rewritten } : outcome;
}

/** The combined PreToolUse verdict over every hook's decision, in config order. */
function combinePreToolDecisions(decisions: HookDecision[], context: string[]): PreToolUseOutcome {
	// One hook's continue false stops the run whatever the combined verdict on the call.
	const stop = decisions.find((decision) => decision.stop);
	const withStop = <T extends HookDecision>(decision: T): T =>
		stop
			? { ...decision, stop: true, ...(stop.stopReason !== undefined ? { stopReason: stop.stopReason } : {}) }
			: decision;
	// Claude's precedence is deny > defer > ask > allow: scan for any deny first, and
	// only fall back to the first defer, then the first ask.
	let defer: HookDecision | undefined;
	let ask: HookDecision | undefined;
	for (const decision of decisions) {
		const reasonPart = decision.reason !== undefined ? { reason: decision.reason } : {};
		if (decision.defer) defer ??= { block: true, defer: true, ...reasonPart };
		else if (decision.ask) ask ??= { block: true, ask: true, ...reasonPart };
		else if (decision.block) return withStop({ block: true, ...reasonPart });
	}
	return withStop(defer ?? ask ?? { block: false, ...(context.length > 0 ? { context } : {}) });
}

type SystemMessageSink = (message: string) => void;

/** Claude's universal systemMessage output field: a warning surfaced to the user. */
export function surfaceSystemMessages(results: HookRunResult[], notify: SystemMessageSink): void {
	for (const result of results) {
		const message = tryParseJson(result.stdout)?.systemMessage;
		if (message) notify(sanitizeHookFeedback(message));
	}
}

export interface PromptDecision {
	block: boolean;
	reason?: string;
	context: string;
}

/** Additional context a UserPromptSubmit hook contributes: an explicit
 * hookSpecificOutput.additionalContext, or the raw stdout of a plain exit-0 hook. */
export function promptContext(stdout: string): string {
	const parsed = tryParseJson(stdout);
	if (parsed) {
		const ctx = parsed.hookSpecificOutput?.additionalContext ?? "";
		return ctx ? sanitizeHookContext(capHookContext(ctx)) : "";
	}
	// Malformed JSON output is an error, not plain text: no context is added.
	if (hookJsonError(stdout) !== undefined) return "";
	const trimmed = stdout.trim();
	return trimmed ? sanitizeHookContext(capHookContext(trimmed)) : "";
}

/** Run UserPromptSubmit hooks, in parallel as Claude does: the first blocking
 * verdict in config order wins; otherwise their additional context is concatenated
 * in config order and delivered with the prompt. The event has no matcher
 * support (a stray matcher is ignored) and an `if`-carrying hook never runs here. */
export async function runUserPromptSubmit(
	config: HooksConfig,
	prompt: string,
	runner: HookRunner,
	onSystemMessage?: SystemMessageSink,
): Promise<PromptDecision> {
	const commands = allCommands(config.UserPromptSubmit).filter((command) => passesIfFilter(command, undefined));
	const results = await Promise.all(
		commands.map((command) => runner(command, { hook_event_name: "UserPromptSubmit", prompt }, timeoutMs(command))),
	);
	surfaceHookFailures(commands, results, onSystemMessage);
	const failClosed = failClosedVerdict(commands, results);
	if (failClosed)
		return { block: true, ...(failClosed.reason !== undefined ? { reason: failClosed.reason } : {}), context: "" };
	if (onSystemMessage) surfaceSystemMessages(results, onSystemMessage);
	const contexts: string[] = [];
	for (const result of results) {
		const decision = interpretHookResult(result.code, result.stdout, result.stderr);
		if (decision.block)
			return { block: true, ...(decision.reason !== undefined ? { reason: decision.reason } : {}), context: "" };
		// continue:false stops the prompt as Claude does, even when the hook did not block it.
		if (decision.stop)
			return {
				block: true,
				...(decision.stopReason !== undefined ? { reason: decision.stopReason } : {}),
				context: "",
			};
		const context = promptContext(result.stdout);
		if (context) contexts.push(context);
	}
	return { block: false, context: contexts.join("\n") };
}

/** The feedback lines one PostToolUse/PostToolUseFailure result appends next to the
 * tool result: a block notice (exit-2 stderr, or decision:block on success) followed
 * by any additionalContext. A failed tool cannot be blocked, so its stderr is shown
 * but never a decision:block verdict. */
export function postToolFeedback(result: HookRunResult, eventName: string, isError: boolean): string[] {
	const lines: string[] = [];
	const parsed = tryParseJson(result.stdout);
	// A failed tool cannot be blocked, but the hook's stderr is still shown; on
	// success, exit-2 / decision:block feed back as a block notice.
	if (!result.timedOut && result.code === 2)
		lines.push(
			sanitizeHookFeedback(
				`${eventName} hook: ${result.stderr.trim() || (isError ? "hook reported an error" : "Blocked by hook")}`,
			),
		);
	else if (!isError) {
		// Any JSON blocking spelling feeds back, including the prompt/agent hook reply
		// schemas (permissionDecision deny, ok:false), which arrive as stdout here.
		const verdict = jsonBlockVerdict(parsed, "Blocked by hook");
		if (verdict) lines.push(sanitizeHookFeedback(`PostToolUse hook: ${verdict.reason}`));
	}
	const context = parsed?.hookSpecificOutput?.additionalContext;
	if (context) lines.push(sanitizeHookContext(capHookContext(context)));
	return lines;
}

/** A blocked tool_call verdict. Claude shows a deny's reason to the model, which goes on
 * working, so a plain block leaves Nycode's follow-up model call in place. `terminate` makes
 * Nycode skip that call once every tool in the batch agrees, ending the run: only for blocks
 * Claude ends the turn on. */
export function blockedToolCall(reason: string | undefined, terminate: boolean): ToolCallEventResult {
	const reasonPart = reason !== undefined ? { reason } : {};
	return terminate ? { block: true, ...reasonPart, terminate: true } : { block: true, ...reasonPart };
}
