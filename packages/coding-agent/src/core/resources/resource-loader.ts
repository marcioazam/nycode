import { existsSync } from "node:fs";
import { isLocalPath, resolvePath } from "../../fs/paths.ts";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { createEventBus } from "../event-bus.ts";
import { clearExtensionCache, createExtensionRuntime } from "../extensions/loader.ts";
import type { LoadExtensionsResult } from "../extensions/types.ts";
import { resetTimings } from "../lifecycle/timings.ts";
import type { PromptTemplate } from "../prompts/prompt-templates.ts";
import type { Skill } from "../prompts/skills.ts";
import { SettingsManager } from "../settings/settings-manager.ts";
import { experimentalEnabled } from "../settings/settings-nycode.ts";
import type { PathMetadata, ResolvedResource } from "./package-manager/types.ts";
import { DefaultPackageManager } from "./package-manager.ts";
import type { ResourceDiagnostic } from "./resource-diagnostics.ts";
import { dedupeContextFiles, loadProjectContextFiles } from "./resource-loader/context-files.ts";
import {
	collectExtensionPackageWarnings,
	collectPackageInstallWarnings,
	isBuiltinExtension,
	loadCurrentExtensionSet,
	loadFinalExtensionSet,
	mergeExtensionWarnings,
} from "./resource-loader/extension-loading.ts";
import {
	discoverAppendSystemPromptFile,
	discoverSystemPromptFile,
	resolvePromptInput,
	updatePromptsFromPaths,
	updateSkillsFromPaths,
	updateThemesFromPaths,
} from "./resource-loader/prompt-and-theme-loading.ts";
import {
	applyExtensionSourceInfo,
	mapSkillPath,
	mergePaths,
	normalizeExtensionPaths,
	resolveResourcePath,
} from "./resource-loader/source-resolution.ts";
import type {
	DefaultResourceLoaderOptions,
	ResourceExtensionPaths,
	ResourceLoader,
	ResourceLoaderReloadOptions,
	ResourceLoaderState,
} from "./resource-loader/types.ts";
import { BUILTIN_PATH_PREFIX, createSourceInfo } from "./source-info.ts";

export class DefaultResourceLoader implements ResourceLoader {
	#state: ResourceLoaderState;

	constructor(options: DefaultResourceLoaderOptions) {
		const cwd = resolvePath(options.cwd);
		const agentDir = resolvePath(options.agentDir);
		const settingsManager = options.settingsManager ?? SettingsManager.create(cwd, agentDir);
		const eventBus = options.eventBus ?? createEventBus();
		const factories = options.extensionFactories ?? [];
		const extensionFactories = factories.filter((input) => !isBuiltinExtension(input));
		const builtinExtensions = new Map(factories.filter(isBuiltinExtension).map((input) => [input.name, input]));
		const packageManager = new DefaultPackageManager({
			cwd,
			agentDir,
			settingsManager,
			builtinExtensions: [...builtinExtensions.keys()],
			optInBuiltinExtensions: [...builtinExtensions.values()]
				.filter((input) => input.enabledByDefault === false)
				.map((input) => input.name),
			...(options.packageCommandOutput === undefined ? {} : { commandOutput: options.packageCommandOutput }),
		});
		if (options.onPackageProgress !== undefined) {
			packageManager.setProgressCallback(options.onPackageProgress);
		}

		this.#state = {
			cwd,
			agentDir,
			settingsManager,
			eventBus,
			packageManager,
			additionalExtensionPaths: options.additionalExtensionPaths ?? [],
			additionalSkillPaths: options.additionalSkillPaths ?? [],
			additionalPromptTemplatePaths: options.additionalPromptTemplatePaths ?? [],
			additionalThemePaths: options.additionalThemePaths ?? [],
			extensionFactories,
			builtinExtensions,
			noExtensions: options.noExtensions ?? false,
			disabledBuiltinExtensions: new Set(options.disabledBuiltinExtensions),
			noSkills: options.noSkills ?? false,
			noPromptTemplates: options.noPromptTemplates ?? false,
			noThemes: options.noThemes ?? false,
			noContextFiles: options.noContextFiles ?? false,
			systemPromptSource: options.systemPrompt,
			appendSystemPromptSource: options.appendSystemPrompt,
			extensionsOverride: options.extensionsOverride,
			skillsOverride: options.skillsOverride,
			promptsOverride: options.promptsOverride,
			themesOverride: options.themesOverride,
			agentsFilesOverride: options.agentsFilesOverride,
			systemPromptOverride: options.systemPromptOverride,
			appendSystemPromptOverride: options.appendSystemPromptOverride,
			extensionsResult: { extensions: [], errors: [], runtime: createExtensionRuntime() },
			skills: [],
			skillDiagnostics: [],
			prompts: [],
			promptDiagnostics: [],
			themes: [],
			themeDiagnostics: [],
			agentsFiles: [],
			systemPrompt: undefined,
			systemPromptSourcePath: undefined,
			appendSystemPrompt: [],
			appendSystemPromptSourcePaths: [],
			lastSkillPaths: [],
			extensionSkillSourceInfos: new Map(),
			extensionPromptSourceInfos: new Map(),
			extensionThemeSourceInfos: new Map(),
			resourceMetadataByPath: new Map(),
			lastPromptPaths: [],
			lastThemePaths: [],
			loaded: false,
		};
	}

	getExtensions(): LoadExtensionsResult {
		return this.#state.extensionsResult;
	}

	getSkills(): { skills: Skill[]; diagnostics: ResourceDiagnostic[] } {
		return { skills: this.#state.skills, diagnostics: this.#state.skillDiagnostics };
	}

	getPrompts(): { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] } {
		return { prompts: this.#state.prompts, diagnostics: this.#state.promptDiagnostics };
	}

	getThemes(): { themes: Theme[]; diagnostics: ResourceDiagnostic[] } {
		return { themes: this.#state.themes, diagnostics: this.#state.themeDiagnostics };
	}

	getAgentsFiles(): { agentsFiles: Array<{ path: string; content: string }> } {
		return { agentsFiles: this.#state.agentsFiles };
	}

	getSystemPrompt(): string | undefined {
		return this.#state.systemPrompt;
	}

	getSystemPromptSource(): { path: string } | undefined {
		return this.#state.systemPromptSourcePath ? { path: this.#state.systemPromptSourcePath } : undefined;
	}

	getAppendSystemPrompt(): string[] {
		return this.#state.appendSystemPrompt;
	}

	getAppendSystemPromptSources(): Array<{ path: string }> {
		return this.#state.appendSystemPromptSourcePaths.map((path) => ({ path }));
	}

	extendResources(paths: ResourceExtensionPaths): void {
		const state = this.#state;
		const skillPaths = normalizeExtensionPaths(state.cwd, paths.skillPaths ?? []);
		const promptPaths = normalizeExtensionPaths(state.cwd, paths.promptPaths ?? []);
		const themePaths = normalizeExtensionPaths(state.cwd, paths.themePaths ?? []);

		for (const entry of skillPaths) {
			state.extensionSkillSourceInfos.set(entry.path, createSourceInfo(entry.path, entry.metadata));
		}
		for (const entry of promptPaths) {
			state.extensionPromptSourceInfos.set(entry.path, createSourceInfo(entry.path, entry.metadata));
		}
		for (const entry of themePaths) {
			state.extensionThemeSourceInfos.set(entry.path, createSourceInfo(entry.path, entry.metadata));
		}

		if (skillPaths.length > 0) {
			state.lastSkillPaths = mergePaths(
				state.cwd,
				state.lastSkillPaths,
				skillPaths.map((entry) => entry.path),
			);
			updateSkillsFromPaths(state, state.lastSkillPaths, state.resourceMetadataByPath);
		}

		if (promptPaths.length > 0) {
			state.lastPromptPaths = mergePaths(
				state.cwd,
				state.lastPromptPaths,
				promptPaths.map((entry) => entry.path),
			);
			updatePromptsFromPaths(state, state.lastPromptPaths, state.resourceMetadataByPath);
		}

		if (themePaths.length > 0) {
			state.lastThemePaths = mergePaths(
				state.cwd,
				state.lastThemePaths,
				themePaths.map((entry) => entry.path),
			);
			updateThemesFromPaths(state, state.lastThemePaths, state.resourceMetadataByPath);
		}
	}

	async loadProjectTrustExtensions(): Promise<LoadExtensionsResult> {
		const state = this.#state;
		// Force untrusted project settings for the bootstrap pass. This keeps project-local
		// extensions/packages out while still loading user/global and temporary CLI extensions.
		state.settingsManager.setProjectTrusted(false);
		await state.settingsManager.reload();
		return loadCurrentExtensionSet(state, { includeInlineFactories: true });
	}

	async reload(options?: ResourceLoaderReloadOptions): Promise<void> {
		const state = this.#state;
		resetTimings("extensions");

		if (state.loaded) {
			clearExtensionCache();
		}

		let preTrustExtensions: LoadExtensionsResult | undefined;
		if (options?.resolveProjectTrust) {
			preTrustExtensions = await this.loadProjectTrustExtensions();
			const projectTrusted = await options.resolveProjectTrust({ extensionsResult: preTrustExtensions });
			state.settingsManager.setProjectTrusted(projectTrusted);
		}

		// reload() preserves SettingsManager.projectTrusted and reloads settings for that trust state.
		await state.settingsManager.reload();
		const resolvedPaths = await state.packageManager.resolve();
		const cliExtensionPaths = await state.packageManager.resolveExtensionSources(state.additionalExtensionPaths, {
			temporary: true,
		});
		const installWarnings = collectPackageInstallWarnings(
			resolvedPaths.installFailures,
			cliExtensionPaths.installFailures,
		);
		// Kept on the instance so post-reload passes (extendResources) can still resolve package metadata.
		const metadataByPath = new Map<string, PathMetadata>();
		state.resourceMetadataByPath = metadataByPath;

		state.extensionSkillSourceInfos = new Map();
		state.extensionPromptSourceInfos = new Map();
		state.extensionThemeSourceInfos = new Map();

		const getEnabledResources = (resources: ResolvedResource[]): ResolvedResource[] => {
			for (const r of resources) {
				if (!metadataByPath.has(r.path)) {
					metadataByPath.set(r.path, r.metadata);
				}
			}
			return resources.filter((r) => r.enabled);
		};

		const getEnabledPaths = (resources: ResolvedResource[]): string[] =>
			getEnabledResources(resources).map((r) => r.path);
		const enabledExtensions = getEnabledPaths(resolvedPaths.extensions);
		const enabledSkillResources = getEnabledResources(resolvedPaths.skills);
		const enabledPrompts = getEnabledPaths(resolvedPaths.prompts);
		const enabledThemes = getEnabledPaths(resolvedPaths.themes);

		const enabledSkills = enabledSkillResources.map((resource) => mapSkillPath(resource, metadataByPath));

		for (const r of cliExtensionPaths.extensions) {
			if (!metadataByPath.has(r.path)) {
				metadataByPath.set(r.path, { source: "cli", scope: "temporary", origin: "top-level" });
			}
		}
		for (const r of cliExtensionPaths.skills) {
			if (!metadataByPath.has(r.path)) {
				metadataByPath.set(r.path, { source: "cli", scope: "temporary", origin: "top-level" });
			}
		}

		const cliEnabledExtensions = getEnabledPaths(cliExtensionPaths.extensions);
		const cliEnabledSkills = getEnabledPaths(cliExtensionPaths.skills);
		const cliEnabledPrompts = getEnabledPaths(cliExtensionPaths.prompts);
		const cliEnabledThemes = getEnabledPaths(cliExtensionPaths.themes);

		const extensionPaths = (
			state.noExtensions ? cliEnabledExtensions : mergePaths(state.cwd, cliEnabledExtensions, enabledExtensions)
		).filter(
			(path) =>
				!path.startsWith(BUILTIN_PATH_PREFIX) ||
				!state.disabledBuiltinExtensions.has(path.slice(BUILTIN_PATH_PREFIX.length)),
		);

		const packageWarnings = collectExtensionPackageWarnings(extensionPaths, metadataByPath);
		const extensionsResult = await loadFinalExtensionSet(state, extensionPaths, preTrustExtensions);
		mergeExtensionWarnings(extensionsResult, [...installWarnings, ...packageWarnings]);
		for (const p of state.additionalExtensionPaths) {
			if (isLocalPath(p)) {
				const resolved = resolveResourcePath(state.cwd, p);
				if (!existsSync(resolved)) {
					extensionsResult.errors.push({ path: resolved, error: `Extension path does not exist: ${resolved}` });
				}
			}
		}
		state.extensionsResult = state.extensionsOverride ? state.extensionsOverride(extensionsResult) : extensionsResult;
		applyExtensionSourceInfo(state, state.extensionsResult.extensions, metadataByPath);

		const skillPaths = state.noSkills
			? mergePaths(state.cwd, cliEnabledSkills, state.additionalSkillPaths)
			: mergePaths(state.cwd, [...cliEnabledSkills, ...enabledSkills], state.additionalSkillPaths);

		state.lastSkillPaths = skillPaths;
		updateSkillsFromPaths(state, skillPaths, metadataByPath);
		for (const p of state.additionalSkillPaths) {
			if (isLocalPath(p)) {
				const resolved = resolveResourcePath(state.cwd, p);
				if (!existsSync(resolved) && !state.skillDiagnostics.some((d) => d.path === resolved)) {
					state.skillDiagnostics.push({ type: "error", message: "Skill path does not exist", path: resolved });
				}
			}
		}

		const promptPaths = state.noPromptTemplates
			? mergePaths(state.cwd, cliEnabledPrompts, state.additionalPromptTemplatePaths)
			: mergePaths(state.cwd, [...cliEnabledPrompts, ...enabledPrompts], state.additionalPromptTemplatePaths);

		state.lastPromptPaths = promptPaths;
		updatePromptsFromPaths(state, promptPaths, metadataByPath);
		for (const p of state.additionalPromptTemplatePaths) {
			if (isLocalPath(p)) {
				const resolved = resolveResourcePath(state.cwd, p);
				if (!existsSync(resolved) && !state.promptDiagnostics.some((d) => d.path === resolved)) {
					state.promptDiagnostics.push({
						type: "error",
						message: "Prompt template path does not exist",
						path: resolved,
					});
				}
			}
		}

		const themePaths = state.noThemes
			? mergePaths(state.cwd, cliEnabledThemes, state.additionalThemePaths)
			: mergePaths(state.cwd, [...cliEnabledThemes, ...enabledThemes], state.additionalThemePaths);

		state.lastThemePaths = themePaths;
		updateThemesFromPaths(state, themePaths, metadataByPath);
		for (const p of state.additionalThemePaths) {
			const resolved = resolveResourcePath(state.cwd, p);
			if (!existsSync(resolved) && !state.themeDiagnostics.some((d) => d.path === resolved)) {
				state.themeDiagnostics.push({ type: "error", message: "Theme path does not exist", path: resolved });
			}
		}

		const agentsFiles = {
			agentsFiles: state.noContextFiles
				? []
				: loadProjectContextFiles({
						cwd: state.cwd,
						agentDir: state.agentDir,
					}),
		};
		if (experimentalEnabled(state.settingsManager.getSettings(), process.env, "freezeMemorySnapshot")) {
			agentsFiles.agentsFiles = dedupeContextFiles(agentsFiles.agentsFiles);
		}
		const resolvedAgentsFiles = state.agentsFilesOverride ? state.agentsFilesOverride(agentsFiles) : agentsFiles;
		state.agentsFiles = resolvedAgentsFiles.agentsFiles;

		const systemPromptSource = state.systemPromptSource ?? discoverSystemPromptFile(state);
		const baseSystemPrompt = resolvePromptInput(systemPromptSource, "system prompt");
		state.systemPrompt = state.systemPromptOverride ? state.systemPromptOverride(baseSystemPrompt) : baseSystemPrompt;
		state.systemPromptSourcePath =
			systemPromptSource && existsSync(systemPromptSource) ? resolvePath(systemPromptSource) : undefined;

		let appendSources = state.appendSystemPromptSource;
		if (!appendSources) {
			const discoveredAppendSystemPromptFile = discoverAppendSystemPromptFile(state);
			appendSources = discoveredAppendSystemPromptFile ? [discoveredAppendSystemPromptFile] : [];
		}
		const baseAppend = appendSources
			.map((s) => resolvePromptInput(s, "append system prompt"))
			.filter((s): s is string => s !== undefined);
		state.appendSystemPrompt = state.appendSystemPromptOverride
			? state.appendSystemPromptOverride(baseAppend)
			: baseAppend;
		state.appendSystemPromptSourcePaths = appendSources
			.filter((source) => existsSync(source))
			.map((source) => resolvePath(source));
		state.loaded = true;
	}
}
