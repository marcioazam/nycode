/**
 * Plugin skills under Claude Code's namespace. The skill loader names a skill by its directory under the fixed
 * `/skill:` prefix, which drops the plugin prefix, so plugin skills are not handed to it: they register here as
 * `/<plugin>:<skill>` commands for the user and through the `plugin_skill` tool for the model, and expand through
 * the same pipeline as every other Claude skill (claude-skills/index.ts).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import { parseCommandFile } from "../_shared/commands/command-file.ts";
import { parseClaudeFrontmatter } from "../_shared/commands/frontmatter.ts";
import { type InstalledPlugin, installedPlugins, pluginComponentPath } from "../_shared/settings/plugins.ts";
import { errorMessage, isDirectory } from "../_shared/util/values.ts";
import { type CommandPlugin, pluginCommands } from "../claude-commands/expand.ts";
import { parseSkillPaths, type UnifiedSkillEntry } from "./skill-tool.ts";

export interface PluginSkill {
	/** Claude's plugin skill name, `plugin:skill`. */
	name: string;
	/** `plugin:<directory>` when the frontmatter `name` differs from the directory: resolves, listed nowhere. */
	alias?: string;
	filePath: string;
	plugin: CommandPlugin;
}

/** Each warning once per process: discovery runs per session and per invocation. */
const warned = new Set<string>();
function warnOnce(message: string): void {
	if (warned.has(message)) return;
	warned.add(message);
	console.warn(message);
}

/** The manifest's `skills` entries plus the default `skills/`: Claude scans both, a declaration adds to the default.
 * A path that resolves outside the plugin root is dropped by pluginComponentPath. */
function pluginSkillDirs(plugin: InstalledPlugin): string[] {
	const declared = plugin.manifest.skills;
	const extra = Array.isArray(declared) ? declared.map(String) : typeof declared === "string" ? [declared] : [];
	return [...extra, "skills"]
		.map((entry) => pluginComponentPath(plugin, entry))
		.filter((dir): dir is string => dir !== undefined && isDirectory(dir));
}

function skillName(filePath: string, fallback: string): string {
	try {
		const declared = parseClaudeFrontmatter<Record<string, unknown>>(fs.readFileSync(filePath, "utf-8")).frontmatter
			.name;
		if (typeof declared === "string" && declared.trim()) return declared.trim();
	} catch {
		// Malformed frontmatter: named by its directory, as the loader does.
	}
	return fallback;
}

function isInsideRealRoot(targetPath: string, realRoot: string): boolean {
	const rel = path.relative(realRoot, targetPath);
	return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

/** The skills one directory holds (`<dir>/<name>/SKILL.md`), named `plugin:skill`. */
function skillsIn(dir: string, pluginName: string, plugin: CommandPlugin): PluginSkill[] {
	let realRoot: string;
	try {
		realRoot = fs.realpathSync(plugin.root);
	} catch {
		return [];
	}
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const found: PluginSkill[] = [];
	const seenRealDirs = new Set<string>();
	for (const entry of entries) {
		if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
		const subDir = path.join(dir, entry.name);
		try {
			const realSubDir = fs.realpathSync(subDir);
			if (!isInsideRealRoot(realSubDir, realRoot)) {
				warnOnce(`nycode-skills: ignoring ${subDir}, which resolves outside plugin root ${plugin.root}`);
				continue;
			}
			if (seenRealDirs.has(realSubDir)) continue;
			seenRealDirs.add(realSubDir);
		} catch {
			continue;
		}
		const filePath = path.join(subDir, "SKILL.md");
		let realFilePath: string;
		try {
			realFilePath = fs.realpathSync(filePath);
		} catch {
			continue;
		}
		if (!isInsideRealRoot(realFilePath, realRoot)) {
			warnOnce(`nycode-skills: ignoring ${filePath}, which resolves outside plugin root ${plugin.root}`);
			continue;
		}
		const own = skillName(filePath, entry.name);
		const name = own.startsWith(`${pluginName}:`) ? own : `${pluginName}:${own}`;
		const alias = `${pluginName}:${entry.name}`;
		found.push({ name, ...(alias === name ? {} : { alias }), filePath, plugin });
	}
	return found;
}

/** The skills enabled plugins ship. NOT SUPPORTED: Claude's single-skill layout (SKILL.md at the plugin root); the
 * root would also pull in hooks/, agents/ and commands/ as skills. */
export function pluginSkills(home: string = os.homedir()): PluginSkill[] {
	const plugins = installedPlugins(home);
	const commandNames = new Set(pluginCommands(plugins).map((command) => command.name));
	const byName = new Map<string, PluginSkill>();
	for (const plugin of plugins) {
		const info: CommandPlugin = {
			root: plugin.root,
			dataDir: plugin.dataDir,
			...(plugin.userConfig ? { userConfig: plugin.userConfig } : {}),
		};
		for (const skill of pluginSkillDirs(plugin).flatMap((dir) => skillsIn(dir, plugin.name, info))) {
			// A plugin command keeps its established name; two plugins declaring one name resolve to the first.
			if (commandNames.has(skill.name)) {
				warnOnce(`nycode-skills: /${skill.name} is a plugin command; ignoring ${skill.filePath}`);
				continue;
			}
			const existing = byName.get(skill.name);
			if (existing) {
				warnOnce(`nycode-skills: /${skill.name} from ${skill.filePath} is hidden by ${existing.filePath}`);
				continue;
			}
			byName.set(skill.name, skill);
		}
	}
	return [...byName.values()];
}

/** The plugin skill a qualified name addresses; a skill's own name wins over another skill's directory alias. */
export function findPluginSkill(skills: readonly PluginSkill[], name: string): PluginSkill | undefined {
	return skills.find((skill) => skill.name === name) ?? skills.find((skill) => skill.alias === name);
}

export type SkillExpansion = { action: "transform"; text: string } | { action: "handled" } | undefined;
export type ExpandSkill = (
	text: string,
	ctx: ExtensionContext,
	options?: { allowShell?: boolean; inlineFork?: boolean; modelInvocation?: boolean; signal?: AbortSignal },
) => Promise<SkillExpansion>;

/** Collect plugin skills as UnifiedSkillEntry items for the unified `skill` tool. */
export function collectPluginSkillEntries(home: string = os.homedir()): UnifiedSkillEntry[] {
	const entries: UnifiedSkillEntry[] = [];
	for (const skill of pluginSkills(home)) {
		let parsed: ReturnType<typeof parseCommandFile>;
		try {
			parsed = parseCommandFile(fs.readFileSync(skill.filePath, "utf-8"));
		} catch (error) {
			warnOnce(`nycode-skills: ignoring ${skill.filePath}: ${errorMessage(error)}`);
			continue;
		}
		const paths = parseSkillPaths(skill.filePath);
		entries.push({
			name: skill.name,
			...(skill.alias ? { alias: skill.alias } : {}),
			description: parsed.description,
			...(parsed.argumentHint ? { argumentHint: parsed.argumentHint } : {}),
			...(parsed.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
			filePath: skill.filePath,
			plugin: skill.plugin,
			isPlugin: true,
			...(paths ? { paths } : {}),
			disableModelInvocation: parsed.disableModelInvocation,
		});
	}
	return entries;
}

/** Registers plugin skills' user slash commands (`/<plugin>:<skill>`) per session.
 * Model invocation is served through the unified `skill` tool (`skill-tool.ts`). */
export function registerPluginSkills(nycode: ExtensionAPI, expand: ExpandSkill): (ctx: ExtensionContext) => void {
	const registered = new Set<string>();

	const registerCommand = (skill: PluginSkill, parsed: ReturnType<typeof parseCommandFile>): void => {
		if (registered.has(skill.name)) return;
		registered.add(skill.name);
		if (nycode.getCommands?.().some((command) => command.name === skill.name)) {
			warnOnce(`nycode-skills: /${skill.name} is already registered; leaving that command in place`);
			return;
		}
		nycode.registerCommand(skill.name, {
			description: parsed.argumentHint ? `${parsed.description} ${parsed.argumentHint}` : parsed.description,
			// A registered command runs its handler instead of the input pipeline, so it expands the body itself.
			handler: async (args, ctx) => {
				const outcome = await expand(args.trim() ? `/${skill.name} ${args}` : `/${skill.name}`, ctx);
				if (!outcome || outcome.action === "handled") return;
				nycode.sendUserMessage(outcome.text, ctx.isIdle() ? {} : { deliverAs: "followUp" });
			},
		});
	};

	return () => {
		// Claude: "Plugin skills are not affected by skillOverrides. Manage those through /plugin instead."
		for (const skill of pluginSkills()) {
			let parsed: ReturnType<typeof parseCommandFile>;
			try {
				parsed = parseCommandFile(fs.readFileSync(skill.filePath, "utf-8"));
			} catch (error) {
				warnOnce(`nycode-skills: ignoring ${skill.filePath}: ${errorMessage(error)}`);
				continue;
			}
			if (parsed.userInvocable) registerCommand(skill, parsed);
		}
	};
}
