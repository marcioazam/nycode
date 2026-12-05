/**
 * Unified `skill` tool and per-turn skill frontmatter scoping (`allowed-tools`,
 * `disallowed-tools`, `model`, `effort`, `context: fork`, `paths:`).
 *
 * Replaces the plugin-only `plugin_skill` tool so the model invokes every discovered
 * skill (enterprise, user, project, builtin, and plugin) through one tool, running
 * `$ARGUMENTS`, `${NYCODE_SKILL_DIR}`, `${CLAUDE_SKILL_DIR}`, `@path`, hooks, turn
 * overrides, and `context: fork` delegation consistently.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import {
	type ParsedCommand,
	type PathRuleTool,
	parseCommandFile,
	substituteVars,
} from "../_shared/commands/command-file.ts";
import { parseClaudeFrontmatter } from "../_shared/commands/frontmatter.ts";
import { createTurnOverride } from "../_shared/commands/turn-override.ts";
import { isPlanModeState, PLAN_MODE_CHANNEL } from "../_shared/events/plan-mode-state.ts";
import { isProjectApprovedSilently } from "../_shared/project/project-approval.ts";
import { checkoutRoot } from "../_shared/project/project-root.ts";
import { matchesBashRules } from "../_shared/rules/bash-rules.ts";
import { matchesPathRules } from "../_shared/rules/path-rules.ts";
import {
	agentNamesIn,
	matchesAgentRules,
	matchesDomainRules,
	matchesSkillRules,
} from "../_shared/rules/scope-rules.ts";
import { fileToolTarget } from "../_shared/rules/tool-target.ts";
import { errorMessage } from "../_shared/util/values.ts";
import { capForContext } from "../_shared/web/output-guard.ts";
import { type CommandPlugin, commandVars, type VarContext } from "../claude-commands/expand.ts";
import { slashCommandBudget, slashCommandToolDescription } from "../claude-commands/index.ts";
import { type ModelLike, resolveCommandModel, scopedPathRules, scopeVerdict } from "../claude-commands/scope.ts";
import type { ExpandSkill } from "./plugin-skills.ts";

export interface UnifiedSkillEntry {
	name: string;
	alias?: string;
	description: string;
	argumentHint?: string;
	whenToUse?: string;
	filePath: string;
	plugin?: CommandPlugin;
	isPlugin: boolean;
	paths?: string[];
	disableModelInvocation: boolean;
}

export interface SkillTurnScope {
	apply(parsed: ParsedCommand, ctx: ExtensionContext, filePath: string, plugin?: CommandPlugin): Promise<void>;
	reset(): void;
}

/** Expand NYCODE_SKILL_DIR placeholder alongside CLAUDE_SKILL_DIR in skill bodies. */
export function expandSkillDirVar(text: string, skillDir: string): string {
	return text.replace(/\$\{NYCODE_SKILL_DIR\}/g, () => skillDir);
}

/** Per-turn frontmatter overrides (`allowed-tools`, `disallowed-tools`, `model`, `effort`),
 * restored on `agent_settled` and `session_shutdown`. */
export function createSkillTurnScope(nycode: ExtensionAPI): SkillTurnScope {
	let pendingRestore: string[] | undefined;
	let tookAway = new Set<string>();
	let pendingBashRules: string[] | undefined;
	let pendingDomainRules: string[] | undefined;
	let pendingAgentRules: string[] | undefined;
	let pendingSkillRules: string[] | undefined;
	let pendingPathRules: Partial<Record<PathRuleTool, string[]>> | undefined;

	const modelOverride = createTurnOverride<ModelLike>({
		set: async (model) => {
			try {
				await nycode.setModel?.(model as Parameters<typeof nycode.setModel>[0]);
			} catch (error) {
				console.warn(`nycode-skills: could not restore model: ${errorMessage(error)}`);
			}
		},
	});
	const effortOverride = createTurnOverride<string>({
		set: (level) => nycode.setThinkingLevel?.(level as Parameters<typeof nycode.setThinkingLevel>[0]),
	});

	const liftToolScope = (): void => {
		pendingBashRules = undefined;
		pendingDomainRules = undefined;
		pendingAgentRules = undefined;
		pendingSkillRules = undefined;
		pendingPathRules = undefined;
		const original = pendingRestore;
		if (!original) return;
		const active = nycode.getActiveTools?.() ?? [];
		const keep = new Set([...active, ...tookAway]);
		nycode.setActiveTools?.([
			...original.filter((tool) => keep.has(tool)),
			...active.filter((tool) => !original.includes(tool)),
		]);
		pendingRestore = undefined;
		tookAway = new Set();
	};

	const reset = (): void => {
		pendingRestore = undefined;
		tookAway = new Set();
		pendingBashRules = undefined;
		pendingDomainRules = undefined;
		pendingAgentRules = undefined;
		pendingSkillRules = undefined;
		pendingPathRules = undefined;
		modelOverride.reset();
		effortOverride.reset();
	};

	nycode.on("agent_settled", () => {
		void modelOverride.settle();
		void effortOverride.settle();
		liftToolScope();
	});

	nycode.events?.on?.(PLAN_MODE_CHANNEL, (data) => {
		if (isPlanModeState(data) && !data.active) liftToolScope();
	});

	nycode.on("session_shutdown", async () => {
		await modelOverride.settle();
		await effortOverride.settle();
		liftToolScope();
	});

	nycode.on("tool_call", (event, ctx) => {
		const input = event.input as Record<string, unknown>;
		const str = (v: unknown): string => (typeof v === "string" ? v : "");
		if (event.toolName === "bash")
			return scopeVerdict(pendingBashRules, "bash", "Command", str(input.command), (r) =>
				matchesBashRules(str(input.command), r),
			);
		if (event.toolName === "web_fetch")
			return scopeVerdict(pendingDomainRules, "web_fetch", "Url", str(input.url), (r) =>
				matchesDomainRules(str(input.url), r),
			);
		if (event.toolName === "subagent") {
			const names = agentNamesIn(input);
			return scopeVerdict(pendingAgentRules, "subagent", "Agents", names.join(", "), (r) =>
				matchesAgentRules(names, r),
			);
		}
		if (event.toolName === "slash_command" || event.toolName === "skill") {
			const subject = str(input.skill) || str(input.command);
			return scopeVerdict(pendingSkillRules, event.toolName, "Skill", subject, (r) => matchesSkillRules(subject, r));
		}
		const rules = pendingPathRules?.[event.toolName as PathRuleTool];
		if (!rules) return;
		const filePath = fileToolTarget(event) ?? "";
		const anchors = { cwd: ctx.cwd, projectRoot: checkoutRoot(ctx.cwd), home: os.homedir() };
		if (filePath && matchesPathRules(filePath, rules, anchors)) return;
		return {
			block: true,
			reason: `allowed-tools: ${event.toolName} is scoped for this skill.\nAllowed: ${rules.join(", ")}\nPath: ${filePath}`,
		};
	});

	const apply = async (
		parsed: ParsedCommand,
		ctx: ExtensionContext,
		filePath: string,
		plugin?: CommandPlugin,
	): Promise<void> => {
		const vars = commandVars(ctx, filePath, plugin);
		const getActive = nycode.getActiveTools;
		const setActive = nycode.setActiveTools;
		if (getActive && setActive) {
			if (parsed.allowedTools) {
				const original = pendingRestore ?? getActive();
				pendingRestore = original;
				// Granting Claude's "Skill" (mapped to "slash_command") also grants the unified "skill" tool.
				const expandedAllowed = parsed.allowedTools.includes("slash_command")
					? [...new Set([...parsed.allowedTools, "skill"])]
					: parsed.allowedTools;
				const granted = expandedAllowed.filter((tool) => original.includes(tool));
				if (granted.length > 0 || expandedAllowed.length === 0) setActive(granted);
				const activeSet = new Set(getActive());
				tookAway = new Set(original.filter((tool) => !activeSet.has(tool)));
				pendingBashRules = granted.includes("bash")
					? parsed.bashRules?.map((rule) => substituteVars(rule, vars))
					: undefined;
				pendingDomainRules = granted.includes("web_fetch") ? parsed.domainRules : undefined;
				pendingAgentRules = granted.includes("subagent") ? parsed.agentRules : undefined;
				pendingSkillRules =
					granted.includes("slash_command") || granted.includes("skill") ? parsed.skillRules : undefined;
				pendingPathRules = parsed.pathRules ? scopedPathRules(parsed.pathRules, granted, vars) : undefined;
			}
			if (parsed.disallowedTools && parsed.disallowedTools.length > 0) {
				const original = pendingRestore ?? getActive();
				pendingRestore = original;
				const disallowed = new Set(parsed.disallowedTools);
				if (disallowed.has("slash_command")) disallowed.add("skill");
				setActive(getActive().filter((tool) => !disallowed.has(tool)));
				const activeSet = new Set(getActive());
				tookAway = new Set(original.filter((tool) => !activeSet.has(tool)));
			}
		}

		const varCtx = ctx as unknown as VarContext;
		const targetModel = resolveCommandModel(parsed.model, varCtx.modelRegistry?.getAvailable?.() ?? []);
		if (targetModel && varCtx.model && targetModel.id !== varCtx.model.id && nycode.setModel) {
			modelOverride.arm(varCtx.model);
			try {
				await nycode.setModel(targetModel as Parameters<typeof nycode.setModel>[0]);
			} catch (error) {
				console.warn(`nycode-skills: could not switch to model ${targetModel.id}: ${errorMessage(error)}`);
			}
		}
		const currentLevel = varCtx.thinkingLevel ?? nycode.getThinkingLevel?.();
		if (parsed.effort && currentLevel && parsed.effort !== currentLevel && nycode.setThinkingLevel) {
			effortOverride.arm(currentLevel);
			nycode.setThinkingLevel(parsed.effort as Parameters<typeof nycode.setThinkingLevel>[0]);
		}
	};

	return { apply, reset };
}

/** Parse `{ skill, args?, command? }` into normalized skill name and argument string. */
export function parseSkillToolParams(params: { skill?: string; args?: string; command?: string }): {
	name: string;
	args: string;
} {
	if (typeof params.skill === "string" && params.skill.trim()) {
		const raw = params.skill.trim().replace(/^\//, "");
		const name = raw.startsWith("skill:") ? raw.slice(6) : raw;
		return { name, args: (params.args ?? "").trim() };
	}
	if (typeof params.command === "string" && params.command.trim()) {
		const line = params.command.trim().replace(/^\//, "");
		const space = line.search(/\s/);
		const rawName = space === -1 ? line : line.slice(0, space);
		const name = rawName.startsWith("skill:") ? rawName.slice(6) : rawName;
		const cmdArgs = space === -1 ? "" : line.slice(space + 1).trim();
		const args = (params.args ?? "").trim() || cmdArgs;
		return { name, args };
	}
	return { name: "", args: "" };
}

/** Read paths: frontmatter globs from a skill file, if declared. */
export function parseSkillPaths(filePath: string): string[] | undefined {
	try {
		const fm = parseClaudeFrontmatter<Record<string, unknown>>(fs.readFileSync(filePath, "utf-8")).frontmatter;
		const raw = fm.paths;
		if (Array.isArray(raw)) {
			const list = raw
				.filter((v): v is string => typeof v === "string")
				.map((s) => s.trim())
				.filter(Boolean);
			return list.length > 0 ? list : undefined;
		}
		if (typeof raw === "string") {
			const list = raw
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
			return list.length > 0 ? list : undefined;
		}
	} catch {
		// ignore unreadable frontmatter
	}
	return undefined;
}

/** Register the unified `skill` tool and lazy `paths:` activation hook. */
export function registerUnifiedSkillTool(
	nycode: ExtensionAPI,
	deps: {
		collectSkills: (ctx: ExtensionContext) => UnifiedSkillEntry[];
		expand: ExpandSkill;
		skillOverrideFor: (name: string, cwd: string, trusted: boolean) => string | undefined;
	},
): (ctx: ExtensionContext) => void {
	const catalog = new Map<string, UnifiedSkillEntry>();
	const activatedPaths = new Set<string>();
	let toolRegistered = false;
	let currentContextWindow: number | undefined;

	const describe = (contextWindow: number | undefined): string => {
		const listed = [...catalog.values()]
			.filter((entry) => !entry.disableModelInvocation && !(entry.paths && entry.paths.length > 0))
			.map((entry) => ({
				name: entry.name,
				description: entry.description,
				...(entry.argumentHint !== undefined ? { argumentHint: entry.argumentHint } : {}),
				...(entry.whenToUse !== undefined ? { whenToUse: entry.whenToUse } : {}),
			}));
		return slashCommandToolDescription(listed, slashCommandBudget(contextWindow)).replace(
			"Execute a custom slash command on the user's behalf. The command expands to instructions for you to follow in this conversation.",
			'Invoke a skill by name (`skill: "<name>"`, optional `args`). Expands dynamic placeholders, applies frontmatter tool/model/effort scopes, and runs `context: fork` skills in a subagent.',
		);
	};

	const findEntry = (typed: string): UnifiedSkillEntry | undefined =>
		catalog.get(typed) ?? [...catalog.values()].find((entry) => entry.alias === typed);

	const registerTool = (): void => {
		nycode.registerTool({
			name: "skill",
			label: "Skill",
			description: describe(currentContextWindow),
			prepareLoadout: () => ({ descriptions: { skill: describe(currentContextWindow) } }),
			parameters: Type.Object({
				skill: Type.Optional(
					Type.String({ description: 'Name of the skill to invoke, e.g. "pr-review" or "plugin:skill"' }),
				),
				args: Type.Optional(Type.String({ description: "Optional arguments passed to the skill" })),
				command: Type.Optional(
					Type.String({ description: 'Optional legacy invocation string, e.g. "/plugin:skill args"' }),
				),
			}),
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				const { name: typed, args } = parseSkillToolParams(params);
				if (!typed) throw new Error('skill tool requires "skill" (or "command") naming the skill to invoke.');
				const entry = findEntry(typed);
				if (!entry) {
					throw new Error(`Unknown skill: "${typed}". It is not available in this session.`);
				}
				const trusted = isProjectApprovedSilently(ctx);
				if (!entry.isPlugin) {
					const override = deps.skillOverrideFor(entry.name, ctx.cwd, trusted);
					if (override === "off" || override === "user-invocable-only") {
						throw new Error(
							`Skill "${entry.name}" cannot be invoked by the model (skillOverrides: ${override}).`,
						);
					}
				}
				const rawInvocation = entry.isPlugin
					? args
						? `/${entry.name} ${args}`
						: `/${entry.name}`
					: args
						? `/skill:${entry.name} ${args}`
						: `/skill:${entry.name}`;
				const outcome = await deps.expand(rawInvocation, ctx, {
					allowShell: false,
					...(signal ? { signal } : {}),
					inlineFork: true,
					modelInvocation: true,
				});
				if (!outcome || outcome.action === "handled") throw new Error(`Skill "${entry.name}" was not run.`);
				// Bounded like every other tool result: a skill that expands to a huge text must not flood the context.
				return { content: [{ type: "text" as const, text: capForContext(outcome.text) }], details: {} };
			},
		});
	};

	const resetPaths = (): void => activatedPaths.clear();
	nycode.on("session_compact", resetPaths);
	nycode.on("session_tree", resetPaths);

	// Lazy activation for skills declaring `paths:` globs when matching files are touched.
	nycode.on("tool_result", (event, ctx) => {
		const target = fileToolTarget(event);
		if (!target) return;
		const pathScoped = [...catalog.values()].filter(
			(entry) =>
				!entry.disableModelInvocation && entry.paths && entry.paths.length > 0 && !activatedPaths.has(entry.name),
		);
		if (pathScoped.length === 0) return;
		const anchors = { cwd: ctx.cwd, projectRoot: checkoutRoot(ctx.cwd), home: os.homedir() };
		const matched: UnifiedSkillEntry[] = [];
		for (const entry of pathScoped) {
			if (entry.paths && matchesPathRules(target, entry.paths, anchors)) {
				activatedPaths.add(entry.name);
				matched.push(entry);
			}
		}
		if (matched.length === 0) return;
		const lines = matched.map(
			(s) =>
				`<skill_available name="${s.name}" path="${s.filePath}">\n${s.description}${s.whenToUse ? ` ${s.whenToUse}` : ""}\nInvoke with skill({ skill: "${s.name}" }).\n</skill_available>`,
		);
		return { content: [...event.content, { type: "text" as const, text: lines.join("\n") }] };
	});

	return (ctx) => {
		activatedPaths.clear();
		catalog.clear();
		if (process.env.NYCODE_SUBAGENT_NO_SKILLS === "1") return;
		const trusted = isProjectApprovedSilently(ctx);
		for (const entry of deps.collectSkills(ctx)) {
			if (!entry.isPlugin) {
				const override = deps.skillOverrideFor(entry.name, ctx.cwd, trusted);
				if (override === "off") continue;
				if (override === "user-invocable-only") {
					catalog.set(entry.name, { ...entry, disableModelInvocation: true });
					continue;
				}
			}
			catalog.set(entry.name, entry);
		}
		currentContextWindow = ctx.model?.contextWindow;
		const hasModelInvocable = [...catalog.values()].some((entry) => !entry.disableModelInvocation);
		if (!toolRegistered && hasModelInvocable) {
			toolRegistered = true;
			registerTool();
		}
	};
}

/** Collect direct skills (SKILL.md directories and direct .md files) from a list of roots. */
export function collectLocalSkillEntries(roots: string[]): UnifiedSkillEntry[] {
	const entries: UnifiedSkillEntry[] = [];
	const seen = new Set<string>();
	for (const root of roots) {
		let dirEntries: fs.Dirent[];
		try {
			dirEntries = fs.readdirSync(root, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const item of dirEntries) {
			if (item.name.startsWith(".") || item.name === "node_modules") continue;
			const full = path.join(root, item.name);
			let isDir = item.isDirectory();
			let isFile = item.isFile();
			if (item.isSymbolicLink()) {
				try {
					const st = fs.statSync(full);
					isDir = st.isDirectory();
					isFile = st.isFile();
				} catch {
					continue;
				}
			}
			const filePath = isDir ? path.join(full, "SKILL.md") : isFile && item.name.endsWith(".md") ? full : undefined;
			if (!filePath || !fs.existsSync(filePath)) continue;
			let raw: string;
			try {
				raw = fs.readFileSync(filePath, "utf-8");
			} catch {
				continue;
			}
			let parsed: ParsedCommand;
			let fmName: string | undefined;
			try {
				parsed = parseCommandFile(raw);
				const declared = parseClaudeFrontmatter<Record<string, unknown>>(raw).frontmatter.name;
				if (typeof declared === "string" && declared.trim()) fmName = declared.trim();
			} catch {
				continue;
			}
			const fallbackName = isDir ? item.name : item.name.slice(0, -3);
			const name = fmName || fallbackName;
			if (seen.has(name)) continue;
			seen.add(name);
			const paths = parseSkillPaths(filePath);
			entries.push({
				name,
				description: parsed.description,
				...(parsed.argumentHint ? { argumentHint: parsed.argumentHint } : {}),
				...(parsed.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
				filePath,
				isPlugin: false,
				...(paths ? { paths } : {}),
				disableModelInvocation: parsed.disableModelInvocation,
			});
		}
	}
	return entries;
}
