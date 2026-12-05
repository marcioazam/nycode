// K11: the permission gate in front of every tool call and `!cmd` (user_bash).
// Strict evaluation order:
//   1. permissions.engine === "native" (fail-closed)
//   2. Declarative `deny` rules (immune to bypass and hooks)
//   3. Native guard `deny` findings (immune to bypass and declarative allow)
//   4. Declarative `ask` rules (confirm interactively, or block in dontAsk / headless)
//   5. Declarative `allow` rules
//   6. Permission mode decision (`default`, `acceptEdits`, `plan`, `dontAsk`, `bypassPermissions`)
// The agent layer (NYCODE_AGENT_PERMISSIONS) adds rules and may force `dontAsk`/`plan` with bypass off.
// "Always allow" saves a narrow allow rule (saved.ts) from the final native ask and the classifier fallback only;
// "allow for this session" keeps the same rule in the session's memory and is consulted at that same ask, so
// the order is: always-deny > deny > ask > session approval > allow > engine.

import * as os from "node:os";
import { join } from "node:path";
import { getAgentDir } from "../../config.ts";
import { permissionDeniedHookSlot } from "../../extensions/_shared/hooks/slots.ts";
import { isProjectApprovedSilently } from "../../extensions/_shared/project/project-approval.ts";
import { checkoutRoot } from "../../extensions/_shared/project/project-root.ts";
import { consumeLastPermissionSteerNote } from "../../extensions/_shared/ui/permission-steer.ts";
import { claudePreCall } from "../../extensions/claude-hooks/claude-tools.ts";
import type { ExtensionContext, ToolCallEventResult } from "../extensions/types.ts";
import { classifyPermissionAsk } from "./auto-classifier/classifier.ts";
import { resolveAutoModePolicy } from "./auto-classifier/policy.ts";
import { isBypassOn, permissionStateToken } from "./bypass-state.ts";
import { globalPermissionsEngine } from "./global-settings.ts";
import { appendGuardAudit } from "./guard/audit.ts";
import { checkBash } from "./guard/bash/rules.ts";
import { evaluateNativeGuard, type GuardVerdict } from "./guard/decide.ts";
import { guardFailOpen } from "./guard/fail-open.ts";
import { currentMode } from "./guard/modes/decide.ts";
import { abspath } from "./guard/py-path.ts";
import { clearPermissionPolicyCache, type EffectivePermissionPolicy, loadPermissionPolicy } from "./policy.ts";
import { evaluateDeclarativeRules } from "./rules/evaluate.ts";
import { persistAllowRule, type SessionApprovals, savedRuleFor } from "./saved.ts";

/** Built-in tools judged by the native guard (plus every `mcp__*` tool). */
const GUARDED_TOOLS = new Set([
	"Bash",
	"PowerShell",
	"run",
	"Edit",
	"Write",
	"MultiEdit",
	"Read",
	"Grep",
	"Glob",
	"Find",
	"LS",
	"WebFetch",
	"WebSearch",
	"Agent",
	"Subagent",
	"Skill",
	"Codemode",
]);

const isGuardedTool = (tool: string): boolean => GUARDED_TOOLS.has(tool) || tool.startsWith("mcp__");

/** What the gate needs from the session: a way to reach the UI, project trust state, and optional tool annotations. */
export interface GateHost {
	runner: { createContext(): ExtensionContext };
	/** Optional tool annotations (e.g. MCP `destructiveHint` / `readOnlyHint`). */
	annotations?: { destructiveHint?: boolean; readOnlyHint?: boolean };
	/** The session's in-memory approvals; without it the prompt does not offer "this session". */
	sessionApprovals?: SessionApprovals;
}

type AuditDecision = "block" | "ask_approved" | "ask_declined" | "engine_unavailable" | "engine_error" | "fail_open";

/** Metadata-only audit event to the diagnostico sink (zero raw tool inputs, never throws). */
function emitPermissionAudit(decision: AuditDecision, toolName: string, reason: string): void {
	try {
		const sink = (globalThis as Record<symbol, unknown>)[Symbol.for("nycode:diag")];
		if (typeof sink !== "function") return;
		const mode = process.env.NYCODE_PERMISSION_MODE || "legacy";
		const bypass = isBypassOn();
		sink({
			sev: decision === "ask_approved" ? 9 : decision === "engine_error" ? 17 : 13,
			fonte: "permissions",
			tipo: decision,
			msg: `${toolName} (${mode}${bypass ? ",bypass" : ""})`,
			detalhe: reason,
			quieto: decision === "ask_approved",
			dados: { tool: toolName, decision, mode, bypass },
		});
	} catch {
		// Audit sink errors must never disrupt permission decisions.
	}
}

/** Why no engine can decide, or undefined for "native". The removed "script" engine is refused by name: fail closed. */
function engineUnavailable(engine: string): string | undefined {
	if (engine === "native") return undefined;
	return engine === "script"
		? 'permissions.engine "script" was removed (the guard.py engine is gone); set "native" or delete the key; call denied'
		: `permissions.engine "${engine}" is not known (use "native"); call denied`;
}

const failure = (error: unknown): string =>
	`The permission engine failed, call denied: ${error instanceof Error ? error.message : String(error)}`;

const unique = (reasons: string[]): string => [...new Set(reasons)].join("; ");

/** The command or path a call acts on, for the audit trail. */
function auditSubject(input: Record<string, unknown>): string {
	for (const key of ["command", "file_path", "path"]) if (typeof input[key] === "string") return input[key];
	return "";
}

/** Records a native-guard ask or deny in `<agentDir>/audit/guard/`. Best effort: the trail is diagnostic, so a full
 * disk or a read-only agent dir must not turn every call into a denial. */
function auditVerdict(
	verdict: Exclude<GuardVerdict, { kind: "allow" }>,
	tool: string,
	input: Record<string, unknown>,
	cwd: string,
): void {
	try {
		appendGuardAudit(
			{
				ts: new Date().toISOString(),
				decision: verdict.kind,
				tool,
				ruleIds: verdict.ruleIds ?? [],
				reason: verdict.reason,
				cwd,
				subject: auditSubject(input),
			},
			join(getAgentDir(), "audit", "guard"),
		);
	} catch {
		// see the doc comment: the verdict stands without its audit line
	}
}

const STATE_CHANGED = "Permission mode changed during confirmation; retry under the current mode.";

let permissionPromptsEnabled = true;
const userInteractionRequiredTools = new Set<string>();

/** Control whether interactive permission prompts are allowed (`--no-permission-prompts` / `--safe-mode`). */
export function setPermissionPromptsEnabled(enabled: boolean): void {
	permissionPromptsEnabled = enabled;
}

export function arePermissionPromptsEnabled(): boolean {
	return permissionPromptsEnabled;
}

/** Mark whether a tool declares `_meta["anthropic/requiresUserInteraction"] === true` (immune to bypass). */
export function setToolRequiresUserInteraction(toolName: string, required: boolean): void {
	if (required) userInteractionRequiredTools.add(toolName);
	else userInteractionRequiredTools.delete(toolName);
}

export function toolRequiresUserInteraction(toolName: string): boolean {
	return userInteractionRequiredTools.has(toolName);
}

export interface GateToolCallOptions {
	toolMeta?: Record<string, unknown>;
}

const ALLOW_ONCE = "Permitir";
const ALLOW_SESSION = "Permitir nesta sessão";
const ALLOW_ALWAYS = "Permitir sempre (neste projeto)";
const DENY = "Negar";

/** The prompt: allow / allow this session / allow always / deny when a rule can be saved, else the plain confirmation. */
async function promptAllow(
	toolName: string,
	reason: string,
	ctx: ExtensionContext,
	always: SavedRuleOffer | undefined,
): Promise<boolean> {
	// Extension UI contexts built outside the interactive mode (tests, embedders) may only implement `confirm`.
	if (always === undefined || ctx.ui.select === undefined) return ctx.ui.confirm(`Allow ${toolName}?`, reason);
	const options = always.session ? [ALLOW_ONCE, ALLOW_SESSION, ALLOW_ALWAYS, DENY] : [ALLOW_ONCE, ALLOW_ALWAYS, DENY];
	const choice = await ctx.ui.select(`Allow ${toolName}? ${reason}\nRule: ${always.rule}`, options);
	if (choice === ALLOW_SESSION) always.session?.add(always.rule);
	if (choice === ALLOW_ALWAYS) {
		const saved = persistAllowRule(always.cwd, always.rule);
		if (saved.kind === "failed") ctx.ui.notify(`Could not save ${always.rule}: ${saved.reason}`, "warning");
		else clearPermissionPolicyCache();
	}
	return choice === ALLOW_ONCE || choice === ALLOW_SESSION || choice === ALLOW_ALWAYS;
}

/** A rule the prompt may save with "always allow", and the project directory that keeps it. */
interface SavedRuleOffer {
	rule: string;
	cwd: string;
	/** Where "allow this session" keeps the rule, when the host has a session. */
	session?: SessionApprovals;
}

async function resolveAsk(
	toolName: string,
	reason: string,
	ctx: ExtensionContext,
	always?: SavedRuleOffer,
): Promise<ToolCallEventResult | undefined> {
	if (!permissionPromptsEnabled) {
		const suppressedReason = `Permission prompt suppressed (--no-permission-prompts): ${reason}`;
		emitPermissionAudit("ask_declined", toolName, suppressedReason);
		return {
			block: true,
			reason: suppressedReason,
		};
	}
	// The answer holds only for the permission state it was asked under: a mode or bypass change while the prompt was
	// open (TOCTOU) blocks the call, and the model retries it under the current state.
	const asked = permissionStateToken();
	if (ctx.hasUI && (await promptAllow(toolName, reason, ctx, always))) {
		if (asked === permissionStateToken()) {
			emitPermissionAudit("ask_approved", toolName, reason);
			return undefined;
		}
		emitPermissionAudit("block", toolName, STATE_CHANGED);
		return { block: true, reason: STATE_CHANGED };
	}
	emitPermissionAudit("ask_declined", toolName, reason);
	const steerNote = ctx.hasUI ? consumeLastPermissionSteerNote() : undefined;
	if (steerNote) return { block: true, reason: `${reason}\nUser feedback: ${steerNote}` };
	// A declined prompt without inline steering ends the run, with the user there to say what next; without a UI the model sees the reason.
	return ctx.hasUI ? { block: true, reason, terminate: true } : { block: true, reason };
}

/**
 * The mode the call is judged in. The agent layer only narrows: `plan` always applies, `dontAsk` applies unless the
 * session is already in plan mode (which asks for more than dontAsk allows).
 */
function effectiveMode(agent: EffectivePermissionPolicy["agent"], sessionMode: string | undefined): string | undefined {
	if (agent.mode === undefined) return sessionMode;
	return agent.mode === "plan" || currentMode(sessionMode) !== "plan" ? agent.mode : sessionMode;
}

function resolveGuardedToolName(toolName: string, claudeName: string | undefined): string | undefined {
	if (toolName === "powershell") return "PowerShell";
	if (claudeName !== undefined) return claudeName;
	if (toolName === "run") return "run";
	if (toolName === "ls") return "LS";
	if (toolName.startsWith("mcp__")) return toolName;
	return undefined;
}

function notifyPermissionDenied(toolName: string, toolInput: unknown, reason?: string): void {
	const runner = permissionDeniedHookSlot.get();
	if (!runner) return;
	try {
		void Promise.resolve(runner({ toolName, toolInput, reason })).catch(() => {});
	} catch {
		// Fire-and-forget: hook notification must never alter or fail the permission verdict.
	}
}

/**
 * Decides a `tool_call` before extension handlers see it. Returns undefined to let the
 * call continue, or `{ block: true, reason }` to block it.
 */
export async function gateToolCall(
	toolName: string,
	input: unknown,
	host: GateHost,
	options?: GateToolCallOptions,
): Promise<ToolCallEventResult | undefined> {
	const result = await evaluateGateToolCall(toolName, input, host, options);
	if (result?.block) {
		notifyPermissionDenied(toolName, input, result.reason);
	}
	return result;
}

async function evaluateGateToolCall(
	toolName: string,
	input: unknown,
	host: GateHost,
	options?: GateToolCallOptions,
): Promise<ToolCallEventResult | undefined> {
	try {
		// Step 1: Engine verification (global-only, fail-closed).
		const engine = globalPermissionsEngine();
		const unavailable = engineUnavailable(engine);
		if (unavailable !== undefined) {
			emitPermissionAudit("engine_unavailable", toolName, unavailable);
			return { block: true, reason: unavailable };
		}

		const ctx = host.runner.createContext();
		const cwd = ctx.cwd || process.cwd();
		const projectRoot = checkoutRoot(cwd);
		const projectApproved = isProjectApprovedSilently(ctx);
		const policy = loadPermissionPolicy({
			cwd,
			projectRoot,
			projectApproved,
		});

		const call = claudePreCall(toolName, input, cwd);
		const tool = resolveGuardedToolName(toolName, call.name);
		const rawInput = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {};
		const guardInput = tool === "run" ? rawInput : (call.input ?? rawInput);
		const rawMode = effectiveMode(policy.agent, process.env.NYCODE_PERMISSION_MODE?.trim() || policy.defaultMode);
		const mode = currentMode(rawMode);
		const requiresInteraction =
			toolRequiresUserInteraction(toolName) || options?.toolMeta?.["anthropic/requiresUserInteraction"] === true;

		// Step 2: Declarative `deny` rules (immune to bypass and hooks).
		const ruleInput = { ...rawInput, ...guardInput };
		const ruleCall = {
			nycodeName: toolName,
			claudeName: tool,
			input: ruleInput,
			anchors: { cwd, projectRoot, home: os.homedir() },
		};
		const matched = evaluateDeclarativeRules(policy.rules, ruleCall);
		// An unreadable agent layer allows nothing by rule, and each restricting agent layer must allow the call by
		// itself: otherwise only the mode decides (the dontAsk safe set, or plan's read-only set).
		const agentRefuses =
			policy.agent.failClosed ||
			policy.agent.allowGates.some((gate) => evaluateDeclarativeRules(gate, ruleCall).kind !== "allow");
		const ruleMatch = agentRefuses && matched.kind === "allow" ? { kind: "none" as const } : matched;
		if (ruleMatch.kind === "deny") {
			const reason = `Bloqueado por regra declarativa (${ruleMatch.rule})`;
			emitPermissionAudit("block", toolName, reason);
			return { block: true, reason };
		}

		// Step 3: Native guard `deny` findings (immune to bypass and declarative allow).
		const bypass = requiresInteraction || policy.agent.mode !== undefined ? false : isBypassOn();
		// NotebookEdit rewrites a file: the native guard judges it as an Edit of its notebook (sensitive paths, plan and
		// acceptEdits modes, outside-project writes). Declarative rules keep its own name.
		const nativeTool = tool === "NotebookEdit" ? "Edit" : tool;
		const nativeInput =
			tool === "NotebookEdit" && typeof guardInput.notebook_path === "string"
				? { ...guardInput, file_path: guardInput.notebook_path }
				: guardInput;
		const native =
			nativeTool !== undefined && isGuardedTool(nativeTool)
				? evaluateNativeGuard({
						tool: nativeTool,
						input: nativeInput,
						mode: rawMode,
						cwd,
						project: projectRoot,
						bypass,
						additionalDirectories: policy.additionalDirectories,
						blockWritesOutsideWorkingDirectories: policy.blockWritesOutsideWorkingDirectories,
						workingDirectoriesExclude: policy.workingDirectoriesExclude,
						mcpReadOnly: host.annotations?.readOnlyHint,
						child: process.env.NYCODE_SUBAGENT === "1",
						isolated: process.env.NYCODE_SUBAGENT_ISOLATED === "1",
						isolatedWorktreeRoot: process.env.NYCODE_SUBAGENT_WORKTREE || undefined,
					})
				: undefined;
		if (tool !== undefined && native !== undefined && native.modeVerdict.kind !== "allow")
			auditVerdict(native.modeVerdict, tool, guardInput, cwd);
		if (native?.nativeDeny !== undefined) {
			emitPermissionAudit("block", toolName, native.nativeDeny);
			return { block: true, reason: native.nativeDeny };
		}

		// Step 3.5: `_meta["anthropic/requiresUserInteraction"] === true` is enforced BEFORE bypass/allow/mode.
		if (requiresInteraction) {
			const reason = `Tool "${toolName}" requires explicit user interaction (_meta["anthropic/requiresUserInteraction"]).`;
			if (!ctx.hasUI) {
				emitPermissionAudit("block", toolName, reason);
				return { block: true, reason };
			}
			return await resolveAsk(toolName, reason, ctx);
		}

		// Step 4: Declarative `ask` rules.
		if (ruleMatch.kind === "ask") {
			if (bypass) return undefined;
			const reason = `Confirmação necessária por regra declarativa (${ruleMatch.rule})`;
			if (mode === "dontAsk") {
				const deniedReason = `Denied in dontAsk mode: ${reason}`;
				emitPermissionAudit("block", toolName, deniedReason);
				return { block: true, reason: deniedReason };
			}
			return await resolveAsk(toolName, reason, ctx);
		}

		// Step 5: Declarative `allow` rules (never skips steps 2 or 3, nor plan mode's read-only decision).
		if (ruleMatch.kind === "allow" && mode !== "plan") return undefined;

		// Step 6: Permission mode decision (`default`, `acceptEdits`, `auto`, `plan`, `dontAsk`, `bypassPermissions`).
		if (native !== undefined && native.modeVerdict.kind === "deny") {
			const why = policy.agent.failClosed ? ` (${policy.rules.diagnostics.at(-1)})` : "";
			const reason = `${native.modeVerdict.reason}${why}`;
			emitPermissionAudit("block", toolName, reason);
			return { block: true, reason };
		}

		const mcpDestructiveAsk =
			toolName.startsWith("mcp__") &&
			host.annotations?.destructiveHint === true &&
			host.annotations.readOnlyHint !== true &&
			!bypass
				? `MCP tool ${toolName} declares destructiveHint: true`
				: undefined;

		// "Always allow" is offered only on the final native ask and the classifier's fallback: a declarative ask
		// would beat the saved allow. A session approval is honored at the same point (every deny and ask is behind us),
		// never in plan mode and never past an agent layer that refuses the call.
		const askNative = (reason: string) => {
			if (mode !== "plan" && !agentRefuses && host.sessionApprovals?.allows(ruleCall)) return undefined;
			const rule =
				mode === "plan"
					? undefined
					: savedRuleFor({
							tool: tool ?? toolName,
							input: ruleInput,
							cwd,
							projectRoot,
							projectApproved,
						});
			return resolveAsk(
				toolName,
				reason,
				ctx,
				rule === undefined ? undefined : { rule, cwd, session: host.sessionApprovals },
			);
		};

		const isShellCall = tool === "Bash" || tool === "PowerShell" || (tool === "run" && guardInput.action === "start");
		if (mode === "auto" && !bypass) {
			const autoPolicy = resolveAutoModePolicy({ cwd, projectApproved });
			const needsClassifier =
				native?.modeVerdict.kind === "ask" ||
				mcpDestructiveAsk !== undefined ||
				(autoPolicy.classifyAllShell && isShellCall);
			if (needsClassifier) {
				const askReason =
					mcpDestructiveAsk ??
					(native?.modeVerdict.kind === "ask" ? native.modeVerdict.reason : "autoMode.classifyAllShell enabled");
				if (autoPolicy.disabledByPolicy) {
					return await resolveAsk(toolName, `${askReason} (auto mode disabled by managed policy)`, ctx);
				}
				const verdict = await classifyPermissionAsk({
					toolName: tool ?? toolName,
					input: guardInput,
					cwd,
					askReason,
					policy: autoPolicy,
					ctx,
				});
				switch (verdict.kind) {
					case "allow":
						return undefined;
					case "hard_deny": {
						const reason = `Auto mode hard-denied: ${verdict.reason}`;
						emitPermissionAudit("block", toolName, reason);
						return { block: true, reason };
					}
					case "soft_deny": {
						const reason = verdict.retryHint
							? `Auto mode denied: ${verdict.reason} (${verdict.retryHint})`
							: `Auto mode denied: ${verdict.reason}`;
						emitPermissionAudit("block", toolName, reason);
						return { block: true, reason };
					}
					case "fallback_ask":
						return await askNative(`${askReason} (${verdict.reason})`);
				}
			}
		}

		const finalAskReason =
			mcpDestructiveAsk ??
			(native !== undefined && native.modeVerdict.kind === "ask" ? native.modeVerdict.reason : undefined);
		if (finalAskReason === undefined) return undefined;
		return await askNative(finalAskReason);
	} catch (error) {
		const reason = failure(error);
		if (guardFailOpen()) {
			emitPermissionAudit("fail_open", toolName, reason);
			return undefined;
		}
		emitPermissionAudit("engine_error", toolName, reason);
		return { block: true, reason };
	}
}

/**
 * Decides a human-typed `!cmd` / `!!cmd` (`user_bash`) before PreToolUse hooks and execution.
 * Enforces engine check, declarative `deny`, native catastrophic/`readDenied` `deny` findings,
 * and explicit declarative `ask` rules without prompting for ordinary human shell commands.
 */
export async function gateUserBash(
	command: string,
	host: GateHost,
	cwd?: string,
): Promise<ToolCallEventResult | undefined> {
	try {
		const engine = globalPermissionsEngine();
		const unavailable = engineUnavailable(engine);
		if (unavailable !== undefined) {
			emitPermissionAudit("engine_unavailable", "bash", unavailable);
			return { block: true, reason: unavailable };
		}

		const ctx = host.runner.createContext();
		const effectiveCwd = cwd || ctx.cwd || process.cwd();
		const projectRoot = checkoutRoot(effectiveCwd);
		const policy = loadPermissionPolicy({
			cwd: effectiveCwd,
			projectRoot,
			projectApproved: isProjectApprovedSilently({ ...ctx, cwd: effectiveCwd }),
		});

		const rawMode = process.env.NYCODE_PERMISSION_MODE?.trim() || policy.defaultMode;
		const mode = currentMode(rawMode);
		const bypass = isBypassOn();

		// Declarative `deny` rules.
		const ruleMatch = evaluateDeclarativeRules(policy.rules, {
			nycodeName: "bash",
			claudeName: "Bash",
			input: { command },
			anchors: { cwd: effectiveCwd, projectRoot, home: os.homedir() },
		});
		if (ruleMatch.kind === "deny") {
			const reason = `Bloqueado por regra declarativa (${ruleMatch.rule})`;
			emitPermissionAudit("block", "bash", reason);
			return { block: true, reason };
		}

		// Native guard `deny` findings ONLY (catastrophic commands and secret reads).
		const found = checkBash(command, abspath(effectiveCwd));
		const denies = found.filter(([level]) => level === "deny").map(([, reason]) => reason);
		if (denies.length > 0) {
			const reason = `Bloqueado pelo guard: ${unique(denies)}`;
			emitPermissionAudit("block", "bash", reason);
			return { block: true, reason };
		}

		// Explicit declarative `ask` rules (never prompt for native asks on human `!cmd`).
		if (ruleMatch.kind === "ask" && !bypass) {
			const reason = `Confirmação necessária por regra declarativa (${ruleMatch.rule})`;
			if (mode === "dontAsk") {
				const deniedReason = `Denied in dontAsk mode: ${reason}`;
				emitPermissionAudit("block", "bash", deniedReason);
				return { block: true, reason: deniedReason };
			}
			return await resolveAsk("bash", reason, ctx);
		}

		return undefined;
	} catch (error) {
		const reason = failure(error);
		if (guardFailOpen()) {
			emitPermissionAudit("fail_open", "bash", reason);
			return undefined;
		}
		emitPermissionAudit("engine_error", "bash", reason);
		return { block: true, reason };
	}
}
