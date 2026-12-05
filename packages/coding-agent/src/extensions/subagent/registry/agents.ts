/**
 * Agent discovery and configuration
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CONFIG_DIR_NAME, getBuiltinAgentsDir } from "../../../config.ts";
import { builtinResourceDir, resolveResourcesMarker } from "../../../core/resources/builtin-resources.ts";
import { sanitizeInline } from "../../../core/tools/renderers/format.ts";
import { stripFrontmatter } from "../../../text/frontmatter.ts";
import { escapeXmlAttr } from "../../../text/xml-escape.ts";
// The same mapping a command's `allowed-tools` gets: an agent's `tools:` is the same
// Claude field, and `--tools` is an exact-name allowlist, so a name Nycode has no tool for
// is not merely ignored, it narrows the child's registry.
import { coerceGrantItems, parseToolGrants } from "../../_shared/commands/command-file.ts";
import { parseClaudeFrontmatter } from "../../_shared/commands/frontmatter.ts";
import { findModel } from "../../_shared/model/model-lookup.ts";
import { ancestorDirs, findNearestDir } from "../../_shared/project/project-root.ts";
import { sharedSlot } from "../../_shared/seams/shared-slot.ts";
import { userConfigDir } from "../../_shared/settings/config-dir.ts";
import { installedPlugins, pluginComponentPath } from "../../_shared/settings/plugins.ts";
import { errorMessage, isRecord } from "../../_shared/util/values.ts";

/**
 * `tools:` may be a comma-separated string (the Claude Code format) or a YAML block
 * list. Anything else returns null: a restriction that failed to parse must not run
 * the agent unrestricted.
 *
 * As in Claude Code, a scope on a grant (`Bash(git log:*)`, `Bash()`) does not limit
 * the agent: it gets the base tool. An entry whose scope does not close is unrecognized
 * and grants nothing. It is dropped, since a comma inside it would split into a real
 * tool in the child's --tools; when nothing else is left it is kept verbatim so the
 * launch refuses and names it (see unresolvedToolsError). A *disallow* entry denies
 * the whole tool, scoped or not, which is the safe direction.
 */
function parseToolsField(raw: unknown, granting: boolean): string[] | undefined | null {
	if (raw === undefined) return undefined;
	// Shares the command parser's splitting, so a comma inside an argument scope stays
	// inside it here too: split naively, `Bash(mv, write, cp)` grants the child Nycode's real `write`.
	if (raw !== null && !Array.isArray(raw) && typeof raw !== "string") return null;
	if (Array.isArray(raw) && raw.some((item) => typeof item !== "string")) return null;
	const items = coerceGrantItems(raw);
	if (!items) return null;
	const unclosed = granting ? items.filter((item) => item.includes("(") && !item.trim().endsWith(")")) : [];
	const tools = parseToolGrants(items.filter((item) => !unclosed.includes(item)))?.tools ?? [];
	if (tools.length > 0) return tools;
	return unclosed.length > 0 ? unclosed : undefined;
}

/** Discovery runs on every roster build and every subagent call, and a rejected file
 * is rejected again each time. Each distinct warning is printed once per process so
 * it informs without flooding the terminal. The set lives in a shared slot because Nycode
 * loads a fresh module instance for every session and /reload. */
const warnedSlot = sharedSlot<Set<string>>("subagent.agent-warnings");
function warnOnce(message: string): void {
	const safe = sanitizeInline(message);
	let warned = warnedSlot.get();
	if (!warned) {
		warned = new Set();
		warnedSlot.set(warned);
	}
	if (warned.has(safe)) return;
	warned.add(safe);
	console.warn(safe);
}

/**
 * Claude Code model aliases name Anthropic tiers. Nycode's resolver would partial-match
 * one against an authenticated Anthropic provider, but for every other setup the
 * child exits at boot on an unresolvable --model. Running on the session model
 * (Claude's `inherit`) is the degradation that works everywhere; users who want a
 * tier pinned should name a concrete model id.
 */
const CLAUDE_MODEL_ALIASES = new Set(["sonnet", "opus", "haiku", "fable", "inherit"]);

function parseModelField(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const model = raw.trim();
	return model && !CLAUDE_MODEL_ALIASES.has(model.toLowerCase()) ? model : undefined;
}

/** The tier alias an agent asked for, kept so it can be resolved against the models
 * this user is actually authenticated for. `inherit` is not a tier: it means the
 * session model, which is also the fallback when a tier is unavailable. */
function parseModelAlias(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const alias = raw.trim().toLowerCase();
	return alias !== "inherit" && CLAUDE_MODEL_ALIASES.has(alias) ? alias : undefined;
}

/** Resolve a Claude tier alias to a concrete model id the user can actually run.
 * Returning undefined leaves the child on the session model, which is what the
 * unresolvable case degraded to before and still does. */
export function resolveModelAlias(
	alias: string | undefined,
	available: ReadonlyArray<{ id: string; name?: string; provider?: string }>,
): string | undefined {
	if (!alias || alias === "inherit") return undefined;
	return findModel(alias, available)?.id;
}

/** Nycode's extended thinking levels; Claude's effort values are a subset, so they map 1:1. */
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

function parseEffortField(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const effort = raw.trim().toLowerCase();
	return THINKING_LEVELS.has(effort) ? effort : undefined;
}

/** Claude's agent `memory:` scopes: a persistent per-agent store for cross-session
 * learning, separate from the parent conversation's auto memory. */
export type AgentMemoryScope = "user" | "project" | "local";

/** Anything other than the three scopes is ignored, so the agent still runs, just
 * without memory; a typo in an optional enhancement should not drop the agent. */
function parseMemoryField(raw: unknown): AgentMemoryScope | undefined {
	if (typeof raw !== "string") return undefined;
	const scope = raw.trim().toLowerCase();
	if (scope === "user" || scope === "project" || scope === "local") return scope;
	return undefined;
}

/** Claude's `skills` frontmatter: a comma string or YAML list of skill names. */
function parseSkillsField(raw: unknown): string[] | undefined {
	let names: string[] = [];
	if (Array.isArray(raw)) names = raw.map(String);
	else if (typeof raw === "string") names = raw.split(",");
	const cleaned = names.map((name) => name.trim()).filter(Boolean);
	return cleaned.length > 0 ? cleaned : undefined;
}

/** The skill roots a child's `skills:` preload searches: the claude-skills roots plus the
 * project `.nycode/skills` ancestors, nearest first, ahead of the base list — project skills
 * are the most specific scope, and Nycode's own loader already gives `.nycode/skills`
 * precedence over the claude bridge in the parent session (shadowingSkillPaths). The trust
 * gate is the one the project `.claude/skills` entries of the base list carry: untrusted,
 * the repository contributes nothing. */
export function subagentSkillRoots(cwd: string, claudeRoots: string[], trusted: boolean): string[] {
	if (!trusted) return claudeRoots;
	return [...ancestorDirs(cwd, path.join(CONFIG_DIR_NAME, "skills")), ...claudeRoots];
}

/** Inline the named skills into an agent's prompt. Claude preloads a subagent's
 * `skills` at startup rather than letting it discover them, and a child Nycode process
 * does not inherit the parent's skill discovery, so the bodies travel in the prompt.
 * A name that resolves to nothing is reported rather than dropped: a silently missing
 * instruction is worse than a visible gap. */
const MAX_PRELOADED_SKILLS = 32;
const SKILL_TAG_RE = /<(\/?skill\b)/gi;

export function withPreloadedSkills(prompt: string, skills: string[] | undefined, skillDirs: string[]): string {
	if (!skills || skills.length === 0) return prompt;
	const sections: string[] = [];
	const capped = skills.slice(0, MAX_PRELOADED_SKILLS);
	for (const name of capped) {
		const safeName = escapeXmlAttr(sanitizeInline(name));
		const body = readSkillBody(name, skillDirs);
		sections.push(
			body === undefined
				? `<skill name="${safeName}">(skill not found)</skill>`
				: `<skill name="${safeName}">\n${body.trim().replace(SKILL_TAG_RE, "&lt;$1")}\n</skill>`,
		);
	}
	return `${prompt}\n\n## Preloaded skills\n\n${sections.join("\n\n")}`;
}

/** A skill name is a single directory or file stem, never a path. The name comes from
 * agent frontmatter, which a repository can control, and the body is inlined into the
 * prompt sent to the model, so a traversal would be an arbitrary-file read. */
const SKILL_NAME = /^[\p{L}\p{N}_.-]+$/u;

/** Read one candidate file, but only if it really sits under `root` once symlinks
 * are resolved. Both sides are canonicalised: on macOS /var is itself a symlink, so
 * comparing a resolved path against an unresolved root rejects every valid read. */
function readConfined(candidate: string, root: string): string | undefined {
	try {
		const real = fs.realpathSync(candidate);
		if (real !== root && !real.startsWith(root + path.sep)) return undefined;
		const read = readBoundedRegularFile(real, MAX_AGENT_FILE_BYTES);
		if (read.kind !== "ok") return undefined;
		const raw = read.content;
		try {
			const parsed = parseClaudeFrontmatter<Record<string, unknown>>(raw);
			if (parsed.frontmatter["disable-model-invocation"] === true) return undefined;
			return parsed.body;
		} catch {
			return stripFrontmatter(raw);
		}
	} catch {
		return undefined;
	}
}

function readSkillBody(name: string, skillDirs: string[]): string | undefined {
	if (!SKILL_NAME.test(name) || name === "." || name === "..") return undefined;
	for (const dir of skillDirs) {
		let root: string;
		try {
			root = fs.realpathSync(dir);
		} catch {
			continue; // a skills directory that does not exist simply contributes nothing
		}
		for (const candidate of [path.join(dir, name, "SKILL.md"), path.join(dir, `${name}.md`)]) {
			const body = readConfined(candidate, root);
			if (body !== undefined) return body;
		}
	}
	return undefined;
}

/** permissionMode has no Nycode equivalent; 'plan' means a research agent, so translate
 * the intent into a read-only toolset unless the file pins tools itself. */
const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"];

/** The agent's name per Claude's naming rules: a plugin agent registers under the
 * scoped id `<plugin>:<name>` with the filename standing in for a missing name;
 * elsewhere the frontmatter name is required and `:` is reserved for plugin ids,
 * so a file carrying one is not loaded. */
function agentName(frontmatter: Record<string, unknown>, filePath: string, pluginName?: string): string | null {
	const declared = typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
	if (pluginName !== undefined) return `${pluginName}:${declared || path.basename(filePath, ".md")}`;
	if (!declared) return null;
	if (declared.includes(":")) {
		warnOnce(
			`nycode-subagent: ignoring agent ${filePath}: names cannot contain ":", which is reserved for plugin-scoped identifiers`,
		);
		return null;
	}
	return declared;
}

/** The text after a frontmatter block Nycode's parser rejected, so stripFrontmatter throws too. */
function bodyAfterFrontmatter(content: string): string {
	const normalized = content.replace(/\r\n/g, "\n");
	if (!normalized.startsWith("---\n")) return normalized.trim();
	const close = normalized.indexOf("\n---", 3);
	if (close === -1) return "";
	return normalized.slice(close + 4).trim();
}

/**
 * An agent file's frontmatter and body; null when the file is rejected. Claude Code
 * treats a plugin agent differently: `hooks` and `permissionMode` are ignored "for
 * security reasons", and frontmatter that does not parse loads the agent with every
 * field ignored rather than skipping it.
 */
function readAgentFile(
	content: string,
	filePath: string,
	pluginName?: string,
): { frontmatter: Record<string, unknown>; body: string } | null {
	try {
		const parsed = parseClaudeFrontmatter<Record<string, unknown>>(content);
		if (pluginName === undefined) return parsed;
		const frontmatter = { ...parsed.frontmatter };
		delete frontmatter.hooks;
		delete frontmatter.permissionMode;
		delete frontmatter.permissions;
		return { frontmatter, body: parsed.body };
	} catch (error) {
		if (pluginName !== undefined) return { frontmatter: {}, body: bodyAfterFrontmatter(content) };
		// Malformed YAML must not abort discovery for the whole directory, but a silent drop
		// reads as "that agent does not exist", so it is named like the other rejections here.
		warnOnce(
			`nycode-subagent: ignoring agent ${filePath}: its frontmatter could not be parsed (${errorMessage(error)})`,
		);
		return null;
	}
}

/** Parse one agent markdown file; null when it is not a usable agent definition. */
/** The `agents:` frontmatter (docs/subagent-routing-2026-11-13.md): which agents this one may spawn. Absent or
 * unparseable = every agent (no key); `[]` = none. */
export function parseAgentsField(raw: unknown): { agents: string[] } | Record<string, never> {
	let names: string[] | undefined;
	if (Array.isArray(raw)) names = raw.map(String);
	else if (typeof raw === "string" && raw.trim()) names = raw.split(",");
	if (!names) return {};
	return { agents: names.map((name) => name.trim()).filter(Boolean) };
}

function parseAgentFile(
	content: string,
	source: AgentSource,
	filePath: string,
	pluginName?: string,
): AgentConfig | null {
	const parsed = readAgentFile(content, filePath, pluginName);
	if (!parsed) return null;
	const { frontmatter, body } = parsed;
	const name = agentName(frontmatter, filePath, pluginName);
	const pluginDescription = pluginName === undefined ? "" : `Agent from ${pluginName} plugin`;
	const description =
		typeof frontmatter.description === "string" && frontmatter.description
			? frontmatter.description
			: pluginDescription;
	if (!name || !description) return null;
	const tools = parseToolsField(frontmatter.tools, true);
	if (tools === null) {
		// A silent drop reads as "agent does not exist"; say why.
		warnOnce(`nycode-subagent: ignoring agent ${filePath}: its tools: grant could not be parsed`);
		return null;
	}
	const disallowedTools = parseToolsField(frontmatter.disallowedTools, false);
	if (disallowedTools === null) {
		warnOnce(`nycode-subagent: ignoring agent ${filePath}: its disallowedTools: field could not be parsed`);
		return null;
	}
	const isolation = parseIsolationField(frontmatter.isolation);
	if (isolation === null) {
		// isolation is a declared safety boundary: an unrecognized value must reject
		// the definition rather than run the agent against the real checkout.
		warnOnce(
			// Sanitized before JSON quoting: JSON escapes would otherwise carry an OSC payload into the text.
			`nycode-subagent: ignoring agent ${filePath}: isolation value ${JSON.stringify(sanitizeInline(String(frontmatter.isolation)))} is not supported (only "worktree" is)`,
		);
		return null;
	}
	const permissions = parsePermissionsField(frontmatter.permissions);
	if (permissions === null) {
		// A malformed value must not run unrestricted: `mode` would be lost and its rules mis-read.
		warnOnce(
			`nycode-subagent: ignoring agent ${filePath}: its permissions: field is malformed (allow/ask/deny take lists of rule strings, mode is default, dontAsk or plan)`,
		);
		return null;
	}
	const resolvedTools = tools ?? (frontmatter.permissionMode === "plan" ? [...READ_ONLY_TOOLS] : undefined);
	const model = parseModelField(frontmatter.model);
	const effort = parseEffortField(frontmatter.effort);
	const modelAlias = parseModelAlias(frontmatter.model);
	const skills = parseSkillsField(frontmatter.skills);
	const memory = parseMemoryField(frontmatter.memory);
	const maxTurns = parseMaxTurns(frontmatter.maxTurns);
	const hooks = isRecord(frontmatter.hooks) ? frontmatter.hooks : undefined;
	return {
		name,
		description,
		...(resolvedTools !== undefined ? { tools: resolvedTools } : {}),
		...(disallowedTools !== undefined ? { disallowedTools } : {}),
		...(model !== undefined ? { model } : {}),
		...(effort !== undefined ? { effort } : {}),
		...(modelAlias !== undefined ? { modelAlias } : {}),
		...(skills !== undefined ? { skills } : {}),
		...parseAgentsField(frontmatter.agents),
		...(memory !== undefined ? { memory } : {}),
		...(maxTurns !== undefined ? { maxTurns } : {}),
		...(frontmatter.summarizeOnMaxTurns === true ? { summarizeOnMaxTurns: true as const } : {}),
		...(permissions !== undefined ? { permissions } : {}),
		...(isolation !== undefined ? { isolation } : {}),
		...(hooks !== undefined ? { hooks } : {}),
		...(frontmatter.background === true ? { background: true } : {}),
		...(frontmatter.omitClaudeMd === true ? { omitClaudeMd: true } : {}),
		...(frontmatter.override === true ? { override: true } : {}),
		systemPrompt: body,
		source,
		filePath,
	};
}

/** Claude's `isolation:` field: `worktree` (case-insensitive) runs the child in a
 * temporary git worktree. Absent is fine (undefined); any other value is null so
 * the caller rejects the definition instead of silently dropping the boundary. */
function parseIsolationField(raw: unknown): "worktree" | undefined | null {
	if (raw === undefined) return undefined;
	if (typeof raw === "string" && raw.trim().toLowerCase() === "worktree") return "worktree";
	return null;
}

/** Claude's MCP tool entries in agent `tools`/`disallowedTools`:
 * - `mcp__*` covers every MCP tool from any server;
 * - exact tool names (`mcp__<server>__<tool>`) translate to Nycode's sanitized/hashed
 *   registered name (literal case-insensitive match first so collision-hashed tools stay
 *   distinct, then dash-folded fallback);
 * - server-wide entries (`mcp__<server>` or `mcp__<server>__*`) cover every tool of that server.
 * Matching folds case and dashes like hook matchers do. An entry that matches nothing is
 * kept verbatim (harmless to Nycode's exact-name filter), so a server that failed to
 * connect is not silently dropped from a deny list. */
export function expandMcpToolPatterns(
	entries: string[],
	aliases: ReadonlyArray<{ nycode: string; claude: string }>,
): string[] {
	const fold = (name: string): string => name.toLowerCase().replaceAll("-", "_");
	const expanded: string[] = [];
	for (const entry of entries) {
		const lower = entry.toLowerCase();
		const folded = fold(entry);
		if (!folded.startsWith("mcp__")) {
			expanded.push(entry);
			continue;
		}
		if (folded === "mcp__*") {
			const all = aliases.map((alias) => alias.nycode);
			if (all.length === 0) expanded.push(entry);
			else expanded.push(...all);
			continue;
		}
		if (!folded.endsWith("__*")) {
			const literalExact = aliases
				.filter((alias) => alias.claude.toLowerCase() === lower || alias.nycode.toLowerCase() === lower)
				.map((alias) => alias.nycode);
			if (literalExact.length > 0) {
				expanded.push(...literalExact);
				continue;
			}
			const foldedExact = aliases.filter((alias) => fold(alias.claude) === folded).map((alias) => alias.nycode);
			if (foldedExact.length > 0) {
				expanded.push(...foldedExact);
				continue;
			}
		}
		// Only `mcp__<server>` (no second `__`) and `mcp__<server>__*` are server-wide patterns;
		// an unmatched exact `mcp__<server>__<tool>` must not act as a prefix for other tools.
		const server = folded.endsWith("__*")
			? folded.slice(0, -3)
			: !folded.slice("mcp__".length).includes("__")
				? folded
				: undefined;
		const matches =
			server === undefined
				? []
				: aliases.filter((alias) => fold(alias.claude).startsWith(`${server}__`)).map((alias) => alias.nycode);
		if (matches.length === 0) expanded.push(entry);
		else expanded.push(...matches);
	}
	return [...new Set(expanded)];
}

/** Claude's `maxTurns`: a positive integer cap on the subagent's agentic turns.
 * Anything else (0, negative, non-number) is ignored, so the run is uncapped. */
function parseMaxTurns(raw: unknown): number | undefined {
	return typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;
}

const PERMISSION_RULE_LISTS = ["allow", "ask", "deny"] as const;
const ALLOWED_PERMISSION_KEYS = new Set<string>([...PERMISSION_RULE_LISTS, "mode"]);

/** Nycode's `permissions:` frontmatter: rule lists and a mode for this agent's child (env NYCODE_AGENT_PERMISSIONS).
 * Absent or empty is undefined; unknown keys or malformed values return null so the caller rejects the definition
 * rather than silently running less restricted. */
function parsePermissionsField(raw: unknown): AgentPermissions | undefined | null {
	if (raw === undefined) return undefined;
	if (!isRecord(raw)) return null;
	for (const key of Object.keys(raw)) {
		if (!ALLOWED_PERMISSION_KEYS.has(key)) return null;
	}
	const permissions: AgentPermissions = {};
	for (const key of PERMISSION_RULE_LISTS) {
		const list = raw[key];
		if (list === undefined) continue;
		if (!Array.isArray(list)) return null;
		const rules: string[] = [];
		for (const rule of list) {
			if (typeof rule !== "string") return null;
			const trimmed = rule.trim();
			if (trimmed) rules.push(trimmed);
		}
		if (rules.length > 0) permissions[key] = rules;
	}
	const mode = raw.mode;
	if (mode !== undefined) {
		if (mode !== "default" && mode !== "dontAsk" && mode !== "plan") return null;
		permissions.mode = mode;
	}
	return Object.keys(permissions).length > 0 ? permissions : undefined;
}

export interface AgentPermissions {
	allow?: string[];
	ask?: string[];
	deny?: string[];
	mode?: "default" | "dontAsk" | "plan";
}

export type AgentScope = "user" | "project" | "both";

export interface AgentConfig {
	name: string;
	description: string;
	tools?: string[];
	disallowedTools?: string[];
	model?: string;
	effort?: string;
	/** Claude tier alias (`sonnet`/`opus`/`haiku`) when the file named one. */
	modelAlias?: string;
	/** Skill names to inline into the child's prompt, per Claude's `skills` field. */
	skills?: string[];
	/** Agents this one may spawn (frontmatter `agents:`); absent = all, `[]` = none. */
	agents?: string[];
	/** Persistent per-agent memory scope, per Claude's `memory:` field. */
	memory?: AgentMemoryScope;
	/** Cap on the child's agentic turns, enforced by killing at the turn boundary. */
	maxTurns?: number;
	/** Nycode's `summarizeOnMaxTurns: true`: one extra tool-less turn at the cap writes a summary. */
	summarizeOnMaxTurns?: true;
	/** Nycode's `permissions:` for the child: `mode` only narrows and never grants bypass; the rule lists carry the trust of the agent file's origin (settings-like). Ignored for plugin agents. */
	permissions?: AgentPermissions;
	/** Claude's `isolation: worktree`: run the child in a temporary git worktree. */
	isolation?: "worktree";
	/** Claude's frontmatter `hooks`, scoped to this subagent: passed to the child
	 * via env, with Stop converted to SubagentStop (see agentHooksEnv). */
	hooks?: Record<string, unknown>;
	/** Claude's `background: true`: keep this agent in the background even when
	 * asked to run it in the foreground. */
	background?: boolean;
	/** Skip loading project/user CLAUDE.md/AGENTS.md context files in this subagent. */
	omitClaudeMd?: boolean;
	/** `override: true`: this file intentionally replaces a built-in agent of the same name (no warning). */
	override?: true;
	systemPrompt: string;
	source: AgentSource;
	filePath: string;
}

export interface AgentDiscoveryResult {
	agents: AgentConfig[];
	projectAgentsDir: string | null;
}

/** Maximum size of one agent definition markdown file (256 KiB). Prevents unbounded
 * synchronous reads from oversized files or virtual/procfs files whose stat size is 0. */
export const MAX_AGENT_FILE_BYTES = 256 * 1024;

export type BoundedReadResult =
	| { kind: "ok"; content: string }
	| { kind: "not-file" }
	| { kind: "too-large" }
	| { kind: "io" };

/** Read a regular file non-blockingly up to `maxBytes`. Rejects special files (FIFOs, /dev/zero)
 * and oversized or procfs-like streams before buffering the whole file in memory. */
export function readBoundedRegularFile(realPath: string, maxBytes: number): BoundedReadResult {
	let stat: fs.Stats;
	try {
		stat = fs.statSync(realPath);
	} catch {
		return { kind: "io" };
	}
	if (!stat.isFile()) return { kind: "not-file" };
	if (stat.size > maxBytes) return { kind: "too-large" };
	let fd: number | undefined;
	try {
		fd = fs.openSync(realPath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
		const fdStat = fs.fstatSync(fd);
		if (!fdStat.isFile()) return { kind: "not-file" };
		if (fdStat.size > maxBytes) return { kind: "too-large" };
		const buf = Buffer.allocUnsafe(maxBytes + 1);
		let total = 0;
		while (total <= maxBytes) {
			const n = fs.readSync(fd, buf, total, buf.length - total, null);
			if (n === 0) break;
			total += n;
		}
		if (total > maxBytes) return { kind: "too-large" };
		return { kind: "ok", content: buf.subarray(0, total).toString("utf-8") };
	} catch {
		return { kind: "io" };
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

/** Read an agent markdown file safely: resolve symlinks, confine project-scoped symlinks
 * to the project agents directory (user/builtin/plugin agents may still symlink regular
 * files from dotfiles), require a regular file so special files like /dev/zero or FIFOs
 * never hang discovery, and cap bytes read at MAX_AGENT_FILE_BYTES. */
function readAgentMarkdown(filePath: string, confinedRoot: string | undefined): string | undefined {
	let realPath: string;
	try {
		realPath = fs.realpathSync(filePath);
	} catch {
		return undefined;
	}
	if (confinedRoot !== undefined && realPath !== confinedRoot && !realPath.startsWith(confinedRoot + path.sep)) {
		warnOnce(
			`nycode-subagent: ignoring agent ${filePath}: symlink target resolves outside the project agents directory`,
		);
		return undefined;
	}
	const read = readBoundedRegularFile(realPath, MAX_AGENT_FILE_BYTES);
	switch (read.kind) {
		case "ok":
			return read.content;
		case "not-file":
			warnOnce(`nycode-subagent: ignoring agent ${filePath}: not a regular file`);
			return undefined;
		case "too-large":
			warnOnce(
				`nycode-subagent: ignoring agent ${filePath}: exceeds the ${MAX_AGENT_FILE_BYTES}-byte agent file limit`,
			);
			return undefined;
		case "io":
			return undefined;
	}
}

/** Claude scans .claude/agents recursively so agents can be organized into
 * subfolders (agents/review/, agents/research/); the walk mirrors that. */
function loadAgentsFromDir(
	dir: string,
	source: AgentSource,
	pluginName?: string,
	confinedRoot?: string,
): AgentConfig[] {
	const agents: AgentConfig[] = [];

	let root = confinedRoot;
	if (root === undefined && source === "project") {
		try {
			root = fs.realpathSync(dir);
		} catch {
			return agents;
		}
	}

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return agents; // a missing or unreadable directory contributes nothing
	}

	for (const entry of entries) {
		const filePath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			agents.push(...loadAgentsFromDir(filePath, source, pluginName, root));
			continue;
		}
		if (!entry.name.endsWith(".md")) continue;
		if (!entry.isFile() && !entry.isSymbolicLink()) continue;

		const content = readAgentMarkdown(filePath, root);
		if (content === undefined) continue;

		const agent = parseAgentFile(
			// The user's own agents name built-in files the same way (`${NYCODE_RESOURCES}/rules/ref/agent-contract.md`).
			source === "builtin" || source === "user" ? resolveResourcesMarker(content) : content,
			source,
			filePath,
			pluginName,
		);
		if (agent) agents.push(agent);
	}

	return agents;
}

function buildAgentMap(
	userAgents: AgentConfig[],
	projectAgents: AgentConfig[],
	scope: AgentScope,
): Map<string, AgentConfig> {
	const agentMap = new Map<string, AgentConfig>();
	const register = (agents: AgentConfig[]): void => {
		for (const agent of agents) {
			const replaced = agentMap.get(agent.name);
			if (
				replaced?.source === "builtin" &&
				(agent.source === "user" || agent.source === "project") &&
				!agent.override
			) {
				warnOnce(
					`nycode-subagent: ${agent.filePath} replaces the built-in agent "${agent.name}" (${replaced.filePath}); add "override: true" to its frontmatter to confirm`,
				);
			}
			agentMap.set(agent.name, agent);
		}
	};
	// user agents first so project agents win on name conflicts
	if (scope !== "project") register(userAgents);
	if (scope !== "user") register(projectAgents);
	return agentMap;
}

export type AgentSource = "user" | "project" | "builtin" | "plugin";

/** Bundled default agents (Explore, Plan, general-purpose), lowest precedence (resources/agents come right after). */
const BUILTIN_AGENTS_DIR = getBuiltinAgentsDir();

/** Agent directories of every enabled plugin, each with its plugin name (Claude
 * scopes plugin agent ids as `<plugin>:<name>`): `agents/` unless the manifest
 * points elsewhere. Plugins are user-installed, so user scope only decides. */
function pluginAgentDirs(home: string): Array<{ dir: string; pluginName: string }> {
	return installedPlugins(home).flatMap((plugin) => {
		const declared = plugin.manifest.agents;
		const dirs = Array.isArray(declared) ? declared : [typeof declared === "string" ? declared : "agents"];
		return dirs
			.map((dir) => pluginComponentPath(plugin, String(dir)))
			.filter((dir): dir is string => dir !== undefined)
			.map((dir) => ({ dir, pluginName: plugin.name }));
	});
}

export function discoverAgents(cwd: string, scope: AgentScope): AgentDiscoveryResult {
	const userDir = path.join(userConfigDir(), "agents");
	const projectNycodeDir = findNearestDir(cwd, path.join(CONFIG_DIR_NAME, "agents"));
	const resourceAgentsDir = builtinResourceDir("agents");
	// Claude scans every .claude/agents between cwd and the repository root, the
	// definition closest to cwd winning a name clash; root-first load order makes
	// the nearer directory's entry overwrite in the map below.
	const projectClaudeDirs = ancestorDirs(cwd, path.join(".claude", "agents")).reverse();

	// Plugins load after builtins and before the user's own dirs, so a user agent
	// wins a name clash with a plugin's.
	const userAgents =
		scope === "project"
			? []
			: [
					...loadAgentsFromDir(BUILTIN_AGENTS_DIR, "builtin"),
					// K6: the embedded agents (resources/agents) replace the bundled three of the same name
					...(resourceAgentsDir ? loadAgentsFromDir(resourceAgentsDir, "builtin") : []),
					...pluginAgentDirs(os.homedir()).flatMap((entry) =>
						loadAgentsFromDir(entry.dir, "plugin", entry.pluginName),
					),
					...loadAgentsFromDir(userDir, "user"),
				];
	// project .claude/agents loads first so project .nycode/agents wins on name conflicts
	const projectAgents =
		scope === "user"
			? []
			: [
					...projectClaudeDirs.flatMap((dir) => loadAgentsFromDir(dir, "project")),
					...(projectNycodeDir ? loadAgentsFromDir(projectNycodeDir, "project") : []),
				];

	const agentMap = buildAgentMap(userAgents, projectAgents, scope);
	return { agents: Array.from(agentMap.values()), projectAgentsDir: projectNycodeDir };
}
