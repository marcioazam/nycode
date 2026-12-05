import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { detectCapabilities, getTerminalColorMode, type TerminalColorMode } from "@nycode/tui";
import chalk from "chalk";
import { CONFIG_DIR_NAME } from "../../../config.ts";
import { loadThemeFromPath, type Theme } from "../../../modes/interactive/theme/theme.ts";
import { stripBom } from "../../../text/bom.ts";
import { loadPromptTemplates, type PromptTemplate } from "../../prompts/prompt-templates.ts";
import type { Skill } from "../../prompts/skills.ts";
import { loadSkillsWithBuiltin } from "../builtin-resources.ts";
import type { PathMetadata } from "../package-manager/types.ts";
import type { ResourceDiagnostic } from "../resource-diagnostics.ts";
import { findSourceInfoForPath, getDefaultSourceInfoForPath, resolveResourcePath } from "./source-resolution.ts";
import type { ResourceLoaderState } from "./types.ts";

export function resolvePromptInput(input: string | undefined, description: string): string | undefined {
	if (!input) {
		return undefined;
	}

	if (existsSync(input)) {
		try {
			return stripBom(readFileSync(input, "utf-8"));
		} catch (error) {
			console.error(chalk.yellow(`Warning: Could not read ${description} file ${input}: ${error}`));
			return input;
		}
	}

	return input;
}

export function discoverSystemPromptFile(
	state: Pick<ResourceLoaderState, "cwd" | "agentDir" | "settingsManager">,
): string | undefined {
	const projectPath = join(state.cwd, CONFIG_DIR_NAME, "SYSTEM.md");
	if (state.settingsManager.isProjectTrusted() && existsSync(projectPath)) {
		return projectPath;
	}

	const globalPath = join(state.agentDir, "SYSTEM.md");
	if (existsSync(globalPath)) {
		return globalPath;
	}

	return undefined;
}

export function discoverAppendSystemPromptFile(
	state: Pick<ResourceLoaderState, "cwd" | "agentDir" | "settingsManager">,
): string | undefined {
	const projectPath = join(state.cwd, CONFIG_DIR_NAME, "APPEND_SYSTEM.md");
	if (state.settingsManager.isProjectTrusted() && existsSync(projectPath)) {
		return projectPath;
	}

	const globalPath = join(state.agentDir, "APPEND_SYSTEM.md");
	if (existsSync(globalPath)) {
		return globalPath;
	}

	return undefined;
}

function dedupePrompts(prompts: PromptTemplate[]): { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] } {
	const seen = new Map<string, PromptTemplate>();
	const diagnostics: ResourceDiagnostic[] = [];

	for (const prompt of prompts) {
		const existing = seen.get(prompt.name);
		if (existing) {
			diagnostics.push({
				type: "collision",
				message: `name "/${prompt.name}" collision`,
				path: prompt.filePath,
				collision: {
					resourceType: "prompt",
					name: prompt.name,
					winnerPath: existing.filePath,
					loserPath: prompt.filePath,
				},
			});
		} else {
			seen.set(prompt.name, prompt);
		}
	}

	return { prompts: Array.from(seen.values()), diagnostics };
}

function dedupeThemes(themes: Theme[]): { themes: Theme[]; diagnostics: ResourceDiagnostic[] } {
	const seen = new Map<string, Theme>();
	const diagnostics: ResourceDiagnostic[] = [];

	for (const t of themes) {
		const name = t.name ?? "unnamed";
		const existing = seen.get(name);
		if (existing) {
			diagnostics.push({
				type: "collision",
				message: `name "${name}" collision`,
				...(t.sourcePath === undefined ? {} : { path: t.sourcePath }),
				collision: {
					resourceType: "theme",
					name,
					winnerPath: existing.sourcePath ?? "<builtin>",
					loserPath: t.sourcePath ?? "<builtin>",
				},
			});
		} else {
			seen.set(name, t);
		}
	}

	return { themes: Array.from(seen.values()), diagnostics };
}

function loadThemeFromFile(
	filePath: string,
	themes: Theme[],
	diagnostics: ResourceDiagnostic[],
	colorMode: TerminalColorMode,
): void {
	try {
		themes.push(loadThemeFromPath(filePath, colorMode));
	} catch (error) {
		const message = error instanceof Error ? error.message : "failed to load theme";
		diagnostics.push({ type: "warning", message, path: filePath });
	}
}

function loadThemesFromDir(
	dir: string,
	themes: Theme[],
	diagnostics: ResourceDiagnostic[],
	colorMode: TerminalColorMode,
): void {
	if (!existsSync(dir)) {
		return;
	}

	try {
		const entries = readdirSync(dir, { withFileTypes: true });
		for (const entry of entries) {
			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				try {
					isFile = statSync(join(dir, entry.name)).isFile();
				} catch {
					continue;
				}
			}
			if (!isFile || !entry.name.endsWith(".json")) {
				continue;
			}
			loadThemeFromFile(join(dir, entry.name), themes, diagnostics, colorMode);
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : "failed to read theme directory";
		diagnostics.push({ type: "warning", message, path: dir });
	}
}

function loadThemes(
	cwd: string,
	paths: string[],
	colorMode: TerminalColorMode,
): { themes: Theme[]; diagnostics: ResourceDiagnostic[] } {
	const themes: Theme[] = [];
	const diagnostics: ResourceDiagnostic[] = [];

	for (const p of paths) {
		const resolved = resolveResourcePath(cwd, p);
		if (!existsSync(resolved)) {
			diagnostics.push({ type: "warning", message: "theme path does not exist", path: resolved });
			continue;
		}

		try {
			const stats = statSync(resolved);
			if (stats.isDirectory()) {
				loadThemesFromDir(resolved, themes, diagnostics, colorMode);
			} else if (stats.isFile() && resolved.endsWith(".json")) {
				loadThemeFromFile(resolved, themes, diagnostics, colorMode);
			} else {
				diagnostics.push({ type: "warning", message: "theme path is not a json file", path: resolved });
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : "failed to read theme path";
			diagnostics.push({ type: "warning", message, path: resolved });
		}
	}

	return { themes, diagnostics };
}

export function updateSkillsFromPaths(
	state: ResourceLoaderState,
	skillPaths: string[],
	metadataByPath?: Map<string, PathMetadata>,
): void {
	let skillsResult: { skills: Skill[]; diagnostics: ResourceDiagnostic[] };
	if (state.noSkills && skillPaths.length === 0) {
		skillsResult = { skills: [], diagnostics: [] };
	} else {
		// nycode: K6 built-in scope: embedded skills load after every other path, so a same-named skill replaces them
		skillsResult = loadSkillsWithBuiltin(
			{
				cwd: state.cwd,
				agentDir: state.agentDir,
				skillPaths,
				includeDefaults: false,
			},
			!state.noSkills,
		);
	}
	const resolvedSkills = state.skillsOverride ? state.skillsOverride(skillsResult) : skillsResult;
	state.skills = resolvedSkills.skills.map((skill) => ({
		...skill,
		sourceInfo:
			findSourceInfoForPath(state, skill.filePath, state.extensionSkillSourceInfos, metadataByPath) ??
			skill.sourceInfo ??
			getDefaultSourceInfoForPath(state.cwd, state.agentDir, skill.filePath),
	}));
	state.skillDiagnostics = resolvedSkills.diagnostics;
}

export function updatePromptsFromPaths(
	state: ResourceLoaderState,
	promptPaths: string[],
	metadataByPath?: Map<string, PathMetadata>,
): void {
	let promptsResult: { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] };
	if (state.noPromptTemplates && promptPaths.length === 0) {
		promptsResult = { prompts: [], diagnostics: [] };
	} else {
		const loaded = loadPromptTemplates({
			cwd: state.cwd,
			agentDir: state.agentDir,
			promptPaths,
			includeDefaults: false,
		});
		const deduped = dedupePrompts(loaded.templates);
		promptsResult = {
			prompts: deduped.prompts,
			diagnostics: [...loaded.diagnostics, ...deduped.diagnostics],
		};
	}
	const resolvedPrompts = state.promptsOverride ? state.promptsOverride(promptsResult) : promptsResult;
	state.prompts = resolvedPrompts.prompts.map((prompt) => ({
		...prompt,
		sourceInfo:
			findSourceInfoForPath(state, prompt.filePath, state.extensionPromptSourceInfos, metadataByPath) ??
			prompt.sourceInfo ??
			getDefaultSourceInfoForPath(state.cwd, state.agentDir, prompt.filePath),
	}));
	state.promptDiagnostics = resolvedPrompts.diagnostics;
}

export function updateThemesFromPaths(
	state: ResourceLoaderState,
	themePaths: string[],
	metadataByPath?: Map<string, PathMetadata>,
): void {
	let themesResult: { themes: Theme[]; diagnostics: ResourceDiagnostic[] };
	if (state.noThemes && themePaths.length === 0) {
		themesResult = { themes: [], diagnostics: [] };
	} else {
		// Theme construction only needs trueColor, so skip the unrelated tmux hyperlink probe.
		const colorMode = getTerminalColorMode({
			...detectCapabilities(() => false),
			...state.settingsManager.getTerminalCapabilityOverrides(),
		});
		const loaded = loadThemes(state.cwd, themePaths, colorMode);
		const deduped = dedupeThemes(loaded.themes);
		themesResult = { themes: deduped.themes, diagnostics: [...loaded.diagnostics, ...deduped.diagnostics] };
	}
	const resolvedThemes = state.themesOverride ? state.themesOverride(themesResult) : themesResult;
	state.themes = resolvedThemes.themes.map((theme) => {
		const sourcePath = theme.sourcePath;
		theme.sourceInfo = sourcePath
			? (findSourceInfoForPath(state, sourcePath, state.extensionThemeSourceInfos, metadataByPath) ??
				theme.sourceInfo ??
				getDefaultSourceInfoForPath(state.cwd, state.agentDir, sourcePath))
			: theme.sourceInfo;
		return theme;
	});
	state.themeDiagnostics = resolvedThemes.diagnostics;
}
