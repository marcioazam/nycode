/**
 * "Always allow" rules saved from the permission prompt: derives the narrowest `permissions.allow` entry for
 * one call and keeps them in `<cwd>/.nycode/settings.local.json` (atomic, deduplicated). Only approved projects
 * outside the home directory may save, the same condition `policy.ts` applies before it reads that file.
 *
 * A rule is offered only when it matches exactly the call that was asked about: text with `*` (the matcher treats
 * it as a wildcard, so a literal command containing one would become a broad rule) or path glob characters is
 * refused, and the derived rule is replayed through the evaluator before it is offered. File rules are also refused
 * for paths the guard treats as sensitive and for the `.nycode/` and `.claude/` folders.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { isHome } from "../../extensions/_shared/project/project-root.ts";
import { cliSettings } from "../../extensions/_shared/settings/cli-settings.ts";
import { isRecord } from "../../extensions/_shared/util/values.ts";
import { writeFileAtomicSync } from "../../fs/atomic-write.ts";
import { isSensitivePath } from "./guard/rules/edit.ts";
import {
	type CompiledPermissionRules,
	compilePermissionRules,
	evaluateDeclarativeRules,
	type RuleCall,
} from "./rules/evaluate.ts";
import { asNycodeReadsIt } from "./rules/tool-target.ts";

export interface SavedRuleRequest {
	/** The tool as the gate names it for the guard (`Bash`, `WebFetch`, `Edit`, `mcp__srv__tool`, ...). */
	tool: string;
	/** The call input as the declarative rules see it. */
	input: Record<string, unknown>;
	cwd: string;
	projectRoot: string;
	projectApproved: boolean;
}

export type PersistResult = { kind: "saved" } | { kind: "duplicate" } | { kind: "failed"; reason: string };

export type RemoveResult = { kind: "removed"; rule: string } | { kind: "missing" } | { kind: "failed"; reason: string };

/** Characters a path rule would read as glob syntax, plus a trailing slash (which means "everything below"). */
const PATH_GLOB = /[*?[\]{}\\]|\/$/;

const AGENT_CONFIG_DIRS: ReadonlySet<string> = new Set([CONFIG_DIR_NAME, ".claude"]);

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function shellRule(tool: string, input: Record<string, unknown>): string | undefined {
	const command = text(input.command).trim();
	if (command === "" || command.includes("*") || command.includes("\n")) return undefined;
	return `${tool}(${command})`;
}

function webRule(input: Record<string, unknown>): string | undefined {
	let host: string;
	try {
		host = new URL(text(input.url)).hostname;
	} catch {
		return undefined;
	}
	if (host === "" || host.includes("*")) return undefined;
	return `WebFetch(domain:${host})`;
}

function fileRule(tool: string, input: Record<string, unknown>, cwd: string): string | undefined {
	const named = text(input.file_path) || text(input.path);
	if (named === "") return undefined;
	const absolute = path.resolve(cwd, asNycodeReadsIt(named));
	if (PATH_GLOB.test(absolute)) return undefined;
	// A saved allow outranks the guard's ask: for paths the guard protects, or the agent's own config folders (a
	// rewritten settings file or hook would widen later permissions), the prompt must stay on every call.
	if (isSensitivePath(absolute, cwd) || absolute.split("/").some((seg) => AGENT_CONFIG_DIRS.has(seg)))
		return undefined;
	// `//path` anchors the rule at the filesystem root.
	return `${tool}(/${absolute})`;
}

function mcpRule(tool: string): string | undefined {
	// `mcp__srv` alone covers a whole server; only `mcp__srv__tool` is exact.
	if (tool.includes("*") || !tool.slice("mcp__".length).includes("__")) return undefined;
	return tool;
}

function candidateRule(request: SavedRuleRequest): string | undefined {
	const { tool, input, cwd } = request;
	if (tool.startsWith("mcp__")) return mcpRule(tool);
	switch (tool) {
		case "Bash":
		case "PowerShell":
			return shellRule(tool, input);
		case "WebFetch":
			return webRule(input);
		case "Edit":
		case "MultiEdit":
			return fileRule("Edit", input, cwd);
		case "Write":
			return fileRule("Write", input, cwd);
		default:
			return undefined;
	}
}

/** Whether this project may keep saved rules: approved, and not the home directory (it is never a project). */
export function canSaveRules(cwd: string, projectApproved: boolean): boolean {
	return projectApproved && !isHome(cwd) && cliSettings().sources.has("local");
}

/** The narrow `permissions.allow` entry for this call, or undefined when "always allow" must not be offered. */
export function savedRuleFor(request: SavedRuleRequest): string | undefined {
	if (!canSaveRules(request.cwd, request.projectApproved)) return undefined;
	const rule = candidateRule(request);
	if (rule === undefined) return undefined;
	const rules: CompiledPermissionRules = compilePermissionRules({ allow: [rule] });
	const call = {
		nycodeName: request.tool,
		claudeName: request.tool,
		input: request.input,
		anchors: { cwd: request.cwd, projectRoot: request.projectRoot, home: os.homedir() },
	};
	return rules.allow.length === 1 && evaluateDeclarativeRules(rules, call).kind === "allow" ? rule : undefined;
}

/**
 * "Allow for this session": the same narrow rules, kept only in memory by the session that owns this set (never
 * written to disk, cleared when the session ends). The gate consults it where it would otherwise ask, so it sits
 * below every deny and ask; matching reuses the declarative evaluator.
 */
export class SessionApprovals {
	private readonly rules = new Set<string>();
	private compiled: CompiledPermissionRules | undefined;

	add(rule: string): void {
		this.rules.add(rule);
		this.compiled = undefined;
	}

	clear(): void {
		this.rules.clear();
		this.compiled = undefined;
	}

	allows(call: RuleCall): boolean {
		if (this.rules.size === 0) return false;
		this.compiled ??= compilePermissionRules({ allow: [...this.rules] });
		return evaluateDeclarativeRules(this.compiled, call).kind === "allow";
	}
}

const localFile = (cwd: string): string => path.join(cwd, CONFIG_DIR_NAME, "settings.local.json");

type Loaded = { kind: "ok"; settings: Record<string, unknown> } | { kind: "failed"; reason: string };

/** The file as JSON; a missing file is empty, an unreadable or non-object one is refused so it is never overwritten. */
function load(file: string): Loaded {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT"
			? { kind: "ok", settings: {} }
			: { kind: "failed", reason: `cannot read ${file}` };
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		return isRecord(parsed)
			? { kind: "ok", settings: parsed }
			: { kind: "failed", reason: `${file} is not a JSON object` };
	} catch {
		return { kind: "failed", reason: `${file} is not valid JSON` };
	}
}

const allowList = (settings: Record<string, unknown>): string[] => {
	const allow = isRecord(settings.permissions) ? settings.permissions.allow : undefined;
	return Array.isArray(allow) ? allow.filter((entry): entry is string => typeof entry === "string") : [];
};

function store(file: string, settings: Record<string, unknown>, allow: string[]): void {
	const permissions = isRecord(settings.permissions) ? settings.permissions : {};
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(
		file,
		`${JSON.stringify({ ...settings, permissions: { ...permissions, allow } }, null, "\t")}\n`,
	);
}

/** Adds `rule` to `<cwd>/.nycode/settings.local.json` `permissions.allow` (atomic, no duplicates). */
export function persistAllowRule(cwd: string, rule: string): PersistResult {
	const file = localFile(cwd);
	const loaded = load(file);
	if (loaded.kind === "failed") return loaded;
	const allow = allowList(loaded.settings);
	if (allow.includes(rule)) return { kind: "duplicate" };
	try {
		store(file, loaded.settings, [...allow, rule]);
	} catch (error) {
		return { kind: "failed", reason: error instanceof Error ? error.message : String(error) };
	}
	return { kind: "saved" };
}

/** The local `permissions.allow` rules, in file order; an unreadable file lists none. */
export function listSavedRules(cwd: string): string[] {
	const loaded = load(localFile(cwd));
	return loaded.kind === "ok" ? allowList(loaded.settings) : [];
}

/** Removes the rule at the 1-based `position` of `listSavedRules`. */
export function removeSavedRule(cwd: string, position: number): RemoveResult {
	const file = localFile(cwd);
	const loaded = load(file);
	if (loaded.kind === "failed") return loaded;
	const allow = allowList(loaded.settings);
	const rule = allow[position - 1];
	if (rule === undefined) return { kind: "missing" };
	try {
		store(
			file,
			loaded.settings,
			allow.filter((_, index) => index !== position - 1),
		);
	} catch (error) {
		return { kind: "failed", reason: error instanceof Error ? error.message : String(error) };
	}
	return { kind: "removed", rule };
}
