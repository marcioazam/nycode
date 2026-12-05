import type { ThinkingLevel } from "@nycode/agent-core";
import type { Model } from "@nycode/ai";
import type { ScrollViewScrollbar, TerminalCapabilities, WheelScrollLines } from "@nycode/tui";
import { randomUUID } from "crypto";
import { dirname, join } from "path";
import { CONFIG_DIR_NAME, getAgentDir } from "../../config.ts";
import { normalizePath, resolvePath } from "../../fs/paths.ts";
import { DEFAULT_HTTP_IDLE_TIMEOUT_MS } from "../http/http-dispatcher.ts";
import { resolvePathScopedModels } from "../models/model-resolver.ts";
import { isBypassDisabledByPolicy } from "../permissions/bypass-state.ts";
import {
	compactionReserveTokens,
	compactionTokenSetting,
	providerRetrySettings,
	type ResolvedCompactionSettings,
	resolveCompactionSettings,
	retrySettings,
	terminalCapabilityOverrides,
	timeoutSetting,
} from "./readers/derived-settings.ts";
import { SETTINGS_DEFAULTS } from "./settings-defaults.ts";
import {
	isBypassEnvUnrecognised,
	type NycodeSettings,
	resolveBypassPermissions,
	resolveNycodeSettings,
} from "./settings-nycode.ts";
import type { HooksSettings, StatusLineSettings } from "./settings-nycode-schema.ts";
import type {
	CacheWarmingMode,
	DefaultProjectTrust,
	FullscreenExitOutput,
	MermaidRenderingMode,
	NoticeSettings,
	PackageSource,
	QuietStartup,
	SessionShareDestination,
	Settings,
	ThinkingBudgetsSettings,
	TransportSetting,
	TuiMode,
	WarningSettings,
} from "./settings-schema.ts";
import {
	FileSettingsStorage,
	InMemorySettingsStorage,
	type SettingsError,
	type SettingsStorage,
} from "./storage/settings-storage.ts";
import { resolveDefaultTools } from "./store/settings-merge.ts";
import { parseSettingsText } from "./store/settings-migration.ts";
import { type SettingsPaths, SettingsStore } from "./store/settings-store.ts";

export type {
	BranchSummarySettings,
	CacheWarmingMode,
	CodemodeMode,
	CodemodeSettings,
	CompactionModelOverride,
	CompactionSettings,
	DefaultProjectTrust,
	FullscreenExitOutput,
	ImageSettings,
	MarkdownSettings,
	MermaidRenderingMode,
	NoticeSettings,
	PackageSource,
	ProviderRetrySettings,
	QuietStartup,
	RetrySettings,
	SessionShareDestination,
	Settings,
	TerminalSettings,
	ThinkingBudgetsSettings,
	TransportSetting,
	TuiMode,
	WarningSettings,
} from "./settings-schema.ts";

/** Cache-warming profile. "idle" also warms between agent runs. */
export const CACHE_WARMING_MODES = ["off", "streaming", "idle"] as const satisfies readonly CacheWarmingMode[];

export interface SettingsManagerCreateOptions {
	projectTrusted?: boolean;
}

/** The external editor from the environment ($VISUAL, then $EDITOR), else the platform's default. */
export function environmentExternalEditorCommand(): string {
	return process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "nano");
}

/** Settings: getters read global and project merged (project only when trusted); setters write the global file. */
export class SettingsManager {
	readonly #store: SettingsStore;
	#bypassEnvWarned = false;

	private constructor(store: SettingsStore) {
		this.#store = store;
	}

	/** Create a SettingsManager that loads from files */
	static create(
		cwd: string,
		agentDir: string = getAgentDir(),
		options: SettingsManagerCreateOptions = {},
	): SettingsManager {
		const resolvedCwd = resolvePath(cwd);
		const resolvedAgentDir = resolvePath(agentDir);
		const paths: SettingsPaths = {
			global: join(resolvedAgentDir, "settings.json"),
			project: join(resolvedCwd, CONFIG_DIR_NAME, "settings.json"),
		};
		const storage = new FileSettingsStorage(resolvedCwd, resolvedAgentDir);
		return new SettingsManager(SettingsStore.load(storage, options.projectTrusted ?? true, paths));
	}

	/** Create a SettingsManager from an arbitrary storage backend */
	static fromStorage(storage: SettingsStorage, options: SettingsManagerCreateOptions = {}): SettingsManager {
		return new SettingsManager(SettingsStore.load(storage, options.projectTrusted ?? true));
	}

	/** Create an in-memory SettingsManager (no file I/O) */
	static inMemory(settings: Partial<Settings> = {}, options: SettingsManagerCreateOptions = {}): SettingsManager {
		const storage = new InMemorySettingsStorage();
		// The JSON round trip copies the object and runs the same parse and migration as a settings file.
		const initialSettings = parseSettingsText(JSON.stringify(settings));
		storage.withLock("global", () => JSON.stringify(initialSettings, null, 2));
		return SettingsManager.fromStorage(storage, options);
	}

	/** A copy of the effective settings: global and project settings merged, with overrides. */
	getSettings(): Settings {
		return structuredClone(this.#store.settings);
	}

	getGlobalSettings(): Settings {
		return structuredClone(this.#store.global);
	}

	getProjectSettings(): Settings {
		return structuredClone(this.#store.project);
	}

	isProjectTrusted(): boolean {
		return this.#store.projectTrusted;
	}

	setProjectTrusted(trusted: boolean): void {
		this.#store.setProjectTrusted(trusted);
	}

	async reload(): Promise<void> {
		await this.#store.reload();
	}

	/** Apply additional overrides on top of current settings */
	applyOverrides(overrides: Partial<Settings>): void {
		this.#store.applyOverrides(overrides);
	}

	async flush(): Promise<void> {
		await this.#store.flush();
	}

	drainErrors(): SettingsError[] {
		return this.#store.drainErrors();
	}

	getLastChangelogVersion(): string | undefined {
		return this.#store.settings.lastChangelogVersion;
	}
	setLastChangelogVersion(version: string): void {
		this.#store.setGlobal("lastChangelogVersion", version);
	}

	getExtensionChangelogVersion(key: string): string | undefined {
		return this.#store.settings.extensionChangelogVersions?.[key];
	}
	setExtensionChangelogVersion(key: string, version: string): void {
		this.#store.global.extensionChangelogVersions = {
			...(this.#store.global.extensionChangelogVersions ?? {}),
			[key]: version,
		};
		this.#store.saveGlobal("extensionChangelogVersions", key);
	}

	getSessionDir(): string | undefined {
		const sessionDir = this.#store.settings.sessionDir;
		return sessionDir ? normalizePath(sessionDir) : sessionDir;
	}

	getDefaultProvider(): string | undefined {
		return this.#store.settings.defaultProvider;
	}

	getDefaultModel(): string | undefined {
		return this.#store.settings.defaultModel;
	}

	setDefaultProvider(provider: string): void {
		this.#store.setGlobal("defaultProvider", provider);
	}

	setDefaultModel(modelId: string): void {
		this.#store.setGlobal("defaultModel", modelId);
	}

	setDefaultModelAndProvider(provider: string, modelId: string): void {
		this.#store.global.defaultProvider = provider;
		this.#store.global.defaultModel = modelId;
		this.#store.markGlobalModified("defaultProvider");
		this.#store.saveGlobal("defaultModel");
	}

	getSteeringMode(): "all" | "one-at-a-time" {
		return this.#store.settings.steeringMode || SETTINGS_DEFAULTS.steeringMode;
	}
	setSteeringMode(mode: "all" | "one-at-a-time"): void {
		this.#store.setGlobal("steeringMode", mode);
	}

	getFollowUpMode(): "all" | "one-at-a-time" {
		return this.#store.settings.followUpMode || SETTINGS_DEFAULTS.followUpMode;
	}
	setFollowUpMode(mode: "all" | "one-at-a-time"): void {
		this.#store.setGlobal("followUpMode", mode);
	}

	getThemeSetting(): string | undefined {
		const value = this.#store.settings.theme;
		if (typeof value === "string") return value;
		return undefined;
	}

	getTheme(): string | undefined {
		const theme = this.getThemeSetting();
		return theme?.includes("/") ? undefined : theme;
	}
	setTheme(theme: string): void {
		this.#store.setGlobal("theme", theme);
	}

	getDefaultThinkingLevel(): ThinkingLevel | undefined {
		return this.#store.settings.defaultThinkingLevel;
	}
	setDefaultThinkingLevel(level: ThinkingLevel): void {
		this.#store.setGlobal("defaultThinkingLevel", level);
	}

	getModelThinkingLevel(provider: string, modelId: string): ThinkingLevel | undefined {
		return this.#store.settings.modelThinkingLevels?.[`${provider}/${modelId}`];
	}

	getAllModelThinkingLevels(): Record<string, ThinkingLevel> {
		return { ...(this.#store.settings.modelThinkingLevels ?? {}) };
	}

	setModelThinkingLevel(provider: string, modelId: string, level: ThinkingLevel): void {
		this.#store.global.modelThinkingLevels ??= {};
		this.#store.global.modelThinkingLevels[`${provider}/${modelId}`] = level;
		this.#store.saveGlobal("modelThinkingLevels");
	}

	removeModelThinkingLevel(provider: string, modelId: string): void {
		if (!this.#store.global.modelThinkingLevels) return;
		delete this.#store.global.modelThinkingLevels[`${provider}/${modelId}`];
		if (Object.keys(this.#store.global.modelThinkingLevels).length === 0) {
			delete this.#store.global.modelThinkingLevels;
		}
		this.#store.saveGlobal("modelThinkingLevels");
	}

	getTransport(): TransportSetting {
		return this.#store.settings.transport ?? SETTINGS_DEFAULTS.transport;
	}
	setTransport(transport: TransportSetting): void {
		this.#store.setGlobal("transport", transport);
	}

	getSessionShareDestination(): SessionShareDestination {
		const destination = this.#store.settings.sessionShareDestination;
		return destination === "gist" || destination === "radius"
			? destination
			: SETTINGS_DEFAULTS.sessionShareDestination;
	}
	setSessionShareDestination(destination: SessionShareDestination): void {
		this.#store.setGlobal("sessionShareDestination", destination);
	}

	getCompactionEnabled(): boolean {
		return this.#store.settings.compaction?.enabled ?? SETTINGS_DEFAULTS.compaction.enabled;
	}
	setCompactionEnabled(enabled: boolean): void {
		this.#store.global.compaction ??= {};
		this.#store.global.compaction.enabled = enabled;
		this.#store.saveGlobal("compaction", "enabled");
	}

	getCompactionReserveTokens(model?: Pick<Model<string>, "provider" | "id"> & { contextWindow?: number }): number {
		return compactionReserveTokens(this.#store.settings, model);
	}

	getCompactionKeepRecentTokens(model?: Pick<Model<string>, "provider" | "id">): number {
		return compactionTokenSetting(this.#store.settings, "keepRecentTokens", model);
	}

	/** Resolve each token setting through model override, ordinary setting, then built-in default. */
	getCompactionSettings(
		model?: Pick<Model<string>, "provider" | "id"> & { contextWindow?: number },
	): ResolvedCompactionSettings {
		return resolveCompactionSettings(this.#store.settings, model);
	}

	getBranchSummarySettings(): { reserveTokens: number; skipPrompt: boolean } {
		const branchSummary = this.#store.settings.branchSummary;
		const d = SETTINGS_DEFAULTS.branchSummary;
		return {
			reserveTokens: branchSummary?.reserveTokens ?? d.reserveTokens,
			skipPrompt: branchSummary?.skipPrompt ?? d.skipPrompt,
		};
	}

	getBranchSummarySkipPrompt(): boolean {
		return this.#store.settings.branchSummary?.skipPrompt ?? SETTINGS_DEFAULTS.branchSummary.skipPrompt;
	}

	getRetryEnabled(): boolean {
		return this.#store.settings.retry?.enabled ?? SETTINGS_DEFAULTS.retry.enabled;
	}
	setRetryEnabled(enabled: boolean): void {
		this.#store.global.retry ??= {};
		this.#store.global.retry.enabled = enabled;
		this.#store.saveGlobal("retry", "enabled");
	}

	getRetrySettings(): ReturnType<typeof retrySettings> {
		return retrySettings(this.#store.settings);
	}

	/**
	 * Whether permission prompts are auto-approved: `cliFlag` (--bypass/--safe), then NYCODE_BYPASS_PERMISSIONS, then the
	 * global settings.json, then false. Global only: a project file must not disable its own prompts.
	 */
	getBypassPermissions(cliFlag?: boolean): boolean {
		if (isBypassDisabledByPolicy()) return false;
		if (cliFlag === undefined && !this.#bypassEnvWarned && isBypassEnvUnrecognised(process.env)) {
			this.#bypassEnvWarned = true;
			this.#store.recordError(
				"global",
				new Error(
					"NYCODE_BYPASS_PERMISSIONS is not a recognised boolean (1/true/yes/on, 0/false/no/off); bypass stays off",
				),
			);
		}
		return resolveBypassPermissions({ flag: cliFlag, env: process.env, settings: this.#store.global });
	}

	/** The nycode keys of docs/migration/nycode-core section 5, each with its NYCODE_* variable applied over settings.json. */
	getNycodeSettings(): NycodeSettings {
		return resolveNycodeSettings(this.#store.settings, process.env);
	}

	getHooks(): HooksSettings | undefined {
		return this.#store.settings.hooks;
	}

	getStatusLine(): StatusLineSettings | undefined {
		return this.#store.settings.statusLine;
	}

	getEnv(): Record<string, string> | undefined {
		return this.#store.settings.env;
	}

	getHttpIdleTimeoutMs(): number {
		return (
			timeoutSetting(this.#store.settings.httpIdleTimeoutMs, "httpIdleTimeoutMs") ?? DEFAULT_HTTP_IDLE_TIMEOUT_MS
		);
	}
	setHttpIdleTimeoutMs(timeoutMs: number): void {
		if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
			throw new Error(`Invalid httpIdleTimeoutMs setting: ${String(timeoutMs)}`);
		}
		this.#store.setGlobal("httpIdleTimeoutMs", Math.floor(timeoutMs));
	}

	/** Read from global settings only because warming costs money. */
	getCacheWarmingMode(): CacheWarmingMode {
		const mode = this.#store.global.cacheWarming;
		return mode !== undefined && CACHE_WARMING_MODES.includes(mode) ? mode : SETTINGS_DEFAULTS.cacheWarming;
	}
	setCacheWarmingMode(mode: CacheWarmingMode): void {
		this.#store.setGlobal("cacheWarming", mode);
	}

	getProviderRetrySettings(): ReturnType<typeof providerRetrySettings> {
		return providerRetrySettings(this.#store.settings);
	}

	getWebSocketConnectTimeoutMs(): number | undefined {
		return timeoutSetting(this.#store.settings.websocketConnectTimeoutMs, "websocketConnectTimeoutMs");
	}

	getHideThinkingBlock(): boolean {
		return this.#store.settings.hideThinkingBlock ?? SETTINGS_DEFAULTS.hideThinkingBlock;
	}

	getExternalEditorCommand(): string {
		const configuredEditor = this.#store.settings.externalEditor;
		if (typeof configuredEditor === "string" && configuredEditor.trim() !== "") {
			return configuredEditor;
		}
		return environmentExternalEditorCommand();
	}

	setHideThinkingBlock(hide: boolean): void {
		this.#store.setGlobal("hideThinkingBlock", hide);
	}

	getShellPath(): string | undefined {
		const shellPath = this.#store.settings.shellPath;
		return shellPath ? normalizePath(shellPath) : shellPath;
	}
	setShellPath(path: string | undefined): void {
		this.#store.setGlobal("shellPath", path);
	}

	getQuietStartup(): QuietStartup {
		const value = this.#store.settings.quietStartup;
		return typeof value === "boolean" || value === "header" ? value : SETTINGS_DEFAULTS.quietStartup;
	}
	setQuietStartup(quiet: QuietStartup): void {
		this.#store.setGlobal("quietStartup", quiet);
	}

	getDefaultProjectTrust(): DefaultProjectTrust {
		const value = this.#store.global.defaultProjectTrust;
		return value === "ask" || value === "always" || value === "never" ? value : SETTINGS_DEFAULTS.defaultProjectTrust;
	}
	setDefaultProjectTrust(defaultProjectTrust: DefaultProjectTrust): void {
		this.#store.setGlobal("defaultProjectTrust", defaultProjectTrust);
	}

	getShellCommandPrefix(): string | undefined {
		return this.#store.settings.shellCommandPrefix ?? SETTINGS_DEFAULTS.shellCommandPrefix;
	}
	setShellCommandPrefix(prefix: string | undefined): void {
		this.#store.setGlobal("shellCommandPrefix", prefix);
	}

	getNpmCommand(): string[] | undefined {
		return this.#store.settings.npmCommand ? [...this.#store.settings.npmCommand] : undefined;
	}
	setNpmCommand(command: string[] | undefined): void {
		this.#store.setGlobal("npmCommand", command ? [...command] : undefined);
	}

	getCollapseChangelog(): boolean {
		return this.#store.settings.collapseChangelog ?? SETTINGS_DEFAULTS.collapseChangelog;
	}
	setCollapseChangelog(collapse: boolean): void {
		this.#store.setGlobal("collapseChangelog", collapse);
	}

	getEnableAnalytics(): boolean {
		return this.#store.settings.enableAnalytics ?? SETTINGS_DEFAULTS.enableAnalytics;
	}

	getTrackingId(): string | undefined {
		return this.#store.settings.trackingId;
	}

	/** Set the analytics opt-in preference; generates a tracking identifier on first opt-in */
	setEnableAnalytics(enabled: boolean): void {
		this.#store.global.enableAnalytics = enabled;
		if (enabled && !this.#store.global.trackingId) {
			this.#store.global.trackingId = randomUUID();
			this.#store.markGlobalModified("trackingId");
		}
		this.#store.saveGlobal("enableAnalytics");
	}

	/**
	 * Stable ID of this installation, e.g. sent to OpenAI as its agent host ID.
	 * Created on first use. Project settings are ignored so a committed project
	 * settings file cannot give every clone the same ID.
	 */
	getOrCreateDeviceId(): string {
		if (!this.#store.global.deviceId) {
			this.#store.global.deviceId = randomUUID();
			this.#store.saveGlobal("deviceId");
		}
		return this.#store.global.deviceId;
	}

	getPackages(): PackageSource[] {
		return [...(this.#store.settings.packages ?? [])];
	}
	setPackages(packages: PackageSource[]): void {
		this.#store.setGlobal("packages", packages);
	}

	setProjectPackages(packages: PackageSource[]): void {
		this.#store.updateProject("packages", (settings) => {
			settings.packages = packages;
		});
	}

	getExtensionPaths(): string[] {
		return [...(this.#store.settings.extensions ?? [])];
	}
	setExtensionPaths(paths: string[]): void {
		this.#store.setGlobal("extensions", paths);
	}

	setProjectExtensionPaths(paths: string[]): void {
		this.#store.updateProject("extensions", (settings) => {
			settings.extensions = paths;
		});
	}

	getSkillPaths(): string[] {
		return [...(this.#store.settings.skills ?? [])];
	}
	setSkillPaths(paths: string[]): void {
		this.#store.setGlobal("skills", paths);
	}

	setProjectSkillPaths(paths: string[]): void {
		this.#store.updateProject("skills", (settings) => {
			settings.skills = paths;
		});
	}

	getPromptTemplatePaths(): string[] {
		return [...(this.#store.settings.prompts ?? [])];
	}
	setPromptTemplatePaths(paths: string[]): void {
		this.#store.setGlobal("prompts", paths);
	}

	setProjectPromptTemplatePaths(paths: string[]): void {
		this.#store.updateProject("prompts", (settings) => {
			settings.prompts = paths;
		});
	}

	getThemePaths(): string[] {
		return [...(this.#store.settings.themes ?? [])];
	}
	setThemePaths(paths: string[]): void {
		this.#store.setGlobal("themes", paths);
	}

	setProjectThemePaths(paths: string[]): void {
		this.#store.updateProject("themes", (settings) => {
			settings.themes = paths;
		});
	}

	getEnableSkillCommands(): boolean {
		return this.#store.settings.enableSkillCommands ?? SETTINGS_DEFAULTS.enableSkillCommands;
	}
	setEnableSkillCommands(enabled: boolean): void {
		this.#store.setGlobal("enableSkillCommands", enabled);
	}

	getThinkingBudgets(): ThinkingBudgetsSettings | undefined {
		return this.#store.settings.thinkingBudgets;
	}

	getTerminalCapabilityOverrides(): Partial<TerminalCapabilities> {
		return terminalCapabilityOverrides(this.#store.settings);
	}

	getShowImages(): boolean {
		return this.#store.settings.terminal?.showImages ?? SETTINGS_DEFAULTS.terminal.showImages;
	}
	setShowImages(show: boolean): void {
		this.#store.global.terminal ??= {};
		this.#store.global.terminal.showImages = show;
		this.#store.saveGlobal("terminal", "showImages");
	}

	getImageWidthCells(): number {
		const width = this.#store.settings.terminal?.imageWidthCells;
		if (typeof width !== "number" || !Number.isFinite(width)) {
			return SETTINGS_DEFAULTS.terminal.imageWidthCells;
		}
		return Math.max(1, Math.floor(width));
	}
	setImageWidthCells(width: number): void {
		this.#store.global.terminal ??= {};
		this.#store.global.terminal.imageWidthCells = Math.max(1, Math.floor(width));
		this.#store.saveGlobal("terminal", "imageWidthCells");
	}

	getClearOnShrink(): boolean {
		// Settings takes precedence, then env var, then default false
		if (this.#store.settings.terminal?.clearOnShrink !== undefined) {
			return this.#store.settings.terminal.clearOnShrink;
		}
		if (process.env.NYCODE_CLEAR_ON_SHRINK === "1") return true;
		return SETTINGS_DEFAULTS.terminal.clearOnShrink;
	}
	setClearOnShrink(enabled: boolean): void {
		this.#store.global.terminal ??= {};
		this.#store.global.terminal.clearOnShrink = enabled;
		this.#store.saveGlobal("terminal", "clearOnShrink");
	}

	getShowTerminalProgress(): boolean {
		return this.#store.settings.terminal?.showTerminalProgress ?? SETTINGS_DEFAULTS.terminal.showTerminalProgress;
	}
	setShowTerminalProgress(enabled: boolean): void {
		this.#store.global.terminal ??= {};
		this.#store.global.terminal.showTerminalProgress = enabled;
		this.#store.saveGlobal("terminal", "showTerminalProgress");
	}

	getTuiMode(): TuiMode {
		return this.#store.settings.tuiMode === "regular" ? "regular" : SETTINGS_DEFAULTS.tuiMode;
	}
	setTuiMode(mode: TuiMode): void {
		this.#store.setGlobal("tuiMode", mode);
	}

	getFullscreenExitOutput(): FullscreenExitOutput {
		return this.#store.settings.fullscreenExitOutput === "resume-hint"
			? "resume-hint"
			: SETTINGS_DEFAULTS.fullscreenExitOutput;
	}
	setFullscreenExitOutput(output: FullscreenExitOutput): void {
		this.#store.setGlobal("fullscreenExitOutput", output);
	}

	getFullscreenScrollbar(): ScrollViewScrollbar {
		const mode = this.#store.settings.fullscreenScrollbar;
		return mode === "always" || mode === "hidden" ? mode : SETTINGS_DEFAULTS.fullscreenScrollbar;
	}
	setFullscreenScrollbar(mode: ScrollViewScrollbar): void {
		this.#store.setGlobal("fullscreenScrollbar", mode);
	}

	getFullscreenCopyOnSelect(): boolean {
		return this.#store.settings.fullscreenCopyOnSelect ?? SETTINGS_DEFAULTS.fullscreenCopyOnSelect;
	}
	setFullscreenCopyOnSelect(enabled: boolean): void {
		this.#store.setGlobal("fullscreenCopyOnSelect", enabled);
	}

	getFullscreenWheelScrollLines(): WheelScrollLines {
		const lines = this.#store.settings.fullscreenWheelScrollLines;
		return typeof lines === "number" && Number.isFinite(lines)
			? Math.max(1, Math.min(100, Math.floor(lines)))
			: SETTINGS_DEFAULTS.fullscreenWheelScrollLines;
	}
	setFullscreenWheelScrollLines(lines: WheelScrollLines): void {
		this.#store.global.fullscreenWheelScrollLines =
			lines === "auto" ? lines : Math.max(1, Math.min(100, Math.floor(lines)));
		this.#store.saveGlobal("fullscreenWheelScrollLines");
	}

	getImageAutoResize(): boolean {
		return this.#store.settings.images?.autoResize ?? SETTINGS_DEFAULTS.images.autoResize;
	}
	setImageAutoResize(enabled: boolean): void {
		this.#store.global.images ??= {};
		this.#store.global.images.autoResize = enabled;
		this.#store.saveGlobal("images", "autoResize");
	}

	getBlockImages(): boolean {
		return this.#store.settings.images?.blockImages ?? SETTINGS_DEFAULTS.images.blockImages;
	}
	setBlockImages(blocked: boolean): void {
		this.#store.global.images ??= {};
		this.#store.global.images.blockImages = blocked;
		this.#store.saveGlobal("images", "blockImages");
	}

	getEnabledModels(cwd?: string): string[] | undefined {
		const effectiveCwd =
			cwd ?? (this.#store.paths.project ? dirname(dirname(this.#store.paths.project)) : process.cwd());
		return resolvePathScopedModels(
			effectiveCwd,
			this.#store.settings.pathScopedModels,
			this.#store.settings.enabledModels,
		);
	}

	/** The resolved `defaultTools` selection, or undefined when no settings layer sets it. */
	getDefaultTools(): string[] | undefined {
		const tools = this.#store.settings.defaultTools;
		if (tools === undefined) return undefined;
		return resolveDefaultTools(Array.isArray(tools) ? tools.filter((tool) => typeof tool === "string") : []);
	}

	setEnabledModels(patterns: string[] | undefined): void {
		this.#store.setGlobal("enabledModels", patterns);
	}

	getDoubleEscapeAction(): "fork" | "tree" | "none" {
		return this.#store.settings.doubleEscapeAction ?? SETTINGS_DEFAULTS.doubleEscapeAction;
	}
	setDoubleEscapeAction(action: "fork" | "tree" | "none"): void {
		this.#store.setGlobal("doubleEscapeAction", action);
	}

	getTreeFilterMode(): "default" | "no-tools" | "user-only" | "labeled-only" | "all" {
		const mode = this.#store.settings.treeFilterMode;
		const valid = ["default", "no-tools", "user-only", "labeled-only", "all"];
		return mode && valid.includes(mode) ? mode : SETTINGS_DEFAULTS.treeFilterMode;
	}
	setTreeFilterMode(mode: "default" | "no-tools" | "user-only" | "labeled-only" | "all"): void {
		this.#store.setGlobal("treeFilterMode", mode);
	}

	getShowHardwareCursor(): boolean {
		return this.#store.settings.showHardwareCursor ?? process.env.NYCODE_HARDWARE_CURSOR === "1";
	}
	setShowHardwareCursor(enabled: boolean): void {
		this.#store.setGlobal("showHardwareCursor", enabled);
	}

	getEditorPaddingX(): number {
		return this.#store.settings.editorPaddingX ?? SETTINGS_DEFAULTS.editorPaddingX;
	}
	setEditorPaddingX(padding: number): void {
		this.#store.setGlobal("editorPaddingX", Math.max(0, Math.min(3, Math.floor(padding))));
	}

	getOutputPad(): 0 | 1 {
		return this.#store.settings.outputPad === 0 ? 0 : SETTINGS_DEFAULTS.outputPad;
	}
	setOutputPad(padding: 0 | 1): void {
		this.#store.setGlobal("outputPad", padding);
	}

	getAutocompleteMaxVisible(): number {
		return this.#store.settings.autocompleteMaxVisible ?? SETTINGS_DEFAULTS.autocompleteMaxVisible;
	}
	setAutocompleteMaxVisible(maxVisible: number): void {
		this.#store.setGlobal("autocompleteMaxVisible", Math.max(3, Math.min(20, Math.floor(maxVisible))));
	}

	getCodeBlockIndent(): string {
		return this.#store.settings.markdown?.codeBlockIndent ?? SETTINGS_DEFAULTS.markdown.codeBlockIndent;
	}

	getMermaidRenderingMode(): MermaidRenderingMode {
		const mode = this.#store.settings.markdown?.mermaid;
		return mode === "off" || mode === "final" ? mode : SETTINGS_DEFAULTS.markdown.mermaid;
	}
	setMermaidRenderingMode(mode: MermaidRenderingMode): void {
		this.#store.global.markdown ??= {};
		this.#store.global.markdown.mermaid = mode;
		this.#store.saveGlobal("markdown", "mermaid");
	}

	getWarnings(): WarningSettings {
		return { ...(this.#store.settings.warnings ?? {}) };
	}
	setWarnings(warnings: WarningSettings): void {
		this.#store.setGlobal("warnings", { ...warnings });
	}

	/** Which transcript notices to show, with defaults filled in. */
	getNotices(): Required<NoticeSettings> {
		return { ...SETTINGS_DEFAULTS.notices, ...this.#store.settings.notices };
	}

	/** Show or hide one transcript notice. Writes only that key, so the other notices keep following their defaults. */
	setNotice(key: keyof NoticeSettings, shown: boolean): void {
		this.#store.global.notices = { ...this.#store.global.notices, [key]: shown };
		this.#store.saveGlobal("notices", key);
	}
}
