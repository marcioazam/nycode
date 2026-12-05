/**
 * Plan-mode policy for MCP tools, read-only subagents, and plan-file write/edit paths.
 */

import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

import { getAgentDir } from "../../../config.ts";
import { type AgentConfig, discoverAgents } from "../../subagent/registry/agents.ts";

/**
 * Built-in tools a subagent may carry in `tools:` for plan mode: no edit, write or subagent. `bash` is allowed for
 * parity with Claude Code's Explore/Plan agents; the child inherits NYCODE_PLAN_READONLY (index.ts), which holds its bash
 * to plan mode's allowlist.
 */
const PLAN_AGENT_TOOLS = new Set([
	"read",
	"bash",
	"grep",
	"find",
	"ls",
	"tool_search",
	"web_fetch",
	"todo",
	"lsp_diagnostics",
	"lsp_hover",
	"lsp_definition",
	"lsp_references",
	"lsp_symbols",
]);

/** What plan mode knows about the session's tools: the registry (with MCP annotations) and the user's allowlist. */
export interface PlanToolPolicy {
	tools: ReadonlyArray<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
	/** `plan.readOnlyTools` of the settings: tool names or `*` globs such as `mcp__docs__*`. */
	userReadOnly: readonly string[];
	/** Agent definitions to judge; defaults to the user-scope agents on disk. */
	agents?: readonly AgentConfig[];
	/** Session working directory (avoids global process.cwd()). */
	cwd?: string;
	/** Active session plan file; when set, write/edit is restricted strictly to this file. */
	activePlanFile?: string;
}

const EMPTY_POLICY: PlanToolPolicy = { tools: [], userReadOnly: [] };

function globMatches(pattern: string, name: string): boolean {
	// `*` is the only wildcard: match the fixed parts in order (no regex built from settings text, no backtracking)
	const parts = pattern.split("*");
	const head = parts[0] ?? "";
	if (parts.length === 1) return name === head;
	const tail = parts[parts.length - 1] ?? "";
	if (name.length < head.length + tail.length || !name.startsWith(head) || !name.endsWith(tail)) return false;
	let pos = head.length;
	const end = name.length - tail.length;
	for (const part of parts.slice(1, -1)) {
		const at = name.indexOf(part, pos);
		if (at < 0 || at + part.length > end) return false;
		pos = at + part.length;
	}
	return true;
}

/** An MCP tool runs in plan mode only when its server marked it `readOnlyHint: true` or the user listed it. */
function mcpToolVerdict(name: string, policy: PlanToolPolicy): ToolVerdict {
	if (policy.userReadOnly.some((pattern) => globMatches(pattern, name))) return { ok: true };
	const tool = policy.tools.find((t) => t.name === name);
	if (tool?.annotations?.readOnlyHint === true) return { ok: true };
	return {
		ok: false,
		reason: tool
			? "MCP tool is not marked readOnlyHint; list it in settings plan.readOnlyTools to allow it"
			: "unknown MCP tool; list it in settings plan.readOnlyTools to allow it",
	};
}

/** One entry of an agent's `tools:`: a read-only built-in, or an MCP tool (or `*` glob) that is read-only by the rule above. */
function agentToolIsReadOnly(entry: string, policy: PlanToolPolicy): boolean {
	if (PLAN_AGENT_TOOLS.has(entry)) return true;
	if (!entry.startsWith("mcp__")) return false;
	if (!entry.includes("*")) return mcpToolVerdict(entry, policy).ok;
	if (policy.userReadOnly.includes(entry)) return true;
	const matched = policy.tools.filter((t) => globMatches(entry, t.name));
	return matched.length > 0 && matched.every((t) => mcpToolVerdict(t.name, policy).ok);
}

/** Why an agent may not run in plan mode; undefined when its `tools:` are all read-only. Fail closed. */
function agentRejection(agent: AgentConfig | undefined, policy: PlanToolPolicy): string | undefined {
	if (!agent) return "unknown agent";
	if (!agent.tools?.length) return "agent has no tools: field (unrestricted)";
	const bad = agent.tools.filter((t) => !agentToolIsReadOnly(t, policy));
	return bad.length === 0 ? undefined : `tools not read-only: ${bad.join(", ")}`;
}

/** Directory where plan mode may write its plan files. */
export function plansDir(configuredDir?: string, cwd?: string): string {
	const envDir = process.env.NYCODE_PLANS_DIR?.trim();
	if (envDir) return envDir;
	const raw = configuredDir?.trim();
	if (raw) {
		const expanded = raw === "~" || raw.startsWith("~/") ? join(homedir(), raw.slice(1)) : raw;
		return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd ?? process.cwd(), expanded);
	}
	return join(getAgentDir(), "plans");
}

export interface ToolVerdict {
	ok: boolean;
	reason?: string;
}

function canonicalTarget(abs: string): { ok: true; real: string } | { ok: false; reason: string } {
	try {
		return { ok: true, real: realpathSync(abs) };
	} catch {
		// A dangling symlink would let write create its target outside the plans dir.
		if (lstatSync(abs, { throwIfNoEntry: false })?.isSymbolicLink()) return { ok: false, reason: "dangling symlink" };
		return { ok: true, real: join(realpathSync(dirname(abs)), basename(abs)) };
	}
}

function planFilePathVerdict(
	input: Record<string, unknown>,
	dir: string,
	cwd?: string,
	activePlanFile?: string,
): ToolVerdict {
	const raw = input.path;
	if (typeof raw !== "string" || raw === "") return { ok: false, reason: "missing path" };
	const expanded = raw === "~" || raw.startsWith("~/") ? join(homedir(), raw.slice(1)) : raw;
	const abs = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd ?? process.cwd(), expanded);
	if (!abs.endsWith(".md")) return { ok: false, reason: "only .md plan files" };
	try {
		mkdirSync(dir, { recursive: true });
		const root = realpathSync(dir);
		const target = canonicalTarget(abs);
		if (!target.ok) return target;
		if (!target.real.startsWith(root + sep)) {
			return { ok: false, reason: `only .md files inside ${dir}` };
		}
		if (activePlanFile) {
			const expected = canonicalTarget(resolve(activePlanFile));
			if (!expected.ok) return expected;
			if (target.real !== expected.real) {
				return { ok: false, reason: `only active plan file ${activePlanFile}` };
			}
		}
		return { ok: true };
	} catch {
		// unresolvable parent or unwritable plans dir: refuse below
	}
	return { ok: false, reason: `only .md files inside ${dir}` };
}

function agentFieldOf(entry: unknown): unknown {
	return typeof entry === "object" && entry !== null && "agent" in entry ? entry.agent : undefined;
}

function subagentVerdict(input: Record<string, unknown>, policy: PlanToolPolicy): ToolVerdict {
	const items = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
	const names = [input.agent, ...items(input.tasks).map(agentFieldOf), ...items(input.chain).map(agentFieldOf)].filter(
		(n) => n !== undefined,
	);
	// resume reopens any earlier run, a writer included; a project scope lets a local agent shadow an allowlisted name.
	if (input.resume !== undefined) return { ok: false, reason: "resume is not allowed in plan mode" };
	if (input.agentScope !== undefined && input.agentScope !== "user")
		return { ok: false, reason: "only agentScope user" };
	if (names.length === 0) return { ok: true };
	const agents = policy.agents ?? discoverAgents(policy.cwd ?? process.cwd(), "user").agents;
	const bad = names.flatMap((n) => {
		const why =
			typeof n === "string"
				? agentRejection(
						agents.find((a) => a.name === n),
						policy,
					)
				: "invalid agent name";
		return why === undefined ? [] : [`${String(n)} (${why})`];
	});
	return bad.length === 0 ? { ok: true } : { ok: false, reason: `non-read-only agent: ${bad.join("; ")}` };
}

/** Plan-mode rules for tools beyond the fixed list: MCP tools, subagent agents, write/edit paths. */
export function isPlanModeToolAllowed(
	toolName: string,
	input: Record<string, unknown>,
	dir: string = plansDir(),
	policy: PlanToolPolicy = EMPTY_POLICY,
): ToolVerdict {
	if (toolName.startsWith("mcp__")) return mcpToolVerdict(toolName, policy);
	if (toolName === "subagent") return subagentVerdict(input ?? {}, policy);
	if (toolName === "write" || toolName === "edit") {
		return planFilePathVerdict(input ?? {}, dir, policy.cwd, policy.activePlanFile);
	}
	return { ok: true };
}
