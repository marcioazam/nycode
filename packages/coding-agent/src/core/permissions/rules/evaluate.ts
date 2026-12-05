/**
 * Declarative permission rule compiler and evaluator (`permissions.{allow,ask,deny}`).
 *
 * Enforces strict `deny > ask > allow` precedence regardless of specificity or settings
 * layer, supports built-in tools, `mcp__<server>` / `mcp__<server>__<tool>` / globs,
 * tool-native specifiers (`Bash(...)`, `Read(...)`, `Edit(...)`, `WebFetch(domain:...)`,
 * `Agent(...)`, `Skill(...)`) and `Tool(param:value)` in `deny`/`ask` lists.
 */

import { resolve } from "node:path";
import { escapeRegExp } from "../../../extensions/_shared/util/values.ts";
import { realpath } from "../guard/py-path.ts";
import { matchesBashActionRule, matchesBashRules } from "./bash-rules.ts";
import { CLAUDE_TOOL_MAP, foldToolName, isMcpToolName } from "./claude-tool-names.ts";
import { matchesPathRules, type PathAnchors } from "./path-rules.ts";
import {
	agentNamesIn,
	CONTENT_PARAMS,
	matchesAgentRules,
	matchesDomainRules,
	matchesParamRule,
	matchesSkillRules,
	type ParsedParamRule,
	parseParamRule,
} from "./scope-rules.ts";
import { asNycodeReadsIt } from "./tool-target.ts";

export type RuleAction = "deny" | "ask" | "allow";

type ToolMatcher =
	| { kind: "builtin"; nycodeName: string }
	| { kind: "mcp-server"; prefix: string }
	| { kind: "mcp-exact"; folded: string }
	| { kind: "mcp-glob"; regex: RegExp }
	| { kind: "exact"; folded: string };

type SpecifierMatcher =
	| { kind: "any" }
	| { kind: "never" }
	| { kind: "bash"; pattern: string }
	| { kind: "powershell"; pattern: string }
	| { kind: "path"; pattern: string }
	| { kind: "domain"; pattern: string }
	| { kind: "agent"; pattern: string }
	| { kind: "skill"; pattern: string }
	| { kind: "param"; rule: ParsedParamRule };

export interface CompiledRule {
	raw: string;
	action: RuleAction;
	tool: ToolMatcher;
	specifier: SpecifierMatcher;
}

export interface CompiledPermissionRules {
	deny: CompiledRule[];
	ask: CompiledRule[];
	allow: CompiledRule[];
	diagnostics: string[];
}

export type RuleMatch =
	| { kind: "deny"; rule: string }
	| { kind: "ask"; rule: string }
	| { kind: "allow"; rule: string }
	| { kind: "none" };

export interface RuleCall {
	nycodeName: string;
	claudeName?: string;
	mcpAlias?: string;
	input: Record<string, unknown>;
	anchors: PathAnchors;
}

const RULE_RE = /^([\w*-]+?)(?:\(([\s\S]*)\))?$/;
const FILE_SPECIFIER_TOOLS = new Set(["read", "edit", "write", "grep", "find", "ls"]);
const BASH_KNOWN_PARAMS = new Set([
	"timeout",
	"description",
	"run_in_background",
	"sandbox",
	"dangerouslyDisableSandbox",
]);
const warnedInvalidRules = new Set<string>();

function warnOnce(message: string, diagnostics: string[]): void {
	diagnostics.push(message);
	if (!warnedInvalidRules.has(message)) {
		warnedInvalidRules.add(message);
		console.warn(`nycode-permissions: ${message}`);
	}
}

function compileToolMatcher(rawTool: string): ToolMatcher {
	const folded = foldToolName(rawTool);
	if (folded.startsWith("mcp__")) {
		if (folded.includes("*")) {
			const src = folded.split("*").map(escapeRegExp).join("[^]*");
			// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- every literal piece is escaped by escapeRegExp; only `*` becomes `[^]*`
			return { kind: "mcp-glob", regex: new RegExp(`^${src}$`) };
		}
		// `mcp__<server>` (no second `__`) covers the whole server; `mcp__<server>__<tool>` is exact.
		const rest = folded.slice("mcp__".length);
		if (!rest.includes("__")) return { kind: "mcp-server", prefix: `${folded}__` };
		return { kind: "mcp-exact", folded };
	}
	const mapped = CLAUDE_TOOL_MAP[rawTool.trim().toLowerCase()];
	if (mapped !== undefined) return { kind: "builtin", nycodeName: mapped };
	return { kind: "exact", folded };
}

function compileParamOrFail(
	raw: string,
	action: RuleAction,
	parsed: ParsedParamRule,
	diagnostics: string[],
): SpecifierMatcher {
	if (action === "allow") {
		warnOnce(
			`ignoring "${raw}" in permissions.allow: Tool(param:value) syntax is only allowed in deny and ask rules`,
			diagnostics,
		);
		return { kind: "never" };
	}
	if (CONTENT_PARAMS.has(parsed.param)) {
		warnOnce(
			`ignoring "${raw}": parameter "${parsed.param}" is a primary content field; use native tool specifier syntax instead`,
			diagnostics,
		);
		return { kind: "never" };
	}
	return { kind: "param", rule: parsed };
}

function compileSpecifier(
	raw: string,
	action: RuleAction,
	tool: ToolMatcher,
	specifier: string | undefined,
	diagnostics: string[],
): SpecifierMatcher {
	if (specifier === undefined) return { kind: "any" };
	const trimmed = specifier.trim();
	if (trimmed === "") return { kind: "never" };
	const param = parseParamRule(trimmed);

	if (tool.kind === "builtin") {
		switch (tool.nycodeName) {
			case "bash":
			case "powershell": {
				// `Bash(git:*)` is legacy Bash prefix syntax, not a param:value rule.
				if (
					!trimmed.endsWith(":*") &&
					param &&
					(CONTENT_PARAMS.has(param.param) || BASH_KNOWN_PARAMS.has(param.param))
				) {
					return compileParamOrFail(raw, action, param, diagnostics);
				}
				return { kind: tool.nycodeName === "powershell" ? "powershell" : "bash", pattern: trimmed };
			}
			case "web_fetch": {
				if (param && param.param === "domain") return { kind: "domain", pattern: trimmed };
				if (param) return compileParamOrFail(raw, action, param, diagnostics);
				return { kind: "domain", pattern: trimmed };
			}
			case "subagent": {
				if (param) return compileParamOrFail(raw, action, param, diagnostics);
				return { kind: "agent", pattern: trimmed };
			}
			case "slash_command": {
				if (param) return compileParamOrFail(raw, action, param, diagnostics);
				return { kind: "skill", pattern: trimmed };
			}
			default: {
				if (FILE_SPECIFIER_TOOLS.has(tool.nycodeName)) {
					if (param) return compileParamOrFail(raw, action, param, diagnostics);
					return { kind: "path", pattern: trimmed };
				}
				if (param) return compileParamOrFail(raw, action, param, diagnostics);
				return { kind: "never" };
			}
		}
	}

	if (param) return compileParamOrFail(raw, action, param, diagnostics);
	return { kind: "never" };
}

function compileList(
	entries: readonly string[] | undefined,
	action: RuleAction,
	diagnostics: string[],
): CompiledRule[] {
	const compiled: CompiledRule[] = [];
	for (const entry of entries ?? []) {
		const raw = entry.trim();
		if (raw === "") continue;
		const match = RULE_RE.exec(raw);
		if (!match) {
			warnOnce(`ignoring malformed permission rule "${raw}"`, diagnostics);
			continue;
		}
		const tool = compileToolMatcher(match[1]);
		const specifier = compileSpecifier(raw, action, tool, match[2], diagnostics);
		compiled.push({ raw, action, tool, specifier });
	}
	return compiled;
}

export function compilePermissionRules(raw: {
	deny?: readonly string[];
	ask?: readonly string[];
	allow?: readonly string[];
}): CompiledPermissionRules {
	const diagnostics: string[] = [];
	return {
		deny: compileList(raw.deny, "deny", diagnostics),
		ask: compileList(raw.ask, "ask", diagnostics),
		allow: compileList(raw.allow, "allow", diagnostics),
		diagnostics,
	};
}

function toolMatchesCall(
	matcher: ToolMatcher,
	call: Pick<RuleCall, "nycodeName" | "claudeName" | "mcpAlias">,
): boolean {
	const foldedNycode = foldToolName(call.nycodeName);
	const foldedClaude = call.claudeName ? foldToolName(call.claudeName) : undefined;
	const foldedAlias = call.mcpAlias ? foldToolName(call.mcpAlias) : undefined;
	const canonicalNycode =
		CLAUDE_TOOL_MAP[call.nycodeName.trim().toLowerCase()] ??
		(call.claudeName ? CLAUDE_TOOL_MAP[call.claudeName.trim().toLowerCase()] : undefined) ??
		foldedNycode;

	switch (matcher.kind) {
		case "builtin":
			return (
				canonicalNycode === matcher.nycodeName ||
				foldedNycode === matcher.nycodeName ||
				(call.claudeName !== undefined &&
					CLAUDE_TOOL_MAP[call.claudeName.trim().toLowerCase()] === matcher.nycodeName)
			);
		case "mcp-server": {
			const cands = [foldedNycode, foldedClaude, foldedAlias].filter((c): c is string => c !== undefined);
			const bareServer = matcher.prefix.slice(0, -2);
			return cands.some((c) => c === bareServer || c.startsWith(matcher.prefix));
		}
		case "mcp-exact":
			return foldedNycode === matcher.folded || foldedClaude === matcher.folded || foldedAlias === matcher.folded;
		case "mcp-glob":
			return (
				(isMcpToolName(foldedNycode) && matcher.regex.test(foldedNycode)) ||
				(foldedClaude !== undefined && isMcpToolName(foldedClaude) && matcher.regex.test(foldedClaude)) ||
				(foldedAlias !== undefined && isMcpToolName(foldedAlias) && matcher.regex.test(foldedAlias))
			);
		case "exact":
			return foldedNycode === matcher.folded || foldedClaude === matcher.folded || foldedAlias === matcher.folded;
	}
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

function specifierMatchesCall(rule: CompiledRule, call: RuleCall): boolean {
	const { specifier } = rule;
	switch (specifier.kind) {
		case "any":
			return true;
		case "never":
			return false;
		case "bash":
		case "powershell": {
			const cmd = str(call.input.command);
			if (cmd.length === 0) return false;
			if (rule.action === "allow") return matchesBashRules(cmd, [specifier.pattern]);
			return matchesBashActionRule(cmd, specifier.pattern, rule.action);
		}
		case "path": {
			const named = str(call.input.file_path) || str(call.input.path);
			if (named.length === 0) return false;
			const target = asNycodeReadsIt(named);
			if (matchesPathRules(target, [specifier.pattern], call.anchors)) return true;
			// A deny or ask rule also judges where a symlink leads, or a link would walk around it. An allow rule stays
			// lexical: requiring the real path to match too would break a symlinked temp or home directory.
			return (
				rule.action !== "allow" &&
				matchesPathRules(realpath(resolve(call.anchors.cwd, target)), [specifier.pattern], call.anchors)
			);
		}
		case "domain":
			return matchesDomainRules(str(call.input.url), [specifier.pattern]);
		case "agent": {
			const names = agentNamesIn(call.input);
			if (rule.action === "allow") return matchesAgentRules(names, [specifier.pattern]);
			// For deny/ask, any matching agent in `agent`/`tasks`/`chain` triggers the rule.
			return names.some((name) => name.trim() === specifier.pattern.trim());
		}
		case "skill":
			return matchesSkillRules(str(call.input.command), [specifier.pattern]);
		case "param": {
			const isSubagent =
				rule.tool.kind === "builtin"
					? rule.tool.nycodeName === "subagent"
					: call.nycodeName === "subagent" || call.claudeName === "Agent";
			return matchesParamRule(call.input, specifier.rule, isSubagent);
		}
	}
}

function matchList(rules: readonly CompiledRule[], call: RuleCall): string | undefined {
	for (const rule of rules) {
		if (!toolMatchesCall(rule.tool, call)) continue;
		if (specifierMatchesCall(rule, call)) return rule.raw;
	}
	return undefined;
}

/** Whether a `deny` rule with no specifier names this tool, so no call to it can ever pass (`Bash(rm *)` does not). */
export function isToolFullyDenied(
	compiled: CompiledPermissionRules,
	tool: { nycodeName: string; claudeName?: string },
): boolean {
	return compiled.deny.some((rule) => rule.specifier.kind === "any" && toolMatchesCall(rule.tool, tool));
}

/**
 * Evaluates declarative permission rules with strict `deny > ask > allow` precedence.
 * For `allow` on compound shell commands (`cmd1 && cmd2`), also checks whether every
 * segment is covered by the union of matching `Bash(...)`/`PowerShell(...)` allow rules.
 */
export function evaluateDeclarativeRules(compiled: CompiledPermissionRules, call: RuleCall): RuleMatch {
	const denied = matchList(compiled.deny, call);
	if (denied !== undefined) return { kind: "deny", rule: denied };

	const asked = matchList(compiled.ask, call);
	if (asked !== undefined) return { kind: "ask", rule: asked };

	const allowed = matchList(compiled.allow, call);
	if (allowed !== undefined) return { kind: "allow", rule: allowed };

	// Compound shell allow: e.g. `allow: ["Bash(git status)", "Bash(npm test)"]` for `git status && npm test`.
	const cmd = str(call.input.command);
	if (cmd.length > 0) {
		const shellRules = compiled.allow.filter(
			(r) => (r.specifier.kind === "bash" || r.specifier.kind === "powershell") && toolMatchesCall(r.tool, call),
		);
		if (shellRules.length > 1) {
			const patterns = shellRules.map((r) => (r.specifier as { pattern: string }).pattern);
			if (matchesBashRules(cmd, patterns)) {
				return { kind: "allow", rule: shellRules.map((r) => r.raw).join(" + ") };
			}
		}
	}

	return { kind: "none" };
}
